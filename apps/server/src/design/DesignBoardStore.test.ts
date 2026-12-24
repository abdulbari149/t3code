import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { DesignChangeSet, DesignNode } from "@t3tools/contracts/designBoard";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DesignBoardStore from "./DesignBoardStore.ts";
import * as ServerConfig from "../config.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { repositoryIdentityResolverTestLayer } from "../../testkit/PullRequestFixtures.ts";

const rect = (id: string, at: number, x = 0): DesignNode => ({
  id,
  type: "rect",
  pageId: "page-default",
  parentId: null,
  order: "a1",
  x,
  y: 0,
  w: 10,
  h: 10,
  rev: { at, by: "client-a" },
});
const changes = (partial: Partial<DesignChangeSet>): DesignChangeSet => ({
  pages: [],
  nodes: [],
  tombstones: [],
  assets: [],
  ...partial,
});

const layerProjects = (baseDir: string) =>
  RuntimeLayer.layerProjectService.pipe(
    Layer.provideMerge(ProjectEnrichmentService.layer),
    Layer.provideMerge(
      Layer.succeed(WorkspacePaths.WorkspacePaths, {
        normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
        resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
          Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
      }),
    ),
    Layer.provideMerge(repositoryIdentityResolverTestLayer(() => Effect.succeed(null))),
    Layer.provideMerge(
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    ),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const layerProjectOne = Layer.effectDiscard(
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    yield* projects.create({
      commandId: CommandId.make("command:project:create"),
      projectId: ProjectId.make("project-1"),
      title: "App",
      workspaceRoot: "/workspace/app",
    });
  }).pipe(Effect.orDie),
);

const storeIn = (baseDir: string) =>
  Layer.merge(DesignBoardStore.layer, layerProjectOne).pipe(Layer.provide(layerProjects(baseDir)));

describe("DesignBoardStore", () => {
  it.effect("keeps accepted edits across a restart and pulls only newer records", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-design-board-" });

      const first = yield* Effect.gen(function* () {
        const boards = yield* DesignBoardStore.DesignBoardStore;
        const opened = yield* boards.open("project-1");
        assert.strictEqual(opened.boardKey, "project:project-1");
        assert.deepStrictEqual(
          opened.pages.map((page) => page.name),
          ["Page 1"],
        );
        const applied = yield* boards.apply({
          boardKey: opened.boardKey,
          clientId: "client-a",
          changes: changes({ nodes: [rect("n1", 10), rect("n2", 10)] }),
        });
        // A stale edit is not accepted, so it moves neither the board nor its rev.
        const stale = yield* boards.apply({
          boardKey: opened.boardKey,
          clientId: "client-b",
          changes: changes({ nodes: [rect("n1", 5, 99)] }),
        });
        assert.strictEqual(stale.serverRev, applied.serverRev);
        yield* boards.apply({
          boardKey: opened.boardKey,
          clientId: "client-b",
          changes: changes({ tombstones: [{ id: "n2", rev: { at: 11, by: "client-b" } }] }),
        });
        return { boardKey: opened.boardKey, appliedRev: applied.serverRev };
      }).pipe(Effect.provide(storeIn(baseDir)));

      yield* Effect.gen(function* () {
        const boards = yield* DesignBoardStore.DesignBoardStore;
        const reopened = yield* boards.open("project-1");
        assert.deepStrictEqual(
          reopened.nodes.map((node) => [node.id, node.x]),
          [["n1", 0]],
        );
        assert.deepStrictEqual(
          reopened.tombstones.map((tombstone) => tombstone.id),
          ["n2"],
        );
        const pulled = yield* boards.pull({
          boardKey: first.boardKey,
          sinceRev: first.appliedRev,
        });
        assert.deepStrictEqual(pulled.changes.nodes, []);
        assert.deepStrictEqual(
          pulled.changes.tombstones.map((tombstone) => tombstone.id),
          ["n2"],
        );
        assert.strictEqual(pulled.serverRev, reopened.serverRev);
      }).pipe(Effect.provide(storeIn(baseDir)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("streams other clients' changes after a marker, and never another board", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-design-board-" });
      yield* Effect.gen(function* () {
        const boards = yield* DesignBoardStore.DesignBoardStore;
        // Reading a board nobody opened neither fails nor creates it.
        const peeked = yield* boards.read("project-1");
        assert.deepStrictEqual([peeked.pages, peeked.nodes], [[], []]);
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(boards.pull({ boardKey: peeked.boardKey, sinceRev: 0 })),
          ),
        );
        const { boardKey, serverRev } = yield* boards.open("project-1");

        const unknown = yield* Effect.exit(boards.pull({ boardKey: "project:other", sinceRev: 0 }));
        assert.isTrue(Exit.isFailure(unknown));

        const subscribed = yield* Deferred.make<void>();
        const received = yield* boards.subscribe({ boardKey, clientId: "client-a" }).pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(subscribed);
        yield* boards.apply({
          boardKey,
          clientId: "client-a",
          changes: changes({ nodes: [rect("own", 10)] }),
        });
        yield* boards.apply({
          boardKey,
          clientId: "client-b",
          changes: changes({ nodes: [rect("theirs", 10)] }),
        });
        const [marker, event] = yield* Fiber.join(received);
        assert.strictEqual(marker?.serverRev, serverRev);
        assert.deepStrictEqual(marker?.changes.nodes, []);
        assert.strictEqual(event?.clientId, "client-b");
        assert.deepStrictEqual(
          event?.changes.nodes.map((node) => node.id),
          ["theirs"],
        );
      }).pipe(Effect.provide(storeIn(baseDir)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("stores an SVG only when the file starts with an svg root", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-design-board-" });
      yield* Effect.gen(function* () {
        const boards = yield* DesignBoardStore.DesignBoardStore;
        const { boardKey } = yield* boards.open("project-1");
        const put = (text: string) =>
          Effect.exit(
            boards.putAsset({
              boardKey,
              mimeType: "image/svg+xml",
              base64: Buffer.from(text).toString("base64"),
            }),
          );
        const mislabeled = yield* put('<!doctype html><html><body><svg width="1" height="1"/>');
        assert.isTrue(Exit.isFailure(mislabeled));
        const svg = yield* put(
          '\uFEFF<?xml version="1.0"?>\n<!-- logo -->\n<!DOCTYPE svg>\n<svg width="40" height="20"/>',
        );
        assert.isTrue(Exit.isSuccess(svg));
        if (Exit.isSuccess(svg)) assert.strictEqual(svg.value.asset.width, 40);
      }).pipe(Effect.provide(storeIn(baseDir)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
