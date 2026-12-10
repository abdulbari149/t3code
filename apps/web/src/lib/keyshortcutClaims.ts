const CODE_NAMES: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Equal: "=",
  Minus: "-",
  Space: "Space",
};

/** The pressed keys in `aria-keyshortcuts` form, e.g. "Control+Shift+G" or "Shift+L". */
function ariaKeyCombo(event: KeyboardEvent): string {
  const code = /^(?:Key|Digit)(.)$/.exec(event.code)?.[1];
  const key =
    code ??
    CODE_NAMES[event.code] ??
    (event.key.length === 1 ? event.key.toUpperCase() : event.key);
  return [
    event.ctrlKey ? "Control" : null,
    event.altKey ? "Alt" : null,
    event.shiftKey ? "Shift" : null,
    event.metaKey ? "Meta" : null,
    key,
  ]
    .filter((part) => part !== null)
    .join("+");
}

/**
 * Whether an element the key travels through lists this exact combination in `aria-keyshortcuts`.
 * Such a widget (the design canvas) handles the key itself, so app-wide shortcuts step aside.
 */
export function isShortcutClaimedInPath(event: KeyboardEvent): boolean {
  const combo = ariaKeyCombo(event);
  return event
    .composedPath()
    .some(
      (target) =>
        target instanceof Element &&
        (target.getAttribute("aria-keyshortcuts")?.split(/\s+/).includes(combo) ?? false),
    );
}
