import {
  DesignEllipseNode,
  DesignFrameNode,
  DesignGroupNode,
  DesignImageNode,
  DesignNoteNode,
  DesignPathNode,
  DesignPolygonNode,
  DesignRectNode,
  DesignTextNode,
  type DesignChangeSet,
  type DesignNode,
  type DesignNodeType,
  type DesignPage,
} from "@t3tools/contracts/designBoard";
import { emptyDesignChangeSet, type DesignClock } from "@t3tools/shared/designBoard";

import {
  ancestors,
  descendants,
  isAncestorOf,
  parentWorldMatrix,
  worldBounds,
  worldMatrix,
  type DesignDoc,
  type DesignReader,
} from "./doc";
import { deepEqual, DesignDraft } from "./draft";
import { measureTextBox } from "./fonts";
import { orderAt, orderBetween } from "./fractional";
import {
  applyMatrix,
  boundsOfPoints,
  boxCorners,
  invertMatrix,
  matrixRotation,
  multiplyMatrix,
  nodeLocalMatrix,
  normalizeDegrees,
  unionRects,
  type Matrix,
  type Point,
  type Rect,
} from "./geometry";
import { isStackFrame, setNodeBox, settleLayout } from "./layout";

export interface OpContext {
  readonly doc: DesignDoc;
  readonly clock: DesignClock;
  /** Stamped into `rev.by`; one per client tab. */
  readonly replicaId: string;
  readonly newId?: () => string;
}

/**
 * Result of every op: records to apply locally and send, plus what to select afterwards
 * (new page ids for page ops that create one).
 */
export interface DesignEdit {
  readonly changes: DesignChangeSet;
  readonly selection: readonly string[];
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type UnionKeys<T> = T extends unknown ? keyof T : never;
type UnionValue<T, K extends PropertyKey> = T extends unknown
  ? K extends keyof T
    ? T[K]
    : never
  : never;

/** A node to create; position is in the target parent's coordinates. */
export type DesignNodeInput = DistributiveOmit<
  DesignNode,
  "id" | "rev" | "order" | "pageId" | "parentId"
> & { readonly id?: string };

/** Props to change. `undefined` removes an optional prop. Keys a node type lacks are ignored. */
export type DesignNodePatch = {
  readonly [
    K in Exclude<UnionKeys<DesignNode>, "id" | "rev" | "type" | "pageId" | "parentId" | "order">
  ]?: UnionValue<DesignNode, K> | undefined;
};

export interface InsertTarget {
  readonly pageId: string;
  readonly parentId: string | null;
  /** Position among the target's children, bottom (0) to top; defaults to the top. */
  readonly index?: number;
}

export type ReorderDirection = "forward" | "backward" | "front" | "back";
export type AlignEdge = "left" | "center" | "right" | "top" | "middle" | "bottom";

const NODE_FIELDS: Record<DesignNodeType, ReadonlySet<string>> = {
  frame: new Set(Object.keys(DesignFrameNode.fields)),
  group: new Set(Object.keys(DesignGroupNode.fields)),
  rect: new Set(Object.keys(DesignRectNode.fields)),
  ellipse: new Set(Object.keys(DesignEllipseNode.fields)),
  polygon: new Set(Object.keys(DesignPolygonNode.fields)),
  path: new Set(Object.keys(DesignPathNode.fields)),
  text: new Set(Object.keys(DesignTextNode.fields)),
  image: new Set(Object.keys(DesignImageNode.fields)),
  note: new Set(Object.keys(DesignNoteNode.fields)),
};

const PLACEHOLDER_REV = { at: 0, by: "draft" };

export function newDesignId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function finish(ctx: OpContext, draft: DesignDraft, selection: readonly string[]): DesignEdit {
  settleLayout(draft, draft.touchedIds());
  return { changes: draft.build(ctx.clock, ctx.replicaId), selection };
}

const noEdit = (selection: readonly string[] = []): DesignEdit => ({
  changes: emptyDesignChangeSet(),
  selection,
});

/** Drops ids that are missing or whose ancestor is also listed, keeping tree order. */
function topmostIds(reader: DesignReader, ids: readonly string[]): string[] {
  const set = new Set(ids);
  return ids.filter(
    (id) =>
      reader.node(id) !== undefined && !ancestors(reader, id).some((node) => set.has(node.id)),
  );
}

/** Sorts nodes into document order: page, then depth-first sibling order. */
function inTreeOrder(reader: DesignReader, ids: readonly string[]): string[] {
  const path = (id: string) =>
    [reader.node(id), ...ancestors(reader, id)]
      .flatMap((node) => (node ? [node.order + "\u0000" + node.id] : []))
      .toReversed();
  const paths = new Map(ids.map((id) => [id, path(id)]));
  return ids.toSorted((a, b) => {
    const pa = paths.get(a)!;
    const pb = paths.get(b)!;
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
      if (pa[i] !== pb[i]) return pa[i]! < pb[i]! ? -1 : 1;
    }
    return pa.length - pb.length;
  });
}

