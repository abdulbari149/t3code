import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  createDesignBoardEnvironmentAtoms,
  DESIGN_BOARD_PULL_CLIENT_ID,
} from "@t3tools/client-runtime/state/design-boards";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignAsset, DesignChangeSet } from "@t3tools/contracts/designBoard";
import {
  designRecordsOf,
  emptyDesignChangeSet,
  indexDesignRecords,
  isEmptyDesignChangeSet,
  mergeDesignChangesInto,
} from "@t3tools/shared/designBoard";

import { getMessages, msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";

import { toastManager } from "../ui/toast";

import {
  applyChanges,
  createDesignDoc,
  type DesignClock,
  type DesignDoc,
  makeDesignClock,
  observeChanges,
} from "./engine";

export const designBoardEnvironment = createDesignBoardEnvironmentAtoms(connectionAtomRuntime);

const RETRY_MS = 3_000;
/** Server replies (not lost sockets) this many times in a row mean the batch itself is refused. */
const MAX_REJECTIONS = 3;

/** Ids must work outside secure contexts too (remote LAN clients), where randomUUID is missing. */
export function newDesignClientId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type DesignBoardState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly doc: DesignDoc; readonly unsaved: boolean };

type AssetMime = DesignAsset["mimeType"];
const ASSET_MIME_TYPES: ReadonlySet<string> = new Set<AssetMime>([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
]);

const isDesignAssetMime = (type: string): type is AssetMime => ASSET_MIME_TYPES.has(type);

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/**
 * One open board in one environment: the local doc, the live stream of other clients' changes,
 * and an outbox that keeps unsent edits until the server takes them. Edits apply locally first;
 * the per-record merge rule means a later remote change wins only when it is genuinely newer.
 */
