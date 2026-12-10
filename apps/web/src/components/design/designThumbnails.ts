import { runInImageWorker } from "~/lib/imageCompression";

/**
 * Downscaled copies for images small on screen: drawing thousands of full-size originals overflows
 * the browser's decoded-image cache and stalls raster. The 128px tier keeps a zoomed-out board in
 * that cache. Asset ids are content hashes, so one set of copies per id serves every board.
 */
export const DESIGN_THUMBNAIL_SIDES = [128, 512] as const;
const MAX_IN_FLIGHT = 4;
const FLUSH_MS = 250;

/** Thumbnail URLs per tier (null: draw the original instead), or null for the whole asset. */
const ready = new Map<string, ReadonlyArray<string | null> | null>();
const started = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
const queue: Array<() => Promise<void>> = [];
let inFlight = 0;
const arrived = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

// Each swap re-rasters the board, so thumbnails landing close together swap in one frame.
function flushArrived() {
  flushTimer = null;
  const ids = [...arrived];
  arrived.clear();
  for (const id of ids) for (const listener of listeners.get(id) ?? []) listener();
}

function pump() {
  while (inFlight < MAX_IN_FLIGHT && queue.length > 0) {
    const job = queue.shift()!;
    inFlight++;
    void job().finally(() => {
      inFlight--;
      pump();
    });
  }
}

function request(assetId: string, source: string) {
  if (started.has(assetId)) return;
  started.add(assetId);
  queue.push(async () => {
    const result = await runInImageWorker({
      kind: "fitWithin",
      url: new URL(source, window.location.href).href,
      maxEdges: DESIGN_THUMBNAIL_SIDES,
    }).catch(() => null);
    const blobs = result?.value;
    ready.set(
      assetId,
      blobs ? blobs.map((blob) => (blob ? URL.createObjectURL(blob) : null)) : null,
    );
    arrived.add(assetId);
    flushTimer ??= setTimeout(flushArrived, inFlight + queue.length > 1 ? FLUSH_MS : 0);
  });
  pump();
}

/** Starts making the asset's thumbnails from `source` and calls back once they are ready. */
export function subscribeDesignThumbnail(
  assetId: string,
  source: string,
  listener: () => void,
): () => void {
  let set = listeners.get(assetId);
  if (!set) {
    set = new Set();
    listeners.set(assetId, set);
  }
  set.add(listener);
  request(assetId, source);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(assetId);
  };
}

/**
 * The thumbnail for `tier` (an index into DESIGN_THUMBNAIL_SIDES): undefined while it is being
 * made, null when the original should be drawn.
 */
export function designThumbnail(assetId: string, tier: number): string | null | undefined {
  const urls = ready.get(assetId);
  if (urls === undefined) return undefined;
  return urls?.[tier] ?? null;
}
