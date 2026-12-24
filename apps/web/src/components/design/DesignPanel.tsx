import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignChangeSet, DesignNode } from "@t3tools/contracts/designBoard";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  designRecordsOf,
  emptyDesignChangeSet,
  indexDesignRecords,
  isEmptyDesignChangeSet,
  mergeDesignChangesInto,
} from "@t3tools/shared/designBoard";
import { part, plural, useGT, useMessages } from "gt-react";
import { MonitorIcon, RotateCcwIcon, ShapesIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import {
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import type { DraftId } from "~/composerDraftStore";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  clampZoom,
  DesignCanvas,
  type DesignView,
  fitRect,
  insertImageNode,
  pageBounds,
} from "./DesignCanvas";
import { DesignInspector } from "./DesignInspector";
import { DesignRail, layerRows } from "./DesignRail";
import { DesignToolDock } from "./DesignToolDock";
import { DesignTopBar, type ZoomCommand } from "./DesignTopBar";
import {
  type DesignBoardClient,
  designBoardEnvironment,
  newDesignClientId,
} from "./designBoardClient";
import { useDesignIntentStore, takeNewDesignPageRequest } from "./designBoardIntents";
import { designNodeLabel } from "./designNodeLabel";
import { buildFramesIntoComposer, downloadBlob, renderNodePng, slugFileName } from "./designBuild";
import {
  type DesignLineTool,
  type DesignShapeTool,
  type DesignTool,
  isLineTool,
  isShapeTool,
  toolForKey,
} from "./designTools";
import type { NodePatch } from "./designTypes";
import { DesignViewStore, useViewDoc } from "./designViewStore";
import {
  alignNodes,
  ancestors,
  applyChanges,
  createDesignHistory,
  createPage,
  DESIGN_CLIPBOARD_MIME,
  type DesignClipboard,
  deleteNodes,
  deletePage,
  type DesignDoc,
  type DesignEdit,
  distributeNodes,
  duplicateNodes,
  duplicatePage,
  frameSelection,
  groupNodes,
  moveNodes,
  type OpContext,
  parseClipboard,
  pasteClipboard,
  type Point,
  renamePage,
  reorderNodes,
  reparentNodes,
  serializeClipboard,
  setNodeProps,
  topLevelAncestor,
  ungroupNodes,
  unionRects,
  updatePage,
  worldBounds,
  wrapInStack,
} from "./engine";
import { useDesignBoard, useDesignBoardSync } from "./useDesignBoard";

/** Below this the rails and canvas do not fit side by side. */
const NARROW_WIDTH = 560;
const ZOOM_STEP = 1.25;
const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml";

/** Combinations the editor handles itself, so app-wide shortcuts step aside while it has focus. */
const CLAIMED_SHORTCUTS = (() => {
  const plain = [
    "V",
    "H",
    "F",
    "R",
    "O",
    "L",
    "P",
    "T",
    "N",
    "Shift+L",
    "Shift+P",
    "Shift+A",
    "Shift+1",
    "Shift+2",
    "Delete",
    "Backspace",
    "Escape",
    "Enter",
    "Space",
  ];
  for (const arrow of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
    plain.push(arrow, `Shift+${arrow}`);
  }
  // Canonical order matches `ariaKeyCombo`: Control, Alt, Shift, Meta, key.
  const withMod = (mod: "Control" | "Meta", extra: readonly ("Alt" | "Shift")[], key: string) =>
    [mod === "Control" ? "Control" : null, ...extra, mod === "Meta" ? "Meta" : null, key]
      .filter((part) => part !== null)
      .join("+");
  const modded: string[] = [];
  for (const mod of ["Control", "Meta"] as const) {
    for (const key of ["Z", "Y", "A", "D", "G", "C", "X", "V", "[", "]", "=", "-", "0"]) {
      modded.push(withMod(mod, [], key));
    }
    modded.push(
      withMod(mod, ["Shift"], "Z"),
      withMod(mod, ["Shift"], "G"),
      withMod(mod, ["Shift"], "K"),
      withMod(mod, ["Alt"], "G"),
      withMod(mod, ["Alt"], "["),
      withMod(mod, ["Alt"], "]"),
    );
  }
  return [...plain, ...modded].join(" ");
})();

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.tagName === "SELECT")
  );
}

