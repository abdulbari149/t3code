import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesignAsset,
  DesignBoardStreamEvent,
  DesignChangeSet,
} from "@t3tools/contracts/designBoard";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  designRecordsOf,
  emptyDesignChangeSet,
  indexDesignRecords,
  isEmptyDesignChangeSet,
  mergeDesignChangesInto,
  type DesignRecordIndex,
} from "@t3tools/shared/designBoard";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { subscribe } from "../rpc/client.ts";
import { followStreamInEnvironment } from "./environmentStreams.ts";
import { createEnvironmentRpcCommand, createRuntimeCommand } from "./runtime.ts";

/** `clientId` of an event built from a catch-up pull rather than received live. */
export const DESIGN_BOARD_PULL_CLIENT_ID = "pull";

export interface DesignBoardFollowInput {
  readonly environmentId: EnvironmentId;
  readonly boardKey: string;
  /** This editor's id; its own applies are not echoed back. */
  readonly clientId: string;
  /** The `serverRev` of the document `open` returned. */
  readonly sinceRev: number;
  /** The `incarnation` of the document `open` returned, so a server restart is never missed. */
  readonly incarnation?: string | undefined;
  /** Called once per batch of accepted changes from other clients, in order. */
  readonly onEvent: (event: DesignBoardStreamEvent) => void;
}

export interface DesignBoardSyncTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
}

export interface DesignBoardSyncStatus {
  readonly boardKey: string | null;
  /** Environments whose board is open and relayed. */
  readonly joined: ReadonlyArray<EnvironmentId>;
  /** Joined environments with changes not yet delivered, usually because they are offline. */
  readonly behind: ReadonlyArray<EnvironmentId>;
  /** Environments that could not be opened, or hold a different board. */
  readonly failed: ReadonlyArray<EnvironmentId>;
}

export interface DesignBoardSyncInput {
  readonly targets: ReadonlyArray<DesignBoardSyncTarget>;
  /** Unique per sync session, so each environment does not echo the relayed changes back. */
  readonly clientId: string;
  readonly onStatus?: (status: DesignBoardSyncStatus) => void;
}

const APPLY_CHUNK = 500;
const OPEN_RETRIES = 60;

const recordCount = (index: DesignRecordIndex) =>
  index.pages.size + index.nodes.size + index.tombstones.size + index.assets.size;

const takeAll = (index: DesignRecordIndex) => {
  const records = designRecordsOf(index);
  index.pages.clear();
  index.nodes.clear();
  index.tombstones.clear();
  index.assets.clear();
  return records;
};

function* chunksOf(changes: DesignChangeSet): Generator<DesignChangeSet> {
  for (const key of ["tombstones", "pages", "nodes"] as const) {
    for (let start = 0; start < changes[key].length; start += APPLY_CHUNK) {
      yield { ...emptyDesignChangeSet(), [key]: changes[key].slice(start, start + APPLY_CHUNK) };
    }
  }
}

const retryDelayMs = (failures: number) => Math.min(30_000, 1_000 * 2 ** Math.min(failures, 5));
const PULL_RETRY = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
);

