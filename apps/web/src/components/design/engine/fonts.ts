import type { DesignFont, DesignNode } from "@t3tools/contracts/designBoard";

export interface DesignFontOption {
  /** Stored in `font.family`. */
  readonly family: string;
  readonly category: "sans" | "serif" | "mono" | "display" | "handwriting";
  /** `system` uses installed fonts, `bundled` ships with the app, `google` loads on demand. */
  readonly source: "system" | "bundled" | "google";
  readonly weights: readonly number[];
  /** CSS font-family value for rendering. */
  readonly stack: string;
}

const SANS_FALLBACK = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SERIF_FALLBACK = 'ui-serif, Georgia, Cambria, "Times New Roman", serif';
const MONO_FALLBACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
const ALL_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900] as const;

const fallbackFor = (category: DesignFontOption["category"]) =>
  category === "serif" ? SERIF_FALLBACK : category === "mono" ? MONO_FALLBACK : SANS_FALLBACK;

function google(
  family: string,
  category: DesignFontOption["category"],
  weights: readonly number[] = [400, 500, 600, 700],
): DesignFontOption {
  return {
    family,
    category,
    source: "google",
    weights,
    stack: `"${family}", ${fallbackFor(category)}`,
  };
}

export const DEFAULT_FONT_FAMILY = "Inter";

export const DESIGN_FONTS: readonly DesignFontOption[] = [
  {
    family: "Inter",
    category: "sans",
    source: "bundled",
    weights: ALL_WEIGHTS,
    stack: `"Inter Variable", "Inter", ${SANS_FALLBACK}`,
  },
  {
    family: "System UI",
    category: "sans",
    source: "system",
    weights: ALL_WEIGHTS,
    stack: SANS_FALLBACK,
  },
  {
    family: "System Serif",
    category: "serif",
    source: "system",
    weights: [400, 700],
    stack: SERIF_FALLBACK,
  },
  {
    family: "System Mono",
    category: "mono",
    source: "system",
    weights: [400, 700],
    stack: MONO_FALLBACK,
  },
  google("Roboto", "sans", [300, 400, 500, 700, 900]),
  google("Open Sans", "sans", [300, 400, 500, 600, 700, 800]),
  google("Lato", "sans", [300, 400, 700, 900]),
  google("Montserrat", "sans", ALL_WEIGHTS),
  google("Poppins", "sans", [300, 400, 500, 600, 700, 800]),
  google("DM Sans", "sans", ALL_WEIGHTS),
  google("Manrope", "sans", [200, 300, 400, 500, 600, 700, 800]),
  google("Plus Jakarta Sans", "sans", [200, 300, 400, 500, 600, 700, 800]),
  google("Space Grotesk", "sans", [300, 400, 500, 600, 700]),
  google("Work Sans", "sans", ALL_WEIGHTS),
  google("IBM Plex Sans", "sans", [300, 400, 500, 600, 700]),
  google("Nunito", "sans", [300, 400, 600, 700, 800, 900]),
  google("Playfair Display", "serif", [400, 500, 600, 700, 800, 900]),
  google("Merriweather", "serif", [300, 400, 700, 900]),
  google("Lora", "serif", [400, 500, 600, 700]),
  google("Source Serif 4", "serif", [300, 400, 600, 700]),
  google("Fraunces", "serif", [300, 400, 600, 700, 900]),
  google("JetBrains Mono", "mono", [300, 400, 500, 700]),
  google("IBM Plex Mono", "mono", [300, 400, 500, 700]),
  google("Fira Code", "mono", [300, 400, 500, 700]),
  google("Bebas Neue", "display", [400]),
  google("Caveat", "handwriting", [400, 500, 700]),
];

const byFamily = new Map(DESIGN_FONTS.map((option) => [option.family, option]));

/** CSS font-family for a stored family; unknown families still render with a fallback. */
export function fontStack(family: string): string {
  return byFamily.get(family)?.stack ?? `"${family.replaceAll('"', "")}", ${SANS_FALLBACK}`;
}

/** Canvas `ctx.font` shorthand for a node font. */
export function canvasFont(font: DesignFont): string {
  return `${font.italic ? "italic " : ""}${Math.round(font.weight)} ${font.size}px ${fontStack(font.family)}`;
}

