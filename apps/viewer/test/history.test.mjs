import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandManager } from "../../../packages/core/src/index.ts";
import {
  captureGeometryAppearance,
  createGeometryGroup,
  getGeometryGroupEdgeStyle,
  restoreGeometryAppearance,
  setGeometryGroupEdgeColor,
  setGeometryGroupEdgeSelection,
} from "../../../packages/renderer/src/index.ts";
import { InputHistory, snapshotCommand } from "../src/history.ts";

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

test("undo and redo restore one-sided edge styles without losing selection", async () => {
  const manager = new CommandManager();
  const group = createGeometryGroup([{
    faceIndex: 4,
    bodyIndex: 0,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) }],
  }]);
  setGeometryGroupEdgeSelection(group, [9]);
  const capture = () => captureGeometryAppearance(group);
  const restore = (state) => restoreGeometryAppearance(group, state);
  await manager.execute(snapshotCommand(capture, restore, () => {
    setGeometryGroupEdgeColor(group, 0x123456, [], [9], "hidden");
  }));

  assert.equal(getGeometryGroupEdgeStyle(group, 9, "hidden").color, 0x123456);
  assert.deepEqual([...group.userData.selectedEdgeIndices], [9]);
  await manager.undo();
  assert.equal(getGeometryGroupEdgeStyle(group, 9, "hidden").color, 0x000000);
  assert.equal(group.children.some((object) => object.userData.isHiddenStyleLine), false);
  assert.deepEqual([...group.userData.selectedEdgeIndices], [9]);
  await manager.redo();
  assert.equal(getGeometryGroupEdgeStyle(group, 9, "hidden").color, 0x123456);
  assert.deepEqual([...group.userData.selectedEdgeIndices], [9]);

  group.traverse((object) => {
    object.geometry?.dispose();
    object.material?.dispose();
  });
});

test("groups live color and slider previews into one command per completed interaction", async () => {
  const manager = new CommandManager();
  let pending;
  const history = new InputHistory((command) => { pending = manager.execute(command); });
  const color = new EventTarget();
  const slider = new EventTarget();
  let state = { color: 0, opacity: 1 };
  const capture = () => structuredClone(state);
  const restore = (value) => { state = structuredClone(value); };
  const preview = (target, patch) => history.preview(target, capture, restore, () => Object.assign(state, patch));

  preview(color, { color: 1 });
  preview(color, { color: 2 });
  preview(color, { color: 3 });
  history.finishOther(color);
  assert.equal(manager.canUndo, false);
  assert.equal(state.color, 3);
  history.finishOther(slider);
  await pending;
  preview(slider, { opacity: 0.8 });
  preview(slider, { opacity: 0.4 });
  preview(slider, { opacity: 0.2 });
  history.finish(slider);
  await pending;
  await manager.undo();
  assert.deepEqual(state, { color: 3, opacity: 1 });
  await manager.undo();
  assert.deepEqual(state, { color: 0, opacity: 1 });
  assert.equal(await manager.undo(), false);
  await manager.redo();
  await manager.redo();
  assert.deepEqual(state, { color: 3, opacity: 0.2 });
});

test("no-op previews preserve redo and canceled interactions cannot cross model loads", async () => {
  const manager = new CommandManager();
  let pending;
  const history = new InputHistory((command) => { pending = manager.execute(command); });
  const input = new EventTarget();
  let value = 0;
  const preview = (next) => history.preview(input, () => value, (state) => { value = state; }, () => { value = next; });

  preview(1);
  history.finish(input);
  await pending;
  await manager.undo();
  preview(2);
  preview(0);
  history.finish(input);
  await pending;
  assert.equal(manager.canRedo, true);
  preview(3);
  history.cancel();
  manager.clear();
  value = 10;
  history.finish(input);
  assert.equal(manager.canUndo, false);
  assert.equal(value, 10);
});
