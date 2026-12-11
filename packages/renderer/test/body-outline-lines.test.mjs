import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { BodyOutlineLines } from "../src/body-outline-lines.ts";
import {
  DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS,
  visibleOutlineIntervals,
} from "../src/outline-redundancy.ts";
import { createGeometryGroup, setGeometryGroupBodyOutlineStyle, setGeometryGroupEdgeThickness } from "../src/index.ts";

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

test("outlines are body-space depth-tested lines with model-space dash distances", () => {
  const { group, camera, outlines } = fixture();
  outlines.update(camera, 800, 600);
  outlines.attach();
  const line = outline(group);
  assert.equal(line.userData.bodyIndex, 1);
  assert.equal(line.material.color.getHex(), 0x123456);
  assert.equal(line.material.linewidth, 2);
  assert.equal(line.material.depthTest, true);
  assert.equal(line.material.depthWrite, true);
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

test("hard edges suppress only matching outline portions and retain dash phase", () => {
  const group = new THREE.Group();
  group.userData.bodyOutlines = new Map([[1, { color: 0, thickness: 2, dashSize: 1 }]]);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(4, 2), new THREE.MeshBasicMaterial());
  face.userData.bodyIndex = 1;
  face.userData.faceIndex = 10;
  group.add(face);
  const edge = new LineSegments2(
    new LineSegmentsGeometry().setPositions([-1, 1, 0, 1, 1, 0]),
    new LineMaterial({ linewidth: 2 }),
  );
  Object.assign(edge.userData, { isEdgeLine: true, bodyIndex: 1, faceIndices: [10] });
  group.add(edge);
  const camera = new THREE.OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 10;
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  const top = () => {
    outlines.update(camera, 800, 800);
    outlines.attach();
    const line = outline(group);
    const data = line.geometry.attributes.instanceStart.data.array;
    const distances = line.geometry.attributes.instanceDistanceStart.data.array;
    const result = [];
    for (let i = 0; i < data.length; i += 6) {
      if (data[i + 1] === 1 && data[i + 4] === 1) {
        result.push([data[i], data[i + 3], distances[i / 3], distances[i / 3 + 1]]);
      }
    }
    outlines.detach();
    return result;
  };
  assert.deepEqual(top(), [[2, 1, 8, 9], [-1, -2, 11, 12]]);
  edge.userData.faceIndices = [11];
  assert.deepEqual(top(), [[2, -2, 8, 12]]);
  edge.userData.faceIndices = [10];
  edge.visible = false;
  assert.deepEqual(top(), [[2, -2, 8, 12]]);
  edge.visible = true;
  edge.userData.isSmoothEdge = true;
  assert.deepEqual(top(), [[2, -2, 8, 12]]);
  edge.userData.isSmoothEdge = false;
  edge.material.linewidth = 0;
  assert.deepEqual(top(), [[2, -2, 8, 12]]);
  outlines.dispose();
});

test("redundancy respects distance, orientation, depth, and multiple edge segments", () => {
  const camera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
  const a = new THREE.Vector3(0, 0, -10);
  const b = new THREE.Vector3(10, 0, -10);
  const segment = (x1, y1, z1, x2, y2, z2) => ({
    a: new THREE.Vector3(x1, y1, z1),
    b: new THREE.Vector3(x2, y2, z2),
    thickness: 2,
  });
  const visible = (edges) => visibleOutlineIntervals(a, b, edges, 2, camera, 1000);
  assert.deepEqual(visible([segment(2, 0.03, -10, 8, 0.03, -10)]), [[0, 0.2], [0.8, 1]]);
  assert.deepEqual(visible([segment(2, 0.05, -10, 8, 0.05, -10)]), [[0, 1]]);
  assert.deepEqual(visible([segment(2, 0, -11, 8, 0, -11)]), [[0, 1]]);
  assert.deepEqual(visible([segment(5, -1, -10, 5, 1, -10)]), [[0, 1]]);
  assert.deepEqual(visible([
    segment(0, 0, -10, 4, 0, -10),
    segment(3, 0, -10, 7, 0, -10),
    segment(8, 0, -10, 10, 0, -10),
  ]), [[0.7, 0.8]]);
  const tapered = visible([segment(2, 0.01, -10, 8, 0.07, -10)]);
  assert.ok(Math.abs(tapered[0][1] - 0.2) < 1e-10);
  assert.ok(Math.abs(tapered[1][0] - 0.5) < 1e-10);
});

test("perspective distance tolerance changes with depth and zoom", () => {
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
  const a = new THREE.Vector3(0, 0, -10);
  const b = new THREE.Vector3(2, 0, -10);
  const edge = { a: new THREE.Vector3(0, 0.05, -10), b: new THREE.Vector3(2, 0.05, -10), thickness: 2 };
  assert.deepEqual(visibleOutlineIntervals(a, b, [edge], 2, camera, 1000), []);
  camera.zoom = 2;
  camera.updateProjectionMatrix();
  assert.deepEqual(visibleOutlineIntervals(a, b, [edge], 2, camera, 1000), [[0, 1]]);
});

test("tunable tolerances include zero, existing defaults and twice the defaults", () => {
  const camera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
  const a = new THREE.Vector3(0, 0, -10);
  const b = new THREE.Vector3(10, 0, -10);
  const edge = (angle, distance = 0) => {
    const tangent = Math.tan(THREE.MathUtils.degToRad(angle));
    return {
      a: new THREE.Vector3(0, distance - 5 * tangent, -10),
      b: new THREE.Vector3(10, distance + 5 * tangent, -10),
      thickness: 2,
    };
  };
  const visible = (segment, parallelismDegrees, distanceMultiplier) => visibleOutlineIntervals(
    a, b, [segment], 2, camera, 1000, { parallelismDegrees, distanceMultiplier },
  );
  const angle = DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS.parallelismDegrees;
  assert.deepEqual(visible(edge(0), 0, 0), []);
  assert.deepEqual(visible(edge(1), 0, 2), [[0, 1]]);
  assert.notDeepEqual(visible(edge(4), angle, 2), [[0, 1]]);
  assert.deepEqual(visible(edge(8), angle, 2), [[0, 1]]);
  assert.notDeepEqual(visible(edge(8), 2 * angle, 2), [[0, 1]]);
  assert.deepEqual(visible(edge(12), 2 * angle, 2), [[0, 1]]);
  assert.deepEqual(visible(edge(0, 0.01), angle, 0), [[0, 1]]);
  assert.deepEqual(visible(edge(0, 0.05), angle, 1), [[0, 1]]);
  assert.deepEqual(visible(edge(0, 0.05), angle, 2), []);
});

test("threshold changes refresh cached outlines and persist when a model is replaced", () => {
  const group = new THREE.Group();
  group.userData.bodyOutlines = new Map([[1, { color: 0, thickness: 2, dashSize: 0 }]]);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(4, 2), new THREE.MeshBasicMaterial());
  Object.assign(face.userData, { bodyIndex: 1, faceIndex: 10 });
  group.add(face);
  const edge = new LineSegments2(
    new LineSegmentsGeometry().setPositions([-1, 1.05, 0, 1, 1.05, 0]),
    new LineMaterial({ linewidth: 2 }),
  );
  Object.assign(edge.userData, { isEdgeLine: true, bodyIndex: 1, faceIndices: [10] });
  group.add(edge);
  const camera = new THREE.OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 10;
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  const count = () => {
    outlines.update(camera, 800, 800);
    outlines.attach();
    const count = outline(group).geometry.instanceCount;
    outlines.detach();
    return count;
  };
  assert.equal(count(), 4);
  outlines.setRedundancyThresholds({ parallelismDegrees: 0, distanceMultiplier: 2 });
  assert.equal(count(), 5);
  outlines.setGroup(group);
  assert.equal(count(), 5);
  outlines.setRedundancyThresholds({ parallelismDegrees: 0, distanceMultiplier: 0 });
  assert.equal(count(), 4);
  outlines.dispose();
});

test("production topological and fallback boundaries react to edge visibility", () => {
  for (const topological of [false, true]) {
    const mesh = {
      faceIndex: 4, bodyIndex: 1,
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
      indices: new Uint32Array([0, 1, 2]),
      ...(topological ? { edges: [{ edgeIndex: 8, positions: new Float32Array([0, 0, 0, 2, 0, 0]) }] } : {}),
    };
    const group = createGeometryGroup([mesh]);
    group.position.set(1, 2, 3);
    group.rotation.z = 0.3;
    setGeometryGroupBodyOutlineStyle(group, { thickness: 2 }, [1]);
    const camera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
    camera.position.z = 10;
    const outlines = new BodyOutlineLines();
    outlines.setGroup(group);
    const count = () => {
      outlines.update(camera, 500, 500);
      outlines.attach();
      const result = outline(group)?.geometry.instanceCount ?? 0;
      outlines.detach();
      return result;
    };
    assert.equal(count(), topological ? 2 : 0);
    setGeometryGroupEdgeThickness(group, 0);
    assert.equal(count(), 3);
    setGeometryGroupEdgeThickness(group, 1);
    assert.equal(count(), topological ? 2 : 0);
    outlines.dispose();
  }
});
