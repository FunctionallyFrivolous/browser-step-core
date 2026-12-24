import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { capturePng, pngOutlineScale } from "../src/png.ts";
import { renderSceneWithDepthPrepass } from "../src/index.ts";
import { BodySilhouettePass } from "../src/body-silhouette.ts";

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
    getViewport: (target) => target.set(0, 0, width, height),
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
    const render = (transparentPass, lineScale) => draws.push([
      scene.background, renderer.getClearColor(new THREE.Color()).getHex(),
      renderer.getClearAlpha(), transparentPass, renderer.getPixelRatio(), lineScale,
    ]);

    assert.equal(capturePng(renderer, scene, render, (width, height, exporting) => {
      sizes.push([width, height, renderer.getPixelRatio(), exporting]);
    }, transparent), "data:image/png;base64,test");
    assert.deepEqual(draws, [
      transparent ? [null, 0, 0, true, 5.12, 5.12 / 1.5] : [background, 0xabcdef, 0.7, false, 5.12, 5.12 / 1.5],
      [background, 0xabcdef, 0.7, false, 1.5, 1],
    ]);
    assert.deepEqual(sizes, [[800, 600, 5.12, true], [800, 600, 1.5, false]]);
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

test("square exports crop the centered viewport without changing the rendered view", () => {
  for (const [width, height, limit, transparent, expected] of [
    [800, 600, 8192, false, [512, 0, 3072]],
    [600, 800, 8192, true, [0, 512, 3072]],
    [600, 600, 8192, false, [0, 0, 4096]],
    [801, 600, 801, true, [100.5, 0, 600]],
  ]) {
    const renderer = createRenderer(width, height, 1.5, limit);
    const source = renderer.domElement;
    Object.defineProperties(source, {
      width: { get: () => Math.floor(renderer.getSize(new THREE.Vector2()).x * renderer.getPixelRatio()) },
      height: { get: () => Math.floor(renderer.getSize(new THREE.Vector2()).y * renderer.getPixelRatio()) },
    });
    const calls = [];
    const cropped = {
      getContext: (type) => {
        assert.equal(type, "2d");
        return { drawImage: (...args) => calls.push(args) };
      },
      toDataURL: (type) => {
        assert.equal(type, "image/png");
        return "data:image/png;base64,square";
      },
    };
    source.ownerDocument = { createElement: (type) => {
      assert.equal(type, "canvas");
      return cropped;
    } };
    const draws = [];
    assert.equal(capturePng(renderer, new THREE.Scene(), (pass) => draws.push(pass), () => {}, transparent, true),
      "data:image/png;base64,square");
    const [x, y, side] = expected;
    assert.deepEqual([cropped.width, cropped.height], [side, side]);
    assert.deepEqual(calls, [[source, x, y, side, side, 0, 0, side, side]]);
    assert.deepEqual(draws, [transparent, false]);
    assert.deepEqual(renderer.getSize(new THREE.Vector2()).toArray(), [width, height]);
    assert.equal(renderer.getPixelRatio(), 1.5);
  }
});

test("restores the view when a square crop cannot be created", () => {
  const renderer = createRenderer(800, 600, 1.5);
  renderer.domElement.width = 4096;
  renderer.domElement.height = 3072;
  renderer.domElement.ownerDocument = { createElement: () => ({ getContext: () => null }) };
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x123456);
  const background = scene.background;
  const draws = [];
  assert.throws(() => capturePng(renderer, scene, (pass) => draws.push(pass), () => {}, true, true),
    /could not be exported/);
  assert.equal(scene.background, background);
  assert.equal(renderer.getClearAlpha(), 0.7);
  assert.equal(renderer.getPixelRatio(), 1.5);
  assert.deepEqual(draws, [true, false]);
});

test("bounds export outline targets without changing smaller targets", () => {
  for (const [width, height, scale] of [
    [4096, 3072, 0.25], [2048, 4096, 0.25], [1024, 512, 1], [800, 600, 1],
  ]) {
    assert.equal(pngOutlineScale(width, height), scale);
    assert.ok(width * scale <= 1024);
    assert.ok(height * scale <= 1024);
  }
});

