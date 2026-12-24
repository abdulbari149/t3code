import type {
  DesignEffect,
  DesignNode,
  DesignPage,
  DesignPaint,
  DesignStackLayout,
  DesignStroke,
} from "@t3tools/contracts/designBoard";
import { part, plural, select, useGT, useMessages } from "gt-react";
import {
  AlignCenterHorizontalIcon,
  AlignCenterVerticalIcon,
  AlignEndHorizontalIcon,
  AlignEndVerticalIcon,
  AlignHorizontalDistributeCenterIcon,
  AlignStartHorizontalIcon,
  AlignStartVerticalIcon,
  AlignVerticalDistributeCenterIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  BoldIcon,
  CaseLowerIcon,
  CaseSensitiveIcon,
  CaseUpperIcon,
  ArrowDownLeftIcon,
  ArrowDownRightIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ArrowUpLeftIcon,
  ArrowUpRightIcon,
  BoxSelectIcon,
  FrameIcon,
  GroupIcon,
  LayoutListIcon,
  PercentIcon,
  UngroupIcon,
  RotateCwIcon,
  SquareRoundCornerIcon,
  DownloadIcon,
  ItalicIcon,
  MinusIcon,
  ScanIcon,
  SquareDashedIcon,
  StrikethroughIcon,
  TextAlignCenterIcon,
  TextAlignEndIcon,
  TextAlignJustifyIcon,
  TextAlignStartIcon,
  UnderlineIcon,
  WrapTextIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { isMacPlatform } from "~/lib/utils";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { DesignSelectionAction } from "./DesignPanel";
import { NodeTypeIcon } from "./DesignRail";
import { designNodeLabel } from "./designNodeLabel";
import { DesignFontPicker } from "./DesignFontPicker";
import { fontsReadyForNodes } from "./engine";
import {
  ColorField,
  type EditPhase,
  FieldRow,
  InspectorSection,
  MIXED,
  type Mixed,
  ScrubField,
  shared,
} from "./inspectorFields";
import {
  type AlignEdge,
  type DesignNodeFields,
  type DesignNodeOf,
  hasRadius,
  type NodePatch,
  paintable,
} from "./designTypes";

type SectionId =
  | "box"
  | "stack"
  | "sizing"
  | "constraints"
  | "layer"
  | "fill"
  | "stroke"
  | "effects"
  | "text"
  | "shape"
  | "export";

const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
] as const;

const FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900] as const;
const DEFAULT_STACK: DesignStackLayout = {
  direction: "column",
  gap: 16,
  padding: [16, 16, 16, 16],
  justify: "start",
  align: "start",
};
const DASH_PRESETS = { solid: undefined, dashed: [8, 6], dotted: [1, 4] } as const;
type DashPreset = keyof typeof DASH_PRESETS;

function withoutSides(stroke: DesignStroke): DesignStroke {
  const { sides: _sides, ...rest } = stroke;
  return rest;
}

function withoutDash(stroke: DesignStroke): DesignStroke {
  const { dash: _dash, ...rest } = stroke;
  return rest;
}

function dashPresetOf(dash: ReadonlyArray<number> | undefined): DashPreset {
  if (!dash || dash.length === 0) return "solid";
  return dash[0]! <= 2 ? "dotted" : "dashed";
}

export interface DesignInspectorProps {
  readonly nodes: ReadonlyArray<DesignNode>;
  readonly page: DesignPage | null;
  /** The parent of a node, so stack sizing and constraints know their context. */
  readonly parentOf: (node: DesignNode) => DesignNode | null;
  readonly childCountOf: (node: DesignNode) => number;
  readonly readOnly: boolean;
  readonly onSelectionAction: (action: DesignSelectionAction) => void;
  readonly onPatch: (patch: NodePatch, phase: EditPhase) => void;
  readonly onPagePatch: (patch: Partial<Pick<DesignPage, "background">>, phase: EditPhase) => void;
  readonly onAlign: (edge: AlignEdge) => void;
  readonly onDistribute: (axis: "horizontal" | "vertical") => void;
  readonly onExport: (scale: 1 | 2 | 3) => void;
}

