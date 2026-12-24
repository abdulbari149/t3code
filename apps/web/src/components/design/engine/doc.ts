import type {
  DesignBoardDocument,
  DesignChangeSet,
  DesignNode,
  DesignPage,
} from "@t3tools/contracts/designBoard";
import {
  compareDesignOrder,
  effectiveDesignParents,
  mergeDesignChangesInto,
  type DesignRecordIndex,
} from "@t3tools/shared/designBoard";

import {
  IDENTITY_MATRIX,
  applyMatrix,
  boundsOfPoints,
  boxCorners,
  invertMatrix,
  matrixRotation,
  multiplyMatrix,
  nodeLocalMatrix,
  type Box,
  type Matrix,
  type Point,
  type Rect,
} from "./geometry";
import { LayeredMap } from "./layeredMap";

/** What tree queries need; both `DesignDoc` and an in-progress `DesignDraft` provide it. */
export interface DesignReader {
  node(id: string): DesignNode | undefined;
  /** Children sorted bottom to top (render order). `parentId` null means the page root. */
  children(parentId: string | null, pageId: string): readonly DesignNode[];
}

/** An indexed, immutable board snapshot. `applyChanges` returns a new one. */
export interface DesignDoc extends DesignReader {
  readonly boardKey: string;
  readonly serverRev: number;
  readonly records: Readonly<DesignRecordIndex>;
  /** Live pages sorted by order. */
  readonly pages: readonly DesignPage[];
  page(id: string): DesignPage | undefined;
}

export const childKey = (parentId: string | null, pageId: string) =>
  parentId ?? `\u0000page:${pageId}`;

const nodeKey = (node: DesignNode) => childKey(node.parentId, node.pageId);

function sortedPages(pages: ReadonlyMap<string, DesignPage>): DesignPage[] {
  return [...pages.values()].toSorted(compareDesignOrder);
}

/**
 * The drawn tree, derived with `effectiveDesignParents`: nodes whose stored parent is missing, on
 * another page, or closes a cycle are shown at the page root. `detached` holds those nodes as the
 * doc presents them (parentId null), so every reader and op sees one acyclic tree.
 */
interface Tree {
  readonly detached: ReadonlyMap<string, DesignNode>;
  /** Members of broken cycles: a rev change on one can move the break, so edits to them rebuild. */
  readonly cycleMembers: ReadonlySet<string>;
}

interface DocState {
  readonly childLists: Map<string, readonly DesignNode[]>;
  readonly tree: Tree;
}

// Shared so `children()` of a leaf is referentially stable (useSyncExternalStore snapshots).
const NO_CHILDREN: readonly DesignNode[] = [];
const EMPTY_TREE: Tree = { detached: new Map(), cycleMembers: new Set() };
const stateOf = new WeakMap<DesignDoc, DocState>();

function buildDoc(
  boardKey: string,
  serverRev: number,
  records: DesignRecordIndex,
  state: DocState,
  pages: readonly DesignPage[],
): DesignDoc {
  const { childLists, tree } = state;
  const doc: DesignDoc = {
    boardKey,
    serverRev,
    records,
    pages,
    node: (id) => tree.detached.get(id) ?? records.nodes.get(id),
    page: (id) => records.pages.get(id),
    children: (parentId, pageId) => childLists.get(childKey(parentId, pageId)) ?? NO_CHILDREN,
  };
  stateOf.set(doc, state);
  return doc;
}

/** True when every stored parent exists on the node's page and no cycle exists (the norm). */
function isPlainTree(nodes: ReadonlyMap<string, DesignNode>): boolean {
  const walkOf = new Map<string, number>();
  let walk = 0;
  for (const start of nodes.values()) {
    walk++;
    for (let node = start; !walkOf.has(node.id);) {
      walkOf.set(node.id, walk);
      if (node.parentId === null) break;
      const parent = nodes.get(node.parentId);
      if (!parent || parent.pageId !== node.pageId || walkOf.get(parent.id) === walk) return false;
      node = parent;
    }
  }
  return true;
}

