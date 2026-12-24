import type { DesignChangeSet, DesignNode } from "@t3tools/contracts/designBoard";
import { useSyncExternalStore } from "react";

import {
  applyChanges,
  boundsOfPoints,
  boxCorners,
  type DesignDoc,
  IDENTITY_MATRIX,
  type Matrix,
  multiplyMatrix,
  nodeLocalMatrix,
  type Rect,
  rectContains,
  rectsIntersect,
} from "./engine";

const NO_CHILDREN: readonly DesignNode[] = [];

interface DocSource {
  readonly doc: DesignDoc | null;
  subscribe(listener: () => void): () => void;
}

const changedIdsOf = (changes: DesignChangeSet | null): string[] =>
  changes
    ? [...changes.nodes.map((node) => node.id), ...changes.tombstones.map((tomb) => tomb.id)]
    : [];

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

/**
 * Nodes whose drawn extent misses `area`. An unclipped container's extent includes its children,
 * so a child overflowing an off-screen frame still renders; a clipping frame's extent is its box.
 */
function culledIds(doc: DesignDoc, pageId: string, area: Rect): Set<string> {
  const culled = new Set<string>();
  const visit = (node: DesignNode, parentWorld: Matrix): Rect | null => {
    if (node.hidden === true) return null;
    const world = multiplyMatrix(parentWorld, nodeLocalMatrix(node));
    let extent = boundsOfPoints(boxCorners(world, node.w, node.h));
    const clips = node.type === "frame" && node.clip === true;
    for (const child of doc.children(node.id, pageId)) {
      const childExtent = visit(child, world);
      if (childExtent && !clips) extent = union(extent, childExtent);
    }
    if (!rectsIntersect(extent, area)) culled.add(node.id);
    return extent;
  };
  for (const root of doc.children(null, pageId)) visit(root, IDENTITY_MATRIX);
  return culled;
}

/**
 * What the canvas shows: the committed doc plus the gesture in progress, which never leaves this
 * client until it ends. Node views subscribe per id, so a drag frame re-renders only the nodes
 * whose record, child list or on-screen culling changed; overlays subscribe to the whole doc.
 */
export class DesignViewStore {
  private base: DesignDoc;
  private preview: DesignChangeSet | null = null;
  private current: DesignDoc;
  private editing: string | null = null;
  private cullPage: string | null = null;
  private cullArea: Rect | null = null;
  private culled: ReadonlySet<string> = new Set();
  private readonly nodeListeners = new Map<string, Set<() => void>>();
  private readonly docListeners = new Set<() => void>();
  private readonly metaListeners = new Set<() => void>();
  private zoomValue = 1;
  private readonly zoomListeners = new Set<() => void>();

  constructor(private readonly source: DocSource & { readonly doc: DesignDoc }) {
    this.base = source.doc;
    this.current = source.doc;
  }

  /** Follows the source until the returned function is called. */
  connect(): () => void {
    this.sync();
    return this.source.subscribe(() => this.sync());
  }

  get doc(): DesignDoc {
    return this.current;
  }

  get editingId(): string | null {
    return this.editing;
  }

  get previewing(): boolean {
    return this.preview !== null;
  }

  private sync() {
    const next = this.source.doc;
    if (!next || next === this.base) return;
    this.base = next;
    this.publish(null);
  }

  setPreview(changes: DesignChangeSet | null): void {
    if (changes === null && this.preview === null) return;
    const touched = new Set([...changedIdsOf(this.preview), ...changedIdsOf(changes)]);
    this.preview = changes;
    this.publish(touched);
  }

  /**
   * The world rect on screen for `pageId`. Culling keeps a generous margin around it and is only
   * recomputed once the view leaves that margin, so panning does not walk the tree every frame.
   */
  setViewport(pageId: string, visible: Rect | null): void {
    if (
      visible &&
      this.cullPage === pageId &&
      this.cullArea &&
      rectContains(this.cullArea, visible) &&
      visible.w * 4 > this.cullArea.w
    ) {
      return;
    }
    this.cullPage = pageId;
    this.cullArea = visible
      ? {
          x: visible.x - visible.w / 2,
          y: visible.y - visible.h / 2,
          w: visible.w * 2,
          h: visible.h * 2,
        }
      : null;
    this.recull(null);
  }

  /** Screen pixels per world unit, which decides when an image draws its thumbnail. */
  get zoom(): number {
    return this.zoomValue;
  }

