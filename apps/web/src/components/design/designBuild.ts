import type { DesignNode, DesignPage } from "@t3tools/contracts/designBoard";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import {
  type ComposerImageAttachment,
  type DraftId,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";

import { readComposerImageBytes } from "../chat/composerAttachmentFiles";
import {
  type DesignBoardClient,
  designBoardEnvironment,
  newDesignClientId,
} from "./designBoardClient";
import { type DesignReader, ensureFontsForNodes, exportNodeToPng, type LoadImage } from "./engine";
import { descendants } from "./engine";

export function slugFileName(name: string, fallback: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || fallback;
}

/** Asset bytes over RPC, so exports never read a cross-origin image back from the DOM. */
function assetLoader(board: DesignBoardClient): LoadImage {
  return async (assetId) => {
    const doc = board.doc;
    if (!doc) return null;
    const result = await runAtomCommand(appAtomRegistry, designBoardEnvironment.getAsset, {
      environmentId: board.environmentId,
      input: { boardKey: doc.boardKey, assetId },
    });
    if (result._tag === "Failure") return null;
    const binary = atob(result.value.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    const blob = new Blob([bytes], { type: result.value.mimeType });
    // SVG has no bitmap decoder in createImageBitmap on every engine; an <img> handles it.
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  };
}

export async function renderNodePng(
  board: DesignBoardClient,
  reader: DesignReader,
  node: DesignNode,
  scale: number,
): Promise<Blob | null> {
  await ensureFontsForNodes([node, ...descendants(reader, node.id)]);
  return exportNodeToPng(reader, node.id, { scale, loadImage: assetLoader(board) }).catch(
    () => null,
  );
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Sent to the agent, so it stays English. */
function buildPrompt(
  projectId: string,
  page: DesignPage,
  frames: ReadonlyArray<DesignNode>,
): string {
  const list = frames
    .map((frame) => `"${frame.name ?? "Frame"}" (frame id \`${frame.id}\`)`)
    .join(", ");
  const subject = frames.length === 1 ? `the ${list} frame` : `these frames: ${list}`;
  return [
    `Build ${subject} from the T3 Code design board, page "${page.name}" (page id \`${page.id}\`).`,
    `The attached ${frames.length === 1 ? "image shows the frame" : "images show each frame"}.`,
    `Call the \`design_board_read\` MCP tool with projectId \`${projectId}\`, pageId \`${page.id}\` and each frameId for exact sizes, colors, text, fonts and layout; match them in the project's own components and styles.`,
  ].join(" ");
}

/**
 * Restores a maximized panel so the composer shows, renders each frame to PNG, attaches the images
 * to the composer and adds the build prompt. Returns how many images were attached.
 */
export async function buildFramesIntoComposer(input: {
  readonly board: DesignBoardClient;
  readonly reader: DesignReader;
  readonly page: DesignPage;
  readonly frames: ReadonlyArray<DesignNode>;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly panelThreadRef: ScopedThreadRef;
}): Promise<number> {
  useRightPanelStore.getState().setMaximized(input.panelThreadRef, false);
  const images: ComposerImageAttachment[] = [];
  for (const frame of input.frames) {
    const blob = await renderNodePng(input.board, input.reader, frame, 2);
    if (!blob) continue;
    const file = new File([blob], `${slugFileName(frame.name ?? "", "frame")}.png`, {
      type: "image/png",
    });
    await readComposerImageBytes(file);
    images.push({
      type: "image",
      id: newDesignClientId(),
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: URL.createObjectURL(file),
      file,
    });
  }
  const store = useComposerDraftStore.getState();
  if (images.length > 0) store.addImages(input.composerDraftTarget, images);
  const prompt = buildPrompt(input.board.projectId, input.page, input.frames);
  const existing = store.getComposerDraft(input.composerDraftTarget)?.prompt ?? "";
  store.setPrompt(
    input.composerDraftTarget,
    existing.trim().length > 0 ? `${existing.trimEnd()}\n\n${prompt}` : prompt,
  );
  return images.length;
}
