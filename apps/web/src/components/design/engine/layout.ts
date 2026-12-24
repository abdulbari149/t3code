import type { DesignNode, DesignStackLayout } from "@t3tools/contracts/designBoard";

import { ancestors } from "./doc";
import type { DesignDraft } from "./draft";
import { applyMatrix, boundsOfPoints, boxCorners, nodeLocalMatrix, type Rect } from "./geometry";

type Sizing = "fixed" | "hug" | "fill";

export interface StackItem {
  readonly id: string;
  readonly w: number;
  readonly h: number;
  readonly sizing?: { readonly h: Sizing; readonly v: Sizing };
}

export interface StackResult {
  /** Child boxes in the frame's coordinates. */
  readonly boxes: ReadonlyMap<string, Rect>;
  /** Frame size after hugging. */
  readonly w: number;
  readonly h: number;
}

type StackFrame = Extract<DesignNode, { type: "frame" }> & { readonly layout: DesignStackLayout };

export const isStackFrame = (node: DesignNode | undefined): node is StackFrame =>
  node?.type === "frame" && node.layout !== undefined;

/** Children that the stack places: visible and not opted out with `absolute`. */
const isStackFlowChild = (node: DesignNode) => node.hidden !== true && node.absolute !== true;

interface Axis {
  readonly main: number;
  readonly cross: number;
  readonly mainSizing: Sizing;
  readonly crossSizing: Sizing;
}

/**
 * Resolves a stack: `fill` children share the free main-axis space (they keep their size when the
 * frame hugs or wraps), `hug` children keep their own measured size, and `stretch` alignment or a
 * cross-axis `fill` takes the full inner cross size.
 */
export function resolveStackLayout(
  frame: {
    readonly w: number;
    readonly h: number;
    readonly layout: DesignStackLayout;
    readonly sizing?: { readonly h: Sizing; readonly v: Sizing };
  },
  items: readonly StackItem[],
): StackResult {
  const { layout } = frame;
  const row = layout.direction === "row";
  const [padTop, padRight, padBottom, padLeft] = layout.padding;
  const padMainStart = row ? padLeft : padTop;
  const padMain = row ? padLeft + padRight : padTop + padBottom;
  const padCrossStart = row ? padTop : padLeft;
  const padCross = row ? padTop + padBottom : padLeft + padRight;
  const hugMain = (row ? frame.sizing?.h : frame.sizing?.v) === "hug";
  const hugCross = (row ? frame.sizing?.v : frame.sizing?.h) === "hug";
  const frameMain = row ? frame.w : frame.h;
  const frameCross = row ? frame.h : frame.w;
  const wrap = layout.wrap === true && !hugMain;

  const axes: Axis[] = items.map((item) => ({
    main: Math.max(0, row ? item.w : item.h),
    cross: Math.max(0, row ? item.h : item.w),
    mainSizing: (row ? item.sizing?.h : item.sizing?.v) ?? "fixed",
    crossSizing: (row ? item.sizing?.v : item.sizing?.h) ?? "fixed",
  }));
  if (axes.length === 0) {
    const w = row ? (hugMain ? padMain : frame.w) : hugCross ? padCross : frame.w;
    const h = row ? (hugCross ? padCross : frame.h) : hugMain ? padMain : frame.h;
    return { boxes: new Map(), w, h };
  }

  const innerMainLimit = frameMain - padMain;
  const mainSizes = axes.map((axis) => axis.main);
  if (!hugMain && !wrap) {
    const fillIndexes = axes.flatMap((axis, index) => (axis.mainSizing === "fill" ? [index] : []));
    if (fillIndexes.length > 0) {
      const fixed = axes.reduce(
        (sum, axis, index) => (axis.mainSizing === "fill" ? sum : sum + mainSizes[index]!),
        layout.gap * (axes.length - 1),
      );
      const share = Math.max(0, (innerMainLimit - fixed) / fillIndexes.length);
      for (const index of fillIndexes) mainSizes[index] = share;
    }
  }

  const lines: number[][] = [];
  let current: number[] = [];
  let lineMain = 0;
  for (let index = 0; index < axes.length; index++) {
    const size = mainSizes[index]!;
    const next = current.length === 0 ? size : lineMain + layout.gap + size;
    if (wrap && current.length > 0 && next > innerMainLimit) {
      lines.push(current);
      current = [index];
      lineMain = size;
    } else {
      current.push(index);
      lineMain = next;
    }
  }
  lines.push(current);

  const lineMains = lines.map(
    (line) =>
      line.reduce((sum, index) => sum + mainSizes[index]!, 0) + layout.gap * (line.length - 1),
  );
  const lineCrosses = lines.map((line) =>
    Math.max(
      0,
      ...line.map((index) =>
        axes[index]!.crossSizing === "fill" && !hugCross ? 0 : axes[index]!.cross,
      ),
    ),
  );
  const contentMain = Math.max(...lineMains);
  const contentCross =
    lineCrosses.reduce((sum, size) => sum + size, 0) + layout.gap * (lines.length - 1);
  const finalMain = hugMain ? contentMain + padMain : frameMain;
  const finalCross = hugCross ? contentCross + padCross : frameCross;
  const innerMain = finalMain - padMain;
  const innerCross = finalCross - padCross;

  const boxes = new Map<string, Rect>();
  let crossCursor = padCrossStart;
  lines.forEach((line, lineIndex) => {
    const lineCross = lines.length === 1 ? innerCross : lineCrosses[lineIndex]!;
    const free = innerMain - lineMains[lineIndex]!;
    let mainCursor = padMainStart;
    let gap = layout.gap;
    if (layout.justify === "center") mainCursor += free / 2;
    else if (layout.justify === "end") mainCursor += free;
    else if (layout.justify === "space-between" && line.length > 1 && free > 0) {
      gap += free / (line.length - 1);
    }
    for (const index of line) {
      const axis = axes[index]!;
      const stretch = layout.align === "stretch" || axis.crossSizing === "fill";
      const cross = stretch ? Math.max(0, lineCross) : axis.cross;
      let crossOffset = 0;
      if (!stretch && layout.align === "center") crossOffset = (lineCross - cross) / 2;
      else if (!stretch && layout.align === "end") crossOffset = lineCross - cross;
      const main = mainSizes[index]!;
      const mainPos = mainCursor;
      const crossPos = crossCursor + crossOffset;
      boxes.set(
        items[index]!.id,
        row
          ? { x: mainPos, y: crossPos, w: main, h: cross }
          : { x: crossPos, y: mainPos, w: cross, h: main },
      );
      mainCursor += main + gap;
    }
    crossCursor += lineCross + layout.gap;
  });

  return {
    boxes,
    w: row ? finalMain : finalCross,
    h: row ? finalCross : finalMain,
  };
}

