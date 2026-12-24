import type { DesignNode } from "@t3tools/contracts/designBoard";
import { makeDesignClock } from "@t3tools/shared/designBoard";

import { applyChanges, createDesignDoc, type DesignDoc } from "./doc";
import type { DesignEdit, OpContext } from "./ops";

const REV = { at: 1, by: "fixture" };
export const PAGE = "page-1";

type NodeSpec = Partial<DesignNode> & Pick<DesignNode, "id" | "type">;

export function node(spec: NodeSpec): DesignNode {
  return {
    pageId: PAGE,
    parentId: null,
    order: "a0",
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    rev: REV,
    ...spec,
  } as DesignNode;
}

export function docOf(nodes: readonly DesignNode[]): DesignDoc {
  return createDesignDoc({
    version: 2,
    boardKey: "board",
    serverRev: 0,
    pages: [{ id: PAGE, name: "Page 1", order: "a0", rev: REV }],
    nodes,
    tombstones: [],
    assets: [],
  });
}

/** An editing session: runs ops against the current doc and applies their changes. */
export function session(doc: DesignDoc) {
  let counter = 0;
  const state = { doc };
  const clock = makeDesignClock();
  const ctx = (): OpContext => ({
    doc: state.doc,
    clock,
    replicaId: "tester",
    newId: () => `new-${++counter}`,
  });
  return {
    get doc() {
      return state.doc;
    },
    clock,
    run(op: (ctx: OpContext) => DesignEdit): DesignEdit {
      const edit = op(ctx());
      state.doc = applyChanges(state.doc, edit.changes).doc;
      return edit;
    },
    apply(changes: DesignEdit["changes"]) {
      state.doc = applyChanges(state.doc, changes).doc;
    },
  };
}
