import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DESIGN_ASSET_MAX_BYTES,
  DESIGN_BOARD_MAX_NODES,
  type DesignAsset,
  DesignBoardApplyInput,
  DesignBoardDocument,
  DesignBoardPullInput,
  type DesignBoardStreamEvent,
  type DesignChangeSet,
  type DesignPage,
} from "@t3tools/contracts/designBoard";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  designRecordsOf,
  emptyDesignChangeSet,
  indexDesignRecords,
  isEmptyDesignChangeSet,
  mergeDesignChangesInto,
  type DesignRecordIndex,
} from "@t3tools/shared/designBoard";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Duration from "effect/Duration";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import {
  designAssetFileName,
  designAssetIdOf,
  designBoardDirName,
  newDesignBoardIncarnation,
} from "./designBoardPaths.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";

class DesignBoardProjectNotFoundError extends Schema.TaggedError<DesignBoardProjectNotFoundError>()(
  "DesignBoardProjectNotFoundError",
  { projectId: Schema.String },
) {
  override get message(): string {
    return "The project was not found.";
  }
}

class DesignBoardNotOpenError extends Schema.TaggedError<DesignBoardNotOpenError>()(
  "DesignBoardNotOpenError",
  {},
) {
  override get message(): string {
    return "This design board does not exist here. Open it from its project first.";
  }
}

