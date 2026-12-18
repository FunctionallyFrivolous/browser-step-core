import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { OutlineVisibility } from "../src/outline-visibility.ts";
import { BodyOutlineLines } from "../src/body-outline-lines.ts";

function rectangle(x1, x2, z, bodyIndex = 2) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(x2 - x1, 2),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 }),
  );
  mesh.position.set((x1 + x2) / 2, 0, z);
  mesh.userData.bodyIndex = bodyIndex;
  return mesh;
}

function setup(perspective = false) {
  const group = new THREE.Group();
  const camera = perspective
    ? new THREE.PerspectiveCamera(60, 1, 1, 100)
    : new THREE.OrthographicCamera(-4, 4, 4, -4, 1, 100);
  camera.position.z = 10;
  group.updateWorldMatrix(true, true);
  camera.updateWorldMatrix(true, false);
  return { group, camera };
}

function close(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.flat().forEach((value, i) => assert.ok(Math.abs(value - expected.flat()[i]) < 1e-6, `${value}`));
}

for (const perspective of [false, true]) {
  test(`clips hidden centerline intervals with ${perspective ? "perspective" : "orthographic"} projection`, () => {
    const { group, camera } = setup(perspective);
    const face = rectangle(-0.5, 0.5, 2);
    group.add(face);
    group.updateWorldMatrix(true, true);
    const visibility = new OutlineVisibility([face], camera, group);
    const extent = perspective ? 0.625 : 0.5;
    close(visibility.visibleIntervals(new THREE.Vector3(-2, 0, 0), new THREE.Vector3(2, 0, 0)), [
      [0, (2 - extent) / 4], [(2 + extent) / 4, 1],
    ]);
    close(visibility.visibleIntervals(new THREE.Vector3(-0.1, 0, 0), new THREE.Vector3(0.1, 0, 0)), []);
    close(visibility.visibleIntervals(new THREE.Vector3(-2, 0, 3), new THREE.Vector3(2, 0, 3)), [[0, 1]]);
    close(visibility.visibleIntervals(new THREE.Vector3(-0.4, 0, 2), new THREE.Vector3(0.4, 0, 2)), [[0, 1]]);
  });
}

test("clips segments at the near plane before projection", () => {
  const { group, camera } = setup(true);
  const visibility = new OutlineVisibility([], camera, group);
  close(visibility.visibleIntervals(new THREE.Vector3(0, 0, 9.5), new THREE.Vector3(0, 0, 6)), [[1 / 7, 1]]);
});

test("projects shared indexed vertices once per visibility update", () => {
  const { group, camera } = setup();
  const face = rectangle(-0.5, 0.5, 2);
  group.add(face);
  group.updateWorldMatrix(true, true);
  const original = THREE.Vector4.prototype.applyMatrix4;
  let transforms = 0;
  THREE.Vector4.prototype.applyMatrix4 = function (matrix) {
    transforms++;
    return original.call(this, matrix);
  };
  try {
    new OutlineVisibility([face], camera, group);
    assert.equal(transforms, 4);
    camera.position.x = 1;
    new OutlineVisibility([face], camera, group);
    assert.equal(transforms, 8);
  } finally {
    THREE.Vector4.prototype.applyMatrix4 = original;
  }
});