/** Order keys for `count` nodes inserted at `index` among the target's other children. */
function ordersAt(
  reader: DesignReader,
  target: InsertTarget,
  count: number,
  excluding: ReadonlySet<string> = new Set(),
): string[] {
  const siblings = reader
    .children(target.parentId, target.pageId)
    .filter((node) => !excluding.has(node.id));
  const index = Math.max(0, Math.min(target.index ?? siblings.length, siblings.length));
  return orderAt(siblings, index, count);
}

function indexAbove(reader: DesignReader, node: DesignNode): number {
  return reader.children(node.parentId, node.pageId).findIndex((n) => n.id === node.id) + 1;
}

/** Re-expresses a world transform in a new parent's space, keeping size. */
function placeInParent(
  node: DesignNode,
  world: Matrix,
  newParentWorld: Matrix,
): { x: number; y: number; rotation: number } {
  const local = multiplyMatrix(invertMatrix(newParentWorld), world);
  const center = applyMatrix(local, { x: node.w / 2, y: node.h / 2 });
  return { x: center.x - node.w / 2, y: center.y - node.h / 2, rotation: matrixRotation(local) };
}

function withRotation<T extends DesignNode>(node: T, rotation: number): T {
  const normalized = normalizeDegrees(rotation);
  if (normalized !== 0) return { ...node, rotation: normalized };
  const { rotation: _removed, ...rest } = node;
  return rest as T;
}

function worldDeltaToLocal(reader: DesignReader, node: DesignNode, delta: Point): Point {
  const inverse = invertMatrix(parentWorldMatrix(reader, node));
  return {
    x: inverse[0] * delta.x + inverse[2] * delta.y,
    y: inverse[1] * delta.x + inverse[3] * delta.y,
  };
}

function moveByWorld(draft: DesignDraft, node: DesignNode, delta: Point): void {
  if (delta.x === 0 && delta.y === 0) return;
  const local = worldDeltaToLocal(draft, node, delta);
  draft.put({ ...node, x: node.x + local.x, y: node.y + local.y });
}

function moveSubtreeToPage(draft: DesignDraft, node: DesignNode, pageId: string): void {
  if (node.pageId === pageId) return;
  for (const child of descendants(draft, node.id)) draft.put({ ...child, pageId });
}

