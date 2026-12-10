import {
  encodeCanvasOnThisThread,
  fitImageToMaxEdge,
  type ImageSize,
  renderThumbnail,
} from "./imageCanvas";

export type ImageWorkerTask =
  | {
      kind: "encode";
      bitmap: ImageBitmap;
      colorSpace: PredefinedColorSpace;
      mimeType: string;
      quality: number;
    }
  | { kind: "fit"; file: Blob; mimeType: string; quality: number }
  | { kind: "thumbnail"; file: Blob }
  | { kind: "decode"; file: Blob }
  | { kind: "fitWithin"; url: string; maxEdges: ReadonlyArray<number> };

export interface ImageWorkerResults {
  encode: Blob | null;
  fit: { blob: Blob; imageSize: ImageSize } | null;
  thumbnail: string | null;
  decode: boolean;
  fitWithin: ReadonlyArray<Blob | null> | null;
}

export type ImageWorkerResponse =
  | { id: number; value: ImageWorkerResults[ImageWorkerTask["kind"]] }
  | { id: number; failed: true };

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result as string));
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(blob);
  });
}

async function encodeBitmap(task: Extract<ImageWorkerTask, { kind: "encode" }>) {
  const { bitmap, colorSpace, mimeType, quality } = task;
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { colorSpace });
    if (!context) throw new Error("2D canvas unavailable");
    context.drawImage(bitmap, 0, 0);
    return await encodeCanvasOnThisThread(canvas, colorSpace, quality, mimeType);
  } finally {
    bitmap.close();
  }
}

/**
 * Copies of the image at `url` whose longer edge is each of `maxEdges`, from one decode; null in
 * place of a size the image already fits.
 */
async function fitWithin(task: Extract<ImageWorkerTask, { kind: "fitWithin" }>) {
  const response = await fetch(task.url);
  if (!response.ok) return null;
  const blob = await response.blob();
  // Vectors stay sharp at any size and a still copy would freeze an animation.
  if (blob.type === "image/svg+xml" || blob.type === "image/gif") return null;
  const full = await createImageBitmap(blob);
  try {
    return await Promise.all(
      task.maxEdges.map(async (maxEdge) => {
        const scale = maxEdge / Math.max(full.width, full.height);
        if (scale >= 1) return null;
        const width = Math.max(1, Math.round(full.width * scale));
        const height = Math.max(1, Math.round(full.height * scale));
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.imageSmoothingQuality = "high";
        context.drawImage(full, 0, 0, width, height);
        // JPEG encodes fastest; other formats may carry transparency.
        return canvas.convertToBlob(
          blob.type === "image/jpeg"
            ? { type: "image/jpeg", quality: 0.85 }
            : { type: "image/webp" },
        );
      }),
    );
  } finally {
    full.close();
  }
}

async function run(task: ImageWorkerTask): Promise<ImageWorkerResults[ImageWorkerTask["kind"]]> {
  // Without a canvas here the shared helpers report "nothing to do"; the page must draw instead.
  if (typeof OffscreenCanvas !== "function") throw new Error("OffscreenCanvas unavailable");
  switch (task.kind) {
    case "encode":
      return encodeBitmap(task);
    case "fit":
      return fitImageToMaxEdge(task.file, task.mimeType, task.quality, encodeCanvasOnThisThread);
    case "thumbnail": {
      const blob = await renderThumbnail(task.file, encodeCanvasOnThisThread);
      return blob ? readAsDataUrl(blob) : null;
    }
    case "decode":
      return createImageBitmap(task.file).then(
        (bitmap) => (bitmap.close(), true),
        () => false,
      );
    case "fitWithin":
      return fitWithin(task);
  }
}

self.addEventListener("message", (event: MessageEvent<{ id: number; task: ImageWorkerTask }>) => {
  const { id, task } = event.data;
  void run(task).then(
    (value) => self.postMessage({ id, value } satisfies ImageWorkerResponse, { transfer: [] }),
    () => self.postMessage({ id, failed: true } satisfies ImageWorkerResponse, { transfer: [] }),
  );
});
