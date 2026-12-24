import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesignEffect,
  DesignNode,
  DesignPaint,
  DesignStroke,
} from "@t3tools/contracts/designBoard";
import {
  createContext,
  use,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import { useAssetUrlState } from "~/assets/assetUrls";

import { fontStack } from "./engine";
import {
  DESIGN_THUMBNAIL_SIDES,
  designThumbnail,
  subscribeDesignThumbnail,
} from "./designThumbnails";
import { type DesignViewStore, useViewNode } from "./designViewStore";
import type { DesignNodeOf } from "./designTypes";

const DEFAULT_NOTE_FILL = "#fde68a";
export const DEFAULT_TEXT_COLOR = "#1c1917";
const DEFAULT_LINE_HEIGHT = 1.375;

export interface DesignRenderContext {
  readonly store: DesignViewStore;
  readonly environmentId: EnvironmentId;
  readonly boardKey: string;
}

const DesignRenderContextValue = createContext<DesignRenderContext | null>(null);

function useRenderContext(): DesignRenderContext {
  const context = use(DesignRenderContextValue);
  if (!context) throw new Error("DesignNodeView rendered outside its canvas");
  return context;
}

function useDesignAssetUrl(assetId: string | null): string | null {
  const context = useRenderContext();
  // Every image on the board shares one minted base, so opening a board costs one request.
  const state = useAssetUrlState(
    assetId ? context.environmentId : null,
    assetId ? { _tag: "design-board-assets", boardKey: context.boardKey } : null,
  );
  if (state._tag !== "Success" || !assetId) return null;
  return `${state.url.slice(0, state.url.lastIndexOf("/") + 1)}${assetId}`;
}

const noSubscription = () => () => {};

/** The URL to draw an image `side` world units across: its thumbnail while that is sharp enough. */
function useDesignImageUrl(assetId: string | null, side: number): string | null {
  const { store } = useRenderContext();
  const original = useDesignAssetUrl(assetId);
  // The smallest tier still sharp at this size; -1 when only the original is.
  const tier = useSyncExternalStore(
    (callback) => store.subscribeZoom(callback),
    () => {
      const pixels = side * store.zoom * window.devicePixelRatio;
      return DESIGN_THUMBNAIL_SIDES.findIndex((thumbnailSide) => pixels <= thumbnailSide);
    },
  );
  const wantsThumbnail = tier >= 0 && original !== null && assetId !== null;
  const thumbnail = useSyncExternalStore(
    wantsThumbnail
      ? (callback) => subscribeDesignThumbnail(assetId, original, callback)
      : noSubscription,
    () => (wantsThumbnail ? designThumbnail(assetId, tier) : null),
  );
  if (!original) return null;
  if (!wantsThumbnail) return original;
  // Drawing the original while the thumbnail is made would cost the full decode this avoids.
  if (thumbnail === undefined) return null;
  return thumbnail ?? original;
}

function gradientStops(paint: Extract<DesignPaint, { stops: unknown }>): string {
  return paint.stops.map((stop) => `${stop.color} ${Math.round(stop.at * 1000) / 10}%`).join(", ");
}

/** CSS background layer for a paint; image paints render as their own layer element instead. */
function paintToCss(paint: DesignPaint): string | null {
  switch (paint.type) {
    case "solid":
      return `linear-gradient(${paint.color}, ${paint.color})`;
    case "linear":
      return `linear-gradient(${paint.angle ?? 180}deg, ${gradientStops(paint)})`;
    case "radial":
      return `radial-gradient(closest-side, ${gradientStops(paint)})`;
    case "image":
      return null;
  }
}

/** Later fills paint on top, while CSS lists its top layer first. */
function backgroundOf(fills: ReadonlyArray<DesignPaint> | undefined): string | undefined {
  if (!fills || fills.length === 0) return undefined;
  const layers = fills.toReversed().flatMap((paint) => paintToCss(paint) ?? []);
  return layers.length > 0 ? layers.join(", ") : undefined;
}

function radiusOf(node: DesignNode): string | undefined {
  if (node.type === "ellipse") return "50%";
  if (node.type !== "frame" && node.type !== "rect")
    return node.type === "note" ? "4px" : undefined;
  const radius = node.radius;
  if (radius === undefined) return undefined;
  return typeof radius === "number"
    ? `${radius}px`
    : radius.map((corner) => `${corner}px`).join(" ");
}

function boxEffects(effects: ReadonlyArray<DesignEffect> | undefined): CSSProperties {
  if (!effects || effects.length === 0) return {};
  const shadows: string[] = [];
  const filters: string[] = [];
  let backdrop: string | undefined;
  for (const effect of effects) {
    if (!("radius" in effect)) {
      shadows.push(
        `${effect.type === "inner-shadow" ? "inset " : ""}${effect.x}px ${effect.y}px ${effect.blur}px ${effect.spread}px ${effect.color}`,
      );
    } else if (effect.type === "layer-blur") {
      filters.push(`blur(${effect.radius}px)`);
    } else {
      backdrop = `blur(${effect.radius}px)`;
    }
  }
  return {
    ...(shadows.length > 0 ? { boxShadow: shadows.join(", ") } : {}),
    ...(filters.length > 0 ? { filter: filters.join(" ") } : {}),
    ...(backdrop ? { backdropFilter: backdrop } : {}),
  };
}

/** Shapes drawn in SVG and text take shadows as a filter, which follows their outline. */
function outlineEffects(effects: ReadonlyArray<DesignEffect> | undefined): CSSProperties {
  if (!effects || effects.length === 0) return {};
  const filters = effects.flatMap((effect) =>
    effect.type === "drop-shadow"
      ? [`drop-shadow(${effect.x}px ${effect.y}px ${effect.blur / 2}px ${effect.color})`]
      : effect.type === "layer-blur"
        ? [`blur(${effect.radius}px)`]
        : [],
  );
  const backdrop = effects.find((effect) => effect.type === "backdrop-blur");
  return {
    ...(filters.length > 0 ? { filter: filters.join(" ") } : {}),
    ...(backdrop?.type === "backdrop-blur" ? { backdropFilter: `blur(${backdrop.radius}px)` } : {}),
  };
}

function solidColorOf(paint: DesignPaint | undefined): string | null {
  if (!paint) return null;
  if (paint.type === "solid") return paint.color;
  if (paint.type === "linear" || paint.type === "radial") return paint.stops[0]?.color ?? null;
  return null;
}

function frameStyle(node: DesignNode, zIndex: number): CSSProperties {
  return {
    position: "absolute",
    left: node.x,
    top: node.y,
    width: node.w,
    height: node.h,
    zIndex,
    ...(node.rotation ? { transform: `rotate(${node.rotation}deg)` } : {}),
    ...(node.opacity !== undefined && node.opacity < 1 ? { opacity: node.opacity } : {}),
    ...(node.blendMode && node.blendMode !== "normal"
      ? { mixBlendMode: node.blendMode as CSSProperties["mixBlendMode"] }
      : {}),
  };
}

/** One overlay element per stroke so inside, center and outside strokes all stack correctly. */
function StrokeLayers(props: {
  readonly strokes: ReadonlyArray<DesignStroke> | undefined;
  readonly radius: string | undefined;
}) {
  if (!props.strokes || props.strokes.length === 0) return null;
  return props.strokes.map((stroke, index) => {
    const color = solidColorOf(stroke.paint) ?? "#000000";
    const sides = stroke.sides ?? {
      top: stroke.width,
      right: stroke.width,
      bottom: stroke.width,
      left: stroke.width,
    };
    const align = stroke.align ?? "center";
    const offset = (width: number) =>
      align === "inside" ? 0 : align === "outside" ? -width : -width / 2;
    const style: CSSProperties = {
      position: "absolute",
      pointerEvents: "none",
      top: offset(sides.top),
      right: offset(sides.right),
      bottom: offset(sides.bottom),
      left: offset(sides.left),
      borderStyle:
        stroke.dash && stroke.dash.length > 0
          ? stroke.dash[0]! <= 2
            ? "dotted"
            : "dashed"
          : "solid",
      borderColor: color,
      borderTopWidth: sides.top,
      borderRightWidth: sides.right,
      borderBottomWidth: sides.bottom,
      borderLeftWidth: sides.left,
      borderRadius: props.radius,
    };
    // oxlint-disable-next-line react/no-array-index-key -- strokes have no ids
    return <span key={index} aria-hidden style={style} />;
  });
}

function ImagePaintLayer(props: {
  readonly assetId: string;
  readonly fit: "fill" | "fit" | "crop" | "tile";
  readonly radius: string | undefined;
  readonly side: number;
}) {
  const url = useDesignImageUrl(props.assetId, props.side);
  if (!url) return <span aria-hidden aria-busy="true" />;
  if (props.fit === "tile") {
    return (
      <span
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          borderRadius: props.radius,
          backgroundImage: `url("${url}")`,
          backgroundRepeat: "repeat",
        }}
      />
    );
  }
  // An <img> decodes off the main thread; a CSS background stalls the frame that rasters it.
  return (
    <img
      src={url}
      alt=""
      aria-hidden
      draggable={false}
      decoding="async"
      className="pointer-events-none absolute inset-0 size-full max-w-none"
      style={{ borderRadius: props.radius, objectFit: props.fit === "fit" ? "contain" : "cover" }}
    />
  );
}