export function DesignInspector(props: DesignInspectorProps) {
  const gt = useGT();
  const messages = useMessages();
  const [collapsed, setCollapsed] = useState<ReadonlySet<SectionId>>(() => new Set());
  const [exportScale, setExportScale] = useState<1 | 2 | 3>(2);
  const { nodes } = props;
  const section = (id: SectionId) => ({
    expanded: !collapsed.has(id),
    onToggle: () => {
      const next = new Set(collapsed);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setCollapsed(next);
    },
  });
  const patch =
    (fields: DesignNodeFields | ((node: DesignNode) => DesignNodeFields | null)) =>
    (phase: EditPhase) =>
      props.onPatch(typeof fields === "function" ? fields : () => fields, phase);

  if (nodes.length === 0) {
    return (
      <InspectorShell label={props.page?.name ?? gt`Page`}>
        <InspectorSection title={gt`Page`} {...section("layer")}>
          <ColorField
            label={gt`Page background`}
            value={props.page?.background ?? "#f4f4f5"}
            onChange={(value, phase) => props.onPagePatch({ background: value }, phase)}
          />
        </InspectorSection>
        <p className="px-3 py-3 text-xs text-pretty text-muted-foreground">
          {gt`Select a layer to edit it. Select frames and press Build to hand them to the agent.`}
        </p>
      </InspectorShell>
    );
  }

  const count = nodes.length;
  const frames = nodes.filter((node): node is DesignNodeOf<"frame"> => node.type === "frame");
  const allFrames = frames.length === count;
  const texts = nodes.filter((node): node is DesignNodeOf<"text"> => node.type === "text");
  const allTexts = texts.length === count;
  const radiusNodes = nodes.filter(hasRadius);
  const parents = nodes.map((node) => props.parentOf(node));
  const inStack = parents.every(
    (parent) => parent?.type === "frame" && parent.layout !== undefined,
  );
  const inFreeFrame =
    !inStack && parents.every((parent) => parent?.type === "frame" && parent.layout === undefined);
  const paintNodes = nodes.filter(paintable);
  const allPaintable = paintNodes.length === count;
  const fills = shared(nodes, (node) => node.fills);
  const strokes = shared(nodes, (node) => node.strokes);
  const effects = shared(nodes, (node) => node.effects);
  const paths = nodes.filter((node): node is DesignNodeOf<"path"> => node.type === "path");
  const polygons = nodes.filter((node): node is DesignNodeOf<"polygon"> => node.type === "polygon");
  const images = nodes.filter((node): node is DesignNodeOf<"image"> => node.type === "image");

  return (
    <InspectorShell
      icon={count === 1 ? <NodeTypeIcon node={nodes[0]!} /> : undefined}
      label={
        count === 1
          ? designNodeLabel(nodes[0]!, messages)
          : gt`${plural({ count }, { one: part`${{ count }} layer`, other: part`${{ count }} layers` })}`
      }
    >
      <fieldset disabled={props.readOnly} className="contents">
        <ArrangeRow
          nodes={nodes}
          parentOf={props.parentOf}
          childCountOf={props.childCountOf}
          onAlign={props.onAlign}
          onDistribute={props.onDistribute}
          onSelectionAction={props.onSelectionAction}
        />

        <InspectorSection title={gt`Box`} {...section("box")}>
          <FieldRow>
            <ScrubField
              label="X"
              ariaLabel={gt`X position`}
              value={shared(nodes, (n) => n.x)}
              onChange={(x, phase) => patch({ x })(phase)}
            />
            <ScrubField
              label="Y"
              ariaLabel={gt`Y position`}
              value={shared(nodes, (n) => n.y)}
              onChange={(y, phase) => patch({ y })(phase)}
            />
            <ScrubField
              label="W"
              ariaLabel={gt`Width`}
              min={1}
              value={shared(nodes, (n) => n.w)}
              onChange={(w, phase) => patch({ w })(phase)}
            />
            <ScrubField
              label="H"
              ariaLabel={gt`Height`}
              min={1}
              value={shared(nodes, (n) => n.h)}
              onChange={(h, phase) => patch({ h })(phase)}
            />
            <ScrubField
              label={<RotateCwIcon className="size-3" aria-hidden />}
              ariaLabel={gt`Rotation`}
              suffix="°"
              min={-360}
              max={360}
              value={shared(nodes, (n) => n.rotation ?? 0)}
              onChange={(rotation, phase) => patch({ rotation })(phase)}
            />
            {radiusNodes.length === count ? (
              <RadiusFields nodes={radiusNodes} onPatch={props.onPatch} />
            ) : null}
          </FieldRow>
          {allFrames ? (
            <ToggleRow
              label={gt`Clip content`}
              pressed={shared(frames, (frame) => frame.clip === true) === true}
              onPressedChange={(clip) => patch({ clip })("commit")}
              icon={<ScanIcon />}
            />
          ) : null}
        </InspectorSection>

        {allFrames || (count === 1 && nodes[0]!.type === "group") ? (
          <StackSection
            frames={frames}
            section={section("stack")}
            onPatch={props.onPatch}
            onAdd={count === 1 ? () => props.onSelectionAction("stack") : undefined}
          />
        ) : null}

        {inStack ? (
          <InspectorSection title={gt`Sizing`} {...section("sizing")}>
            <FieldRow>
              <SizingSelect
                label={gt`Horizontal sizing`}
                value={shared(nodes, (n) => n.sizing?.h ?? "fixed")}
                onChange={(h) =>
                  patch((n) => ({ sizing: { h, v: n.sizing?.v ?? "fixed" } }))("commit")
                }
              />
              <SizingSelect
                label={gt`Vertical sizing`}
                value={shared(nodes, (n) => n.sizing?.v ?? "fixed")}
                onChange={(v) =>
                  patch((n) => ({ sizing: { h: n.sizing?.h ?? "fixed", v } }))("commit")
                }
              />
            </FieldRow>
            <ToggleRow
              label={gt`Ignore stack layout`}
              pressed={shared(nodes, (n) => n.absolute === true) === true}
              onPressedChange={(absolute) => patch({ absolute })("commit")}
              icon={<SquareDashedIcon />}
            />
          </InspectorSection>
        ) : null}

        {inFreeFrame || (inStack && shared(nodes, (n) => n.absolute === true) === true) ? (
          <InspectorSection title={gt`Constraints`} {...section("constraints")}>
            <FieldRow>
              <ConstraintSelect
                axis="h"
                value={shared(nodes, (n) => n.constraints?.h ?? "start")}
                onChange={(h) =>
                  patch((n) => ({ constraints: { h, v: n.constraints?.v ?? "start" } }))("commit")
                }
              />
              <ConstraintSelect
                axis="v"
                value={shared(nodes, (n) => n.constraints?.v ?? "start")}
                onChange={(v) =>
                  patch((n) => ({ constraints: { h: n.constraints?.h ?? "start", v } }))("commit")
                }
              />
            </FieldRow>
          </InspectorSection>
        ) : null}

        <InspectorSection title={gt`Appearance`} {...section("layer")}>
          <FieldRow>
            <ScrubField
              label={gt({ context: "abbreviation of opacity, one or two letters" })`Op`}
              ariaLabel={gt`Layer opacity`}
              suffix="%"
              min={0}
              max={100}
              value={(() => {
                const opacity = shared(nodes, (n) => n.opacity ?? 1);
                return opacity === MIXED ? MIXED : Math.round(opacity * 100);
              })()}
              onChange={(percent, phase) => patch({ opacity: percent / 100 })(phase)}
            />
            <InspectorSelect
              label={gt`Blend mode`}
              value={shared(nodes, (n) => n.blendMode ?? "normal")}
              options={BLEND_MODES.map((mode) => ({
                value: mode,
                label: blendModeLabel(mode, gt),
              }))}
              onChange={(blendMode) => patch({ blendMode })("commit")}
            />
          </FieldRow>
        </InspectorSection>

        {allTexts ? (
          <TextSection texts={texts} section={section("text")} onPatch={props.onPatch} />
        ) : null}

        {polygons.length === count || paths.length === count || images.length === count ? (
          <InspectorSection title={gt`Shape`} {...section("shape")}>
            {polygons.length === count ? (
              <FieldRow>
                <ScrubField
                  label={gt({ context: "abbreviation of sides of a polygon" })`Sd`}
                  ariaLabel={gt`Sides`}
                  min={3}
                  max={60}
                  value={shared(polygons, (p) => p.sides)}
                  onChange={(sides, phase) => patch({ sides })(phase)}
                />
                <ScrubField
                  label={gt({ context: "abbreviation of star inner radius ratio" })`In`}
                  ariaLabel={gt`Star inner radius`}
                  suffix="%"
                  min={0}
                  max={100}
                  value={(() => {
                    const ratio = shared(polygons, (p) => p.innerRatio);
                    return ratio === MIXED ? MIXED : Math.round((ratio ?? 1) * 100);
                  })()}
                  onChange={(percent, phase) =>
                    patch(
                      percent >= 100 ? { innerRatio: undefined } : { innerRatio: percent / 100 },
                    )(phase)
                  }
                />
              </FieldRow>
            ) : null}
            {paths.length === count ? (
              <FieldRow>
                <CapSelect
                  label={gt`Start`}
                  value={shared(paths, (p) => p.startCap ?? "none")}
                  onChange={(startCap) => patch({ startCap })("commit")}
                />
                <CapSelect
                  label={gt`End`}
                  value={shared(paths, (p) => p.endCap ?? "none")}
                  onChange={(endCap) => patch({ endCap })("commit")}
                />
              </FieldRow>
            ) : null}
            {images.length === count ? (
              <InspectorSelect
                label={gt`Image fit`}
                value={shared(images, (image) => image.fit ?? "fill")}
                options={[
                  { value: "fill", label: gt({ context: "image scaling mode" })`Fill` },
                  { value: "fit", label: gt({ context: "image scaling mode" })`Fit` },
                  { value: "crop", label: gt({ context: "image scaling mode" })`Crop` },
                ]}
                onChange={(fit) => patch({ fit })("commit")}
              />
            ) : null}
          </InspectorSection>
        ) : null}

        {allPaintable ? (
          <PaintListSection
            title={gt`Fill`}
            addLabel={gt`Add fill`}
            section={section("fill")}
            paints={fills}
            onChange={(next, phase) => patch({ fills: next })(phase)}
          />
        ) : null}

        {nodes.every((node) => node.type !== "group") ? (
          <StrokeListSection
            section={section("stroke")}
            strokes={strokes}
            boxes={nodes.every((node) => node.type !== "path" && node.type !== "text")}
            onChange={(next, phase) => patch({ strokes: next })(phase)}
          />
        ) : null}

        <EffectListSection
          section={section("effects")}
          effects={effects}
          onChange={(next, phase) => patch({ effects: next })(phase)}
        />

        <InspectorSection title={gt`Export`} {...section("export")}>
          <div className="flex items-center gap-1.5">
            <ToggleGroup
              aria-label={gt`Export scale`}
              value={[String(exportScale)]}
              onValueChange={(value) => {
                const next = Number(value[0]);
                if (next === 1 || next === 2 || next === 3) setExportScale(next);
              }}
            >
              {([1, 2, 3] as const).map((scale) => (
                <Toggle key={scale} value={String(scale)} aria-label={gt`${{ scale }}× scale`}>
                  {scale}×
                </Toggle>
              ))}
            </ToggleGroup>
            <Button
              type="button"
              size="compact"
              variant="outline"
              className="ms-auto"
              onClick={() => props.onExport(exportScale)}
            >
              <DownloadIcon />
              {gt({ context: "button: export the selection as an image" })`PNG`}
            </Button>
          </div>
        </InspectorSection>
      </fieldset>
    </InspectorShell>
  );
}

