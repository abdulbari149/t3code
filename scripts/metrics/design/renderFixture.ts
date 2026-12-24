// oxlint-disable effecttsgo/node-builtin-import -- SHA-256 asset IDs match the server asset store.
// Boards for the render benchmark: frames laid out on a grid, each holding a grid of children, so
// a fitted view shows every node and a zoomed one shows a few frames. Deterministic per case.
import * as NodeCrypto from "node:crypto";

import type { DesignAsset, DesignBoardDocument, DesignNode } from "@t3tools/contracts/designBoard";
import sharp from "sharp";

export const RENDER_PAGE = "page-default";

export interface RenderCase {
  /** `shapes-<n>` or `images-<n>`. */
  readonly name: string;
  readonly nodes: number;
  /** Share of leaves that are image nodes or carry an image fill. */
  readonly imageShare: number;
  readonly distinctAssets: number;
}

export function parseCase(name: string): RenderCase {
  const match = /^(shapes|images)-(\d+)$/.exec(name);
  if (!match) throw new Error(`unknown case ${name}: use shapes-<n> or images-<n>`);
  const nodes = Number(match[2]);
  return match[1] === "images"
    ? { name, nodes, imageShare: 1, distinctAssets: Math.min(nodes, 300) }
    : { name, nodes, imageShare: 0.04, distinctAssets: Math.min(24, Math.ceil(nodes / 200)) };
}

const FRAME_W = 1200;
const FRAME_H = 900;
const FRAME_GAP = 240;
const PER_FRAME = 60;
const CELL_COLS = 10;
const CELL_W = FRAME_W / CELL_COLS;
const CELL_H = FRAME_H / Math.ceil(PER_FRAME / CELL_COLS);
const COLORS = ["#ef4444", "#3b82f6", "#22c55e", "#eab308", "#a855f7", "#0f172a", "#f97316"];

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
function order(index: number): string {
  if (index < 62) return `a${DIGITS[index]}`;
  const rest = index - 62;
  if (rest < 62 ** 2) return `b${DIGITS[Math.floor(rest / 62)]}${DIGITS[rest % 62]}`;
  const r = rest - 62 ** 2;
  return `c${DIGITS[Math.floor(r / 62 ** 2) % 62]}${DIGITS[Math.floor(r / 62) % 62]}${DIGITS[r % 62]}`;
}

export interface RenderAssetFile {
  readonly asset: DesignAsset;
  readonly fileName: string;
  readonly bytes: Uint8Array;
}

/** Photo-like JPEGs (smooth gradients plus noise) so decode and upload cost what real images do. */
export async function makeAssets(count: number, scale = 1, seed = 7): Promise<RenderAssetFile[]> {
  const random = mulberry32(seed);
  const files: RenderAssetFile[] = [];
  for (let index = 0; index < count; index++) {
    const width = Math.round((1200 + Math.floor(random() * 4) * 200) * scale);
    const height = Math.round((800 + Math.floor(random() * 4) * 150) * scale);
    const hue = Math.floor(random() * 360);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 140) % 360},70%,35%)"/>
