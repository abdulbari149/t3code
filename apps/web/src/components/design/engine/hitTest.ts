import type { DesignNode } from "@t3tools/contracts/designBoard";

import { worldMatrix, type DesignReader } from "./doc";
import {
  applyMatrix,
  boxCorners,
  distanceToSegment,
  invertMatrix,
  polygonsIntersect,
  rectContains,
  rectPolygon,
  boundsOfPoints,
  type Point,
  type Rect,
} from "./geometry";

export interface HitTestOptions {
  /** A container the user entered (double-click): its direct children become selectable. */
  readonly scopeId?: string | null;
  /** Deep select (Cmd/Ctrl-click): the deepest node under the point. */
  readonly deep?: boolean;
  /** Extra slop in world units (for example 4 / zoom) so thin lines can be picked. */
  readonly tolerance?: number;
  /** Treat top-level frames as entered, so a click selects what is inside them. Default true. */
  readonly enterTopLevelFrames?: boolean;
}

const skipped = (node: DesignNode) => node.hidden === true || node.locked === true;

function hitsShape(reader: DesignReader, node: DesignNode, point: Point, tolerance: number) {
  const local = applyMatrix(invertMatrix(worldMatrix(reader, node.id)), point);
  const inBox =
    local.x >= -tolerance &&
    local.y >= -tolerance &&
    local.x <= node.w + tolerance &&
    local.y <= node.h + tolerance;
  switch (node.type) {
    case "group":
      return false;
    case "ellipse": {
      const rx = node.w / 2 + tolerance;
      const ry = node.h / 2 + tolerance;
      if (rx <= 0 || ry <= 0) return false;
      const dx = (local.x - node.w / 2) / rx;
      const dy = (local.y - node.h / 2) / ry;
      return dx * dx + dy * dy <= 1;
    }
    case "path": {
      if (!inBox && tolerance === 0) return false;
      const strokeWidth = Math.max(0, ...(node.strokes ?? []).map((stroke) => stroke.width));
      const reach = tolerance + Math.max(strokeWidth / 2, 1);
      const points: Point[] = [];
      for (let i = 0; i + 1 < node.points.length; i += 2) {
        points.push({ x: node.points[i]!, y: node.points[i + 1]! });
      }
      if (node.closed && (node.fills?.length ?? 0) > 0 && pointInPolygon(local, points)) {
        return true;
      }
      const count = node.closed ? points.length : points.length - 1;
      for (let i = 0; i < count; i++) {
        if (distanceToSegment(local, points[i]!, points[(i + 1) % points.length]!) <= reach) {
          return true;
        }
      }
      return false;
    }
    default:
      return inBox;
  }
}

function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/** Topmost hit as a chain from its page-level ancestor down to the leaf. */
function hitChain(
  reader: DesignReader,
  parentId: string | null,
  pageId: string,
  point: Point,
  tolerance: number,
): DesignNode[] | null {
  const children = reader.children(parentId, pageId);
  for (let i = children.length - 1; i >= 0; i--) {
    const node = children[i]!;
    if (skipped(node)) continue;
    const container = node.type === "frame" || node.type === "group";
    if (container) {
      const insideSelf = hitsShape(reader, node, point, tolerance);
      const clipped = node.type === "frame" && node.clip === true && !insideSelf;
      if (!clipped) {
        const inner = hitChain(reader, node.id, pageId, point, tolerance);
        if (inner) return [node, ...inner];
      }
      if (insideSelf) return [node];
      continue;
    }
    if (hitsShape(reader, node, point, tolerance)) return [node];
  }
  return null;
}

function pickSelectable(chain: readonly DesignNode[], options: HitTestOptions): DesignNode {
  if (options.deep) return chain[chain.length - 1]!;
  if (options.scopeId) {
    const scopeIndex = chain.findIndex((node) => node.id === options.scopeId);
    if (scopeIndex >= 0) return chain[scopeIndex + 1] ?? chain[scopeIndex]!;
  }
  const root = chain[0]!;
  if ((options.enterTopLevelFrames ?? true) && root.type === "frame" && chain.length > 1) {
    return chain[1]!;
  }
  return root;
}

/** The node a click at `point` (world) selects, following the selectable-depth rules. */
export function hitTestPoint(
  reader: DesignReader,
  pageId: string,
  point: Point,
  options: HitTestOptions = {},
): string | null {
  const chain = hitChain(reader, null, pageId, point, options.tolerance ?? 0);
  return chain ? pickSelectable(chain, options).id : null;
}

export interface MarqueeOptions {
  /** Whose children the marquee picks from; page roots when absent. */
  readonly scopeId?: string | null;
  /** `intersect` (default) picks anything touched; `contain` only what is fully inside. */
  readonly mode?: "intersect" | "contain";
}

export function hitTestMarquee(
  reader: DesignReader,
  pageId: string,
  rect: Rect,
  options: MarqueeOptions = {},
): string[] {
  const marquee = rectPolygon(rect);
  const result: string[] = [];
  for (const node of reader.children(options.scopeId ?? null, pageId)) {
    if (skipped(node)) continue;
    const corners = boxCorners(worldMatrix(reader, node.id), node.w, node.h);
    const hit =
      options.mode === "contain"
        ? rectContains(rect, boundsOfPoints(corners))
        : polygonsIntersect(marquee, corners);
    if (hit) result.push(node.id);
  }
  return result;
}

/** Creation rounds to whole units, so a press within half a unit of an edge lands on it. */
const DROP_EDGE_SLOP = 0.5;

/**
 * The deepest unlocked, visible frame under `point` that a drag could drop into, skipping the
 * dragged nodes and their subtrees. Null means the page root. Edges and corners count as inside.
 */
export function findDropContainer(
  reader: DesignReader,
  pageId: string,
  point: Point,
  excludeIds: ReadonlySet<string> = new Set(),
): string | null {
  const search = (parentId: string | null): string | null => {
    const children = reader.children(parentId, pageId);
    for (let i = children.length - 1; i >= 0; i--) {
      const node = children[i]!;
      if (skipped(node) || excludeIds.has(node.id)) continue;
      if (node.type === "group") {
        const inner = search(node.id);
        if (inner) return inner;
        continue;
      }
      if (node.type !== "frame" || !hitsShape(reader, node, point, DROP_EDGE_SLOP)) continue;
      return search(node.id) ?? node.id;
    }
    return null;
  };
  return search(null);
}
