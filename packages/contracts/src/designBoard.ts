import * as Schema from "effect/Schema";

/**
 * One design board per project. Records are stored flat (pages, nodes) so two machines can merge
 * edits record by record: the record with the newer `rev` wins, and deletes are tombstones.
 */

const Id = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64));
const Color = Schema.String.check(Schema.isMaxLength(32));
const Label = Schema.String.check(Schema.isMaxLength(200));
const Text = Schema.String.check(Schema.isMaxLength(20_000));
/** Fractional index; siblings sort by plain string comparison. */
const Order = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128));

/**
 * Hybrid logical clock stamp. Compare `at`, then `by`, so every replica picks the same winner.
 * `at` is a safe integer so `at + 1` always sorts after it.
 */
export const DesignRev = Schema.Struct({
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  by: Id,
});
export type DesignRev = typeof DesignRev.Type;

export const DesignGradientStop = Schema.Struct({ at: Schema.Finite, color: Color });

export const DesignPaint = Schema.Union([
  Schema.Struct({ type: Schema.Literal("solid"), color: Color }),
  Schema.Struct({
    type: Schema.Literals(["linear", "radial"]),
    angle: Schema.optionalKey(Schema.Finite),
    stops: Schema.Array(DesignGradientStop).check(Schema.isMaxLength(16)),
  }),
  Schema.Struct({
    type: Schema.Literal("image"),
    assetId: Id,
    fit: Schema.Literals(["fill", "fit", "crop", "tile"]),
  }),
]);
export type DesignPaint = typeof DesignPaint.Type;

export const DesignStroke = Schema.Struct({
  paint: DesignPaint,
  width: Schema.Finite,
  align: Schema.optionalKey(Schema.Literals(["inside", "center", "outside"])),
  dash: Schema.optionalKey(Schema.Array(Schema.Finite).check(Schema.isMaxLength(8))),
  cap: Schema.optionalKey(Schema.Literals(["butt", "round", "square"])),
  join: Schema.optionalKey(Schema.Literals(["miter", "round", "bevel"])),
  /** Per-side widths for boxes; absent means `width` on every side. */
  sides: Schema.optionalKey(
    Schema.Struct({
      top: Schema.Finite,
      right: Schema.Finite,
      bottom: Schema.Finite,
      left: Schema.Finite,
    }),
  ),
});
export type DesignStroke = typeof DesignStroke.Type;

export const DesignEffect = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["drop-shadow", "inner-shadow"]),
    x: Schema.Finite,
    y: Schema.Finite,
    blur: Schema.Finite,
    spread: Schema.Finite,
    color: Color,
  }),
  Schema.Struct({ type: Schema.Literals(["layer-blur", "backdrop-blur"]), radius: Schema.Finite }),
]);
export type DesignEffect = typeof DesignEffect.Type;

/** Stack layout on a frame (our name; children flow in a row or column). */
export const DesignStackLayout = Schema.Struct({
  direction: Schema.Literals(["row", "column"]),
  gap: Schema.Finite,
  padding: Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite]),
  justify: Schema.Literals(["start", "center", "end", "space-between"]),
  align: Schema.Literals(["start", "center", "end", "stretch"]),
  wrap: Schema.optionalKey(Schema.Boolean),
});
export type DesignStackLayout = typeof DesignStackLayout.Type;

export const DesignSizing = Schema.Literals(["fixed", "hug", "fill"]);
export const DesignConstraint = Schema.Literals(["start", "end", "center", "stretch", "scale"]);

export const DesignFont = Schema.Struct({
  family: Label,
  size: Schema.Finite,
  weight: Schema.Finite,
  italic: Schema.optionalKey(Schema.Boolean),
  /** Multiplier of `size`; absent means 1.375. */
  lineHeight: Schema.optionalKey(Schema.Finite),
  letterSpacing: Schema.optionalKey(Schema.Finite),
  decoration: Schema.optionalKey(Schema.Literals(["none", "underline", "strikethrough"])),
  transform: Schema.optionalKey(Schema.Literals(["none", "uppercase", "lowercase", "capitalize"])),
});
export type DesignFont = typeof DesignFont.Type;