function ImagePaints(props: {
  readonly fills: ReadonlyArray<DesignPaint> | undefined;
  readonly radius: string | undefined;
  readonly side: number;
}) {
  return (props.fills ?? []).map((paint, index) =>
    paint.type === "image" && paint.assetId ? (
      <ImagePaintLayer
        // oxlint-disable-next-line react/no-array-index-key -- paints have no ids
        key={index}
        assetId={paint.assetId}
        fit={paint.fit}
        radius={props.radius}
        // Tiles repeat at the image's own size, so a smaller copy would change the pattern.
        side={paint.fit === "tile" ? Infinity : props.side}
      />
    ) : null,
  );
}

/**
 * The page's node tree. Kept apart from the canvas, which re-renders on every pan and zoom frame,
 * so the compiler-memoized output lets React skip every node view when only the view moved.
 */
export function DesignNodeLayer(props: {
  readonly store: DesignViewStore;
  readonly environmentId: EnvironmentId;
  readonly boardKey: string;
  readonly roots: readonly DesignNode[];
}) {
  return (
    <DesignRenderContextValue
      value={{ store: props.store, environmentId: props.environmentId, boardKey: props.boardKey }}
    >
      {props.roots.map((node, index) => (
        <DesignNodeView key={node.id} id={node.id} zIndex={index} />
      ))}
    </DesignRenderContextValue>
  );
}

