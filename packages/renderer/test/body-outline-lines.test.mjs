import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { BodyOutlineLines } from "../src/body-outline-lines.ts";
import {
  createGeometryGroup,
  DEFAULT_EDGE_DEPTH_BIAS,
  DEFAULT_OUTLINE_DEPTH_BIAS,
} from "../src/index.ts";

function fixture() {
  const group = new THREE.Group();
  group.userData.bodyOutlines = new Map([
    [1, { color: 0x123456, thickness: 2, dashSize: 0.25 }],
    [2, { color: 0x654321, thickness: 0, dashSize: 0 }],
  ]);
  for (const [bodyIndex, x] of [[1, 0], [2, 4]]) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
    mesh.userData.bodyIndex = bodyIndex;
    mesh.position.x = x;
    group.add(mesh);
  }
  const camera = new THREE.OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 10;
  camera.updateMatrixWorld();
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  return { group, camera, outlines };
}

function outline(group) {
  return group.children.find((child) => child.userData.isBodyOutline);
}

test("uses the configured default depth bias for regular edges and outlines", () => {
  const group = createGeometryGroup([{
    faceIndex: 0,
    bodyIndex: 1,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: 0, positions: new Float32Array([0, 0, 0, 1, 0, 0]) }],
  }]);
  group.userData.bodyOutlines.set(1, { color: 0x123456, thickness: 2, dashSize: 0 });
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
  camera.position.z = 10;
  outlines.update(camera, 100, 100);
  outlines.attach();
  const edge = group.children.find((child) => child.userData.isTopologicalEdgeLine);
  assert.equal(DEFAULT_EDGE_DEPTH_BIAS, 0.75);
  assert.equal(edge.material.uniforms.edgeDepthBias.value, 0.75);
  assert.equal(DEFAULT_OUTLINE_DEPTH_BIAS, 1.5);
  assert.equal(outline(group).material.uniforms.edgeDepthBias.value, 1.5);
  outlines.dispose();
});

test("regular edges and body outlines use independent depth bias values", () => {
  const edgeDepthBias = { value: 0.5 };
  const outlineDepthBias = { value: 1.5 };
  const group = createGeometryGroup([{
    faceIndex: 0,
    bodyIndex: 1,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: 0, positions: new Float32Array([0, 0, 0, 1, 0, 0]) }],
  }], "flat", 0.5, 1, true, edgeDepthBias);
  group.userData.bodyOutlines.set(1, { color: 0x123456, thickness: 2, dashSize: 0 });
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  outlines.setEdgeDepthBias(outlineDepthBias);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
  camera.position.z = 10;
  outlines.update(camera, 100, 100);
  outlines.attach();
  const edge = group.children.find((child) => child.userData.isTopologicalEdgeLine);
  const bodyOutline = outline(group);
  assert.equal(edge.material.uniforms.edgeDepthBias, edgeDepthBias);
  assert.equal(bodyOutline.material.uniforms.edgeDepthBias, outlineDepthBias);
  edgeDepthBias.value = 0.75;
  assert.equal(edge.material.uniforms.edgeDepthBias.value, 0.75);
  assert.equal(bodyOutline.material.uniforms.edgeDepthBias.value, 1.5);
  outlineDepthBias.value = 2;
  assert.equal(bodyOutline.material.uniforms.edgeDepthBias.value, 2);
  assert.equal(edge.material.uniforms.edgeDepthBias.value, 0.75);
  outlines.dispose();
});

test("outlines are body-space depth-tested lines with model-space dash distances", () => {
  const { group, camera, outlines } = fixture();
  const edgeDepthBias = { value: 1.25 };
  outlines.setEdgeDepthBias(edgeDepthBias);
  outlines.update(camera, 800, 600);
  outlines.attach();
  const line = outline(group);
  assert.equal(line.userData.bodyIndex, 1);
  assert.equal(line.material.color.getHex(), 0x123456);
  assert.equal(line.material.linewidth, 2);
  assert.equal(line.material.depthTest, true);
  assert.equal(line.material.depthWrite, true);
  assert.equal(line.material.uniforms.edgeDepthBias, edgeDepthBias);
  assert.match(line.material.vertexShader, /edgeDepthBias \* linewidth \* unitsPerPixel/);
  assert.equal(line.material.dashSize, 0.25);
  assert.equal(line.geometry.instanceCount, 4);
  assert.deepEqual(Array.from(line.geometry.attributes.instanceDistanceStart.data.array), [0, 2, 2, 4, 4, 6, 6, 8]);
  const positions = line.geometry.attributes.instanceStart.data.array;
  for (let i = 0; i < positions.length; i += 3) assert.equal(positions[i + 2], 1);
  outlines.detach();

  camera.zoom = 2;
  camera.updateProjectionMatrix();
  outlines.update(camera, 800, 600);
  outlines.attach();
  assert.deepEqual(Array.from(outline(group).geometry.attributes.instanceDistanceStart.data.array), [0, 2, 2, 4, 4, 6, 6, 8]);
  outlines.dispose();
});