class DesignBoardRejectedError extends Schema.TaggedError<DesignBoardRejectedError>()(
  "DesignBoardRejectedError",
  {
    reason: Schema.Literals([
      "too-many-nodes",
      "asset-too-large",
      "asset-unreadable",
      "asset-not-found",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "too-many-nodes":
        return `A design board holds at most ${DESIGN_BOARD_MAX_NODES} layers.`;
      case "asset-too-large":
        return `Images on a design board can be at most ${DESIGN_ASSET_MAX_BYTES / (1024 * 1024)} MB.`;
      case "asset-unreadable":
        return "The image is not a valid file of the type it was sent as.";
      case "asset-not-found":
        return "The image is not stored on this design board.";
    }
  }
}

class DesignBoardStorageError extends Schema.TaggedError<DesignBoardStorageError>()(
  "DesignBoardStorageError",
  {
    operation: Schema.Literals(["resolve", "load", "save", "write-asset", "read-asset"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Design board storage failed during '${this.operation}'.`;
  }
}

export type DesignBoardStoreError =
  | DesignBoardProjectNotFoundError
  | DesignBoardNotOpenError
  | DesignBoardRejectedError
  | DesignBoardStorageError;

const StoredBoard = Schema.Struct({
  ...DesignBoardDocument.fields,
  /** Server rev at which each page, node or tombstone id last changed. */
  recordRevs: Schema.Record(Schema.String, Schema.Finite),
  assetRevs: Schema.Record(Schema.String, Schema.Finite),
});
const StoredBoardJson = Schema.fromJsonString(StoredBoard);
const decodeStoredBoard = Schema.decodeUnknownEffect(StoredBoardJson);
const encodeStoredBoard = Schema.encodeEffect(StoredBoardJson);

const PERSIST_DELAY = "750 millis";
// Acknowledged edits live only in memory until a save lands, so a failed save keeps retrying.
const SAVE_RETRY = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
);

/** Every machine creates the same first page, so two first opens of a shared board merge into one. */
const DEFAULT_PAGE: DesignPage = {
  id: "page-default",
  name: "Page 1",
  order: "a0",
  rev: { at: 0, by: "default" },
};

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>, offset = 0) =>
  prefix.every((byte, index) => bytes[offset + index] === byte);

const SVG_SNIFF_BYTES = 4096;
/** The root `<svg>` tag, after only whitespace, processing instructions, comments and a doctype. */
const SVG_ROOT_TAG =
  /^\s*(?:(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE\s[^>[]*(?:\[[\s\S]*?\])?\s*>)\s*)*(<svg\b[^>]*>)/i;

function sniffSvgDimensions(bytes: Uint8Array) {
  // TextDecoder drops a leading BOM.
  const head = new TextDecoder().decode(bytes.subarray(0, SVG_SNIFF_BYTES));
  const tag = SVG_ROOT_TAG.exec(head)?.[1];
  if (tag === undefined) return null;
  const attribute = (name: string) =>
    new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, "i").exec(tag)?.[1];
  const width = Number(attribute("width"));
  const height = Number(attribute("height"));
  if (width > 0 && height > 0) return { width, height };
  const viewBox = /\sviewBox\s*=\s*["']([^"']+)["']/i
    .exec(tag)?.[1]
    ?.trim()
    .split(/[\s,]+/);
  const [vbWidth, vbHeight] = [Number(viewBox?.[2]), Number(viewBox?.[3])];
  if (vbWidth > 0 && vbHeight > 0) return { width: vbWidth, height: vbHeight };
  // A browser lays out an SVG without a size at 300 × 150.
  return { width: 300, height: 150 };
}

/** Width and height when the bytes are really the claimed type, else null. */
function sniffImage(bytes: Uint8Array, mimeType: DesignAsset["mimeType"]) {
  const matches =
    mimeType === "image/png"
      ? startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])
      : mimeType === "image/jpeg"
        ? startsWith(bytes, [0xff, 0xd8, 0xff])
        : mimeType === "image/gif"
          ? startsWith(bytes, [0x47, 0x49, 0x46, 0x38])
          : mimeType === "image/webp"
            ? startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
              startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
            : true;
  if (!matches) return null;
  return mimeType === "image/svg+xml" ? sniffSvgDimensions(bytes) : readImageDimensions(bytes);
}

interface Board {
  readonly key: string;
  readonly dir: string;
  readonly records: DesignRecordIndex;
  readonly recordRevs: Map<string, number>;
  readonly assetRevs: Map<string, number>;
  readonly events: PubSub.PubSub<DesignBoardStreamEvent>;
  /** New on every load: revs written after the last save are lost on a crash and reused. */
  readonly incarnation: string;
  serverRev: number;
  dirty: boolean;
  saveScheduled: boolean;
}

const documentOf = (board: Board): DesignBoardDocument => ({
  version: 2,
  boardKey: board.key,
  ...designRecordsOf(board.records),
  serverRev: board.serverRev,
  incarnation: board.incarnation,
});

export class DesignBoardStore extends Context.Service<
  DesignBoardStore,
  {
    /** The repository grouping key of the project, or `project:<projectId>` without one. */
    readonly boardKeyFor: (projectId: string) => Effect.Effect<string, DesignBoardStoreError>;
    /** Creates the board with one page on first open. */
    readonly open: (projectId: string) => Effect.Effect<DesignBoardDocument, DesignBoardStoreError>;
    /** Like `open`, but a board nobody has opened reads as empty and is not created. */
    readonly read: (projectId: string) => Effect.Effect<DesignBoardDocument, DesignBoardStoreError>;
    readonly apply: (
      input: typeof DesignBoardApplyInput.Type,
    ) => Effect.Effect<{ readonly serverRev: number }, DesignBoardStoreError>;
    readonly pull: (input: typeof DesignBoardPullInput.Type) => Effect.Effect<
      {
        readonly changes: DesignChangeSet;
        readonly serverRev: number;
      },
      DesignBoardStoreError
    >;
    /**
     * Accepted changes from other clients. The first event has no changes and carries the
     * server rev at subscribe time, so a client can pull what it missed before it.
     */
    readonly subscribe: (input: {
      readonly boardKey: string;
      readonly clientId: string;
    }) => Stream.Stream<DesignBoardStreamEvent, DesignBoardStoreError>;
    readonly putAsset: (input: {
      readonly boardKey: string;
      readonly mimeType: DesignAsset["mimeType"];
      readonly base64: string;
    }) => Effect.Effect<{ readonly asset: DesignAsset }, DesignBoardStoreError>;
    readonly getAsset: (input: {
      readonly boardKey: string;
      readonly assetId: string;
    }) => Effect.Effect<
      { readonly mimeType: DesignAsset["mimeType"]; readonly base64: string },
      DesignBoardStoreError
    >;
  }
>()("t3/design/DesignBoardStore") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const enrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
  const lock = yield* KeyedLock.make<string>();
  const saveLock = yield* KeyedLock.make<string>();
  const saves = yield* FiberSet.make<void, never>();
  const boards = new Map<string, Board>();
  const designDir = path.join(config.stateDir, "design");

  const boardFile = (board: Pick<Board, "dir">) => path.join(board.dir, "board.json");
  const assetFile = (board: Pick<Board, "dir">, asset: Pick<DesignAsset, "id" | "mimeType">) =>
    path.join(board.dir, "assets", designAssetFileName(asset.id, asset.mimeType));

  const storageError =
    (operation: DesignBoardStorageError["operation"]) =>
    (cause: unknown): DesignBoardStorageError =>
      new DesignBoardStorageError({ operation, cause });

  const boardKeyFor: DesignBoardStore["Service"]["boardKeyFor"] = Effect.fn(
    "DesignBoardStore.boardKeyFor",
  )(function* (projectId) {
    const project = yield* projects
      .getById(ProjectId.make(projectId))
      .pipe(Effect.mapError(storageError("resolve")));
    if (Option.isNone(project)) return yield* new DesignBoardProjectNotFoundError({ projectId });
    // Waits for the identity lookup, so a first open never files the board under the fallback key.
    const identity = yield* enrichment.readRepositoryIdentity(project.value.workspaceRoot);
    return identity === null ? `project:${projectId}` : repositoryGroupingKeyOf(identity);
  });

  /** Runs under the board's lock. `create` makes a missing board instead of failing. */
  const load = Effect.fn("DesignBoardStore.load")(function* (boardKey: string, create: boolean) {
    const cached = boards.get(boardKey);
    if (cached !== undefined) return cached;
    const dir = path.join(designDir, designBoardDirName(boardKey));
    const contents = yield* fs.readFileString(path.join(dir, "board.json")).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError(storageError("load")),
    );
    if (Option.isNone(contents) && !create) return yield* new DesignBoardNotOpenError({});
    // A file that fails to decode is never replaced, so a bad write cannot erase a board.
    const stored = Option.isSome(contents)
      ? yield* decodeStoredBoard(contents.value).pipe(Effect.mapError(storageError("load")))
      : undefined;
    const board: Board = {
      key: boardKey,
      dir,
      records: indexDesignRecords(stored ?? { ...emptyDesignChangeSet(), pages: [DEFAULT_PAGE] }),
      recordRevs: new Map(
        stored ? Object.entries(stored.recordRevs) : [[DEFAULT_PAGE.id, 1] as const],
      ),
      assetRevs: new Map(stored ? Object.entries(stored.assetRevs) : []),
      events: yield* PubSub.unbounded<DesignBoardStreamEvent>(),
      incarnation: newDesignBoardIncarnation(),
      serverRev: stored?.serverRev ?? 1,
      dirty: stored === undefined,
      saveScheduled: false,
    };
    boards.set(boardKey, board);
    if (board.dirty) yield* scheduleSave(board);
    return board;
  });

  const save = Effect.fn("DesignBoardStore.save")(function* (board: Board) {
    // Snapshot under the board lock, write under a separate one, so edits keep flowing while
    // the file is written and writes land in order.
    yield* saveLock.withLock(
      board.key,
      Effect.gen(function* () {
        const snapshot = yield* lock.withLock(
          board.key,
          Effect.sync(() => {
            if (!board.dirty) return undefined;
            board.dirty = false;
            const { incarnation: _incarnation, ...document } = documentOf(board);
            return {
              ...document,
              recordRevs: Object.fromEntries(board.recordRevs),
              assetRevs: Object.fromEntries(board.assetRevs),
            };
          }),
        );
        if (snapshot === undefined) return;
        const contents = yield* encodeStoredBoard(snapshot).pipe(
          Effect.tapError(() => Effect.sync(() => void (board.dirty = true))),
          Effect.mapError(storageError("save")),
        );
        yield* writeFileStringAtomically({ filePath: boardFile(board), contents }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.tapError(() => Effect.sync(() => void (board.dirty = true))),
          Effect.mapError(storageError("save")),
        );
      }),
    );
  });

  /** One pending save per board. It retries until written, then reschedules if edited meanwhile. */
  const scheduleSave = (board: Board): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (board.saveScheduled) return Effect.void;
      board.saveScheduled = true;
      return FiberSet.run(
        saves,
        Effect.sleep(PERSIST_DELAY).pipe(
          Effect.andThen(save(board)),
          Effect.tapError((error) => Effect.logError("Failed to save a design board.", error)),
          // oxlint-disable-next-line t3code/no-unbounded-retry -- unsaved edits live only in memory; the capped backoff runs until the saves fiber set closes
          Effect.retry(SAVE_RETRY),
          Effect.andThen(
            Effect.suspend(() => {
              board.saveScheduled = false;
              return board.dirty ? scheduleSave(board) : Effect.void;
            }),
          ),
          Effect.ignore,
        ),
      ).pipe(Effect.asVoid);
    });

  yield* Effect.addFinalizer(() =>
    Effect.forEach(boards.values(), (board) => save(board).pipe(Effect.ignore({ log: true })), {
      discard: true,
    }),
  );

  /** Records the accepted changes at a new server rev, broadcasts them, and schedules a save. */
  const commit = Effect.fn("DesignBoardStore.commit")(function* (
    board: Board,
    clientId: string,
    accepted: DesignChangeSet,
  ) {
    if (isEmptyDesignChangeSet(accepted)) return;
    const serverRev = board.serverRev + 1;
    board.serverRev = serverRev;
    for (const record of [...accepted.pages, ...accepted.nodes, ...accepted.tombstones]) {
      board.recordRevs.set(record.id, serverRev);
    }
    for (const asset of accepted.assets) board.assetRevs.set(asset.id, serverRev);
    board.dirty = true;
    yield* PubSub.publish(board.events, { clientId, changes: accepted, serverRev });
    yield* scheduleSave(board);
  });

  const open: DesignBoardStore["Service"]["open"] = Effect.fn("DesignBoardStore.open")(
    function* (projectId) {
      const boardKey = yield* boardKeyFor(projectId);
      return yield* lock.withLock(boardKey, Effect.map(load(boardKey, true), documentOf));
    },
  );

  const read: DesignBoardStore["Service"]["read"] = Effect.fn("DesignBoardStore.read")(
    function* (projectId) {
      const boardKey = yield* boardKeyFor(projectId);
      return yield* lock.withLock(boardKey, Effect.map(load(boardKey, false), documentOf)).pipe(
        Effect.catchTags({
          DesignBoardNotOpenError: () =>
            Effect.succeed<DesignBoardDocument>({
              version: 2,
              boardKey,
              ...emptyDesignChangeSet(),
              serverRev: 0,
            }),
        }),
      );
    },
  );

  const apply: DesignBoardStore["Service"]["apply"] = Effect.fn("DesignBoardStore.apply")(
    function* ({ boardKey, clientId, changes }) {
      return yield* lock.withLock(
        boardKey,
        Effect.gen(function* () {
          const board = yield* load(boardKey, false);
          const added = new Set(
            changes.nodes.map((node) => node.id).filter((id) => !board.records.nodes.has(id)),
          );
          if (board.records.nodes.size + added.size > DESIGN_BOARD_MAX_NODES) {
            return yield* new DesignBoardRejectedError({ reason: "too-many-nodes" });
          }
          // An asset record arrives with its bytes through putAsset; one without bytes is dropped.
          const assets = yield* Effect.filter(changes.assets, (asset) =>
            fs.exists(assetFile(board, asset)).pipe(Effect.orElseSucceed(() => false)),
          );
          const accepted = mergeDesignChangesInto(board.records, { ...changes, assets });
          yield* commit(board, clientId, accepted);
          return { serverRev: board.serverRev };
        }),
      );
    },
  );

  const pull: DesignBoardStore["Service"]["pull"] = Effect.fn("DesignBoardStore.pull")(function* ({
    boardKey,
    sinceRev,
  }) {
    return yield* lock.withLock(
      boardKey,
      Effect.gen(function* () {
        const board = yield* load(boardKey, false);
        const newer = (revs: Map<string, number>) => (record: { readonly id: string }) =>
          (revs.get(record.id) ?? 0) > sinceRev;
        const { pages, nodes, tombstones, assets } = designRecordsOf(board.records);
        return {
          changes: {
            pages: pages.filter(newer(board.recordRevs)),
            nodes: nodes.filter(newer(board.recordRevs)),
            tombstones: tombstones.filter(newer(board.recordRevs)),
            assets: assets.filter(newer(board.assetRevs)),
          },
          serverRev: board.serverRev,
        };
      }),
    );
  });

  const subscribe: DesignBoardStore["Service"]["subscribe"] = ({ boardKey, clientId }) =>
    Stream.unwrap(
      lock.withLock(
        boardKey,
        Effect.gen(function* () {
          const board = yield* load(boardKey, false);
          const subscription = yield* PubSub.subscribe(board.events);
          return Stream.concat(
            Stream.make({
              clientId,
              changes: emptyDesignChangeSet(),
              serverRev: board.serverRev,
              incarnation: board.incarnation,
            }),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((event) => event.clientId !== clientId),
            ),
          );
        }),
      ),
    );

  const putAsset: DesignBoardStore["Service"]["putAsset"] = Effect.fn("DesignBoardStore.putAsset")(
    function* ({ boardKey, mimeType, base64 }) {
      const bytes = Buffer.from(base64, "base64");
      if (bytes.byteLength > DESIGN_ASSET_MAX_BYTES) {
        return yield* new DesignBoardRejectedError({ reason: "asset-too-large" });
      }
      const size = sniffImage(bytes, mimeType);
      if (bytes.byteLength === 0 || size === null) {
        return yield* new DesignBoardRejectedError({ reason: "asset-unreadable" });
      }
      const asset: DesignAsset = {
        id: designAssetIdOf(bytes),
        mimeType,
        width: size.width,
        height: size.height,
        byteLength: bytes.byteLength,
      };
      return yield* lock.withLock(
        boardKey,
        Effect.gen(function* () {
          const board = yield* load(boardKey, false);
          const target = assetFile(board, asset);
          if (!(yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false)))) {
            const temporary = `${target}.tmp`;
            yield* fs
              .makeDirectory(path.dirname(target), { recursive: true })
              .pipe(
                Effect.andThen(fs.writeFile(temporary, bytes)),
                Effect.andThen(fs.rename(temporary, target)),
                Effect.mapError(storageError("write-asset")),
              );
          }
          const accepted = mergeDesignChangesInto(board.records, {
            ...emptyDesignChangeSet(),
            assets: [asset],
          });
          yield* commit(board, "server", accepted);
          return { asset: board.records.assets.get(asset.id) ?? asset };
        }),
      );
    },
  );

  const getAsset: DesignBoardStore["Service"]["getAsset"] = Effect.fn("DesignBoardStore.getAsset")(
    function* ({ boardKey, assetId }) {
      const board = yield* lock.withLock(boardKey, load(boardKey, false));
      const asset = board.records.assets.get(assetId);
      if (asset === undefined) {
        return yield* new DesignBoardRejectedError({ reason: "asset-not-found" });
      }
      const bytes = yield* fs
        .readFile(assetFile(board, asset))
        .pipe(
          Effect.mapError((error) =>
            error.reason._tag === "NotFound"
              ? new DesignBoardRejectedError({ reason: "asset-not-found" })
              : storageError("read-asset")(error),
          ),
        );
      return { mimeType: asset.mimeType, base64: Buffer.from(bytes).toString("base64") };
    },
  );

  return DesignBoardStore.of({
    boardKeyFor,
    open,
    read,
    apply,
    pull,
    subscribe,
    putAsset,
    getAsset,
  });
});

export const layer = Layer.effect(DesignBoardStore, make);