function patchNode(node: DesignNode, patch: DesignNodePatch): DesignNode {
  const fields = NODE_FIELDS[node.type];
  const next: Record<string, unknown> = { ...node };
  for (const [key, value] of Object.entries(patch)) {
    if (!fields.has(key)) continue;
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as DesignNode;
}

/** Whether `parentId` can take children on `pageId`; a gesture's target may be gone by commit. */
function isLiveParent(draft: DesignDraft, target: InsertTarget): boolean {
  if (!draft.page(target.pageId)) return false;
  if (target.parentId === null) return true;
  return draft.node(target.parentId)?.pageId === target.pageId;
}

/**
 * A target whose parent was deleted (or moved page) meanwhile falls back to the page root; one
 * whose page was deleted is null.
 */
export function liveInsertTarget(draft: DesignDraft, target: InsertTarget): InsertTarget | null {
  if (!draft.page(target.pageId)) return null;
  return isLiveParent(draft, target) ? target : { pageId: target.pageId, parentId: null };
}

/** Nothing is created when the target page was deleted meanwhile. */
export function createNode(
  ctx: OpContext,
  input: DesignNodeInput,
  requested: InsertTarget,
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const target = liveInsertTarget(draft, requested);
  if (!target) return noEdit();
  const id = input.id ?? (ctx.newId ?? newDesignId)();
  const [order] = ordersAt(draft, target, 1);
  draft.put({
    ...input,
    id,
    pageId: target.pageId,
    parentId: target.parentId,
    order: order!,
    rev: PLACEHOLDER_REV,
  } as DesignNode);
  return finish(ctx, draft, [id]);
}

function updateNodes(
  ctx: OpContext,
  ids: readonly string[],
  update: (node: DesignNode) => DesignNode,
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  for (const id of ids) {
    const node = draft.node(id);
    if (node) draft.put(update(node));
  }
  return finish(ctx, draft, ids);
}

/** Auto-sizing text refits when its text, font or sizing mode changes, unless the patch sizes it. */
export const setNodeProps = (ctx: OpContext, ids: readonly string[], patch: DesignNodePatch) =>
  updateNodes(ctx, ids, (node) => refitText(node, patchNode(node, patch), patch));

function refitText(before: DesignNode, after: DesignNode, patch: DesignNodePatch): DesignNode {
  if (after.type !== "text" || before.type !== "text") return after;
  if (patch.w !== undefined || patch.h !== undefined) return after;
  const unchanged =
    after.text === before.text &&
    after.autoSize === before.autoSize &&
    deepEqual(after.font, before.font);
  if (unchanged) return after;
  const size = measureTextBox(after);
  return size ? { ...after, ...size } : after;
}

/** Moves by a world-space delta, whatever the rotation of each node's ancestors. */
export function moveNodes(ctx: OpContext, ids: readonly string[], delta: Point): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  for (const id of topmostIds(draft, ids)) moveByWorld(draft, draft.node(id)!, delta);
  return finish(ctx, draft, ids);
}

/**
 * Moves by a world-space delta and drops into `target` in one edit. Reparenting reads the dragged
 * position before layout settles, so a node dragged out of a stack lands where it was dropped
 * instead of where its old stack would have snapped it.
 */
export function moveAndReparentNodes(
  ctx: OpContext,
  ids: readonly string[],
  delta: Point,
  target: InsertTarget,
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const moving = topmostIds(draft, ids);
  for (const id of moving) moveByWorld(draft, draft.node(id)!, delta);
  const stays = moving.every((id) => {
    const node = draft.node(id)!;
    return node.parentId === target.parentId && node.pageId === target.pageId;
  });
  if (!stays) reparentInto(draft, moving, target);
  return finish(ctx, draft, ids);
}

/**
 * Sets a node's box in its parent's coordinates. Children follow (constraints, group scaling), a
 * stack child that was hug or fill becomes fixed on the changed axis, and text stops auto-sizing.
 */
export function resizeNode(ctx: OpContext, id: string, box: Rect): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const node = draft.node(id);
  if (!node) return noEdit();
  const widthChanged = box.w !== node.w;
  const heightChanged = box.h !== node.h;
  const resized = setNodeBox(draft, node, {
    x: box.x,
    y: box.y,
    w: Math.max(0, box.w),
    h: Math.max(0, box.h),
  });
  let next = resized;
  if (next.sizing && (widthChanged || heightChanged)) {
    next = {
      ...next,
      sizing: {
        h: widthChanged ? "fixed" : next.sizing.h,
        v: heightChanged ? "fixed" : next.sizing.v,
      },
    };
  }
  if (next.type === "text" && next.autoSize !== "fixed" && (widthChanged || heightChanged)) {
    next = { ...next, autoSize: heightChanged ? "fixed" : "height" };
  }
  if (next !== resized) draft.put(next);
  return finish(ctx, draft, [id]);
}

/**
 * Scales a multi-selection from one world rect to another (the selection box handles): each node's
 * world center and size scale with the box.
 */