/** Full derivation. Reuses `previous` views for nodes that stay detached and did not change. */
function deriveTree(nodes: ReadonlyMap<string, DesignNode>, previous: Tree | null): Tree {
  if (isPlainTree(nodes)) return EMPTY_TREE;
  const detached = new Map<string, DesignNode>();
  const cycleMembers = new Set<string>();
  for (const [id, parentId] of effectiveDesignParents(nodes)) {
    const node = nodes.get(id)!;
    if (parentId === node.parentId) continue;
    const view = previous?.detached.get(id);
    detached.set(id, view && view.rev === node.rev ? view : { ...node, parentId: null });
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    if (parent === undefined || parent.pageId !== node.pageId) continue;
    // Not an orphan, so this node broke a cycle: its stored parent chain loops back to it.
    cycleMembers.add(id);
    for (let cursor = parent; cursor.id !== id && !cycleMembers.has(cursor.id);) {
      cycleMembers.add(cursor.id);
      const next = cursor.parentId === null ? undefined : nodes.get(cursor.parentId);
      if (!next) break;
      cursor = next;
    }
  }
  return detached.size === 0 ? EMPTY_TREE : { detached, cycleMembers };
}

/**
 * The tree after `changed` records were merged into `nodes`, without a full derivation when the
 * change cannot alter anyone else's effective parent (the common case: moves, styling, ops that
 * keep the tree valid). Null means "derive from scratch".
 */
function updateTree(
  before: DesignDoc,
  tree: Tree,
  nodes: ReadonlyMap<string, DesignNode>,
  changed: ReadonlySet<string>,
): Tree | null {
  let structural = false;
  for (const id of changed) {
    if (tree.cycleMembers.has(id)) return null;
    const prev = before.records.nodes.get(id);
    const next = nodes.get(id);
    if (!prev || !next || prev.parentId !== next.parentId || prev.pageId !== next.pageId) {
      structural = true;
    }
  }
  if (!structural) {
    if (![...changed].some((id) => tree.detached.has(id))) return tree;
    const detached = new Map(tree.detached);
    for (const id of changed) {
      if (detached.has(id)) detached.set(id, { ...nodes.get(id)!, parentId: null });
    }
    return { detached, cycleMembers: tree.cycleMembers };
  }
  // A structural change with orphans around could re-attach one; let the full pass decide.
  if (tree.detached.size > 0) return null;
  const check = new Set(changed);
  for (const id of changed) {
    const prev = before.records.nodes.get(id);
    const next = nodes.get(id);
    if (prev && (!next || next.pageId !== prev.pageId)) {
      for (const child of before.children(id, prev.pageId)) check.add(child.id);
    }
  }
  for (const id of check) {
    const node = nodes.get(id);
    if (!node || node.parentId === null) continue;
    const parent = nodes.get(node.parentId);
    if (!parent || parent.pageId !== node.pageId) return null;
    let steps = 0;
    for (let cursor: DesignNode | undefined = parent; cursor;) {
      if (cursor.id === id || ++steps > nodes.size) return null;
      cursor = cursor.parentId === null ? undefined : nodes.get(cursor.parentId);
    }
  }
  return tree;
}

function freshRecords(): DesignRecordIndex {
  return { pages: new Map(), nodes: new Map(), tombstones: new Map(), assets: new Map() };
}

export function createDesignDoc(document: DesignBoardDocument): DesignDoc {
  const records = freshRecords();
  mergeDesignChangesInto(records, document);
  const tree = deriveTree(records.nodes, null);
  const childLists = new Map<string, DesignNode[]>();
  for (const raw of records.nodes.values()) {
    const node = tree.detached.get(raw.id) ?? raw;
    const key = nodeKey(node);
    const list = childLists.get(key);
    if (list) list.push(node);
    else childLists.set(key, [node]);
  }
  for (const list of childLists.values()) list.sort(compareDesignOrder);
  return buildDoc(
    document.boardKey,
    document.serverRev,
    records,
    { childLists, tree },
    sortedPages(records.pages),
  );
}

