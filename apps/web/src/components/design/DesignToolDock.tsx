import { useGT, useMessages } from "gt-react";
import { ChevronUpIcon } from "lucide-react";
import { Fragment } from "react";

import { isMacPlatform } from "~/lib/utils";

import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuShortcut, MenuTrigger } from "../ui/menu";
import { Separator } from "../ui/separator";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import {
  DESIGN_TOOLS,
  type DesignLineTool,
  type DesignShapeTool,
  type DesignTool,
  isLineTool,
  isShapeTool,
  LINE_TOOLS,
  SHAPE_TOOLS,
} from "./designTools";

function shortcutLabel(tool: DesignTool): string | null {
  const shortcut = DESIGN_TOOLS[tool].shortcut;
  if (shortcut === null || isMacPlatform(navigator.platform)) return shortcut;
  return shortcut.replace("⇧", "Shift+").replace("⌘", "Ctrl+");
}

/**
 * Floating tool dock at the bottom of the canvas. Shapes and lines each share one slot that
 * remembers the last tool picked from its flyout.
 */
export function DesignToolDock(props: {
  readonly tool: DesignTool;
  readonly readOnly: boolean;
  readonly lastShape: DesignShapeTool;
  readonly lastLine: DesignLineTool;
  readonly onToolChange: (tool: DesignTool) => void;
}) {
  const gt = useGT();
  const groups: ReadonlyArray<ReadonlyArray<DesignTool | "shapes" | "lines">> = props.readOnly
    ? [["select", "hand"]]
    : [
        ["select", "hand"],
        ["frame", "shapes", "lines"],
        ["pen", "pencil"],
        ["text", "note", "image"],
      ];

  return (
    <div
      role="toolbar"
      aria-label={gt`Design tools`}
      className="pointer-events-auto flex items-center gap-0.5 rounded-xl border border-border/70 bg-popover p-1 shadow-lg/5"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {groups.map((group, groupIndex) => (
        <Fragment key={group.join()}>
          {groupIndex > 0 ? <Separator orientation="vertical" className="mx-0.5 h-5" /> : null}
          {group.map((slot) =>
            slot === "shapes" ? (
              <FlyoutSlot
                key={slot}
                label={gt`Shapes`}
                tools={SHAPE_TOOLS}
                current={isShapeTool(props.tool) ? props.tool : props.lastShape}
                active={isShapeTool(props.tool)}
                onToolChange={props.onToolChange}
              />
            ) : slot === "lines" ? (
              <FlyoutSlot
                key={slot}
                label={gt`Lines`}
                tools={LINE_TOOLS}
                current={isLineTool(props.tool) ? props.tool : props.lastLine}
                active={isLineTool(props.tool)}
                onToolChange={props.onToolChange}
              />
            ) : (
              <DockTool
                key={slot}
                tool={slot}
                pressed={props.tool === slot}
                onPress={() => props.onToolChange(slot)}
              />
            ),
          )}
        </Fragment>
      ))}
    </div>
  );
}

function DockTool(props: {
  readonly tool: DesignTool;
  readonly pressed: boolean;
  readonly onPress: () => void;
}) {
  const messages = useMessages();
  const info = DESIGN_TOOLS[props.tool];
  const label = messages(info.label);
  const shortcut = shortcutLabel(props.tool);
  const Icon = info.icon;
  return (
    <SharedTooltipTrigger
      label={
        <span className="flex items-center gap-2">
          {label}
          {shortcut ? <Kbd>{shortcut}</Kbd> : null}
        </span>
      }
      render={
        <Toggle
          variant="ghost"
          size="sm"
          aria-label={label}
          pressed={props.pressed}
          onPressedChange={props.onPress}
        >
          <Icon />
        </Toggle>
      }
    />
  );
}

function FlyoutSlot<Tool extends DesignTool>(props: {
  readonly label: string;
  readonly tools: readonly Tool[];
  readonly current: Tool;
  readonly active: boolean;
  readonly onToolChange: (tool: DesignTool) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <div className="flex items-center">
      <DockTool
        tool={props.current}
        pressed={props.active}
        onPress={() => props.onToolChange(props.current)}
      />
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-tiny"
              aria-label={gt`More ${{ group: props.label }}`}
            >
              <ChevronUpIcon />
            </Button>
          }
        />
        <MenuPopup side="top" align="center" sideOffset={10}>
          {props.tools.map((tool) => {
            const info = DESIGN_TOOLS[tool];
            const Icon = info.icon;
            const shortcut = shortcutLabel(tool);
            return (
              <MenuItem key={tool} onClick={() => props.onToolChange(tool)}>
                <Icon />
                {messages(info.label)}
                {shortcut ? <MenuShortcut>{shortcut}</MenuShortcut> : null}
              </MenuItem>
            );
          })}
        </MenuPopup>
      </Menu>
    </div>
  );
}