function InspectorShell(props: {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <aside
      aria-label={gt`Design properties`}
      className="flex w-64 min-w-0 shrink-0 flex-col overflow-x-hidden overflow-y-auto border-s border-border/60 bg-background"
    >
      <div className="sticky top-0 z-10 flex h-9 shrink-0 items-center gap-1.5 border-b border-border/60 bg-background px-3">
        {props.icon}
        <span className="min-w-0 truncate text-xs font-medium">{props.label}</span>
      </div>
      {props.children}
    </aside>
  );
}

function IconAction(props: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  // aria-disabled keeps pointer events, so the tooltip can still say why it is unavailable.
  return (
    <SharedTooltipTrigger
      label={props.label}
      disabled={false}
      render={
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={props.label}
          aria-disabled={props.disabled || undefined}
          onClick={() => {
            if (!props.disabled) props.onPress();
          }}
        >
          {props.children}
        </Button>
      }
    />
  );
}

function ArrangeRow(props: {
  readonly nodes: ReadonlyArray<DesignNode>;
  readonly parentOf: (node: DesignNode) => DesignNode | null;
  readonly childCountOf: (node: DesignNode) => number;
  readonly onAlign: (edge: AlignEdge) => void;
  readonly onDistribute: (axis: "horizontal" | "vertical") => void;
  readonly onSelectionAction: (action: DesignSelectionAction) => void;
}) {
  const gt = useGT();
  const mod = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl+";
  const { nodes } = props;
  const single = nodes.length === 1 ? nodes[0]! : null;
  // One group aligns its contents; one layer aligns to its parent; several align to each other.
  const target =
    single === null
      ? "selection"
      : single.type === "group"
        ? "group"
        : props.parentOf(single) === null
          ? "none"
          : "parent";
  const alignLabel = (action: string) =>
    target === "selection"
      ? gt`${{ action }} (to selection)`
      : target === "group"
        ? gt`${{ action }} (contents of group)`
        : target === "parent"
          ? gt`${{ action }} (to parent frame)`
          : gt`Select 2+ layers, or put this inside a frame, to align`;
  const canDistribute =
    nodes.length >= 3 || (single?.type === "group" && props.childCountOf(single) >= 3);
  const distributeLabel = (action: string) =>
    canDistribute ? action : gt`Select 3+ layers to distribute`;
  const align = (edge: AlignEdge, label: string, icon: ReactNode) => (
    <IconAction
      key={edge}
      label={alignLabel(label)}
      disabled={target === "none"}
      onPress={() => props.onAlign(edge)}
    >
      {icon}
    </IconAction>
  );
  const hasContainer = nodes.some((node) => node.type === "group" || node.type === "frame");
  const canStack =
    nodes.length >= 2 ||
    single?.type === "group" ||
    (single?.type === "frame" && single.layout === undefined);
  const actions: Array<{
    action: DesignSelectionAction;
    label: string;
    shortcut: string;
    icon: ReactNode;
  }> = [
    ...(nodes.length >= 2
      ? [{ action: "group" as const, label: gt`Group`, shortcut: `${mod}G`, icon: <GroupIcon /> }]
      : []),
    ...(hasContainer
      ? [
          {
            action: "ungroup" as const,
            label: gt`Ungroup`,
            shortcut: `${mod}⇧G`,
            icon: <UngroupIcon />,
          },
        ]
      : []),
    {
      action: "frame",
      label: gt`Frame selection`,
      shortcut: `${mod}⌥G`,
      icon: <FrameIcon />,
    },
    ...(canStack
      ? [
          {
            action: "stack" as const,
            label: gt`Stack layout`,
            shortcut: "⇧A",
            icon: <LayoutListIcon />,
          },
        ]
      : []),
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-border/60 px-2 py-1">
      <div role="group" aria-label={gt`Align`} className="flex items-center">
        {align("left", gt`Align left`, <AlignStartVerticalIcon />)}
        {align("center", gt`Align horizontal centers`, <AlignCenterVerticalIcon />)}
        {align("right", gt`Align right`, <AlignEndVerticalIcon />)}
        {align("top", gt`Align top`, <AlignStartHorizontalIcon />)}
        {align("middle", gt`Align vertical centers`, <AlignCenterHorizontalIcon />)}
        {align("bottom", gt`Align bottom`, <AlignEndHorizontalIcon />)}
      </div>
      <span aria-hidden className="h-4 w-px bg-border" />
      <div role="group" aria-label={gt`Distribute`} className="flex items-center">
        <IconAction
          label={distributeLabel(gt`Distribute horizontally`)}
          disabled={!canDistribute}
          onPress={() => props.onDistribute("horizontal")}
        >
          <AlignHorizontalDistributeCenterIcon />
        </IconAction>
        <IconAction
          label={distributeLabel(gt`Distribute vertically`)}
          disabled={!canDistribute}
          onPress={() => props.onDistribute("vertical")}
        >
          <AlignVerticalDistributeCenterIcon />
        </IconAction>
      </div>
      <span aria-hidden className="h-4 w-px bg-border" />
      <div role="group" aria-label={gt`Selection`} className="flex items-center">
        {actions.map((entry) => (
          <IconAction
            key={entry.action}
            label={`${entry.label} (${entry.shortcut})`}
            onPress={() => props.onSelectionAction(entry.action)}
          >
            {entry.icon}
          </IconAction>
        ))}
      </div>
    </div>
  );
}

function ToggleRow(props: {
  readonly label: string;
  readonly pressed: boolean;
  readonly onPressedChange: (pressed: boolean) => void;
  readonly icon: ReactNode;
}) {
  return (
    <Toggle
      variant="ghost"
      size="compact"
      pressed={props.pressed}
      onPressedChange={props.onPressedChange}
    >
      {props.icon}
      {props.label}
    </Toggle>
  );
}

