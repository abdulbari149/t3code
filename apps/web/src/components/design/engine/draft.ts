import type {
  DesignAsset,
  DesignChangeSet,
  DesignNode,
  DesignPage,
  DesignRev,
  DesignTombstone,
} from "@t3tools/contracts/designBoard";
import { compareDesignOrder, nextRev, type DesignClock } from "@t3tools/shared/designBoard";

import { childKey, type DesignDoc, type DesignReader } from "./doc";

/**
 * Staged edits on top of a snapshot. Ops read through it so later steps (layout, group bounds)
 * see earlier ones, then `build` stamps one fresh rev on every record that really changed.
 */
export class DesignDraft implements DesignReader {
  private readonly nodes = new Map<string, DesignNode | null>();
  private readonly pageRecords = new Map<string, DesignPage | null>();
  private readonly childCache = new Map<string, readonly DesignNode[]>();

  readonly doc: DesignDoc;

  constructor(doc: DesignDoc) {
    this.doc = doc;
  }

  node(id: string): DesignNode | undefined {
    const staged = this.nodes.get(id);
    if (staged !== undefined) return staged ?? undefined;
    return this.doc.node(id);
  }

  /** The record as it was before this draft. */
  base(id: string): DesignNode | undefined {
    return this.doc.node(id);
  }

  children(parentId: string | null, pageId: string): readonly DesignNode[] {
    if (this.nodes.size === 0) return this.doc.children(parentId, pageId);
    const key = childKey(parentId, pageId);
    const cached = this.childCache.get(key);
    if (cached) return cached;
    const list = this.doc.children(parentId, pageId).filter((node) => !this.nodes.has(node.id));
    for (const staged of this.nodes.values()) {
      if (staged && childKey(staged.parentId, staged.pageId) === key) list.push(staged);
    }
    list.sort(compareDesignOrder);
    this.childCache.set(key, list);
    return list;
  }

  put(node: DesignNode): void {
    this.nodes.set(node.id, node);
    this.childCache.clear();
  }

  remove(id: string): void {
    this.nodes.set(id, null);
    this.childCache.clear();
  }

  page(id: string): DesignPage | undefined {
    const staged = this.pageRecords.get(id);
    if (staged !== undefined) return staged ?? undefined;
    return this.doc.page(id);
  }

  pages(): DesignPage[] {
    const result = this.doc.pages.filter((page) => !this.pageRecords.has(page.id));
    for (const staged of this.pageRecords.values()) if (staged) result.push(staged);
    return result.toSorted(compareDesignOrder);
  }

  putPage(page: DesignPage): void {
    this.pageRecords.set(page.id, page);
  }

  removePage(id: string): void {
    this.pageRecords.set(id, null);
  }

  touchedIds(): string[] {
    return [...this.nodes.keys()];
  }

  build(clock: DesignClock, replicaId: string): DesignChangeSet {
    const changes: {
      pages: DesignPage[];
      nodes: DesignNode[];
      tombstones: DesignTombstone[];
      assets: DesignAsset[];
    } = { pages: [], nodes: [], tombstones: [], assets: [] };
    let rev: DesignRev | null = null;
    const stamp = () => (rev ??= nextRev(clock, replicaId));
    for (const [id, staged] of this.pageRecords) {
      const before = this.doc.page(id);
      if (staged === null) {
        if (before) changes.tombstones.push({ id, rev: stamp() });
      } else if (!before || !sameRecord(before, staged)) {
        changes.pages.push({ ...staged, rev: stamp() });
      }
    }
    for (const [id, staged] of this.nodes) {
      const before = this.doc.node(id);
      if (staged === null) {
        if (before) changes.tombstones.push({ id, rev: stamp() });
      } else if (!before || !sameRecord(before, staged)) {
        changes.nodes.push({ ...staged, rev: stamp() });
      }
    }
    return changes;
  }
}

function sameRecord(a: { readonly rev: unknown }, b: { readonly rev: unknown }): boolean {
  const { rev: _a, ...restA } = a;
  const { rev: _b, ...restB } = b;
  return deepEqual(restA, restB);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => deepEqual(value, b[index]));
  }
  if (Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  return keysA.every((key) =>
    deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}
