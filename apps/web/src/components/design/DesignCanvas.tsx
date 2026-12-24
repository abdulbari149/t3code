import type { DesignChangeSet, DesignNode } from "@t3tools/contracts/designBoard";
import { emptyDesignChangeSet } from "@t3tools/shared/designBoard";
import { useGT, useMessages } from "gt-react";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { DEFAULT_TEXT_COLOR, DesignNodeLayer, textStyle } from "./DesignNodeView";
import { type DesignBoardClient, newDesignClientId } from "./designBoardClient";
import { designNodeLabel } from "./designNodeLabel";
import { type DesignTool, isLineTool } from "./designTools";
import type { DesignNodeOf } from "./designTypes";
import { type DesignViewStore, useViewDoc } from "./designViewStore";
import {
  absoluteBox,
  applyChanges,
  computeSnap,
  createNode,
  DEFAULT_FONT_FAMILY,
  type DesignDoc,
  type DesignEdit,
  type DesignNodeInput,
  duplicateNodes,
  findDropContainer,
  hitTestMarquee,
  hitTestPoint,
  moveAndReparentNodes,
  moveNodes,
  type OpContext,
  type Point,
  type Rect,
  resizeNode,
  rotateNodes,
  scaleNodes,
  deleteNodes,
  setNodeProps,
  type SnapGuide,
  unionRects,
  worldBounds,
  worldToLocal,
  snapTargets,
} from "./engine";

export interface DesignView {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

const MIN_ZOOM = 0.02;
const MAX_ZOOM = 64;
const HANDLE = 8;
const ROTATE_REACH = 18;
const SNAP_PX = 6;
const IMAGE_MAX_SIDE = 480;
/** How long the view must rest before the world layer is re-rastered at its new zoom. */
const VIEW_SETTLE_MS = 200;

export const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

export function fitRect(
  rect: Rect | null,
  size: { w: number; h: number },
  maxZoom = 1,
): DesignView {
  const bounds = rect ?? { x: 0, y: 0, w: 390, h: 844 };
  const padding = 64;
  const zoom = clampZoom(
    Math.min(
      maxZoom,
      (size.w - padding * 2) / Math.max(bounds.w, 1),
      (size.h - padding * 2) / Math.max(bounds.h, 1),
    ),
  );
  return {
    zoom,
    x: (size.w - bounds.w * zoom) / 2 - bounds.x * zoom,
    y: (size.h - bounds.h * zoom) / 2 - bounds.y * zoom,
  };
}

export function pageBounds(doc: DesignDoc, pageId: string): Rect | null {
  return unionRects(doc.children(null, pageId).flatMap((node) => worldBounds(doc, node.id) ?? []));
}

type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const HANDLE_CURSOR: Record<Handle, string> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
};

/** The selection's frame: one node's rotated box, or the world bounds of several. */
interface SelectionFrame {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rotation: number;
}

function selectionFrame(doc: DesignDoc, ids: readonly string[]): SelectionFrame | null {
  if (ids.length === 1) {
    const box = absoluteBox(doc, ids[0]!);
    return box ? { ...box } : null;
  }
  const rect = unionRects(ids.flatMap((id) => worldBounds(doc, id) ?? []));
  return rect ? { ...rect, rotation: 0 } : null;
}

const rotatePoint = (point: Point, center: Point, degrees: number): Point => {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos };
};

type Gesture =
  | { readonly kind: "pan"; readonly start: Point; readonly view: DesignView }
  | {
      readonly kind: "move";
      readonly start: Point;
      readonly ids: readonly string[];
      readonly bounds: Rect;
      readonly duplicate: boolean;
      moved: boolean;
    }
  | {
      readonly kind: "resize";
      readonly handle: Handle;
      readonly ids: readonly string[];
      readonly frame: SelectionFrame;
    }
  | {
      readonly kind: "rotate";
      readonly ids: readonly string[];
      readonly center: Point;
      readonly startAngle: number;
    }
  | {
      readonly kind: "create";
      readonly tool: DesignTool;
      readonly id: string;
      readonly start: Point;
      readonly parentId: string | null;
    }
  | {
      readonly kind: "pencil";
      readonly id: string;
      readonly points: Point[];
      readonly parentId: string | null;
    }
  | { readonly kind: "marquee"; readonly start: Point; readonly base: readonly string[] }
  | {
      readonly kind: "padding";
      readonly frameId: string;
      readonly side: 0 | 1 | 2 | 3;
      readonly start: Point;
      readonly value: number;
    }
  | {
      readonly kind: "gap";
      readonly frameId: string;
      readonly start: Point;
      readonly value: number;
    };

export interface DesignCanvasProps {
  readonly board: DesignBoardClient;
  readonly store: DesignViewStore;
  readonly pageId: string;
  readonly background: string | undefined;
  readonly view: DesignView | null;
  readonly onViewChange: (view: DesignView) => void;
  readonly selection: readonly string[];
  readonly onSelectionChange: (ids: readonly string[]) => void;
  readonly scopeId: string | null;
  readonly onScopeChange: (id: string | null) => void;
  readonly highlightId: string | null;
  readonly tool: DesignTool;
  readonly onToolChange: (tool: DesignTool) => void;
  readonly editingId: string | null;
  readonly onEditingChange: (id: string | null) => void;
  readonly readOnly: boolean;
  readonly commit: (edit: DesignEdit, gesture?: string) => void;
  readonly onImageFiles: (files: readonly File[], at: Point) => void;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  /** The canvas size, measured here and owned by the editor so zoom commands share it. */
  readonly size: { readonly w: number; readonly h: number } | null;
  readonly onSizeChange: (size: { w: number; h: number }) => void;
  readonly children?: React.ReactNode;
}

/** A creation gesture's parent can be deleted remotely mid-drag; then it lands on the page. */
const liveParent = (doc: DesignDoc, parentId: string | null, pageId: string) =>
  parentId !== null && doc.node(parentId)?.pageId === pageId ? parentId : null;

function pathFromWorld(
  doc: DesignDoc,
  parentId: string | null,
  points: readonly Point[],
): { x: number; y: number; w: number; h: number; points: number[] } {
  const local = points.map((point) => worldToLocal(doc, parentId, point));
  const xs = local.map((point) => point.x);
  const ys = local.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    x,
    y,
    w: Math.max(1, Math.max(...xs) - x),
    h: Math.max(1, Math.max(...ys) - y),
    points: local.flatMap((point) => [
      Math.round((point.x - x) * 10) / 10,
      Math.round((point.y - y) * 10) / 10,
    ]),
  };
}

const STROKE = {
  paint: { type: "solid", color: "#18181b" },
  width: 2,
  cap: "round",
  join: "round",
} as const;
const SHAPE_FILL = [{ type: "solid", color: "#d4d4d8" }] as const;

