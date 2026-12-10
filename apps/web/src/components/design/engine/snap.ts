import { worldBounds, type DesignReader } from "./doc";
import { rectsIntersect, type Point, type Rect } from "./geometry";

type Edge = "start" | "center" | "end";

/** A guide line to draw, in world coordinates. Spacing guides span one gap and carry its size. */
export interface SnapGuide {
  readonly axis: "x" | "y";
  readonly kind: "edge" | "center" | "spacing";
  readonly from: Point;
  readonly to: Point;
  readonly gap?: number;
}

export interface SnapOptions {
  /** World bounds of what is being moved or resized, before snapping. */
  readonly box: Rect;
  /** World bounds to snap against (see `snapTargets`). */
  readonly targets: readonly Rect[];
  /** Distance in world units, usually a few screen pixels divided by zoom. */
  readonly threshold: number;
  /** Edges that move; a resize passes only the dragged side. Default: all three. */
  readonly xEdges?: readonly Edge[];
  readonly yEdges?: readonly Edge[];
}

export interface SnapResult {
  readonly dx: number;
  readonly dy: number;
  readonly guides: readonly SnapGuide[];
}

const ALL_EDGES: readonly Edge[] = ["start", "center", "end"];
const EPSILON = 0.5;

interface AxisView {
  readonly start: (r: Rect) => number;
  readonly size: (r: Rect) => number;
  readonly crossStart: (r: Rect) => number;
  readonly crossSize: (r: Rect) => number;
}

const X_AXIS: AxisView = {
  start: (r) => r.x,
  size: (r) => r.w,
  crossStart: (r) => r.y,
  crossSize: (r) => r.h,
};
const Y_AXIS: AxisView = {
  start: (r) => r.y,
  size: (r) => r.h,
  crossStart: (r) => r.x,
  crossSize: (r) => r.w,
};

const edgeValue = (axis: AxisView, r: Rect, edge: Edge) =>
  axis.start(r) + (edge === "start" ? 0 : edge === "center" ? axis.size(r) / 2 : axis.size(r));

function overlapsCross(axis: AxisView, a: Rect, b: Rect) {
  return (
    axis.crossStart(a) < axis.crossStart(b) + axis.crossSize(b) &&
    axis.crossStart(b) < axis.crossStart(a) + axis.crossSize(a)
  );
}

/** Best offset on one axis: aligned edges and centers first, then equal spacing. */
function snapAxis(
  axis: AxisView,
  box: Rect,
  targets: readonly Rect[],
  edges: readonly Edge[],
  threshold: number,
): number | null {
  let best: number | null = null;
  const consider = (delta: number) => {
    if (Math.abs(delta) <= threshold && (best === null || Math.abs(delta) < Math.abs(best))) {
      best = delta;
    }
  };
  for (const target of targets) {
    for (const edge of edges) {
      for (const targetEdge of ALL_EDGES) {
        consider(edgeValue(axis, target, targetEdge) - edgeValue(axis, box, edge));
      }
    }
  }
  if (best !== null || edges.length < ALL_EDGES.length) return best;
  for (const delta of spacingDeltas(axis, box, targets)) consider(delta);
  return best;
}

function spacingDeltas(axis: AxisView, box: Rect, targets: readonly Rect[]): number[] {
  const row = targets
    .filter((t) => overlapsCross(axis, t, box))
    .toSorted((a, b) => axis.start(a) - axis.start(b));
  const start = axis.start(box);
  const end = start + axis.size(box);
  const before = row.filter((t) => axis.start(t) + axis.size(t) <= start + EPSILON).at(-1);
  const after = row.find((t) => axis.start(t) >= end - EPSILON);
  const deltas: number[] = [];
  if (before && after) {
    const free = axis.start(after) - (axis.start(before) + axis.size(before)) - axis.size(box);
    deltas.push(axis.start(before) + axis.size(before) + free / 2 - start);
  }
  for (let i = 1; i < row.length; i++) {
    const gap = axis.start(row[i]!) - (axis.start(row[i - 1]!) + axis.size(row[i - 1]!));
    if (gap <= 0) continue;
    if (before) deltas.push(axis.start(before) + axis.size(before) + gap - start);
    if (after) deltas.push(axis.start(after) - gap - end);
  }
  return deltas;
}