test("indexed and non-indexed occluders agree when triangles cross clipping planes", () => {
  for (const perspective of [false, true]) {
    const { group, camera } = setup(perspective);
    camera.far = 12;
    camera.updateProjectionMatrix();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute([
      -1, -1, 9.5, 1, -1, 8, 1, 1, 8, -1, 1, -3,
    ], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const indexed = new THREE.Mesh(geometry);
    const expanded = new THREE.Mesh(geometry.toNonIndexed());
    group.add(indexed, expanded);
    group.updateWorldMatrix(true, true);
    for (const x of [0, 1]) {
      camera.position.x = x;
      camera.lookAt(0, 0, 0);
      const a = new THREE.Vector3(-3, 0, 7);
      const b = new THREE.Vector3(3, 0, 7);
      const expected = new OutlineVisibility([expanded], camera, group).visibleIntervals(a, b);
      assert.ok(expected.length > 0 && (expected.length > 1 || expected[0][0] > 0 || expected[0][1] < 1));
      close(new OutlineVisibility([indexed], camera, group).visibleIntervals(a, b), expected);
    }
  }
});

test("partitioned occlusion tree finds separated and overlapping triangles", () => {
  const { group, camera } = setup();
  const faces = Array.from({ length: 12 }, (_, i) => rectangle(-3 + i * 0.5, -2.75 + i * 0.5, 2));
  faces.push(rectangle(-3, -2.75, 2), rectangle(-3, -2.75, 2));
  group.add(...faces);
  group.updateWorldMatrix(true, true);
  const expected = [[0, 0.125]];
  for (let i = 0; i < 11; i++) expected.push([(1.25 + i * 0.5) / 8, (1.5 + i * 0.5) / 8]);
  expected.push([6.75 / 8, 1]);
  const a = new THREE.Vector3(-4, 0, 0);
  const b = new THREE.Vector3(4, 0, 0);
  close(new OutlineVisibility(faces, camera, group).visibleIntervals(a, b), expected);
  close(new OutlineVisibility(faces.reverse(), camera, group).visibleIntervals(a, b), expected);
});

test("incident edge-on triangles do not occlude their own edges in either direction", () => {
  const { group, camera } = setup();
  camera.far = 1000;
  camera.updateProjectionMatrix();
  camera.position.set(180, 180, 240);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const geometry = new THREE.BufferGeometry();
  const coordinates = [
    20.69297981262207, 16.128496170043945, 26.484344482421875,
    19.63066864013672, 7.143758773803711, 19.411197662353516,
    20.544048309326172, 12.54344367980957, 23.832326889038086,
  ];
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(coordinates, 3));
  const face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  group.add(face);
  group.updateWorldMatrix(true, true);
  const visibility = new OutlineVisibility([face], camera, group);
  const a = new THREE.Vector3().fromArray(coordinates, 0);
  const b = new THREE.Vector3().fromArray(coordinates, 3);
  const incident = [{ face, index: 0 }];
  close(visibility.visibleIntervals(a, b, incident), [[0, 1]]);
  close(visibility.visibleIntervals(b, a, incident), [[0, 1]]);
});

test("non-incident triangles of the same face still occlude an edge", () => {
  const { group, camera } = setup();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    -2, 0, 0, 2, 0, 0, 0, -2, 0,
    -0.5, -1, 2, 0.5, -1, 2, 0.5, 1, 2,
    -0.5, -1, 2, 0.5, 1, 2, -0.5, 1, 2,
  ], 3));
  const face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  group.add(face);
  group.updateWorldMatrix(true, true);
  const visibility = new OutlineVisibility([face], camera, group);
  close(visibility.visibleIntervals(
    new THREE.Vector3(-2, 0, 0), new THREE.Vector3(2, 0, 0), [{ face, index: 0 }],
  ), [[0, 0.375], [0.625, 1]]);
});

test("outlines and silhouettes retain an incident edge-on contour", () => {
  const { group, camera } = setup();
  camera.far = 1000;
  camera.updateProjectionMatrix();
  camera.position.set(180, 180, 240);
  camera.lookAt(0, 0, 0);
  const a = new THREE.Vector3(20.69297981262207, 16.128496170043945, 26.484344482421875);
  const b = new THREE.Vector3(19.63066864013672, 7.143758773803711, 19.411197662353516);
  const c = new THREE.Vector3(20.544048309326172, 12.54344367980957, 23.832326889038086);
  const d = a.clone().add(b).sub(c);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    ...a.toArray(), ...b.toArray(), ...c.toArray(), ...d.toArray(),
  ], 3));
  geometry.setIndex([0, 1, 2, 0, 1, 3]);
  const face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  face.userData.bodyIndex = 1;
  group.add(face);
  const style = { color: 0, thickness: 1, dashSize: 0 };
  group.userData.bodyOutlines = new Map([[1, style]]);
  group.userData.bodySilhouettes = new Map([[1, style]]);
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  outlines.update(camera, 100, 100);
  outlines.attach();
  for (const silhouette of [false, true]) {
    const line = group.children.find((child) =>
      child.userData.isBodyOutline && child.userData.isBodySilhouette === silhouette);
    assert.ok(line);
    const positions = line.geometry.attributes.instanceStart.data.array;
    const found = Array.from({ length: line.geometry.instanceCount }, (_, i) => {
      const start = new THREE.Vector3().fromArray(positions, i * 6);
      const end = new THREE.Vector3().fromArray(positions, i * 6 + 3);
      return (start.distanceTo(a) < 1e-5 && end.distanceTo(b) < 1e-5) ||
        (start.distanceTo(b) < 1e-5 && end.distanceTo(a) < 1e-5);
    });
    assert.ok(found.some(Boolean));
  }
  outlines.dispose();
});

