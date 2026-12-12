import assert from "node:assert/strict";
import { test } from "node:test";
import { AppearanceEdit, updateEdgeStyleControls, updateFaceStyleControls } from "../src/selection-style.ts";

test("keeps color picker previews active across repeated changes until closed", () => {
  const document = new EventTarget();
  const color = Object.assign(new EventTarget(), { type: "color" });
  const slider = Object.assign(new EventTarget(), { type: "range" });
  const changes = [];
  const edit = new AppearanceEdit(document, (editing) => changes.push(editing));
  edit.bind(color);
  edit.bind(slider);
  const pointer = (type, id) => Object.assign(new Event(type), { pointerId: id });

  color.dispatchEvent(pointer("pointerdown", 1));
  assert.deepEqual(changes, [true]);
  document.dispatchEvent(new Event("focusout"));
  assert.deepEqual(changes, [true]);
  color.dispatchEvent(new Event("input"));
  color.dispatchEvent(new Event("input"));
  assert.deepEqual(changes, [true]);
  color.dispatchEvent(new Event("change"));
  assert.deepEqual(changes, [true]);
  color.dispatchEvent(new Event("input"));
  color.dispatchEvent(new Event("change"));
  color.dispatchEvent(new Event("input"));
  assert.deepEqual(changes, [true]);
  document.dispatchEvent(new Event("focusout"));
  assert.deepEqual(changes, [true, false]);

  slider.dispatchEvent(pointer("pointerdown", 7));
  slider.dispatchEvent(new Event("input"));
  slider.dispatchEvent(new Event("change"));
  document.dispatchEvent(pointer("pointerup", 8));
  assert.deepEqual(changes, [true, false, true]);
  document.dispatchEvent(pointer("pointerup", 7));
  assert.deepEqual(changes, [true, false, true, false]);

  slider.dispatchEvent(new Event("input"));
  slider.dispatchEvent(new Event("change"));
  slider.dispatchEvent(pointer("pointerdown", 9));
  document.dispatchEvent(pointer("pointercancel", 9));
  color.dispatchEvent(new Event("input"));
  assert.deepEqual(changes, [true, false, true, false, true, false, true, false, true]);
  color.dispatchEvent(new Event("change"));
  color.dispatchEvent(new Event("input"));
  document.dispatchEvent(new Event("focusin"));
  assert.deepEqual(changes, [true, false, true, false, true, false, true, false, true, false]);
});

test("updates selected element controls without changing unrelated controls", () => {
  const controls = Object.fromEntries([
    "faceColor", "opacity", "opacityValue", "edgeColor", "edgeThickness",
    "edgeThicknessValue", "edgeDash", "edgeDashValue",
  ].map((name) => [name, { value: "", textContent: "" }]));

  updateFaceStyleControls(controls, { color: 0x001234, opacity: 0.25 });
  updateEdgeStyleControls(controls, { color: 0x000abc, thickness: 2.5, dashSize: 3 });
  assert.equal(controls.faceColor.value, "#001234");
  assert.equal(controls.opacity.value, "0.25");
  assert.equal(controls.opacityValue.textContent, "25%");
  assert.equal(controls.edgeColor.value, "#000abc");
  assert.equal(controls.edgeThickness.value, "2.5");
  assert.equal(controls.edgeThicknessValue.textContent, "2.5 px");
  assert.equal(controls.edgeDash.value, "3");
  assert.equal(controls.edgeDashValue.textContent, "3 units");

  updateEdgeStyleControls(controls, { color: 0, thickness: 0, dashSize: 0 });
  assert.equal(controls.faceColor.value, "#001234");
  assert.equal(controls.edgeColor.value, "#000000");
  assert.equal(controls.edgeThicknessValue.textContent, "0 px");
  assert.equal(controls.edgeDashValue.textContent, "Solid");
  updateFaceStyleControls(controls, undefined);
  updateEdgeStyleControls(controls, undefined);
  assert.equal(controls.opacityValue.textContent, "25%");
  assert.equal(controls.edgeDashValue.textContent, "Solid");
});