/** Index of `node` in a list sorted by `compareDesignOrder`, or -1. */
function indexIn(list: readonly DesignNode[], node: DesignNode): number {
  let low = 0;
  let high = list.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const order = compareDesignOrder(list[mid]!, node);
    if (order === 0) return mid;
    if (order < 0) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
}

/**
 * Merges a change set last-writer-wins per record and returns the new snapshot plus the records
 * that actually changed it. Record maps, child lists and the derived tree are shared with the
 * previous snapshot wherever the change leaves them alone, so a drag preview costs its own size.
 */
export function applyChanges(
  doc: DesignDoc,
  changes: DesignChangeSet,
  serverRev = doc.serverRev,
): { readonly doc: DesignDoc; readonly accepted: DesignChangeSet } {
  const state = stateOf.get(doc)!;
  const forked = {
    pages: LayeredMap.fork(doc.records.pages),
    nodes: LayeredMap.fork(doc.records.nodes),
    tombstones: LayeredMap.fork(doc.records.tombstones),
    assets: LayeredMap.fork(doc.records.assets),
  };
  const accepted = mergeDesignChangesInto(forked, changes);
  const records: DesignRecordIndex = {
    pages: forked.pages.dirty ? forked.pages : doc.records.pages,
    nodes: forked.nodes.dirty ? forked.nodes : doc.records.nodes,
    tombstones: forked.tombstones.dirty ? forked.tombstones : doc.records.tombstones,
    assets: forked.assets.dirty ? forked.assets : doc.records.assets,
  };
  const changedIds = new Set<string>();
  for (const record of [...accepted.nodes, ...accepted.tombstones]) {
    if (doc.records.nodes.has(record.id) || records.nodes.has(record.id)) {
      changedIds.add(record.id);
    }
  }
  const pagesChanged =
    accepted.pages.length > 0 || accepted.tombstones.some((t) => doc.records.pages.has(t.id));
  if (changedIds.size === 0) {
    if (!pagesChanged && accepted.assets.length === 0 && serverRev === doc.serverRev) {
      return { doc, accepted };
    }
    const pages = pagesChanged ? sortedPages(records.pages) : doc.pages;
    return { doc: buildDoc(doc.boardKey, serverRev, records, state, pages), accepted };
  }

  const tree =
    updateTree(doc, state.tree, records.nodes, changedIds) ?? deriveTree(records.nodes, state.tree);
  const viewOf = (id: string) => tree.detached.get(id) ?? records.nodes.get(id);
  // Nodes outside the change set whose effective parent moved (orphaned or re-attached).
  const relinked = new Set(changedIds);
  if (tree !== state.tree) {
    for (const id of new Set([...state.tree.detached.keys(), ...tree.detached.keys()])) {
      if (state.tree.detached.has(id) !== tree.detached.has(id)) relinked.add(id);
    }
  }

  const byKey = new Map<string, { before: DesignNode[]; after: DesignNode[] }>();
  const entry = (key: string) => {
    let value = byKey.get(key);
    if (!value) byKey.set(key, (value = { before: [], after: [] }));
    return value;
  };
  for (const id of relinked) {
    const before = doc.node(id);
    const after = viewOf(id);
    if (before) entry(nodeKey(before)).before.push(before);
    if (after) entry(nodeKey(after)).after.push(after);
  }
  const childLists = LayeredMap.fork(state.childLists);
  for (const [key, { before, after }] of byKey) {
    const list = state.childLists.get(key) ?? NO_CHILDREN;
    // Same members in the same order (a move or restyle): swap records in place, no re-sort.
    if (
      before.length === after.length &&
      before.every((node, i) => node.id === after[i]!.id && node.order === after[i]!.order)
    ) {
      const next = list.slice();
      const swapped = before.every((node, i) => {
        const index = indexIn(list, node);
        if (index >= 0) next[index] = after[i]!;
        return index >= 0;
      });
      if (swapped) {
        childLists.set(key, next);
        continue;
      }
    }
    const removed = new Set(before.map((node) => node.id));
    const next = [...list.filter((node) => !removed.has(node.id)), ...after].toSorted(
      compareDesignOrder,
    );
    if (next.length === 0) childLists.delete(key);
    else childLists.set(key, next);
  }

  return {
    doc: buildDoc(
      doc.boardKey,
      serverRev,
      records,
      { childLists, tree },
      pagesChanged ? sortedPages(records.pages) : doc.pages,
    ),
    accepted,
  };
}