export class DesignBoardClient {
  readonly replicaId = newDesignClientId();
  readonly clock: DesignClock = makeDesignClock();
  private state: DesignBoardState = { status: "loading" };
  private readonly listeners = new Set<() => void>();
  private readonly outbox = indexDesignRecords(emptyDesignChangeSet());
  private abort = new AbortController();
  private sending = false;
  private rejections = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly environmentId: EnvironmentId,
    readonly projectId: string,
  ) {}

  get snapshot(): DesignBoardState {
    return this.state;
  }

  get doc(): DesignDoc | null {
    return this.state.status === "ready" ? this.state.doc : null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(next: DesignBoardState) {
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private setDoc(doc: DesignDoc) {
    this.set({ status: "ready", doc, unsaved: this.hasOutbox() || this.sending });
  }

  private hasOutbox() {
    return !isEmptyDesignChangeSet(designRecordsOf(this.outbox));
  }

  /** Opens (or reopens, after `stop`) the board and follows its stream. */
  async start(): Promise<void> {
    if (this.abort.signal.aborted) this.abort = new AbortController();
    const opened = await runAtomCommand(
      appAtomRegistry,
      designBoardEnvironment.open,
      { environmentId: this.environmentId, input: { projectId: this.projectId } },
      { signal: this.abort.signal },
    );
    if (opened._tag === "Failure") {
      if (isAtomCommandInterrupted(opened)) return;
      const m = await getMessages();
      this.set({
        status: "error",
        message:
          thrownErrorMessage(squashAtomCommandFailure(opened), m) ??
          m(msg("The design board could not be opened.")),
      });
      return;
    }
    const document = opened.value;
    observeChanges(this.clock, document);
    // Edits still waiting for the server stay visible over the freshly opened document.
    this.setDoc(applyChanges(createDesignDoc(document), designRecordsOf(this.outbox)).doc);
    void this.flush();
    void runAtomCommand(
      appAtomRegistry,
      designBoardEnvironment.follow,
      {
        environmentId: this.environmentId,
        boardKey: document.boardKey,
        clientId: this.replicaId,
        sinceRev: document.serverRev,
        incarnation: document.incarnation,
        onEvent: (event) => {
          const doc = this.doc;
          if (!doc) return;
          observeChanges(this.clock, event.changes);
          // `serverRev` restarts with a new server incarnation, so it may go down here.
          this.setDoc(applyChanges(doc, event.changes, event.serverRev).doc);
          const restarted =
            event.clientId === DESIGN_BOARD_PULL_CLIENT_ID && event.serverRev < doc.serverRev;
          if (restarted) this.resendLost(doc, event.changes);
        },
      },
      { signal: this.abort.signal },
    );
  }

  /** Applies locally now and queues the records for the server. */
  apply(changes: DesignChangeSet): void {
    const doc = this.doc;
    if (!doc || isEmptyDesignChangeSet(changes)) return;
    const { doc: next, accepted } = applyChanges(doc, changes);
    mergeDesignChangesInto(this.outbox, accepted);
    this.setDoc(next);
    void this.flush();
  }

  /** Sends a snapshot of the outbox; records leave it only once the server has taken them. */
  private async flush(): Promise<void> {
    const doc = this.doc;
    if (this.sending || !doc || !this.hasOutbox()) return;
    this.sending = true;
    const changes = designRecordsOf(this.outbox);
    const result = await runAtomCommand(
      appAtomRegistry,
      designBoardEnvironment.apply,
      {
        environmentId: this.environmentId,
        input: { boardKey: doc.boardKey, clientId: this.replicaId, changes },
      },
      { signal: this.abort.signal },
    );
    this.sending = false;
    if (result._tag === "Failure" && isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      this.rejections = 0;
      this.ack(changes);
    } else if (!isAtomCommandOutcomeUnknown(result) && ++this.rejections >= MAX_REJECTIONS) {
      // Retrying a batch the server keeps refusing would hold back every later edit forever.
      this.rejections = 0;
      this.ack(changes);
      const m = await getMessages();
      toastManager.add({
        type: "error",
        title: m(msg("Some design changes were not saved")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("The board was reloaded from the last saved version.")),
      });
      void this.reopen();
      return;
    } else {
      this.retryTimer ??= setTimeout(() => {
        this.retryTimer = null;
        void this.flush();
      }, RETRY_MS);
    }
    const current = this.doc;
    if (current) this.setDoc(current);
    if (result._tag === "Success") void this.flush();
  }

  /**
   * After a restart the pull holds the server's whole board; whatever of ours it lacks or holds
   * older was lost unsaved, so it goes back out. Asset records stay out: their bytes may be gone.
   */
  private resendLost(local: DesignDoc, server: DesignChangeSet) {
    const lost = mergeDesignChangesInto(indexDesignRecords(server), designRecordsOf(local.records));
    const changes = { ...lost, assets: [] };
    if (isEmptyDesignChangeSet(changes)) return;
    mergeDesignChangesInto(this.outbox, changes);
    void this.flush();
  }

  /** Drops sent records unless a newer edit replaced them while the batch was in flight. */
  private ack(sent: DesignChangeSet) {
    for (const key of ["pages", "nodes", "tombstones", "assets"] as const) {
      const map = this.outbox[key] as Map<string, unknown>;
      for (const record of sent[key]) {
        if (map.get(record.id) === record) map.delete(record.id);
      }
    }
  }

  private async reopen(): Promise<void> {
    this.abort.abort();
    await this.start();
  }

  async putAsset(file: File): Promise<DesignAsset | { readonly error: string }> {
    const m = await getMessages();
    const doc = this.doc;
    if (!doc) return { error: m(msg("The design board is still opening.")) };
    const mimeType = file.type;
    if (!isDesignAssetMime(mimeType)) {
      return { error: m(msg("Use a PNG, JPEG, GIF, WebP or SVG image.")) };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await runAtomCommand(
      appAtomRegistry,
      designBoardEnvironment.putAsset,
      {
        environmentId: this.environmentId,
        input: { boardKey: doc.boardKey, mimeType, base64: toBase64(bytes) },
      },
      { signal: this.abort.signal },
    );
    if (result._tag === "Failure") {
      return {
        error:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("The image could not be added.")),
      };
    }
    return result.value.asset;
  }

  /** Copies image bytes from another board (any environment) onto this one; ids are content hashes. */
  async copyAsset(
    source: { readonly environmentId: EnvironmentId; readonly boardKey: string },
    assetId: string,
  ): Promise<DesignAsset | null> {
    const doc = this.doc;
    if (!doc) return null;
    const bytes = await runAtomCommand(
      appAtomRegistry,
      designBoardEnvironment.getAsset,
      { environmentId: source.environmentId, input: { boardKey: source.boardKey, assetId } },
      { signal: this.abort.signal },
    );
    if (bytes._tag === "Failure") return null;
    const put = await runAtomCommand(
      appAtomRegistry,
      designBoardEnvironment.putAsset,
      {
        environmentId: this.environmentId,
        input: {
          boardKey: doc.boardKey,
          mimeType: bytes.value.mimeType,
          base64: bytes.value.base64,
        },
      },
      { signal: this.abort.signal },
    );
    return put._tag === "Success" && put.value.asset.id === assetId ? put.value.asset : null;
  }

  stop(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    // Everything not yet acknowledged, including a batch still in flight, goes out once more
    // (merging is idempotent); only the stream and pending reads stop.
    const doc = this.doc;
    if (doc && this.hasOutbox()) {
      void runAtomCommand(appAtomRegistry, designBoardEnvironment.apply, {
        environmentId: this.environmentId,
        input: {
          boardKey: doc.boardKey,
          clientId: this.replicaId,
          changes: designRecordsOf(this.outbox),
        },
      });
    }
    this.abort.abort();
  }
}
