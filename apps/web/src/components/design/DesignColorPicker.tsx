import { useGT } from "gt-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { hexToHsv, hsvToHex, type HsvColor } from "~/lib/color";

import { ColorHueSlider, ColorSaturationValuePlane } from "../ui/color-picker";
import { Input } from "../ui/input";
import { alphaPercent, displayHex, formatColor, parseColor } from "./designColor";

export type ColorPhase = "live" | "commit";

const CHECKER =
  "conic-gradient(#8884 25%, transparent 0 50%, #8884 0 75%, transparent 0) 0 0 / 8px 8px";

/** Hue, saturation and brightness, plus alpha and a hex field. Drags preview, release commits. */
export function DesignColorPicker(props: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string, phase: ColorPhase) => void;
}) {
  const gt = useGT();
  const parsed = parseColor(props.value) ?? { hex: "#000000", alpha: 1 };
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(parsed.hex));
  const [synced, setSynced] = useState(props.value);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const [alphaDraft, setAlphaDraft] = useState<string | null>(null);
  // Hue and saturation are lost for greys; keep the picker's own HSV unless the value moved away.
  if (synced !== props.value) {
    setSynced(props.value);
    if (hsvToHex(hsv.h, hsv.s, hsv.v) !== parsed.hex) setHsv(hexToHsv(parsed.hex));
  }
  const dragging = useRef(false);
  const alpha = parsed.alpha;

  const emit = (next: HsvColor, nextAlpha: number) => {
    setHsv(next);
    props.onChange(
      formatColor({ hex: hsvToHex(next.h, next.s, next.v), alpha: nextAlpha }),
      dragging.current ? "live" : "commit",
    );
  };
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button === 0) dragging.current = true;
  };
  const endDrag = () => {
    if (!dragging.current) return;
    dragging.current = false;
    props.onChange(
      formatColor({ hex: hsvToHex(hsv.h, hsv.s, hsv.v), alpha: parseColor(synced)?.alpha ?? 1 }),
      "commit",
    );
  };

  return (
    <div className="flex w-60 flex-col bg-popover">
      <div onPointerDownCapture={startDrag}>
        <ColorSaturationValuePlane
          label={props.label}
          value={hsv}
          onChange={(next) => emit(next, alpha)}
          onInteractionEnd={endDrag}
          variant="edge"
        />
      </div>
      <div className="flex flex-col gap-2.5 p-3">
        <div onPointerDownCapture={startDrag}>
          <ColorHueSlider
            label={gt`${{ label: props.label }} hue`}
            value={hsv.h}
            onChange={(h) => emit({ ...hsv, h }, alpha)}
            onInteractionEnd={endDrag}
          />
        </div>
        <div onPointerDownCapture={startDrag}>
          <AlphaSlider
            label={gt`${{ label: props.label }} opacity`}
            hex={parsed.hex}
            value={alpha}
            onChange={(next) => emit(hsv, next)}
            onInteractionEnd={endDrag}
          />
        </div>
        <div className="flex gap-1.5">
          <Input
            nativeInput
            size="compact"
            font="mono"
            className="min-w-0 flex-1"
            aria-label={gt`${{ label: props.label }} hex`}
            spellCheck={false}
            value={hexDraft ?? displayHex(props.value)}
            onChange={(event) => {
              const draft = event.currentTarget.value;
              setHexDraft(draft);
              const next = parseColor(draft.startsWith("#") ? draft : `#${draft}`);
              if (!next || (draft.replace("#", "").length !== 6 && draft.length !== 3)) return;
              setHsv(hexToHsv(next.hex));
              props.onChange(formatColor({ hex: next.hex, alpha }), "commit");
            }}
            onBlur={() => setHexDraft(null)}
          />
          <Input
            nativeInput
            size="compact"
            className="w-16 shrink-0"
            inputMode="numeric"
            aria-label={gt`${{ label: props.label }} opacity percent`}
            value={alphaDraft ?? `${alphaPercent(props.value)}%`}
            onChange={(event) => {
              const draft = event.currentTarget.value;
              setAlphaDraft(draft);
              const percent = Number(draft.replace("%", ""));
              if (!Number.isFinite(percent) || draft.trim() === "") return;
              props.onChange(
                formatColor({ hex: parsed.hex, alpha: Math.min(100, Math.max(0, percent)) / 100 }),
                "commit",
              );
            }}
            onBlur={() => setAlphaDraft(null)}
          />
        </div>
      </div>
    </div>
  );
}

function AlphaSlider(props: {
  readonly label: string;
  readonly hex: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly onInteractionEnd: () => void;
}) {
  const pointer = useRef<number | null>(null);
  const update = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    props.onChange(Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)));
  };
  const stop = (event: PointerEvent<HTMLDivElement>) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    props.onInteractionEnd();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.01;
    const next =
      event.key === "ArrowRight" || event.key === "ArrowUp"
        ? props.value + step
        : event.key === "ArrowLeft" || event.key === "ArrowDown"
          ? props.value - step
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? 1
              : null;
    if (next === null) return;
    event.preventDefault();
    props.onChange(Math.min(1, Math.max(0, next)));
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(props.value * 100)}
      className="relative flex h-6 cursor-pointer touch-none items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        pointer.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        update(event);
      }}
      onPointerMove={(event) => {
        if (pointer.current === event.pointerId) update(event);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
    >
      <span
        aria-hidden
        className="h-2.5 w-full rounded-full ring-1 ring-black/10 ring-inset"
        style={{
          background: `linear-gradient(to right, transparent, ${props.hex}), ${CHECKER}`,
        }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-sm ring-1 ring-black/40"
        style={{
          left: `calc(${props.value} * (100% - 1rem) + 0.5rem)`,
          background: `linear-gradient(${formatColor({ hex: props.hex, alpha: props.value })}, ${formatColor({ hex: props.hex, alpha: props.value })}), ${CHECKER}`,
        }}
      />
    </div>
  );
}

/** A square swatch showing the color over a checkerboard, for list rows and triggers. */
export function ColorSwatchFill(props: { readonly color: string }) {
  return (
    <span
      aria-hidden
      className="block size-full rounded-[inherit]"
      style={{
        background: `linear-gradient(${props.color}, ${props.color}), ${CHECKER}`,
      }}
    />
  );
}
