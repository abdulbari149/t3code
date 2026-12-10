import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { DESIGN_FONTS, type DesignFontOption, fontStack, loadDesignFont } from "./engine";

function categoryLabel(category: DesignFontOption["category"], gt: ReturnType<typeof useGT>) {
  switch (category) {
    case "sans":
      return gt({ context: "font category" })`Sans`;
    case "serif":
      return gt({ context: "font category" })`Serif`;
    case "mono":
      return gt({ context: "font category" })`Mono`;
    case "display":
      return gt({ context: "font category" })`Display`;
    case "handwriting":
      return gt({ context: "font category" })`Handwriting`;
  }
}

/** Searchable font list; each name renders in its own face once that face has loaded. */
export function DesignFontPicker(props: {
  readonly value: string | null;
  readonly onChange: (family: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const fonts = DESIGN_FONTS.filter(
    (font) =>
      needle === "" || font.family.toLowerCase().includes(needle) || font.category.includes(needle),
  );
  const items = fonts.map((font) => font.family);
  return (
    <Combobox
      items={items}
      filteredItems={items}
      filter={null}
      autoHighlight
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      value={props.value}
      onItemHighlighted={(family) => {
        if (typeof family === "string") void loadDesignFont(family);
      }}
      onValueChange={(family) => {
        if (typeof family !== "string") return;
        void loadDesignFont(family);
        props.onChange(family);
        setOpen(false);
      }}
    >
      <ComboboxTrigger
        aria-label={gt`Font family`}
        render={<Button variant="outline" size="compact" />}
        className="w-full justify-between"
      >
        <span
          className="min-w-0 flex-1 truncate text-left"
          style={props.value ? { fontFamily: fontStack(props.value) } : undefined}
        >
          {props.value ?? gt({ context: "several selected values differ" })`Mixed`}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </ComboboxTrigger>
      <ComboboxPopup align="start" side="left" sideOffset={12} className="w-64">
        <ComboboxSearchInput
          aria-label={gt`Search fonts`}
          placeholder={gt`Search fonts…`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>{gt`No fonts match.`}</ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-72">
          {fonts.map((font, index) => (
            <ComboboxItem key={font.family} index={index} value={font.family}>
              <span className="flex w-full min-w-0 items-baseline gap-2">
                <span
                  className="min-w-0 flex-1 truncate text-sm"
                  style={{ fontFamily: font.stack }}
                >
                  {font.family}
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {categoryLabel(font.category, gt)}
                </span>
              </span>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