const EPSILON = 1e-6;
const near = (a: number, b: number) => Math.abs(a - b) < EPSILON;
const sameRect = (a: Rect, b: Rect) =>
  near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.h, b.h);

/**
 * Gives a node a new box in its parent's coordinates and carries the resize into its content:
 * group children scale, frame children (without a stack) follow their constraints, and path
 * points scale with the box.
 */
export function setNodeBox(draft: DesignDraft, node: DesignNode, box: Rect): DesignNode {
  if (sameRect(node, box)) return node;
  const sx = node.w === 0 ? 1 : box.w / node.w;
  const sy = node.h === 0 ? 1 : box.h / node.h;
  const resized = !near(node.w, box.w) || !near(node.h, box.h);
  const updated: DesignNode =
    node.type === "path" && resized
      ? {
          ...node,
          ...box,
          points: node.points.map((value, index) => (index % 2 === 0 ? value * sx : value * sy)),
        }
      : { ...node, ...box };
  draft.put(updated);
  if (!resized) return updated;
  if (node.type === "group") {
    for (const child of draft.children(node.id, node.pageId)) {
      setNodeBox(draft, child, {
        x: child.x * sx,
        y: child.y * sy,
        w: child.w * sx,
        h: child.h * sy,
      });
    }
  } else if (node.type === "frame" && !node.layout) {
    const dw = box.w - node.w;
    const dh = box.h - node.h;
    for (const child of draft.children(node.id, node.pageId)) {
      const [x, w] = constrain(child.constraints?.h ?? "start", child.x, child.w, dw, sx);
      const [y, h] = constrain(child.constraints?.v ?? "start", child.y, child.h, dh, sy);
      setNodeBox(draft, child, { x, y, w, h });
    }
  }
  return updated;
}

function constrain(
  constraint: "start" | "end" | "center" | "stretch" | "scale",
  position: number,
  size: number,
  delta: number,
  scale: number,
): [number, number] {
  switch (constraint) {
    case "start":
      return [position, size];
    case "end":
      return [position + delta, size];
    case "center":
      return [position + delta / 2, size];
    case "stretch":
      return [position, Math.max(0, size + delta)];
    case "scale":
      return [position * scale, size * scale];
  }
}

const isContainer = (node: DesignNode | undefined): node is DesignNode =>
  node !== undefined && (node.type === "group" || isStackFrame(node));

/**
 * Re-runs stack layouts and group bounds affected by the touched records, deepest container first,
 * and stages the resolved geometry in the same draft so stored geometry is always what renders.
 */