/** Renders one node and, through its own subscriptions, its children. */
function DesignNodeView(props: { readonly id: string; readonly zIndex: number }) {
  const { store } = useRenderContext();
  const { node, children, culled, editing } = useViewNode(store, props.id);
  if (!node || node.hidden === true || culled) return null;
  const kids = children.map((child, index) => (
    <DesignNodeView key={child.id} id={child.id} zIndex={index} />
  ));
  return renderNode(node, props.zIndex, kids, editing);
}

function renderNode(node: DesignNode, zIndex: number, kids: ReactNode, editing: boolean) {
  const base = frameStyle(node, zIndex);
  const radius = radiusOf(node);
  switch (node.type) {
    case "frame":
    case "rect":
    case "ellipse":
      return (
        <div
          data-design-node={node.id}
          style={{
            ...base,
            background: backgroundOf(node.fills),
            borderRadius: radius,
            overflow: node.type === "frame" && node.clip === true ? "hidden" : undefined,
            ...boxEffects(node.effects),
          }}
        >
          <ImagePaints fills={node.fills} radius={radius} side={Math.max(node.w, node.h)} />
          {kids}
          <StrokeLayers strokes={node.strokes} radius={radius} />
        </div>
      );
    case "group":
      return (
        <div data-design-node={node.id} style={{ ...base, ...outlineEffects(node.effects) }}>
          {kids}
        </div>
      );
    case "polygon":
    case "path":
      return (
        <div data-design-node={node.id} style={{ ...base, ...outlineEffects(node.effects) }}>
          <VectorShape node={node} />
        </div>
      );
    case "text":
      return <TextNodeView node={node} base={base} editing={editing} />;
    case "image":
      return <ImageNodeView node={node} base={base} radius={radius} />;
    case "note":
      return (
        <div
          data-design-node={node.id}
          style={{
            ...base,
            background: backgroundOf(node.fills) ?? DEFAULT_NOTE_FILL,
            borderRadius: radius,
            color: DEFAULT_TEXT_COLOR,
            boxShadow: "0 1px 2px rgb(0 0 0 / 0.08), 0 4px 12px rgb(0 0 0 / 0.06)",
            ...boxEffects(node.effects),
            visibility: editing ? "hidden" : undefined,
          }}
          className="overflow-hidden p-3 text-sm leading-snug break-words whitespace-pre-wrap"
        >
          {node.text}
        </div>
      );
  }
}

