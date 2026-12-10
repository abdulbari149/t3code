import type { DesignEffect, DesignNode, DesignPaint, DesignStroke } from "@t3tools/contracts";

import { descendants, type DesignReader } from "./doc";
import { nodeLocalMatrix } from "./geometry";
import { canvasFont, ensureFontsForNodes } from "./fonts";

/** Resolves an asset to something drawable; null draws a placeholder. */
export type LoadImage = (assetId: string) => Promise<HTMLImageElement | ImageBitmap | null>;

export interface ExportOptions {
  /** Pixel ratio; defaults to 2. Lowered automatically to keep each side under `maxPixels`. */
  readonly scale?: number;
  readonly maxPixels?: number;
  readonly loadImage?: LoadImage;
}

type Drawable = HTMLImageElement | ImageBitmap;
type Images = ReadonlyMap<string, Drawable>;
type Ctx = CanvasRenderingContext2D;

const DEFAULT_TEXT_COLOR = "#18181b";
const DEFAULT_NOTE_FILL = "#fde68a";
const DEFAULT_LINE_HEIGHT = 1.375;
const NOTE_PADDING = 12;
const NOTE_FONT = { family: "System UI", size: 14, weight: 400 } as const;
const PLACEHOLDER_FILL = "#e4e4e7";
/** Shapes cast shadows from this far away so only the shadow lands on the canvas. */
const SHADOW_THROW = 100_000;

/**
 * Renders a node's subtree (normally a frame) to PNG in the node's own unrotated space. Images the
 * page may not read back (cross-origin without CORS) taint the canvas, so a failed encode retries
 * with placeholders instead of failing the export.
 */
export async function exportNodeToPng(
  reader: DesignReader,
  nodeId: string,
  options: ExportOptions = {},
): Promise<Blob> {
  const images = await loadImages(reader, nodeId, options.loadImage);
  for (const attempt of [images, new Map<string, Drawable>()]) {
    const canvas = await renderWith(reader, nodeId, options, attempt);
    const blob = canvas ? await encodePng(canvas) : null;
    if (blob) return blob;
  }
  throw new Error("Could not export the frame.");
}

function encodePng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), "image/png");
    } catch {
      resolve(null);
    }
  });
}

function imageAssetIds(node: DesignNode): string[] {
  const ids = node.type === "image" ? [node.assetId] : [];
  for (const paint of [...(node.fills ?? []), ...(node.strokes ?? []).map((s) => s.paint)]) {
    if (paint.type === "image") ids.push(paint.assetId);
  }
  return ids;
}

async function loadImages(
  reader: DesignReader,
  nodeId: string,
  loadImage: LoadImage | undefined,
): Promise<Images> {
  const images = new Map<string, Drawable>();
  const root = reader.node(nodeId);
  if (!loadImage || !root) return images;
  const ids = new Set([root, ...descendants(reader, nodeId)].flatMap(imageAssetIds));
  await Promise.all(
    [...ids].map(async (id) => {
      const image = await loadImage(id).catch(() => null);
      if (image) images.set(id, image);
    }),
  );
  return images;
}

