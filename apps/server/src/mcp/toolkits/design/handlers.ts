import type { DesignNode } from "@t3tools/contracts/designBoard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { compareDesignOrder, effectiveDesignParents } from "@t3tools/shared/designBoard";
import {
  applyMatrix,
  boundsOfPoints,
  boxCorners,
  IDENTITY_MATRIX,
  type Matrix,
  matrixRotation,
  multiplyMatrix,
  nodeLocalMatrix,
} from "@t3tools/shared/designGeometry";
import * as Effect from "effect/Effect";

import * as DesignBoardStore from "../../../design/DesignBoardStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { DesignToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** Children by drawn parent (`page:<id>` for page roots), so merge-made cycles and orphans read like the canvas. */
function childrenByParent(
  nodes: ReadonlyMap<string, DesignNode>,
  parents: ReadonlyMap<string, string | null>,
) {
  const byParent = new Map<string, DesignNode[]>();
  for (const node of nodes.values()) {
    const key = parents.get(node.id) ?? `page:${node.pageId}`;
    const siblings = byParent.get(key);
    if (siblings === undefined) byParent.set(key, [node]);
    else siblings.push(node);
  }
  for (const siblings of byParent.values()) siblings.sort(compareDesignOrder);
  return byParent;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Page-space geometry in the node's own convention: `x`/`y` is the unrotated top-left and
 * `rotation` turns the box around its center. Rotated layers also get their page-space bounds.
 */
function pageGeometry(world: Matrix, node: Pick<DesignNode, "w" | "h">) {
  const center = applyMatrix(world, { x: node.w / 2, y: node.h / 2 });
  const geometry = {
    x: round(center.x - node.w / 2),
    y: round(center.y - node.h / 2),
    w: node.w,
    h: node.h,
  };
  const rotation = round(matrixRotation(world));
  if (rotation === 0) return geometry;
  const bounds = boundsOfPoints(boxCorners(world, node.w, node.h));
  return {
    ...geometry,
    rotation,
    bounds: { x: round(bounds.x), y: round(bounds.y), w: round(bounds.w), h: round(bounds.h) },
  };
}

/** Drops sync bookkeeping and resolves geometry against every ancestor. */
function subtree(
  node: DesignNode,
  byParent: ReadonlyMap<string, ReadonlyArray<DesignNode>>,
  parentWorld: Matrix,
): Record<string, unknown> {
  const {
    rev: _rev,
    pageId: _pageId,
    parentId: _parentId,
    order: _order,
    x: _x,
    y: _y,
    w: _w,
    h: _h,
    rotation: _rotation,
    ...rest
  } = node;
  const world = multiplyMatrix(parentWorld, nodeLocalMatrix(node));
  const children = (byParent.get(node.id) ?? []).map((child) => subtree(child, byParent, world));
  return { ...rest, ...pageGeometry(world, node), ...(children.length > 0 ? { children } : {}) };
}

export const layer = McpToolAccess.toLayer(DesignToolkit, {
  design_board_read: McpToolAccess.reads(({ projectId, pageId, frameId }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const boards = yield* DesignBoardStore.DesignBoardStore;
      const callerProjectId =
        projectId ??
        (scope.thread === undefined
          ? undefined
          : (yield* threads
              .getThreadShell(scope.thread.threadId)
              .pipe(Effect.orElseSucceed(() => null)))?.projectId);
      if (callerProjectId === undefined) {
        return yield* invalid("Give `projectId`: this caller has no thread to take it from.");
      }
      // Reading never creates a board; one nobody has opened reads as empty.
      const doc = yield* boards
        .read(callerProjectId)
        .pipe(
          Effect.mapError((error) =>
            error._tag === "DesignBoardProjectNotFoundError"
              ? invalid("The project was not found.")
              : unavailable(),
          ),
        );
      const nodes = new Map(doc.nodes.map((node) => [node.id, node]));
      const parents = effectiveDesignParents(nodes);
      const byParent = childrenByParent(nodes, parents);
      if (frameId !== undefined) {
        const frame = nodes.get(frameId);
        if (frame === undefined || (pageId !== undefined && frame.pageId !== pageId)) {
          return yield* invalid("The frame was not found on this board.");
        }
        // `effectiveDesignParents` returns a forest, so this walk ends.
        const ancestors: DesignNode[] = [];
        for (let id = parents.get(frame.id) ?? null; id !== null; id = parents.get(id) ?? null) {
          ancestors.push(nodes.get(id)!);
        }
        const parentWorld = ancestors.reduceRight<Matrix>(
          (world, ancestor) => multiplyMatrix(world, nodeLocalMatrix(ancestor)),
          IDENTITY_MATRIX,
        );
        return {
          boardKey: doc.boardKey,
          pageId: frame.pageId,
          frame: subtree(frame, byParent, parentWorld),
        };
      }
      const pages = doc.pages
        .filter((page) => pageId === undefined || page.id === pageId)
        .toSorted(compareDesignOrder);
      if (pageId !== undefined && pages.length === 0) {
        return yield* invalid("The page was not found on this board.");
      }
      return {
        boardKey: doc.boardKey,
        pages: pages.map((page) => ({
          id: page.id,
          name: page.name,
          frames: (byParent.get(`page:${page.id}`) ?? [])
            .filter((node) => node.type === "frame")
            .map((node) => ({
              id: node.id,
              name: node.name ?? "Frame",
              ...pageGeometry(nodeLocalMatrix(node), node),
            })),
        })),
      };
    }),
  ),
});
