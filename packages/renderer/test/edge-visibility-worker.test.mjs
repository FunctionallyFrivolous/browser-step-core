import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { calculateEdgeVisibility } from "../src/edge-visibility.ts";
import { EdgeVisibilityWorker } from "../src/edge-visibility-scheduler.ts";
import { createGeometryGroup, renderSceneWithDepthPrepass, setGeometryGroupEdgeColor } from "../src/index.ts";

test("classifies edges off-thread and ignores obsolete camera results", () => {
  const group = createGeometryGroup([{
    faceIndex: 0,
    positions: new Float32Array([-0.5, -1, 2, 0.5, -1, 2, 0, 1, 2]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: 9, positions: new Float32Array([-1, 0, 0, 1, 0, 0]) }],
  }]);
  setGeometryGroupEdgeColor(group, 0xff0000, [], [9], "hidden");
  const primary = group.children.find((child) => child.userData.isTopologicalEdgeLine);
  const hidden = primary.userData.hiddenStyleLine;
  const scene = new THREE.Scene();
  scene.add(group);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
  camera.position.z = 10;
  camera.lookAt(0, 0, 0);
  const requests = [];
  const fakeWorker = {
    postMessage(request) { requests.push(request); },
    terminate() { this.terminated = true; },
  };
  const scheduler = new EdgeVisibilityWorker(fakeWorker);
  const renderer = { clear() {}, render() {} };
  const draw = (active = false) => renderSceneWithDepthPrepass(
    renderer, scene, camera, group, false, !active, scheduler,
  );

  draw();
  assert.equal(requests.length, 1);
  assert.equal(primary.geometry.instanceCount, 1);
  assert.equal(hidden.geometry.instanceCount, 1);
  draw();
  assert.equal(requests.length, 1);

  camera.position.x = 1;
  draw(true);
  draw();
  assert.equal(requests.length, 1);
  fakeWorker.onmessage({ data: { key: requests[0].key, results: calculateEdgeVisibility(requests[0]) } });
  draw();
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0].key, requests[1].key);
  assert.equal(primary.geometry.instanceCount, 1);
  assert.equal(hidden.geometry.instanceCount, 1);

  const results = calculateEdgeVisibility(requests[1]);
  fakeWorker.onmessage({ data: { key: requests[1].key, results } });
  draw();
  assert.equal(primary.userData.isEdgeVisibilitySplit, true);
  assert.deepEqual(Array.from(primary.geometry.attributes.instanceStart.data.array),
    results[0].visiblePositions.map(Math.fround));
  assert.deepEqual(Array.from(hidden.geometry.attributes.instanceStart.data.array),
    results[0].hiddenPositions.map(Math.fround));
  draw();
  assert.equal(requests.length, 2);
  scheduler.dispose();
  assert.equal(fakeWorker.terminated, true);
});

test("worker failures leave rendering on the nonblocking fallback", () => {
  const fakeWorker = {
    postMessage() { throw new Error("unavailable"); },
    terminate() { this.terminated = true; },
  };
  const scheduler = new EdgeVisibilityWorker(fakeWorker);
  assert.equal(scheduler.get("view", () => ({})), undefined);
  assert.equal(fakeWorker.terminated, true);
  assert.equal(scheduler.get("view", () => { throw new Error("must not retry"); }), undefined);
});

test("worker classification matches synchronous rendering for transformed perspective geometry", () => {
  const group = createGeometryGroup([{
    faceIndex: 0,
    positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [
      { edgeIndex: 1, positions: new Float32Array([-1, -1, 0, 1, -1, 0]) },
      { edgeIndex: 2, positions: new Float32Array([-2, 0, -1, 2, 0, -1]) },
    ],
  }]);
  group.position.set(0.3, 0.1, 0);
  setGeometryGroupEdgeColor(group, 0xff0000, [], [1, 2], "hidden");
  const scene = new THREE.Scene();
  scene.add(group);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0.5, 0.5, 5);
  camera.lookAt(0, 0, 0);
  const renderer = { clear() {}, render() {} };
  let request;
  const scheduler = new EdgeVisibilityWorker({ postMessage(value) { request = value; }, terminate() {} });
  renderSceneWithDepthPrepass(renderer, scene, camera, group, false, true, scheduler);
  const results = calculateEdgeVisibility(request);
  renderSceneWithDepthPrepass(renderer, scene, camera, group);
  for (const result of results) {
    const primary = group.children.find((child) => child.uuid === result.id);
    const hidden = primary.userData.hiddenStyleLine;
    assert.deepEqual(Array.from(primary.geometry.attributes.instanceStart.data.array), result.visiblePositions.map(Math.fround));
    assert.deepEqual(Array.from(hidden.geometry.attributes.instanceStart.data.array), result.hiddenPositions.map(Math.fround));
    assert.deepEqual(Array.from(primary.geometry.attributes.instanceDistanceStart.data.array), result.visibleDistances.map(Math.fround));
    assert.deepEqual(Array.from(hidden.geometry.attributes.instanceDistanceStart.data.array), result.hiddenDistances.map(Math.fround));
  }
  assert.ok(request.edges.some((edge) => edge.incident.length > 0));
});
