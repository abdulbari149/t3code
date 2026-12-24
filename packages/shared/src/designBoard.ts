import type {
  DesignAsset,
  DesignChangeSet,
  DesignNode,
  DesignPage,
  DesignRev,
  DesignTombstone,
} from "@t3tools/contracts/designBoard";

/** Hybrid logical clock: the newest `rev.at` this replica has stamped or seen. */
export interface DesignClock {
  last: number;
}

export const makeDesignClock = (): DesignClock => ({ last: 0 });

/** Call for every rev received from another replica so later local stamps sort after it. */
export function observeRev(clock: DesignClock, rev: DesignRev): void {
  if (rev.at > clock.last) clock.last = rev.at;
}

// oxlint-disable-next-line effecttsgo/global-date -- Editors stamp revs synchronously, outside Effect.
export function nextRev(clock: DesignClock, replicaId: string, now = Date.now()): DesignRev {
  // Revs must stay safe integers; a peer's rev at the limit ties on `at` instead of overflowing.
  const at = Math.min(Math.max(Math.floor(now), clock.last + 1), Number.MAX_SAFE_INTEGER);
  clock.last = at;
  return { at, by: replicaId };
}

function compareRev(a: DesignRev, b: DesignRev): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.by === b.by) return 0;
  return a.by < b.by ? -1 : 1;
}

/** Sibling order: fractional index, then id, so two replicas inserting at one spot agree. */
export function compareDesignOrder(
  a: { readonly order: string; readonly id: string },
  b: { readonly order: string; readonly id: string },
): number {
  if (a.order !== b.order) return a.order < b.order ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export const emptyDesignChangeSet = (): DesignChangeSet => ({
  pages: [],
  nodes: [],
  tombstones: [],
  assets: [],
});

export const isEmptyDesignChangeSet = (changes: DesignChangeSet): boolean =>
  changes.pages.length === 0 &&
  changes.nodes.length === 0 &&
  changes.tombstones.length === 0 &&
  changes.assets.length === 0;

/** Pages, nodes and tombstones share one id space; assets are content-addressed and immutable. */
export interface DesignRecordIndex {
  readonly pages: Map<string, DesignPage>;
  readonly nodes: Map<string, DesignNode>;
  readonly tombstones: Map<string, DesignTombstone>;
  readonly assets: Map<string, DesignAsset>;
}

export function indexDesignRecords(records: DesignChangeSet): DesignRecordIndex {
  const index: DesignRecordIndex = {
    pages: new Map(),
    nodes: new Map(),
    tombstones: new Map(),
    assets: new Map(),
  };
  mergeDesignChangesInto(index, records);
  return index;
}

export function designRecordsOf(index: DesignRecordIndex): DesignChangeSet {
  return {
    pages: [...index.pages.values()],
    nodes: [...index.nodes.values()],
    tombstones: [...index.tombstones.values()],
    assets: [...index.assets.values()],
  };
}

const currentRev = (index: DesignRecordIndex, id: string) =>
  (index.pages.get(id) ?? index.nodes.get(id) ?? index.tombstones.get(id))?.rev;

/** On an exact rev tie a tombstone beats a live record, so the result never depends on arrival order. */
function wins(index: DesignRecordIndex, id: string, rev: DesignRev, isTombstone: boolean) {
  const current = currentRev(index, id);
  if (current === undefined) return true;
  const order = compareRev(rev, current);
  return order > 0 || (order === 0 && isTombstone && !index.tombstones.has(id));
}

function replace(index: DesignRecordIndex, id: string) {
  index.pages.delete(id);
  index.nodes.delete(id);
  index.tombstones.delete(id);
}

/**
 * Last-writer-wins per record id, in place. Returns the records that changed `index`, which is
 * what to forward to other replicas. Commutative and idempotent.
 */
export function mergeDesignChangesInto(
  index: DesignRecordIndex,
  changes: DesignChangeSet,
): DesignChangeSet {
  const accepted = emptyDesignChangeSet() as {
    pages: DesignPage[];
    nodes: DesignNode[];
    tombstones: DesignTombstone[];
    assets: DesignAsset[];
  };
  for (const tombstone of changes.tombstones) {
    if (!wins(index, tombstone.id, tombstone.rev, true)) continue;
    replace(index, tombstone.id);
    index.tombstones.set(tombstone.id, tombstone);
    accepted.tombstones.push(tombstone);
  }
  for (const page of changes.pages) {
    if (!wins(index, page.id, page.rev, false)) continue;
    replace(index, page.id);
    index.pages.set(page.id, page);
    accepted.pages.push(page);
  }
  for (const node of changes.nodes) {
    if (!wins(index, node.id, node.rev, false)) continue;
    replace(index, node.id);
    index.nodes.set(node.id, node);
    accepted.nodes.push(node);
  }
  for (const asset of changes.assets) {
    if (index.assets.has(asset.id)) continue;
    index.assets.set(asset.id, asset);
    accepted.assets.push(asset);
  }
  return accepted;
}

/** Pure form of `mergeDesignChangesInto` for callers that hold plain record arrays. */
export function mergeDesignChanges<Doc extends DesignChangeSet>(
  doc: Doc,
  changes: DesignChangeSet,
): { readonly doc: Doc; readonly accepted: DesignChangeSet } {
  const index = indexDesignRecords(doc);
  const accepted = mergeDesignChangesInto(index, changes);
  return isEmptyDesignChangeSet(accepted)
    ? { doc, accepted }
    : { doc: { ...doc, ...designRecordsOf(index) }, accepted };
}

/**
 * The parent each node is drawn under. Per-record merge can produce trees no single replica
 * wrote: a parent deleted or moved to another page while a child was added, or two concurrent
 * reparents forming a cycle. Orphans become page roots, and each cycle is broken by detaching
 * the member with the newest rev (the last move). Every replica derives the same tree.
 */
export function effectiveDesignParents(
  nodes: ReadonlyMap<string, DesignNode>,
): ReadonlyMap<string, string | null> {
  const parents = new Map<string, string | null>();
  for (const node of nodes.values()) {
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    parents.set(node.id, parent !== undefined && parent.pageId === node.pageId ? parent.id : null);
  }
  // Each node has one outgoing edge, so cycles are simple loops found by a colored walk.
  const state = new Map<string, 1 | 2>();
  for (const start of nodes.keys()) {
    const path: string[] = [];
    let id: string | null = start;
    while (id !== null && state.get(id) === undefined) {
      state.set(id, 1);
      path.push(id);
      id = parents.get(id) ?? null;
    }
    if (id !== null && state.get(id) === 1) {
      const loop = path.slice(path.indexOf(id));
      const newest = loop.reduce((a, b) =>
        compareRev(nodes.get(a)!.rev, nodes.get(b)!.rev) >= 0 ? a : b,
      );
      parents.set(newest, null);
    }
    for (const visited of path) state.set(visited, 2);
  }
  return parents;
}
