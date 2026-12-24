import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as DesignBoardStore from "../../../design/DesignBoardStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const OutlineFrame = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  rotation: Schema.optionalKey(Schema.Finite),
  bounds: Schema.optionalKey(
    Schema.Struct({ x: Schema.Finite, y: Schema.Finite, w: Schema.Finite, h: Schema.Finite }),
  ),
});

const DesignBoardReadTool = Tool.make("design_board_read", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    DesignBoardStore.DesignBoardStore,
  ],
  description:
    "Read a project's design board. Without `frameId`, list its pages and their top-level frames. With `frameId`, return that frame's layers with exact styles; `x`/`y` are absolute on the page; rotated layers add absolute `rotation` (around the center) and page `bounds`.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(
      ProjectId.annotate({ description: "Defaults to the calling thread's project." }),
    ),
    pageId: Schema.optionalKey(Schema.String),
    frameId: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({
    boardKey: Schema.String,
    pages: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          frames: Schema.Array(OutlineFrame),
        }),
      ),
    ),
    pageId: Schema.optionalKey(Schema.String),
    frame: Schema.optionalKey(Schema.Unknown),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const DesignToolkit = Toolkit.make(DesignBoardReadTool);
