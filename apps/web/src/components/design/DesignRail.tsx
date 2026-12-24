import type { DesignNode, DesignPage } from "@t3tools/contracts/designBoard";
import { LegendList } from "@legendapp/list/react";
import { useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CircleIcon,
  CopyIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  FrameIcon,
  GroupIcon,
  HexagonIcon,
  ImageIcon,
  LockIcon,
  LockOpenIcon,
  PencilLineIcon,
  PlusIcon,
  SplineIcon,
  SquareIcon,
  StarIcon,
  StickyNoteIcon,
  Trash2Icon,
  TypeIcon,
} from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { DesignReader } from "./engine";
import { designNodeLabel } from "./designNodeLabel";

const ROW_HEIGHT = 28;
const INDENT = 12;

export interface LayerRow {
  readonly node: DesignNode;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}

/** Where dropped layers go: a parent and the render-order index among its children. */
export interface LayerDropTarget {
  readonly parentId: string | null;
  readonly index: number;
}

/** Top of the list is the front-most layer, so each child list is walked in reverse render order. */
export function layerRows(
  reader: DesignReader,
  pageId: string,
  expanded: ReadonlySet<string>,
): LayerRow[] {
  const rows: LayerRow[] = [];
  const visit = (parentId: string | null, depth: number) => {
    const children = reader.children(parentId, pageId);
    for (let index = children.length - 1; index >= 0; index--) {
      const node = children[index]!;
      const hasChildren = reader.children(node.id, pageId).length > 0;
      const open = hasChildren && expanded.has(node.id);
      rows.push({ node, depth, hasChildren, expanded: open });
      if (open) visit(node.id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

export function NodeTypeIcon(props: { readonly node: DesignNode }) {
  const className = "size-3.5 shrink-0 text-muted-foreground";
  switch (props.node.type) {
    case "frame":
      return <FrameIcon className={className} />;
    case "group":
      return <GroupIcon className={className} />;
    case "rect":
      return <SquareIcon className={className} />;
    case "ellipse":
      return <CircleIcon className={className} />;
    case "polygon":
      return props.node.innerRatio === undefined ? (
        <HexagonIcon className={className} />
      ) : (
        <StarIcon className={className} />
      );
    case "path":
      return <SplineIcon className={className} />;
    case "text":
      return <TypeIcon className={className} />;
    case "image":
      return <ImageIcon className={className} />;
    case "note":
      return <StickyNoteIcon className={className} />;
  }
}

export interface DesignRailProps {
  readonly reader: DesignReader;
  readonly pages: readonly DesignPage[];
  readonly pageId: string;
  readonly selection: ReadonlySet<string>;
  readonly expanded: ReadonlySet<string>;
  readonly readOnly: boolean;
  readonly onSelectPage: (pageId: string) => void;
  readonly onAddPage: () => void;
  readonly onRenamePage: (pageId: string, name: string) => void;
  readonly onDuplicatePage: (pageId: string) => void;
  readonly onDeletePage: (pageId: string) => void;
  readonly onSelectLayer: (id: string, mode: "replace" | "toggle" | "range") => void;
  readonly onToggleExpanded: (id: string) => void;
  readonly onPatchLayer: (
    id: string,
    fields: { name?: string; hidden?: boolean; locked?: boolean },
  ) => void;
  readonly onMoveLayers: (ids: readonly string[], target: LayerDropTarget) => void;
  readonly onHoverLayer: (id: string | null) => void;
}

export function DesignRail(props: DesignRailProps) {
  const gt = useGT();
  const [pagesOpen, setPagesOpen] = useState(true);
  const rows = layerRows(props.reader, props.pageId, props.expanded);

  return (
    <nav
      aria-label={gt`Pages and layers`}
      className="flex w-56 shrink-0 flex-col border-e border-border/60 bg-background"
    >
      <div className="flex shrink-0 items-center gap-0.5 px-2 pt-1">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            variant="panel"
            expanded={pagesOpen}
            onClick={() => setPagesOpen(!pagesOpen)}
          >
            {gt`Pages`}
          </CollapsibleSectionHeader>
        </div>
        {props.readOnly ? null : (
          <SharedTooltipTrigger
            label={gt`New page`}
            render={
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-micro"
                aria-label={gt`New page`}
                onClick={props.onAddPage}
              >
                <PlusIcon />
              </Button>
            }
          />
        )}
      </div>
      {pagesOpen ? (
        <ul className="flex max-h-40 shrink-0 flex-col overflow-y-auto px-2 pb-2">
          {props.pages.map((page) => (
            <PageRow
              key={page.id}
              page={page}
              active={page.id === props.pageId}
              canDelete={props.pages.length > 1}
              readOnly={props.readOnly}
              onSelect={() => props.onSelectPage(page.id)}
              onRename={(name) => props.onRenamePage(page.id, name)}
              onDuplicate={() => props.onDuplicatePage(page.id)}
              onDelete={() => props.onDeletePage(page.id)}
            />
          ))}
        </ul>
      ) : null}
      <h3 className="flex h-8 shrink-0 items-center border-t border-border/60 px-4 pt-1 text-xs font-medium text-sidebar-muted-foreground">
        {gt`Layers`}
      </h3>
      <LayerTree rows={rows} {...props} />
    </nav>
  );
}

function PageRow(props: {
  readonly page: DesignPage;
  readonly active: boolean;
  readonly canDelete: boolean;
  readonly readOnly: boolean;
  readonly onSelect: () => void;
  readonly onRename: (name: string) => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const [renaming, setRenaming] = useState(false);
  return (
    <li
      className={cn(
        "group/page flex h-7 items-center gap-1 rounded-md ps-2 pe-0.5 text-xs",
        props.active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60",
      )}
    >
      {renaming ? (
        <RenameInput
          label={gt`Page name`}
          value={props.page.name}
          onDone={(name) => {
            setRenaming(false);
            if (name !== null) props.onRename(name);
          }}
        />
      ) : (
        <button
          type="button"
          className="h-full min-w-0 flex-1 cursor-pointer truncate text-left outline-none focus-visible:underline"
          aria-current={props.active ? "page" : undefined}
          onClick={props.onSelect}
          onDoubleClick={() => {
            if (!props.readOnly) setRenaming(true);
          }}
        >
          {props.page.name}
        </button>
      )}
      {props.readOnly || renaming ? null : (
        <span className="flex opacity-0 group-hover/page:opacity-100 focus-within:opacity-100 has-data-popup-open:opacity-100">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-micro"
                  aria-label={gt`Page actions for ${{ name: props.page.name }}`}
                >
                  <EllipsisIcon />
                </Button>
              }
            />
            <MenuPopup align="start">
              <MenuItem onClick={() => setRenaming(true)}>
                <PencilLineIcon />
                {gt({ context: "verb" })`Rename`}
              </MenuItem>
              <MenuItem onClick={props.onDuplicate}>
                <CopyIcon />
                {gt({ context: "verb" })`Duplicate`}
              </MenuItem>
              <MenuSeparator />
              <MenuItem variant="destructive" disabled={!props.canDelete} onClick={props.onDelete}>
                <Trash2Icon />
                {gt({ context: "verb" })`Delete`}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </span>
      )}
    </li>
  );
}

function RenameInput(props: {
  readonly label: string;
  readonly value: string;
  readonly onDone: (name: string | null) => void;
}) {
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    const trimmed = name?.trim() ?? "";
    props.onDone(name === null || trimmed === "" || trimmed === props.value ? null : trimmed);
  };
  return (
    <Input
      nativeInput
      size="compact"
      className="min-w-0 flex-1"
      aria-label={props.label}
      // The field appears on an explicit rename, so it takes focus at once.
      autoFocus
      defaultValue={props.value}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish(null);
      }}
    />
  );
}

interface LayerDrag {
  readonly pointerId: number;
  readonly startY: number;
  readonly ids: readonly string[];
  active: boolean;
}

function LayerTree(props: DesignRailProps & { readonly rows: readonly LayerRow[] }) {
  const gt = useGT();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ rowId: string; zone: "before" | "inside" | "after" } | null>(
    null,
  );
  const drag = useRef<LayerDrag | null>(null);
  const rowsById = new Map(props.rows.map((row) => [row.node.id, row]));

  const dropAt = (clientX: number, clientY: number) => {
    const element = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-layer-row]");
    const rowId = element?.dataset.layerRow;
    const row = rowId ? rowsById.get(rowId) : undefined;
    if (!element || !row) return null;
    const bounds = element.getBoundingClientRect();
    const offset = (clientY - bounds.top) / bounds.height;
    const container = row.node.type === "frame" || row.node.type === "group";
    const zone: "before" | "inside" | "after" =
      container && offset > 0.25 && offset < 0.75 ? "inside" : offset < 0.5 ? "before" : "after";
    return { row, zone };
  };

  const finishDrop = (
    ids: readonly string[],
    target: { row: LayerRow; zone: "before" | "inside" | "after" },
  ) => {
    const { row, zone } = target;
    if (ids.includes(row.node.id)) return;
    // The engine places moved layers among the siblings left once they are lifted out.
    const moving = new Set(ids);
    const remaining = (parentId: string | null) =>
      props.reader.children(parentId, props.pageId).filter((node) => !moving.has(node.id));
    if (zone === "inside") {
      props.onMoveLayers(ids, { parentId: row.node.id, index: remaining(row.node.id).length });
      return;
    }
    const index = remaining(row.node.parentId).findIndex((node) => node.id === row.node.id);
    // The list shows front-most first: "before" in the list is above, so later in render order.
    props.onMoveLayers(ids, {
      parentId: row.node.parentId,
      index: zone === "before" ? index + 1 : index,
    });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>, row: LayerRow) => {
    if (event.button !== 0 || props.readOnly || renamingId !== null) return;
    drag.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      ids: props.selection.has(row.node.id) ? [...props.selection] : [row.node.id],
      active: false,
    };
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (!current.active) {
      if (Math.abs(event.clientY - current.startY) < 4) return;
      current.active = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const target = dropAt(event.clientX, event.clientY);
    setDrop(target ? { rowId: target.row.node.id, zone: target.zone } : null);
  };
  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    drag.current = null;
    setDrop(null);
    if (!current?.active || current.pointerId !== event.pointerId) return;
    const target = dropAt(event.clientX, event.clientY);
    if (target) finishDrop(current.ids, target);
  };

  if (props.rows.length === 0) {
    return (
      <p className="px-4 py-3 text-xs text-pretty text-muted-foreground">
        {gt`Nothing on this page yet. Press F and drag on the canvas to draw a frame.`}
      </p>
    );
  }

  return (
    <div
      className="min-h-0 flex-1 px-1 pb-2"
      role="tree"
      aria-label={gt`Layers`}
      aria-multiselectable
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setDrop(null);
      }}
      onPointerLeave={() => props.onHoverLayer(null)}
    >
      <LegendList<LayerRow>
        data={props.rows}
        keyExtractor={(row) => row.node.id}
        estimatedItemSize={ROW_HEIGHT}
        getFixedItemSize={() => ROW_HEIGHT}
        recycleItems
        extraData={{ selection: props.selection, drop, renamingId }}
        style={{ height: "100%" }}
        renderItem={({ item: row }) => (
          <LayerRowView
            row={row}
            selected={props.selection.has(row.node.id)}
            drop={drop?.rowId === row.node.id ? drop.zone : null}
            renaming={renamingId === row.node.id}
            readOnly={props.readOnly}
            onPointerDown={(event) => handlePointerDown(event, row)}
            onSelect={(mode) => props.onSelectLayer(row.node.id, mode)}
            onToggleExpanded={() => props.onToggleExpanded(row.node.id)}
            onStartRename={() => setRenamingId(row.node.id)}
            onRename={(name) => {
              setRenamingId(null);
              if (name !== null) props.onPatchLayer(row.node.id, { name });
            }}
            onPatch={(fields) => props.onPatchLayer(row.node.id, fields)}
            onHover={(hovered) => props.onHoverLayer(hovered ? row.node.id : null)}
          />
        )}
      />
    </div>
  );
}