function nodeInputFor(
  tool: DesignTool,
  box: Rect,
  frameName: string,
  lineEnds?: { from: Point; to: Point },
): DesignNodeInput | null {
  const { x, y, w, h } = box;
  switch (tool) {
    case "frame":
      return {
        type: "frame",
        name: frameName,
        x,
        y,
        w,
        h,
        fills: [{ type: "solid", color: "#ffffff" }],
        clip: true,
      };
    case "rect":
      return { type: "rect", x, y, w, h, fills: [...SHAPE_FILL] };
    case "ellipse":
      return { type: "ellipse", x, y, w, h, fills: [...SHAPE_FILL] };
    case "polygon":
      return { type: "polygon", x, y, w, h, sides: 6, fills: [...SHAPE_FILL] };
    case "star":
      return { type: "polygon", x, y, w, h, sides: 5, innerRatio: 0.4, fills: [...SHAPE_FILL] };
    case "line":
    case "arrow": {
      const from = lineEnds?.from ?? { x, y };
      const to = lineEnds?.to ?? { x: x + w, y: y + h };
      const minX = Math.min(from.x, to.x);
      const minY = Math.min(from.y, to.y);
      return {
        type: "path",
        x: minX,
        y: minY,
        w: Math.max(1, Math.abs(to.x - from.x)),
        h: Math.max(1, Math.abs(to.y - from.y)),
        points: [from.x - minX, from.y - minY, to.x - minX, to.y - minY],
        strokes: [{ ...STROKE }],
        ...(tool === "arrow" ? { endCap: "arrow" as const } : {}),
      };
    }
    case "text":
      return {
        type: "text",
        x,
        y,
        w: Math.max(w, 8),
        h: Math.max(h, 22),
        text: "",
        font: { family: DEFAULT_FONT_FAMILY, size: 16, weight: 400 },
        autoSize: w > 8 ? "height" : "width",
      };
    case "note":
      return { type: "note", x, y, w, h, text: "", fills: [{ type: "solid", color: "#fde68a" }] };
    default:
      return null;
  }
}

const DEFAULT_SIZE: Partial<Record<DesignTool, { w: number; h: number }>> = {
  frame: { w: 390, h: 844 },
  rect: { w: 120, h: 120 },
  ellipse: { w: 120, h: 120 },
  polygon: { w: 120, h: 120 },
  star: { w: 120, h: 120 },
  line: { w: 160, h: 1 },
  arrow: { w: 160, h: 1 },
  text: { w: 1, h: 22 },
  note: { w: 200, h: 200 },
};

function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.tagName === "SELECT")
  );
}