export function scaleNodes(
  ctx: OpContext,
  ids: readonly string[],
  from: Rect,
  to: Rect,
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const sx = from.w === 0 ? 1 : to.w / from.w;
  const sy = from.h === 0 ? 1 : to.h / from.h;
  for (const id of topmostIds(draft, ids)) {
    const node = draft.node(id)!;
    const center = applyMatrix(worldMatrix(draft, id), { x: node.w / 2, y: node.h / 2 });
    const scaled = { x: to.x + (center.x - from.x) * sx, y: to.y + (center.y - from.y) * sy };
    const local = applyMatrix(invertMatrix(parentWorldMatrix(draft, node)), scaled);
    const w = Math.abs(node.w * sx);
    const h = Math.abs(node.h * sy);
    setNodeBox(draft, node, { x: local.x - w / 2, y: local.y - h / 2, w, h });
  }
  return finish(ctx, draft, ids);
}

/** Rotates by `degrees`; with `pivot` (world point) the nodes also orbit it, as a selection does. */
export function rotateNodes(
  ctx: OpContext,
  ids: readonly string[],
  degrees: number,
  pivot?: Point,
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  for (const id of topmostIds(draft, ids)) {
    let node = withRotation(draft.node(id)!, (draft.node(id)!.rotation ?? 0) + degrees);
    if (pivot) {
      const current = draft.node(id)!;
      const center = applyMatrix(worldMatrix(draft, id), { x: current.w / 2, y: current.h / 2 });
      const dx = center.x - pivot.x;
      const dy = center.y - pivot.y;
      const orbit = { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
      const local = applyMatrix(invertMatrix(parentWorldMatrix(draft, current)), orbit);
      node = { ...node, x: local.x - node.w / 2, y: local.y - node.h / 2 };
    }
    draft.put(node);
  }
  return finish(ctx, draft, ids);
}

/** Nodes stay where they are when the target parent no longer exists. */
function reparentInto(draft: DesignDraft, ids: readonly string[], target: InsertTarget): string[] {
  if (!isLiveParent(draft, target)) return [];
  const moving = inTreeOrder(draft, topmostIds(draft, ids)).filter(
    (id) =>
      id !== target.parentId && !(target.parentId && isAncestorOf(draft, id, target.parentId)),
  );
  if (moving.length === 0) return [];
  const orders = ordersAt(draft, target, moving.length, new Set(moving));
  const targetWorld = target.parentId === null ? undefined : worldMatrix(draft, target.parentId);
  const worlds = new Map(moving.map((id) => [id, worldMatrix(draft, id)]));
  moving.forEach((id, index) => {
    const node = draft.node(id)!;
    const placement = placeInParent(node, worlds.get(id)!, targetWorld ?? [1, 0, 0, 1, 0, 0]);
    moveSubtreeToPage(draft, node, target.pageId);
    draft.put(
      withRotation(
        {
          ...node,
          pageId: target.pageId,
          parentId: target.parentId,
          order: orders[index]!,
          x: placement.x,
          y: placement.y,
        },
        placement.rotation,
      ),
    );
  });
  return moving;
}

/** Moves nodes into another parent (or page) keeping their place on screen. */
export function reparentNodes(
  ctx: OpContext,
  ids: readonly string[],
  target: InsertTarget,
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  return finish(ctx, draft, reparentInto(draft, ids, target));
}

export function reorderNodes(
  ctx: OpContext,
  ids: readonly string[],
  direction: ReorderDirection,
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const selected = new Set(topmostIds(draft, ids));
  const parents = new Map<string, DesignNode>();
  for (const id of selected) {
    const node = draft.node(id)!;
    parents.set(`${node.pageId}\u0000${node.parentId ?? ""}`, node);
  }
  for (const sample of parents.values()) {
    const siblings = [...draft.children(sample.parentId, sample.pageId)];
    let arranged = siblings;
    if (direction === "front" || direction === "back") {
      const picked = siblings.filter((node) => selected.has(node.id));
      const rest = siblings.filter((node) => !selected.has(node.id));
      arranged = direction === "front" ? [...rest, ...picked] : [...picked, ...rest];
    } else if (direction === "forward") {
      for (let i = arranged.length - 2; i >= 0; i--) {
        if (selected.has(arranged[i]!.id) && !selected.has(arranged[i + 1]!.id)) {
          [arranged[i], arranged[i + 1]] = [arranged[i + 1]!, arranged[i]!];
        }
      }
    } else {
      for (let i = 1; i < arranged.length; i++) {
        if (selected.has(arranged[i]!.id) && !selected.has(arranged[i - 1]!.id)) {
          [arranged[i], arranged[i - 1]] = [arranged[i - 1]!, arranged[i]!];
        }
      }
    }
    assignRunOrders(draft, arranged, selected);
  }
  return finish(ctx, draft, ids);
}

/** Gives each run of selected nodes keys between its unselected neighbours (which keep theirs). */
function assignRunOrders(
  draft: DesignDraft,
  arranged: readonly DesignNode[],
  selected: ReadonlySet<string>,
): void {
  let i = 0;
  while (i < arranged.length) {
    if (!selected.has(arranged[i]!.id)) {
      i++;
      continue;
    }
    let end = i;
    while (end < arranged.length && selected.has(arranged[end]!.id)) end++;
    const below = arranged[i - 1]?.order ?? null;
    const above = arranged[end]?.order ?? null;
    const unchanged = arranged
      .slice(i, end)
      .every(
        (node, k, run) =>
          (below === null || node.order > below) &&
          (above === null || node.order < above) &&
          (k === 0 || node.order > run[k - 1]!.order),
      );
    if (!unchanged) {
      const orders = orderAt([...arranged.slice(0, i), ...arranged.slice(end)], i, end - i);
      arranged.slice(i, end).forEach((node, k) => draft.put({ ...node, order: orders[k]! }));
    }
    i = end;
  }
}

/** Where a wrapper for these nodes goes: in the parent of the topmost one, just above it. */
function wrapperTarget(draft: DesignDraft, ids: readonly string[]): InsertTarget | null {
  const top = draft.node(ids[ids.length - 1]!);
  if (!top) return null;
  return { pageId: top.pageId, parentId: top.parentId, index: indexAbove(draft, top) };
}

function boundsInParent(draft: DesignDraft, ids: readonly string[], parentId: string | null): Rect {
  const toParent =
    parentId === null ? ([1, 0, 0, 1, 0, 0] as Matrix) : invertMatrix(worldMatrix(draft, parentId));
  return boundsOfPoints(
    ids.flatMap((id) => {
      const node = draft.node(id)!;
      return boxCorners(multiplyMatrix(toParent, worldMatrix(draft, id)), node.w, node.h);
    }),
  );
}

function wrap(
  ctx: OpContext,
  draft: DesignDraft,
  ids: readonly string[],
  make: (target: InsertTarget, order: string, bounds: Rect, id: string) => DesignNode,
): string | null {
  const members = inTreeOrder(draft, topmostIds(draft, ids));
  const target = wrapperTarget(draft, members);
  if (!target) return null;
  const id = (ctx.newId ?? newDesignId)();
  const [order] = ordersAt(draft, target, 1);
  draft.put(make(target, order!, boundsInParent(draft, members, target.parentId), id));
  reparentInto(draft, members, { pageId: target.pageId, parentId: id });
  return id;
}

export function groupNodes(ctx: OpContext, ids: readonly string[]): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const id = wrap(ctx, draft, ids, (target, order, bounds, groupId) => ({
    type: "group",
    id: groupId,
    pageId: target.pageId,
    parentId: target.parentId,
    order,
    name: "Group",
    ...bounds,
    rev: PLACEHOLDER_REV,
  }));
  return id ? finish(ctx, draft, [id]) : noEdit(ids);
}