test("outlines follow camera, body transforms, visibility and outline selection", () => {
  const { group, camera, outlines } = fixture();
  outlines.update(camera, 100, 100);
  outlines.attach();
  const original = outline(group);
  outlines.detach();
  camera.position.set(10, 10, 10);
  camera.lookAt(0, 0, 0);
  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.notEqual(outline(group), original);
  assert.equal(outline(group).geometry.instanceCount, 6);
  outlines.detach();

  group.children[0].position.x = 2;
  group.userData.selectedOutlines = new Set([1]);
  outlines.update(camera, 200, 100);
  outlines.attach();
  const selected = outline(group);
  assert.equal(selected.material.color.getHex(), 0xff0000);
  assert.equal(selected.material.depthTest, false);
  assert.equal(selected.material.dashed, false);
  assert.ok(Math.max(...Array.from(selected.geometry.attributes.instanceStart.data.array).filter((_, i) => i % 3 === 0)) >= 3);
  outlines.detach();

  group.userData.hiddenBodies = new Set([1]);
  outlines.update(camera, 200, 100);
  outlines.attach();
  assert.equal(outline(group), undefined);
  outlines.dispose();
});

test("appearance edits show current selected contour styles and restore highlights", () => {
  const { group, camera, outlines } = fixture();
  group.userData.selectedOutlines = new Set([1]);
  group.userData.selectedSilhouettes = new Set([1]);
  const draw = () => {
    outlines.update(camera, 100, 100);
    outlines.attach();
    const line = outline(group);
    const result = line && [line.material.color.getHex(), line.material.linewidth, line.material.dashed];
    outlines.detach();
    return result;
  };
  assert.deepEqual(draw(), [0xff0000, 3, false]);
  group.userData.appearanceEditing = true;
  assert.deepEqual(draw(), [0x123456, 2, true]);
  group.userData.bodyOutlines.set(1, { color: 0xabcdef, thickness: 4, dashSize: 1 });
  assert.deepEqual(draw(), [0xabcdef, 4, true]);
  group.userData.appearanceEditing = false;
  assert.deepEqual(draw(), [0xff0000, 3, false]);
  assert.deepEqual([...group.userData.selectedOutlines], [1]);
  outlines.dispose();
});

test("perspective zoom preserves dash lengths and inactive bodies are not tessellated", () => {
  const { group, outlines } = fixture();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.z = 10;
  outlines.update(camera, 100, 100);
  assert.equal(outlines.bodies.size, 1);
  outlines.attach();
  const distances = Array.from(outline(group).geometry.attributes.instanceDistanceStart.data.array);
  outlines.detach();
  camera.position.z = 6;
  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.deepEqual(Array.from(outline(group).geometry.attributes.instanceDistanceStart.data.array), distances);
  outlines.detach();
  group.userData.bodyOutlines.get(1).thickness = 0;
  outlines.update(camera, 100, 100);
  assert.equal(outlines.bodies.size, 0);
  outlines.attach();
  assert.equal(outline(group), undefined);
  outlines.dispose();
});