/** Fields every node shares. `x`/`y` are relative to the parent (page origin for top-level nodes). */
const NodeBase = {
  id: Id,
  pageId: Id,
  parentId: Schema.NullOr(Id),
  order: Order,
  name: Schema.optionalKey(Label),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  rotation: Schema.optionalKey(Schema.Finite),
  opacity: Schema.optionalKey(Schema.Finite),
  hidden: Schema.optionalKey(Schema.Boolean),
  locked: Schema.optionalKey(Schema.Boolean),
  blendMode: Schema.optionalKey(Label),
  /** Behaviour inside a parent's stack layout. */
  sizing: Schema.optionalKey(Schema.Struct({ h: DesignSizing, v: DesignSizing })),
  /** Pinned to the parent frame when it resizes (ignored inside a stack layout). */
  constraints: Schema.optionalKey(Schema.Struct({ h: DesignConstraint, v: DesignConstraint })),
  /** Opts a child out of the parent's stack layout. */
  absolute: Schema.optionalKey(Schema.Boolean),
  fills: Schema.optionalKey(Schema.Array(DesignPaint).check(Schema.isMaxLength(16))),
  strokes: Schema.optionalKey(Schema.Array(DesignStroke).check(Schema.isMaxLength(16))),
  effects: Schema.optionalKey(Schema.Array(DesignEffect).check(Schema.isMaxLength(16))),
  rev: DesignRev,
};

/** Corner radius: one value, or [topLeft, topRight, bottomRight, bottomLeft]. */
const Radius = Schema.Union([
  Schema.Finite,
  Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite]),
]);

export const DesignFrameNode = Schema.Struct({
  ...NodeBase,
  type: Schema.Literal("frame"),
  radius: Schema.optionalKey(Radius),
  clip: Schema.optionalKey(Schema.Boolean),
  layout: Schema.optionalKey(DesignStackLayout),
});
export const DesignGroupNode = Schema.Struct({ ...NodeBase, type: Schema.Literal("group") });
export const DesignRectNode = Schema.Struct({
  ...NodeBase,
  type: Schema.Literal("rect"),
  radius: Schema.optionalKey(Radius),
});
export const DesignEllipseNode = Schema.Struct({ ...NodeBase, type: Schema.Literal("ellipse") });
export const DesignPolygonNode = Schema.Struct({
  ...NodeBase,
  type: Schema.Literal("polygon"),
  sides: Schema.Finite,
  /** Present for stars: inner radius as a fraction of the outer one. */
  innerRatio: Schema.optionalKey(Schema.Finite),
});
/** Lines, arrows and pen drawings. Points are flat [x0, y0, x1, y1, ...] relative to the node box. */
export const DesignPathNode = Schema.Struct({
  ...NodeBase,
  type: Schema.Literal("path"),
  points: Schema.Array(Schema.Finite).check(Schema.isMaxLength(20_000)),
  closed: Schema.optionalKey(Schema.Boolean),
  smooth: Schema.optionalKey(Schema.Boolean),
  startCap: Schema.optionalKey(Schema.Literals(["none", "arrow", "circle"])),
  endCap: Schema.optionalKey(Schema.Literals(["none", "arrow", "circle"])),
});
export const DesignTextNode = Schema.Struct({
  ...NodeBase,
  type: Schema.Literal("text"),
  text: Text,
  font: DesignFont,
  align: Schema.optionalKey(Schema.Literals(["left", "center", "right", "justify"])),
  verticalAlign: Schema.optionalKey(Schema.Literals(["top", "middle", "bottom"])),
  autoSize: Schema.optionalKey(Schema.Literals(["width", "height", "fixed"])),
});
export const DesignImageNode = Schema.Struct({
  ...NodeBase,
  type: Schema.Literal("image"),
  assetId: Id,
  fit: Schema.optionalKey(Schema.Literals(["fill", "fit", "crop"])),
});
export const DesignNoteNode = Schema.Struct({
  ...NodeBase,
  type: Schema.Literal("note"),
  text: Text,
});