test("tests depth continuously where a segment crosses a foreground face", () => {
  const { group, camera } = setup();
  const face = rectangle(-2, 2, 1);
  group.add(face);
  group.updateWorldMatrix(true, true);
  const visibility = new OutlineVisibility([face], camera, group);
  const intervals = visibility.visibleIntervals(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 2));
  assert.equal(intervals.length, 1);
  assert.ok(Math.abs(intervals[0][0] - 0.5) < 1e-5);
  assert.equal(intervals[0][1], 1);
});

test("maps perspective visibility transitions back to model-space distances", () => {
  const { group, camera } = setup(true);
  const face = rectangle(-0.5, 0.5, 2);
  group.add(face);
  group.updateWorldMatrix(true, true);
  const visibility = new OutlineVisibility([face], camera, group);
  const intervals = visibility.visibleIntervals(new THREE.Vector3(-2, 0, 0), new THREE.Vector3(2, 0, 4));
  assert.equal(intervals.length, 2);
  assert.ok(Math.abs(intervals[0][1] - 11 / 30) < 1e-6);
  assert.ok(Math.abs(intervals[1][0] - 0.5) < 1e-5);
});

test("selected silhouettes include occluded portions regardless of the outline toggle", () => {
  const { group, camera } = setup();
  const style = { color: 0, thickness: 0, dashSize: 0 };
  group.userData.bodyOutlines = new Map([[1, style], [2, style]]);
  group.userData.bodySilhouettes = new Map([[1, style], [2, style]]);
  group.userData.selectedSilhouettes = new Set([1]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    -2, 0, 0, 2, 0, 0, 0, -2, 1,
    2, 0, 0, -2, 0, 0, 0, -2, -1,
  ], 3));
  const face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  face.userData.bodyIndex = 1;
  group.add(face, rectangle(-0.5, 0.5, 2));
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  outlines.update(camera, 100, 100);
  outlines.attach();
  const line = group.children.find((child) => child.userData.isBodySilhouette);
  assert.equal(line.geometry.instanceCount, 1);
  const positions = line.geometry.attributes.instanceStart.data.array;
  close([[positions[0], positions[3]]], [[-2, 2]]);
  outlines.detach();
  outlines.setIncludeOccluded(true);
  outlines.update(camera, 100, 100);
  outlines.attach();
  const unfiltered = group.children.find((child) => child.userData.isBodySilhouette);
  assert.equal(unfiltered.geometry.instanceCount, 1);
  assert.equal(unfiltered.material.depthTest, false);
  outlines.detach();
  outlines.setIncludeOccluded(false);
  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.equal(group.children.find((child) => child.userData.isBodySilhouette).geometry.instanceCount, 1);
  outlines.dispose();
});

