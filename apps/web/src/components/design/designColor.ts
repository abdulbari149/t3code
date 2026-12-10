/** Board colors are stored as `#rrggbb` or `#rrggbbaa`; anything else is read leniently. */
export interface Rgba {
  readonly hex: string;
  /** 0..1 */
  readonly alpha: number;
}

const HEX = /^#?([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i;

function channel(value: number): string {
  return Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, "0");
}

export function parseColor(value: string | undefined): Rgba | null {
  if (!value) return null;
  const trimmed = value.trim();
  const hex = HEX.exec(trimmed)?.[1];
  if (hex) {
    const full =
      hex.length <= 4
        ? hex
            .split("")
            .map((digit) => digit + digit)
            .join("")
        : hex;
    const alpha = full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) / 255 : 1;
    return { hex: `#${full.slice(0, 6).toLowerCase()}`, alpha };
  }
  const rgb = RGB.exec(trimmed);
  if (rgb) {
    const rawAlpha = rgb[4];
    const alpha =
      rawAlpha === undefined
        ? 1
        : rawAlpha.endsWith("%")
          ? Number(rawAlpha.slice(0, -1)) / 100
          : Number(rawAlpha);
    return {
      hex: `#${channel(Number(rgb[1]))}${channel(Number(rgb[2]))}${channel(Number(rgb[3]))}`,
      alpha: Math.min(1, Math.max(0, alpha)),
    };
  }
  return null;
}

export function formatColor(color: Rgba): string {
  const alpha = Math.min(1, Math.max(0, color.alpha));
  return alpha >= 0.999 ? color.hex : `${color.hex}${channel(alpha * 255)}`;
}

/** "FF8800" for display; alpha is shown separately as a percentage. */
export function displayHex(value: string): string {
  return (parseColor(value)?.hex ?? "#000000").slice(1).toUpperCase();
}

export function alphaPercent(value: string): number {
  return Math.round((parseColor(value)?.alpha ?? 1) * 100);
}