function InspectorSelect<Value extends string>(props: {
  readonly label: string;
  readonly value: Mixed<Value>;
  readonly options: ReadonlyArray<{ readonly value: Value; readonly label: string }>;
  readonly onChange: (value: Value) => void;
}) {
  const gt = useGT();
  const current = props.value === MIXED ? null : props.value;
  return (
    <Select
      value={current}
      onValueChange={(value) => {
        if (value !== null) props.onChange(value as Value);
      }}
    >
      <SelectTrigger aria-label={props.label} size="xs" className="min-w-0">
        <SelectValue>
          {current === null
            ? gt({ context: "several selected values differ" })`Mixed`
            : (props.options.find((option) => option.value === current)?.label ?? current)}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {props.options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function blendModeLabel(mode: (typeof BLEND_MODES)[number], gt: ReturnType<typeof useGT>): string {
  switch (mode) {
    case "normal":
      return gt({ context: "blend mode" })`Normal`;
    case "multiply":
      return gt({ context: "blend mode" })`Multiply`;
    case "screen":
      return gt({ context: "blend mode" })`Screen`;
    case "overlay":
      return gt({ context: "blend mode" })`Overlay`;
    case "darken":
      return gt({ context: "blend mode" })`Darken`;
    case "lighten":
      return gt({ context: "blend mode" })`Lighten`;
    case "color-dodge":
      return gt({ context: "blend mode" })`Color dodge`;
    case "color-burn":
      return gt({ context: "blend mode" })`Color burn`;
    case "hard-light":
      return gt({ context: "blend mode" })`Hard light`;
    case "soft-light":
      return gt({ context: "blend mode" })`Soft light`;
    case "difference":
      return gt({ context: "blend mode" })`Difference`;
    case "exclusion":
      return gt({ context: "blend mode" })`Exclusion`;
    case "hue":
      return gt({ context: "blend mode" })`Hue`;
    case "saturation":
      return gt({ context: "blend mode" })`Saturation`;
    case "color":
      return gt({ context: "blend mode" })`Color`;
    case "luminosity":
      return gt({ context: "blend mode" })`Luminosity`;
  }
}

type RadiusNode = DesignNodeOf<"frame" | "rect">;

const uniformRadius = (node: RadiusNode): number | null =>
  typeof node.radius === "number" || node.radius === undefined
    ? (node.radius ?? 0)
    : node.radius.every((value) => value === (node.radius as ReadonlyArray<number>)[0])
      ? node.radius[0]!
      : null;

/** The uniform radius, a toggle for per-corner values, and those four fields when open. */
function RadiusFields(props: {
  readonly nodes: ReadonlyArray<RadiusNode>;
  readonly onPatch: (patch: NodePatch, phase: EditPhase) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(() => props.nodes.some((node) => Array.isArray(node.radius)));
  const value = shared(props.nodes, uniformRadius);
  const corners = [
    gt`Top left radius`,
    gt`Top right radius`,
    gt`Bottom right radius`,
    gt`Bottom left radius`,
  ];
  const cornerOf = (node: RadiusNode, index: number) =>
    Array.isArray(node.radius) ? node.radius[index]! : ((node.radius as number | undefined) ?? 0);
  return (
    <>
      <div className="flex min-w-0 items-center gap-0.5">
        <div className="min-w-0 flex-1">
          <ScrubField
            label={<SquareRoundCornerIcon className="size-3" aria-hidden />}
            ariaLabel={gt`Corner radius`}
            min={0}
            value={value === null ? MIXED : value}
            onChange={(radius, phase) => props.onPatch(() => ({ radius }), phase)}
          />
        </div>
        <SharedTooltipTrigger
          label={gt`Edit each corner`}
          render={
            <Toggle
              variant="ghost"
              size="xs"
              aria-label={gt`Edit each corner`}
              pressed={open}
              onPressedChange={setOpen}
            >
              <BoxSelectIcon />
            </Toggle>
          }
        />
      </div>
      {open ? (
        <div className="col-span-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-1.5">
          {corners.map((label, index) => (
            <ScrubField
              key={label}
              label={CORNER_ICONS[index]}
              ariaLabel={label}
              min={0}
              value={shared(props.nodes, (node) => cornerOf(node, index))}
              onChange={(next, phase) =>
                props.onPatch((node) => {
                  if (!(node.type === "frame" || node.type === "rect")) return null;
                  const radius = [0, 1, 2, 3].map((corner) =>
                    corner === index ? next : cornerOf(node, corner),
                  ) as [number, number, number, number];
                  return { radius };
                }, phase)
              }
            />
          ))}
        </div>
      ) : null}
    </>
  );
}

function StackSection(props: {
  readonly frames: ReadonlyArray<DesignNodeOf<"frame">>;
  readonly section: { expanded: boolean; onToggle: () => void };
  readonly onPatch: (patch: NodePatch, phase: EditPhase) => void;
  readonly onAdd: (() => void) | undefined;
}) {
  const gt = useGT();
  const layouts = props.frames.map((frame) => frame.layout);
  const enabled = layouts.length > 0 && layouts.every((layout) => layout !== undefined);
  const update = (change: (layout: DesignStackLayout) => DesignStackLayout, phase: EditPhase) =>
    props.onPatch(
      (node) => (node.type === "frame" ? { layout: change(node.layout ?? DEFAULT_STACK) } : null),
      phase,
    );
  const layoutList = layouts.filter((layout): layout is DesignStackLayout => layout !== undefined);
  return (
    <InspectorSection
      title={gt`Stack layout`}
      {...props.section}
      onAdd={enabled ? undefined : (props.onAdd ?? (() => update((layout) => layout, "commit")))}
      addLabel={gt`Add stack layout`}
    >
      {enabled ? (
        <>
          <div className="flex items-center gap-1.5">
            <ToggleGroup
              aria-label={gt`Stack direction`}
              value={(() => {
                const direction = shared(layoutList, (layout) => layout.direction);
                return direction === MIXED ? [] : [direction];
              })()}
              onValueChange={(value) => {
                const direction = value[0];
                if (direction === "row" || direction === "column") {
                  update((layout) => ({ ...layout, direction }), "commit");
                }
              }}
            >
              <Toggle value="row" aria-label={gt`Row`}>
                <ArrowRightIcon />
              </Toggle>
              <Toggle value="column" aria-label={gt`Column`}>
                <ArrowDownIcon />
              </Toggle>
            </ToggleGroup>
            <SharedTooltipTrigger
              label={gt`Wrap`}
              render={
                <Toggle
                  variant="ghost"
                  size="xs"
                  aria-label={gt`Wrap`}
                  pressed={shared(layoutList, (layout) => layout.wrap === true) === true}
                  onPressedChange={(wrap) => update((layout) => ({ ...layout, wrap }), "commit")}
                >
                  <WrapTextIcon />
                </Toggle>
              }
            />
            <div className="ms-auto">
              <IconAction
                label={gt`Remove stack layout`}
                onPress={() =>
                  props.onPatch(
                    (node) => (node.type === "frame" ? { layout: undefined } : null),
                    "commit",
                  )
                }
              >
                <MinusIcon />
              </IconAction>
            </div>
          </div>
          <FieldRow>
            <ScrubField
              label={gt({ context: "abbreviation of gap between stacked items" })`Gap`}
              ariaLabel={gt`Gap`}
              min={0}
              value={shared(layoutList, (layout) => layout.gap)}
              onChange={(gap, phase) => update((layout) => ({ ...layout, gap }), phase)}
            />
            <AlignGrid
              layouts={layoutList}
              onChange={(justify, align) =>
                update((layout) => ({ ...layout, justify, align }), "commit")
              }
            />
          </FieldRow>
          <FieldRow>
            {[gt`Top padding`, gt`Right padding`, gt`Bottom padding`, gt`Left padding`].map(
              (label, index) => (
                <ScrubField
                  key={label}
                  label={SIDE_ICONS[index]}
                  ariaLabel={label}
                  min={0}
                  value={shared(layoutList, (layout) => layout.padding[index]!)}
                  onChange={(value, phase) =>
                    update(
                      (layout) => ({
                        ...layout,
                        padding: layout.padding.map((side, sideIndex) =>
                          sideIndex === index ? value : side,
                        ) as unknown as DesignStackLayout["padding"],
                      }),
                      phase,
                    )
                  }
                />
              ),
            )}
          </FieldRow>
          <InspectorSelect
            label={gt`Distribution`}
            value={shared(layoutList, (layout) =>
              layout.justify === "space-between" ? "space-between" : "packed",
            )}
            options={[
              { value: "packed", label: gt`Packed` },
              { value: "space-between", label: gt`Space between` },
            ]}
            onChange={(value) =>
              update(
                (layout) => ({
                  ...layout,
                  justify: value === "space-between" ? "space-between" : "start",
                }),
                "commit",
              )
            }
          />
        </>
      ) : (
        <p className="text-xs text-pretty text-muted-foreground">
          {gt`Stack children in a row or column with even gaps and padding.`}
        </p>
      )}
    </InspectorSection>
  );
}

const AXIS_VALUES = ["start", "center", "end"] as const;
const CORNER_ICONS = [
  <ArrowUpLeftIcon key="tl" className="size-3" aria-hidden />,
  <ArrowUpRightIcon key="tr" className="size-3" aria-hidden />,
  <ArrowDownRightIcon key="br" className="size-3" aria-hidden />,
  <ArrowDownLeftIcon key="bl" className="size-3" aria-hidden />,
];
const SIDE_ICONS = [
  <ArrowUpIcon key="t" className="size-3" aria-hidden />,
  <ArrowRightIcon key="r" className="size-3" aria-hidden />,
  <ArrowDownIcon key="b" className="size-3" aria-hidden />,
  <ArrowLeftIcon key="l" className="size-3" aria-hidden />,
];

/** 3×3 picker: columns set the main axis position, rows the cross axis (or the other way for rows). */
function AlignGrid(props: {
  readonly layouts: ReadonlyArray<DesignStackLayout>;
  readonly onChange: (
    justify: DesignStackLayout["justify"],
    align: DesignStackLayout["align"],
  ) => void;
}) {
  const gt = useGT();
  const layout = props.layouts.length === 1 ? props.layouts[0]! : null;
  const row = layout?.direction === "row";
  return (
    <div
      role="group"
      aria-label={gt`Stack alignment`}
      className="grid grid-cols-3 grid-rows-3 gap-px rounded-md border border-input bg-background p-0.5"
    >
      {AXIS_VALUES.flatMap((vertical) =>
        AXIS_VALUES.map((horizontal) => {
          const justify = row ? horizontal : vertical;
          const align = row ? vertical : horizontal;
          const active = layout !== null && layout.justify === justify && layout.align === align;
          return (
            <button
              key={`${vertical}-${horizontal}`}
              type="button"
              aria-label={gt`${select({ vertical }, { start: "Top", center: "Middle", other: "Bottom" })} ${select({ horizontal }, { start: "left", center: "center", other: "right" })}`}
              aria-pressed={active}
              className="flex h-2.5 cursor-pointer items-center justify-center rounded-xs outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={() => props.onChange(justify, align)}
            >
              <span
                aria-hidden
                className={
                  active
                    ? "size-1.5 rounded-full bg-primary"
                    : "size-1 rounded-full bg-muted-foreground/40"
                }
              />
            </button>
          );
        }),
      )}
    </div>
  );
}

function SizingSelect(props: {
  readonly label: string;
  readonly value: Mixed<"fixed" | "hug" | "fill">;
  readonly onChange: (value: "fixed" | "hug" | "fill") => void;
}) {
  const gt = useGT();
  return (
    <InspectorSelect
      label={props.label}
      value={props.value}
      options={[
        { value: "fixed", label: gt({ context: "layer sizing" })`Fixed` },
        { value: "hug", label: gt({ context: "layer sizing: shrink to content" })`Hug` },
        { value: "fill", label: gt({ context: "layer sizing: take remaining space" })`Fill` },
      ]}
      onChange={props.onChange}
    />
  );
}

type ConstraintValue = "start" | "end" | "center" | "stretch" | "scale";

function ConstraintSelect(props: {
  readonly axis: "h" | "v";
  readonly value: Mixed<ConstraintValue>;
  readonly onChange: (value: ConstraintValue) => void;
}) {
  const gt = useGT();
  const horizontal = props.axis === "h";
  return (
    <InspectorSelect
      label={horizontal ? gt`Horizontal constraint` : gt`Vertical constraint`}
      value={props.value}
      options={[
        { value: "start", label: horizontal ? gt`Left` : gt`Top` },
        { value: "end", label: horizontal ? gt`Right` : gt`Bottom` },
        { value: "center", label: gt({ context: "layout constraint" })`Center` },
        { value: "stretch", label: horizontal ? gt`Left and right` : gt`Top and bottom` },
        { value: "scale", label: gt({ context: "layout constraint" })`Scale` },
      ]}
      onChange={props.onChange}
    />
  );
}

function CapSelect(props: {
  readonly label: string;
  readonly value: Mixed<"none" | "arrow" | "circle">;
  readonly onChange: (value: "none" | "arrow" | "circle") => void;
}) {
  const gt = useGT();
  return (
    <InspectorSelect
      label={gt`${{ label: props.label }} cap`}
      value={props.value}
      options={[
        { value: "none", label: gt`${{ label: props.label }}: none` },
        { value: "arrow", label: gt`${{ label: props.label }}: arrow` },
        { value: "circle", label: gt`${{ label: props.label }}: dot` },
      ]}
      onChange={props.onChange}
    />
  );
}

function TextSection(props: {
  readonly texts: ReadonlyArray<DesignNodeOf<"text">>;
  readonly section: { expanded: boolean; onToggle: () => void };
  readonly onPatch: (patch: NodePatch, phase: EditPhase) => void;
}) {
  const gt = useGT();
  const { texts } = props;
  const font = (
    change: (font: DesignNodeOf<"text">["font"]) => Partial<DesignNodeOf<"text">["font"]>,
    phase: EditPhase,
  ) =>
    props.onPatch(
      (node) => (node.type === "text" ? { font: { ...node.font, ...change(node.font) } } : null),
      phase,
    );
  const fontOnceLoaded = (
    change: (font: DesignNodeOf<"text">["font"]) => Partial<DesignNodeOf<"text">["font"]>,
  ) =>
    void fontsReadyForNodes(
      texts.map((text) => ({ ...text, font: { ...text.font, ...change(text.font) } })),
    ).then(() => font(change, "commit"));
  const set = (fields: DesignNodeFields) => props.onPatch(() => fields, "commit");
  const family = shared(texts, (text) => text.font.family);
  const align = shared(texts, (text) => text.align ?? "left");
  const verticalAlign = shared(texts, (text) => text.verticalAlign ?? "top");
  const decoration = shared(texts, (text) => text.font.decoration ?? "none");
  const transform = shared(texts, (text) => text.font.transform ?? "none");
  const autoSize = shared(texts, (text) => text.autoSize ?? "height");
  const lineHeight = shared(texts, (text) => text.font.lineHeight ?? 1.375);
  return (
    <InspectorSection title={gt`Text`} {...props.section}>
      <DesignFontPicker
        value={family === MIXED ? null : family}
        onChange={(next) => fontOnceLoaded(() => ({ family: next }))}
      />
      <FieldRow>
        <InspectorSelect
          label={gt`Font weight`}
          value={(() => {
            const weight = shared(texts, (text) => String(text.font.weight));
            return weight;
          })()}
          options={FONT_WEIGHTS.map((weight) => ({ value: String(weight), label: String(weight) }))}
          onChange={(weight) => fontOnceLoaded(() => ({ weight: Number(weight) }))}
        />
        <ScrubField
          label={gt({ context: "abbreviation of font size" })`Sz`}
          ariaLabel={gt`Font size`}
          min={1}
          max={1000}
          value={shared(texts, (text) => text.font.size)}
          onChange={(size, phase) => font(() => ({ size }), phase)}
        />
        <ScrubField
          label={gt({ context: "abbreviation of line height" })`LH`}
          ariaLabel={gt`Line height`}
          step={0.05}
          precision={2}
          min={0.5}
          max={4}
          value={lineHeight}
          onChange={(value, phase) => font(() => ({ lineHeight: value }), phase)}
        />
        <ScrubField
          label={gt({ context: "abbreviation of letter spacing" })`LS`}
          ariaLabel={gt`Letter spacing`}
          step={0.1}
          precision={1}
          value={shared(texts, (text) => text.font.letterSpacing ?? 0)}
          onChange={(letterSpacing, phase) => font(() => ({ letterSpacing }), phase)}
        />
      </FieldRow>
      <div className="flex flex-wrap items-center gap-1">
        <ToggleGroup
          aria-label={gt`Text alignment`}
          value={align === MIXED ? [] : [align]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "left" || next === "center" || next === "right" || next === "justify") {
              set({ align: next });
            }
          }}
        >
          <Toggle value="left" aria-label={gt`Align text left`}>
            <TextAlignStartIcon />
          </Toggle>
          <Toggle value="center" aria-label={gt`Center text`}>
            <TextAlignCenterIcon />
          </Toggle>
          <Toggle value="right" aria-label={gt`Align text right`}>
            <TextAlignEndIcon />
          </Toggle>
          <Toggle value="justify" aria-label={gt`Justify text`}>
            <TextAlignJustifyIcon />
          </Toggle>
        </ToggleGroup>
        <ToggleGroup
          aria-label={gt`Vertical text alignment`}
          value={verticalAlign === MIXED ? [] : [verticalAlign]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "top" || next === "middle" || next === "bottom")
              set({ verticalAlign: next });
          }}
        >
          <Toggle value="top" aria-label={gt`Align text to top`}>
            <AlignStartHorizontalIcon />
          </Toggle>
          <Toggle value="middle" aria-label={gt`Align text to middle`}>
            <AlignCenterHorizontalIcon />
          </Toggle>
          <Toggle value="bottom" aria-label={gt`Align text to bottom`}>
            <AlignEndHorizontalIcon />
          </Toggle>
        </ToggleGroup>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <ToggleGroup
          aria-label={gt`Text style`}
          multiple
          value={[
            ...(shared(texts, (text) => text.font.weight >= 600) === true ? ["bold"] : []),
            ...(shared(texts, (text) => text.font.italic === true) === true ? ["italic"] : []),
            ...(decoration === "underline" ? ["underline"] : []),
            ...(decoration === "strikethrough" ? ["strikethrough"] : []),
          ]}
          onValueChange={(value) => {
            const bold = value.includes("bold");
            const nextDecoration =
              value.includes("strikethrough") && decoration !== "strikethrough"
                ? "strikethrough"
                : value.includes("underline") && decoration !== "underline"
                  ? "underline"
                  : value.includes("underline")
                    ? "underline"
                    : value.includes("strikethrough")
                      ? "strikethrough"
                      : "none";
            fontOnceLoaded((current) => ({
              weight: bold
                ? Math.max(current.weight, 700)
                : current.weight >= 600
                  ? 400
                  : current.weight,
              italic: value.includes("italic"),
              decoration: nextDecoration,
            }));
          }}
        >
          <Toggle value="bold" aria-label={gt`Bold`}>
            <BoldIcon />
          </Toggle>
          <Toggle value="italic" aria-label={gt`Italic`}>
            <ItalicIcon />
          </Toggle>
          <Toggle value="underline" aria-label={gt`Underline`}>
            <UnderlineIcon />
          </Toggle>
          <Toggle value="strikethrough" aria-label={gt`Strikethrough`}>
            <StrikethroughIcon />
          </Toggle>
        </ToggleGroup>
        <ToggleGroup
          aria-label={gt`Letter case`}
          value={transform === MIXED || transform === "none" ? [] : [transform]}
          onValueChange={(value) => {
            const next = value[0];
            font(
              () => ({
                transform:
                  next === "uppercase" || next === "lowercase" || next === "capitalize"
                    ? next
                    : "none",
              }),
              "commit",
            );
          }}
        >
          <Toggle value="uppercase" aria-label={gt`Uppercase`}>
            <CaseUpperIcon />
          </Toggle>
          <Toggle value="lowercase" aria-label={gt`Lowercase`}>
            <CaseLowerIcon />
          </Toggle>
          <Toggle value="capitalize" aria-label={gt`Capitalize words`}>
            <CaseSensitiveIcon />
          </Toggle>
        </ToggleGroup>
      </div>
      <InspectorSelect
        label={gt`Text box sizing`}
        value={autoSize}
        options={[
          { value: "width", label: gt`Grow to fit text` },
          { value: "height", label: gt`Fixed width, grow down` },
          { value: "fixed", label: gt`Fixed size` },
        ]}
        onChange={(next) => set({ autoSize: next })}
      />
    </InspectorSection>
  );
}

