import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { capturePng } from "../src/png.ts";

for (const transparent of [false, true]) {
  test(`captures a ${transparent ? "transparent" : "colored"} PNG and restores the view`, () => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x123456);
    const background = scene.background;
    let clearColor = new THREE.Color(0xabcdef);
    let clearAlpha = 0.7;
    const draws = [];
    const renderer = {
      domElement: {
        toDataURL(type) {
          assert.equal(type, "image/png");
          return "data:image/png;base64,test";
        },
      },
      getClearColor: (target) => target.copy(clearColor),
      getClearAlpha: () => clearAlpha,
      setClearColor(color, alpha) {
        clearColor = new THREE.Color(color);
        clearAlpha = alpha;
      },
    };
    const render = () => draws.push([scene.background, clearColor.getHex(), clearAlpha]);

    assert.equal(capturePng(renderer, scene, render, transparent), "data:image/png;base64,test");
    assert.deepEqual(draws, [
      transparent ? [null, 0, 0] : [background, 0xabcdef, 0.7],
      [background, 0xabcdef, 0.7],
    ]);
  });
}

test("restores the view when PNG encoding fails", () => {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x123456);
  const background = scene.background;
  let clearAlpha = 1;
  let draws = 0;
  const renderer = {
    domElement: { toDataURL() { throw new Error("encoding failed"); } },
    getClearColor: (target) => target.set(0xabcdef),
    getClearAlpha: () => clearAlpha,
    setClearColor(_color, alpha) { clearAlpha = alpha; },
  };
  assert.throws(() => capturePng(renderer, scene, () => draws++, true), /encoding failed/);
  assert.equal(scene.background, background);
  assert.equal(clearAlpha, 1);
  assert.equal(draws, 2);
});
