import assert from "node:assert/strict";
import { test } from "node:test";
import { updateEdgeStyleControls, updateFaceStyleControls } from "../src/selection-style.ts";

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
