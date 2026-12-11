import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandManager } from "../../../packages/core/src/index.ts";
import { snapshotCommand } from "../src/history.ts";

test("visibility history restores hidden bodies without restoring selection", async () => {
  const manager = new CommandManager();
  let state = { hidden: [], color: 1 };
  let selectedFaces = [1, 2];
  const capture = () => structuredClone(state);
  const restore = (value) => { state = structuredClone(value); };
  const change = (fn) => manager.execute(snapshotCommand(capture, restore, fn));

  await change(() => { state.hidden = [2]; });
  selectedFaces = [];
  await change(() => { state.color = 3; });
  await manager.undo();
  assert.deepEqual(state, { hidden: [2], color: 1 });
  assert.deepEqual(selectedFaces, []);
  await manager.undo();
  assert.deepEqual(state, { hidden: [], color: 1 });
  assert.deepEqual(selectedFaces, []);
  await manager.redo();
  assert.deepEqual(state, { hidden: [2], color: 1 });
  await change(() => {});
  assert.equal(manager.canRedo, true);
  await change(() => { state.color = 5; });
  assert.equal(manager.canRedo, false);
  await manager.undo();
  await manager.undo();
  assert.deepEqual(state, { hidden: [], color: 1 });
});
