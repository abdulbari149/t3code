import type { DesignAsset, DesignNode } from "@t3tools/contracts/designBoard";
import { emptyDesignChangeSet } from "@t3tools/shared/designBoard";

import { absoluteBox, ancestors, descendants, worldMatrix, type DesignDoc } from "./doc";
import { DesignDraft } from "./draft";
import { orderAt } from "./fractional";
import {
  applyMatrix,
  invertMatrix,
  matrixRotation,
  normalizeDegrees,
  unionRects,
  type Point,
} from "./geometry";
import { settleLayout } from "./layout";
import {
  liveInsertTarget,
  newDesignId,
  type DesignEdit,
  type InsertTarget,
  type OpContext,
} from "./ops";

/** Custom type for `DataTransfer.setData`; the same JSON also goes on text/plain with the marker. */
export const DESIGN_CLIPBOARD_MIME = "application/x-t3code-design+json";
const MARKER = "t3code/design-nodes@2";

/**
 * Copied subtrees. Roots carry world position and rotation (parentId null) so a paste can land in
 * any parent, page or board; asset records travel along for image fills.
 */
export interface DesignClipboard {
  readonly marker: typeof MARKER;
  readonly boardKey: string;
  readonly nodes: readonly DesignNode[];
  readonly assets: readonly DesignAsset[];
}

export function serializeClipboard(doc: DesignDoc, ids: readonly string[]): string | null {
  const set = new Set(ids);
  const roots = ids.filter(
    (id) => doc.node(id) && !ancestors(doc, id).some((node) => set.has(node.id)),
  );
  if (roots.length === 0) return null;
  const nodes: DesignNode[] = [];
  for (const id of roots) {
    const root = doc.node(id)!;
    const box = absoluteBox(doc, id)!;
    const placed: DesignNode = { ...root, parentId: null, x: box.x, y: box.y };
    nodes.push(
      box.rotation === 0 ? withoutRotation(placed) : { ...placed, rotation: box.rotation },
    );
    nodes.push(...descendants(doc, id));
  }
  const clipboard: DesignClipboard = {
    marker: MARKER,
    boardKey: doc.boardKey,
    nodes,
    assets: [...assetIdsOf(nodes)].flatMap((assetId) => doc.records.assets.get(assetId) ?? []),
  };
  return JSON.stringify(clipboard);
}

function assetIdsOf(nodes: readonly DesignNode[]): Set<string> {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (node.type === "image") ids.add(node.assetId);
    for (const paint of [...(node.fills ?? []), ...(node.strokes ?? []).map((s) => s.paint)]) {
      if (paint.type === "image") ids.add(paint.assetId);
    }
  }
  return ids;
}

function withoutRotation(node: DesignNode): DesignNode {
  const { rotation: _rotation, ...rest } = node;
  return rest as DesignNode;
}

/** Accepts our JSON only; records are re-validated by the server schema when sent. */
export function parseClipboard(text: string): DesignClipboard | null {
  if (!text.includes(MARKER)) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (
      typeof value !== "object" ||
      value === null ||
      !("marker" in value) ||
      value.marker !== MARKER ||
      !("nodes" in value) ||
      !Array.isArray(value.nodes)
    ) {
      return null;
    }
    return value as DesignClipboard;
  } catch {
    return null;
  }
}

export interface DesignPasteEdit extends DesignEdit {
  /**
   * Asset records the pasted nodes use that this board lacks (copied from another board). Their
   * bytes must be uploaded to this board before `changes` (which carries the records) is sent.
   */
  readonly requiredAssets: readonly DesignAsset[];
}

/**
 * Pastes with fresh ids into `target` (the page root if that parent is gone, nothing if the page
 * is gone), on top. With `at`
 * (world point) the pasted bundle is centered there; otherwise it keeps its copied world position.
 */
export function pasteClipboard(
  ctx: OpContext,
  clipboard: DesignClipboard,
  requested: InsertTarget,
  at?: Point,
): DesignPasteEdit {
  const draft = new DesignDraft(ctx.doc);
  const target = liveInsertTarget(draft, requested);
  if (!target) return { changes: emptyDesignChangeSet(), selection: [], requiredAssets: [] };
  const newId = ctx.newId ?? newDesignId;
  const ids = new Map<string, string>();
  for (const node of clipboard.nodes) ids.set(node.id, newId());
  const roots = clipboard.nodes.filter((node) => node.parentId === null || !ids.has(node.parentId));
  const bundle = unionRects(roots);
  const shift =
    at && bundle
      ? { x: at.x - (bundle.x + bundle.w / 2), y: at.y - (bundle.y + bundle.h / 2) }
      : { x: 0, y: 0 };
  const toParent =
    target.parentId === null ? null : invertMatrix(worldMatrix(draft, target.parentId));
  const siblings = draft.children(target.parentId, target.pageId);
  const index = Math.max(0, Math.min(target.index ?? siblings.length, siblings.length));
  const orders = orderAt(siblings, index, roots.length);
  const parentRotation = toParent ? matrixRotation(toParent) : 0;
  const rootIds = new Set(roots.map((root) => root.id));
  let rootIndex = 0;
  for (const node of clipboard.nodes) {
    const id = ids.get(node.id)!;
    if (!rootIds.has(node.id)) {
      draft.put({ ...node, id, pageId: target.pageId, parentId: ids.get(node.parentId!)! });
      continue;
    }
    const center = { x: node.x + node.w / 2 + shift.x, y: node.y + node.h / 2 + shift.y };
    const local = toParent ? applyMatrix(toParent, center) : center;
    const rotation = normalizeDegrees((node.rotation ?? 0) + parentRotation);
    const placed: DesignNode = {
      ...node,
      id,
      pageId: target.pageId,
      parentId: target.parentId,
      order: orders[rootIndex++]!,
      x: local.x - node.w / 2,
      y: local.y - node.h / 2,
    };
    draft.put(rotation === 0 ? withoutRotation(placed) : { ...placed, rotation });
  }
  settleLayout(draft, draft.touchedIds());
  const changes = draft.build(ctx.clock, ctx.replicaId);
  const used = assetIdsOf(clipboard.nodes);
  const requiredAssets = clipboard.assets.filter(
    (asset) => used.has(asset.id) && !ctx.doc.records.assets.has(asset.id),
  );
  return {
    changes: { ...changes, assets: requiredAssets },
    selection: roots.map((root) => ids.get(root.id)!),
    requiredAssets,
  };
}