const SOURCE_ENVIRONMENT_FIELD = "sourceEnvironmentId";

export type DesignSelectionAction = "group" | "ungroup" | "frame" | "stack";

/** Every asset the pasted nodes draw, whether or not the clipboard carried its record. */
function clipboardAssetIds(clipboard: DesignClipboard): Set<string> {
  const ids = new Set<string>();
  for (const node of clipboard.nodes) {
    if (node.type === "image") ids.add(node.assetId);
    for (const paint of [...(node.fills ?? []), ...(node.strokes ?? []).map((s) => s.paint)]) {
      if (paint.type === "image" && paint.assetId) ids.add(paint.assetId);
    }
  }
  return ids;
}

function mergeChangeSets(sets: readonly DesignChangeSet[]): DesignChangeSet {
  const index = indexDesignRecords(emptyDesignChangeSet());
  for (const changes of sets) mergeDesignChangesInto(index, changes);
  return designRecordsOf(index);
}

export function DesignPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly panelThreadRef: ScopedThreadRef;
  readonly visible: boolean;
}) {
  const gt = useGT();
  const { board, state } = useDesignBoard(props.environmentId, props.projectId);
  const rootRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the panel so a narrow one shows a notice instead of a cramped editor
  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    return observeResize(element, () => setNarrow(element.clientWidth < NARROW_WIDTH));
  }, []);

  return (
    <div ref={rootRef} className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      {narrow ? (
        <PanelNotice
          icon={<MonitorIcon />}
          title={gt`Make the panel wider to design`}
          description={gt`The design board needs room for its canvas, layers and properties. Widen or maximize the panel, or open T3 Code on a larger screen.`}
        />
      ) : null}
      {state.status === "loading" ? (
        narrow ? null : (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            {gt`Opening design board…`}
          </div>
        )
      ) : state.status === "error" ? (
        narrow ? null : (
          <PanelNotice
            icon={<ShapesIcon />}
            title={gt`The design board could not be opened`}
            description={state.message}
            action={
              <Button type="button" size="sm" variant="outline" onClick={() => void board.start()}>
                <RotateCcwIcon />
                {gt`Try again`}
              </Button>
            }
          />
        )
      ) : (
        // Stays mounted while narrow so selection, history and the sync relay survive a resize.
        <DesignEditor
          board={board}
          doc={state.doc}
          hidden={narrow}
          composerDraftTarget={props.composerDraftTarget}
          panelThreadRef={props.panelThreadRef}
        />
      )}
    </div>
  );
}

/** The selected nodes as drawn, so the inspector follows a scrub preview before it commits. */
function PreviewedNodes(props: {
  readonly store: DesignViewStore;
  readonly ids: readonly string[];
  readonly children: (nodes: readonly DesignNode[]) => React.ReactNode;
}) {
  const doc = useViewDoc(props.store);
  return props.children(props.ids.flatMap((id) => doc.node(id) ?? []));
}

function PanelNotice(props: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly description: string;
  readonly action?: React.ReactNode;
}) {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">{props.icon}</EmptyMedia>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
      {props.action}
    </Empty>
  );
}

const RailOpen = Schema.Boolean;

/** Outside the editor: React Compiler cannot compile a component holding an object getter. */
function boardViewSource(board: DesignBoardClient, initial: DesignDoc) {
  return {
    get doc() {
      return board.doc ?? initial;
    },
    subscribe: (listener: () => void) => board.subscribe(listener),
  };
}