test("the outline toggle does not change silhouette edges", () => {
  const { group, camera } = setup();
  const style = { color: 0, thickness: 1, dashSize: 0 };
  group.userData.bodyOutlines = new Map([[1, style], [2, style]]);
  group.userData.bodySilhouettes = new Map([[1, style], [2, style]]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    -2, 0, 0, 2, 0, 0, 0, -2, 1,
    2, 0, 0, -2, 0, 0, 0, -2, -1,
  ], 3));
  const face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  face.userData.bodyIndex = 1;
  group.add(face, rectangle(-0.5, 0.5, 2));
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  const inspect = (includeOccluded) => {
    outlines.setIncludeOccluded(includeOccluded);
    outlines.update(camera, 100, 100);
    outlines.attach();
    const silhouette = group.children.find((child) => child.userData.isBodySilhouette);
    const outline = group.children.find((child) => child.userData.isBodyOutline && !child.userData.isBodySilhouette);
    const segmentsAtCenter = (line) => {
      const positions = line.geometry.attributes.instanceStart.data.array;
      return Array.from({ length: line.geometry.instanceCount }, (_, i) => [
        positions[i * 6], positions[i * 6 + 3],
      ]).filter((_, i) => Math.abs(positions[i * 6 + 1]) < 1e-6 && Math.abs(positions[i * 6 + 4]) < 1e-6);
    };
    const result = {
      silhouetteSegments: segmentsAtCenter(silhouette),
      silhouetteDepthTest: silhouette.material.depthTest,
      silhouetteDepthWrite: silhouette.material.depthWrite,
      silhouetteRenderOrder: silhouette.renderOrder,
      outlineSegments: segmentsAtCenter(outline),
      outlineDepthTest: outline.material.depthTest,
      outlineDepthWrite: outline.material.depthWrite,
      outlineRenderOrder: outline.renderOrder,
    };
    outlines.detach();
    return result;
  };
  const excluded = inspect(false);
  const included = inspect(true);
  assert.deepEqual(excluded.silhouetteSegments, [[-2, 2]]);
  assert.equal(excluded.silhouetteDepthTest, true);
  assert.equal(excluded.silhouetteDepthWrite, true);
  assert.equal(excluded.silhouetteRenderOrder, 0);
  assert.deepEqual(included.silhouetteSegments, excluded.silhouetteSegments);
  assert.equal(included.silhouetteDepthTest, excluded.silhouetteDepthTest);
  assert.equal(included.silhouetteDepthWrite, excluded.silhouetteDepthWrite);
  assert.equal(included.silhouetteRenderOrder, excluded.silhouetteRenderOrder);
  assert.notDeepEqual(excluded.outlineSegments, included.outlineSegments);
  assert.equal(excluded.outlineDepthTest, false);
  assert.equal(excluded.outlineDepthWrite, false);
  assert.equal(excluded.outlineRenderOrder, 2);
  assert.equal(included.outlineDepthTest, true);
  assert.equal(included.outlineDepthWrite, true);
  assert.equal(included.outlineRenderOrder, 0);
  outlines.dispose();
});

for (const perspective of [false, true]) {
  test(`included outlines preserve full-width visible contours with ${perspective ? "perspective" : "orthographic"} projection`, () => {
    const { group, camera } = setup(perspective);
    const style = { color: 0x123456, thickness: 4, dashSize: 0.25 };
    group.userData.bodyOutlines = new Map([[1, style]]);
    group.userData.bodySilhouettes = new Map([[1, { ...style, thickness: 0 }]]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute([
      -2, 0, 0, 2, 0, 0, 0, -2, 0,
    ], 3));
    const face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    face.userData.bodyIndex = 1;
    group.add(face, rectangle(-0.5, 0.5, 2));
    const outlines = new BodyOutlineLines();
    outlines.setGroup(group);
    const inspect = (include) => {
      outlines.setIncludeOccluded(include);
      outlines.update(camera, 100, 100);
      outlines.attach();
      const lines = group.children.filter((child) => child.userData.isBodyOutline && child.userData.bodyIndex === 1);
      const result = lines.map((line) => ({
        positions: Array.from(line.geometry.attributes.instanceStart.data.array),
        distances: Array.from(line.geometry.attributes.instanceDistanceStart.data.array),
        depthTest: line.material.depthTest,
        depthWrite: line.material.depthWrite,
        renderOrder: line.renderOrder,
        color: line.material.color.getHex(),
        width: line.material.linewidth,
        dashSize: line.material.dashSize,
      }));
      outlines.detach();
      return result;
    };
    const excluded = inspect(false);
    const included = inspect(true);
    assert.equal(excluded.length, 1);
    assert.equal(included.length, 2);
    assert.deepEqual(included[1], excluded[0]);
    assert.deepEqual([included[1].depthTest, included[1].depthWrite, included[1].renderOrder], [false, false, 2]);
    assert.deepEqual([included[0].depthTest, included[0].depthWrite, included[0].renderOrder], [true, true, 0]);
    assert.deepEqual([included[1].color, included[1].width, included[1].dashSize], [0x123456, 4, 0.25]);
    assert.notDeepEqual(included[0].positions, included[1].positions);
    outlines.dispose();
  });
}