export function textStyle(node: DesignNodeOf<"text">): CSSProperties {
  const font = node.font;
  const fills = node.fills ?? [];
  const single = fills.length === 1 && fills[0]!.type === "solid" ? fills[0]!.color : null;
  const layered = fills.length > 0 && single === null ? backgroundOf(fills) : undefined;
  return {
    fontFamily: fontStack(font.family),
    fontSize: font.size,
    fontWeight: font.weight,
    fontStyle: font.italic ? "italic" : undefined,
    lineHeight: font.lineHeight ?? DEFAULT_LINE_HEIGHT,
    letterSpacing: font.letterSpacing ? `${font.letterSpacing}px` : undefined,
    textDecoration:
      font.decoration === "underline"
        ? "underline"
        : font.decoration === "strikethrough"
          ? "line-through"
          : undefined,
    textTransform: font.transform && font.transform !== "none" ? font.transform : undefined,
    textAlign: node.align ?? "left",
    whiteSpace: node.autoSize === "width" ? "pre" : "pre-wrap",
    overflowWrap: "break-word",
    color: layered
      ? "transparent"
      : (single ?? (fills.length === 0 ? DEFAULT_TEXT_COLOR : undefined)),
    ...(layered
      ? { backgroundImage: layered, backgroundClip: "text", WebkitBackgroundClip: "text" }
      : {}),
  };
}

function TextNodeView(props: {
  readonly node: DesignNodeOf<"text">;
  readonly base: CSSProperties;
  readonly editing: boolean;
}) {
  const { node } = props;
  return (
    <div
      data-design-node={node.id}
      style={{
        ...props.base,
        display: "flex",
        flexDirection: "column",
        justifyContent:
          node.verticalAlign === "middle"
            ? "center"
            : node.verticalAlign === "bottom"
              ? "flex-end"
              : "flex-start",
        visibility: props.editing ? "hidden" : undefined,
        ...outlineEffects(node.effects),
      }}
    >
      <div style={textStyle(node)}>{node.text}</div>
    </div>
  );
}

function ImageNodeView(props: {
  readonly node: DesignNodeOf<"image">;
  readonly base: CSSProperties;
  readonly radius: string | undefined;
}) {
  const { node } = props;
  const url = useDesignImageUrl(node.assetId, Math.max(node.w, node.h));
  return (
    <div
      data-design-node={node.id}
      style={{ ...props.base, borderRadius: props.radius, ...boxEffects(node.effects) }}
      aria-busy={url ? undefined : true}
      className={url ? "overflow-hidden" : "overflow-hidden bg-muted"}
    >
      {url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          decoding="async"
          data-design-asset={node.assetId}
          className="pointer-events-none size-full max-w-none"
          style={{
            objectFit: node.fit === "fit" ? "contain" : node.fit === "crop" ? "cover" : "fill",
          }}
        />
      ) : null}
      <StrokeLayers strokes={node.strokes} radius={props.radius} />
    </div>
  );
}

function polygonPoints(node: DesignNodeOf<"polygon">): string {
  const sides = Math.max(3, Math.round(node.sides));
  const star = node.innerRatio !== undefined;
  const count = star ? sides * 2 : sides;
  const points: string[] = [];
  for (let index = 0; index < count; index++) {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
    const scale = star && index % 2 === 1 ? node.innerRatio! : 1;
    points.push(
      `${node.w / 2 + Math.cos(angle) * (node.w / 2) * scale},${node.h / 2 + Math.sin(angle) * (node.h / 2) * scale}`,
    );
  }
  return points.join(" ");
}

