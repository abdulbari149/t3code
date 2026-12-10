import { useGT } from "gt-react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ColorSwatchFill, DesignColorPicker, type ColorPhase } from "./DesignColorPicker";
import { alphaPercent, displayHex } from "./designColor";
import { deepEqual } from "./engine";

export const MIXED = Symbol("mixed");
export type Mixed<T> = T | typeof MIXED;
export type EditPhase = ColorPhase;

/** The value every item shares, or MIXED. */
export function shared<T, V>(items: ReadonlyArray<T>, read: (item: T) => V): Mixed<V> {
  if (items.length === 0) return MIXED;
  const first = read(items[0]!);
  for (let index = 1; index < items.length; index++) {
    if (!deepEqual(read(items[index]!), first)) return MIXED;
  }
  return first;
}

export function InspectorSection(props: {
  readonly title: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onAdd?: (() => void) | undefined;
  readonly addLabel?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <section className="border-b border-border/60 px-2 py-1 last:border-b-0">
      <div className="flex h-7 min-w-0 items-center gap-1">
        <button
          type="button"
          aria-expanded={props.expanded}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm ps-1 text-start text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={props.onToggle}
        >
          <span className="min-w-0 truncate">{props.title}</span>
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform",
              props.expanded && "rotate-90",
            )}
          />
        </button>
        {props.onAdd ? (
          <SharedTooltipTrigger
            label={props.addLabel ?? props.title}
            render={
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-micro"
                aria-label={props.addLabel ?? props.title}
                onClick={props.onAdd}
              >
                <PlusIcon />
              </Button>
            }
          />
        ) : null}
      </div>
      {props.expanded ? (
        <div className="flex min-w-0 flex-col gap-1.5 px-1 pt-0.5 pb-1.5">{props.children}</div>
      ) : null}
    </section>
  );
}

/** Two equal columns of fields that shrink with the inspector instead of overflowing it. */
export function FieldRow(props: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-1.5", props.className)}>
      {props.children}
    </div>
  );
}

/** Hands keys back to the canvas after a field commits, so shortcuts work straight away. */
function focusDesignCanvas(from: HTMLElement) {
  const canvas = from
    .closest("[data-design-editor]")
    ?.querySelector<HTMLElement>('[role="application"]');
  if (canvas) canvas.focus({ preventScroll: true });
  else from.blur();
}

const formatNumber = (value: number, precision: number) =>
  String(Math.round(value * 10 ** precision) / 10 ** precision);

/**
 * A number input whose leading label scrubs the value when dragged sideways, the way a dial would.
 * Typing commits on Enter or blur; arrow keys step by 1 (Shift: 10).
 */
export function ScrubField(props: {
  readonly label: ReactNode;
  readonly ariaLabel: string;
  readonly value: Mixed<number>;
  readonly onChange: (value: number, phase: EditPhase) => void;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly precision?: number;
  readonly suffix?: string;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const precision = props.precision ?? 0;
  const step = props.step ?? 1;
  const [draft, setDraft] = useState<string | null>(null);
  const discard = useRef(false);
  const scrub = useRef<{ pointerId: number; startX: number; start: number; last: number } | null>(
    null,
  );
  const clamp = (value: number) =>
    Math.min(props.max ?? Infinity, Math.max(props.min ?? -Infinity, value));
  const shown =
    draft ??
    (props.value === MIXED ? "" : `${formatNumber(props.value, precision)}${props.suffix ?? ""}`);

  const commitDraft = () => {
    if (draft === null) return;
    setDraft(null);
    if (discard.current) {
      discard.current = false;
      return;
    }
    const parsed = Number(draft.replace(props.suffix ?? "", "").trim());
    if (draft.trim() === "" || !Number.isFinite(parsed)) return;
    props.onChange(clamp(parsed), "commit");
  };

  return (
    <InputGroup className="min-w-0">
      <InputGroupAddon
        className={cn("min-w-6 touch-none justify-center", !props.disabled && "cursor-ew-resize")}
        onPointerDown={(event) => {
          if (props.disabled || event.button !== 0 || props.value === MIXED) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          scrub.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            start: props.value,
            last: props.value,
          };
        }}
        onPointerMove={(event) => {
          const active = scrub.current;
          if (!active || active.pointerId !== event.pointerId) return;
          const delta = Math.round((event.clientX - active.startX) / 2) * step;
          const next = clamp(active.start + delta * (event.shiftKey ? 10 : 1));
          if (next === active.last) return;
          active.last = next;
          props.onChange(next, "live");
        }}
        onPointerUp={(event) => {
          const active = scrub.current;
          if (!active || active.pointerId !== event.pointerId) return;
          scrub.current = null;
          if (active.last !== active.start) props.onChange(active.last, "commit");
        }}
        onPointerCancel={(event) => {
          // A preview is showing; settle it on the last value rather than leave it dangling.
          const active = scrub.current;
          if (!active || active.pointerId !== event.pointerId) return;
          scrub.current = null;
          props.onChange(active.last, "commit");
        }}
      >
        <span className="text-2xs text-muted-foreground">{props.label}</span>
      </InputGroupAddon>
      <InputGroupInput
        nativeInput
        size="sm"
        className="min-w-0"
        inputMode="decimal"
        aria-label={props.ariaLabel}
        disabled={props.disabled}
        placeholder={
          props.value === MIXED
            ? gt({ context: "several selected values differ" })`Mixed`
            : undefined
        }
        value={shown}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commitDraft}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === "Escape") {
            // Leaving the field commits through blur; Escape marks the draft to be dropped.
            discard.current = event.key === "Escape" && draft !== null;
            focusDesignCanvas(event.currentTarget);
            return;
          }
          if ((event.key === "ArrowUp" || event.key === "ArrowDown") && props.value !== MIXED) {
            event.preventDefault();
            const direction = event.key === "ArrowUp" ? 1 : -1;
            setDraft(null);
            props.onChange(
              clamp(props.value + direction * step * (event.shiftKey ? 10 : 1)),
              "commit",
            );
          }
        }}
      />
    </InputGroup>
  );
}

/** A swatch that opens the color picker, plus the hex and opacity read-out. */
export function ColorField(props: {
  readonly label: string;
  readonly value: Mixed<string>;
  readonly onChange: (value: string, phase: EditPhase) => void;
  readonly trailing?: ReactNode;
}) {
  const gt = useGT();
  const value = props.value === MIXED ? null : props.value;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={gt`Edit ${{ label: props.label }}`}
              className="size-6 shrink-0 cursor-pointer overflow-hidden rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {value ? <ColorSwatchFill color={value} /> : null}
            </button>
          }
        />
        <PopoverPopup side="left" align="start" sideOffset={12} padding="none">
          <DesignColorPicker
            label={props.label}
            value={value ?? "#000000"}
            onChange={props.onChange}
          />
        </PopoverPopup>
      </Popover>
      <span className="min-w-0 flex-1 truncate font-mono text-xs tabular-nums">
        {value === null
          ? gt({ context: "several selected values differ" })`Mixed`
          : displayHex(value)}
      </span>
      {value !== null && alphaPercent(value) < 100 ? (
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {alphaPercent(value)}%
        </span>
      ) : null}
      {props.trailing}
    </div>
  );
}