test("hidden outlines skip occlusion checks unless outline selection needs them", () => {
  const { group, camera } = setup();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    -2, 0, 0, 2, 0, 0, 0, -2, 1, 0, -2, -1,
  ], 3));
  geometry.setIndex([0, 1, 2, 1, 0, 3]);
  const face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  face.userData.bodyIndex = 1;
  group.userData.bodyOutlines = new Map([
    [1, { color: 0, thickness: 0, dashSize: 0 }],
    [2, { color: 0, thickness: 0, dashSize: 0 }],
  ]);
  group.userData.bodySilhouettes = new Map([
    [1, { color: 0, thickness: 1, dashSize: 0 }],
    [2, { color: 0, thickness: 0, dashSize: 0 }],
  ]);
  group.add(face, rectangle(-0.5, 0.5, 2));
  const originalGetIndex = geometry.getIndex;
  let indexReads = 0;
  geometry.getIndex = function () {
    indexReads++;
    return originalGetIndex.call(this);
  };
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  outlines.update(camera, 100, 100);
  outlines.attach();
  assert.ok(group.children.some((child) => child.userData.isBodySilhouette));
  indexReads = 0;
  camera.position.x = 1;
  camera.lookAt(0, 0, 0);
  outlines.update(camera, 100, 100);
  assert.equal(indexReads, 1);
  outlines.attach();
  group.userData.selectedOutlines = new Set([1]);
  outlines.update(camera, 100, 100);
  assert.equal(indexReads, 3);
  outlines.attach();
  assert.ok(group.children.some((child) =>
    child.userData.isBodyOutline && child.userData.isSelectionHighlight));
  outlines.dispose();
});

test("outlines and selected outlines use visible pieces and retain dash distances", () => {
  const { group, camera } = setup();
  group.userData.bodyOutlines = new Map([
    [1, { color: 0, thickness: 1, dashSize: 1 }],
    [2, { color: 0, thickness: 0, dashSize: 0 }],
  ]);
  group.userData.bodySilhouettes = new Map([
    [1, { color: 0, thickness: 0, dashSize: 0 }],
    [2, { color: 0, thickness: 0, dashSize: 0 }],
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([-2, 0, 0, 2, 0, 0, 0, -2, 0], 3));
  const face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  face.userData.bodyIndex = 1;
  const foreground = rectangle(-0.5, 0.5, 2);
  group.add(face, foreground);
  const outlines = new BodyOutlineLines();
  outlines.setGroup(group);
  const segments = () => {
    outlines.update(camera, 100, 100);
    outlines.attach();
    const line = group.children.find((child) => child.userData.isBodyOutline);
    const positions = line.geometry.attributes.instanceStart.data.array;
    const distances = line.geometry.attributes.instanceDistanceStart.data.array;
    const result = [];
    for (let i = 0; i < line.geometry.instanceCount; i++) {
      if (Math.abs(positions[i * 6 + 1]) < 1e-6 && Math.abs(positions[i * 6 + 4]) < 1e-6) {
        result.push([positions[i * 6], positions[i * 6 + 3], distances[i * 2], distances[i * 2 + 1]]);
      }
    }
    outlines.detach();
    return result;
  };
  close(segments(), [[-2, -0.5, 0, 1.5], [0.5, 2, 2.5, 4]]);
  outlines.setIncludeOccluded(true);
  close(segments(), [[-2, 2, 0, 4]]);
  outlines.attach();
  const unfiltered = group.children.find((child) => child.userData.isBodyOutline);
  assert.equal(unfiltered.material.depthTest, true);
  assert.equal(unfiltered.material.depthWrite, true);
  assert.equal(unfiltered.renderOrder, 0);
  outlines.detach();
  outlines.setIncludeOccluded(false);
  close(segments(), [[-2, -0.5, 0, 1.5], [0.5, 2, 2.5, 4]]);
  group.userData.selectedOutlines = new Set([1]);
  close(segments(), [[-2, -0.5, 0, 1.5], [0.5, 2, 2.5, 4]]);
  outlines.setIncludeOccluded(true);
  close(segments(), [[-2, 2, 0, 4]]);
  outlines.setIncludeOccluded(false);
  group.userData.hiddenBodies = new Set([2]);
  close(segments(), [[-2, 2, 0, 4]]);
  group.userData.hiddenBodies.clear();
  foreground.position.x = 4;
  close(segments(), [[-2, 2, 0, 4]]);
  foreground.position.x = 0;
  foreground.userData.bodyIndex = 1;
  close(segments(), [[-2, -0.5, 0, 1.5], [0.5, 2, 2.5, 4]]);
  outlines.dispose();
});