/** Dissolves groups (and frames) into their parent, keeping children where they are on screen. */
export function ungroupNodes(ctx: OpContext, ids: readonly string[]): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const released: string[] = [];
  for (const id of topmostIds(draft, ids)) {
    const container = draft.node(id)!;
    if (container.type !== "group" && container.type !== "frame") continue;
    const children = draft.children(container.id, container.pageId).map((child) => child.id);
    released.push(
      ...reparentInto(draft, children, {
        pageId: container.pageId,
        parentId: container.parentId,
        index: indexAbove(draft, container),
      }),
    );
    draft.remove(container.id);
  }
  return finish(ctx, draft, released);
}

export function frameSelection(ctx: OpContext, ids: readonly string[]): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const id = wrap(ctx, draft, ids, (target, order, bounds, frameId) => ({
    type: "frame",
    id: frameId,
    pageId: target.pageId,
    parentId: target.parentId,
    order,
    name: "Frame",
    ...bounds,
    rev: PLACEHOLDER_REV,
  }));
  return id ? finish(ctx, draft, [id]) : noEdit(ids);
}

/**
 * Puts nodes in a stack: a lone group or frame becomes a stack over its own children, anything
 * else is wrapped in a new hugging frame. Direction, gap and padding are read from the current
 * arrangement, and the children reflow in the same edit.
 */