export function DesignCanvas(props: DesignCanvasProps) {
  const gt = useGT();
  const { store, pageId, containerRef } = props;
  const doc = useViewDoc(store);
  const { size } = props;
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [grabbing, setGrabbing] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [guides, setGuides] = useState<readonly SnapGuide[]>([]);
  const [penPoints, setPenPoints] = useState<readonly Point[]>([]);
  const [penCursor, setPenCursor] = useState<Point | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<{
    id: number;
    event: { x: number; y: number; shift: boolean; alt: boolean };
  } | null>(null);
  const view =
    props.view ?? (size ? fitRect(pageBounds(doc, pageId), size) : { x: 0, y: 0, zoom: 1 });
  const tool: DesignTool = props.readOnly && props.tool !== "hand" ? "select" : props.tool;
  const panning = tool === "hand" || spaceHeld;
  const selection = props.selection.filter((id) => doc.node(id)?.pageId === pageId);

  const reportSize = useEffectEvent((next: { w: number; h: number }) => props.onSizeChange(next));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the canvas so the first view can fit the page, zoom commands work and culling knows the viewport
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    return observeResize(element, () => {
      // A hidden editor measures 0×0; keep the last real size for when it shows again.
      if (element.clientWidth > 0 && element.clientHeight > 0) {
        reportSize({ w: element.clientWidth, h: element.clientHeight });
      }
    });
  }, [containerRef]);

  const ctx = (base?: DesignDoc): OpContext => ({
    doc: base ?? props.board.doc ?? doc,
    clock: props.board.clock,
    replicaId: props.board.replicaId,
    newId: newDesignClientId,
  });

  const toWorld = (clientX: number, clientY: number): Point => {
    const rect = containerRef.current?.getBoundingClientRect();
    return {
      x: (clientX - (rect?.left ?? 0) - view.x) / view.zoom,
      y: (clientY - (rect?.top ?? 0) - view.y) / view.zoom,
    };
  };
  const toScreen = (point: Point): Point => ({
    x: point.x * view.zoom + view.x,
    y: point.y * view.zoom + view.y,
  });

  const worldRef = useRef<HTMLDivElement>(null);
  const createdTextRef = useRef<string | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Continuous gestures promote the world layer, so each frame moves its raster on the GPU instead
   * of repainting every node; once the view rests it is dropped and re-rastered sharp.
   */
  const moveView = (next: DesignView) => {
    const element = worldRef.current;
    if (element) {
      element.style.willChange = "transform";
      if (settleTimer.current !== null) clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(() => {
        element.style.willChange = "";
      }, VIEW_SETTLE_MS);
    }
    props.onViewChange(next);
  };

  const zoomAt = (screen: Point, nextZoom: number) => {
    const zoom = clampZoom(nextZoom);
    moveView({
      zoom,
      x: screen.x - ((screen.x - view.x) / view.zoom) * zoom,
      y: screen.y - ((screen.y - view.y) / view.zoom) * zoom,
    });
  };

  const onWheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (event.ctrlKey || event.metaKey) {
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      zoomAt(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        view.zoom * Math.exp(-delta * 0.01),
      );
      return;
    }
    const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
    const dy = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY;
    moveView({ ...view, x: view.x - dx, y: view.y - dy });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wheel zoom must cancel browser zoom and scroll, which needs a non-passive native listener
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const listener = (event: WheelEvent) => onWheel(event);
    element.addEventListener("wheel", listener, { passive: false });
    return () => element.removeEventListener("wheel", listener);
  }, [containerRef]);

  const hitOptions = (deep: boolean) => ({
    scopeId: props.scopeId,
    deep,
    tolerance: 4 / view.zoom,
    enterTopLevelFrames: true,
  });

  const handleAt = (
    screen: Point,
  ): { kind: "resize"; handle: Handle } | { kind: "rotate" } | null => {
    if (props.readOnly || selection.length === 0) return null;
    const box = selectionFrame(doc, selection);
    if (!box) return null;
    const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    const local = rotatePoint(
      { x: (screen.x - view.x) / view.zoom, y: (screen.y - view.y) / view.zoom },
      center,
      -box.rotation,
    );
    const sx = (local.x - box.x) * view.zoom;
    const sy = (local.y - box.y) * view.zoom;
    const w = box.w * view.zoom;
    const h = box.h * view.zoom;
    const positions: Record<Handle, Point> = {
      nw: { x: 0, y: 0 },
      n: { x: w / 2, y: 0 },
      ne: { x: w, y: 0 },
      e: { x: w, y: h / 2 },
      se: { x: w, y: h },
      s: { x: w / 2, y: h },
      sw: { x: 0, y: h },
      w: { x: 0, y: h / 2 },
    };
    for (const handle of HANDLES) {
      const position = positions[handle];
      if (Math.abs(sx - position.x) <= HANDLE && Math.abs(sy - position.y) <= HANDLE) {
        // Edge handles on a tiny box would cover the corners.
        if (handle.length === 1 && (w < 24 || h < 24)) continue;
        return { kind: "resize", handle };
      }
    }
    const outside = sx < -2 || sy < -2 || sx > w + 2 || sy > h + 2;
    if (outside) {
      for (const handle of ["nw", "ne", "se", "sw"] as const) {
        const position = positions[handle];
        if (Math.hypot(sx - position.x, sy - position.y) <= ROTATE_REACH) return { kind: "rotate" };
      }
    }
    return null;
  };

  const finishPen = (closed: boolean) => {
    const points = penPoints;
    setPenPoints([]);
    setPenCursor(null);
    store.setPreview(null);
    if (points.length < 2) return;
    const base = props.board.doc ?? doc;
    const parentId = findDropContainer(base, pageId, points[0]!);
    const path = pathFromWorld(base, parentId, points);
    const edit = createNode(
      ctx(base),
      {
        type: "path",
        ...path,
        closed,
        strokes: [{ ...STROKE }],
        ...(closed ? { fills: [...SHAPE_FILL] } : {}),
      },
      { pageId, parentId },
    );
    props.commit(edit);
    props.onToolChange("select");
  };

  const previewPen = (points: readonly Point[]) => {
    if (points.length < 2) {
      store.setPreview(null);
      return;
    }
    const base = props.board.doc ?? doc;
    const path = pathFromWorld(base, null, points);
    store.setPreview(
      createNode(
        ctx(base),
        { id: "pen-preview", type: "path", ...path, strokes: [{ ...STROKE }] },
        { pageId, parentId: null },
      ).changes,
    );
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isEditable(event.target)) return;
    if (event.button !== 0 && event.button !== 1) return;
    containerRef.current?.focus({ preventScroll: true });
    setHoverId(null);
    if (props.editingId !== null) props.onEditingChange(null);
    const point = toWorld(event.clientX, event.clientY);
    const rect = containerRef.current!.getBoundingClientRect();
    const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    if (event.button === 1 || panning) {
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { kind: "pan", start: screen, view };
      setGrabbing(true);
      return;
    }
    if (props.readOnly) {
      const hit = hitTestPoint(doc, pageId, point, hitOptions(event.metaKey || event.ctrlKey));
      props.onSelectionChange(hit ? [hit] : []);
      return;
    }
    if (tool === "pen") {
      const first = penPoints[0];
      if (
        first &&
        penPoints.length > 2 &&
        Math.hypot((first.x - point.x) * view.zoom, (first.y - point.y) * view.zoom) < 8
      ) {
        finishPen(true);
        return;
      }
      const next = [...penPoints, point];
      setPenPoints(next);
      previewPen(next);
      return;
    }
    if (tool === "image") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === "pencil") {
      gesture.current = {
        kind: "pencil",
        id: newDesignClientId(),
        points: [point],
        parentId: findDropContainer(doc, pageId, point),
      };
      return;
    }
    if (tool !== "select") {
      gesture.current = {
        kind: "create",
        tool,
        id: newDesignClientId(),
        start: point,
        parentId:
          tool === "frame" && doc.children(null, pageId).length === 0
            ? null
            : findDropContainer(doc, pageId, point),
      };
      return;
    }
    const handle = handleAt(screen);
    if (handle?.kind === "resize") {
      const frameBox = selectionFrame(doc, selection);
      if (frameBox) {
        gesture.current = {
          kind: "resize",
          handle: handle.handle,
          ids: selection,
          frame: frameBox,
        };
        return;
      }
    }
    if (handle?.kind === "rotate") {
      const frameBox = selectionFrame(doc, selection)!;
      const center = { x: frameBox.x + frameBox.w / 2, y: frameBox.y + frameBox.h / 2 };
      gesture.current = {
        kind: "rotate",
        ids: selection,
        center,
        startAngle: Math.atan2(point.y - center.y, point.x - center.x),
      };
      return;
    }
    const stackHandle = (event.target as HTMLElement).closest<HTMLElement>("[data-stack-handle]");
    if (stackHandle && selection.length === 1) {
      const node = doc.node(selection[0]!);
      if (node?.type === "frame" && node.layout) {
        const kind = stackHandle.dataset.stackHandle!;
        gesture.current =
          kind === "gap"
            ? { kind: "gap", frameId: node.id, start: point, value: node.layout.gap }
            : {
                kind: "padding",
                frameId: node.id,
                side: Number(kind) as 0 | 1 | 2 | 3,
                start: point,
                value: node.layout.padding[Number(kind)]!,
              };
        return;
      }
    }
    const label = (event.target as HTMLElement).closest<HTMLElement>("[data-frame-label]");
    const hit =
      label?.dataset.frameLabel ??
      hitTestPoint(doc, pageId, point, hitOptions(event.metaKey || event.ctrlKey));
    if (!hit) {
      const base = event.shiftKey ? selection : [];
      if (!event.shiftKey) props.onSelectionChange([]);
      if (props.scopeId !== null && !event.shiftKey) props.onScopeChange(null);
      gesture.current = { kind: "marquee", start: point, base };
      return;
    }
    let next = selection;
    if (event.shiftKey) {
      next = selection.includes(hit) ? selection.filter((id) => id !== hit) : [...selection, hit];
    } else if (!selection.includes(hit)) {
      next = [hit];
    }
    props.onSelectionChange(next);
    if (!next.includes(hit)) return;
    const bounds = unionRects(next.flatMap((id) => worldBounds(doc, id) ?? []));
    if (!bounds) return;
    gesture.current = {
      kind: "move",
      start: point,
      ids: next,
      bounds,
      duplicate: event.altKey,
      moved: false,
    };
  };

  const runFrame = () => {
    const pending = frame.current;
    frame.current = null;
    const current = gesture.current;
    if (!pending || !current) return;
    const point = { x: pending.event.x, y: pending.event.y };
    const base = props.board.doc ?? doc;
    switch (current.kind) {
      case "pan":
        return;
      case "move": {
        let dx = point.x - current.start.x;
        let dy = point.y - current.start.y;
        if (!current.moved && Math.hypot(dx * view.zoom, dy * view.zoom) < 3) return;
        current.moved = true;
        if (pending.event.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const moved = { ...current.bounds, x: current.bounds.x + dx, y: current.bounds.y + dy };
        const snap = computeSnap({
          box: moved,
          targets: snapTargets(base, pageId, current.ids, visibleWorld()),
          threshold: SNAP_PX / view.zoom,
        });
        setGuides(snap.guides);
        dx += pending.event.shift && dx === 0 ? 0 : snap.dx;
        dy += pending.event.shift && dy === 0 ? 0 : snap.dy;
        store.setPreview(moveEdit(base, current, { x: Math.round(dx), y: Math.round(dy) }).changes);
        return;
      }
      case "resize":
        store.setPreview(
          resizeEdit(base, current, point, pending.event.shift, pending.event.alt)?.changes ?? null,
        );
        return;
      case "rotate": {
        let degrees =
          ((Math.atan2(point.y - current.center.y, point.x - current.center.x) -
            current.startAngle) *
            180) /
          Math.PI;
        if (pending.event.shift) degrees = Math.round(degrees / 15) * 15;
        store.setPreview(rotateEdit(base, current, degrees).changes);
        return;
      }
      case "create": {
        store.setPreview(createEdit(base, current, point, pending.event.shift, false).changes);
        return;
      }
      case "pencil": {
        const last = current.points.at(-1)!;
        if (Math.hypot((last.x - point.x) * view.zoom, (last.y - point.y) * view.zoom) < 2) return;
        current.points.push(point);
        store.setPreview(pencilEdit(base, current).changes);
        return;
      }
      case "marquee": {
        const rect = {
          x: Math.min(current.start.x, point.x),
          y: Math.min(current.start.y, point.y),
          w: Math.abs(point.x - current.start.x),
          h: Math.abs(point.y - current.start.y),
        };
        setMarquee(rect);
        const picked = hitTestMarquee(base, pageId, rect, { scopeId: props.scopeId });
        props.onSelectionChange([...new Set([...current.base, ...picked])]);
        return;
      }
      case "padding":
      case "gap":
        store.setPreview(stackEdit(base, current, point)?.changes ?? null);
        return;
    }
  };

  const visibleWorld = (): Rect | undefined =>
    size
      ? {
          x: -view.x / view.zoom,
          y: -view.y / view.zoom,
          w: size.w / view.zoom,
          h: size.h / view.zoom,
        }
      : undefined;

  const moveEdit = (
    base: DesignDoc,
    current: Extract<Gesture, { kind: "move" }>,
    delta: Point,
  ): DesignEdit => {
    if (!current.duplicate) return moveNodes(ctx(base), current.ids, delta);
    const copy = duplicateNodes(ctx(base), current.ids, { x: 0, y: 0 });
    const afterCopy = applyChanges(base, copy.changes).doc;
    const move = moveNodes(ctx(afterCopy), copy.selection, delta);
    return { changes: combine(copy.changes, move.changes), selection: copy.selection };
  };

  const resizeEdit = (
    base: DesignDoc,
    current: Extract<Gesture, { kind: "resize" }>,
    point: Point,
    keepRatio: boolean,
    fromCenter: boolean,
  ): DesignEdit | null => {
    const { frame: box, handle } = current;
    const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    const local = rotatePoint(point, center, -box.rotation);
    let left = box.x;
    let right = box.x + box.w;
    let top = box.y;
    let bottom = box.y + box.h;
    if (handle.includes("w")) left = local.x;
    if (handle.includes("e")) right = local.x;
    if (handle.includes("n")) top = local.y;
    if (handle.includes("s")) bottom = local.y;
    if (fromCenter) {
      if (handle.includes("w")) right = center.x + (center.x - left);
      if (handle.includes("e")) left = center.x - (right - center.x);
      if (handle.includes("n")) bottom = center.y + (center.y - top);
      if (handle.includes("s")) top = center.y - (bottom - center.y);
    }
    if (box.rotation === 0 && !keepRatio) {
      const snap = computeSnap({
        box: { x: left, y: top, w: right - left, h: bottom - top },
        targets: snapTargets(base, pageId, current.ids, visibleWorld()),
        threshold: SNAP_PX / view.zoom,
        xEdges: handle.includes("w") ? ["start"] : handle.includes("e") ? ["end"] : [],
        yEdges: handle.includes("n") ? ["start"] : handle.includes("s") ? ["end"] : [],
      });
      setGuides(snap.guides);
      if (handle.includes("w")) left += snap.dx;
      if (handle.includes("e")) right += snap.dx;
      if (handle.includes("n")) top += snap.dy;
      if (handle.includes("s")) bottom += snap.dy;
    }
    let w = Math.max(1, Math.abs(right - left));
    let h = Math.max(1, Math.abs(bottom - top));
    if (keepRatio && box.w > 0 && box.h > 0) {
      const ratio = box.w / box.h;
      if (handle === "n" || handle === "s") w = h * ratio;
      else if (handle === "e" || handle === "w") h = w / ratio;
      else if (w / h > ratio) h = w / ratio;
      else w = h * ratio;
      if (!handle.includes("w") && !handle.includes("e")) left = center.x - w / 2;
      if (!handle.includes("n") && !handle.includes("s")) top = center.y - h / 2;
      if (handle.includes("w")) left = (fromCenter ? center.x + w / 2 : right) - w;
      if (handle.includes("n")) top = (fromCenter ? center.y + h / 2 : bottom) - h;
      if (fromCenter) {
        left = center.x - w / 2;
        top = center.y - h / 2;
      }
    }
    const x0 = Math.min(left, left + w);
    const y0 = Math.min(top, top + h);
    const newCenterLocal = { x: x0 + w / 2, y: y0 + h / 2 };
    const newCenter = rotatePoint(newCenterLocal, center, box.rotation);
    if (current.ids.length === 1) {
      const node = base.node(current.ids[0]!);
      if (!node) return null;
      const parentCenter = worldToLocal(base, node.parentId, newCenter);
      return resizeNode(ctx(base), node.id, {
        x: Math.round(parentCenter.x - w / 2),
        y: Math.round(parentCenter.y - h / 2),
        w: Math.round(w),
        h: Math.round(h),
      });
    }
    return scaleNodes(ctx(base), current.ids, box, {
      x: newCenter.x - w / 2,
      y: newCenter.y - h / 2,
      w,
      h,
    });
  };

  const rotateEdit = (
    base: DesignDoc,
    current: Extract<Gesture, { kind: "rotate" }>,
    degrees: number,
  ) =>
    current.ids.length === 1
      ? rotateNodes(ctx(base), current.ids, degrees)
      : rotateNodes(ctx(base), current.ids, degrees, current.center);

  const createEdit = (
    base: DesignDoc,
    current: Extract<Gesture, { kind: "create" }>,
    point: Point,
    square: boolean,
    final: boolean,
  ): DesignEdit => {
    const parentId = liveParent(base, current.parentId, pageId);
    const start = worldToLocal(base, parentId, current.start);
    let end = worldToLocal(base, parentId, point);
    const dragged =
      Math.hypot((point.x - current.start.x) * view.zoom, (point.y - current.start.y) * view.zoom) >
      4;
    const fallback = DEFAULT_SIZE[current.tool] ?? { w: 100, h: 100 };
    if (isLineTool(current.tool)) {
      if (!dragged && final) end = { x: start.x + fallback.w, y: start.y };
      if (square) {
        const angle =
          Math.round(Math.atan2(end.y - start.y, end.x - start.x) / (Math.PI / 4)) * (Math.PI / 4);
        const length = Math.hypot(end.x - start.x, end.y - start.y);
        end = { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length };
      }
    }
    let w = Math.abs(end.x - start.x);
    let h = Math.abs(end.y - start.y);
    if (square && !isLineTool(current.tool)) w = h = Math.max(w, h);
    const box =
      dragged || !final
        ? {
            x: Math.round(end.x < start.x ? start.x - w : start.x),
            y: Math.round(end.y < start.y ? start.y - h : start.y),
            w: Math.max(1, Math.round(w)),
            h: Math.max(1, Math.round(h)),
          }
        : current.tool === "text"
          ? { x: Math.round(start.x), y: Math.round(start.y - 11), w: 1, h: 22 }
          : {
              x: Math.round(start.x - fallback.w / 2),
              y: Math.round(start.y - fallback.h / 2),
              ...fallback,
            };
    const frameCount = base.children(null, pageId).filter((node) => node.type === "frame").length;
    const input = nodeInputFor(
      current.tool,
      box,
      gt`Frame ${{ count: frameCount + 1 }}`,
      isLineTool(current.tool) ? { from: start, to: end } : undefined,
    );
    if (!input) return { changes: emptyDesignChangeSet(), selection: [] };
    return createNode(ctx(base), { ...input, id: current.id } as DesignNodeInput, {
      pageId,
      parentId,
    });
  };

  const pencilEdit = (base: DesignDoc, current: Extract<Gesture, { kind: "pencil" }>) => {
    const parentId = liveParent(base, current.parentId, pageId);
    const path = pathFromWorld(base, parentId, current.points);
    return createNode(
      ctx(base),
      { id: current.id, type: "path", ...path, smooth: true, strokes: [{ ...STROKE }] },
      { pageId, parentId },
    );
  };

  const stackEdit = (
    base: DesignDoc,
    current: Extract<Gesture, { kind: "padding" | "gap" }>,
    point: Point,
  ): DesignEdit | null => {
    const node = base.node(current.frameId);
    if (node?.type !== "frame" || !node.layout) return null;
    const layout = node.layout;
    if (current.kind === "gap") {
      const delta =
        layout.direction === "row" ? point.x - current.start.x : point.y - current.start.y;
      return setNodeProps(ctx(base), [node.id], {
        layout: { ...layout, gap: Math.max(0, Math.round(current.value + delta)) },
      });
    }
    const delta = [
      point.y - current.start.y,
      current.start.x - point.x,
      current.start.y - point.y,
      point.x - current.start.x,
    ][current.side]!;
    const padding = [...layout.padding] as [number, number, number, number];
    padding[current.side] = Math.max(0, Math.round(current.value + delta));
    return setNodeProps(ctx(base), [node.id], { layout: { ...layout, padding } });
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (current?.kind === "pan") {
      const rect = containerRef.current!.getBoundingClientRect();
      moveView({
        ...current.view,
        x: current.view.x + event.clientX - rect.left - current.start.x,
        y: current.view.y + event.clientY - rect.top - current.start.y,
      });
      return;
    }
    const point = toWorld(event.clientX, event.clientY);
    if (!current) {
      if (tool === "pen" && penPoints.length > 0) {
        setPenCursor(point);
        return;
      }
      if (tool !== "select" || isEditable(event.target)) return;
      const label = (event.target as HTMLElement).closest<HTMLElement>("[data-frame-label]");
      const next =
        label?.dataset.frameLabel ??
        hitTestPoint(doc, pageId, point, hitOptions(event.metaKey || event.ctrlKey));
      if (next !== hoverId) setHoverId(next);
      return;
    }
    const scheduled = frame.current;
    const payload = { x: point.x, y: point.y, shift: event.shiftKey, alt: event.altKey };
    if (scheduled) {
      scheduled.event = payload;
      return;
    }
    frame.current = { id: requestAnimationFrame(runFrame), event: payload };
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    gesture.current = null;
    if (frame.current) {
      cancelAnimationFrame(frame.current.id);
      frame.current = null;
    }
    setGrabbing(false);
    setMarquee(null);
    setGuides([]);
    if (!current) return;
    const point = toWorld(event.clientX, event.clientY);
    const base = props.board.doc ?? doc;
    const gestureKey = `${current.kind}:${newDesignClientId()}`;
    switch (current.kind) {
      case "pan":
      case "marquee":
        store.setPreview(null);
        return;
      case "move": {
        if (!current.moved) {
          store.setPreview(null);
          return;
        }
        let dx = point.x - current.start.x;
        let dy = point.y - current.start.y;
        if (event.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const moved = { ...current.bounds, x: current.bounds.x + dx, y: current.bounds.y + dy };
        const snap = computeSnap({
          box: moved,
          targets: snapTargets(base, pageId, current.ids, visibleWorld()),
          threshold: SNAP_PX / view.zoom,
        });
        const delta = {
          x: Math.round(dx + (event.shiftKey && dx === 0 ? 0 : snap.dx)),
          y: Math.round(dy + (event.shiftKey && dy === 0 ? 0 : snap.dy)),
        };
        store.setPreview(null);
        // Copy, move and drop are one change set, so the server and undo see a single edit.
        const copy = current.duplicate
          ? duplicateNodes(ctx(base), current.ids, { x: 0, y: 0 })
          : null;
        const from = copy ? applyChanges(base, copy.changes).doc : base;
        const ids = copy ? copy.selection : current.ids;
        const container = findDropContainer(from, pageId, point, new Set(ids));
        const move = moveAndReparentNodes(ctx(from), ids, delta, { pageId, parentId: container });
        const changes = copy ? combine(copy.changes, move.changes) : move.changes;
        props.commit({ changes, selection: ids }, gestureKey);
        if (current.duplicate) props.onSelectionChange(ids);
        return;
      }
      case "resize": {
        const edit = resizeEdit(base, current, point, event.shiftKey, event.altKey);
        store.setPreview(null);
        if (edit) props.commit(edit, gestureKey);
        return;
      }
      case "rotate": {
        let degrees =
          ((Math.atan2(point.y - current.center.y, point.x - current.center.x) -
            current.startAngle) *
            180) /
          Math.PI;
        if (event.shiftKey) degrees = Math.round(degrees / 15) * 15;
        store.setPreview(null);
        props.commit(rotateEdit(base, current, degrees), gestureKey);
        return;
      }
      case "create": {
        const edit = createEdit(base, current, point, event.shiftKey, true);
        store.setPreview(null);
        const typed = current.tool === "text" || current.tool === "note";
        // The create and the editor's first commit are one undo step.
        createdTextRef.current = typed ? current.id : null;
        props.commit(edit, typed ? `text:${current.id}` : undefined);
        props.onSelectionChange(edit.selection);
        props.onToolChange("select");
        if (typed) props.onEditingChange(current.id);
        return;
      }
      case "pencil": {
        store.setPreview(null);
        if (current.points.length >= 2) props.commit(pencilEdit(base, current));
        return;
      }
      case "padding":
      case "gap": {
        const edit = stackEdit(base, current, point);
        store.setPreview(null);
        if (edit) props.commit(edit, gestureKey);
        return;
      }
    }
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (isEditable(event.target)) return;
    if (tool === "pen") {
      finishPen(false);
      return;
    }
    if (props.readOnly || tool !== "select") return;
    const point = toWorld(event.clientX, event.clientY);
    const deep = hitTestPoint(doc, pageId, point, { ...hitOptions(true) });
    const shallow = hitTestPoint(doc, pageId, point, hitOptions(false));
    const target = shallow ? doc.node(shallow) : undefined;
    if (target && (target.type === "text" || target.type === "note")) {
      props.onSelectionChange([target.id]);
      props.onEditingChange(target.id);
      return;
    }
    if (
      target &&
      (target.type === "frame" || target.type === "group") &&
      deep &&
      deep !== target.id
    ) {
      props.onScopeChange(target.id);
      const inner = hitTestPoint(doc, pageId, point, { ...hitOptions(false), scopeId: target.id });
      props.onSelectionChange(inner ? [inner] : []);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isEditable(event.target)) return;
    if (event.key === " ") {
      setSpaceHeld(true);
      event.preventDefault();
      return;
    }
    if (event.key === "Alt") setAltHeld(true);
    if (
      tool === "pen" &&
      penPoints.length > 0 &&
      (event.key === "Enter" || event.key === "Escape")
    ) {
      event.preventDefault();
      event.stopPropagation();
      finishPen(false);
    }
  };
  const onKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === " ") setSpaceHeld(false);
    if (event.key === "Alt") setAltHeld(false);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (props.readOnly) return;
    const files = [...event.dataTransfer.files].filter((file) => file.type.startsWith("image/"));
    if (files.length === 0) return;
    event.preventDefault();
    props.onImageFiles(files, toWorld(event.clientX, event.clientY));
  };

  const viewport = visibleWorld();
  const [vx, vy, vw, vh] = viewport
    ? [viewport.x, viewport.y, viewport.w, viewport.h]
    : [0, 0, 0, 0];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the view store what is on screen so node views off screen skip rendering
  useEffect(() => {
    store.setViewport(pageId, vw > 0 ? { x: vx, y: vy, w: vw, h: vh } : null);
  }, [store, pageId, vx, vy, vw, vh]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- image views read zoom from the store so only those crossing the thumbnail threshold re-render
  useEffect(() => {
    store.setZoom(view.zoom);
  }, [store, view.zoom]);
  const roots = doc.children(null, pageId);

  const cursor = grabbing
    ? "grabbing"
    : panning
      ? "grab"
      : tool === "select"
        ? "default"
        : tool === "text"
          ? "text"
          : "crosshair";
  const grid = 24 * view.zoom;
  const background = props.background;
  const editingNode = props.editingId ? doc.node(props.editingId) : undefined;

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="application"
      aria-label={gt`Design canvas`}
      aria-roledescription={gt`canvas`}
      className={cn(
        "relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden outline-none select-none",
        background ? undefined : "bg-muted/40",
      )}
      style={{
        cursor,
        backgroundColor: background,
        backgroundImage:
          grid >= 8
            ? "radial-gradient(circle, color-mix(in oklab, currentColor 12%, transparent) 1px, transparent 1px)"
            : undefined,
        backgroundSize: `${grid}px ${grid}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => setHoverId(null)}
      onDoubleClick={handleDoubleClick}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={() => {
        setSpaceHeld(false);
        setAltHeld(false);
      }}
      onDragOver={(event) => {
        if (props.readOnly || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={handleDrop}
    >
      <div
        ref={worldRef}
        className="pointer-events-none absolute top-0 left-0 origin-top-left"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
      >
        <DesignNodeLayer
          store={store}
          environmentId={props.board.environmentId}
          boardKey={doc.boardKey}
          roots={roots}
        />
        {editingNode && (editingNode.type === "text" || editingNode.type === "note") ? (
          <TextEditor
            key={editingNode.id}
            doc={doc}
            node={editingNode}
            onDone={(text, measured) => {
              props.onEditingChange(null);
              const textKey =
                createdTextRef.current === editingNode.id ? `text:${editingNode.id}` : undefined;
              createdTextRef.current = null;
              const current = props.board.doc?.node(editingNode.id);
              if (!current || (current.type !== "text" && current.type !== "note")) return;
              if (current.type === "text" && text.trim().length === 0) {
                props.commit(deleteNodes(ctx(), [current.id]), textKey);
                props.onSelectionChange([]);
                return;
              }
              const patch =
                current.type === "text" && measured
                  ? {
                      text,
                      ...(current.autoSize === "width" || current.autoSize === undefined
                        ? { w: measured.w, h: measured.h }
                        : current.autoSize === "height"
                          ? { h: measured.h }
                          : {}),
                    }
                  : { text };
              props.commit(setNodeProps(ctx(), [current.id], patch), textKey);
            }}
          />
        ) : null}
      </div>
      <SelectionOverlay
        doc={doc}
        pageId={pageId}
        view={view}
        selection={selection}
        hoverId={props.highlightId ?? hoverId}
        readOnly={props.readOnly}
        showHandles={props.editingId === null}
        altHeld={altHeld}
        guides={guides}
        marquee={marquee}
        penPoints={penPoints}
        penCursor={penCursor}
        toScreen={toScreen}
      />
      {props.children}
    </div>
  );
}

function combine(a: DesignChangeSet, b: DesignChangeSet): DesignChangeSet {
  const later = new Set([...b.nodes.map((node) => node.id), ...b.tombstones.map((t) => t.id)]);
  const laterPages = new Set(b.pages.map((page) => page.id));
  return {
    pages: [...a.pages.filter((page) => !laterPages.has(page.id)), ...b.pages],
    nodes: [...a.nodes.filter((node) => !later.has(node.id)), ...b.nodes],
    tombstones: [...a.tombstones.filter((t) => !later.has(t.id)), ...b.tombstones],
    assets: [...a.assets, ...b.assets],
  };
}

/** Inline editing of a text layer or note, sized to grow with what is typed. */
function TextEditor(props: {
  readonly doc: DesignDoc;
  readonly node: DesignNodeOf<"text"> | DesignNodeOf<"note">;
  readonly onDone: (text: string, measured: { w: number; h: number } | null) => void;
}) {
  const gt = useGT();
  const { node } = props;
  const box = absoluteBox(props.doc, node.id);
  const done = useRef(false);
  if (!box) return null;
  const finish = (element: HTMLTextAreaElement) => {
    if (done.current) return;
    done.current = true;
    const measured =
      node.type === "text"
        ? { w: Math.ceil(element.scrollWidth), h: Math.ceil(element.scrollHeight) }
        : null;
    props.onDone(element.value, measured);
  };
  const style: CSSProperties = {
    left: box.x,
    top: box.y,
    width:
      node.type === "text" && (node.autoSize ?? "width") === "width" ? Math.max(box.w, 4) : box.w,
    height: box.h,
    transform: box.rotation ? `rotate(${box.rotation}deg)` : undefined,
    ...(node.type === "text" ? textStyle(node) : { color: DEFAULT_TEXT_COLOR }),
  };
  return (
    <textarea
      aria-label={gt`Edit text`}
      // The editor opens on a double-click or a new text layer, so it takes focus at once.
      autoFocus
      defaultValue={node.text}
      spellCheck={false}
      className={cn(
        "pointer-events-auto absolute resize-none overflow-hidden border-0 bg-transparent p-0 outline-none",
        node.type === "note" && "p-3 text-sm leading-snug",
      )}
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
      onFocus={(event) => event.currentTarget.select()}
      onInput={(event) => {
        const element = event.currentTarget;
        if (node.type !== "text") return;
        if ((node.autoSize ?? "width") === "width") {
          element.style.width = "1px";
          element.style.width = `${element.scrollWidth}px`;
        }
        element.style.height = "1px";
        element.style.height = `${element.scrollHeight}px`;
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={(event) => finish(event.currentTarget)}
    />
  );
}

function SelectionOverlay(props: {
  readonly doc: DesignDoc;
  readonly pageId: string;
  readonly view: DesignView;
  readonly selection: readonly string[];
  readonly hoverId: string | null;
  readonly readOnly: boolean;
  readonly showHandles: boolean;
  readonly altHeld: boolean;
  readonly guides: readonly SnapGuide[];
  readonly marquee: Rect | null;
  readonly penPoints: readonly Point[];
  readonly penCursor: Point | null;
  readonly toScreen: (point: Point) => Point;
}) {
  const messages = useMessages();
  const { doc, view, toScreen } = props;
  const frames = props.doc
    .children(null, props.pageId)
    .filter((node): node is DesignNodeOf<"frame"> => node.type === "frame" && node.hidden !== true);
  const box = selectionFrame(doc, props.selection);
  const single = props.selection.length === 1 ? doc.node(props.selection[0]!) : undefined;
  const hover =
    props.hoverId && !props.selection.includes(props.hoverId)
      ? absoluteBox(doc, props.hoverId)
      : null;
  const measureTarget =
    props.altHeld && box && single
      ? props.hoverId && props.hoverId !== single.id
        ? worldBounds(doc, props.hoverId)
        : single.parentId
          ? worldBounds(doc, single.parentId)
          : null
      : null;
  const selectionBounds = box
    ? unionRects(props.selection.flatMap((id) => worldBounds(doc, id) ?? []))
    : null;

  return (
    <svg
      className="pointer-events-none absolute inset-0 size-full overflow-visible text-primary"
      aria-hidden
    >
      {frames.map((frame) => {
        const at = toScreen({ x: frame.x, y: frame.y });
        if (frame.rotation) return null;
        const selected = props.selection.includes(frame.id);
        return (
          <foreignObject
            key={frame.id}
            x={at.x}
            y={at.y - 20}
            width={Math.max(40, frame.w * view.zoom)}
            height={18}
            className="overflow-visible"
          >
            <div
              data-frame-label={frame.id}
              className={cn(
                "pointer-events-auto w-fit max-w-full cursor-default truncate pe-2 text-xs leading-4.5",
                selected ? "text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {designNodeLabel(frame, messages)}
            </div>
          </foreignObject>
        );
      })}
      {hover ? <BoxOutline box={hover} view={view} strokeWidth={1.5} /> : null}
      {props.selection.length > 1
        ? props.selection.map((id) => {
            const nodeBox = absoluteBox(doc, id);
            return nodeBox ? (
              <BoxOutline key={id} box={nodeBox} view={view} strokeWidth={1} />
            ) : null;
          })
        : null}
      {box ? (
        <SelectionBox
          box={box}
          view={view}
          handles={props.showHandles && !props.readOnly}
          stack={single?.type === "frame" && single.layout && !single.rotation ? single : null}
          doc={doc}
        />
      ) : null}
      {box && props.showHandles ? <SizeBadge box={box} view={view} /> : null}
      {measureTarget && selectionBounds ? (
        <DistanceLines from={selectionBounds} to={measureTarget} toScreen={toScreen} />
      ) : null}
      {props.guides.map((guide, index) => {
        const from = toScreen(guide.from);
        const to = toScreen(guide.to);
        return (
          // oxlint-disable-next-line react/no-array-index-key -- guides are recomputed each frame
          <g key={index} className="text-warning">
            <line
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke="currentColor"
              strokeWidth={1}
            />
            {guide.kind === "spacing" && guide.gap !== undefined ? (
              <MeasureLabel x={(from.x + to.x) / 2} y={(from.y + to.y) / 2} value={guide.gap} />
            ) : null}
          </g>
        );
      })}
      {props.marquee ? (
        <rect
          x={toScreen(props.marquee).x}
          y={toScreen(props.marquee).y}
          width={props.marquee.w * view.zoom}
          height={props.marquee.h * view.zoom}
          className="fill-primary/8 stroke-primary"
          strokeWidth={1}
        />
      ) : null}
      {props.penPoints.length > 0 ? (
        <g>
          {props.penPoints.map((point, index) => {
            const at = toScreen(point);
            return (
              <circle
                // oxlint-disable-next-line react/no-array-index-key -- pen points have no ids
                key={index}
                cx={at.x}
                cy={at.y}
                r={index === 0 ? 4.5 : 3.5}
                className="fill-background stroke-primary"
                strokeWidth={1.5}
              />
            );
          })}
          {props.penCursor ? (
            <line
              x1={toScreen(props.penPoints.at(-1)!).x}
              y1={toScreen(props.penPoints.at(-1)!).y}
              x2={toScreen(props.penCursor).x}
              y2={toScreen(props.penCursor).y}
              stroke="currentColor"
              strokeDasharray="4 4"
              strokeWidth={1}
            />
          ) : null}
        </g>
      ) : null}
    </svg>
  );
}

function boxPolygon(box: SelectionFrame, view: DesignView): Point[] {
  const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  return [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
    { x: box.x, y: box.y + box.h },
  ].map((corner) => {
    const rotated = rotatePoint(corner, center, box.rotation);
    return { x: rotated.x * view.zoom + view.x, y: rotated.y * view.zoom + view.y };
  });
}

function BoxOutline(props: {
  readonly box: SelectionFrame;
  readonly view: DesignView;
  readonly strokeWidth: number;
}) {
  return (
    <polygon
      points={boxPolygon(props.box, props.view)
        .map((point) => `${point.x},${point.y}`)
        .join(" ")}
      fill="none"
      stroke="currentColor"
      strokeWidth={props.strokeWidth}
    />
  );
}

function SelectionBox(props: {
  readonly box: SelectionFrame;
  readonly view: DesignView;
  readonly handles: boolean;
  readonly stack: DesignNodeOf<"frame"> | null;
  readonly doc: DesignDoc;
}) {
  const { box, view } = props;
  const corners = boxPolygon(box, view);
  const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const positions: Record<Handle, Point> = {
    nw: corners[0]!,
    n: mid(corners[0]!, corners[1]!),
    ne: corners[1]!,
    e: mid(corners[1]!, corners[2]!),
    se: corners[2]!,
    s: mid(corners[2]!, corners[3]!),
    sw: corners[3]!,
    w: mid(corners[3]!, corners[0]!),
  };
  const small = box.w * view.zoom < 24 || box.h * view.zoom < 24;
  return (
    <g>
      <BoxOutline box={box} view={view} strokeWidth={1.5} />
      {props.stack ? <StackAffordances frame={props.stack} doc={props.doc} view={view} /> : null}
      {props.handles
        ? HANDLES.filter((handle) => !(small && handle.length === 1)).map((handle) => {
            const at = positions[handle];
            return (
              <rect
                key={handle}
                x={at.x - HANDLE / 2}
                y={at.y - HANDLE / 2}
                width={HANDLE}
                height={HANDLE}
                rx={2}
                transform={box.rotation ? `rotate(${box.rotation} ${at.x} ${at.y})` : undefined}
                className="fill-background stroke-primary"
                strokeWidth={1.5}
                style={{ cursor: HANDLE_CURSOR[handle] }}
              />
            );
          })
        : null}
    </g>
  );
}

/** Padding bands inside the frame edges and a bar between stacked children, both draggable. */
function StackAffordances(props: {
  readonly frame: DesignNodeOf<"frame">;
  readonly doc: DesignDoc;
  readonly view: DesignView;
}) {
  const { frame, view } = props;
  const layout = frame.layout!;
  const box = absoluteBox(props.doc, frame.id);
  if (!box) return null;
  const s = (value: number) => value * view.zoom;
  const left = box.x * view.zoom + view.x;
  const top = box.y * view.zoom + view.y;
  const [pt, pr, pb, pl] = layout.padding;
  const bands = [
    { side: 0, x: left, y: top, w: s(box.w), h: s(pt) },
    { side: 1, x: left + s(box.w - pr), y: top, w: s(pr), h: s(box.h) },
    { side: 2, x: left, y: top + s(box.h - pb), w: s(box.w), h: s(pb) },
    { side: 3, x: left, y: top, w: s(pl), h: s(box.h) },
  ];
  const children = props.doc
    .children(frame.id, frame.pageId)
    .filter((child) => child.hidden !== true && child.absolute !== true);
  const gaps = children.slice(1).map((child, index) => {
    const previous = children[index]!;
    return layout.direction === "row"
      ? {
          x: left + s(previous.x + previous.w),
          y: top + s(pt),
          w: s(layout.gap),
          h: s(box.h - pt - pb),
        }
      : {
          x: left + s(pl),
          y: top + s(previous.y + previous.h),
          w: s(box.w - pl - pr),
          h: s(layout.gap),
        };
  });
  return (
    <g>
      {bands.map((band) =>
        band.w > 0 && band.h > 0 ? (
          <rect
            key={band.side}
            data-stack-handle={band.side}
            x={band.x}
            y={band.y}
            width={band.w}
            height={band.h}
            className="pointer-events-auto fill-primary/0 hover:fill-primary/12"
            style={{ cursor: band.side % 2 === 0 ? "ns-resize" : "ew-resize" }}
          />
        ) : null,
      )}
      {gaps.map((gap, index) => (
        <rect
          // oxlint-disable-next-line react/no-array-index-key -- gaps sit between ordered children
          key={index}
          data-stack-handle="gap"
          x={gap.x}
          y={gap.y}
          width={Math.max(gap.w, 4)}
          height={Math.max(gap.h, 4)}
          className="pointer-events-auto fill-primary/8 hover:fill-primary/20"
          style={{ cursor: layout.direction === "row" ? "ew-resize" : "ns-resize" }}
        />
      ))}
    </g>
  );
}

function SizeBadge(props: { readonly box: SelectionFrame; readonly view: DesignView }) {
  const corners = boxPolygon(props.box, props.view);
  const bottom = corners.reduce(
    (lowest, point) => (point.y > lowest.y ? point : lowest),
    corners[0]!,
  );
  const centerX = corners.reduce((sum, point) => sum + point.x, 0) / 4;
  const label = `${Math.round(props.box.w)} × ${Math.round(props.box.h)}`;
  return (
    <foreignObject x={centerX - 60} y={bottom.y + 6} width={120} height={20}>
      <div className="mx-auto w-fit rounded-sm bg-primary px-1.5 text-2xs leading-4.5 font-medium text-primary-foreground tabular-nums">
        {label}
      </div>
    </foreignObject>
  );
}

function MeasureLabel(props: { readonly x: number; readonly y: number; readonly value: number }) {
  return (
    <foreignObject x={props.x - 30} y={props.y - 9} width={60} height={18}>
      <div className="mx-auto w-fit rounded-sm bg-warning px-1 text-2xs leading-4.5 font-medium text-warning-foreground tabular-nums">
        {Math.round(props.value)}
      </div>
    </foreignObject>
  );
}

/** With Alt held: gaps between the selection and the hovered layer (or its parent). */
function DistanceLines(props: {
  readonly from: Rect;
  readonly to: Rect;
  readonly toScreen: (point: Point) => Point;
}) {
  const { from, to, toScreen } = props;
  const inside =
    from.x >= to.x &&
    from.y >= to.y &&
    from.x + from.w <= to.x + to.w &&
    from.y + from.h <= to.y + to.h;
  const cy = from.y + from.h / 2;
  const cx = from.x + from.w / 2;
  const lines: { a: Point; b: Point; value: number }[] = [];
  if (inside) {
    lines.push({ a: { x: to.x, y: cy }, b: { x: from.x, y: cy }, value: from.x - to.x });
    lines.push({
      a: { x: from.x + from.w, y: cy },
      b: { x: to.x + to.w, y: cy },
      value: to.x + to.w - from.x - from.w,
    });
    lines.push({ a: { x: cx, y: to.y }, b: { x: cx, y: from.y }, value: from.y - to.y });
    lines.push({
      a: { x: cx, y: from.y + from.h },
      b: { x: cx, y: to.y + to.h },
      value: to.y + to.h - from.y - from.h,
    });
  } else {
    if (to.x >= from.x + from.w)
      lines.push({
        a: { x: from.x + from.w, y: cy },
        b: { x: to.x, y: cy },
        value: to.x - from.x - from.w,
      });
    if (to.x + to.w <= from.x)
      lines.push({
        a: { x: to.x + to.w, y: cy },
        b: { x: from.x, y: cy },
        value: from.x - to.x - to.w,
      });
    if (to.y >= from.y + from.h)
      lines.push({
        a: { x: cx, y: from.y + from.h },
        b: { x: cx, y: to.y },
        value: to.y - from.y - from.h,
      });
    if (to.y + to.h <= from.y)
      lines.push({
        a: { x: cx, y: to.y + to.h },
        b: { x: cx, y: from.y },
        value: from.y - to.y - to.h,
      });
  }
  return (
    <g className="text-warning">
      {lines
        .filter((line) => line.value > 0.5)
        .map((line) => {
          const a = toScreen(line.a);
          const b = toScreen(line.b);
          return (
            <g key={`${line.a.x},${line.a.y},${line.b.x},${line.b.y}`}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="currentColor" strokeWidth={1} />
              <MeasureLabel x={(a.x + b.x) / 2} y={(a.y + b.y) / 2} value={line.value} />
            </g>
          );
        })}
    </g>
  );
}

export const insertImageNode = (
  ctx: OpContext,
  pageId: string,
  asset: { id: string; width: number; height: number },
  at: Point,
  offset: number,
): DesignEdit => {
  const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(asset.width, asset.height, 1));
  const w = Math.max(1, Math.round(asset.width * scale));
  const h = Math.max(1, Math.round(asset.height * scale));
  const parentId = findDropContainer(ctx.doc, pageId, at);
  const local = worldToLocal(ctx.doc, parentId, at);
  return createNode(
    ctx,
    {
      type: "image",
      assetId: asset.id,
      fit: "fill",
      x: Math.round(local.x - w / 2 + offset),
      y: Math.round(local.y - h / 2 + offset),
      w,
      h,
    },
    { pageId, parentId },
  );
};

export type { DesignNode };
