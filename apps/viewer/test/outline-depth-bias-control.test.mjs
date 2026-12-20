import assert from "node:assert/strict";
import { test } from "node:test";
import { createOutlineDepthBiasControl } from "../src/outline-depth-bias-control.ts";
import { DEFAULT_OUTLINE_DEPTH_BIAS } from "@browser-step/renderer";

class Element extends EventTarget {
  children = [];
  attributes = {};
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes[name] = value; }
}

test("outline depth bias control starts at the renderer default and updates live", () => {
  const document = { createElement: () => new Element() };
  const values = [];
  const control = createOutlineDepthBiasControl(document, DEFAULT_OUTLINE_DEPTH_BIAS, (value) => values.push(value));
  const [, slider, output] = control.children;
  assert.equal(slider.type, "range");
  assert.equal(slider.attributes["aria-label"], "Outline depth bias");
  assert.equal(slider.min, "0");
  assert.equal(slider.max, "10");
  assert.equal(slider.step, "0.05");
  assert.equal(slider.value, String(DEFAULT_OUTLINE_DEPTH_BIAS));
  assert.equal(output.textContent, slider.value);
  assert.deepEqual(values, []);

  for (const value of ["0", "2.25", "10"]) {
    slider.value = value;
    slider.dispatchEvent(new Event("input"));
    assert.equal(output.value, value);
    assert.equal(output.textContent, value);
  }
  assert.deepEqual(values, [0, 2.25, 10]);
});