function defaultPaint(type: DesignPaint["type"]): DesignPaint {
  switch (type) {
    case "solid":
      return { type: "solid", color: "#d4d4d8" };
    case "linear":
    case "radial":
      return {
        type,
        angle: 180,
        stops: [
          { at: 0, color: "#ffffff" },
          { at: 1, color: "#18181b" },
        ],
      };
    case "image":
      return { type: "image", assetId: "", fit: "fill" };
  }
}

function PaintListSection(props: {
  readonly title: string;
  readonly addLabel: string;
  readonly section: { expanded: boolean; onToggle: () => void };
  readonly paints: Mixed<ReadonlyArray<DesignPaint> | undefined>;
  readonly onChange: (paints: DesignPaint[], phase: EditPhase) => void;
}) {
  const gt = useGT();
  const paints = props.paints === MIXED ? null : (props.paints ?? []);
  return (
    <InspectorSection
      title={props.title}
      {...props.section}
      addLabel={props.addLabel}
      onAdd={() => props.onChange([...(paints ?? []), defaultPaint("solid")], "commit")}
    >
      {paints === null ? (
        <MixedList onReset={() => props.onChange([], "commit")} />
      ) : paints.length === 0 ? null : (
        paints.map((paint, index) => (
          <PaintRow
            // oxlint-disable-next-line react/no-array-index-key -- paints have no ids; position is their identity
            key={index}
            paint={paint}
            label={gt`${{ title: props.title }} ${{ index: index + 1 }}`}
            onChange={(next, phase) =>
              props.onChange(
                paints.map((entry, entryIndex) => (entryIndex === index ? next : entry)),
                phase,
              )
            }
            onRemove={() =>
              props.onChange(
                paints.filter((_, entryIndex) => entryIndex !== index),
                "commit",
              )
            }
          />
        ))
      )}
    </InspectorSection>
  );
}