test("silhouettes are contours within one face, not open or shared face boundaries", () => {
  const group = new THREE.Group();
  group.userData.bodyOutlines = new Map([[1, { color: 0x123456, thickness: 1, dashSize: 0 }]]);
  group.userData.bodySilhouettes = new Map([[1, { color: 0xabcdef, thickness: 2, dashSize: 0.5 }]]);
  const positions = [0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, -1];
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 }));
  mesh.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  mesh.userData.bodyIndex = 1;
  group.add(mesh);
  const camera = new THREE.OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 10;
  const outlines = new BodyOutlineLines();
  const edgeDepthBias = { value: 1.25 };
  outlines.setEdgeDepthBias(edgeDepthBias);
  outlines.setGroup(group);
  const lines = () => group.children.filter((child) => child.userData.isBodyOutline);

  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.equal(lines().length, 2);
  const silhouette = lines().find((line) => line.material.color.getHex() === 0xabcdef);
  assert.equal(silhouette.geometry.instanceCount, 1);
  assert.equal(silhouette.material.linewidth, 2);
  assert.equal(silhouette.material.uniforms.edgeDepthBias, edgeDepthBias);
  assert.match(silhouette.material.vertexShader, /edgeDepthBias \* linewidth \* unitsPerPixel/);
  assert.equal(silhouette.material.dashSize, 0.5);
  assert.equal(silhouette.material.depthTest, true);
  assert.equal(lines().find((line) => line !== silhouette).geometry.instanceCount, 5);
  outlines.detach();

  group.userData.selectedSilhouettes = new Set([1]);
  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.equal(lines().find((line) => line.userData.isSelectionHighlight).geometry.instanceCount, 1);
  assert.equal(lines().find((line) => !line.userData.isSelectionHighlight).geometry.instanceCount, 5);
  outlines.detach();

  group.userData.selectedSilhouettes.clear();
  group.userData.selectedOutlines = new Set([1]);
  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.equal(lines().find((line) => line.userData.isSelectionHighlight).geometry.instanceCount, 5);
  assert.equal(lines().find((line) => !line.userData.isSelectionHighlight).geometry.instanceCount, 1);
  outlines.detach();

  group.userData.selectedOutlines.clear();
  group.userData.selectedSilhouettes.add(1);
  camera.position.set(10, 0, 0);
  camera.lookAt(0, 0, 0);
  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.equal(lines().some((line) => line.userData.isSelectionHighlight), false);
  outlines.detach();

  group.remove(mesh);
  for (let i = 0; i < 2; i++) {
    const face = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    face.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions.slice(i * 9, i * 9 + 9), 3));
    face.userData.bodyIndex = 1;
    group.add(face);
  }
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.equal(lines().some((line) => line.userData.isSelectionHighlight), false);
  assert.equal(lines()[0].geometry.instanceCount, 5);
  outlines.dispose();
});

test("overlapping outline and silhouette segments remain separate even with identical styles", () => {
  const group = new THREE.Group();
  const style = { color: 0x123456, thickness: 1, dashSize: 0 };
  group.userData.bodyOutlines = new Map([[1, { ...style }]]);
  group.userData.bodySilhouettes = new Map([[1, { ...style }]]);
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    0, 0, 0, 0, 1, 0, 1, 0, 1,
    0, 1, 0, 0, 0, 0, 1, 0, -1,
  ], 3));
  mesh.userData.bodyIndex = 1;
  group.add(mesh);
  const camera = new THREE.OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 10;
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  outlines.update(camera, 100, 100);
  outlines.attach();
  const lines = group.children.filter((child) => child.userData.isBodyOutline);
  assert.equal(lines.length, 2);
  const outline = lines.find((line) => !line.userData.isBodySilhouette);
  const silhouette = lines.find((line) => line.userData.isBodySilhouette);
  assert.equal(outline.geometry.instanceCount, 5);
  assert.equal(silhouette.geometry.instanceCount, 1);
  const segment = Array.from(silhouette.geometry.attributes.instanceStart.data.array);
  const segments = Array.from(outline.geometry.attributes.instanceStart.data.array);
  assert.ok(Array.from({ length: segments.length / 6 }, (_, i) => segments.slice(i * 6, i * 6 + 6))
    .some((candidate) => candidate.every((value, i) => value === segment[i]) ||
      candidate.every((value, i) => value === segment[(i + 3) % 6])));
  outlines.dispose();
});

