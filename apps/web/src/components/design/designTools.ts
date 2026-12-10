import { msg } from "gt-react";
import {
  CircleIcon,
  FrameIcon,
  HandIcon,
  HexagonIcon,
  ImageIcon,
  type LucideIcon,
  MousePointer2Icon,
  MoveUpRightIcon,
  PencilIcon,
  PenToolIcon,
  SlashIcon,
  SquareIcon,
  StarIcon,
  StickyNoteIcon,
  TypeIcon,
} from "lucide-react";

export type DesignTool =
  | "select"
  | "hand"
  | "frame"
  | "rect"
  | "ellipse"
  | "polygon"
  | "star"
  | "line"
  | "arrow"
  | "pen"
  | "pencil"
  | "text"
  | "note"
  | "image";

export type DesignShapeTool = Extract<DesignTool, "rect" | "ellipse" | "polygon" | "star">;
export type DesignLineTool = Extract<DesignTool, "line" | "arrow">;

export interface DesignToolInfo {
  readonly label: string;
  readonly icon: LucideIcon;
  /** Display form of the shortcut; matching happens in `toolForKey`. */
  readonly shortcut: string | null;
}

export const DESIGN_TOOLS: Record<DesignTool, DesignToolInfo> = {
  select: { label: msg("Select"), icon: MousePointer2Icon, shortcut: "V" },
  hand: { label: msg("Pan"), icon: HandIcon, shortcut: "H" },
  frame: { label: msg("Frame"), icon: FrameIcon, shortcut: "F" },
  rect: { label: msg("Rectangle"), icon: SquareIcon, shortcut: "R" },
  ellipse: { label: msg("Ellipse"), icon: CircleIcon, shortcut: "O" },
  polygon: { label: msg("Polygon"), icon: HexagonIcon, shortcut: null },
  star: { label: msg("Star"), icon: StarIcon, shortcut: null },
  line: { label: msg("Line"), icon: SlashIcon, shortcut: "L" },
  arrow: { label: msg("Arrow"), icon: MoveUpRightIcon, shortcut: "⇧L" },
  pen: { label: msg("Pen"), icon: PenToolIcon, shortcut: "P" },
  pencil: { label: msg("Pencil"), icon: PencilIcon, shortcut: "⇧P" },
  text: { label: msg("Text"), icon: TypeIcon, shortcut: "T" },
  note: { label: msg("Note"), icon: StickyNoteIcon, shortcut: "N" },
  image: { label: msg("Image"), icon: ImageIcon, shortcut: "⇧⌘K" },
};

export const SHAPE_TOOLS: readonly DesignShapeTool[] = ["rect", "ellipse", "polygon", "star"];
export const LINE_TOOLS: readonly DesignLineTool[] = ["line", "arrow"];

export const isShapeTool = (tool: DesignTool): tool is DesignShapeTool =>
  (SHAPE_TOOLS as readonly DesignTool[]).includes(tool);
export const isLineTool = (tool: DesignTool): tool is DesignLineTool =>
  (LINE_TOOLS as readonly DesignTool[]).includes(tool);

/** Single-key tool shortcuts. Returns null for anything with Ctrl/⌘/Alt, except the image picker. */
export function toolForKey(event: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}): DesignTool | null {
  const key = event.key.toLowerCase();
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.shiftKey && key === "k") return "image";
  if (mod || event.altKey) return null;
  if (event.shiftKey) {
    if (key === "l") return "arrow";
    if (key === "p") return "pencil";
    return null;
  }
  switch (key) {
    case "v":
      return "select";
    case "h":
      return "hand";
    case "f":
      return "frame";
    case "r":
      return "rect";
    case "o":
      return "ellipse";
    case "l":
      return "line";
    case "p":
      return "pen";
    case "t":
      return "text";
    case "n":
      return "note";
    default:
      return null;
  }
}