</linearGradient><filter id="n"><feTurbulence baseFrequency="0.${2 + (index % 7)}" numOctaves="2" seed="${index}"/>
<feColorMatrix values="0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0.25 0"/></filter></defs>
<rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="100%" filter="url(#n)"/>
<circle cx="${width * random()}" cy="${height * random()}" r="${height / 4}" fill="hsl(${(hue + 60) % 360},80%,70%)" opacity="0.6"/>
</svg>`;
    const bytes = new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toBuffer());
    const id = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    files.push({
      asset: { id, mimeType: "image/jpeg", width, height, byteLength: bytes.byteLength },
      fileName: `${id}.jpg`,
      bytes,
    });
  }
  return files;
}

export function makeBoard(
  spec: RenderCase,
  boardKey: string,
  assets: ReadonlyArray<DesignAsset>,
  seed = 1,
): DesignBoardDocument {
  const random = mulberry32(seed);
  const int = (max: number) => Math.floor(random() * max);
  const nodes: DesignNode[] = [];
  const rev = () => ({ at: 1_000 + nodes.length, by: "bench" });
  const frameCount = Math.max(1, Math.ceil(spec.nodes / (PER_FRAME + 1)));
  const cols = Math.ceil(Math.sqrt(frameCount * 1.4));
  let leafIndex = 0;
  for (let f = 0; f < frameCount && nodes.length < spec.nodes; f++) {
    const frameId = `f${f}`;
    nodes.push({
      id: frameId,
      type: "frame",
      name: `Screen ${f + 1}`,
      pageId: RENDER_PAGE,
      parentId: null,
      order: order(f),
      x: (f % cols) * (FRAME_W + FRAME_GAP),
      y: Math.floor(f / cols) * (FRAME_H + FRAME_GAP),
      w: FRAME_W,
      h: FRAME_H,
      clip: true,
      fills: [{ type: "solid", color: "#ffffff" }],
      rev: rev(),
    } as DesignNode);
    for (let c = 0; c < PER_FRAME && nodes.length < spec.nodes; c++) {
      const id = `n${nodes.length}`;
      const base = {
        id,
        pageId: RENDER_PAGE,
        parentId: frameId,
        order: order(c),
        x: (c % CELL_COLS) * CELL_W + 8,
        y: Math.floor(c / CELL_COLS) * CELL_H + 8,
        w: CELL_W - 16,
        h: CELL_H - 16,
        rev: rev(),
      };
      const color = COLORS[int(COLORS.length)]!;
      const imageRoll = random();
      leafIndex++;
      if (imageRoll < spec.imageShare && assets.length > 0) {
        const asset = assets[(leafIndex * 7919) % assets.length]!;
        nodes.push(
          random() < 0.75
            ? ({ ...base, type: "image", assetId: asset.id, fit: "crop" } as DesignNode)
            : ({
                ...base,
                type: "rect",
                radius: 8,
                fills: [{ type: "image", assetId: asset.id, fit: "fill" }],
              } as DesignNode),
        );
        continue;
      }
      switch (int(8)) {
        case 0:
        case 1:
          nodes.push({
            ...base,
            type: "rect",
            radius: int(3) * 6,
            fills: [{ type: "solid", color }],
            ...(random() < 0.3
              ? { strokes: [{ paint: { type: "solid", color: "#111111" }, width: 2 }] }
              : {}),
            ...(random() < 0.2
              ? {
                  effects: [
                    { type: "drop-shadow", x: 0, y: 4, blur: 12, spread: 0, color: "#00000033" },
                  ],
                }
              : {}),
          } as DesignNode);
          break;
        case 2:
          nodes.push({ ...base, type: "ellipse", fills: [{ type: "solid", color }] } as DesignNode);
          break;
        case 3:
        case 4:
          nodes.push({
            ...base,
            type: "text",
            text: `Label ${id}\nSecond line of copy`,
            font: { family: "Inter", size: 12 + int(10), weight: int(2) ? 400 : 600 },
            autoSize: "fixed",
          } as DesignNode);
          break;
        case 5:
          nodes.push({ ...base, type: "note", text: `Note ${id}` } as DesignNode);
          break;
        case 6:
          nodes.push({
            ...base,
            type: "polygon",
            sides: 3 + int(5),
            fills: [{ type: "solid", color }],
          } as DesignNode);
          break;
        default:
          nodes.push({
            ...base,
            type: "path",
            points: Array.from({ length: 10 }, (_, i) => (i % 2 ? int(base.h) : int(base.w))),
            strokes: [{ paint: { type: "solid", color: "#111111" }, width: 2 }],
          } as DesignNode);
      }
    }
  }
  const used = new Set<string>();
  for (const node of nodes) {
    if (node.type === "image") used.add(node.assetId);
    for (const paint of node.type === "rect" ? (node.fills ?? []) : []) {
      if (paint.type === "image" && paint.assetId) used.add(paint.assetId);
    }
  }
  return {
    version: 2,
    boardKey,
    serverRev: nodes.length + 1,
    pages: [{ id: RENDER_PAGE, name: "Page 1", order: "a0", rev: { at: 0, by: "default" } }],
    nodes,
    tombstones: [],
    assets: assets.filter((asset) => used.has(asset.id)),
  } as DesignBoardDocument;
}