  setZoom(zoom: number): void {
    if (zoom === this.zoomValue) return;
    this.zoomValue = zoom;
    for (const callback of this.zoomListeners) callback();
  }

  subscribeZoom(callback: () => void): () => void {
    this.zoomListeners.add(callback);
    return () => this.zoomListeners.delete(callback);
  }

  isCulled(id: string): boolean {
    return this.culled.has(id);
  }

  /** `touched` limits the work to a preview's ids; null means the base doc or viewport moved. */
  private recull(touched: ReadonlySet<string> | null): Set<string> {
    const previous = this.culled;
    let next: Set<string>;
    if (touched === null) {
      next =
        this.cullPage && this.cullArea
          ? culledIds(this.current, this.cullPage, this.cullArea)
          : new Set();
    } else {
      // A gesture keeps what it touches (and the ancestors drawing it) on screen until it commits.
      next = new Set(previous);
      for (const id of touched) {
        for (let node = this.current.node(id); node;) {
          next.delete(node.id);
          node = node.parentId === null ? undefined : this.current.node(node.parentId);
        }
      }
    }
    this.culled = next;
    const flipped = new Set<string>();
    for (const id of next) if (!previous.has(id)) flipped.add(id);
    for (const id of previous) if (!next.has(id)) flipped.add(id);
    if (touched === null) this.notifyNodes(flipped);
    return flipped;
  }

  private publish(touched: ReadonlySet<string> | null) {
    const next = this.preview ? applyChanges(this.base, this.preview).doc : this.base;
    const previous = this.current;
    if (previous === next) return;
    this.current = next;
    if (touched === null) {
      // The base changed by an unknown set of records: compare every subscribed node.
      const changed = new Set<string>();
      for (const id of this.nodeListeners.keys()) {
        const before = previous.node(id);
        const after = next.node(id);
        if (
          before !== after ||
          (after !== undefined &&
            previous.children(id, after.pageId) !== next.children(id, after.pageId))
        ) {
          changed.add(id);
        }
      }
      this.notifyNodes(changed);
      this.recull(null);
    } else {
      // A preview names its records: notify them and the parents whose child lists they touch.
      const changed = new Set<string>(touched);
      for (const id of touched) {
        const before = previous.node(id)?.parentId;
        const after = next.node(id)?.parentId;
        if (before) changed.add(before);
        if (after) changed.add(after);
      }
      for (const id of this.recull(touched)) changed.add(id);
      this.notifyNodes(changed);
    }
    for (const callback of this.docListeners) callback();
  }

  private notifyNodes(ids: ReadonlySet<string>) {
    for (const id of ids) {
      const callbacks = this.nodeListeners.get(id);
      if (callbacks) for (const callback of callbacks) callback();
    }
  }

  setEditing(id: string | null): void {
    if (this.editing === id) return;
    this.editing = id;
    for (const callback of this.metaListeners) callback();
  }

  subscribeNode(id: string, callback: () => void): () => void {
    let set = this.nodeListeners.get(id);
    if (!set) {
      set = new Set();
      this.nodeListeners.set(id, set);
    }
    set.add(callback);
    return () => {
      set.delete(callback);
      if (set.size === 0) this.nodeListeners.delete(id);
    };
  }

  subscribeDoc(callback: () => void): () => void {
    this.docListeners.add(callback);
    return () => this.docListeners.delete(callback);
  }

  subscribeMeta(callback: () => void): () => void {
    this.metaListeners.add(callback);
    return () => this.metaListeners.delete(callback);
  }

  children(node: DesignNode | undefined): readonly DesignNode[] {
    return node ? this.current.children(node.id, node.pageId) : NO_CHILDREN;
  }
}

export function useViewNode(store: DesignViewStore, id: string) {
  const subscribe = (callback: () => void) => store.subscribeNode(id, callback);
  const node = useSyncExternalStore(subscribe, () => store.doc.node(id));
  const children = useSyncExternalStore(subscribe, () => store.children(store.doc.node(id)));
  const culled = useSyncExternalStore(subscribe, () => store.isCulled(id));
  const editing = useSyncExternalStore(
    (callback) => store.subscribeMeta(callback),
    () => store.editingId === id,
  );
  return { node, children, culled, editing };
}

export function useViewDoc(store: DesignViewStore): DesignDoc {
  return useSyncExternalStore(
    (callback) => store.subscribeDoc(callback),
    () => store.doc,
  );
}