export function wrapInStack(ctx: OpContext, ids: readonly string[]): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const lone = ids.length === 1 ? draft.node(ids[0]!) : undefined;
  if (lone?.type === "group" || (lone?.type === "frame" && !lone.layout)) {
    const children = draft.children(lone.id, lone.pageId).filter((child) => !child.hidden);
    const inferred = inferStack(children.map((child) => ({ id: child.id, ...childRect(child) })));
    const padding =
      children.length > 0 ? inferPadding(lone, children) : ([16, 16, 16, 16] as const);
    reorderBy(draft, children, inferred.sorted);
    draft.put({
      ...lone,
      type: "frame",
      layout: { ...inferred.layout, padding: [...padding] as [number, number, number, number] },
      sizing: { h: "hug", v: "hug" },
    });
    return finish(ctx, draft, [lone.id]);
  }
  const members = topmostIds(draft, ids);
  if (members.length === 0) return noEdit(ids);
  const rects = members.map((id) => ({ id, ...worldBounds(draft, id)! }));
  const inferred = inferStack(rects);
  const id = wrap(ctx, draft, members, (target, order, bounds, frameId) => ({
    type: "frame",
    id: frameId,
    pageId: target.pageId,
    parentId: target.parentId,
    order,
    name: "Stack",
    ...bounds,
    layout: { ...inferred.layout, padding: [0, 0, 0, 0] },
    sizing: { h: "hug", v: "hug" },
    rev: PLACEHOLDER_REV,
  }));
  if (!id) return noEdit(ids);
  reorderBy(draft, draft.children(id, draft.node(id)!.pageId), inferred.sorted);
  return finish(ctx, draft, [id]);
}

function childRect(node: DesignNode): Rect {
  return boundsOfPoints(boxCorners(nodeLocalMatrix(node), node.w, node.h));
}

function inferStack(rects: readonly (Rect & { readonly id: string })[]): {
  layout: { direction: "row" | "column"; gap: number; justify: "start"; align: "start" };
  sorted: string[];
} {
  const spreadX = spread(rects.map((r) => r.x + r.w / 2));
  const spreadY = spread(rects.map((r) => r.y + r.h / 2));
  const row = spreadX >= spreadY;
  const sorted = rects.toSorted((a, b) => (row ? a.x - b.x : a.y - b.y));
  const gaps = sorted
    .slice(1)
    .map((r, i) =>
      row ? r.x - (sorted[i]!.x + sorted[i]!.w) : r.y - (sorted[i]!.y + sorted[i]!.h),
    );
  const gap = gaps.length === 0 ? 8 : Math.max(0, Math.round(median(gaps)));
  return {
    layout: { direction: row ? "row" : "column", gap, justify: "start", align: "start" },
    sorted: sorted.map((r) => r.id),
  };
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const spread = (values: readonly number[]) =>
  values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);

function inferPadding(frame: DesignNode, children: readonly DesignNode[]): readonly number[] {
  const bounds = unionRects(children.map(childRect))!;
  return [
    Math.max(0, Math.round(bounds.y)),
    Math.max(0, Math.round(frame.w - bounds.x - bounds.w)),
    Math.max(0, Math.round(frame.h - bounds.y - bounds.h)),
    Math.max(0, Math.round(bounds.x)),
  ];
}

function reorderBy(draft: DesignDraft, siblings: readonly DesignNode[], ids: readonly string[]) {
  const orders = orderBetween(null, null, ids.length);
  const byId = new Map(siblings.map((node) => [node.id, node]));
  ids.forEach((id, index) => {
    const node = draft.node(id) ?? byId.get(id);
    if (node) draft.put({ ...node, order: orders[index]! });
  });
}