function MixedList(props: { readonly onReset: () => void }) {
  const gt = useGT();
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>{gt`Selected layers differ.`}</span>
      <Button type="button" size="compact" variant="ghost-muted" onClick={props.onReset}>
        {gt`Clear all`}
      </Button>
    </div>
  );
}

function PaintRow(props: {
  readonly paint: DesignPaint;
  readonly label: string;
  readonly onChange: (paint: DesignPaint, phase: EditPhase) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { paint } = props;
  const remove = (
    <IconAction label={gt`Remove ${{ label: props.label }}`} onPress={props.onRemove}>
      <MinusIcon />
    </IconAction>
  );
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <div className="w-24 shrink-0">
          <InspectorSelect
            label={gt`${{ label: props.label }} type`}
            value={paint.type}
            options={[
              { value: "solid", label: gt({ context: "paint type" })`Solid` },
              { value: "linear", label: gt({ context: "paint type" })`Linear` },
              { value: "radial", label: gt({ context: "paint type" })`Radial` },
              { value: "image", label: gt({ context: "paint type" })`Image` },
            ]}
            onChange={(type) => {
              if (type === paint.type) return;
              const color = paint.type === "solid" ? paint.color : null;
              const next = defaultPaint(type);
              props.onChange(
                next.type === "solid" && color
                  ? next
                  : next.type === "linear" || next.type === "radial"
                    ? color
                      ? { ...next, stops: [{ at: 0, color }, next.stops[1]!] }
                      : next
                    : next,
                "commit",
              );
            }}
          />
        </div>
        <div className="min-w-0 flex-1">
          {paint.type === "solid" ? (
            <ColorField
              label={props.label}
              value={paint.color}
              onChange={(color, phase) => props.onChange({ ...paint, color }, phase)}
            />
          ) : paint.type === "image" ? (
            <span className="block truncate text-xs text-muted-foreground">
              {paint.assetId ? gt`Image fill` : gt`Drop an image on the layer`}
            </span>
          ) : (
            <ScrubField
              label={<RotateCwIcon className="size-3" aria-hidden />}
              ariaLabel={gt`${{ label: props.label }} angle`}
              suffix="°"
              value={paint.angle ?? 180}
              onChange={(angle, phase) => props.onChange({ ...paint, angle }, phase)}
            />
          )}
        </div>
        {remove}
      </div>
      {paint.type === "linear" || paint.type === "radial"
        ? paint.stops.map((stop, index) => (
            <div
              // oxlint-disable-next-line react/no-array-index-key -- gradient stops have no ids
              key={index}
              className="flex items-center gap-1 ps-4"
            >
              <div className="w-16 shrink-0">
                <ScrubField
                  label={<PercentIcon className="size-3" aria-hidden />}
                  ariaLabel={gt`Stop ${{ index: index + 1 }} position`}
                  suffix="%"
                  min={0}
                  max={100}
                  value={Math.round(stop.at * 100)}
                  onChange={(percent, phase) =>
                    props.onChange(
                      {
                        ...paint,
                        stops: paint.stops.map((entry, entryIndex) =>
                          entryIndex === index ? { ...entry, at: percent / 100 } : entry,
                        ),
                      },
                      phase,
                    )
                  }
                />
              </div>
              <div className="min-w-0 flex-1">
                <ColorField
                  label={gt`Stop ${{ index: index + 1 }} color`}
                  value={stop.color}
                  onChange={(color, phase) =>
                    props.onChange(
                      {
                        ...paint,
                        stops: paint.stops.map((entry, entryIndex) =>
                          entryIndex === index ? { ...entry, color } : entry,
                        ),
                      },
                      phase,
                    )
                  }
                />
              </div>
            </div>
          ))
        : null}
    </div>
  );
}