export const childrenOf = (
  reader: DesignReader,
  parentId: string | null,
  pageId: string,
): readonly DesignNode[] => reader.children(parentId, pageId);

/** Nearest first. Stops at a missing or repeated parent, so a draft that staged a cycle cannot loop. */
export function ancestors(reader: DesignReader, id: string): DesignNode[] {
  const result: DesignNode[] = [];
  const seen = new Set<string>([id]);
  let parentId = reader.node(id)?.parentId ?? null;
  while (parentId !== null && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = reader.node(parentId);
    if (!parent) break;
    result.push(parent);
    parentId = parent.parentId;
  }
  return result;
}

/** Depth-first, parents before children, siblings bottom to top. Excludes `id`; cycle-safe. */
export function descendants(reader: DesignReader, id: string): DesignNode[] {
  const root = reader.node(id);
  if (!root) return [];
  const result: DesignNode[] = [];
  const seen = new Set([id]);
  const visit = (node: DesignNode) => {
    for (const child of reader.children(node.id, node.pageId)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      result.push(child);
      visit(child);
    }
  };
  visit(root);
  return result;
}

export function isAncestorOf(reader: DesignReader, ancestorId: string, id: string): boolean {
  return ancestors(reader, id).some((node) => node.id === ancestorId);
}

export function topLevelAncestor(reader: DesignReader, id: string): DesignNode | undefined {
  const chain = ancestors(reader, id);
  return chain[chain.length - 1] ?? reader.node(id);
}

/** Maps the parent's coordinate space into world (page) space. */
export function parentWorldMatrix(reader: DesignReader, node: DesignNode): Matrix {
  return node.parentId === null ? IDENTITY_MATRIX : worldMatrixOf(reader, node.parentId);
}

function worldMatrixOf(reader: DesignReader, id: string): Matrix {
  let matrix = IDENTITY_MATRIX;
  const node = reader.node(id);
  if (!node) return matrix;
  for (const ancestor of [node, ...ancestors(reader, id)]) {
    matrix = multiplyMatrix(nodeLocalMatrix(ancestor), matrix);
  }
  return matrix;
}

/** Maps the node's own box coordinates (0..w, 0..h) into world space. */
export const worldMatrix = (reader: DesignReader, id: string): Matrix => worldMatrixOf(reader, id);

/** World-space box: unrotated top-left, size, and total rotation through all ancestors. */
export function absoluteBox(reader: DesignReader, id: string): Box | null {
  const node = reader.node(id);
  if (!node) return null;
  const matrix = worldMatrixOf(reader, id);
  const center = applyMatrix(matrix, { x: node.w / 2, y: node.h / 2 });
  return {
    x: center.x - node.w / 2,
    y: center.y - node.h / 2,
    w: node.w,
    h: node.h,
    rotation: matrixRotation(matrix),
  };
}

/** Axis-aligned world bounds of the (possibly rotated) node box. */
export function worldBounds(reader: DesignReader, id: string): Rect | null {
  const node = reader.node(id);
  if (!node) return null;
  return boundsOfPoints(boxCorners(worldMatrixOf(reader, id), node.w, node.h));
}

/** A world point in the coordinate space of `parentId`'s children (page space for null). */
export function worldToLocal(reader: DesignReader, parentId: string | null, point: Point): Point {
  if (parentId === null) return point;
  return applyMatrix(invertMatrix(worldMatrixOf(reader, parentId)), point);
}
