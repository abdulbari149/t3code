import type { DesignNode } from "@t3tools/contracts/designBoard";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

const TYPE_LABELS = {
  frame: msg({ context: "design layer type" })`Frame`,
  group: msg({ context: "design layer type" })`Group`,
  rect: msg({ context: "design layer type" })`Rectangle`,
  ellipse: msg({ context: "design layer type" })`Ellipse`,
  polygon: msg({ context: "design layer type" })`Polygon`,
  path: msg({ context: "design layer type" })`Path`,
  text: msg({ context: "design layer type" })`Text`,
  image: msg({ context: "design layer type" })`Image`,
  note: msg({ context: "design layer type" })`Note`,
} as const;

/** The layer's own name, else its text, else its type. */
export function designNodeLabel(node: DesignNode, resolve: MessageResolver): string {
  if (node.name && node.name.trim().length > 0) return node.name;
  if ((node.type === "text" || node.type === "note") && node.text.trim().length > 0) {
    return node.text.trim().split("\n", 1)[0]!.slice(0, 60);
  }
  if (node.type === "polygon" && node.innerRatio !== undefined) {
    return resolve(msg({ context: "design layer type" })`Star`);
  }
  return resolve(TYPE_LABELS[node.type]);
}