test("occluded-outline toggle preserves silhouettes and filters both contour styles", () => {
  const group = new THREE.Group();
  group.userData.bodyOutlines = new Map([[1, { color: 0x123456, thickness: 3, dashSize: 1 }]]);
  group.userData.bodySilhouettes = new Map([[1, { color: 0xabcdef, thickness: 2, dashSize: 0.5 }]]);
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    0, 0, 0, 0, 1, 0, 1, 0, 1,
    0, 1, 0, 0, 0, 0, 1, 0, -1,
  ], 3));
  mesh.userData.bodyIndex = 1;
  group.add(mesh);
  const camera = new THREE.OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 10;
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  const draw = () => {
    outlines.update(camera, 100, 100);
    outlines.attach();
    return group.children.filter((child) => child.userData.isBodyOutline);
  };
  assert.equal(draw().length, 2);
  outlines.detach();
  outlines.setIncludeOccludedOutlines(false);
  const lines = draw();
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => line.material.uniforms.occluderDepth));
  assert.deepEqual(lines.map((line) => [
    line.userData.isBodySilhouette, line.material.color.getHex(),
    line.material.linewidth, line.material.dashSize,
  ]), [[false, 0x123456, 3, 1], [true, 0xabcdef, 2, 0.5]]);
  assert.ok(lines.every((line) => line.material.fragmentShader.includes("texture2D(occluderDepth")));
  assert.ok(lines.every((line) => line.material.fragmentShader.includes("vIsPerspective != 0.0")));
  assert.ok(lines.every((line) => line.material.fragmentShader.includes("outlineUnbiasedDepth")));
  assert.ok(lines.every((line) => line.material.vertexShader.includes("outlineUnbiasedViewDepth = 1.0 + max(-mvPosition.z, 0.0)")));
  outlines.detach();
  group.userData.selectedOutlines = new Set([1]);
  const selected = draw().find((line) => line.userData.isSelectionHighlight);
  assert.equal(selected.material.color.getHex(), 0xff0000);
  assert.ok(selected.material.uniforms.occluderDepth);
  outlines.detach();
  outlines.setIncludeOccludedOutlines(true);
  assert.equal(draw().length, 2);
  assert.ok(draw().every((line) => line.material.uniforms.occluderDepth === undefined));
  outlines.dispose();
});

test("occluder depth renders all visible faces once, caches, and restores renderer state", () => {
  const { group, camera, outlines } = fixture();
  const mesh = group.children[0];
  mesh.geometry.dispose();
  mesh.geometry = new THREE.BufferGeometry();
  mesh.geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    0, 0, 0, 0, 1, 0, 1, 0, 1,
    0, 1, 0, 0, 0, 0, 1, 0, -1,
  ], 3));
  outlines.setIncludeOccludedOutlines(false);
  outlines.update(camera, 800, 600);
  let target = null;
  let color = new THREE.Color(0x123456);
  let alpha = 0.7;
  let renders = 0;
  const renderer = {
    getDrawingBufferSize: (size) => size.set(4096, 3072),
    getRenderTarget: () => target,
    setRenderTarget: (value) => { target = value; },
    getClearColor: (value) => value.copy(color),
    getClearAlpha: () => alpha,
    setClearColor: (value, a) => { color = new THREE.Color(value); alpha = a; },
    clear: () => {},
    render: (scene) => {
      renders++;
      assert.equal(scene.children.length, 2);
      assert.ok(scene.children.every((face) => face.material === outlines.occluderMaterial));
      assert.ok(scene.children.some((face) => face.geometry === mesh.geometry));
    },
  };
  outlines.renderOccluderDepth(renderer, camera);
  assert.equal(renders, 1);
  assert.equal(target, null);
  assert.equal(color.getHex(), 0x123456);
  assert.equal(alpha, 0.7);
  assert.ok(outlines.occluderTarget.width * outlines.occluderTarget.height <= 2 * 1024 * 1024);
  assert.deepEqual([outlines.occluderTarget.depthTexture.image.width, outlines.occluderTarget.depthTexture.image.height],
    [outlines.occluderTarget.width, outlines.occluderTarget.height]);
  assert.ok(outlines.occluderTarget.depthTexture instanceof THREE.DepthTexture);
  assert.ok(outlines.lines.every((line) =>
    line.material.uniforms.occluderViewport.value.toArray().every((value, index) =>
      value === [4096, 3072][index])));
  outlines.renderOccluderDepth(renderer, camera);
  assert.equal(renders, 1);
  camera.position.x = 1;
  outlines.update(camera, 800, 600);
  outlines.renderOccluderDepth(renderer, camera);
  assert.equal(renders, 2);
  outlines.dispose();
});