function StrokeListSection(props: {
  readonly section: { expanded: boolean; onToggle: () => void };
  readonly strokes: Mixed<ReadonlyArray<DesignStroke> | undefined>;
  readonly boxes: boolean;
  readonly onChange: (strokes: DesignStroke[], phase: EditPhase) => void;
}) {
  const gt = useGT();
  const strokes = props.strokes === MIXED ? null : (props.strokes ?? []);
  return (
    <InspectorSection
      title={gt`Stroke`}
      {...props.section}
      addLabel={gt`Add stroke`}
      onAdd={() =>
        props.onChange(
          [
            ...(strokes ?? []),
            { paint: { type: "solid", color: "#18181b" }, width: 1, align: "inside" },
          ],
          "commit",
        )
      }
    >
      {strokes === null ? (
        <MixedList onReset={() => props.onChange([], "commit")} />
      ) : (
        strokes.map((stroke, index) => (
          <StrokeRow
            // oxlint-disable-next-line react/no-array-index-key -- strokes have no ids
            key={index}
            stroke={stroke}
            boxes={props.boxes}
            label={gt`Stroke ${{ index: index + 1 }}`}
            onChange={(next, phase) =>
              props.onChange(
                strokes.map((entry, entryIndex) => (entryIndex === index ? next : entry)),
                phase,
              )
            }
            onRemove={() =>
              props.onChange(
                strokes.filter((_, entryIndex) => entryIndex !== index),
                "commit",
              )
            }
          />
        ))
      )}
    </InspectorSection>
  );
}

