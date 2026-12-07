import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { capturePng } from "../src/png.ts";
import { renderSceneWithDepthPrepass } from "../src/index.ts";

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
    const render = (transparentPass) => draws.push([scene.background, clearColor.getHex(), clearAlpha, transparentPass]);

    assert.equal(capturePng(renderer, scene, render, transparent), "data:image/png;base64,test");
    assert.deepEqual(draws, [
      transparent ? [null, 0, 0, true] : [background, 0xabcdef, 0.7, false],
      [background, 0xabcdef, 0.7, false],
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

test("clears the depth prepass for transparent capture before rendering faces and edges", () => {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const face = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0.5, depthWrite: false,
  }));
  const edge = new THREE.Object3D();
  edge.userData.isEdgeLine = true;
  group.add(face, edge);
  scene.add(group);
  const calls = [];
  const renderer = {
    clear: (...args) => calls.push(["clear", ...args]),
    render: () => calls.push(["render", face.material.colorWrite, face.material.depthWrite, edge.visible]),
  };
  renderSceneWithDepthPrepass(renderer, scene, new THREE.Camera(), group, true);
  assert.deepEqual(calls, [
    ["clear", true, true, true],
    ["render", false, true, false],
    ["clear", false, true, false],
    ["render", true, false, true],
  ]);
  assert.equal(face.material.opacity, 0.5);
  assert.equal(face.material.transparent, true);
  face.geometry.dispose();
  face.material.dispose();
});