/** Tombstones the nodes and everything under them. Groups left empty go too. */
export function deleteNodes(ctx: OpContext, ids: readonly string[]): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  for (const id of topmostIds(draft, ids)) {
    for (const child of descendants(draft, id)) draft.remove(child.id);
    draft.remove(id);
  }
  return finish(ctx, draft, []);
}

/**
 * Copies of a subtree with fresh ids. The root keeps its parent and position; callers override
 * them. Children keep their relative order keys.
 */
function cloneSubtree(reader: DesignReader, rootId: string, newId: () => string): DesignNode[] {
  const root = reader.node(rootId);
  if (!root) return [];
  const ids = new Map<string, string>([[root.id, newId()]]);
  const all = [root, ...descendants(reader, rootId)];
  for (const node of all) if (!ids.has(node.id)) ids.set(node.id, newId());
  return all.map((node) => ({
    ...node,
    id: ids.get(node.id)!,
    parentId: node.id === root.id ? node.parentId : ids.get(node.parentId!)!,
  }));
}

/** Copies each node just above itself, offset by `offset` (ignored inside a stack). */
export function duplicateNodes(
  ctx: OpContext,
  ids: readonly string[],
  offset: Point = { x: 10, y: 10 },
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const newId = ctx.newId ?? newDesignId;
  const created: string[] = [];
  for (const id of inTreeOrder(draft, topmostIds(draft, ids))) {
    const original = draft.node(id)!;
    const index = indexAbove(draft, original);
    const [order] = ordersAt(
      draft,
      {
        pageId: original.pageId,
        parentId: original.parentId,
        index,
      },
      1,
    );
    const clones = cloneSubtree(draft, id, newId);
    const inStack = isStackFrame(
      original.parentId === null ? undefined : draft.node(original.parentId),
    );
    const local = inStack ? { x: 0, y: 0 } : worldDeltaToLocal(draft, original, offset);
    clones.forEach((clone, k) => {
      draft.put(
        k === 0 ? { ...clone, order: order!, x: clone.x + local.x, y: clone.y + local.y } : clone,
      );
    });
    created.push(clones[0]!.id);
  }
  return finish(ctx, draft, created);
}

function selectionBounds(draft: DesignDraft, ids: readonly string[]) {
  return unionRects(ids.flatMap((id) => worldBounds(draft, id) ?? []));
}

/** A lone group stands for its children (align/distribute inside it right after grouping). */
function loneGroup(draft: DesignDraft, members: readonly string[]): DesignNode | undefined {
  const lone = members.length === 1 ? draft.node(members[0]!) : undefined;
  return lone?.type === "group" ? lone : undefined;
}

const childIds = (draft: DesignDraft, node: DesignNode) =>
  draft.children(node.id, node.pageId).map((child) => child.id);

/**
 * Aligns to the selection's bounds; a single node aligns to its parent's box (no-op at page root),
 * and a single group aligns its children to its own box.
 */
export function alignNodes(ctx: OpContext, ids: readonly string[], edge: AlignEdge): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const topmost = topmostIds(draft, ids);
  const group = loneGroup(draft, topmost);
  const members = group ? childIds(draft, group) : topmost;
  let bounds: Rect | null;
  if (group) {
    bounds = worldBounds(draft, group.id);
  } else if (members.length === 1) {
    const parentId = draft.node(members[0]!)!.parentId;
    bounds = parentId === null ? null : worldBounds(draft, parentId);
  } else {
    bounds = selectionBounds(draft, members);
  }
  if (!bounds) return noEdit(ids);
  for (const id of members) {
    const box = worldBounds(draft, id)!;
    const delta = { x: 0, y: 0 };
    if (edge === "left") delta.x = bounds.x - box.x;
    if (edge === "center") delta.x = bounds.x + bounds.w / 2 - (box.x + box.w / 2);
    if (edge === "right") delta.x = bounds.x + bounds.w - (box.x + box.w);
    if (edge === "top") delta.y = bounds.y - box.y;
    if (edge === "middle") delta.y = bounds.y + bounds.h / 2 - (box.y + box.h / 2);
    if (edge === "bottom") delta.y = bounds.y + bounds.h - (box.y + box.h);
    moveByWorld(draft, draft.node(id)!, delta);
  }
  return finish(ctx, draft, ids);
}