export const DesignNode = Schema.Union([
  DesignFrameNode,
  DesignGroupNode,
  DesignRectNode,
  DesignEllipseNode,
  DesignPolygonNode,
  DesignPathNode,
  DesignTextNode,
  DesignImageNode,
  DesignNoteNode,
]);
export type DesignNode = typeof DesignNode.Type;
export type DesignNodeType = DesignNode["type"];

export const DesignPage = Schema.Struct({
  id: Id,
  name: Label,
  order: Order,
  background: Schema.optionalKey(Color),
  rev: DesignRev,
});
export type DesignPage = typeof DesignPage.Type;

export const DesignTombstone = Schema.Struct({ id: Id, rev: DesignRev });
export type DesignTombstone = typeof DesignTombstone.Type;

export const DesignAsset = Schema.Struct({
  /** sha256 hex of the bytes, so identical uploads from any machine share one asset. */
  id: Id,
  mimeType: Schema.Literals([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/svg+xml",
  ]),
  width: Schema.Finite,
  height: Schema.Finite,
  byteLength: Schema.Finite,
});
export type DesignAsset = typeof DesignAsset.Type;

export const DESIGN_ASSET_MAX_BYTES = 8 * 1024 * 1024;
export const DESIGN_BOARD_MAX_NODES = 20_000;

/** A whole board as stored and as sent on open. */
export const DesignBoardDocument = Schema.Struct({
  version: Schema.Literal(2),
  /** Repository grouping key, or `project:<projectId>` when the project has no repository. */
  boardKey: Label,
  pages: Schema.Array(DesignPage),
  nodes: Schema.Array(DesignNode).check(Schema.isMaxLength(DESIGN_BOARD_MAX_NODES)),
  tombstones: Schema.Array(DesignTombstone),
  assets: Schema.Array(DesignAsset),
  /** Server-local change counter; clients pass it back to pull only newer records. */
  serverRev: Schema.Finite,
  /** Changes when the server reloads the board; `serverRev` only counts within one incarnation. */
  incarnation: Schema.optionalKey(Id),
});
export type DesignBoardDocument = typeof DesignBoardDocument.Type;

/** A set of record upserts and deletes, merged last-writer-wins per record. */
export const DesignChangeSet = Schema.Struct({
  pages: Schema.Array(DesignPage),
  nodes: Schema.Array(DesignNode),
  tombstones: Schema.Array(DesignTombstone),
  assets: Schema.Array(DesignAsset),
});
export type DesignChangeSet = typeof DesignChangeSet.Type;

export const DesignBoardOpenInput = Schema.Struct({ projectId: Id });
export const DesignBoardApplyInput = Schema.Struct({
  boardKey: Label,
  /** Identifies the sending client so its own changes are not echoed back on the stream. */
  clientId: Id,
  changes: DesignChangeSet,
});
export const DesignBoardApplyResult = Schema.Struct({ serverRev: Schema.Finite });
export const DesignBoardPullInput = Schema.Struct({ boardKey: Label, sinceRev: Schema.Finite });
export const DesignBoardPullResult = Schema.Struct({
  changes: DesignChangeSet,
  serverRev: Schema.Finite,
});
export const DesignBoardSubscribeInput = Schema.Struct({ boardKey: Label, clientId: Id });
export const DesignBoardStreamEvent = Schema.Struct({
  clientId: Id,
  changes: DesignChangeSet,
  serverRev: Schema.Finite,
  /** Set on the first (marker) event of each subscription. */
  incarnation: Schema.optionalKey(Id),
});
export type DesignBoardStreamEvent = typeof DesignBoardStreamEvent.Type;
export const DesignAssetPutInput = Schema.Struct({
  boardKey: Label,
  mimeType: DesignAsset.fields.mimeType,
  base64: Schema.String.check(Schema.isMaxLength(Math.ceil(DESIGN_ASSET_MAX_BYTES / 3) * 4)),
});
export const DesignAssetPutResult = Schema.Struct({ asset: DesignAsset });
export const DesignAssetGetInput = Schema.Struct({ boardKey: Label, assetId: Id });
export const DesignAssetGetResult = Schema.Struct({
  mimeType: DesignAsset.fields.mimeType,
  base64: Schema.String,
});

export class DesignBoardError extends Schema.TaggedError<DesignBoardError>()("DesignBoardError", {
  message: Schema.String,
}) {}