/** Catmull-Rom through the points, as cubic Béziers. */
function pathData(points: ReadonlyArray<number>, closed: boolean, smooth: boolean): string {
  const count = Math.floor(points.length / 2);
  if (count === 0) return "";
  const at = (index: number) => {
    const wrapped = closed ? (index + count) % count : Math.min(count - 1, Math.max(0, index));
    return { x: points[wrapped * 2]!, y: points[wrapped * 2 + 1]! };
  };
  let d = `M${at(0).x},${at(0).y}`;
  const segments = closed ? count : count - 1;
  for (let index = 0; index < segments; index++) {
    const p1 = at(index);
    const p2 = at(index + 1);
    if (!smooth) {
      d += ` L${p2.x},${p2.y}`;
      continue;
    }
    const p0 = at(index - 1);
    const p3 = at(index + 2);
    d += ` C${p1.x + (p2.x - p0.x) / 6},${p1.y + (p2.y - p0.y) / 6} ${p2.x - (p3.x - p1.x) / 6},${p2.y - (p3.y - p1.y) / 6} ${p2.x},${p2.y}`;
  }
  return closed ? `${d} Z` : d;
}

function capShape(
  cap: "none" | "arrow" | "circle" | undefined,
  tip: { x: number; y: number },
  from: { x: number; y: number },
  width: number,
  color: string,
  key: string,
) {
  if (!cap || cap === "none") return null;
  if (cap === "circle") {
    return <circle key={key} cx={tip.x} cy={tip.y} r={width * 1.5 + 1.5} fill={color} />;
  }
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const size = width * 3 + 6;
  const spread = Math.PI / 7;
  const left = {
    x: tip.x - size * Math.cos(angle - spread),
    y: tip.y - size * Math.sin(angle - spread),
  };
  const right = {
    x: tip.x - size * Math.cos(angle + spread),
    y: tip.y - size * Math.sin(angle + spread),
  };
  return (
    <polygon
      key={key}
      points={`${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}`}
      fill={color}
      stroke={color}
      strokeWidth={width}
      strokeLinejoin="round"
    />
  );
}

function SvgPaintDefs(props: { readonly id: string; readonly paint: DesignPaint | undefined }) {
  const paint = props.paint;
  if (!paint || (paint.type !== "linear" && paint.type !== "radial")) return null;
  const stops = paint.stops.map((stop, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- gradient stops have no ids
    <stop key={index} offset={stop.at} stopColor={stop.color} />
  ));
  if (paint.type === "radial") return <radialGradient id={props.id}>{stops}</radialGradient>;
  return (
    <linearGradient
      id={props.id}
      gradientTransform={`rotate(${(paint.angle ?? 180) - 90} 0.5 0.5)`}
    >
      {stops}
    </linearGradient>
  );
}

function svgPaint(paint: DesignPaint | undefined, id: string): string {
  if (!paint) return "none";
  if (paint.type === "solid") return paint.color;
  if (paint.type === "image") return "none";
  return `url(#${id})`;
}

function VectorShape(props: { readonly node: DesignNodeOf<"polygon" | "path"> }) {
  const { node } = props;
  const fill = node.fills?.at(-1);
  const stroke = node.strokes?.[0];
  const strokeColor = solidColorOf(stroke?.paint) ?? "none";
  const width = stroke?.width ?? 0;
  const fillId = `design-fill-${node.id}`;
  const closed = node.type === "polygon" || node.closed === true;
  const points = node.type === "path" ? node.points : [];
  const count = Math.floor(points.length / 2);
  const point = (index: number) => ({ x: points[index * 2]!, y: points[index * 2 + 1]! });
  return (
    <svg aria-hidden width={node.w} height={node.h} className="absolute inset-0 overflow-visible">
      <defs>
        <SvgPaintDefs id={fillId} paint={fill} />
      </defs>
      {node.type === "polygon" ? (
        <polygon
          points={polygonPoints(node)}
          fill={svgPaint(fill, fillId)}
          stroke={strokeColor}
          strokeWidth={width}
          strokeLinejoin={stroke?.join ?? "miter"}
          strokeDasharray={stroke?.dash?.join(" ")}
        />
      ) : (
        <>
          <path
            d={pathData(points, closed, node.smooth === true)}
            fill={closed ? svgPaint(fill, fillId) : "none"}
            stroke={strokeColor}
            strokeWidth={width}
            strokeLinecap={stroke?.cap ?? "round"}
            strokeLinejoin={stroke?.join ?? "round"}
            strokeDasharray={stroke?.dash?.join(" ")}
          />
          {count >= 2 && !closed
            ? [
                capShape(node.startCap, point(0), point(1), width, strokeColor, "start"),
                capShape(
                  node.endCap,
                  point(count - 1),
                  point(count - 2),
                  width,
                  strokeColor,
                  "end",
                ),
              ]
            : null}
        </>
      )}
    </svg>
  );
}