export function transformText(text: string, transform: string | undefined): string {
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

type MeasureContext = Pick<CanvasRenderingContext2D, "font" | "measureText"> & {
  letterSpacing?: string;
};

export interface TextLine {
  readonly words: readonly string[];
  readonly last: boolean;
}

export function wrapLines(
  ctx: Pick<MeasureContext, "measureText">,
  text: string,
  width: number,
  wrap: boolean,
): TextLine[] {
  const lines: TextLine[] = [];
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

let measureContext: MeasureContext | null = null;

function textMeasureContext(): MeasureContext | null {
  if (measureContext) return measureContext;
  if (typeof OffscreenCanvas !== "undefined") {
    measureContext = new OffscreenCanvas(1, 1).getContext("2d");
  } else if (typeof document !== "undefined") {
    measureContext = document.createElement("canvas").getContext("2d");
  }
  return measureContext;
}

const DEFAULT_LINE_HEIGHT = 1.375;

/**
 * The box an auto-sizing text layer needs for its text and font: width and height for `width`,
 * height at the current width otherwise. Null for fixed text or where no canvas can measure.
 */
export function measureTextBox(
  node: Extract<DesignNode, { type: "text" }>,
): { w: number; h: number } | null {
  const autoSize = node.autoSize ?? "height";
  if (autoSize === "fixed") return null;
  const ctx = textMeasureContext();
  if (!ctx) return null;
  const { font } = node;
  ctx.font = canvasFont(font);
  ctx.letterSpacing = `${font.letterSpacing ?? 0}px`;
  const text = transformText(node.text, font.transform);
  const lineHeight = font.size * (font.lineHeight ?? DEFAULT_LINE_HEIGHT);
  const lines = wrapLines(ctx, text, node.w, autoSize === "height");
  const h = Math.ceil(lines.length * lineHeight);
  if (autoSize === "height") return { w: node.w, h };
  const widest = Math.max(...lines.map((line) => ctx.measureText(line.words.join(" ")).width));
  return { w: Math.max(1, Math.ceil(widest)), h };
}

const loaded = new Map<string, Promise<boolean>>();

/**
 * Loads a Google font's faces for one weight and style, covering the characters in `text`
 * (Latin when empty). The CSS and font bytes are fetched and registered through `FontFace`
 * from bytes, which the desktop app's CSP (`connect-src https:` but `font-src 'self'`) allows,
 * where a stylesheet `<link>` to fonts.googleapis.com would be blocked.
 */
export function loadDesignFont(
  family: string,
  weight = 400,
  italic = false,
  text = "",
): Promise<boolean> {
  const option = byFamily.get(family);
  if (!option || option.source !== "google" || typeof document === "undefined") {
    return Promise.resolve(true);
  }
  const nearest = option.weights.reduce((best, w) =>
    Math.abs(w - weight) < Math.abs(best - weight) ? w : best,
  );
  const needsNonLatin = [...text].some((char) => char.codePointAt(0)! > 0x24f);
  const key = `${family}\u0000${nearest}\u0000${italic}\u0000${needsNonLatin ? text : ""}`;
  const existing = loaded.get(key);
  if (existing) return existing;
  const promise = fetchGoogleFaces(family, nearest, italic, text).catch(() => false);
  loaded.set(key, promise);
  return promise;
}

async function fetchGoogleFaces(
  family: string,
  weight: number,
  italic: boolean,
  text: string,
): Promise<boolean> {
  const url = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replaceAll("%20", "+")}:ital,wght@${italic ? 1 : 0},${weight}&display=swap`;
  const response = await fetch(url);
  if (!response.ok) return false;
  const css = await response.text();
  const codePoints = [...(text || "A")].map((char) => char.codePointAt(0)!);
  const faces: Promise<FontFace>[] = [];
  for (const block of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
    const body = block[1] ?? "";
    const source = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/.exec(body)?.[1];
    if (!source) continue;
    const range = /unicode-range:\s*([^;]+);/.exec(body)?.[1]?.trim();
    if (range && !codePoints.some((point) => inUnicodeRange(range, point))) continue;
    faces.push(
      fetch(source)
        .then((bytes) => bytes.arrayBuffer())
        .then((buffer) =>
          new FontFace(family, buffer, {
            weight: String(weight),
            style: italic ? "italic" : "normal",
            ...(range ? { unicodeRange: range } : {}),
          }).load(),
        ),
    );
  }
  const settled = await Promise.allSettled(faces);
  let any = false;
  for (const result of settled) {
    if (result.status !== "fulfilled") continue;
    document.fonts.add(result.value);
    any = true;
  }
  return any;
}

function inUnicodeRange(range: string, point: number): boolean {
  return range.split(",").some((part) => {
    const [start, end] = part.trim().replace(/^U\+/i, "").split("-");
    const low = Number.parseInt(start ?? "", 16);
    const high = end === undefined ? low : Number.parseInt(end, 16);
    return point >= low && point <= high;
  });
}

/** Loads every font the text and note nodes use, then waits for the browser to have them ready. */
export async function ensureFontsForNodes(nodes: Iterable<DesignNode>): Promise<void> {
  const loads: Promise<unknown>[] = [];
  for (const node of nodes) {
    if (node.type !== "text") continue;
    const { font } = node;
    loads.push(
      loadDesignFont(font.family, font.weight, font.italic ?? false, node.text).then(() =>
        typeof document === "undefined"
          ? []
          : document.fonts.load(canvasFont(font), node.text || "A"),
      ),
    );
  }
  await Promise.allSettled(loads);
}

/**
 * `ensureFontsForNodes`, but resolves after `timeoutMs` at the latest: an edit that remeasures
 * text waits for its face so the measure is right, yet never hangs on a font that won't load.
 */
export function fontsReadyForNodes(nodes: Iterable<DesignNode>, timeoutMs = 1500): Promise<void> {
  return Promise.race([
    ensureFontsForNodes(nodes),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}
