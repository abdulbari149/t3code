import type { DesignChangeSet, DesignNode, DesignPage, DesignTombstone } from "@t3tools/contracts";
import {
  emptyDesignChangeSet,
  isEmptyDesignChangeSet,
  nextRev,
  type DesignClock,
} from "@t3tools/shared/designBoard";

import type { DesignDoc } from "./doc";
import { deepEqual } from "./draft";

type Snapshot =
  | { readonly kind: "node"; readonly node: DesignNode }
  | { readonly kind: "page"; readonly page: DesignPage }
  | null;

interface Entry {
  readonly before: Map<string, Snapshot>;
  readonly after: Map<string, Snapshot>;
  readonly gesture: string | undefined;
}

export interface DesignHistory {
  /**
   * Records a local edit. `before` is the doc the changes were applied to. Edits that share a
   * `gesture` key with the previous entry merge into it (one undo step per drag).
   */
  record(before: DesignDoc, changes: DesignChangeSet, gesture?: string): void;
  /** Ends gesture merging, so the next edit with the same key starts a new step. */
  seal(): void;
  /**
   * Records that revert the last step on top of `doc` (the current state), or null when there is
   * no step. Only what the step wrote and nobody changed since is reverted; see `revert`.
   */
  undo(doc: DesignDoc, clock: DesignClock, replicaId: string): DesignChangeSet | null;
  redo(doc: DesignDoc, clock: DesignClock, replicaId: string): DesignChangeSet | null;
  canUndo(): boolean;
  canRedo(): boolean;
  clear(): void;
}

function snapshotOf(doc: DesignDoc, id: string): Snapshot {
  const node = doc.records.nodes.get(id);
  if (node) return { kind: "node", node };
  const page = doc.records.pages.get(id);
  return page ? { kind: "page", page } : null;
}

const recordOf = (snapshot: Snapshot): Record<string, unknown> | null =>
  snapshot === null ? null : snapshot.kind === "node" ? snapshot.node : snapshot.page;

/**
 * Field-level revert from `written` (what the step left) to `target`, keeping collaborators' later
 * edits: a field reverts only while it still equals what the step wrote; a record deleted by
 * someone else since stays deleted; one the step deleted returns only while still absent.
 */
function revert(
  doc: DesignDoc,
  target: ReadonlyMap<string, Snapshot>,
  written: ReadonlyMap<string, Snapshot>,
  clock: DesignClock,
  replicaId: string,
): DesignChangeSet {
  const changes = emptyDesignChangeSet() as {
    pages: DesignPage[];
    nodes: DesignNode[];
    tombstones: DesignTombstone[];
    assets: [];
  };
  let rev: DesignNode["rev"] | null = null;
  const stamp = () => (rev ??= nextRev(clock, replicaId));
  const push = (snapshot: Exclude<Snapshot, null>, fields: Record<string, unknown>) => {
    if (snapshot.kind === "node") changes.nodes.push({ ...fields, rev: stamp() } as DesignNode);
    else changes.pages.push({ ...fields, rev: stamp() } as DesignPage);
  };
  for (const [id, goal] of target) {
    const current = snapshotOf(doc, id);
    const wrote = written.get(id) ?? null;
    const now = recordOf(current);
    const want = recordOf(goal);
    const left = recordOf(wrote);
    if (now === null) {
      if (goal !== null && left === null) push(goal, want!);
      continue;
    }
    if (now === left && want !== null && current!.kind === goal!.kind) {
      push(goal!, want);
      continue;
    }
    if (left === null || want === null || current!.kind !== goal!.kind) {
      if (want === null && left !== null) changes.tombstones.push({ id, rev: stamp() });
      continue;
    }
    const next: Record<string, unknown> = { ...now };
    let changed = false;
    for (const key of new Set([...Object.keys(want), ...Object.keys(left)])) {
      if (key === "rev" || !deepEqual(now[key], left[key]) || deepEqual(now[key], want[key])) {
        continue;
      }
      if (key in want) next[key] = want[key];
      else delete next[key];
      changed = true;
    }
    if (changed) push(goal!, next);
  }
  return changes;
}

export function createDesignHistory(limit = 200): DesignHistory {
  const undoStack: Entry[] = [];
  const redoStack: Entry[] = [];
  let sealed = true;

  return {
    record(before, changes, gesture) {
      if (isEmptyDesignChangeSet(changes)) return;
      const after = new Map<string, Snapshot>();
      for (const page of changes.pages) after.set(page.id, { kind: "page", page });
      for (const node of changes.nodes) after.set(node.id, { kind: "node", node });
      for (const tombstone of changes.tombstones) after.set(tombstone.id, null);
      if (after.size === 0) return;
      redoStack.length = 0;
      const last = undoStack[undoStack.length - 1];
      const entry: Entry =
        !sealed && gesture !== undefined && last?.gesture === gesture
          ? last
          : { before: new Map(), after: new Map(), gesture };
      if (entry !== last) {
        undoStack.push(entry);
        if (undoStack.length > limit) undoStack.shift();
      }
      for (const [id, snapshot] of after) {
        if (!entry.before.has(id)) entry.before.set(id, snapshotOf(before, id));
        entry.after.set(id, snapshot);
      }
      sealed = gesture === undefined;
    },
    seal() {
      sealed = true;
    },
    undo(doc, clock, replicaId) {
      const entry = undoStack.pop();
      if (!entry) return null;
      redoStack.push(entry);
      sealed = true;
      return revert(doc, entry.before, entry.after, clock, replicaId);
    },
    redo(doc, clock, replicaId) {
      const entry = redoStack.pop();
      if (!entry) return null;
      undoStack.push(entry);
      sealed = true;
      return revert(doc, entry.after, entry.before, clock, replicaId);
    },
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    clear() {
      undoStack.length = 0;
      redoStack.length = 0;
      sealed = true;
    },
  };
}
