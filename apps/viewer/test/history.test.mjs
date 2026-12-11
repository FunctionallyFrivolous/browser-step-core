import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandManager } from "../../../packages/core/src/index.ts";
import { snapshotCommand } from "../src/history.ts";

test("snapshot commands restore independent states and invalidate redo only for changes", async () => {
  const manager = new CommandManager();
  let state = { faces: [1, 2], hidden: [], color: 1 };
  const capture = () => structuredClone(state);
  const restore = (value) => { state = structuredClone(value); };
  const change = (fn) => manager.execute(snapshotCommand(capture, restore, fn));

  await change(() => { state.faces = [2]; });
  await change(() => { state.hidden = [2]; state.faces = []; });
  await change(() => { state.color = 3; });
  await manager.undo();
  assert.deepEqual(state, { faces: [], hidden: [2], color: 1 });
  await manager.undo();
  assert.deepEqual(state, { faces: [2], hidden: [], color: 1 });
  await manager.redo();
  assert.deepEqual(state, { faces: [], hidden: [2], color: 1 });
  await change(() => {});
  assert.equal(manager.canRedo, true);
  await change(() => { state.color = 5; });
  assert.equal(manager.canRedo, false);
  await manager.undo();
  await manager.undo();
  await manager.undo();
  assert.deepEqual(state, { faces: [1, 2], hidden: [], color: 1 });
});
