import type { DesignChangeSet } from "@t3tools/contracts/designBoard";
import { observeRev } from "@t3tools/shared/designBoard";
import type { DesignClock } from "@t3tools/shared/designBoard";

export { type DesignClock, makeDesignClock } from "@t3tools/shared/designBoard";

/** Advance the clock past every rev in a received change set. */
export function observeChanges(clock: DesignClock, changes: DesignChangeSet): void {
  for (const record of changes.pages) observeRev(clock, record.rev);
  for (const record of changes.nodes) observeRev(clock, record.rev);
  for (const record of changes.tombstones) observeRev(clock, record.rev);
}
