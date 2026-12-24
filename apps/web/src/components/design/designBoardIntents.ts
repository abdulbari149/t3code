import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import { useRightPanelStore } from "~/rightPanelStore";

interface DesignIntentState {
  /** Boards (`environmentId:projectId`) with a pending "New design page"; each consumes its own once. */
  readonly newPageRequests: ReadonlySet<string>;
}

export const useDesignIntentStore = create<DesignIntentState>()(() => ({
  newPageRequests: new Set(),
}));

const boardIntentKey = (environmentId: EnvironmentId, projectId: string) =>
  `${environmentId}:${projectId}`;

export function openDesignBoard(threadRef: ScopedThreadRef): void {
  useRightPanelStore.getState().open(threadRef, "design");
}

export function requestNewDesignPage(threadRef: ScopedThreadRef, projectId: string): void {
  useDesignIntentStore.setState((state) => ({
    newPageRequests: new Set(state.newPageRequests).add(
      boardIntentKey(threadRef.environmentId, projectId),
    ),
  }));
  openDesignBoard(threadRef);
}

export function takeNewDesignPageRequest(environmentId: EnvironmentId, projectId: string): boolean {
  const key = boardIntentKey(environmentId, projectId);
  const { newPageRequests } = useDesignIntentStore.getState();
  if (!newPageRequests.has(key)) return false;
  const next = new Set(newPageRequests);
  next.delete(key);
  useDesignIntentStore.setState({ newPageRequests: next });
  return true;
}
