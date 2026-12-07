import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { capturePng } from "../src/png.ts";
import { renderSceneWithDepthPrepass } from "../src/index.ts";

function createRenderer(width = 800, height = 600, pixelRatio = 1, limit = 8192) {
  let clearColor = new THREE.Color(0xabcdef);
  let clearAlpha = 0.7;
  const gl = {
    MAX_VIEWPORT_DIMS: 1, MAX_TEXTURE_SIZE: 2, MAX_RENDERBUFFER_SIZE: 3,
    getParameter: (key) => key === 1 ? [limit, limit] : limit,
  };
  return {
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
    getSize: (target) => target.set(width, height),
    setSize(w, h, updateStyle) {
      assert.equal(updateStyle, false);
      width = w;
      height = h;
    },
    getPixelRatio: () => pixelRatio,
    setPixelRatio: (value) => { pixelRatio = value; },
    getContext: () => gl,
  };
}

for (const transparent of [false, true]) {
  test(`captures a ${transparent ? "transparent" : "colored"} PNG and restores the view`, () => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x123456);
    const background = scene.background;
    const draws = [];
    const sizes = [];
    const renderer = createRenderer(800, 600, 1.5);
    const render = (transparentPass) => draws.push([
      scene.background, renderer.getClearColor(new THREE.Color()).getHex(),
      renderer.getClearAlpha(), transparentPass, renderer.getPixelRatio(),
    ]);

    assert.equal(capturePng(renderer, scene, render, (width, height) => {
      sizes.push([width, height, renderer.getPixelRatio()]);
    }, transparent), "data:image/png;base64,test");
    assert.deepEqual(draws, [
      transparent ? [null, 0, 0, true, 2] : [background, 0xabcdef, 0.7, false, 2],
      [background, 0xabcdef, 0.7, false, 1.5],
    ]);
    assert.deepEqual(sizes, [[2048, 1536, 2], [800, 600, 1.5]]);
    assert.deepEqual(renderer.getSize(new THREE.Vector2()).toArray(), [800, 600]);
  });
}

test("export resolution depends on aspect ratio, not viewport size or device pixel ratio", () => {
  for (const [width, height, ratio, expected] of [
    [400, 300, 1, [4096, 3072]],
    [1600, 1200, 2, [4096, 3072]],
    [300, 400, 1.5, [3072, 4096]],
  ]) {
    const renderer = createRenderer(width, height, ratio);
    const sizes = [];
    capturePng(renderer, new THREE.Scene(), () => {}, (w, h) => {
      sizes.push([w * renderer.getPixelRatio(), h * renderer.getPixelRatio()]);
    }, false);
    assert.deepEqual(sizes[0], expected);
    assert.deepEqual(sizes[1], [width * ratio, height * ratio]);
  }
});

test("limits export dimensions to graphics capabilities", () => {
  const renderer = createRenderer(800, 600, 1, 2048);
  const sizes = [];
  capturePng(renderer, new THREE.Scene(), () => {}, (w, h) => sizes.push([w, h]), false);
  assert.deepEqual(sizes, [[1024, 768], [800, 600]]);
});

test("restores the view when PNG encoding fails", () => {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x123456);
  const background = scene.background;
  let draws = 0;
  const renderer = createRenderer(800, 600, 1.5);
  renderer.domElement.toDataURL = () => { throw new Error("encoding failed"); };
  const sizes = [];
  assert.throws(() => capturePng(renderer, scene, () => draws++, (w, h) => sizes.push([w, h]), true), /encoding failed/);
  assert.equal(scene.background, background);
  assert.equal(renderer.getClearAlpha(), 0.7);
  assert.equal(renderer.getPixelRatio(), 1.5);
  assert.deepEqual(renderer.getSize(new THREE.Vector2()).toArray(), [800, 600]);
  assert.deepEqual(sizes, [[2048, 1536], [800, 600]]);
  assert.equal(draws, 2);
});

test("reports an empty canvas encoding and restores the view", () => {
  const renderer = createRenderer(800, 600, 1);
  renderer.domElement.toDataURL = () => "data:,";
  assert.throws(
    () => capturePng(renderer, new THREE.Scene(), () => {}, () => {}, false),
    /could not be encoded/,
  );
  assert.deepEqual(renderer.getSize(new THREE.Vector2()).toArray(), [800, 600]);
  assert.equal(renderer.getPixelRatio(), 1);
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
