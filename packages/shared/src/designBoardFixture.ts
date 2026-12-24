import type {
  DesignAsset,
  DesignBoardDocument,
  DesignNode,
  DesignPage,
} from "@t3tools/contracts/designBoard";

/**
 * Seeded design boards for benchmarks and tests: ids are `n<index>` and revs are fixed, so one
 * shape/size/seed is always the same board. In "deep", `n<k>` (k < 250) sits at depth k.
 */
export type DesignBoardFixtureShape = "flat" | "wide" | "deep" | "text" | "stack" | "mixed";

export interface DesignBoardFixtureOptions {
  readonly shape: DesignBoardFixtureShape;
  readonly nodes: number;
  readonly seed?: number;
}

export const DESIGN_FIXTURE_PAGE = "page-1";
const DESIGN_FIXTURE_DEEP_CHAIN = 250;

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Valid ascending fractional-index integer keys ("a0", "a1", ..., "b10", ...). */
function designFixtureOrder(index: number): string {
  if (index < 62) return `a${DIGITS[index]}`;
  let rest = index - 62;
  if (rest < 62 ** 2) return `b${DIGITS[Math.floor(rest / 62)]}${DIGITS[rest % 62]}`;
  rest -= 62 ** 2;
  return `c${DIGITS[Math.floor(rest / 62 ** 2) % 62]}${DIGITS[Math.floor(rest / 62) % 62]}${DIGITS[rest % 62]}`;
}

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

export function makeDesignBoardFixture(options: DesignBoardFixtureOptions): DesignBoardDocument {
  const random = mulberry32(options.seed ?? 1);
  const int = (max: number) => Math.floor(random() * max);
  const pick = <T>(values: readonly T[]): T => values[int(values.length)]!;
  const pages: DesignPage[] = [
    { id: DESIGN_FIXTURE_PAGE, name: "Page 1", order: "a0", rev: { at: 1, by: "fixture" } },
  ];
  const assets: DesignAsset[] = [];
  const nodes: DesignNode[] = [];
  const childCount = new Map<string, number>();

  const add = (
    spec: { readonly type: DesignNode["type"] } & Partial<DesignNode>,
    parentId: string | null,
    pageId = DESIGN_FIXTURE_PAGE,
  ): string => {
    const id = `n${nodes.length}`;
    const key = `${pageId}\u0000${parentId ?? ""}`;
    const index = childCount.get(key) ?? 0;
    childCount.set(key, index + 1);
    const base = {
      id,
      pageId,
      parentId,
      order: designFixtureOrder(index),
      x: int(4000),
      y: int(4000),
      w: 20 + int(200),
      h: 20 + int(200),
      rev: { at: 1_000 + nodes.length, by: "fixture" },
    };
    const extra: Partial<DesignNode> = {};
    switch (spec.type) {
      case "text":
        Object.assign(extra, {
          text: `Label ${id}`,
          font: { family: "Inter", size: 12 + int(24), weight: pick([400, 600]) },
        });
        break;
      case "note":
        Object.assign(extra, { text: `Note ${id}` });
        break;
      case "polygon":
        Object.assign(extra, { sides: 3 + int(5) });
        break;
      case "path":
        Object.assign(extra, {
          points: Array.from({ length: 8 }, () => int(200)),
          strokes: [{ paint: { type: "solid", color: "#111111" }, width: 2 }],
        });
        break;
      default:
        if (spec.type !== "group") {
          Object.assign(extra, { fills: [{ type: "solid", color: pick(COLORS) }] });
        }
    }
    nodes.push({ ...base, ...extra, ...spec } as DesignNode);
    return id;
  };
  const shapeType = () => pick(["rect", "ellipse", "rect", "polygon"] as const);
  const remaining = () => options.nodes - nodes.length;

  switch (options.shape) {
    case "flat":
      while (remaining() > 0) add({ type: shapeType() }, null);
      break;
    case "wide": {
      const perFrame = Math.max(1, Math.round(Math.sqrt(options.nodes)));
      while (remaining() > 0) {
        const frame = add({ type: "frame", w: 2000, h: 2000 }, null);
        for (let i = 0; i < perFrame && remaining() > 0; i++) add({ type: shapeType() }, frame);
      }
      break;
    }
    case "deep":
      while (remaining() > 0) {
        let parent: string | null = null;
        for (let depth = 0; depth < DESIGN_FIXTURE_DEEP_CHAIN && remaining() > 0; depth++) {
          parent = add(
            { type: "frame", x: 5, y: 5, w: 1000, h: 1000, rotation: int(7) - 3 },
            parent,
          );
        }
      }
      break;
    case "text":
      while (remaining() > 0) {
        if (random() < 0.5) {
          add({ type: "text" }, null);
          continue;
        }
        const frame = add({ type: "frame", w: 800, h: 800 }, null);
        for (let i = 0; i < 20 && remaining() > 0; i++) add({ type: "text" }, frame);
      }
      break;
    case "stack":
      while (remaining() > 0) {
        const outer = add(stackFrame(pick(["row", "column"]), "hug"), null);
        for (let i = 0; i < 4 && remaining() > 0; i++) {
          const inner = add(stackFrame(pick(["row", "column"]), "fill"), outer);
          for (let j = 0; j < 6 && remaining() > 0; j++) {
            add(
              {
                type: pick(["rect", "text"] as const),
                sizing: { h: pick(["fixed", "fill", "hug"]), v: pick(["fixed", "hug"]) },
              },
              inner,
            );
          }
        }
      }
      break;
    case "mixed": {
      pages.push({ id: "page-2", name: "Page 2", order: "a1", rev: { at: 2, by: "fixture" } });
      for (let i = 0; i < 8; i++) {
        assets.push({
          id: `asset-${i}`,
          mimeType: "image/png",
          width: 256,
          height: 256,
          byteLength: 4096 + i,
        });
      }
      while (remaining() > 0) {
        const pageId = random() < 0.8 ? DESIGN_FIXTURE_PAGE : "page-2";
        const frame = add({ type: "frame", w: 1200, h: 900, clip: true }, null, pageId);
        const group = add({ type: "group" }, frame, pageId);
        for (let i = 0; i < 12 && remaining() > 0; i++) {
          const type = pick(["rect", "ellipse", "text", "path", "image", "note"] as const);
          const parent = random() < 0.5 ? group : frame;
          if (type === "image") {
            add({ type, assetId: pick(assets).id }, parent, pageId);
          } else if (type === "rect" && random() < 0.2) {
            add(
              { type, fills: [{ type: "image", assetId: pick(assets).id, fit: "fill" }] },
              parent,
              pageId,
            );
          } else {
            add({ type }, parent, pageId);
          }
        }
      }
      break;
    }
  }

  return {
    version: 2,
    boardKey: `fixture:${options.shape}:${options.nodes}`,
    serverRev: nodes.length,
    pages,
    nodes,
    tombstones: [],
    assets,
  };
}

const COLORS = ["#ef4444", "#3b82f6", "#22c55e", "#eab308", "#a855f7", "#0f172a"] as const;

function stackFrame(direction: "row" | "column", sizing: "hug" | "fill") {
  return {
    type: "frame" as const,
    layout: {
      direction,
      gap: 8,
      padding: [12, 12, 12, 12] as [number, number, number, number],
      justify: "start" as const,
      align: "start" as const,
    },
    sizing: { h: sizing, v: "hug" as const },
  };
}