test("exported edge and highlight widths remain proportional to the viewport", () => {
  for (const [width, height, ratio] of [[800, 600, 1], [400, 800, 2], [3000, 2000, 1.5]]) {
    const renderer = createRenderer(width, height, ratio);
    for (const linewidth of [1, 3]) {
      const line = new LineSegments2(undefined, new LineMaterial({ linewidth }));
      const widths = [];
      capturePng(renderer, new THREE.Scene(), () => {
        line.onBeforeRender(renderer);
        widths.push(line.material.linewidth / line.material.resolution.y);
      }, () => {}, false);
      assert.equal(widths[0], linewidth / height);
      assert.equal(widths[1], widths[0]);
      line.geometry.dispose();
      line.material.dispose();
    }
  }
});

test("limits export dimensions to graphics capabilities", () => {
  const renderer = createRenderer(800, 600, 1, 2048);
  const sizes = [];
  capturePng(renderer, new THREE.Scene(), () => {}, (w, h) => {
    sizes.push([w * renderer.getPixelRatio(), h * renderer.getPixelRatio()]);
  }, false);
  assert.deepEqual(sizes, [[2048, 1536], [800, 600]]);
});

test("restores the view when PNG encoding fails", () => {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x123456);
  const background = scene.background;
  let draws = 0;
  const renderer = createRenderer(800, 600, 1.5);
  renderer.domElement.toDataURL = () => { throw new Error("encoding failed"); };
  const sizes = [];
  assert.throws(() => capturePng(renderer, scene, () => draws++, (w, h, exporting) => sizes.push([w, h, exporting]), true), /encoding failed/);
  assert.equal(scene.background, background);
  assert.equal(renderer.getClearAlpha(), 0.7);
  assert.equal(renderer.getPixelRatio(), 1.5);
  assert.deepEqual(renderer.getSize(new THREE.Vector2()).toArray(), [800, 600]);
  assert.deepEqual(sizes, [[800, 600, true], [800, 600, false]]);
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

test("outline widths retain their live-view cap when export pixels are scaled", () => {
  const pass = new BodySilhouettePass();
  const pixels = new Uint8Array(16);
  pixels[0] = 255;
  const style = { color: 0, thickness: 4, dashSize: 2 };
  const bounds = { x: 0, y: 0, width: 2, height: 2 };
  pass.createLines(1, style, pixels, 2, 1, new THREE.Vector3(), bounds);
  pass.createLines(2, style, pixels, 8, 4, new THREE.Vector3(), bounds);
  assert.equal(pass.lines.get(1).material.linewidth, 3);
  assert.equal(pass.lines.get(2).material.linewidth, 3);
  assert.equal(pass.lines.get(2).material.dashSize, 2);
  assert.match(pass.lines.get(2).material.fragmentShader, /float capDistance = gapDistance \/ max\( distancePerPixel \* linewidth \* 0\.5/);
  pass.dispose();
});

test("outline owner mask uses output dimensions when rendered at a higher resolution", () => {
  const pass = new BodySilhouettePass();
  pass.setSize(1024, 768);
  const pixels = new Uint8Array(16);
  pixels[0] = 255;
  pass.createLines(1, { color: 0, thickness: 1, dashSize: 0 }, pixels,
    1.28, 1.28, new THREE.Vector3(), { x: 0, y: 0, width: 2, height: 2 }, false, 4);
  const shader = { uniforms: {}, fragmentShader: "void main() {" };
  pass.lines.get(1).material.onBeforeCompile(shader);
  assert.deepEqual(shader.uniforms.outlineSize.value.toArray(), [4096, 3072]);
  pass.dispose();
});

test("selection halo sampling scales and returns to live-view sampling", () => {
  const pass = new BodySilhouettePass();
  const group = new THREE.Group();
  group.userData.selectedBodies = new Set([0]);
  group.userData.edgeThickness = 2;
  pass.setGroup(group);
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    getClearColor: (value) => value,
    getClearAlpha: () => 1,
    setClearColor: () => {},
  };
  pass.render(renderer, new THREE.OrthographicCamera(), 8, 4);
  assert.equal(pass.overlayMaterial.uniforms.radius.value, 24);
  assert.equal(pass.overlayMaterial.uniforms.sampleScale.value, 4);
  pass.render(renderer, new THREE.OrthographicCamera(), 2);
  assert.equal(pass.overlayMaterial.uniforms.radius.value, 6);
  assert.equal(pass.overlayMaterial.uniforms.sampleScale.value, 1);
  pass.dispose();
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
