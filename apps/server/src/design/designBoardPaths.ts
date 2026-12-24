// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous digests for path names and asset ids.
import * as NodeCrypto from "node:crypto";

import type { DesignAsset } from "@t3tools/contracts/designBoard";

const ASSET_EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
} as const satisfies Record<DesignAsset["mimeType"], string>;

export const designAssetMimeTypes = Object.keys(ASSET_EXTENSIONS) as ReadonlyArray<
  DesignAsset["mimeType"]
>;

/** Board keys hold repository URLs, so the folder is named by their hash. */
export const designBoardDirName = (boardKey: string) =>
  NodeCrypto.createHash("sha256").update(boardKey).digest("hex");

export const isDesignAssetId = (assetId: string) => /^[0-9a-f]{64}$/.test(assetId);

export const designAssetFileName = (assetId: string, mimeType: DesignAsset["mimeType"]) =>
  `${assetId}.${ASSET_EXTENSIONS[mimeType]}`;

export const designAssetIdOf = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

export const newDesignBoardIncarnation = () => NodeCrypto.randomUUID();
