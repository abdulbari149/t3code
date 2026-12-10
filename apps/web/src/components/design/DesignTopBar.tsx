import { part, plural, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloudIcon,
  CloudOffIcon,
  HammerIcon,
  PanelLeftIcon,
} from "lucide-react";

import { isMacPlatform } from "~/lib/utils";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuShortcut, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Toggle } from "../ui/toggle";

export type ZoomCommand = "in" | "out" | "fit" | "selection" | 0.5 | 1 | 2;

export interface DesignSyncPeer {
  readonly environmentId: string;
  readonly label: string;
  readonly enabled: boolean;
  /** Connected and relaying, still catching up, or unreachable right now. */
  readonly status: "synced" | "syncing" | "offline";
}

export function DesignTopBar(props: {
  readonly pageName: string;
  /** The selection's top-level frame, shown as page › frame; null shows nothing. */
  readonly frameName: string | null;
  readonly railOpen: boolean;
  readonly zoom: number;
  readonly hasSelection: boolean;
  readonly buildCount: number;
  readonly building: boolean;
  readonly peers: readonly DesignSyncPeer[];
  readonly onToggleRail: () => void;
  readonly onZoom: (command: ZoomCommand) => void;
  readonly onSetPeerSync: (environmentId: string, enabled: boolean) => void;
  readonly onBuild: () => void;
}) {
  const gt = useGT();
  const mod = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl+";
  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2">
      <SharedTooltipTrigger
        label={props.railOpen ? gt`Hide pages and layers` : gt`Show pages and layers`}
        render={
          <Toggle
            variant="ghost"
            size="sm"
            aria-label={gt`Pages and layers`}
            pressed={props.railOpen}
            onPressedChange={props.onToggleRail}
          >
            <PanelLeftIcon />
          </Toggle>
        }
      />
      {props.frameName === null ? null : (
        <p className="flex min-w-0 items-center gap-1 px-1 text-xs text-muted-foreground">
          <span className="truncate">{props.pageName}</span>
          <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate text-foreground">{props.frameName}</span>
        </p>
      )}
      <div className="ms-auto flex shrink-0 items-center gap-1">
        <Menu>
          <MenuTrigger
            render={
              <Button type="button" variant="ghost-muted" size="compact" aria-label={gt`Zoom`}>
                <span className="tabular-nums">{Math.round(props.zoom * 100)}%</span>
                <ChevronDownIcon />
              </Button>
            }
          />
          <MenuPopup align="end">
            <MenuItem onClick={() => props.onZoom("in")}>
              {gt`Zoom in`}
              <MenuShortcut>{mod}+</MenuShortcut>
            </MenuItem>
            <MenuItem onClick={() => props.onZoom("out")}>
              {gt`Zoom out`}
              <MenuShortcut>{mod}−</MenuShortcut>
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => props.onZoom("fit")}>
              {gt`Zoom to fit`}
              <MenuShortcut>⇧1</MenuShortcut>
            </MenuItem>
            <MenuItem disabled={!props.hasSelection} onClick={() => props.onZoom("selection")}>
              {gt`Zoom to selection`}
              <MenuShortcut>⇧2</MenuShortcut>
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => props.onZoom(0.5)}>50%</MenuItem>
            <MenuItem onClick={() => props.onZoom(1)}>
              100%
              <MenuShortcut>{mod}0</MenuShortcut>
            </MenuItem>
            <MenuItem onClick={() => props.onZoom(2)}>200%</MenuItem>
          </MenuPopup>
        </Menu>
        <SyncPill peers={props.peers} onSetPeerSync={props.onSetPeerSync} />
        <SharedTooltipTrigger
          label={
            props.buildCount === 0
              ? gt`Select a frame to build`
              : gt`Attach the frames to the composer with a prompt to build them`
          }
          // aria-disabled keeps pointer events so the reason still shows on hover.
          disabled={false}
          render={
            <Button
              type="button"
              size="compact"
              aria-disabled={props.buildCount === 0 || props.building || undefined}
              onClick={() => {
                if (props.buildCount > 0 && !props.building) props.onBuild();
              }}
            >
              {props.building ? <Spinner /> : <HammerIcon />}
              {gt`${plural(
                { count: props.buildCount },
                {
                  "=0": "Build",
                  "=1": "Build",
                  other: part`Build ${{ count: props.buildCount }} frames`,
                },
              )}`}
            </Button>
          }
        />
      </div>
    </div>
  );
}

function SyncPill(props: {
  readonly peers: readonly DesignSyncPeer[];
  readonly onSetPeerSync: (environmentId: string, enabled: boolean) => void;
}) {
  const gt = useGT();
  const enabled = props.peers.filter((peer) => peer.enabled);
  const upToDate = enabled.filter((peer) => peer.status === "synced");
  const machines = upToDate.length + 1;
  // Counts only machines actually caught up; turned on but unreachable is not "synced".
  const label =
    enabled.length === 0
      ? gt`Local only`
      : enabled.some((peer) => peer.status === "syncing")
        ? gt({ context: "design board sync status" })`Catching up`
        : upToDate.length > 0
          ? gt`Synced across ${{ machines }} machines`
          : gt({ context: "design board sync status" })`Not connected`;
  const online = upToDate.length > 0 || enabled.some((peer) => peer.status === "syncing");
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button type="button" variant="ghost-muted" size="compact">
            {online ? <CloudIcon /> : <CloudOffIcon />}
            <span className="max-sm:hidden">{label}</span>
          </Button>
        }
      />
      <PopoverPopup align="end" className="w-72">
        <PopoverTitle>{gt`Sync this board`}</PopoverTitle>
        <p className="mt-1 text-xs text-pretty text-muted-foreground">
          {gt`Boards live in this machine's T3 Code data, not in the repository. Turn on sync to keep a copy on another machine that has the same repository.`}
        </p>
        {props.peers.length === 0 ? (
          <p className="mt-3 rounded-md bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
            {gt`No other connected machine has this repository.`}
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-1">
            {props.peers.map((peer) => (
              <li key={peer.environmentId} className="flex items-center gap-2 py-1 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{peer.label}</span>
                  {peer.enabled ? (
                    <span className="block text-2xs text-muted-foreground">
                      {peer.status === "synced"
                        ? gt({ context: "design board sync status" })`Up to date`
                        : peer.status === "syncing"
                          ? gt({ context: "design board sync status" })`Catching up`
                          : gt({ context: "design board sync status" })`Not connected`}
                    </span>
                  ) : null}
                </span>
                <Switch
                  aria-label={gt`Sync with ${{ machine: peer.label }}`}
                  checked={peer.enabled}
                  onCheckedChange={(checked) => props.onSetPeerSync(peer.environmentId, checked)}
                />
              </li>
            ))}
          </ul>
        )}
      </PopoverPopup>
    </Popover>
  );
}