async function renderWith(
  reader: DesignReader,
  nodeId: string,
  options: ExportOptions,
  images: Images,
): Promise<HTMLCanvasElement | null> {
  const root = reader.node(nodeId);
  if (!root) return null;
  await ensureFontsForNodes([root, ...descendants(reader, nodeId)]);
  const maxPixels = options.maxPixels ?? 4096;
  const scale = Math.min(
    options.scale ?? 2,
    maxPixels / Math.max(root.w, 1),
    maxPixels / Math.max(root.h, 1),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(root.w * scale));
  canvas.height = Math.max(1, Math.round(root.h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.rect(0, 0, root.w, root.h);
  ctx.clip();
  drawNode(ctx, reader, root, images, true);
  return canvas;
}

const BLEND_MODES = new Set([
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
]);

function drawNode(ctx: Ctx, reader: DesignReader, node: DesignNode, images: Images, root = false) {
  if (node.hidden) return;
  ctx.save();
  if (!root) {
    const [a, b, c, d, e, f] = nodeLocalMatrix(node);
    ctx.transform(a, b, c, d, e, f);
  }
  if (node.opacity !== undefined) ctx.globalAlpha *= Math.max(0, Math.min(1, node.opacity));
  if (node.blendMode && BLEND_MODES.has(node.blendMode)) {
    ctx.globalCompositeOperation = node.blendMode as GlobalCompositeOperation;
  }
  const layerBlur = node.effects?.find((effect) => effect.type === "layer-blur");
  if (layerBlur && layerBlur.type === "layer-blur" && "filter" in ctx) {
    ctx.filter = `blur(${layerBlur.radius * deviceScale(ctx)}px)`;
  }

  switch (node.type) {
    case "group":
      drawChildren(ctx, reader, node, images);
      break;
    case "frame": {
      const shape = () => boxPath(ctx, node.w, node.h, node.radius);
      drawDropShadows(ctx, node, shape);
      drawFills(ctx, node.fills, node.w, node.h, shape, images);
      drawInnerShadows(ctx, node, shape);
      ctx.save();
      if (node.clip) {
        shape();
        ctx.clip();
      }
      drawChildren(ctx, reader, node, images);
      ctx.restore();
      drawStrokes(ctx, node, shape, images);
      break;
    }
    case "rect":
    case "ellipse":
    case "polygon":
    case "path": {
      const shape = () => shapePath(ctx, node);
      drawDropShadows(ctx, node, shape);
      if (node.type !== "path" || node.closed) {
        drawFills(ctx, node.fills, node.w, node.h, shape, images);
      }
      drawInnerShadows(ctx, node, shape);
      drawStrokes(ctx, node, shape, images);
      if (node.type === "path") drawCaps(ctx, node);
      break;
    }
    case "image": {
      const shape = () => boxPath(ctx, node.w, node.h, undefined);
      drawDropShadows(ctx, node, shape);
      const image = images.get(node.assetId);
      ctx.save();
      shape();
      ctx.clip();
      if (image) {
        drawImageFit(ctx, image, node.w, node.h, node.fit === "fit" ? "fit" : "fill");
      } else {
        ctx.fillStyle = PLACEHOLDER_FILL;
        ctx.fillRect(0, 0, node.w, node.h);
      }
      ctx.restore();
      drawFills(ctx, node.fills, node.w, node.h, shape, images);
      drawStrokes(ctx, node, shape, images);
      break;
    }
    case "note": {
      const shape = () => boxPath(ctx, node.w, node.h, 4);
      drawDropShadows(ctx, node, shape);
      drawFills(
        ctx,
        node.fills ?? [{ type: "solid", color: DEFAULT_NOTE_FILL }],
        node.w,
        node.h,
        shape,
        images,
      );
      drawStrokes(ctx, node, shape, images);
      ctx.fillStyle = DEFAULT_TEXT_COLOR;
      ctx.font = canvasFont(NOTE_FONT);
      drawTextLines(ctx, node.text, {
        x: NOTE_PADDING,
        y: NOTE_PADDING,
        w: node.w - NOTE_PADDING * 2,
        h: node.h - NOTE_PADDING * 2,
        lineHeight: NOTE_FONT.size * DEFAULT_LINE_HEIGHT,
        fontSize: NOTE_FONT.size,
        align: "left",
        verticalAlign: "top",
        wrap: true,
        decoration: "none",
      });
      break;
    }
    case "text":
      drawText(ctx, node, images);
      break;
  }
  ctx.restore();
}

function drawChildren(ctx: Ctx, reader: DesignReader, node: DesignNode, images: Images) {
  for (const child of reader.children(node.id, node.pageId)) drawNode(ctx, reader, child, images);
}

function deviceScale(ctx: Ctx): number {
  const m = ctx.getTransform();
  return Math.hypot(m.a, m.b);
}

function boxPath(
  ctx: Ctx,
  w: number,
  h: number,
  radius: number | readonly [number, number, number, number] | undefined,
  inset = 0,
) {
  ctx.beginPath();
  const x = inset;
  const y = inset;
  const width = Math.max(0, w - inset * 2);
  const height = Math.max(0, h - inset * 2);
  const limit = Math.min(width, height) / 2;
  const clamp = (value: number) => Math.max(0, Math.min(limit, value - inset));
  if (radius === undefined || radius === 0) ctx.rect(x, y, width, height);
  else if (typeof radius === "number") ctx.roundRect(x, y, width, height, clamp(radius));
  else ctx.roundRect(x, y, width, height, radius.map(clamp));
}

function shapePath(ctx: Ctx, node: DesignNode, inset = 0) {
  switch (node.type) {
    case "ellipse":
      ctx.beginPath();
      ctx.ellipse(
        node.w / 2,
        node.h / 2,
        Math.max(0, node.w / 2 - inset),
        Math.max(0, node.h / 2 - inset),
        0,
        0,
        Math.PI * 2,
      );
      return;
    case "polygon": {
      ctx.beginPath();
      const sides = Math.max(3, Math.round(node.sides));
      const star = node.innerRatio !== undefined;
      const count = star ? sides * 2 : sides;
      const rx = Math.max(0, node.w / 2 - inset);
      const ry = Math.max(0, node.h / 2 - inset);
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI / 2 + (i * Math.PI * 2) / count;
        const ratio = star && i % 2 === 1 ? node.innerRatio! : 1;
        const px = node.w / 2 + Math.cos(angle) * rx * ratio;
        const py = node.h / 2 + Math.sin(angle) * ry * ratio;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      return;
    }
    case "path": {
      ctx.beginPath();
      const p = node.points;
      if (p.length < 2) return;
      ctx.moveTo(p[0]!, p[1]!);
      if (node.smooth && p.length >= 6) {
        for (let i = 2; i + 3 < p.length; i += 2) {
          ctx.quadraticCurveTo(
            p[i]!,
            p[i + 1]!,
            (p[i]! + p[i + 2]!) / 2,
            (p[i + 1]! + p[i + 3]!) / 2,
          );
        }
        ctx.lineTo(p[p.length - 2]!, p[p.length - 1]!);
      } else {
        for (let i = 2; i + 1 < p.length; i += 2) ctx.lineTo(p[i]!, p[i + 1]!);
      }
      if (node.closed) ctx.closePath();
      return;
    }
    case "rect":
    case "frame":
      boxPath(ctx, node.w, node.h, node.radius, inset);
      return;
    default:
      boxPath(ctx, node.w, node.h, undefined, inset);
  }
}

function paintStyle(
  ctx: Ctx,
  paint: DesignPaint,
  w: number,
  h: number,
  images: Images,
): string | CanvasGradient | CanvasPattern | null {
  switch (paint.type) {
    case "solid":
      return paint.color;
    case "linear": {
      const radians = (((paint.angle ?? 180) % 360) * Math.PI) / 180;
      const dx = Math.sin(radians);
      const dy = -Math.cos(radians);
      const half = Math.abs((w / 2) * dx) + Math.abs((h / 2) * dy);
      const gradient = ctx.createLinearGradient(
        w / 2 - dx * half,
        h / 2 - dy * half,
        w / 2 + dx * half,
        h / 2 + dy * half,
      );
      addStops(gradient, paint.stops);
      return gradient;
    }
    case "radial": {
      const gradient = ctx.createRadialGradient(
        w / 2,
        h / 2,
        0,
        w / 2,
        h / 2,
        Math.hypot(w, h) / 2,
      );
      addStops(gradient, paint.stops);
      return gradient;
    }
    case "image": {
      const image = images.get(paint.assetId);
      if (!image || paint.fit !== "tile") return null;
      return ctx.createPattern(image, "repeat");
    }
  }
}

function addStops(gradient: CanvasGradient, stops: readonly { at: number; color: string }[]) {
  for (const stop of stops) {
    try {
      gradient.addColorStop(Math.max(0, Math.min(1, stop.at)), stop.color);
    } catch {
      // An unparsable color would otherwise abort the whole export.
    }
  }
}

function drawFills(
  ctx: Ctx,
  fills: readonly DesignPaint[] | undefined,
  w: number,
  h: number,
  shape: () => void,
  images: Images,
) {
  for (const paint of fills ?? []) {
    if (paint.type === "image" && paint.fit !== "tile") {
      const image = images.get(paint.assetId);
      ctx.save();
      shape();
      ctx.clip();
      if (image) drawImageFit(ctx, image, w, h, paint.fit === "fit" ? "fit" : "fill");
      else {
        ctx.fillStyle = PLACEHOLDER_FILL;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.restore();
      continue;
    }
    const style = paintStyle(ctx, paint, w, h, images);
    if (!style) continue;
    shape();
    ctx.fillStyle = style;
    ctx.fill();
  }
}

function drawImageFit(ctx: Ctx, image: Drawable, w: number, h: number, fit: "fill" | "fit") {
  const iw = image.width || 1;
  const ih = image.height || 1;
  const scale = fit === "fit" ? Math.min(w / iw, h / ih) : Math.max(w / iw, h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function shadowsOf(node: DesignNode, type: "drop-shadow" | "inner-shadow") {
  return (node.effects ?? []).filter(
    (effect): effect is Extract<DesignEffect, { type: "drop-shadow" | "inner-shadow" }> =>
      effect.type === type,
  );
}

/** Canvas shadow offsets are in device pixels, so they go through the current transform. */
function setShadow(ctx: Ctx, color: string, blur: number, ux: number, uy: number) {
  const m = ctx.getTransform();
  ctx.shadowColor = color;
  ctx.shadowBlur = blur * Math.hypot(m.a, m.b);
  ctx.shadowOffsetX = m.a * ux + m.c * uy;
  ctx.shadowOffsetY = m.b * ux + m.d * uy;
}

function drawDropShadows(ctx: Ctx, node: DesignNode, shape: () => void) {
  for (const effect of shadowsOf(node, "drop-shadow")) {
    ctx.save();
    ctx.translate(-SHADOW_THROW, 0);
    setShadow(ctx, effect.color, effect.blur, effect.x + SHADOW_THROW, effect.y);
    if (effect.spread !== 0 && node.type !== "path") shapePath(ctx, node, -effect.spread);
    else shape();
    ctx.fillStyle = "#000";
    ctx.fill();
    ctx.restore();
  }
}

function drawInnerShadows(ctx: Ctx, node: DesignNode, shape: () => void) {
  for (const effect of shadowsOf(node, "inner-shadow")) {
    ctx.save();
    shape();
    ctx.clip();
    ctx.translate(-SHADOW_THROW, 0);
    setShadow(ctx, effect.color, effect.blur, effect.x + SHADOW_THROW, effect.y);
    shapePath(ctx, node, effect.spread);
    const margin =
      Math.max(node.w, node.h) + effect.blur * 2 + Math.abs(effect.x) + Math.abs(effect.y);
    ctx.rect(-margin, -margin, node.w + margin * 2, node.h + margin * 2);
    ctx.fillStyle = "#000";
    ctx.fill("evenodd");
    ctx.restore();
  }
}

function drawStrokes(ctx: Ctx, node: DesignNode, shape: () => void, images: Images) {
  for (const stroke of node.strokes ?? []) {
    if (stroke.width <= 0 && !stroke.sides) continue;
    const style = paintStyle(ctx, stroke.paint, node.w, node.h, images);
    if (!style) continue;
    ctx.save();
    if (stroke.sides && node.type !== "path") {
      drawSideStrokes(ctx, node, stroke, style);
      ctx.restore();
      continue;
    }
    applyLineStyle(ctx, stroke);
    ctx.strokeStyle = style;
    const align = node.type === "path" && !node.closed ? "center" : (stroke.align ?? "center");
    if (align === "center") {
      ctx.lineWidth = stroke.width;
      shape();
      ctx.stroke();
    } else {
      ctx.lineWidth = stroke.width * 2;
      shape();
      if (align === "inside") {
        ctx.clip();
      } else {
        const margin = stroke.width * 2 + 1;
        ctx.rect(-margin, -margin, node.w + margin * 2, node.h + margin * 2);
        ctx.clip("evenodd");
      }
      shape();
      ctx.stroke();
    }
    ctx.restore();
  }
}

function applyLineStyle(ctx: Ctx, stroke: DesignStroke) {
  ctx.lineCap = stroke.cap ?? "butt";
  ctx.lineJoin = stroke.join ?? "miter";
  if (stroke.dash && stroke.dash.length > 0) ctx.setLineDash([...stroke.dash]);
}

function drawSideStrokes(
  ctx: Ctx,
  node: DesignNode,
  stroke: DesignStroke,
  style: string | CanvasGradient | CanvasPattern,
) {
  const { top, right, bottom, left } = stroke.sides!;
  const align = stroke.align ?? "inside";
  const shift = align === "inside" ? 0 : align === "center" ? 0.5 : 1;
  ctx.fillStyle = style;
  ctx.fillRect(-left * shift, -top * shift, node.w + (left + right) * shift, top);
  ctx.fillRect(
    -left * shift,
    node.h - bottom + bottom * shift,
    node.w + (left + right) * shift,
    bottom,
  );
  ctx.fillRect(-left * shift, -top * shift, left, node.h + (top + bottom) * shift);
  ctx.fillRect(
    node.w - right + right * shift,
    -top * shift,
    right,
    node.h + (top + bottom) * shift,
  );
}

function drawCaps(ctx: Ctx, node: Extract<DesignNode, { type: "path" }>) {
  const stroke = node.strokes?.find((s) => s.paint.type === "solid");
  if (!stroke || stroke.paint.type !== "solid" || node.points.length < 4) return;
  const p = node.points;
  const n = p.length;
  const ends = [
    { cap: node.startCap, x: p[0]!, y: p[1]!, fromX: p[2]!, fromY: p[3]! },
    { cap: node.endCap, x: p[n - 2]!, y: p[n - 1]!, fromX: p[n - 4]!, fromY: p[n - 3]! },
  ];
  ctx.save();
  ctx.fillStyle = stroke.paint.color;
  ctx.strokeStyle = stroke.paint.color;
  ctx.lineWidth = stroke.width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const end of ends) {
    if (!end.cap || end.cap === "none") continue;
    const size = Math.max(6, stroke.width * 3);
    if (end.cap === "circle") {
      ctx.beginPath();
      ctx.arc(end.x, end.y, size / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    const angle = Math.atan2(end.y - end.fromY, end.x - end.fromX);
    ctx.beginPath();
    ctx.moveTo(
      end.x - size * Math.cos(angle - Math.PI / 6),
      end.y - size * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(end.x, end.y);
    ctx.lineTo(
      end.x - size * Math.cos(angle + Math.PI / 6),
      end.y - size * Math.sin(angle + Math.PI / 6),
    );
    ctx.stroke();
  }
  ctx.restore();
}

function transformText(text: string, transform: string | undefined): string {
  switch (transform) {
    case "uppercase":
      return text.toUpperCase();
    case "lowercase":
      return text.toLowerCase();
    case "capitalize":
      return text.replace(
        /(^|\s)(\S)/g,
        (_match, space: string, char: string) => space + char.toUpperCase(),
      );
    default:
      return text;
  }
}

function drawText(ctx: Ctx, node: Extract<DesignNode, { type: "text" }>, images: Images) {
  const { font } = node;
  ctx.font = canvasFont(font);
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${font.letterSpacing ?? 0}px`;
  const paint = node.fills?.find((fill) => fill.type !== "image");
  ctx.fillStyle = (paint && paintStyle(ctx, paint, node.w, node.h, images)) ?? DEFAULT_TEXT_COLOR;
  const shadow = shadowsOf(node, "drop-shadow")[0];
  if (shadow) setShadow(ctx, shadow.color, shadow.blur, shadow.x, shadow.y);
  drawTextLines(ctx, transformText(node.text, font.transform), {
    x: 0,
    y: 0,
    w: node.w,
    h: node.h,
    lineHeight: font.size * (font.lineHeight ?? DEFAULT_LINE_HEIGHT),
    fontSize: font.size,
    align: node.align ?? "left",
    verticalAlign: node.verticalAlign ?? "top",
    wrap: node.autoSize !== "width",
    decoration: font.decoration ?? "none",
  });
}

interface TextBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly lineHeight: number;
  readonly fontSize: number;
  readonly align: "left" | "center" | "right" | "justify";
  readonly verticalAlign: "top" | "middle" | "bottom";
  readonly wrap: boolean;
  readonly decoration: "none" | "underline" | "strikethrough";
}

interface Line {
  readonly words: readonly string[];
  readonly last: boolean;
}

function wrapLines(ctx: Ctx, text: string, width: number, wrap: boolean): Line[] {
  const lines: Line[] = [];
  for (const paragraph of text.split("\n")) {
    if (!wrap) {
      lines.push({ words: [paragraph], last: true });
      continue;
    }
    let current: string[] = [];
    for (const word of paragraph.split(" ")) {
      const candidate = [...current, word].join(" ");
      if (current.length > 0 && ctx.measureText(candidate).width > width) {
        lines.push({ words: current, last: false });
        current = [word];
      } else {
        current.push(word);
      }
    }
    lines.push({ words: current, last: true });
  }
  return lines;
}

function drawTextLines(ctx: Ctx, text: string, box: TextBox) {
  const lines = wrapLines(ctx, text, box.w, box.wrap);
  const total = lines.length * box.lineHeight;
  let lineY =
    box.y +
    (box.verticalAlign === "middle"
      ? (box.h - total) / 2
      : box.verticalAlign === "bottom"
        ? box.h - total
        : 0);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const line of lines) {
    const content = line.words.join(" ");
    const width = ctx.measureText(content).width;
    const baseline = lineY + box.lineHeight / 2;
    let startX = box.x;
    if (box.align === "center") startX = box.x + (box.w - width) / 2;
    else if (box.align === "right") startX = box.x + box.w - width;
    if (box.align === "justify" && !line.last && line.words.length > 1) {
      const wordsWidth = line.words.reduce((sum, word) => sum + ctx.measureText(word).width, 0);
      const space = (box.w - wordsWidth) / (line.words.length - 1);
      let cursor = box.x;
      for (const word of line.words) {
        ctx.fillText(word, cursor, baseline);
        cursor += ctx.measureText(word).width + space;
      }
    } else {
      ctx.fillText(content, startX, baseline);
    }
    if (box.decoration !== "none" && width > 0) {
      const thickness = Math.max(1, box.fontSize / 14);
      const decorationY = box.decoration === "underline" ? baseline + box.fontSize * 0.4 : baseline;
      const lineWidth = box.align === "justify" && !line.last ? box.w : width;
      ctx.fillRect(
        box.align === "justify" ? box.x : startX,
        decorationY - thickness / 2,
        lineWidth,
        thickness,
      );
    }
    lineY += box.lineHeight;
  }
}
