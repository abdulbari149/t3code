import type { DesignNode, DesignNodeType } from "@t3tools/contracts/designBoard";

import type { DesignNodePatch } from "./engine";

export type DesignNodeOf<Type extends DesignNodeType> = Extract<DesignNode, { type: Type }>;

/** Every editable field any node type has, for patches that apply across a mixed selection. */
export type DesignNodeFields = DesignNodePatch;

/** Returns the fields to change on one node, or null to leave it alone. */
export type NodePatch = (node: DesignNode) => DesignNodeFields | null;

export type { AlignEdge } from "./engine";

export const hasRadius = (node: DesignNode): node is DesignNodeOf<"frame" | "rect"> =>
  node.type === "frame" || node.type === "rect";

export const paintable = (node: DesignNode) => node.type !== "group" && node.type !== "image";