export function settleLayout(draft: DesignDraft, touchedIds: Iterable<string>): void {
  const pending = new Set<string>();
  const enqueue = (id: string | null | undefined) => {
    if (id && isContainer(draft.node(id))) pending.add(id);
  };
  for (const id of touchedIds) {
    const node = draft.node(id);
    enqueue(id);
    enqueue(node?.parentId);
    const before = draft.base(id);
    if (before?.parentId !== node?.parentId) enqueue(before?.parentId);
  }

  let budget = 10_000;
  while (pending.size > 0 && budget-- > 0) {
    let deepest = "";
    let deepestDepth = -1;
    for (const id of pending) {
      const depth = ancestors(draft, id).length;
      if (depth > deepestDepth) {
        deepest = id;
        deepestDepth = depth;
      }
    }
    pending.delete(deepest);
    const container = draft.node(deepest);
    if (!container) continue;
    const outcome =
      container.type === "group" ? settleGroup(draft, container) : settleStack(draft, container);
    for (const id of outcome.resizedChildren) enqueue(id);
    if (outcome.changed) enqueue(container.parentId);
  }
}

interface SettleOutcome {
  readonly changed: boolean;
  readonly resizedChildren: readonly string[];
}

function settleStack(draft: DesignDraft, frame: DesignNode): SettleOutcome {
  if (!isStackFrame(frame)) return { changed: false, resizedChildren: [] };
  const flow = draft.children(frame.id, frame.pageId).filter(isStackFlowChild);
  const items = flow.map((child) => flowItem(draft, child));
  const stretched = stretchedHugDimension(draft, frame);
  const result = resolveStackLayout(
    frame.sizing && stretched ? { ...frame, sizing: fixedOn(frame.sizing, stretched) } : frame,
    items,
  );
  const resizedChildren: string[] = [];
  for (const child of flow) {
    const box = result.boxes.get(child.id);
    if (!box || sameRect(child, box)) continue;
    const sizeChanged = !near(child.w, box.w) || !near(child.h, box.h);
    setNodeBox(draft, child, box);
    if (sizeChanged) resizedChildren.push(child.id);
  }
  const resized = !near(frame.w, result.w) || !near(frame.h, result.h);
  if (resized) draft.put({ ...frame, w: result.w, h: result.h });
  const natural = stretched ? resolveStackLayout(frame, items)[stretched] : undefined;
  const parentStale = natural !== undefined && !near(natural, result[stretched!]);
  return { changed: resized || parentStale, resizedChildren };
}

/**
 * The dimension a parent stack stretches while this frame hugs it. The parent's stretch wins, so
 * the two never fight over that size; the frame's hugged size only feeds the parent's measure.
 */
function stretchedHugDimension(draft: DesignDraft, frame: DesignNode): "w" | "h" | null {
  if (!isStackFrame(frame) || frame.parentId === null || !isStackFlowChild(frame)) return null;
  const parent = draft.node(frame.parentId);
  if (!isStackFrame(parent) || parent.layout.align !== "stretch") return null;
  if (parent.layout.direction === "row") return frame.sizing?.v === "hug" ? "h" : null;
  return frame.sizing?.h === "hug" ? "w" : null;
}

function fixedOn(
  sizing: { readonly h: Sizing; readonly v: Sizing },
  dimension: "w" | "h",
): { readonly h: Sizing; readonly v: Sizing } {
  return dimension === "w" ? { ...sizing, h: "fixed" } : { ...sizing, v: "fixed" };
}

/** A stretched child that hugs offers its content size, so a hugging parent still fits it. */
function flowItem(draft: DesignDraft, child: DesignNode): StackItem {
  const stretched = stretchedHugDimension(draft, child);
  if (!stretched || !isStackFrame(child)) return child;
  const own = draft.children(child.id, child.pageId).filter(isStackFlowChild);
  const natural = resolveStackLayout(child, own);
  return stretched === "w" ? { ...child, w: natural.w } : { ...child, h: natural.h };
}

function settleGroup(draft: DesignDraft, group: DesignNode): SettleOutcome {
  const children = draft.children(group.id, group.pageId);
  if (children.length === 0) {
    draft.remove(group.id);
    return { changed: true, resizedChildren: [] };
  }
  const bounds = boundsOfPoints(
    children.flatMap((child) => boxCorners(nodeLocalMatrix(child), child.w, child.h)),
  );
  if (sameRect(bounds, { x: 0, y: 0, w: group.w, h: group.h })) {
    return { changed: false, resizedChildren: [] };
  }
  const center = applyMatrix(nodeLocalMatrix(group), {
    x: bounds.x + bounds.w / 2,
    y: bounds.y + bounds.h / 2,
  });
  draft.put({
    ...group,
    x: center.x - bounds.w / 2,
    y: center.y - bounds.h / 2,
    w: bounds.w,
    h: bounds.h,
  });
  if (!near(bounds.x, 0) || !near(bounds.y, 0)) {
    for (const child of children) {
      draft.put({ ...child, x: child.x - bounds.x, y: child.y - bounds.y });
    }
  }
  return { changed: true, resizedChildren: [] };
}
