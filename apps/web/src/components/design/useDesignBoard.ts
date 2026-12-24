import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { DesignBoardSyncStatus } from "@t3tools/client-runtime/state/design-boards";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProjects } from "~/state/entities";
import { useEnvironments } from "~/state/environments";

import type { DesignSyncPeer } from "./DesignTopBar";
import { DesignBoardClient, designBoardEnvironment, newDesignClientId } from "./designBoardClient";

/**
 * Opens the project's board and keeps it live. This is the only place the design UI talks to the
 * server, so the canvas works on a plain `DesignBoardClient`.
 */
export function useDesignBoard(environmentId: EnvironmentId, projectId: string) {
  // The panel is keyed by environment and project, so one board serves its whole lifetime.
  const [board] = useState(() => new DesignBoardClient(environmentId, projectId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the board over RPC and follows its live stream while the panel is mounted
  useEffect(() => {
    void board.start();
    return () => board.stop();
  }, [board]);
  const state = useSyncExternalStore(
    (callback) => board.subscribe(callback),
    () => board.snapshot,
  );
  return { board, state };
}

const SyncedEnvironments = Schema.Array(Schema.String);

/**
 * Other connected machines with a project of the same repository, and the user's per-board choice
 * to relay the board to them. Relaying runs in this board while the board is open; nothing is
 * sent to a machine the user did not turn on.
 */
export function useDesignBoardSync(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly boardKey: string | null;
}) {
  const projects = useProjects();
  const { environments } = useEnvironments();
  const [enabledIds, setEnabledIds] = useLocalStorage(
    `t3code.designSync.${input.boardKey ?? "none"}`,
    [] as readonly string[],
    SyncedEnvironments,
  );
  const [status, setStatus] = useState<DesignBoardSyncStatus | null>(null);

  const current = projects.find(
    (project) => project.environmentId === input.environmentId && project.id === input.projectId,
  );
  const repositoryKey = current?.repositoryIdentity
    ? repositoryGroupingKeyOf(current.repositoryIdentity)
    : null;
  const candidates =
    repositoryKey === null
      ? []
      : projects.filter(
          (project) =>
            project.environmentId !== input.environmentId &&
            project.repositoryIdentity != null &&
            repositoryGroupingKeyOf(project.repositoryIdentity) === repositoryKey,
        );
  const connected = new Map(
    environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => [environment.environmentId, environment.label] as const),
  );
  const byEnvironment = new Map<EnvironmentId, (typeof candidates)[number]>();
  for (const project of candidates) {
    if (!byEnvironment.has(project.environmentId))
      byEnvironment.set(project.environmentId, project);
  }
  const peers: DesignSyncPeer[] = [...byEnvironment.values()]
    .filter(
      (project) =>
        connected.has(project.environmentId) || enabledIds.includes(project.environmentId),
    )
    .map((project) => ({
      environmentId: project.environmentId,
      label: connected.get(project.environmentId) ?? project.environmentId,
      enabled: enabledIds.includes(project.environmentId),
      status: !connected.has(project.environmentId)
        ? "offline"
        : status?.behind.includes(project.environmentId)
          ? "syncing"
          : status?.joined.includes(project.environmentId)
            ? "synced"
            : "syncing",
    }));
  const targets = peers
    .filter((peer) => peer.enabled)
    .map((peer) => ({
      environmentId: peer.environmentId as EnvironmentId,
      projectId: byEnvironment.get(peer.environmentId as EnvironmentId)!.id,
    }));
  const targetKey = targets
    .map((target) => `${target.environmentId}:${target.projectId}`)
    .join(",");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- relays the board between the environments the user turned on, and stops when they are turned off
  useEffect(() => {
    if (targetKey === "") return;
    const abort = new AbortController();
    const relayTargets = [
      { environmentId: input.environmentId, projectId: input.projectId },
      ...targetKey.split(",").map((entry) => {
        const [environmentId, projectId] = entry.split(":");
        return { environmentId: environmentId as EnvironmentId, projectId: projectId! };
      }),
    ];
    void runAtomCommand(
      appAtomRegistry,
      designBoardEnvironment.sync,
      { targets: relayTargets, clientId: newDesignClientId(), onStatus: setStatus },
      { signal: abort.signal },
    ).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) setStatus(null);
    });
    return () => abort.abort();
  }, [input.environmentId, input.projectId, targetKey]);

  return {
    peers,
    setPeerSync: (environmentId: string, enabled: boolean) =>
      setEnabledIds((ids) =>
        enabled ? [...new Set([...ids, environmentId])] : ids.filter((id) => id !== environmentId),
      ),
  };
}
