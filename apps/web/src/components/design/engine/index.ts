/**
 * Design board editor engine: pure TypeScript, no React.
 *
 * Flow: `createDesignDoc(openedDocument)` -> run an op from `ops.ts` with an `OpContext`
 * -> `applyChanges(doc, edit.changes)` locally -> `history.record(...)` -> send `edit.changes`.
 * Remote change sets go through `applyChanges` too (after `observeChanges(clock, changes)`).
 */
export {
  type Matrix,
  type Point,
  type Rect,
  type Box,
  IDENTITY_MATRIX,
  multiplyMatrix,
  nodeLocalMatrix,
  boxCorners,
  boundsOfPoints,
  unionRects,
  rectsIntersect,
  rectContains,
} from "./geometry";
export { type DesignClock, makeDesignClock, observeChanges } from "./hlc";
export {
  type DesignDoc,
  type DesignReader,
  createDesignDoc,
  applyChanges,
  ancestors,
  descendants,
  absoluteBox,
  worldBounds,
  worldToLocal,
  topLevelAncestor,
} from "./doc";
export { type StackItem, type StackResult } from "./layout";
export { deepEqual } from "./draft";
export {
  type OpContext,
  type DesignEdit,
  type DesignNodeInput,
  type DesignNodePatch,
  type InsertTarget,
  type ReorderDirection,
  type AlignEdge,
  createNode,
  setNodeProps,
  moveNodes,
  moveAndReparentNodes,
  resizeNode,
  scaleNodes,
  rotateNodes,
  reparentNodes,
  reorderNodes,
  groupNodes,
  ungroupNodes,
  frameSelection,
  wrapInStack,
  deleteNodes,
  duplicateNodes,
  alignNodes,
  distributeNodes,
  createPage,
  renamePage,
  updatePage,
  duplicatePage,
  deletePage,
} from "./ops";
export {
  type DesignClipboard,
  type DesignPasteEdit,
  DESIGN_CLIPBOARD_MIME,
  serializeClipboard,
  parseClipboard,
  pasteClipboard,
} from "./clipboard";
export {
  type HitTestOptions,
  type MarqueeOptions,
  hitTestPoint,
  hitTestMarquee,
  findDropContainer,
} from "./hitTest";
export {
  type SnapGuide,
  type SnapOptions,
  type SnapResult,
  computeSnap,
  snapTargets,
} from "./snap";
export { type DesignHistory, createDesignHistory } from "./history";
export { type ExportOptions, type LoadImage, exportNodeToPng } from "./export";
export {
  type DesignFontOption,
  DESIGN_FONTS,
  DEFAULT_FONT_FAMILY,
  fontStack,
  loadDesignFont,
  ensureFontsForNodes,
  fontsReadyForNodes,
} from "./fonts";