function edgeGuides(axisName: "x" | "y", box: Rect, targets: readonly Rect[]): SnapGuide[] {
  const axis = axisName === "x" ? X_AXIS : Y_AXIS;
  const guides: SnapGuide[] = [];
  for (const edge of ALL_EDGES) {
    const value = edgeValue(axis, box, edge);
    const matches = targets.filter((t) =>
      ALL_EDGES.some((te) => Math.abs(edgeValue(axis, t, te) - value) < EPSILON),
    );
    if (matches.length === 0) continue;
    const crossValues = [box, ...matches].flatMap((r) => [
      axis.crossStart(r),
      axis.crossStart(r) + axis.crossSize(r),
    ]);
    const from = Math.min(...crossValues);
    const to = Math.max(...crossValues);
    guides.push({
      axis: axisName,
      kind: edge === "center" ? "center" : "edge",
      from: axisName === "x" ? { x: value, y: from } : { x: from, y: value },
      to: axisName === "x" ? { x: value, y: to } : { x: to, y: value },
    });
  }
  return guides;
}

/** Equal gaps along an axis that include the snapped box, drawn across the middle of each gap. */
function spacingGuides(axisName: "x" | "y", box: Rect, targets: readonly Rect[]): SnapGuide[] {
  const axis = axisName === "x" ? X_AXIS : Y_AXIS;
  const row = [...targets.filter((t) => overlapsCross(axis, t, box)), box].toSorted(
    (a, b) => axis.start(a) - axis.start(b),
  );
  const index = row.indexOf(box);
  const gapAt = (i: number) => axis.start(row[i + 1]!) - (axis.start(row[i]!) + axis.size(row[i]!));
  const touching = [index - 1, index].filter((i) => i >= 0 && i + 1 < row.length);
  const guides: SnapGuide[] = [];
  for (const i of touching) {
    const gap = gapAt(i);
    if (gap <= 0) continue;
    const equal: number[] = [];
    for (let j = 0; j + 1 < row.length; j++) if (Math.abs(gapAt(j) - gap) < EPSILON) equal.push(j);
    if (equal.length < 2) continue;
    for (const j of equal) {
      const a = row[j]!;
      const b = row[j + 1]!;
      const startValue = axis.start(a) + axis.size(a);
      const top = Math.max(axis.crossStart(a), axis.crossStart(b));
      const bottom = Math.min(
        axis.crossStart(a) + axis.crossSize(a),
        axis.crossStart(b) + axis.crossSize(b),
      );
      const mid = (top + bottom) / 2;
      guides.push({
        axis: axisName,
        kind: "spacing",
        gap,
        from: axisName === "x" ? { x: startValue, y: mid } : { x: mid, y: startValue },
        to: axisName === "x" ? { x: startValue + gap, y: mid } : { x: mid, y: startValue + gap },
      });
    }
    break;
  }
  return guides;
}

export function computeSnap(options: SnapOptions): SnapResult {
  const { box, targets, threshold } = options;
  const xEdges = options.xEdges ?? ALL_EDGES;
  const yEdges = options.yEdges ?? ALL_EDGES;
  const dx = xEdges.length > 0 ? (snapAxis(X_AXIS, box, targets, xEdges, threshold) ?? 0) : 0;
  const dy = yEdges.length > 0 ? (snapAxis(Y_AXIS, box, targets, yEdges, threshold) ?? 0) : 0;
  const snapped = { x: box.x + dx, y: box.y + dy, w: box.w, h: box.h };
  const guides = [
    ...edgeGuides("x", snapped, targets),
    ...edgeGuides("y", snapped, targets),
    ...(xEdges.length === ALL_EDGES.length ? spacingGuides("x", snapped, targets) : []),
    ...(yEdges.length === ALL_EDGES.length ? spacingGuides("y", snapped, targets) : []),
  ];
  return { dx, dy, guides };
}

/**
 * World bounds worth snapping to: siblings of the moving nodes and their parents, minus the moving
 * nodes, hidden ones, and (with `viewport`) anything off screen.
 */
export function snapTargets(
  reader: DesignReader,
  pageId: string,
  movingIds: readonly string[],
  viewport?: Rect,
): Rect[] {
  const moving = new Set(movingIds);
  const parents = new Set<string | null>();
  for (const id of movingIds) parents.add(reader.node(id)?.parentId ?? null);
  const result: Rect[] = [];
  for (const parentId of parents) {
    if (parentId !== null) {
      const bounds = worldBounds(reader, parentId);
      if (bounds) result.push(bounds);
    }
    for (const sibling of reader.children(parentId, pageId)) {
      if (moving.has(sibling.id) || sibling.hidden) continue;
      const bounds = worldBounds(reader, sibling.id);
      if (bounds && (!viewport || rectsIntersect(bounds, viewport))) result.push(bounds);
    }
  }
  return result;
}