export function createDesignBoardEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const open = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:design-boards:open",
    tag: WS_METHODS.designBoardsOpen,
  });
  const apply = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:design-boards:apply",
    tag: WS_METHODS.designBoardsApply,
  });
  const pull = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:design-boards:pull",
    tag: WS_METHODS.designBoardsPull,
  });
  const putAsset = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:design-boards:put-asset",
    tag: WS_METHODS.designBoardsPutAsset,
  });
  const getAsset = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:design-boards:get-asset",
    tag: WS_METHODS.designBoardsGetAsset,
  });

  /**
   * Live changes from other clients. The server opens each (re)subscription with an empty
   * event at its current rev; when that is ahead of what this client has, the gap is pulled
   * and emitted as one event. A new incarnation (or a rev behind ours) means the server
   * restarted and may have lost and reused revs, so everything is pulled again.
   */
  const events = (
    registry: AtomRegistry.AtomRegistry,
    input: Omit<DesignBoardFollowInput, "onEvent">,
  ) =>
    followStreamInEnvironment(
      input.environmentId,
      Stream.suspend(() => {
        let known = input.sinceRev;
        let incarnation = input.incarnation;
        return subscribe(WS_METHODS.designBoardsSubscribe, {
          boardKey: input.boardKey,
          clientId: input.clientId,
        }).pipe(
          Stream.mapEffect((event) => {
            if (!isEmptyDesignChangeSet(event.changes)) {
              // Queued while a catch-up pull ran, which already delivered it.
              if (event.serverRev <= known) return Effect.succeed([]);
              known = event.serverRev;
              return Effect.succeed([event]);
            }
            const restarted =
              event.serverRev < known ||
              (incarnation !== undefined &&
                event.incarnation !== undefined &&
                event.incarnation !== incarnation);
            if (!restarted && event.serverRev <= known) {
              incarnation = event.incarnation ?? incarnation;
              return Effect.succeed([]);
            }
            return pull
              .run(registry, {
                environmentId: input.environmentId,
                input: { boardKey: input.boardKey, sinceRev: restarted ? 0 : known },
              })
              .pipe(
                // oxlint-disable-next-line t3code/no-unbounded-retry -- a missed pull leaves the board stale; the capped backoff runs until the subscription is interrupted
                Effect.retry(PULL_RETRY),
                Effect.map((result) => {
                  known = restarted ? result.serverRev : Math.max(known, result.serverRev);
                  incarnation = event.incarnation ?? incarnation;
                  return isEmptyDesignChangeSet(result.changes)
                    ? []
                    : [{ clientId: DESIGN_BOARD_PULL_CLIENT_ID, ...result }];
                }),
              );
          }),
          Stream.flattenIterable,
        );
      }),
    );

  const follow = createRuntimeCommand(runtime, {
    label: "environment-data:design-boards:follow",
    execute: (input: DesignBoardFollowInput, registry) =>
      events(registry, input).pipe(
        Stream.runForEach((event) => Effect.sync(() => input.onEvent(event))),
      ),
  });

  /**
   * Relays one board between environments that share its board key, until interrupted. It
   * keeps the union of every environment's records and delivers to each what it lacks, retrying
   * while an environment is offline. Nothing travels between servers directly.
   */
  const runSync = Effect.fn("DesignBoardSync.run")(function* (
    input: DesignBoardSyncInput,
    registry: AtomRegistry.AtomRegistry,
  ) {
    const hub = indexDesignRecords(emptyDesignChangeSet());
    const joined = new Set<EnvironmentId>();
    const failed = new Set<EnvironmentId>();
    let boardKey: string | null = null;
    const lanes = new Map<
      EnvironmentId,
      {
        readonly pending: DesignRecordIndex;
        readonly assets: Set<string>;
        readonly wake: Queue.Queue<void>;
      }
    >();
    for (const target of input.targets) {
      lanes.set(target.environmentId, {
        pending: indexDesignRecords(emptyDesignChangeSet()),
        assets: new Set(),
        wake: yield* Queue.dropping<void>(1),
      });
    }

    const report = () =>
      input.onStatus?.({
        boardKey,
        joined: [...joined],
        behind: [...joined].filter((id) => recordCount(lanes.get(id)!.pending) > 0),
        failed: [...failed],
      });

    const distribute = Effect.fnUntraced(function* (
      source: EnvironmentId,
      changes: DesignChangeSet,
    ) {
      for (const asset of changes.assets) lanes.get(source)!.assets.add(asset.id);
      const accepted = mergeDesignChangesInto(hub, changes);
      if (isEmptyDesignChangeSet(accepted)) return;
      for (const id of joined) {
        if (id === source) continue;
        const lane = lanes.get(id)!;
        mergeDesignChangesInto(lane.pending, accepted);
        yield* Queue.offer(lane.wake, undefined);
      }
      report();
    });

    /** Copies an asset's bytes from any joined environment that has them. */
    const transferAsset = Effect.fnUntraced(function* (
      environmentId: EnvironmentId,
      assetId: string,
    ) {
      const key = boardKey!;
      for (const [sourceId, source] of lanes) {
        if (sourceId === environmentId || !joined.has(sourceId) || !source.assets.has(assetId)) {
          continue;
        }
        const copied = yield* getAsset
          .run(registry, { environmentId: sourceId, input: { boardKey: key, assetId } })
          .pipe(
            Effect.flatMap((bytes) =>
              putAsset.run(registry, {
                environmentId,
                input: { boardKey: key, mimeType: bytes.mimeType, base64: bytes.base64 },
              }),
            ),
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        if (copied) return true;
      }
      return false;
    });

    /**
     * Delivers the records, and the bytes of the batch's assets best-effort first. Returns the
     * assets still missing, so an unreachable image never holds back unrelated edits.
     */
    const send = Effect.fnUntraced(function* (
      environmentId: EnvironmentId,
      batch: DesignChangeSet,
    ) {
      const lane = lanes.get(environmentId)!;
      const key = boardKey!;
      const missing: DesignAsset[] = [];
      for (const asset of batch.assets) {
        if (lane.assets.has(asset.id)) continue;
        if (yield* transferAsset(environmentId, asset.id)) lane.assets.add(asset.id);
        else missing.push(asset);
      }
      for (const changes of chunksOf(batch)) {
        yield* apply.run(registry, {
          environmentId,
          input: { boardKey: key, clientId: input.clientId, changes },
        });
      }
      return missing;
    });

    const deliver = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
      const lane = lanes.get(environmentId)!;
      let failures = 0;
      while (true) {
        yield* Queue.take(lane.wake);
        const batch = takeAll(lane.pending);
        const exit = yield* Effect.exit(send(environmentId, batch));
        if (Exit.isSuccess(exit) && exit.value.length === 0) {
          failures = 0;
        } else {
          // Merging back is safe: anything newer that arrived meanwhile still wins.
          mergeDesignChangesInto(
            lane.pending,
            Exit.isSuccess(exit) ? { ...emptyDesignChangeSet(), assets: exit.value } : batch,
          );
          failures += 1;
          const retry = Effect.sleep(retryDelayMs(failures)).pipe(
            Effect.andThen(Queue.offer(lane.wake, undefined)),
          );
          // Only missing images wait in the background, so new edits still go out at once.
          if (Exit.isSuccess(exit)) yield* Effect.forkChild(retry);
          else yield* retry;
        }
        report();
      }
    });

    const join = Effect.fnUntraced(function* (target: DesignBoardSyncTarget) {
      const { environmentId } = target;
      const doc = yield* open
        .run(registry, { environmentId, input: { projectId: target.projectId } })
        .pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: OPEN_RETRIES }));
      boardKey ??= doc.boardKey;
      if (doc.boardKey !== boardKey) return yield* Effect.fail("different board" as const);
      const lane = lanes.get(environmentId)!;
      mergeDesignChangesInto(lane.pending, designRecordsOf(hub));
      joined.add(environmentId);
      yield* distribute(environmentId, doc);
      yield* Queue.offer(lane.wake, undefined);
      report();
      yield* Effect.all(
        [
          deliver(environmentId),
          events(registry, {
            environmentId,
            boardKey: doc.boardKey,
            clientId: input.clientId,
            sinceRev: doc.serverRev,
            incarnation: doc.incarnation,
          }).pipe(Stream.runForEach((event) => distribute(environmentId, event.changes))),
        ],
        { concurrency: "unbounded", discard: true },
      );
    });

    yield* Effect.forEach(
      input.targets,
      (target) =>
        join(target).pipe(
          Effect.catchCause(() =>
            Effect.sync(() => {
              joined.delete(target.environmentId);
              failed.add(target.environmentId);
              report();
            }),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );
  });

  const sync = createRuntimeCommand(runtime, {
    label: "environment-data:design-boards:sync",
    execute: (input: DesignBoardSyncInput, registry) => runSync(input, registry),
  });

  return { open, apply, pull, putAsset, getAsset, follow, sync };
}