function LayerRowView(props: {
  readonly row: LayerRow;
  readonly selected: boolean;
  readonly drop: "before" | "inside" | "after" | null;
  readonly renaming: boolean;
  readonly readOnly: boolean;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onSelect: (mode: "replace" | "toggle" | "range") => void;
  readonly onToggleExpanded: () => void;
  readonly onStartRename: () => void;
  readonly onRename: (name: string | null) => void;
  readonly onPatch: (fields: { hidden?: boolean; locked?: boolean }) => void;
  readonly onHover: (hovered: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { row } = props;
  const { node } = row;
  const name = designNodeLabel(node, messages);
  const hidden = node.hidden === true;
  const locked = node.locked === true;
  return (
    <div
      role="treeitem"
      aria-selected={props.selected}
      aria-expanded={row.hasChildren ? row.expanded : undefined}
      aria-level={row.depth + 1}
      data-layer-row={node.id}
      className={cn(
        "group/layer relative flex h-7 cursor-default items-center gap-1 rounded-md pe-1 text-xs select-none",
        props.selected ? "bg-primary/12 text-foreground" : "text-foreground/80 hover:bg-accent/60",
        hidden && "text-muted-foreground",
        props.drop === "inside" && "ring-1 ring-primary ring-inset",
      )}
      style={{ paddingInlineStart: 4 + row.depth * INDENT }}
      onPointerDown={props.onPointerDown}
      onPointerEnter={() => props.onHover(true)}
      onClick={(event) =>
        props.onSelect(
          event.shiftKey ? "range" : event.metaKey || event.ctrlKey ? "toggle" : "replace",
        )
      }
      onDoubleClick={() => {
        if (!props.readOnly) props.onStartRename();
      }}
    >
      {props.drop === "before" || props.drop === "after" ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-primary",
            props.drop === "before" ? "-top-px" : "-bottom-px",
          )}
        />
      ) : null}
      {row.hasChildren ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={row.expanded ? gt`Collapse` : gt`Expand`}
          className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            props.onToggleExpanded();
          }}
        >
          <ChevronRightIcon
            className={cn("size-3 transition-transform", row.expanded && "rotate-90")}
          />
        </button>
      ) : (
        <span aria-hidden className="size-4 shrink-0" />
      )}
      <NodeTypeIcon node={node} />
      {props.renaming ? (
        <RenameInput label={gt`Layer name`} value={name} onDone={props.onRename} />
      ) : (
        <span className="min-w-0 flex-1 truncate">{name}</span>
      )}
      {props.readOnly || props.renaming ? null : (
        <span
          className={cn(
            "flex shrink-0 items-center",
            !hidden && !locked && "opacity-0 group-hover/layer:opacity-100",
          )}
        >
          <RowToggle
            label={locked ? gt`Unlock ${{ name }}` : gt`Lock ${{ name }}`}
            visible={locked}
            onPress={() => props.onPatch({ locked: !locked })}
          >
            {locked ? <LockIcon /> : <LockOpenIcon />}
          </RowToggle>
          <RowToggle
            label={hidden ? gt`Show ${{ name }}` : gt`Hide ${{ name }}`}
            visible={hidden}
            onPress={() => props.onPatch({ hidden: !hidden })}
          >
            {hidden ? <EyeOffIcon /> : <EyeIcon />}
          </RowToggle>
        </span>
      )}
    </div>
  );
}

function RowToggle(props: {
  readonly label: string;
  readonly visible: boolean;
  readonly onPress: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "flex",
        !props.visible && "opacity-0 group-hover/layer:opacity-100 focus-within:opacity-100",
      )}
    >
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-micro"
        aria-label={props.label}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          props.onPress();
        }}
      >
        {props.children}
      </Button>
    </span>
  );
}