/**
 * Equal gaps between three or more nodes (a lone group's children), keeping the outermost two in
 * place.
 */
export function distributeNodes(
  ctx: OpContext,
  ids: readonly string[],
  axis: "horizontal" | "vertical",
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const topmost = topmostIds(draft, ids);
  const group = loneGroup(draft, topmost);
  const members = group ? childIds(draft, group) : topmost;
  if (members.length < 3) return noEdit(ids);
  const horizontal = axis === "horizontal";
  const boxes = members
    .map((id) => ({ id, box: worldBounds(draft, id)! }))
    .toSorted((a, b) => (horizontal ? a.box.x - b.box.x : a.box.y - b.box.y));
  const first = boxes[0]!.box;
  const last = boxes[boxes.length - 1]!.box;
  const start = horizontal ? first.x : first.y;
  const end = horizontal ? last.x + last.w : last.y + last.h;
  const total = boxes.reduce((sum, { box }) => sum + (horizontal ? box.w : box.h), 0);
  const gap = (end - start - total) / (boxes.length - 1);
  let cursor = start;
  for (const { id, box } of boxes) {
    const current = horizontal ? box.x : box.y;
    moveByWorld(
      draft,
      draft.node(id)!,
      horizontal ? { x: cursor - current, y: 0 } : { x: 0, y: cursor - current },
    );
    cursor += (horizontal ? box.w : box.h) + gap;
  }
  return finish(ctx, draft, ids);
}

export function createPage(ctx: OpContext, name: string, afterPageId?: string): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const pages = draft.pages();
  const afterIndex = afterPageId
    ? pages.findIndex((page) => page.id === afterPageId)
    : pages.length - 1;
  const [order] = orderAt(pages, afterIndex + 1);
  const id = (ctx.newId ?? newDesignId)();
  draft.putPage({ id, name, order: order!, rev: PLACEHOLDER_REV });
  return { changes: draft.build(ctx.clock, ctx.replicaId), selection: [id] };
}

export function updatePage(
  ctx: OpContext,
  pageId: string,
  patch: { readonly name?: string; readonly background?: string | undefined },
): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const page = draft.page(pageId);
  if (!page) return noEdit();
  const next: Record<string, unknown> = { ...page };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  draft.putPage(next as DesignPage);
  return { changes: draft.build(ctx.clock, ctx.replicaId), selection: [pageId] };
}

export const renamePage = (ctx: OpContext, pageId: string, name: string) =>
  updatePage(ctx, pageId, { name });

export function duplicatePage(ctx: OpContext, pageId: string, name?: string): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const page = draft.page(pageId);
  if (!page) return noEdit();
  const newId = ctx.newId ?? newDesignId;
  const pages = draft.pages();
  const index = pages.findIndex((p) => p.id === pageId);
  const [order] = orderAt(pages, index + 1);
  const id = newId();
  draft.putPage({ ...page, id, name: name ?? `${page.name} copy`, order: order! });
  for (const root of draft.children(null, pageId)) {
    for (const clone of cloneSubtree(draft, root.id, newId)) draft.put({ ...clone, pageId: id });
  }
  return { changes: draft.build(ctx.clock, ctx.replicaId), selection: [id] };
}

/** Tombstones the page and its nodes. The last page cannot be deleted. */
export function deletePage(ctx: OpContext, pageId: string): DesignEdit {
  const draft = new DesignDraft(ctx.doc);
  const pages = draft.pages();
  if (pages.length <= 1 || !draft.page(pageId)) return noEdit();
  draft.removePage(pageId);
  for (const node of ctx.doc.records.nodes.values()) {
    if (node.pageId === pageId) draft.remove(node.id);
  }
  const index = pages.findIndex((page) => page.id === pageId);
  const fallback = pages[index + 1] ?? pages[index - 1];
  return {
    changes: draft.build(ctx.clock, ctx.replicaId),
    selection: fallback ? [fallback.id] : [],
  };
}