function DesignEditor(props: {
  readonly board: DesignBoardClient;
  readonly doc: DesignDoc;
  readonly hidden: boolean;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly panelThreadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { board, doc } = props;
  const canWrite = useAtomValue(designBoardEnvironment.apply.permissionAtom(board.environmentId));
  const readOnly = !canWrite;
  const [store] = useState(() => new DesignViewStore(boardViewSource(board, props.doc)));
  const [history] = useState(() => createDesignHistory());
  const [pageChoice, setPageChoice] = useState<string | null>(null);
  const [views, setViews] = useState<Readonly<Record<string, DesignView>>>({});
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [tool, setTool] = useState<DesignTool>("select");
  const [lastShape, setLastShape] = useState<DesignShapeTool>("rect");
  const [lastLine, setLastLine] = useState<DesignLineTool>("line");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [rangeAnchor, setRangeAnchor] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  const [backgroundPreview, setBackgroundPreview] = useState<{
    readonly pageId: string;
    readonly color: string;
  } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [railOpen, setRailOpen] = useLocalStorage("t3code.design.railOpen", true, RailOpen);
  const canvasRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const sync = useDesignBoardSync({
    environmentId: board.environmentId,
    projectId: board.projectId,
    boardKey: doc.boardKey,
  });

  const page = (pageChoice ? doc.page(pageChoice) : undefined) ?? doc.pages[0] ?? null;
  const pageId = page?.id ?? null;
  const liveSelection = selection.filter((id) => {
    const node = doc.node(id);
    return node !== undefined && node.pageId === pageId;
  });
  const selectedNodes = liveSelection.flatMap((id) => doc.node(id) ?? []);
  const fittedView = pageId && size ? fitRect(pageBounds(doc, pageId), size) : null;
  const view = (pageId ? views[pageId] : undefined) ?? fittedView;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the board's live document into the canvas store while the editor is mounted
  useEffect(() => store.connect(), [store]);

  const ctx = (): OpContext => ({
    doc: board.doc ?? doc,
    clock: board.clock,
    replicaId: board.replicaId,
    newId: newDesignClientId,
  });

  const commit = (edit: DesignEdit, gesture?: string) => {
    const before = board.doc;
    if (!before || readOnly || isEmptyDesignChangeSet(edit.changes)) return;
    board.apply(edit.changes);
    history.record(before, edit.changes, gesture);
  };

  const select = (ids: readonly string[]) => {
    setSelection(ids);
    const current = board.doc ?? doc;
    const open = new Set(expanded);
    let grew = false;
    for (const id of ids) {
      for (const ancestor of ancestors(current, id)) {
        if (!open.has(ancestor.id)) {
          open.add(ancestor.id);
          grew = true;
        }
      }
    }
    if (grew) setExpanded(open);
  };

  const setEditing = (id: string | null) => {
    setEditingId(id);
    store.setEditing(id);
  };

  const changePage = (id: string) => {
    setPageChoice(id);
    setSelection([]);
    setScopeId(null);
    setEditing(null);
  };

  const replay = (changes: DesignChangeSet | null) => {
    if (!changes) return;
    board.apply(changes);
  };
  const undo = () => {
    history.seal();
    const current = board.doc;
    if (current) replay(history.undo(current, board.clock, board.replicaId));
  };
  const redo = () => {
    history.seal();
    const current = board.doc;
    if (current) replay(history.redo(current, board.clock, board.replicaId));
  };

  const changeTool = (next: DesignTool) => {
    if (next === "image") {
      imageInputRef.current?.click();
      return;
    }
    if (isShapeTool(next)) setLastShape(next);
    if (isLineTool(next)) setLastLine(next);
    setTool(next);
    canvasRef.current?.focus({ preventScroll: true });
  };

  const viewCenter = (): Point => {
    if (!view || !size) return { x: 0, y: 0 };
    return { x: (size.w / 2 - view.x) / view.zoom, y: (size.h / 2 - view.y) / view.zoom };
  };

  const setView = (next: DesignView) => {
    if (!pageId) return;
    setViews({ ...views, [pageId]: next });
  };

  const zoomAround = (zoom: number) => {
    if (!view || !size) return;
    const next = clampZoom(zoom);
    const cx = size.w / 2;
    const cy = size.h / 2;
    setView({
      zoom: next,
      x: cx - ((cx - view.x) / view.zoom) * next,
      y: cy - ((cy - view.y) / view.zoom) * next,
    });
  };

  const zoom = (command: ZoomCommand) => {
    if (!view || !size || !pageId) return;
    switch (command) {
      case "in":
        return zoomAround(view.zoom * ZOOM_STEP);
      case "out":
        return zoomAround(view.zoom / ZOOM_STEP);
      case "fit":
        return setView(fitRect(pageBounds(doc, pageId), size));
      case "selection": {
        const bounds = unionRects(liveSelection.flatMap((id) => worldBounds(doc, id) ?? []));
        if (bounds) setView(fitRect(bounds, size, 8));
        return;
      }
      default:
        return zoomAround(command);
    }
  };

  const importImages = async (files: readonly File[], at: Point) => {
    if (!pageId || readOnly) return;
    const created: string[] = [];
    for (const [index, file] of files.entries()) {
      const asset = await board.putAsset(file);
      if ("error" in asset) {
        toastManager.add({ type: "error", title: gt`Image not added`, description: asset.error });
        continue;
      }
      const edit = insertImageNode(ctx(), pageId, asset, at, index * 16);
      commit(edit);
      created.push(...edit.selection);
    }
    if (created.length > 0) {
      select(created);
      setTool("select");
    }
  };

  const addPage = () => {
    const edit = createPage(
      ctx(),
      gt`Page ${{ count: doc.pages.length + 1 }}`,
      pageId ?? undefined,
    );
    commit(edit);
    const created = edit.selection[0];
    if (created) changePage(created);
  };

  const consumeNewPageRequest = useEffectEvent(() => {
    if (!readOnly && takeNewDesignPageRequest(board.environmentId, board.projectId)) addPage();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the command palette's "New design page" requests, which can arrive before or while the board is open
  useEffect(() => {
    // A request made before the board finished opening is waiting; take it after this commit.
    queueMicrotask(() => consumeNewPageRequest());
    return useDesignIntentStore.subscribe(() => consumeNewPageRequest());
  }, []);

  const breadcrumbFrame =
    selectedNodes.length === 1
      ? selectedNodes[0]!.type === "frame"
        ? selectedNodes[0]!
        : topLevelAncestor(doc, selectedNodes[0]!.id)
      : undefined;

  const buildFrames = (() => {
    const frames: DesignNode[] = [];
    const seen = new Set<string>();
    for (const node of selectedNodes) {
      const frame = node.type === "frame" ? node : topLevelAncestor(doc, node.id);
      if (frame?.type !== "frame" || seen.has(frame.id)) continue;
      seen.add(frame.id);
      frames.push(frame);
    }
    return frames;
  })();

  const build = async () => {
    const reader = board.doc;
    if (!reader || !page || buildFrames.length === 0) return;
    setBuilding(true);
    // A promise chain, not try/finally: React Compiler cannot compile a try without a catch.
    await buildFramesIntoComposer({
      board,
      reader,
      page,
      frames: buildFrames,
      composerDraftTarget: props.composerDraftTarget,
      panelThreadRef: props.panelThreadRef,
    })
      .then((attached) => {
        toastManager.add({
          type: attached === buildFrames.length ? "success" : "warning",
          title:
            attached === buildFrames.length
              ? gt`${plural(
                  { count: attached },
                  {
                    one: "Frame added to the composer",
                    other: part`${{ count: attached }} frames added to the composer`,
                  },
                )}`
              : gt`Some frames could not be rendered`,
          description: gt`Review the prompt, then send it to build.`,
        });
      })
      .finally(() => setBuilding(false));
  };

  const exportSelection = async (scale: 1 | 2 | 3) => {
    const reader = board.doc;
    if (!reader) return;
    for (const node of selectedNodes) {
      const blob = await renderNodePng(board, reader, node, scale);
      if (!blob) {
        toastManager.add({ type: "error", title: gt`Export failed` });
        continue;
      }
      const suffix = scale === 1 ? "" : `@${scale}x`;
      downloadBlob(blob, `${slugFileName(node.name ?? "", node.type)}${suffix}.png`);
    }
  };

  /** Scrubs and color drags preview locally; only the release is committed and sent. */
  const patchSelection = (patch: NodePatch, phase: "live" | "commit") => {
    let base = board.doc;
    if (!base) return;
    if (readOnly) return;
    const sets: DesignChangeSet[] = [];
    for (const id of liveSelection) {
      const node = base.node(id);
      const fields = node ? patch(node) : null;
      if (!fields) continue;
      const edit = setNodeProps({ ...ctx(), doc: base }, [id], fields);
      base = applyChanges(base, edit.changes).doc;
      sets.push(edit.changes);
    }
    if (sets.length === 0) {
      store.setPreview(null);
      return;
    }
    const changes = mergeChangeSets(sets);
    if (phase === "live") {
      store.setPreview(changes);
      return;
    }
    store.setPreview(null);
    commit({ changes, selection: liveSelection }, "inspector");
    history.seal();
  };

  const selectInScope = () => {
    if (!pageId) return;
    select(
      (board.doc ?? doc)
        .children(scopeId, pageId)
        .filter((node) => node.hidden !== true && node.locked !== true)
        .map((node) => node.id),
    );
  };

  const runSelectionEdit = (edit: DesignEdit, gesture?: string) => {
    commit(edit, gesture);
    select(edit.selection);
  };

  const runSelectionAction = (action: DesignSelectionAction) => {
    if (readOnly || liveSelection.length === 0) return;
    const edit =
      action === "ungroup"
        ? ungroupNodes(ctx(), liveSelection)
        : action === "frame"
          ? frameSelection(ctx(), liveSelection)
          : action === "stack"
            ? wrapInStack(ctx(), liveSelection)
            : groupNodes(ctx(), liveSelection);
    runSelectionEdit(edit);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isEditableTarget(event.target)) return;
    const mod = event.metaKey || event.ctrlKey;
    const { code } = event;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (mod && code === "KeyZ") {
      if (event.shiftKey) redo();
      else undo();
      return handled();
    }
    if (mod && code === "KeyY") {
      redo();
      return handled();
    }
    if (mod && (code === "Equal" || code === "Minus" || code === "Digit0")) {
      zoom(code === "Equal" ? "in" : code === "Minus" ? "out" : 1);
      return handled();
    }
    if (event.shiftKey && !mod && (code === "Digit1" || code === "Digit2")) {
      zoom(code === "Digit1" ? "fit" : "selection");
      return handled();
    }
    if (mod && code === "KeyA") {
      selectInScope();
      return handled();
    }
    const nextTool = toolForKey(event);
    if (nextTool && (!readOnly || nextTool === "select" || nextTool === "hand")) {
      changeTool(nextTool);
      return handled();
    }
    if (event.key === "Escape") {
      if (tool !== "select") {
        setTool("select");
      } else if (liveSelection.length > 0) {
        const parentId = selectedNodes[0]?.parentId ?? null;
        const sharedParent = selectedNodes.every((node) => node.parentId === parentId);
        if (sharedParent && parentId !== null) {
          select([parentId]);
          setScopeId((board.doc ?? doc).node(parentId)?.parentId ?? null);
        } else {
          setSelection([]);
        }
      } else if (scopeId !== null) {
        setScopeId(null);
      }
      return handled();
    }
    if (event.key === "Enter" && selectedNodes.length === 1) {
      const node = selectedNodes[0]!;
      if (!readOnly && (node.type === "text" || node.type === "note")) {
        setEditing(node.id);
        return handled();
      }
      const children = pageId ? (board.doc ?? doc).children(node.id, pageId) : [];
      if (children.length > 0) {
        setScopeId(node.id);
        select(children.map((child) => child.id));
      }
      return handled();
    }
    if (readOnly || liveSelection.length === 0) {
      // Claimed combinations never fall through to the browser (Ctrl+G is its find bar).
      const claimed =
        event.key === "Delete" ||
        event.key === "Backspace" ||
        event.key.startsWith("Arrow") ||
        (mod &&
          (code === "KeyD" ||
            code === "KeyG" ||
            code === "BracketLeft" ||
            code === "BracketRight"));
      if (claimed) handled();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      commit(deleteNodes(ctx(), liveSelection));
      setSelection([]);
      return handled();
    }
    if (event.key.startsWith("Arrow")) {
      const step = event.shiftKey ? 10 : 1;
      const delta = {
        x: event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0,
        y: event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0,
      };
      commit(moveNodes(ctx(), liveSelection, delta), `nudge:${liveSelection.join()}`);
      return handled();
    }
    if (mod && code === "KeyD") {
      runSelectionEdit(duplicateNodes(ctx(), liveSelection));
      return handled();
    }
    if (mod && code === "KeyG") {
      runSelectionAction(event.shiftKey ? "ungroup" : event.altKey ? "frame" : "group");
      return handled();
    }
    if (!mod && event.shiftKey && code === "KeyA") {
      runSelectionAction("stack");
      return handled();
    }
    if (mod && (code === "BracketRight" || code === "BracketLeft")) {
      const forward = code === "BracketRight";
      const direction = event.altKey
        ? forward
          ? "front"
          : "back"
        : forward
          ? "forward"
          : "backward";
      commit(reorderNodes(ctx(), liveSelection, direction));
      return handled();
    }
  };

  const handleCopy = (event: ReactClipboardEvent<HTMLDivElement>, cut: boolean) => {
    if (isEditableTarget(event.target) || liveSelection.length === 0) return;
    const serialized = serializeClipboard(board.doc ?? doc, liveSelection);
    if (!serialized) return;
    // Pasting into a board on another machine fetches image bytes from where they were copied.
    const text = `{"${SOURCE_ENVIRONMENT_FIELD}":${JSON.stringify(board.environmentId)},${serialized.slice(1)}`;
    event.preventDefault();
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData(DESIGN_CLIPBOARD_MIME, text);
    if (cut && !readOnly) {
      commit(deleteNodes(ctx(), liveSelection));
      setSelection([]);
    }
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(event.target) || readOnly || !pageId) return;
    const images = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
    if (images.length > 0) {
      event.preventDefault();
      void importImages(images, viewCenter());
      return;
    }
    const text =
      event.clipboardData.getData(DESIGN_CLIPBOARD_MIME) ||
      event.clipboardData.getData("text/plain");
    const clipboard = text ? parseClipboard(text) : null;
    if (!clipboard) return;
    event.preventDefault();
    const target =
      selectedNodes.length === 1 && selectedNodes[0]!.type === "frame" ? selectedNodes[0]! : null;
    void pasteInto(clipboard, pageId, target?.id ?? scopeId);
  };

  const pasteInto = async (clipboard: DesignClipboard, toPage: string, parentId: string | null) => {
    const edit = () => {
      const current = board.doc ?? doc;
      const parent = parentId === null ? undefined : current.node(parentId);
      const liveParentId = parent?.pageId === toPage ? parent.id : null;
      const bounds = liveParentId ? worldBounds(current, liveParentId) : null;
      const at = bounds ? { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 } : undefined;
      return pasteClipboard(ctx(), clipboard, { pageId: toPage, parentId: liveParentId }, at);
    };
    const first = edit();
    if (isEmptyDesignChangeSet(first.changes)) return;
    const have = (board.doc ?? doc).records.assets;
    // `requiredAssets` covers records the clipboard carried; nodes may also name assets it lacks.
    const missing = [
      ...new Set([
        ...first.requiredAssets.map((asset) => asset.id),
        ...[...clipboardAssetIds(clipboard)].filter((id) => !have.has(id)),
      ]),
    ];
    if (missing.length === 0) {
      runSelectionEdit(first);
      return;
    }
    // Image bytes come over first; until then the paste shows as a preview with empty images.
    store.setPreview(first.changes);
    const sourceEnvironment = (clipboard as { readonly [SOURCE_ENVIRONMENT_FIELD]?: unknown })[
      SOURCE_ENVIRONMENT_FIELD
    ];
    const source = {
      environmentId:
        typeof sourceEnvironment === "string"
          ? (sourceEnvironment as EnvironmentId)
          : board.environmentId,
      boardKey: clipboard.boardKey,
    };
    const copied = await Promise.all(missing.map((id) => board.copyAsset(source, id)));
    store.setPreview(null);
    if (copied.some((asset) => asset === null)) {
      toastManager.add({
        type: "error",
        title: gt`Paste failed`,
        description: gt`The copied images could not be brought over from their board.`,
      });
      return;
    }
    const pasted = edit();
    if (isEmptyDesignChangeSet(pasted.changes)) return;
    const known = new Set(pasted.changes.assets.map((asset) => asset.id));
    runSelectionEdit({
      ...pasted,
      changes: {
        ...pasted.changes,
        assets: [
          ...pasted.changes.assets,
          ...copied.flatMap((asset) => (asset && !known.has(asset.id) ? [asset] : [])),
        ],
      },
    });
  };

  const rows = pageId ? layerRows(doc, pageId, expanded) : [];

  const selectLayer = (id: string, mode: "replace" | "toggle" | "range") => {
    const node = doc.node(id);
    if (!node) return;
    setEditing(null);
    if (mode === "toggle") {
      setSelection(
        liveSelection.includes(id)
          ? liveSelection.filter((selected) => selected !== id)
          : [...liveSelection, id],
      );
      setRangeAnchor(id);
      return;
    }
    if (mode === "range" && rangeAnchor) {
      const ids = rows.map((row) => row.node.id);
      const from = ids.indexOf(rangeAnchor);
      const to = ids.indexOf(id);
      if (from !== -1 && to !== -1) {
        setSelection(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
        return;
      }
    }
    setScopeId(node.parentId);
    setSelection([id]);
    setRangeAnchor(id);
  };

  const patchPage = (patch: { readonly background?: string }, phase: "live" | "commit") => {
    if (!pageId || readOnly) return;
    if (phase === "live") {
      if (patch.background !== undefined) {
        setBackgroundPreview({ pageId, color: patch.background });
      }
      return;
    }
    setBackgroundPreview(null);
    commit(updatePage(ctx(), pageId, patch), "page");
    history.seal();
  };

  if (!page || !pageId) {
    if (props.hidden) return null;
    return (
      <PanelNotice
        icon={<ShapesIcon />}
        title={gt`This board has no pages`}
        description={gt`Add a page to start designing.`}
        action={
          readOnly ? undefined : (
            <Button type="button" size="sm" onClick={addPage}>
              {gt`Add page`}
            </Button>
          )
        }
      />
    );
  }

  const previewPage =
    backgroundPreview?.pageId === page.id ? { ...page, background: backgroundPreview.color } : page;

  return (
    <div
      // Focusable so a click on a layer row or empty panel space keeps keys inside the editor.
      tabIndex={-1}
      data-design-editor=""
      className={cn("flex min-h-0 flex-1 flex-col outline-none", props.hidden && "hidden")}
      aria-keyshortcuts={CLAIMED_SHORTCUTS}
      onKeyDown={handleKeyDown}
      onCopy={(event) => handleCopy(event, false)}
      onCut={(event) => handleCopy(event, true)}
      onPaste={handlePaste}
    >
      <DesignTopBar
        pageName={page.name}
        frameName={breadcrumbFrame ? designNodeLabel(breadcrumbFrame, messages) : null}
        railOpen={railOpen}
        zoom={view?.zoom ?? 1}
        hasSelection={liveSelection.length > 0}
        buildCount={buildFrames.length}
        building={building}
        peers={sync.peers}
        onToggleRail={() => setRailOpen(!railOpen)}
        onZoom={zoom}
        onSetPeerSync={sync.setPeerSync}
        onBuild={() => void build()}
      />
      <div className="flex min-h-0 flex-1">
        {railOpen ? (
          <DesignRail
            reader={doc}
            pages={doc.pages}
            pageId={pageId}
            selection={new Set(liveSelection)}
            expanded={expanded}
            readOnly={readOnly}
            onSelectPage={changePage}
            onAddPage={addPage}
            onRenamePage={(id, name) => commit(renamePage(ctx(), id, name))}
            onDuplicatePage={(id) => {
              const edit = duplicatePage(ctx(), id);
              commit(edit);
              const created = edit.selection[0];
              if (created) changePage(created);
            }}
            onDeletePage={(id) => {
              const index = doc.pages.findIndex((candidate) => candidate.id === id);
              commit(deletePage(ctx(), id));
              if (id === pageId) {
                const neighbor = doc.pages[index + 1] ?? doc.pages[index - 1];
                if (neighbor) changePage(neighbor.id);
              }
            }}
            onSelectLayer={selectLayer}
            onToggleExpanded={(id) => {
              const next = new Set(expanded);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              setExpanded(next);
            }}
            onPatchLayer={(id, fields) => commit(setNodeProps(ctx(), [id], fields))}
            onMoveLayers={(ids, target) =>
              commit(
                reparentNodes(ctx(), ids, {
                  pageId,
                  parentId: target.parentId,
                  index: target.index,
                }),
              )
            }
            onHoverLayer={setHighlightId}
          />
        ) : null}
        <div className="relative flex min-h-0 min-w-0 flex-1">
          <DesignCanvas
            board={board}
            store={store}
            pageId={pageId}
            background={previewPage.background}
            view={view}
            onViewChange={setView}
            selection={liveSelection}
            onSelectionChange={select}
            scopeId={scopeId}
            onScopeChange={setScopeId}
            highlightId={highlightId}
            tool={tool}
            onToolChange={changeTool}
            editingId={editingId}
            onEditingChange={setEditing}
            readOnly={readOnly}
            commit={commit}
            onImageFiles={(files, at) => void importImages(files, at)}
            containerRef={canvasRef}
            size={size}
            onSizeChange={setSize}
          >
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3">
              <DesignToolDock
                tool={tool}
                readOnly={readOnly}
                lastShape={lastShape}
                lastLine={lastLine}
                onToolChange={changeTool}
              />
            </div>
          </DesignCanvas>
        </div>
        <PreviewedNodes store={store} ids={liveSelection}>
          {(nodes) => (
            <DesignInspector
              nodes={nodes}
              page={previewPage}
              parentOf={(node) => (node.parentId ? (doc.node(node.parentId) ?? null) : null)}
              childCountOf={(node) => doc.children(node.id, node.pageId).length}
              readOnly={readOnly}
              onSelectionAction={runSelectionAction}
              onPatch={patchSelection}
              onPagePatch={patchPage}
              onAlign={(edge) => commit(alignNodes(ctx(), liveSelection, edge))}
              onDistribute={(axis) => commit(distributeNodes(ctx(), liveSelection, axis))}
              onExport={(scale) => void exportSelection(scale)}
            />
          )}
        </PreviewedNodes>
      </div>
      <input
        ref={imageInputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        hidden
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          if (files.length > 0) void importImages(files, viewCenter());
        }}
      />
    </div>
  );
}