function StrokeRow(props: {
  readonly stroke: DesignStroke;
  readonly boxes: boolean;
  readonly label: string;
  readonly onChange: (stroke: DesignStroke, phase: EditPhase) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { stroke } = props;
  const [sidesOpen, setSidesOpen] = useState(stroke.sides !== undefined);
  const color = stroke.paint.type === "solid" ? stroke.paint.color : "#18181b";
  const sides = stroke.sides ?? {
    top: stroke.width,
    right: stroke.width,
    bottom: stroke.width,
    left: stroke.width,
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <ColorField
            label={props.label}
            value={color}
            onChange={(next, phase) =>
              props.onChange({ ...stroke, paint: { type: "solid", color: next } }, phase)
            }
          />
        </div>
        <IconAction label={gt`Remove ${{ label: props.label }}`} onPress={props.onRemove}>
          <MinusIcon />
        </IconAction>
      </div>
      <FieldRow>
        <ScrubField
          label={gt({ context: "abbreviation of stroke width" })`Wd`}
          ariaLabel={gt`${{ label: props.label }} width`}
          min={0}
          step={0.5}
          precision={1}
          value={stroke.width}
          onChange={(width, phase) => props.onChange({ ...withoutSides(stroke), width }, phase)}
        />
        <InspectorSelect
          label={gt`${{ label: props.label }} position`}
          value={stroke.align ?? "center"}
          options={[
            { value: "inside", label: gt({ context: "stroke position" })`Inside` },
            { value: "center", label: gt({ context: "stroke position" })`Center` },
            { value: "outside", label: gt({ context: "stroke position" })`Outside` },
          ]}
          onChange={(align) => props.onChange({ ...stroke, align }, "commit")}
        />
        <InspectorSelect
          label={gt`${{ label: props.label }} dashes`}
          value={dashPresetOf(stroke.dash)}
          options={[
            { value: "solid", label: gt({ context: "line style" })`Solid` },
            { value: "dashed", label: gt({ context: "line style" })`Dashed` },
            { value: "dotted", label: gt({ context: "line style" })`Dotted` },
          ]}
          onChange={(preset) => {
            const dash = DASH_PRESETS[preset];
            props.onChange(
              dash
                ? {
                    ...stroke,
                    dash: [...dash],
                    ...(preset === "dotted" ? { cap: "round" as const } : {}),
                  }
                : withoutDash(stroke),
              "commit",
            );
          }}
        />
        {props.boxes ? (
          <Toggle
            variant="ghost"
            size="compact"
            pressed={sidesOpen}
            onPressedChange={(open) => {
              setSidesOpen(open);
              if (!open) props.onChange(withoutSides(stroke), "commit");
            }}
          >
            <SquareDashedIcon />
            {gt`Each side`}
          </Toggle>
        ) : (
          <InspectorSelect
            label={gt`${{ label: props.label }} ends`}
            value={stroke.cap ?? "butt"}
            options={[
              { value: "butt", label: gt({ context: "line cap" })`Flat` },
              { value: "round", label: gt({ context: "line cap" })`Round` },
              { value: "square", label: gt({ context: "line cap" })`Square` },
            ]}
            onChange={(cap) => props.onChange({ ...stroke, cap }, "commit")}
          />
        )}
      </FieldRow>
      {!props.boxes ? (
        <InspectorSelect
          label={gt`${{ label: props.label }} corners`}
          value={stroke.join ?? "miter"}
          options={[
            { value: "miter", label: gt({ context: "line join" })`Sharp corners` },
            { value: "round", label: gt({ context: "line join" })`Round corners` },
            { value: "bevel", label: gt({ context: "line join" })`Beveled corners` },
          ]}
          onChange={(join) => props.onChange({ ...stroke, join }, "commit")}
        />
      ) : null}
      {props.boxes && sidesOpen ? (
        <FieldRow>
          {(["top", "right", "bottom", "left"] as const).map((side, index) => (
            <ScrubField
              key={side}
              label={SIDE_ICONS[index]}
              ariaLabel={gt`${{ label: props.label }} ${{ side }} width`}
              min={0}
              value={sides[side]}
              onChange={(value, phase) =>
                props.onChange({ ...stroke, sides: { ...sides, [side]: value } }, phase)
              }
            />
          ))}
        </FieldRow>
      ) : null}
    </div>
  );
}

function EffectListSection(props: {
  readonly section: { expanded: boolean; onToggle: () => void };
  readonly effects: Mixed<ReadonlyArray<DesignEffect> | undefined>;
  readonly onChange: (effects: DesignEffect[], phase: EditPhase) => void;
}) {
  const gt = useGT();
  const effects = props.effects === MIXED ? null : (props.effects ?? []);
  return (
    <InspectorSection
      title={gt`Effects`}
      {...props.section}
      addLabel={gt`Add effect`}
      onAdd={() =>
        props.onChange(
          [
            ...(effects ?? []),
            { type: "drop-shadow", x: 0, y: 4, blur: 12, spread: 0, color: "#0000001f" },
          ],
          "commit",
        )
      }
    >
      {effects === null ? (
        <MixedList onReset={() => props.onChange([], "commit")} />
      ) : (
        effects.map((effect, index) => {
          const label = gt`Effect ${{ index: index + 1 }}`;
          const change = (next: DesignEffect, phase: EditPhase) =>
            props.onChange(
              effects.map((entry, entryIndex) => (entryIndex === index ? next : entry)),
              phase,
            );
          return (
            <div
              // oxlint-disable-next-line react/no-array-index-key -- effects have no ids
              key={index}
              className="flex flex-col gap-1"
            >
              <div className="flex items-center gap-1">
                <div className="min-w-0 flex-1">
                  <InspectorSelect
                    label={gt`${{ label }} type`}
                    value={effect.type}
                    options={[
                      { value: "drop-shadow", label: gt`Drop shadow` },
                      { value: "inner-shadow", label: gt`Inner shadow` },
                      { value: "layer-blur", label: gt`Layer blur` },
                      { value: "backdrop-blur", label: gt`Background blur` },
                    ]}
                    onChange={(type) => {
                      if (type === effect.type) return;
                      change(
                        type === "drop-shadow" || type === "inner-shadow"
                          ? effect.type === "drop-shadow" || effect.type === "inner-shadow"
                            ? { ...effect, type }
                            : { type, x: 0, y: 4, blur: 12, spread: 0, color: "#0000001f" }
                          : {
                              type,
                              radius:
                                effect.type === "layer-blur" || effect.type === "backdrop-blur"
                                  ? effect.radius
                                  : 8,
                            },
                        "commit",
                      );
                    }}
                  />
                </div>
                <IconAction
                  label={gt`Remove ${{ label }}`}
                  onPress={() =>
                    props.onChange(
                      effects.filter((_, entryIndex) => entryIndex !== index),
                      "commit",
                    )
                  }
                >
                  <MinusIcon />
                </IconAction>
              </div>
              {!("radius" in effect) ? (
                <>
                  <FieldRow>
                    <ScrubField
                      label="X"
                      ariaLabel={gt`${{ label }} X offset`}
                      value={effect.x}
                      onChange={(x, phase) => change({ ...effect, x }, phase)}
                    />
                    <ScrubField
                      label="Y"
                      ariaLabel={gt`${{ label }} Y offset`}
                      value={effect.y}
                      onChange={(y, phase) => change({ ...effect, y }, phase)}
                    />
                    <ScrubField
                      label={gt({ context: "abbreviation of blur" })`Bl`}
                      ariaLabel={gt`${{ label }} blur`}
                      min={0}
                      value={effect.blur}
                      onChange={(blur, phase) => change({ ...effect, blur }, phase)}
                    />
                    <ScrubField
                      label={gt({ context: "abbreviation of spread" })`Sp`}
                      ariaLabel={gt`${{ label }} spread`}
                      value={effect.spread}
                      onChange={(spread, phase) => change({ ...effect, spread }, phase)}
                    />
                  </FieldRow>
                  <ColorField
                    label={gt`${{ label }} color`}
                    value={effect.color}
                    onChange={(color, phase) => change({ ...effect, color }, phase)}
                  />
                </>
              ) : (
                <ScrubField
                  label={gt({ context: "abbreviation of blur" })`Bl`}
                  ariaLabel={gt`${{ label }} radius`}
                  min={0}
                  value={effect.radius}
                  onChange={(radius, phase) => change({ ...effect, radius }, phase)}
                />
              )}
            </div>
          );
        })
      )}
    </InspectorSection>
  );
}
