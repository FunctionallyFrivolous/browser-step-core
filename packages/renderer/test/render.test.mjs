import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  alignViewToNormal,
  createGeometryGroup,
  captureGeometryAppearance,
  restoreGeometryAppearance,
  createCameraControls,
  createCameraFromViewState,
  getEdgeIndicesForFaces,
  getGeometryGroupEdgeDashSize,
  getGeometryGroupEdgeStyle,
  getGeometryGroupFaceEdgeStyle,
  getGeometryGroupFaceStyle,
  fitCameraToBounds,
  fitOrthographicCameraToBounds,
  getCameraViewState,
  PointerGestureTracker,
  raycastFace,
  raycastFaceIndex,
  raycastEdge,
  renderSceneWithDepthPrepass,
  renderSceneWithOutlines,
  renderWithSelectionColors,
  setGeometryGroupEdgeColor,
  setGeometryGroupEdgeDashSize,
  setGeometryGroupEdgeThickness,
  setGeometryGroupEdgeSelection,
  setGeometryGroupFaceColor,
  getGeometryGroupBodyOutlines,
  getGeometryGroupBodyOutlineStyle,
  setGeometryGroupOutlineSelection,
  setGeometryGroupBodyOutlineStyle,
  setGeometryGroupHiddenBodies,
  setGeometryGroupOpacity,
  setGeometryGroupShading,
  setGeometryGroupStyle,
  setGeometryGroupSmoothEdgesVisible,
  setGeometryGroupSelection,
  switchCameraProjection,
} from "../src/index.ts";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TrackballControls } from "three/addons/controls/TrackballControls.js";
import { BodySilhouettePass } from "../src/body-silhouette.ts";
import { traceOutlineContours } from "../src/outline-contours.ts";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { SelectionModel, ViewStateModel } from "../../core/src/index.ts";

test("aligns a view to either side of a plane without changing its framing", () => {
  for (const projection of ["orthographic", "perspective"]) {
    for (const normal of [[0, 1, 0], [0, -1, 0], [2, 0, 0], [1, 2, 3]]) {
      const state = {
        projection, position: [4, 5, 6], target: [1, 2, 3], up: [0, 1, 0],
        verticalSpan: 8, near: 0.1, far: 100,
      };
      const aligned = alignViewToNormal(state, normal);
      const offset = new THREE.Vector3().fromArray(aligned.position)
        .sub(new THREE.Vector3().fromArray(aligned.target));
      const direction = new THREE.Vector3().fromArray(normal).normalize();
      const up = new THREE.Vector3().fromArray(aligned.up);
      assert.ok(Math.abs(Math.abs(offset.clone().normalize().dot(direction)) - 1) < 1e-10);
      assert.ok(offset.dot(new THREE.Vector3(3, 3, 3)) >= -1e-10);
      assert.ok(Math.abs(offset.length() - Math.sqrt(27)) < 1e-10);
      assert.ok(Math.abs(up.length() - 1) < 1e-10);
      assert.ok(Math.abs(up.dot(direction)) < 1e-10);
      assert.deepEqual(
        { ...aligned, position: state.position, up: state.up },
        state,
      );
      const camera = createCameraFromViewState(aligned, 1);
      for (const mode of ["constrained", "free"]) {
        const controls = createCameraControls(camera, null, mode);
        controls.target.fromArray(aligned.target);
        controls.update();
        assert.ok(camera.position.distanceTo(new THREE.Vector3().fromArray(aligned.position)) < 1e-8);
      }
    }
  }
  assert.throws(() => alignViewToNormal(new ViewStateModel().state, [0, 0, 0]), /Invalid plane normal/);
});

test("creates constrained and free orbit camera controls", () => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 10);
  const gestures = [];
  const onStart = () => gestures.push("start");
  const onEnd = () => gestures.push("end");
  const constrained = createCameraControls(camera, null, "constrained", onStart, onEnd);
  assert.ok(constrained instanceof OrbitControls);
  assert.equal(constrained.enableDamping, false);
  constrained.dispatchEvent({ type: "start" });
  constrained.dispatchEvent({ type: "end" });
  assert.deepEqual(gestures, ["start", "end"]);

  gestures.length = 0;
  const free = createCameraControls(camera, null, "free", onStart, onEnd);
  assert.ok(free instanceof TrackballControls);
  assert.equal(free.staticMoving, true);
  free.dispatchEvent({ type: "start" });
  free.dispatchEvent({ type: "end" });
  assert.deepEqual(gestures, ["start", "end"]);
});

test("free orbit preserves the view and rotates in both directions after constrained orbit", () => {
  for (const offset of [
    new THREE.Vector3(0, 10, 0),
    new THREE.Vector3(0, -10, 0),
    new THREE.Vector3(4, 6, 8),
  ]) {
    for (const [x, y] of [[100, 0], [0, 100]]) {
      const target = new THREE.Vector3(2, 3, 4);
      const camera = new THREE.PerspectiveCamera();
      camera.position.copy(target).add(offset);
      const constrained = createCameraControls(camera, null, "constrained");
      constrained.target.copy(target);
      camera.position.copy(target).add(offset);
      constrained.update();
      const position = camera.position.clone();
      const orientation = camera.quaternion.clone();

      const free = createCameraControls(camera, null, "free");
      free.target.copy(target);
      free.update();
      assert.ok(camera.position.distanceTo(position) < 1e-10);
      assert.ok(camera.quaternion.angleTo(orientation) < 1e-7);
      assert.ok(Math.abs(camera.up.dot(camera.position.clone().sub(target).normalize())) < 1e-10);

      Object.assign(free.screen, { left: 0, top: 0, width: 500, height: 500 });
      free._onMouseDown({ button: 0, pageX: 250, pageY: 250 });
      free._onMouseMove({ pageX: 250 + x, pageY: 250 + y });
      free.update();
      assert.ok(camera.position.distanceTo(position) > 3);
      assert.ok(Math.abs(camera.position.distanceTo(target) - position.distanceTo(target)) < 1e-10);
    }
  }
});

test("restores shared camera views including orthographic zoom and clipping", () => {
  const camera = new THREE.OrthographicCamera(-4, 4, 2, -2, 0.1, 200);
  camera.position.set(6, 8, 12);
  camera.zoom = 2;
  const target = new THREE.Vector3(1, 2, 3);
  const view = new ViewStateModel(getCameraViewState(camera, target));
  view.saveBookmark("detail");
  view.setState({
    ...view.state,
    projection: "perspective",
    position: [10, 10, 10],
  });
  assert.equal(view.restoreBookmark("detail"), true);

  const restored = createCameraFromViewState(view.state, 3);
  assert.ok(restored instanceof THREE.OrthographicCamera);
  assert.equal(restored.right - restored.left, 6);
  assert.equal(restored.top - restored.bottom, 2);
  assert.deepEqual(getCameraViewState(restored, target), view.state);
});

test("saves the initial camera view after fitting the first model", () => {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100000);
  camera.position.set(1.8, 1.8, 2.4);
  const target = new THREE.Vector3();
  const view = new ViewStateModel(getCameraViewState(camera, target));
  const bounds = new THREE.Box3(
    new THREE.Vector3(-10, -5, -2),
    new THREE.Vector3(10, 5, 2),
  );
  fitOrthographicCameraToBounds(camera, bounds, target, 1);
  view.setState(getCameraViewState(camera, target));
  view.saveBookmark("initial");
  const fitted = view.state;

  view.setState({
    ...fitted,
    position: [1.8, 1.8, 2.4],
    verticalSpan: 2,
  });
  assert.equal(view.restoreBookmark("initial"), true);
  assert.deepEqual(view.state, fitted);
  assert.ok(view.state.verticalSpan > 2);
});

test("restores a perspective view with its position, target, scale, and clipping", () => {
  const camera = new THREE.PerspectiveCamera(20, 2, 0.2, 500);
  camera.position.set(6, 8, 12);
  const target = new THREE.Vector3(1, 2, 3);
  const state = getCameraViewState(camera, target);
  const restored = createCameraFromViewState(state, 1.5);

  assert.ok(restored instanceof THREE.PerspectiveCamera);
  assert.equal(restored.aspect, 1.5);
  const restoredState = getCameraViewState(restored, target);
  assert.ok(Math.abs(restoredState.verticalSpan - state.verticalSpan) < 1e-10);
  assert.deepEqual({ ...restoredState, verticalSpan: state.verticalSpan }, state);
});

test("restores free-orbit camera roll and preserves it when switching projection", () => {
  const camera = new THREE.OrthographicCamera(-2, 2, 1, -1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.up.set(1, 0, 0);
  const target = new THREE.Vector3();
  camera.lookAt(target);
  const state = getCameraViewState(camera, target);
  const restored = createCameraFromViewState(state, 2);
  assert.deepEqual(restored.up.toArray(), [1, 0, 0]);
  assert.ok(restored.quaternion.angleTo(camera.quaternion) < 1e-10);
  const perspective = switchCameraProjection(restored, target, "perspective", 2);
  assert.deepEqual(perspective.up.toArray(), [1, 0, 0]);
});

test("switches projection without clipping a zoomed-out fitted view", () => {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100000);
  camera.position.set(6, 8, 12);
  const target = new THREE.Vector3();
  const bounds = new THREE.Box3(
    new THREE.Vector3(-1, -1, -1),
    new THREE.Vector3(1, 1, 1),
  );
  fitOrthographicCameraToBounds(camera, bounds, target, 1);
  camera.zoom = 0.02;
  const span = getCameraViewState(camera, target).verticalSpan;
  const perspective = switchCameraProjection(camera, target, "perspective", 1);
  const distance = perspective.position.distanceTo(target);
  const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;

  assert.ok(perspective instanceof THREE.PerspectiveCamera);
  assert.ok(perspective.far > distance + radius);
  assert.ok(perspective.near < distance - radius);
  assert.ok(Math.abs(getCameraViewState(perspective, target).verticalSpan - span) < 1e-10);
  const orthographic = switchCameraProjection(perspective, target, "orthographic", 1);
  assert.ok(orthographic instanceof THREE.OrthographicCamera);
  assert.ok(Math.abs(getCameraViewState(orthographic, target).verticalSpan - span) < 1e-10);
});

function disposeGroup(group) {
  group.traverse((object) => {
    if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
      object.geometry.dispose();
      object.material.dispose();
    }
  });
}

function getBoundaryLines(group) {
  return group.children.filter(
    (child) =>
      child.userData.isEdgeLine &&
      !child.userData.isSelectionHighlight &&
      !child.userData.isHiddenStyleLine,
  );
}

function getSelectionHighlights(group) {
  return group.children.filter(
    (child) =>
      child.userData.isEdgeLine &&
      child.userData.isSelectionHighlight &&
      !child.userData.isObjectSilhouette,
  );
}

function getEdgeVertexCount(edge) {
  return edge.geometry.attributes.instanceStart.count * 2;
}

test("distinguishes pointer clicks from camera drags", () => {
  const gestures = new PointerGestureTracker();

  gestures.start(1, 10, 10);
  gestures.move(1, 13, 14);
  gestures.end(1, 13, 14);
  assert.equal(gestures.consumeDrag(), false);

  gestures.start(1, 10, 10);
  gestures.move(1, 14, 14);
  gestures.end(1, 14, 14);
  assert.equal(gestures.consumeDrag(), true);
  assert.equal(gestures.consumeDrag(), false);
});

test("tracks camera gestures across multiple pointers", () => {
  const gestures = new PointerGestureTracker();

  gestures.start(1, 10, 10);
  gestures.start(2, 20, 20);
  gestures.move(2, 30, 20);
  gestures.end(2, 30, 20);
  gestures.end(1, 10, 10);

  assert.equal(gestures.consumeDrag(), true);
});

test("creates a Three.js mesh for each tessellated face", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const mesh = group.children.find((child) => child instanceof THREE.Mesh);
  const boundary = group.children.find(
    (child) =>
      child.userData.isEdgeLine &&
      !child.userData.isSelectionHighlight,
  );
  const highlight = getSelectionHighlights(group)[0];

  assert.equal(
    group.children.filter(
      (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
    ).length,
    1,
  );
  assert.equal(mesh.userData.faceIndex, 4);
  assert.equal(mesh.geometry.getAttribute("position").count, 3);
  assert.deepEqual(mesh.geometry.index?.array, new Uint32Array([0, 1, 2]));
  assert.equal(mesh.geometry.getAttribute("normal").count, 3);
  assert.ok(mesh.material instanceof THREE.MeshBasicMaterial);
  assert.equal(mesh.material.color.getHex(), 0x9caec2);
  assert.equal(mesh.material.side, THREE.DoubleSide);
  assert.equal(mesh.material.transparent, true);
  assert.equal(mesh.material.opacity, 0.5);
  assert.equal(mesh.material.depthTest, true);
  assert.equal(mesh.material.depthWrite, false);
  assert.equal(mesh.material.polygonOffset, true);
  assert.equal(mesh.material.polygonOffsetFactor, 1);
  assert.equal(mesh.material.polygonOffsetUnits, 1);
  assert.equal(getEdgeVertexCount(boundary), 6);
  assert.equal(boundary.visible, true);
  assert.equal(boundary.material.color.getHex(), 0x000000);
  assert.ok(boundary.material instanceof LineMaterial);
  assert.equal(boundary.material.transparent, true);
  assert.equal(boundary.material.linewidth, 1);
  assert.equal(boundary.material.depthTest, true);
  assert.equal(boundary.material.depthWrite, true);
  assert.equal(highlight.visible, false);
  assert.equal(highlight.material.color.getHex(), 0xff0000);
  assert.equal(highlight.material.linewidth, 1);
  assert.equal(highlight.material.depthTest, true);
  assert.equal(highlight.material.depthWrite, true);
  assert.equal(boundary.renderOrder, 0);
  assert.equal(mesh.renderOrder, 1);
  assert.equal(highlight.renderOrder, 2);

  disposeGroup(group);
});

test("biases regular boundary and topological edge depth using their own width", () => {
  const bias = { value: 0.5 };
  const mesh = {
    faceIndex: 4,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  };
  for (const edges of [undefined, [
    { edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) },
    { edgeIndex: 10, positions: new Float32Array([0, 0, 0, 0, 1, 0]) },
  ]]) {
    const group = createGeometryGroup([{ ...mesh, edges }], "flat", 0.5, 1, true, bias);
    const lines = group.children.filter((child) =>
      child.userData.isEdgeLine && !child.userData.isSelectionHighlight);
    const highlight = getSelectionHighlights(group)[0];
    assert.ok(lines.length > 0);
    for (const line of lines) {
      assert.equal(line.material.uniforms.edgeDepthBias, bias);
      assert.match(line.material.vertexShader, /edgeDepthBias \* linewidth \* edgeDepthBiasWidthScale \* unitsPerPixel/);
      assert.match(line.material.vertexShader, /projectionMatrix\[1\]\[1\].*resolution\.y/);
      assert.match(line.material.vertexShader, /if \(perspective\) bias = min\(bias \* max\(-mvPosition\.z/);
      assert.match(line.material.vertexShader, /gl_Position\.z = biasedClip\.z/);
      assert.match(line.material.vertexShader, /vFragDepth = 1\.0 \+ max\(-mvPosition\.z - bias/);
      assert.equal(line.material.depthTest, true);
    }
    assert.equal(highlight.material.uniforms.edgeDepthBias, undefined);
    if (edges) {
      setGeometryGroupEdgeThickness(group, 4, [9]);
      assert.deepEqual(lines.map((line) => line.material.linewidth), [4, 1]);
    }
    bias.value = 1.25;
    assert.ok(lines.every((line) => line.material.uniforms.edgeDepthBias.value === 1.25));
    disposeGroup(group);
  }
});

test("ignores nearby boundary lines when picking faces", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const raycaster = new THREE.Raycaster(
    new THREE.Vector3(0.9, 0.9, 2),
    new THREE.Vector3(0, 0, -1),
  );

  assert.ok(getBoundaryLines(group).length > 0);
  assert.equal(raycastFaceIndex(raycaster, group), undefined);

  raycaster.set(
    new THREE.Vector3(0.2, 0.2, 2),
    new THREE.Vector3(0, 0, -1),
  );
  assert.equal(raycastFaceIndex(raycaster, group), 4);
  group.visible = false;
  assert.equal(raycastFaceIndex(raycaster, group), undefined);

  disposeGroup(group);
});

test("picks and highlights BREP edges and edits selected-edge thickness", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      bodyIndex: 0,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [
        { edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) },
        { edgeIndex: 10, positions: new Float32Array([0, 0, 0, 0, 1, 0]) },
      ],
    },
  ]);
  const faceRay = new THREE.Raycaster(
    new THREE.Vector3(0.25, 0.1, 2),
    new THREE.Vector3(0, 0, -1),
  );
  const pickedEdge = raycastEdge(
    faceRay,
    group,
    4,
    new THREE.Vector3(0.25, 0.1, 0),
  );
  assert.equal(pickedEdge.edgeIndex, 9);
  assert.equal(pickedEdge.faceIndex, 4);

  const edgeRay = new THREE.Raycaster(
    new THREE.Vector3(0.5, 0.05, 2),
    new THREE.Vector3(0, 0, -1),
  );
  assert.equal(raycastEdge(edgeRay, group).edgeIndex, 9);

  setGeometryGroupEdgeSelection(group, [9]);
  let edgeHighlight = group.children.find(
    (child) => child.userData.isEdgeSelectionHighlight && child.userData.edgeIndex === 9,
  );
  assert.equal(edgeHighlight.visible, true);
  for (const [thickness, expectedHighlight] of [[0, 1], [0.5, 1], [1, 1.5], [1.5, 2.25], [4, 3], [5, 3]]) {
    setGeometryGroupEdgeThickness(group, thickness, [9]);
    edgeHighlight = group.children.find(
      (child) => child.userData.isEdgeSelectionHighlight && child.userData.edgeIndex === 9,
    );
    const edgeLine = group.children.find(
      (child) => child.userData.isTopologicalEdgeLine && child.userData.edgeIndex === 9,
    );
    assert.equal(edgeLine.material.linewidth, thickness);
    assert.equal(edgeHighlight.material.linewidth, expectedHighlight);
    assert.equal(edgeHighlight.visible, true);
  }

  setGeometryGroupEdgeSelection(group, []);
  edgeHighlight = group.children.find(
    (child) => child.userData.isEdgeSelectionHighlight && child.userData.edgeIndex === 9,
  );
  assert.equal(edgeHighlight, undefined);
  setGeometryGroupEdgeSelection(group, [9, 10]);
  const edgeHighlights = group.children.filter((child) => child.userData.isEdgeSelectionHighlight);
  assert.equal(edgeHighlights.length, 2);
  assert.equal(edgeHighlights.find((child) => child.userData.edgeIndex === 9).material.linewidth, 3);
  assert.equal(edgeHighlights.find((child) => child.userData.edgeIndex === 10).material.linewidth, 1.5);
  setGeometryGroupEdgeThickness(group, 0.5);
  const globalHighlight = group.children.find((child) => child.userData.isEdgeSelectionHighlight);
  assert.equal(globalHighlight.material.linewidth, 1);
  setGeometryGroupEdgeSelection(group, [9, 10]);
  const reselectedHighlights = group.children.filter((child) => child.userData.isEdgeSelectionHighlight);
  assert.equal(reselectedHighlights.length, 1);
  assert.deepEqual(reselectedHighlights[0].userData.edgeIndices, [9, 10]);
  assert.equal(reselectedHighlights[0].material.linewidth, 1);
  setGeometryGroupHiddenBodies(group, new Set([0]));
  assert.equal(raycastEdge(edgeRay, group), undefined);

  disposeGroup(group);
});

test("applies thickness only to requested BREP edges and globally when unscoped", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      bodyIndex: 0,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [
        { edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) },
        { edgeIndex: 10, positions: new Float32Array([0, 0, 0, 0, 1, 0]) },
      ],
    },
    {
      faceIndex: 5,
      bodyIndex: 0,
      positions: new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [
        { edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) },
        { edgeIndex: 11, positions: new Float32Array([0, 0, 0, 0, 0, 1]) },
      ],
    },
  ]);
  const edgeLine = (edgeIndex) => group.children.find(
    (child) =>
      child.userData.isTopologicalEdgeLine &&
      child.userData.edgeIndex === edgeIndex,
  );

  assert.equal(edgeLine(9).material.linewidth, 1);
  assert.equal(edgeLine(10).material.linewidth, 1);
  assert.equal(edgeLine(11).material.linewidth, 1);
  assert.deepEqual(getEdgeIndicesForFaces(group, [4]), [9, 10]);
  assert.deepEqual(getEdgeIndicesForFaces(group, [4, 5]), [9, 10, 11]);

  setGeometryGroupEdgeThickness(group, 4, [9, 10]);
  assert.equal(edgeLine(9).material.linewidth, 4);
  assert.equal(edgeLine(10).material.linewidth, 4);
  assert.equal(edgeLine(11).material.linewidth, 1);

  setGeometryGroupEdgeThickness(group, 2);
  assert.equal(edgeLine(9).material.linewidth, 2);
  assert.equal(edgeLine(10).material.linewidth, 2);
  assert.equal(edgeLine(11).material.linewidth, 2);

  disposeGroup(group);
});

test("keeps visible and hidden styles independent per edge and restores them", () => {
  const group = createGeometryGroup([0, 1].map((faceIndex) => ({
    faceIndex,
    bodyIndex: faceIndex,
    positions: new Float32Array([
      0, 0, faceIndex, 1, 0, faceIndex, 0, 1, faceIndex,
    ]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{
      edgeIndex: faceIndex + 9,
      positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex]),
    }],
  })));
  const line = (edgeIndex) => group.children.find((child) =>
    child.userData.isTopologicalEdgeLine && child.userData.edgeIndex === edgeIndex);
  const hiddenLine = (edgeIndex) => group.children.find((child) =>
    child.userData.isHiddenStyleLine && child.userData.edgeIndex === edgeIndex);
  setGeometryGroupEdgeSelection(group, [9]);
  const original = captureGeometryAppearance(group);

  setGeometryGroupEdgeColor(group, 0x336699, [], [9], "hidden");
  setGeometryGroupEdgeThickness(group, 4, [9], "hidden");
  setGeometryGroupEdgeDashSize(group, 2, [], [9], "hidden");
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 9), {
    color: 0x000000, thickness: 1, dashSize: 0,
  });
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 9, "hidden"), {
    color: 0x336699, thickness: 4, dashSize: 2,
  });
  assert.equal(getGeometryGroupEdgeDashSize(group, [], [9]), 0);
  assert.equal(group.userData.edgeThicknessOverrides.has(9), false);
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 10), {
    color: 0x000000, thickness: 1, dashSize: 0,
  });
  assert.equal(group.children.find((child) =>
    child.userData.isEdgeSelectionHighlight && child.userData.edgeIndex === 9)?.visible, true);
  assert.equal(hiddenLine(9).material.depthFunc, THREE.GreaterDepth);
  assert.equal(hiddenLine(9).material.depthWrite, false);
  assert.ok(hiddenLine(9).geometry.getAttribute("instanceDistanceStart"));
  assert.equal(line(9).material.depthFunc, THREE.LessEqualDepth);
  assert.equal(line(9).material.depthWrite, true);
  assert.equal(
    line(9).material.linewidth * line(9).material.uniforms.edgeDepthBiasWidthScale.value,
    hiddenLine(9).material.linewidth * hiddenLine(9).material.uniforms.edgeDepthBiasWidthScale.value,
  );
  setGeometryGroupHiddenBodies(group, new Set([0]));
  setGeometryGroupHiddenBodies(group, new Set());
  assert.equal(line(9).material.linewidth, 1);

  const edited = captureGeometryAppearance(group);
  setGeometryGroupEdgeColor(group, 0x000000, [], [9], "hidden");
  setGeometryGroupEdgeThickness(group, 1, [9], "hidden");
  setGeometryGroupEdgeDashSize(group, 0, [], [9], "hidden");
  assert.equal(hiddenLine(9), undefined);
  assert.equal(line(9).material.depthWrite, true);
  restoreGeometryAppearance(group, edited);
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 9, "hidden"), {
    color: 0x336699, thickness: 4, dashSize: 2,
  });
  restoreGeometryAppearance(group, original);
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 9, "hidden"), {
    color: 0x000000, thickness: 1, dashSize: 0,
  });
  assert.equal(hiddenLine(9), undefined);
  disposeGroup(group);
});

test("classifies differing edge styles along the edge centerline, not across its width", () => {
  const group = createGeometryGroup([{
    faceIndex: 0,
    bodyIndex: 0,
    positions: new Float32Array([
      -1, 0, 2, 1, 0, 2, 0, 1, 2,
    ]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{
      edgeIndex: 9,
      positions: new Float32Array([-0.5, -0.05, 0, 0.5, -0.05, 0]),
    }, {
      edgeIndex: 10,
      positions: new Float32Array([-1, 0, 2, 1, 0, 2]),
    }],
  }]);
  const primary = group.children.find((child) =>
    child.userData.isTopologicalEdgeLine && child.userData.edgeIndex === 9);
  const incidentPrimary = group.children.find((child) =>
    child.userData.isTopologicalEdgeLine && child.userData.edgeIndex === 10);
  setGeometryGroupEdgeColor(group, 0xff0000, [], [9, 10], "hidden");
  setGeometryGroupEdgeThickness(group, 8, [], [9, 10], "hidden");
  const hidden = primary.userData.hiddenStyleLine;

  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
  camera.position.z = 10;
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const scene = new THREE.Scene();
  scene.add(group);
  const styledPasses = [];
  renderSceneWithDepthPrepass({
    clear() {},
    render() {
      if (primary.visible || hidden.visible) {
        styledPasses.push([
          primary.visible,
          hidden.visible,
          primary.material.depthTest,
          hidden.material.depthTest,
        ]);
      }
    },
  }, scene, camera, group);

  assert.equal(primary.geometry.instanceCount, 1);
  assert.equal(hidden.geometry.instanceCount, 0);
  assert.equal(incidentPrimary.geometry.instanceCount, 1);
  assert.equal(incidentPrimary.userData.hiddenStyleLine.geometry.instanceCount, 0);
  assert.equal(group.userData.topologicalEdges.get(10).incidentTriangles.length, 1);
  assert.deepEqual(styledPasses, [
    [false, true, false, false],
    [true, false, false, false],
  ]);
  assert.equal(primary.material.depthTest, true);
  assert.equal(hidden.material.depthTest, true);
  setGeometryGroupEdgeColor(group, 0x000000, [], [9], "hidden");
  setGeometryGroupEdgeThickness(group, 1, [], [9], "hidden");
  assert.equal(primary.geometry.instanceCount, 1);
  assert.equal(primary.userData.hiddenStyleLine, undefined);
  disposeGroup(group);
});

test("defers edge visibility rebuilding during camera movement and restores it when settled", () => {
  const group = createGeometryGroup([{
    faceIndex: 0,
    bodyIndex: 0,
    positions: new Float32Array([
      -1, 0, 2, 1, 0, 2, 0, 1, 2,
    ]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{
      edgeIndex: 9,
      positions: new Float32Array([-0.5, -0.05, 0, 0.5, -0.05, 0]),
    }],
  }]);
  const primary = group.children.find((child) =>
    child.userData.isTopologicalEdgeLine && child.userData.edgeIndex === 9);
  setGeometryGroupEdgeColor(group, 0xff0000, [], [9], "hidden");
  setGeometryGroupEdgeThickness(group, 8, [], [9], "hidden");
  const hidden = primary.userData.hiddenStyleLine;
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
  camera.position.z = 10;
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const scene = new THREE.Scene();
  scene.add(group);
  const styledPasses = [];
  const renderer = {
    clear() {},
    render() {
      if (primary.visible || hidden.visible) {
        styledPasses.push([primary.material.depthTest, hidden.material.depthTest]);
      }
    },
  };

  renderSceneWithDepthPrepass(renderer, scene, camera, group);
  assert.equal(primary.userData.isEdgeVisibilitySplit, true);
  const initialViewKey = group.userData.edgeStyleVisibilityViewKey;

  camera.position.x = 1;
  camera.updateMatrixWorld();
  renderSceneWithDepthPrepass(renderer, scene, camera, group, false, false);
  assert.equal(primary.geometry.instanceCount, 1);
  assert.equal(hidden.geometry.instanceCount, 1);
  assert.equal(primary.userData.isEdgeVisibilitySplit, false);
  assert.deepEqual(styledPasses.slice(-2), [[true, true], [true, true]]);

  renderSceneWithDepthPrepass(renderer, scene, camera, group);
  assert.notEqual(group.userData.edgeStyleVisibilityViewKey, initialViewKey);
  assert.equal(primary.userData.isEdgeVisibilitySplit, true);
  const visibilityViewKey = group.userData.edgeStyleVisibilityViewKey;
  setGeometryGroupEdgeThickness(group, 5, [], [9], "hidden");
  assert.equal(group.userData.edgeStyleVisibilityViewKey, visibilityViewKey);
  disposeGroup(group);
});

test("keeps legitimate hidden and visible style transitions along the edge", () => {
  const group = createGeometryGroup([{
    faceIndex: 0,
    bodyIndex: 0,
    positions: new Float32Array([
      -0.5, -1, 2, 0.5, -1, 2, 0, 1, 2,
    ]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{
      edgeIndex: 9,
      positions: new Float32Array([-1, 0, 0, 1, 0, 0]),
    }],
  }]);
  const primary = group.children.find((child) =>
    child.userData.isTopologicalEdgeLine && child.userData.edgeIndex === 9);
  setGeometryGroupEdgeColor(group, 0xff0000, [], [9], "hidden");

  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
  camera.position.z = 10;
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const scene = new THREE.Scene();
  scene.add(group);
  renderSceneWithDepthPrepass({
    clear() {},
    render() {},
  }, scene, camera, group);

  const hidden = primary.userData.hiddenStyleLine;
  assert.equal(primary.geometry.instanceCount, 2);
  assert.equal(hidden.geometry.instanceCount, 1);
  const start = hidden.geometry.attributes.instanceStart;
  const end = hidden.geometry.attributes.instanceEnd;
  assert.ok(Math.abs(start.getX(0) + 0.25) < 1e-5);
  assert.ok(Math.abs(end.getX(0) - 0.25) < 1e-5);
  disposeGroup(group);
});

test("restores face selection highlight thickness with edge appearance history", () => {
  const group = createGeometryGroup([{
    faceIndex: 4,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }]);
  setGeometryGroupSelection(group, new Set([4]), "face");
  const highlight = getSelectionHighlights(group)[0];
  const before = captureGeometryAppearance(group);
  assert.equal(highlight.material.linewidth, 1.5);

  setGeometryGroupEdgeThickness(group, 4);
  assert.equal(highlight.material.linewidth, 3);
  restoreGeometryAppearance(group, before);
  assert.equal(highlight.material.linewidth, 1.5);
  assert.equal(group.userData.edgeThickness, 1);
  assert.equal(highlight.visible, true);
  disposeGroup(group);
});

test("excludes hidden bodies from visible and hidden edge style edits", () => {
  const group = createGeometryGroup([0, 1].map((faceIndex) => ({
    faceIndex,
    bodyIndex: faceIndex,
    positions: new Float32Array([
      0, 0, faceIndex, 1, 0, faceIndex, 0, 1, faceIndex,
    ]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{
      edgeIndex: faceIndex + 9,
      positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex]),
    }],
  })));
  setGeometryGroupHiddenBodies(group, new Set([0]));
  setGeometryGroupEdgeColor(group, 0x123456, [], [], "hidden");
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 9, "hidden"), {
    color: 0x000000, thickness: 1, dashSize: 0,
  });
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 10, "hidden"), {
    color: 0x123456, thickness: 1, dashSize: 0,
  });
  setGeometryGroupHiddenBodies(group, new Set());
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 9, "hidden"), {
    color: 0x000000, thickness: 1, dashSize: 0,
  });
  disposeGroup(group);
});

test("keeps smooth edges hidden during one-sided edits and restores smooth dashes", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
    {
      faceIndex: 5,
      positions: new Float32Array([1, 0, 0, 0, 0, 0, 1, -1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  setGeometryGroupSmoothEdgesVisible(group, false);
  const before = captureGeometryAppearance(group);
  setGeometryGroupEdgeDashSize(group, 2, [], [], "hidden");
  const smoothPrimary = getBoundaryLines(group).filter((line) => line.userData.isSmoothEdge);
  const smoothHidden = group.children.filter((line) =>
    line.userData.isHiddenStyleLine && line.userData.isSmoothEdge);
  assert.ok(smoothPrimary.length > 0);
  assert.ok(smoothPrimary.every((line) => !line.visible));
  assert.ok(smoothHidden.every((line) => !line.visible));
  assert.ok(smoothHidden.every((line) => line.geometry.getAttribute("instanceDistanceStart")));
  restoreGeometryAppearance(group, before);
  assert.ok(getBoundaryLines(group)
    .filter((line) => line.userData.isSmoothEdge)
    .every((line) => !line.visible));
  assert.equal(group.children.some((line) => line.userData.isHiddenStyleLine), false);
  disposeGroup(group);
});

test("hides bodies without affecting other bodies or edge visibility settings", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      bodyIndex: 1,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
    {
      faceIndex: 5,
      bodyIndex: 2,
      positions: new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const hiddenFace = group.children.find((child) => child.userData.faceIndex === 4);
  const visibleFace = group.children.find((child) => child.userData.faceIndex === 5);
  const hiddenEdges = group.children.filter(
    (child) => child.userData.bodyIndex === 1 && child.userData.isEdgeLine,
  );
  const visibleEdges = group.children.filter(
    (child) => child.userData.bodyIndex === 2 && child.userData.isEdgeLine,
  );
  const raycaster = new THREE.Raycaster(
    new THREE.Vector3(0.2, 0.2, 2),
    new THREE.Vector3(0, 0, -1),
  );

  setGeometryGroupHiddenBodies(group, new Set([1]));
  assert.equal(hiddenFace.visible, false);
  assert.equal(visibleFace.visible, true);
  assert.ok(hiddenEdges.every((edge) => !edge.visible));
  assert.ok(visibleEdges.some((edge) => edge.visible));
  assert.equal(raycastFace(raycaster, group), undefined);
  raycaster.set(
    new THREE.Vector3(2.2, 0.2, 2),
    new THREE.Vector3(0, 0, -1),
  );
  assert.equal(raycastFace(raycaster, group).faceIndex, 5);

  setGeometryGroupEdgeThickness(group, 0);
  setGeometryGroupHiddenBodies(group, new Set());
  assert.equal(hiddenFace.visible, true);
  assert.ok(hiddenEdges.every((edge) => !edge.visible));
  setGeometryGroupEdgeThickness(group, 1);
  assert.ok(hiddenEdges.some((edge) => edge.visible));

  disposeGroup(group);
});

test("keeps a hidden face color unchanged after repeated hide and show cycles", () => {
  const group = createGeometryGroup([4, 5].map((faceIndex) => ({
    faceIndex,
    bodyIndex: faceIndex - 4,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  })));
  const hiddenFace = group.children.find((child) => child.userData.faceIndex === 5);
  const originalColor = hiddenFace.material.color.getHex();

  setGeometryGroupHiddenBodies(group, new Set([1]));
  setGeometryGroupFaceColor(group, 0x123456, new Set());
  setGeometryGroupStyle(group, { faceColor: 0x123456, opacity: 0.5, visible: true });
  setGeometryGroupHiddenBodies(group, new Set());
  assert.equal(hiddenFace.material.color.getHex(), originalColor);

  setGeometryGroupSelection(group, new Set([5]));
  setGeometryGroupHiddenBodies(group, new Set([1]));
  setGeometryGroupSelection(group, new Set());
  setGeometryGroupHiddenBodies(group, new Set());
  assert.equal(hiddenFace.material.color.getHex(), originalColor);
  setGeometryGroupStyle(group, { faceColor: 0xabcdef, opacity: 0.5, visible: true });
  assert.equal(hiddenFace.material.color.getHex(), 0xabcdef);
  disposeGroup(group);
});

test("switches between flat and original shading while preserving selection", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const mesh = group.children.find((child) => child instanceof THREE.Mesh);
  const selectedFaceIndices = new Set([4]);
  setGeometryGroupSelection(group, selectedFaceIndices);

  setGeometryGroupShading(group, "original");
  assert.ok(mesh.material instanceof THREE.MeshStandardMaterial);
  assert.equal(mesh.material.color.getHex(), 0xffc7c7);
  assert.equal(mesh.material.side, THREE.DoubleSide);
  assert.equal(mesh.material.transparent, true);
  assert.equal(mesh.material.opacity, 0.5);
  assert.equal(mesh.material.depthTest, true);
  assert.equal(mesh.material.depthWrite, false);
  assert.equal(mesh.material.metalness, 0.1);
  assert.equal(mesh.material.roughness, 0.65);

  setGeometryGroupShading(group, "flat");
  assert.ok(mesh.material instanceof THREE.MeshBasicMaterial);
  assert.equal(mesh.material.color.getHex(), 0xffc7c7);
  assert.equal(mesh.material.side, THREE.DoubleSide);
  assert.equal(mesh.material.transparent, true);
  assert.equal(mesh.material.opacity, 0.5);
  assert.equal(mesh.material.depthTest, true);
  assert.equal(mesh.material.depthWrite, false);

  disposeGroup(group);
});

test("blends shading intensity while preserving face appearance and endpoint materials", () => {
  const meshes = [{
    faceIndex: 4,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }];
  const group = createGeometryGroup(meshes, 0.25);
  const mesh = group.children.find((child) => child instanceof THREE.Mesh);
  setGeometryGroupSelection(group, new Set([4]));
  setGeometryGroupOpacity(group, 0.3);

  const shader = { uniforms: {}, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  mesh.material.onBeforeCompile(shader, null);
  assert.equal(shader.uniforms.shadingIntensity.value, 0.25);
  assert.match(shader.fragmentShader, /mix\(diffuseColor\.rgb, outgoingLight, shadingIntensity\)/);
  assert.match(shader.fragmentShader, /uniform float shadingIntensity;/);
  assert.match(shader.fragmentShader, /gl_FragDepth \+=/);

  const color = mesh.material.color.getHex();
  const intermediateKey = mesh.material.customProgramCacheKey();
  setGeometryGroupShading(group, 1);
  assert.ok(mesh.material instanceof THREE.MeshStandardMaterial);
  assert.notEqual(mesh.material.customProgramCacheKey(), intermediateKey);
  assert.equal(mesh.material.color.getHex(), color);
  assert.equal(mesh.material.opacity, 0.3);
  setGeometryGroupShading(group, 0);
  assert.ok(mesh.material instanceof THREE.MeshBasicMaterial);
  assert.equal(mesh.material.color.getHex(), color);
  assert.equal(mesh.material.opacity, 0.3);

  for (const [value, Material] of [[-1, THREE.MeshBasicMaterial], [2, THREE.MeshStandardMaterial], [NaN, THREE.MeshBasicMaterial]]) {
    setGeometryGroupShading(group, value);
    assert.ok(mesh.material instanceof Material);
  }
  disposeGroup(group);
});

test("applies shading to selected bodies or all visible bodies without changing hidden bodies", () => {
  const group = createGeometryGroup([0, 1, 2, 3].map((faceIndex) => ({
    faceIndex,
    bodyIndex: faceIndex < 2 ? 0 : faceIndex - 1,
    positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex, 0, 1, faceIndex]),
    indices: new Uint32Array([0, 1, 2]),
  })));
  const faces = group.children.filter((child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine);
  const materials = () => faces.map((face) => face.material);
  setGeometryGroupShading(group, 1, undefined, new Set([2]));
  const initial = materials();

  setGeometryGroupSelection(group, new Set([0, 1]));
  setGeometryGroupOpacity(group, 0.3, new Set([0]));
  setGeometryGroupHiddenBodies(group, new Set([2]));
  setGeometryGroupShading(group, 1, undefined, new Set([0, 2]));
  assert.ok(faces[0].material instanceof THREE.MeshStandardMaterial);
  assert.ok(faces[1].material instanceof THREE.MeshStandardMaterial);
  assert.equal(faces[2].material, initial[2]);
  assert.equal(faces[3].material, initial[3]);
  assert.equal(faces[0].material.opacity, 0.3);

  const selectedMaterials = materials();
  setGeometryGroupShading(group, 1, undefined, new Set([1]));
  assert.equal(faces[0].material, selectedMaterials[0]);
  assert.ok(faces[2].material instanceof THREE.MeshStandardMaterial);

  setGeometryGroupShading(group, 0);
  assert.ok(faces.slice(0, 3).every((face) => face.material instanceof THREE.MeshBasicMaterial));
  assert.equal(faces[3].material, initial[3]);
  assert.ok(faces[3].material instanceof THREE.MeshStandardMaterial);
  setGeometryGroupHiddenBodies(group, new Set());
  assert.equal(faces[3].material, initial[3]);
  setGeometryGroupShading(group, 1);
  assert.ok(faces.every((face) => face.material instanceof THREE.MeshStandardMaterial));
  disposeGroup(group);
});

test("sets opacity on all face meshes without changing boundary overlays", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
    {
      faceIndex: 5,
      positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const meshes = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const boundaries = getBoundaryLines(group);
  const highlights = getSelectionHighlights(group);

  setGeometryGroupOpacity(group, 0.25);

  assert.ok(meshes.every((mesh) => mesh.material.opacity === 0.25));
  assert.ok(boundaries.every((boundary) => boundary.material.opacity === 1));
  assert.ok(highlights.every((highlight) => highlight.material.opacity === 1));

  disposeGroup(group);
});

test("applies opacity to selected faces or bodies and preserves overrides across style changes", () => {
  const group = createGeometryGroup(
    [4, 5, 6, 7].map((faceIndex) => ({
      faceIndex,
      bodyIndex: faceIndex < 6 ? 1 : 2,
      positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex, 0, 1, faceIndex]),
      indices: new Uint32Array([0, 1, 2]),
    })),
  );
  const faces = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const opacities = () => faces.map((face) => face.material.opacity);
  const selection = new SelectionModel();

  selection.toggleAll([4, 5]);
  setGeometryGroupOpacity(group, 1, new Set(selection.selectedFaces));
  assert.deepEqual(opacities(), [1, 1, 0.5, 0.5]);
  assert.equal(faces[0].material.transparent, false);
  assert.equal(faces[0].material.depthWrite, true);

  selection.clear();
  selection.toggle(6);
  setGeometryGroupOpacity(group, 0, new Set(selection.selectedFaces));
  assert.deepEqual(opacities(), [1, 1, 0, 0.5]);
  assert.equal(faces[2].material.transparent, true);
  assert.equal(faces[2].material.depthWrite, false);

  setGeometryGroupStyle(group, {
    faceColor: 0x123456,
    opacity: 0.5,
    visible: true,
  });
  setGeometryGroupShading(group, "original");
  assert.deepEqual(opacities(), [1, 1, 0, 0.5]);
  assert.ok(getBoundaryLines(group).every((line) => line.material.opacity === 1));
  assert.ok(getSelectionHighlights(group).every((line) => line.material.opacity === 1));

  selection.clear();
  setGeometryGroupOpacity(group, 0.5, new Set(selection.selectedFaces));
  setGeometryGroupStyle(group, { faceColor: 0xabcdef, opacity: 0.5, visible: true });
  assert.deepEqual(opacities(), [0.5, 0.5, 0.5, 0.5]);

  disposeGroup(group);
});

test("shows true face colors for selected opacity changes until selection changes", () => {
  const group = createGeometryGroup(
    [4, 5, 6].map((faceIndex) => ({
      faceIndex,
      bodyIndex: faceIndex < 6 ? 1 : 2,
      positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex, 0, 1, faceIndex]),
      indices: new Uint32Array([0, 1, 2]),
    })),
  );
  const faces = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const highlights = getSelectionHighlights(group);
  const colors = () => faces.map((face) => face.material.color.getHex());
  const selection = new SelectionModel();

  setGeometryGroupStyle(group, { faceColor: 0x123456, opacity: 0.5, visible: true });
  selection.toggleAll([4, 5]);
  setGeometryGroupSelection(group, new Set(selection.selectedFaces), "object");
  assert.deepEqual(colors(), [0xffc7c7, 0xffc7c7, 0x123456]);

  setGeometryGroupOpacity(group, 0.25, new Set(selection.selectedFaces));
  assert.deepEqual(colors(), [0x123456, 0x123456, 0x123456]);
  assert.deepEqual(faces.map((face) => face.material.opacity), [0.25, 0.25, 0.5]);

  setGeometryGroupSelection(group, new Set(selection.selectedFaces), "face");
  assert.deepEqual(colors(), [0xffc7c7, 0xffc7c7, 0x123456]);
  assert.ok(
    highlights.every((highlight) => highlight.material.color.getHex() === 0xff0000),
  );
  assert.ok(
    highlights
      .filter((highlight) => [4, 5].includes(highlight.userData.faceIndex))
      .every((highlight) => highlight.visible),
  );

  selection.toggle(6);
  setGeometryGroupSelection(group, new Set(selection.selectedFaces), "face");
  assert.deepEqual(colors(), [0xffc7c7, 0xffc7c7, 0xffc7c7]);

  selection.toggle(4);
  setGeometryGroupSelection(group, new Set(selection.selectedFaces), "face");
  assert.deepEqual(colors(), [0x123456, 0xffc7c7, 0xffc7c7]);
  assert.ok(
    highlights
      .filter((highlight) => highlight.userData.faceIndex === 4)
      .every((highlight) => !highlight.visible),
  );
  assert.ok(
    highlights
      .filter((highlight) => [5, 6].includes(highlight.userData.faceIndex))
      .every((highlight) => highlight.visible),
  );

  disposeGroup(group);
});

test("applies shared face color, opacity, and visibility while preserving selection", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
    {
      faceIndex: 5,
      positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const faces = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const boundaries = getBoundaryLines(group);
  setGeometryGroupSelection(group, new Set([4]));

  setGeometryGroupStyle(group, {
    faceColor: 0x123456,
    opacity: 0.25,
    visible: false,
  });

  assert.equal(group.visible, false);
  assert.equal(faces[0].material.color.getHex(), 0xffc7c7);
  assert.equal(faces[0].material.opacity, 0.25);
  assert.equal(faces[1].material.color.getHex(), 0x123456);
  assert.equal(faces[1].material.opacity, 0.25);
  assert.ok(boundaries.every((boundary) => boundary.material.opacity === 1));

  disposeGroup(group);
});

test("reads face and edge styles independently of selection highlights", () => {
  const group = createGeometryGroup([0, 1].map((faceIndex) => ({
    faceIndex,
    positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex, 0, 1, faceIndex]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: faceIndex, positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex]) }],
  })));
  setGeometryGroupStyle(group, { faceColor: 0x123456, opacity: 0.8, visible: true });
  setGeometryGroupFaceColor(group, 0xabcdef, new Set([0]));
  setGeometryGroupOpacity(group, 0.25, new Set([0]));
  setGeometryGroupEdgeColor(group, 0x654321, [], [0]);
  setGeometryGroupEdgeThickness(group, 2.5, [0]);
  setGeometryGroupEdgeDashSize(group, 3, [], [0]);
  setGeometryGroupSelection(group, new Set([0, 1]), "face");
  setGeometryGroupEdgeSelection(group, [0, 1]);

  assert.deepEqual(getGeometryGroupFaceStyle(group, 0), { color: 0xabcdef, opacity: 0.25 });
  assert.deepEqual(getGeometryGroupFaceStyle(group, 1), { color: 0x123456, opacity: 0.8 });
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 0), { color: 0x654321, thickness: 2.5, dashSize: 3 });
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 1), { color: 0, thickness: 1, dashSize: 0 });
  assert.deepEqual(getGeometryGroupFaceEdgeStyle(group, 0), { color: 0x654321, thickness: 2.5, dashSize: 3 });
  assert.deepEqual(getGeometryGroupFaceEdgeStyle(group, 1), { color: 0, thickness: 1, dashSize: 0 });
  assert.equal(getGeometryGroupFaceEdgeStyle(group, 99), undefined);
  assert.equal(getGeometryGroupFaceStyle(group, 99), undefined);
  assert.equal(getGeometryGroupEdgeStyle(group, 99), undefined);

  setGeometryGroupOpacity(group, 0, new Set([0]));
  setGeometryGroupEdgeThickness(group, 0, [0]);
  setGeometryGroupEdgeDashSize(group, 0, [], [0]);
  setGeometryGroupShading(group, "original");
  assert.equal(getGeometryGroupFaceStyle(group, 0).opacity, 0);
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 0), { color: 0x654321, thickness: 0, dashSize: 0 });
  disposeGroup(group);
});

test("appearance snapshots restore mixed face, edge, outline, and shading styles", () => {
  const group = createGeometryGroup([0, 1].map((faceIndex) => ({
    faceIndex, bodyIndex: faceIndex,
    positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex, 0, 1, faceIndex]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: faceIndex, positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex]) }],
  })));
  setGeometryGroupStyle(group, { faceColor: 0x123456, opacity: 0.8, visible: true });
  setGeometryGroupFaceColor(group, 0xabcdef, new Set([0]));
  setGeometryGroupOpacity(group, 0.25, new Set([0]));
  setGeometryGroupShading(group, 0.4, undefined, new Set([0]));
  setGeometryGroupEdgeColor(group, 0x654321, [], [0]);
  setGeometryGroupEdgeThickness(group, 2.5, [0]);
  setGeometryGroupEdgeDashSize(group, 3, [], [0]);
  setGeometryGroupBodyOutlineStyle(group, { color: 0x112233, thickness: 4, dashSize: 2 }, [0]);
  setGeometryGroupBodyOutlineStyle(group, { color: 0x332211 }, [1], true);
  setGeometryGroupSelection(group, new Set([0]), "face");
  setGeometryGroupEdgeSelection(group, [0]);
  const before = captureGeometryAppearance(group);
  setGeometryGroupFaceColor(group, 0, new Set());
  setGeometryGroupOpacity(group, 1);
  setGeometryGroupShading(group, 1);
  setGeometryGroupEdgeColor(group, 0xffffff);
  setGeometryGroupEdgeThickness(group, 5);
  setGeometryGroupEdgeDashSize(group, 0);
  setGeometryGroupBodyOutlineStyle(group, { color: 0 }, [0]);
  setGeometryGroupBodyOutlineStyle(group, { color: 0 }, [1], true);
  const after = captureGeometryAppearance(group);

  restoreGeometryAppearance(group, before);
  assert.deepEqual(captureGeometryAppearance(group), before);
  assert.deepEqual(getGeometryGroupFaceStyle(group, 0), { color: 0xabcdef, opacity: 0.25 });
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 0), { color: 0x654321, thickness: 2.5, dashSize: 3 });
  assert.equal(group.children.find((object) => object.userData.faceIndex === 0 && !object.userData.isEdgeLine).material.userData.shadingIntensity, 0.4);
  restoreGeometryAppearance(group, after);
  assert.deepEqual(captureGeometryAppearance(group), after);
  disposeGroup(group);
});

test("restores face appearance without restoring stale selection highlights", () => {
  for (const scope of ["face", "object"]) {
    const group = createGeometryGroup([0, 1, 2].map((faceIndex) => ({
      faceIndex, bodyIndex: faceIndex < 2 ? 0 : 1,
      positions: new Float32Array([0, 0, faceIndex, 1, 0, faceIndex, 0, 1, faceIndex]),
      indices: new Uint32Array([0, 1, 2]),
    })));
    setGeometryGroupStyle(group, { faceColor: 0x123456, opacity: 1, visible: true });
    setGeometryGroupFaceColor(group, 0xabcdef, new Set([1]));
    const faces = group.children.filter((object) => object instanceof THREE.Mesh && !object.userData.isEdgeLine);
    const selected = scope === "object" ? [0, 1] : [0];
    setGeometryGroupSelection(group, new Set(selected), scope);
    const before = captureGeometryAppearance(group);
    setGeometryGroupFaceColor(group, 0x789abc, new Set(selected));
    const after = captureGeometryAppearance(group);
    restoreGeometryAppearance(group, before);
    assert.ok(selected.every((index) => faces[index].material.color.getHex() === 0xffc7c7));
    restoreGeometryAppearance(group, after);
    assert.ok(selected.every((index) => faces[index].material.color.getHex() === 0x789abc));
    setGeometryGroupSelection(group, new Set(), scope);
    restoreGeometryAppearance(group, before);
    assert.deepEqual(faces.map((face) => face.material.color.getHex()), [0x123456, 0xabcdef, 0x123456]);
    setGeometryGroupSelection(group, new Set(selected), scope);
    setGeometryGroupSelection(group, new Set(), scope);
    assert.deepEqual(faces.map((face) => face.material.color.getHex()), [0x123456, 0xabcdef, 0x123456]);
    restoreGeometryAppearance(group, after);
    assert.deepEqual(faces.map((face) => face.material.color.getHex()), [
      0x789abc, scope === "object" ? 0x789abc : 0xabcdef, 0x123456,
    ]);
    setGeometryGroupSelection(group, new Set([2]), scope);
    restoreGeometryAppearance(group, before);
    assert.equal(faces[2].material.color.getHex(), 0xffc7c7);
    setGeometryGroupSelection(group, new Set(), scope);
    assert.deepEqual(faces.map((face) => face.material.color.getHex()), [0x123456, 0xabcdef, 0x123456]);
    setGeometryGroupHiddenBodies(group, new Set([0]));
    restoreGeometryAppearance(group, after);
    setGeometryGroupHiddenBodies(group, new Set());
    setGeometryGroupSelection(group, new Set(selected), scope);
    setGeometryGroupSelection(group, new Set(), scope);
    assert.deepEqual(faces.map((face) => face.material.color.getHex()), [
      0x789abc, scope === "object" ? 0x789abc : 0xabcdef, 0x123456,
    ]);
    disposeGroup(group);
  }
});

test("reads face boundary styles without topological edge geometry", () => {
  const group = createGeometryGroup([{
    faceIndex: 4,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }]);
  setGeometryGroupEdgeColor(group, 0x012345, [4]);
  setGeometryGroupEdgeThickness(group, 2);
  setGeometryGroupEdgeDashSize(group, 4, [4]);
  setGeometryGroupSelection(group, new Set([4]), "face");
  assert.deepEqual(getGeometryGroupFaceEdgeStyle(group, 4), {
    color: 0x012345, thickness: 2, dashSize: 4,
  });
  disposeGroup(group);
});

test("limits selected edges to faces belonging to visible bodies", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      bodyIndex: 0,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [
        { edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) },
        { edgeIndex: 10, positions: new Float32Array([0, 0, 0, 0, 1, 0]) },
      ],
    },
    {
      faceIndex: 5,
      bodyIndex: 1,
      positions: new Float32Array([0, 0, 2, 1, 0, 2, 0, 1, 2]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [
        { edgeIndex: 11, positions: new Float32Array([0, 0, 2, 1, 0, 2]) },
        { edgeIndex: 12, positions: new Float32Array([0, 0, 2, 0, 1, 2]) },
      ],
    },
  ]);
  const smoothEdges = [9, 11];
  const bodyFaces = new Map([[0, [4]], [1, [5]]]);
  const hiddenBodies = new Set([1]);
  const visibleFaces = [...bodyFaces]
    .filter(([bodyIndex]) => !hiddenBodies.has(bodyIndex))
    .flatMap(([, faceIndices]) => faceIndices);
  const visibleEdges = new Set(getEdgeIndicesForFaces(group, visibleFaces));
  const selectedSmoothEdges = smoothEdges.filter((edgeIndex) => visibleEdges.has(edgeIndex));
  assert.deepEqual(selectedSmoothEdges, [9]);

  setGeometryGroupHiddenBodies(group, hiddenBodies);
  setGeometryGroupEdgeSelection(group, selectedSmoothEdges);
  setGeometryGroupEdgeColor(group, 0xff0000, [], selectedSmoothEdges);
  assert.deepEqual(group.children.find((object) =>
    object.userData.isTopologicalEdgeLine && object.userData.edgeIndex === 9,
  ).material.color.getHex(), 0xff0000);
  assert.deepEqual(group.children.find((object) =>
    object.userData.isTopologicalEdgeLine && object.userData.edgeIndex === 11,
  ).material.color.getHex(), 0);
  assert.deepEqual(group.children.filter((object) =>
    object.userData.isEdgeSelectionHighlight,
  ).flatMap((object) => object.userData.edgeIndices), [9]);
  disposeGroup(group);
});

test("colors selected faces or bodies and colors every face when selection is empty", () => {
  const group = createGeometryGroup([4, 5, 6, 7].map((faceIndex) => ({
    faceIndex,
    bodyIndex: faceIndex < 6 ? 0 : 1,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  })));
  const faces = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const selection = new SelectionModel();
  selection.subscribe((indices) => setGeometryGroupSelection(group, new Set(indices)));
  const colors = () => faces.map((face) => face.material.color.getHex());

  selection.select(4);
  selection.select(6);
  setGeometryGroupFaceColor(group, 0x123456, new Set(selection.selectedFaces));
  assert.deepEqual(colors(), [0x123456, 0x9caec2, 0x123456, 0x9caec2]);
  assert.ok(
    getSelectionHighlights(group)
      .filter((highlight) => [4, 6].includes(highlight.userData.faceIndex))
      .every((highlight) => highlight.visible),
  );
  setGeometryGroupStyle(group, { faceColor: 0x9caec2, opacity: 0.25, visible: true });
  assert.deepEqual(colors(), [0x123456, 0x9caec2, 0x123456, 0x9caec2]);
  selection.toggle(4);
  assert.deepEqual(colors(), [0x123456, 0x9caec2, 0xffc7c7, 0x9caec2]);
  selection.clear();
  assert.deepEqual(colors(), [0x123456, 0x9caec2, 0x123456, 0x9caec2]);

  selection.toggleAll([4, 5]);
  selection.toggleAll([6, 7]);
  setGeometryGroupFaceColor(group, 0xabcdef, new Set(selection.selectedFaces));
  selection.clear();
  assert.deepEqual(colors(), [0xabcdef, 0xabcdef, 0xabcdef, 0xabcdef]);

  selection.toggleAll([4, 5]);
  setGeometryGroupFaceColor(group, 0x654321, new Set(selection.selectedFaces));
  setGeometryGroupStyle(group, { faceColor: 0x9caec2, opacity: 0.25, visible: true });
  setGeometryGroupShading(group, "original");
  selection.clear();
  assert.deepEqual(colors(), [0x654321, 0x654321, 0xabcdef, 0xabcdef]);
  assert.ok(faces.every((face) => face.material.opacity === 0.25));

  setGeometryGroupHiddenBodies(group, new Set([1]));
  setGeometryGroupFaceColor(group, 0x9caec2, new Set());
  setGeometryGroupHiddenBodies(group, new Set());
  assert.deepEqual(colors(), [0x9caec2, 0x9caec2, 0x9caec2, 0x9caec2]);
  disposeGroup(group);
});

test("colors selected edges, faces and bodies, or edges on visible bodies", () => {
  const edge = (edgeIndex, z) => ({
    edgeIndex,
    positions: new Float32Array([0, 0, z, 1, 0, z]),
  });
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 0, edges: [edge(0, 0), edge(1, 1)] },
    { faceIndex: 1, bodyIndex: 0, edges: [edge(1, 1), edge(2, 2)] },
    { faceIndex: 2, bodyIndex: 1, edges: [edge(3, 3)] },
  ].map((mesh) => ({
    ...mesh,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  })));
  const lines = group.children.filter((child) => child.userData.isTopologicalEdgeLine);
  const colors = () => lines.map((line) => line.material.color.getHex());

  setGeometryGroupEdgeSelection(group, [0]);
  setGeometryGroupEdgeColor(group, 0x123456, [], [0]);
  assert.deepEqual(colors(), [0x123456, 0, 0, 0]);
  assert.ok(group.children.filter((child) => child.userData.isSelectionHighlight)
    .every((highlight) => highlight.material.color.getHex() === 0xff0000));
  setGeometryGroupEdgeSelection(group, []);
  setGeometryGroupEdgeColor(group, 0xabcdef, [1]);
  assert.deepEqual(colors(), [0x123456, 0xabcdef, 0xabcdef, 0]);
  setGeometryGroupEdgeColor(group, 0x654321, [0, 1]);
  assert.deepEqual(colors(), [0x654321, 0x654321, 0x654321, 0]);
  setGeometryGroupEdgeColor(group, 0x445566, [0], [3]);
  assert.deepEqual(colors(), [0x445566, 0x445566, 0x654321, 0x445566]);
  setGeometryGroupEdgeColor(group, 0xffffff, [99]);
  assert.deepEqual(colors(), [0x445566, 0x445566, 0x654321, 0x445566]);

  setGeometryGroupHiddenBodies(group, new Set([1]));
  setGeometryGroupEdgeThickness(group, 0);
  setGeometryGroupEdgeColor(group, 0x112233);
  setGeometryGroupHiddenBodies(group, new Set());
  setGeometryGroupEdgeThickness(group, 1);
  setGeometryGroupShading(group, "original");
  assert.deepEqual(colors(), [0x112233, 0x112233, 0x112233, 0x445566]);
  disposeGroup(group);
});

test("does not apply face or edge style changes to hidden bodies", () => {
  const edge = (edgeIndex, z) => ({
    edgeIndex,
    positions: new Float32Array([0, 0, z, 1, 0, z, 3, 0, z]),
  });
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 0, edges: [edge(10, 0)] },
    { faceIndex: 1, bodyIndex: 1, edges: [edge(20, 1)] },
  ].map((mesh) => ({
    ...mesh,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  })));
  const faces = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const edges = group.children.filter((child) => child.userData.isTopologicalEdgeLine);
  const face = (bodyIndex) => faces.find((item) => item.userData.bodyIndex === bodyIndex);
  const edgeLine = (edgeIndex) => edges.find((item) => item.userData.edgeIndex === edgeIndex);

  setGeometryGroupStyle(group, { faceColor: 0x123456, opacity: 0.75, visible: true });
  setGeometryGroupHiddenBodies(group, new Set([1]));

  setGeometryGroupFaceColor(group, 0xabcdef, new Set());
  setGeometryGroupFaceColor(group, 0x654321, new Set([0, 1]));
  assert.equal(face(0).material.color.getHex(), 0x654321);
  assert.equal(face(1).material.color.getHex(), 0x123456);

  setGeometryGroupOpacity(group, 0.4);
  setGeometryGroupOpacity(group, 0.2, new Set([0, 1]));
  assert.equal(face(0).material.opacity, 0.2);
  assert.equal(face(1).material.opacity, 0.75);
  setGeometryGroupOpacity(group, 0.4);
  setGeometryGroupStyle(group, { faceColor: 0xabcdef, opacity: 0.5, visible: true });
  assert.equal(face(0).material.opacity, 0.5);
  assert.equal(face(1).material.opacity, 0.75);
  assert.equal(face(1).material.color.getHex(), 0x123456);

  setGeometryGroupEdgeColor(group, 0xabcdef, [], [10, 20]);
  assert.equal(edgeLine(10).material.color.getHex(), 0xabcdef);
  assert.equal(edgeLine(20).material.color.getHex(), 0);
  setGeometryGroupEdgeDashSize(group, 2, [], [10, 20]);
  assert.equal(edgeLine(10).material.dashed, true);
  assert.equal(edgeLine(20).material.dashed, false);

  setGeometryGroupEdgeThickness(group, 2.5);
  assert.equal(edgeLine(10).material.linewidth, 2.5);
  assert.equal(edgeLine(20).material.linewidth, 1);
  setGeometryGroupEdgeThickness(group, 4, [10, 20]);
  assert.equal(edgeLine(10).material.linewidth, 4);
  assert.equal(edgeLine(20).material.linewidth, 1);

  setGeometryGroupEdgeSelection(group, [20]);
  const hiddenHighlight = group.children.find(
    (item) => item.userData.isEdgeSelectionHighlight,
  );
  assert.equal(hiddenHighlight.userData.isBodyHidden, true);
  assert.equal(hiddenHighlight.material.linewidth, 1.5);
  disposeGroup(group);
});

test("colors fallback face boundaries without changing selection highlights", () => {
  const group = createGeometryGroup([0, 1].map((faceIndex) => ({
    faceIndex,
    bodyIndex: faceIndex,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  })));
  const boundaries = getBoundaryLines(group);
  setGeometryGroupEdgeColor(group, 0x123456, [0]);
  assert.ok(boundaries.filter((line) => line.userData.faceIndex === 0)
    .every((line) => line.material.color.getHex() === 0x123456));
  assert.ok(boundaries.filter((line) => line.userData.faceIndex === 1)
    .every((line) => line.material.color.getHex() === 0));
  setGeometryGroupHiddenBodies(group, new Set([0]));
  setGeometryGroupEdgeColor(group, 0xabcdef);
  assert.ok(boundaries.every((line) => line.material.color.getHex() ===
    (line.userData.faceIndex === 0 ? 0x123456 : 0xabcdef)));
  assert.ok(getSelectionHighlights(group)
    .every((highlight) => highlight.material.color.getHex() === 0xff0000));
  disposeGroup(group);
});

test("styles dashes on selected edges, faces, bodies and visible bodies", () => {
  const edge = (edgeIndex, z) => ({
    edgeIndex,
    positions: new Float32Array([0, 0, z, 1, 0, z, 3, 0, z]),
  });
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 0, edges: [edge(0, 0), edge(1, 1)] },
    { faceIndex: 1, bodyIndex: 0, edges: [edge(1, 1), edge(2, 2)] },
    { faceIndex: 2, bodyIndex: 1, edges: [edge(3, 3)] },
  ].map((mesh) => ({
    ...mesh,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  })));
  const lines = getBoundaryLines(group);
  const sizes = () => lines.map(({ material }) => material.dashed ? material.dashSize : 0);

  setGeometryGroupEdgeDashSize(group, 2, [], [0]);
  assert.match(lines[0].material.fragmentShader, /float dashPhase = mod\( vLineDistance \+ dashOffset, dashSize \+ gapSize \)/);
  assert.match(lines[0].material.fragmentShader, /length\( vec2\( dFdx\( vLineDistance \), dFdy\( vLineDistance \) \) \)/);
  assert.match(lines[0].material.fragmentShader, /dot\( vec2\( vUv\.x, capDistance \), vec2\( vUv\.x, capDistance \) \) > 1\.0/);
  assert.deepEqual(sizes(), [2, 0, 0, 0]);
  assert.equal(getGeometryGroupEdgeDashSize(group, [], [0]), 2);
  const starts = lines[0].geometry.getAttribute("instanceDistanceStart");
  const ends = lines[0].geometry.getAttribute("instanceDistanceEnd");
  assert.deepEqual([starts.getX(0), ends.getX(0), starts.getX(1), ends.getX(1)], [0, 1, 1, 3]);
  assert.equal(lines[0].material.gapSize, 2);

  setGeometryGroupEdgeDashSize(group, 3, [1]);
  assert.deepEqual(sizes(), [2, 3, 3, 0]);
  setGeometryGroupEdgeDashSize(group, 4, [0, 1]);
  assert.deepEqual(sizes(), [4, 4, 4, 0]);
  setGeometryGroupHiddenBodies(group, new Set([1]));
  setGeometryGroupEdgeDashSize(group, 1);
  setGeometryGroupHiddenBodies(group, new Set());
  assert.deepEqual(sizes(), [1, 1, 1, 0]);
  setGeometryGroupEdgeColor(group, 0x123456, [], [0]);
  setGeometryGroupEdgeThickness(group, 2, [0]);
  setGeometryGroupEdgeSelection(group, [0]);
  assert.equal(lines[0].material.color.getHex(), 0x123456);
  assert.equal(lines[0].material.linewidth, 2);
  assert.equal(lines[0].material.dashed, true);
  assert.ok(getSelectionHighlights(group).every((line) => !line.material.dashed));
  setGeometryGroupEdgeDashSize(group, 0, [], [0]);
  assert.deepEqual(sizes(), [0, 1, 1, 0]);
  assert.equal(getGeometryGroupEdgeDashSize(group, [], [0]), 0);
  assert.equal(getGeometryGroupEdgeDashSize(group, [], [99]), undefined);
  disposeGroup(group);
});

test("styles fallback face boundaries without changing selection highlights", () => {
  const group = createGeometryGroup([0, 1].map((faceIndex) => ({
    faceIndex,
    bodyIndex: faceIndex,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  })));
  setGeometryGroupEdgeDashSize(group, 0.5, [0]);
  const lines = getBoundaryLines(group);
  assert.ok(lines.every((line) => line.material.dashed === (line.userData.faceIndex === 0)));
  setGeometryGroupHiddenBodies(group, new Set([0]));
  setGeometryGroupEdgeDashSize(group, 1);
  assert.ok(lines.every((line) => line.material.dashSize ===
    (line.userData.faceIndex === 0 ? 0.5 : 1)));
  assert.ok(getSelectionHighlights(group).every((line) => !line.material.dashed));
  disposeGroup(group);
});

test("clamps face opacity and preserves it when switching shading", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const mesh = group.children.find((child) => child instanceof THREE.Mesh);

  setGeometryGroupOpacity(group, 1.5);
  assert.equal(mesh.material.opacity, 1);

  setGeometryGroupShading(group, "original", 0.25);
  assert.equal(mesh.material.opacity, 0.25);

  setGeometryGroupShading(group, "flat", 0.25);
  assert.equal(mesh.material.opacity, 0.25);

  setGeometryGroupOpacity(group, 0.3);
  setGeometryGroupShading(group, "original");
  assert.equal(mesh.material.opacity, 0.3);

  disposeGroup(group);
});

test("switches opaque faces to depth-writing while keeping boundaries occludable", () => {
  const group = createGeometryGroup(
    [
      {
        faceIndex: 4,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      },
    ],
    "flat",
    1,
  );
  const mesh = group.children.find((child) => child instanceof THREE.Mesh);
  const boundary = getBoundaryLines(group)[0];
  const highlight = getSelectionHighlights(group)[0];

  assert.equal(mesh.material.transparent, false);
  assert.equal(mesh.material.depthWrite, true);
  assert.equal(boundary.material.depthTest, true);
  assert.equal(boundary.material.depthWrite, true);
  assert.equal(highlight.material.depthTest, true);
  assert.equal(highlight.material.depthWrite, true);

  setGeometryGroupOpacity(group, 0.5);
  assert.equal(mesh.material.transparent, true);
  assert.equal(mesh.material.depthWrite, false);

  setGeometryGroupOpacity(group, 1);
  assert.equal(mesh.material.transparent, false);
  assert.equal(mesh.material.depthWrite, true);

  disposeGroup(group);
});

test("boundary overlays omit internal triangulation edges", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([
        0, 0, 0,
        1, 0, 0,
        1, 1, 0,
        0, 1, 0,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    },
  ]);
  const boundary = group.children.find(
    (child) => child.userData.isEdgeLine,
  );

  assert.equal(getEdgeVertexCount(boundary), 8);
  assert.equal(boundary.material.color.getHex(), 0x000000);
  assert.equal(boundary.material.transparent, true);
  assert.equal(boundary.visible, true);

  disposeGroup(group);
});

test("renders a depth-only face prepass before depth-tested edges", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  setGeometryGroupSelection(group, new Set([4]));
  const face = group.children.find(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const boundary = getBoundaryLines(group)[0];
  const highlight = getSelectionHighlights(group)[0];
  const scene = new THREE.Scene();
  scene.add(group);
  const camera = new THREE.PerspectiveCamera();
  const passes = [];
  const renderer = {
    clear: (...args) => passes.push({ type: "clear", args }),
    render: () => passes.push({
      type: "render",
      colorWrite: face.material.colorWrite,
      depthWrite: face.material.depthWrite,
      transparent: face.material.transparent,
      boundaryVisible: boundary.visible,
      highlightVisible: highlight.visible,
    }),
  };

  renderSceneWithDepthPrepass(renderer, scene, camera, group);

  assert.deepEqual(passes, [
    { type: "clear", args: [true, true, true] },
    {
      type: "render",
      colorWrite: false,
      depthWrite: true,
      transparent: false,
      boundaryVisible: false,
      highlightVisible: false,
    },
    {
      type: "render",
      colorWrite: true,
      depthWrite: false,
      transparent: true,
      boundaryVisible: true,
      highlightVisible: true,
    },
  ]);
  assert.equal(boundary.material.depthTest, true);
  assert.equal(highlight.material.depthTest, true);
  assert.equal(highlight.material.depthWrite, true);

  disposeGroup(group);
});

test("classifies split edges against face-only depth for transparent PNG rendering", () => {
  const group = createGeometryGroup([{
    faceIndex: 4,
    bodyIndex: 0,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) }],
  }]);
  setGeometryGroupEdgeColor(group, 0x336699, [], [9], "hidden");
  setGeometryGroupEdgeSelection(group, [9]);
  const face = group.children.find((child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine);
  const visible = group.children.find((child) => child.userData.isTopologicalEdgeLine);
  const hidden = group.children.find((child) => child.userData.isHiddenStyleLine);
  const originalBackground = new THREE.Color(0xf1f3f5);
  const scene = new THREE.Scene();
  scene.background = originalBackground;
  scene.add(group);
  const camera = new THREE.PerspectiveCamera();
  const passes = [];
  const renderer = {
    clear: (...args) => passes.push({ type: "clear", args }),
    render: () => passes.push({
      type: "render",
      background: scene.background,
      faceVisible: face.visible,
      faceColorWrite: face.material.colorWrite,
      visibleEdge: visible.visible,
      visibleDepthWrite: visible.material.depthWrite,
      hiddenEdge: hidden.visible,
      hiddenDepthWrite: hidden.material.depthWrite,
      edgeSelection: group.children.some((object) =>
        object.userData.isEdgeSelectionHighlight && object.visible),
    }),
  };

  renderSceneWithDepthPrepass(renderer, scene, camera, group, true);

  assert.deepEqual(passes.map((pass) => pass.type), [
    "clear", "render", "clear", "render", "render", "render", "render",
  ]);
  assert.deepEqual(passes.slice(1).filter((pass) => pass.type === "render").map((pass) => ({
    faceVisible: pass.faceVisible,
    visibleEdge: pass.visibleEdge,
    hiddenEdge: pass.hiddenEdge,
    edgeSelection: pass.edgeSelection,
  })), [
    { faceVisible: true, visibleEdge: false, hiddenEdge: false, edgeSelection: false },
    { faceVisible: true, visibleEdge: false, hiddenEdge: false, edgeSelection: false },
    { faceVisible: false, visibleEdge: false, hiddenEdge: false, edgeSelection: true },
    { faceVisible: false, visibleEdge: false, hiddenEdge: true, edgeSelection: false },
    { faceVisible: false, visibleEdge: true, hiddenEdge: false, edgeSelection: false },
  ]);
  assert.equal(passes[0].args[1], true);
  assert.deepEqual(passes[2].args, [false, true, false]);
  assert.equal(passes[3].background, null);
  assert.equal(passes[4].background, null);
  assert.equal(passes[5].background, null);
  assert.equal(passes[6].background, null);
  assert.equal(passes[5].hiddenDepthWrite, false);
  assert.equal(passes[5].visibleDepthWrite, false);
  assert.equal(passes[6].hiddenDepthWrite, false);
  assert.equal(passes[6].visibleDepthWrite, false);
  assert.equal(scene.background, originalBackground);
  assert.equal(face.visible, true);
  assert.equal(face.material.colorWrite, true);
  assert.equal(hidden.visible, true);
  assert.equal(visible.visible, true);
  assert.equal(hidden.material.depthWrite, false);
  assert.equal(visible.material.depthWrite, true);
  disposeGroup(group);
});

test("renders visible face and edge highlights after outlines without clearing the background", () => {
  const group = createGeometryGroup([{
    faceIndex: 4,
    bodyIndex: 0,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) }],
  }]);
  const scene = new THREE.Scene();
  const background = new THREE.Color(0xffffff);
  scene.background = background;
  scene.add(group);
  const camera = new THREE.PerspectiveCamera();
  camera.layers.enable(2);
  const originalLayers = camera.layers.mask;
  const passes = [];
  const renderer = {
    clear: (...args) => passes.push({ clear: args }),
    render: () => passes.push({
      background: scene.background,
      visible: group.children.filter((object) =>
        object.visible && object.layers.test(camera.layers),
      ),
    }),
  };

  for (const scope of ["face", "edge"]) {
    setGeometryGroupSelection(group, new Set([4]), scope);
    setGeometryGroupEdgeSelection(group, scope === "edge" ? [9] : []);
    passes.length = 0;
    renderSceneWithOutlines(renderer, scene, camera, group, () => passes.push("outlines"));
    const highlights = getSelectionHighlights(group).filter((object) => object.visible);
    assert.ok(highlights.length > 0);
    assert.ok(passes[2].visible.every((object) => !object.userData.isSelectionHighlight));
    assert.equal(passes[3], "outlines");
    assert.equal(passes[4].background, null);
    assert.deepEqual(passes[4].visible, highlights);
    assert.ok(highlights.every((object) => !object.material.depthTest && !object.material.depthWrite));
    assert.equal(scene.background, background);
    assert.equal(camera.layers.mask, originalLayers);
  }

  setGeometryGroupHiddenBodies(group, new Set([0]));
  passes.length = 0;
  renderSceneWithOutlines(renderer, scene, camera, group, () => passes.push("outlines"), true);
  assert.deepEqual(passes.map((pass) => pass.clear ?? (pass === "outlines" ? pass : "render")), [
    [true, true, true], "render", [false, true, false], "render", "outlines",
  ]);
  assert.equal(scene.background, background);
  assert.equal(camera.layers.mask, originalLayers);
  disposeGroup(group);
});

test("restores render state if the final highlight pass fails", () => {
  const group = createGeometryGroup([{
    faceIndex: 4,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }]);
  setGeometryGroupSelection(group, new Set([4]), "face");
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xffffff);
  const background = scene.background;
  scene.add(group);
  const camera = new THREE.PerspectiveCamera();
  const originalLayers = camera.layers.mask;
  const renderer = {
    clear: () => {},
    render: () => {
      if (scene.background === null) throw new Error("highlight failure");
    },
  };
  assert.throws(() => renderSceneWithOutlines(renderer, scene, camera, group, () => {}), /highlight failure/);
  assert.equal(scene.background, background);
  assert.equal(camera.layers.mask, originalLayers);
  disposeGroup(group);
});

test("appearance edits render current face and edge styles without changing selection", () => {
  const group = createGeometryGroup([{
    faceIndex: 4, bodyIndex: 0,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    edges: [{ edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) }],
  }]);
  setGeometryGroupFaceColor(group, 0x123456, new Set([4]));
  setGeometryGroupSelection(group, new Set([4]), "face");
  setGeometryGroupEdgeSelection(group, [9]);
  const face = group.children.find((child) => child.userData.faceIndex === 4 && !child.userData.isEdgeLine);
  const scene = new THREE.Scene();
  scene.add(group);
  const camera = new THREE.PerspectiveCamera();
  const passes = [];
  const renderer = { clear() {}, render() { passes.push(face.material.color.getHex()); } };

  group.userData.appearanceEditing = true;
  setGeometryGroupOpacity(group, 0.4, new Set([4]));
  setGeometryGroupEdgeColor(group, 0xabcdef, [], [9]);
  setGeometryGroupEdgeThickness(group, 3, [9]);
  setGeometryGroupEdgeDashSize(group, 2, [], [9]);
  renderWithSelectionColors(group, () => renderSceneWithOutlines(renderer, scene, camera, group, () => {}));
  assert.deepEqual(passes, [0x123456, 0x123456]);
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 9), { color: 0xabcdef, thickness: 3, dashSize: 2 });
  assert.equal(face.material.opacity, 0.4);
  assert.deepEqual([...group.userData.selectedEdgeIndices], [9]);

  setGeometryGroupFaceColor(group, 0x654321, new Set([4]));
  renderWithSelectionColors(group, () => assert.equal(face.material.color.getHex(), 0x654321));
  group.userData.appearanceEditing = false;
  passes.length = 0;
  renderWithSelectionColors(group, () => renderSceneWithOutlines(renderer, scene, camera, group, () => {}));
  assert.deepEqual(passes, [0xffc7c7, 0xffc7c7, 0xffc7c7]);
  assert.equal(face.material.color.getHex(), 0x654321);
  assert.throws(() => renderWithSelectionColors(group, () => { throw new Error("render failed"); }), /render failed/);
  assert.equal(face.material.color.getHex(), 0x654321);
  disposeGroup(group);
});

test("classifies tangent shared boundaries as smooth and controls edge visibility", () => {
  const group = createGeometryGroup(
    [
      {
        faceIndex: 4,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      },
      {
        faceIndex: 5,
        positions: new Float32Array([1, 0, 0, 0, 0, 0, 1, -1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      },
    ],
    "flat",
    0.5,
    1,
    false,
  );
  const boundaries = getBoundaryLines(group);
  const smoothBoundaries = boundaries.filter(
    (boundary) => boundary.userData.isSmoothEdge,
  );
  const sharpBoundaries = boundaries.filter(
    (boundary) => !boundary.userData.isSmoothEdge,
  );

  assert.equal(smoothBoundaries.length, 2);
  assert.ok(smoothBoundaries.every((boundary) => !boundary.visible));
  assert.ok(sharpBoundaries.every((boundary) => boundary.visible));

  setGeometryGroupSmoothEdgesVisible(group, true);
  assert.ok(smoothBoundaries.every((boundary) => boundary.visible));

  setGeometryGroupEdgeThickness(group, 2.5);
  assert.ok(
    [...boundaries, ...getSelectionHighlights(group)].every(
      (edge) => edge.material.linewidth === 2.5,
    ),
  );

  setGeometryGroupEdgeThickness(group, 0);
  assert.ok(
    [...boundaries, ...getSelectionHighlights(group)].every(
      (edge) => !edge.visible,
    ),
  );

  disposeGroup(group);

  const sharpGroup = createGeometryGroup(
    [
      {
        faceIndex: 6,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      },
      {
        faceIndex: 7,
        positions: new Float32Array([1, 0, 0, 0, 0, 0, 1, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
    ],
    "flat",
    0.5,
    1,
    false,
  );
  const creaseBoundaries = getBoundaryLines(sharpGroup);
  assert.ok(creaseBoundaries.every((edge) => !edge.userData.isSmoothEdge));
  assert.ok(creaseBoundaries.every((edge) => edge.visible));
  disposeGroup(sharpGroup);
});

test("selects smooth topological edges for highlighting and appearance edits", () => {
  const sharedEdge = { edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) };
  const group = createGeometryGroup([
    {
      faceIndex: 4, bodyIndex: 0,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [sharedEdge, { edgeIndex: 10, positions: new Float32Array([0, 0, 0, 0, 1, 0]) }],
    },
    {
      faceIndex: 5, bodyIndex: 0,
      positions: new Float32Array([1, 0, 0, 0, 0, 0, 1, -1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [sharedEdge],
    },
    {
      faceIndex: 6, bodyIndex: 1,
      positions: new Float32Array([0, 0, 2, 1, 0, 2, 0, 1, 2]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [{ edgeIndex: 11, positions: new Float32Array([0, 0, 2, 1, 0, 2]) }],
    },
  ]);
  const smoothEdges = [9];
  setGeometryGroupEdgeSelection(group, smoothEdges);
  const highlight = group.children.find((object) => object.userData.isEdgeSelectionHighlight);
  assert.deepEqual(highlight.userData.edgeIndices, [9]);
  assert.equal(highlight.visible, true);

  setGeometryGroupEdgeColor(group, 0xff0000, [], smoothEdges);
  setGeometryGroupEdgeThickness(group, 2, smoothEdges);
  setGeometryGroupEdgeDashSize(group, 3, [], smoothEdges);
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 9), { color: 0xff0000, thickness: 2, dashSize: 3 });
  assert.deepEqual(getGeometryGroupEdgeStyle(group, 10), { color: 0, thickness: 1, dashSize: 0 });

  setGeometryGroupHiddenBodies(group, new Set([0]));
  setGeometryGroupEdgeSelection(group, smoothEdges);
  const hiddenHighlight = group.children.find((object) => object.userData.isEdgeSelectionHighlight);
  assert.equal(hiddenHighlight.visible, false);
  setGeometryGroupHiddenBodies(group, new Set());
  assert.equal(hiddenHighlight.visible, true);
  disposeGroup(group);

});

test("highlights all faces in the supplied selection", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
    {
      faceIndex: 5,
      positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const meshes = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const boundaries = getBoundaryLines(group);
  const highlights = getSelectionHighlights(group);
  const selected = new Set([4, 5]);
  setGeometryGroupSelection(group, selected);

  assert.deepEqual([...selected], [4, 5]);
  assert.ok(meshes.every((mesh) => mesh.material.color.getHex() === 0xffc7c7));
  assert.notEqual(meshes[0].material, meshes[1].material);
  assert.ok(boundaries.every((boundary) => boundary.visible));
  assert.ok(
    boundaries.every((boundary) => boundary.material.color.getHex() === 0x000000),
  );
  assert.ok(highlights.every((highlight) => highlight.visible));

  disposeGroup(group);
});

test("object scope selects complete bodies for the silhouette pass", () => {
  const vertices = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const faces = [
    [1, 2, 3],
    [0, 3, 2],
    [0, 1, 3],
    [0, 2, 1],
  ];
  const meshes = faces.map((indices, faceIndex) => ({
    faceIndex,
    bodyIndex: 7,
    positions: new Float32Array(vertices.flat()),
    indices: new Uint32Array(indices),
  }));
  const group = createGeometryGroup(meshes);
  setGeometryGroupSelection(group, new Set([0, 1, 2, 3]), "object");

  const faceMeshes = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const highlights = getSelectionHighlights(group);
  assert.ok(faceMeshes.every((mesh) => mesh.material.color.getHex() === 0xffc7c7));
  assert.ok(highlights.every((highlight) => !highlight.visible));
  assert.deepEqual([...group.userData.selectedBodies], [7]);
  setGeometryGroupSelection(group, new Set([0, 1, 2]), "object");
  assert.equal(group.userData.selectedBodies.size, 0);
  setGeometryGroupSelection(group, new Set([0, 1, 2, 3]), "face");
  assert.equal(group.userData.selectedBodies.size, 0);

  disposeGroup(group);
});

test("preserves selection highlights across body, face, and edge scopes", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      bodyIndex: 0,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [{ edgeIndex: 9, positions: new Float32Array([0, 0, 0, 1, 0, 0]) }],
    },
    {
      faceIndex: 5,
      bodyIndex: 0,
      positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const selection = new SelectionModel();
  let scope = "object";
  selection.subscribe((faces) => setGeometryGroupSelection(group, new Set(faces), scope));
  const meshes = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const highlights = getSelectionHighlights(group);

  selection.toggleAll([4, 5]);
  assert.deepEqual([...group.userData.selectedBodies], [0]);
  scope = "face";
  setGeometryGroupSelection(group, new Set(selection.selectedFaces), scope);
  assert.ok(meshes.every((mesh) => mesh.material.color.getHex() === 0xffc7c7));
  assert.ok(highlights.every((highlight) => highlight.visible));
  selection.toggle(4);
  assert.deepEqual(selection.selectedFaces, [5]);
  assert.notEqual(meshes[0].material.color.getHex(), 0xffc7c7);
  assert.equal(meshes[1].material.color.getHex(), 0xffc7c7);
  assert.equal(highlights[0].visible, false);
  assert.equal(highlights[1].visible, true);

  scope = "edge";
  setGeometryGroupSelection(group, new Set(selection.selectedFaces), scope);
  setGeometryGroupEdgeSelection(group, [9]);
  scope = "object";
  setGeometryGroupSelection(group, new Set(selection.selectedFaces), scope);
  assert.equal(meshes[1].material.color.getHex(), 0xffc7c7);
  assert.ok(group.children.some((child) => child.userData.isEdgeSelectionHighlight && child.visible));
  assert.equal(group.userData.selectedBodies.size, 0);
  selection.toggleAll([4, 5]);
  assert.deepEqual([...group.userData.selectedBodies], [0]);
  selection.toggleAll([4, 5]);
  assert.deepEqual(selection.selectedFaces, []);
  assert.ok(group.children.some((child) => child.userData.isEdgeSelectionHighlight && child.visible));

  disposeGroup(group);
});

test("face edges can be highlighted and independently deselected in edge scope", () => {
  const sharedEdge = { edgeIndex: 10, positions: new Float32Array([0, 0, 0, 1, 0, 0]) };
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      bodyIndex: 0,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [
        sharedEdge,
        { edgeIndex: 11, positions: new Float32Array([0, 0, 0, 0, 1, 0]) },
      ],
    },
    {
      faceIndex: 5,
      bodyIndex: 0,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, -1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      edges: [
        sharedEdge,
        { edgeIndex: 12, positions: new Float32Array([1, 0, 0, 1, -1, 0]) },
      ],
    },
  ]);
  const selection = new SelectionModel();
  selection.toggleAll([4, 5]);
  const selectedEdges = new Set([12]);
  for (const edgeIndex of getEdgeIndicesForFaces(group, selection.selectedFaces)) {
    selectedEdges.add(edgeIndex);
  }
  setGeometryGroupSelection(group, new Set(selection.selectedFaces), "edge");
  setGeometryGroupEdgeSelection(group, [...selectedEdges]);
  assert.deepEqual([...selectedEdges].sort(), [10, 11, 12]);
  assert.deepEqual(
    group.children.filter((child) => child.userData.isEdgeSelectionHighlight)
      .flatMap((child) => child.userData.edgeIndices).sort(),
    [10, 11, 12],
  );

  const ray = new THREE.Raycaster(new THREE.Vector3(0.5, 0.05, 2), new THREE.Vector3(0, 0, -1));
  const pickedEdge = raycastEdge(ray, group, 4, new THREE.Vector3(0.5, 0.05, 0));
  assert.equal(pickedEdge.edgeIndex, 10);
  selectedEdges.delete(pickedEdge.edgeIndex);
  setGeometryGroupEdgeSelection(group, [...selectedEdges]);
  assert.deepEqual([...group.userData.selectedEdgeIndices].sort(), [11, 12]);
  assert.deepEqual(
    group.children.filter((child) => child.userData.isEdgeSelectionHighlight)
      .flatMap((child) => child.userData.edgeIndices).sort(),
    [11, 12],
  );
  assert.deepEqual(selection.selectedFaces, [4, 5]);
  disposeGroup(group);
});

test("renders a separate projected mask for each selected body on every camera change", () => {
  const vertices = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const faces = [
    [1, 2, 3],
    [0, 3, 2],
    [0, 1, 3],
    [0, 2, 1],
  ];
  const selectedMeshes = faces.map((indices, faceIndex) => ({
    faceIndex,
    bodyIndex: 7,
    positions: new Float32Array(vertices.flat()),
    indices: new Uint32Array(indices),
  }));
  const overlappingBody = faces.map((indices, faceIndex) => ({
    faceIndex: faceIndex + faces.length,
    bodyIndex: 8,
    positions: new Float32Array(vertices.flatMap(([x, y, z]) => [x + 0.1, y + 0.1, z + 0.1])),
    indices: new Uint32Array(indices),
  }));
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(3, 3, 3);
  camera.lookAt(0.25, 0.25, 0.25);

  const group = createGeometryGroup([
    ...selectedMeshes,
    ...overlappingBody,
  ]);
  const pass = new BodySilhouettePass();
  pass.setSize(300, 200);
  pass.setGroup(group);
  let target = null;
  const color = new THREE.Color(0x123456);
  let alpha = 0.5;
  const renders = [];
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (value) => { target = value; },
    getClearColor: (value) => value.copy(color),
    getClearAlpha: () => alpha,
    setClearColor: (value, a) => { color.set(value); alpha = a; },
    clear: () => {},
    render: (scene, view) => {
      renders.push({
        target,
        view,
        geometries: scene.children.map((child) => child.geometry),
        transforms: scene.children.map((child) => child.matrix.clone()),
      });
    },
  };
  const faceMeshes = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  group.position.set(2, 0, 0);
  setGeometryGroupSelection(group, new Set([0, 1, 2, 3]), "object");
  pass.render(renderer, camera, 1);
  camera.position.set(3, -3, 3);
  camera.lookAt(0.25, 0.25, 0.25);
  pass.render(renderer, camera, 1);
  assert.equal(renders.length, 4);
  assert.equal(renders[0].view, camera);
  assert.equal(renders[2].view, camera);
  assert.deepEqual(renders[0].geometries, faceMeshes.slice(0, 4).map((mesh) => mesh.geometry));
  assert.equal(renders[0].transforms[0].elements[12], 2);
  assert.deepEqual(renders[2].geometries, renders[0].geometries);
  assert.ok(renders[0].target);
  assert.equal(renders[1].target, null);
  assert.equal(color.getHex(), 0x123456);
  assert.equal(alpha, 0.5);

  renders.length = 0;
  setGeometryGroupHiddenBodies(group, new Set([7]));
  pass.render(renderer, camera, 1);
  assert.equal(renders.length, 0);
  setGeometryGroupHiddenBodies(group, new Set());

  setGeometryGroupSelection(group, new Set([0, 1, 2, 3, 4, 5, 6, 7]), "object");
  pass.render(renderer, camera, 1);
  assert.equal(renders.length, 4);
  assert.deepEqual(renders[2].geometries, faceMeshes.slice(4).map((mesh) => mesh.geometry));
  group.visible = false;
  pass.render(renderer, camera, 1);
  assert.equal(renders.length, 4);
  group.visible = true;
  renderer.render = () => { throw new Error("render failed"); };
  assert.throws(() => pass.render(renderer, camera, 1), /render failed/);
  assert.equal(target, null);
  assert.equal(color.getHex(), 0x123456);
  assert.equal(alpha, 0.5);
  pass.dispose();
  disposeGroup(group);
});

test("updates highlights when a face is removed from the supplied selection", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
    {
      faceIndex: 5,
      positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  const meshes = group.children.filter(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const boundaries = getBoundaryLines(group);
  const highlights = getSelectionHighlights(group);
  setGeometryGroupSelection(group, new Set([4, 5]));
  const deselected = new Set([5]);
  setGeometryGroupSelection(group, deselected);

  assert.deepEqual([...deselected], [5]);
  assert.equal(meshes[0].material.color.getHex(), 0x9caec2);
  assert.equal(meshes[1].material.color.getHex(), 0xffc7c7);
  assert.equal(boundaries[0].visible, true);
  assert.equal(boundaries[1].visible, true);
  assert.equal(highlights[0].visible, false);
  assert.equal(highlights[1].visible, true);

  disposeGroup(group);
});

test("clears highlights and restores base color for an empty selection", () => {
  const group = createGeometryGroup([
    {
      faceIndex: 4,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]);
  setGeometryGroupSelection(group, new Set([4]));
  setGeometryGroupSelection(group, new Set());
  const mesh = group.children.find(
    (child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine,
  );
  const boundary = group.children.find(
    (child) =>
      child.userData.isEdgeLine &&
      !child.userData.isSelectionHighlight,
  );
  const highlight = getSelectionHighlights(group)[0];

  assert.equal(mesh.material.color.getHex(), 0x9caec2);
  assert.equal(boundary.visible, true);
  assert.equal(highlight.visible, false);

  disposeGroup(group);
});

test("fits the camera around the bounds center with viewport padding", () => {
  const camera = new THREE.PerspectiveCamera(45, 2, 0.01, 100000);
  camera.position.set(6, 8, 12);
  const bounds = new THREE.Box3(
    new THREE.Vector3(8, 18, 28),
    new THREE.Vector3(12, 22, 32),
  );
  const target = new THREE.Vector3(1, 2, 3);
  const direction = camera.position.clone().sub(target).normalize();

  fitCameraToBounds(camera, bounds, target);

  const center = bounds.getCenter(new THREE.Vector3());
  const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  const verticalFov = THREE.MathUtils.degToRad(camera.fov);
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
  const expectedDistance =
    (radius * 1.15) / Math.sin(Math.min(verticalFov, horizontalFov) / 2);

  assert.deepEqual(target.toArray(), center.toArray());
  assert.ok(
    camera.position.clone().sub(center).normalize().distanceTo(direction) < 1e-10,
  );
  assert.ok(Math.abs(camera.position.distanceTo(center) - expectedDistance) < 1e-10);
  assert.equal(camera.near, radius / 1000);
  assert.equal(camera.far, radius * 100);
});

test("uses the default view direction when the camera and target coincide", () => {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100000);
  const bounds = new THREE.Box3(
    new THREE.Vector3(-1, -1, -1),
    new THREE.Vector3(1, 1, 1),
  );
  const target = new THREE.Vector3();

  fitCameraToBounds(camera, bounds, target);

  const center = bounds.getCenter(new THREE.Vector3());
  const direction = new THREE.Vector3(1.8, 1.8, 2.4).normalize();
  assert.ok(
    camera.position.clone().sub(center).normalize().distanceTo(direction) < 1e-10,
  );
});

test("fits an orthographic camera to bounds while preserving its view direction", () => {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100000);
  camera.zoom = 3;
  camera.position.set(6, 8, 12);
  const bounds = new THREE.Box3(
    new THREE.Vector3(8, 18, 28),
    new THREE.Vector3(12, 22, 32),
  );
  const target = new THREE.Vector3(1, 2, 3);
  const direction = camera.position.clone().sub(target).normalize();
  const aspect = 2;

  fitOrthographicCameraToBounds(camera, bounds, target, aspect);

  const center = bounds.getCenter(new THREE.Vector3());
  const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  const verticalSpan = radius * 2.3;

  assert.deepEqual(target.toArray(), center.toArray());
  assert.ok(
    camera.position.clone().sub(center).normalize().distanceTo(direction) < 1e-10,
  );
  assert.ok(Math.abs(camera.top - verticalSpan / 2) < 1e-10);
  assert.ok(Math.abs(camera.right - (verticalSpan * aspect) / 2) < 1e-10);
  assert.equal(camera.near, radius / 1000);
  assert.equal(camera.far, radius * 100);
  assert.equal(camera.zoom, 1);
});

test("widens the orthographic vertical span for a portrait viewport", () => {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100000);
  const bounds = new THREE.Box3(
    new THREE.Vector3(-1, -1, -1),
    new THREE.Vector3(1, 1, 1),
  );
  const target = new THREE.Vector3();
  const aspect = 0.5;

  fitOrthographicCameraToBounds(camera, bounds, target, aspect);

  const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  assert.ok(Math.abs(camera.right - camera.left - radius * 2.3) < 1e-10);
  assert.ok(Math.abs(camera.top - camera.bottom - radius * 4.6) < 1e-10);
});

test("silhouette and outline styles are independent and skip hidden bodies", () => {
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    { faceIndex: 1, bodyIndex: 2, positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]), indices: new Uint32Array([0, 1, 2]) },
  ]);
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 1, true), { color: 0, thickness: 1, dashSize: 0 });
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 2, true), { color: 0, thickness: 1, dashSize: 0 });
  setGeometryGroupBodyOutlineStyle(group, { color: 0x123456, thickness: 2 }, [1, 2]);
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 1, true), { color: 0, thickness: 1, dashSize: 0 });
  setGeometryGroupBodyOutlineStyle(group, { color: 0xabcdef, dashSize: 3 }, [1], true);
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 1), { color: 0x123456, thickness: 2, dashSize: 0 });
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 1, true), { color: 0xabcdef, thickness: 1, dashSize: 3 });
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 2, true), { color: 0, thickness: 1, dashSize: 0 });
  setGeometryGroupOutlineSelection(group, [1], true);
  assert.deepEqual([...group.userData.selectedSilhouettes], [1]);
  assert.equal(group.userData.selectedOutlines, undefined);
  setGeometryGroupHiddenBodies(group, new Set([1]));
  setGeometryGroupBodyOutlineStyle(group, { thickness: 4 }, [1], true);
  assert.equal(getGeometryGroupBodyOutlineStyle(group, 1, true).thickness, 1);
  setGeometryGroupBodyOutlineStyle(group, { thickness: 5 }, [2]);
  assert.equal(getGeometryGroupBodyOutlineStyle(group, 2, true).thickness, 1);
});

test("body outlines default to zero thickness, follow style edits and skip hidden bodies", () => {
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    { faceIndex: 1, bodyIndex: 2, positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]), indices: new Uint32Array([0, 1, 2]) },
  ]);
  assert.deepEqual(getGeometryGroupBodyOutlines(group), [1, 2]);
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 1), { color: 0, thickness: 0, dashSize: 0 });
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 2), { color: 0, thickness: 0, dashSize: 0 });
  setGeometryGroupBodyOutlineStyle(group, { color: 0x00ff00, thickness: 3, dashSize: 2 }, [1]);
  const outlines = group.userData.bodyOutlines;
  assert.deepEqual(outlines.get(1), { color: 0x00ff00, thickness: 3, dashSize: 2 });
  setGeometryGroupBodyOutlineStyle(group, { thickness: 0 }, [1]);
  setGeometryGroupBodyOutlineStyle(group, { thickness: 1 }, [2]);
  setGeometryGroupHiddenBodies(group, new Set([2]));
  setGeometryGroupBodyOutlineStyle(group, { color: 0xff }, [2]);
  assert.equal(outlines.get(2).color, 0);

  const pass = new BodySilhouettePass();
  pass.setGroup(group);
  const renders = [];
  let target = null;
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (v) => { target = v; },
    getClearColor: (v) => v,
    getClearAlpha: () => 1,
    setClearColor: () => {},
    clear: () => {},
    readRenderTargetPixels: () => {},
    render: (scene) => renders.push(scene.children.length),
  };
  const camera = new THREE.PerspectiveCamera();
  pass.render(renderer, camera, 1);
  assert.equal(renders.length, 0);
  setGeometryGroupHiddenBodies(group, new Set());
  pass.render(renderer, camera, 1);
  assert.equal(renders.length, 5);
  pass.dispose();
  disposeGroup(group);
});

test("self-occlusion boundaries become styled lines while selection keeps its mask", () => {
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    { faceIndex: 1, bodyIndex: 1, positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]), indices: new Uint32Array([0, 1, 2]) },
  ]);
  setGeometryGroupBodyOutlineStyle(group, { color: 0x00ff00, thickness: 2, dashSize: 3 }, [1]);
  setGeometryGroupSelection(group, new Set([0, 1]), "object");
  const pass = new BodySilhouettePass();
  pass.setSize(100, 100);
  pass.setGroup(group);
  const overlays = [];
  const lines = [];
  let readCount = 0;
  let target = null;
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (value) => { target = value; },
    getClearColor: (value) => value,
    getClearAlpha: () => 1,
    setClearColor: () => {},
    clear: () => {},
    readRenderTargetPixels: (target, x, y, width, height, pixels) => {
      readCount++;
      pixels[(10 * width + 10) * 4] = 255;
      pixels[(11 * width + 10) * 4] = 255;
    },
    render: (scene) => {
      if (scene.children[0] instanceof LineSegments2) {
        if (target === null) lines.push(scene.children[0]);
        return;
      }
      const material = scene.children[0]?.material;
      if (!material?.uniforms?.useDepth) return;
      const uniforms = material.uniforms;
      overlays.push({
        useDepth: uniforms.useDepth.value,
        radius: uniforms.radius.value,
        color: uniforms.color.value.getHex(THREE.LinearSRGBColorSpace),
        shader: material.fragmentShader,
      });
    },
  };
  const camera = new THREE.OrthographicCamera();
  pass.render(renderer, camera, 2);
  assert.deepEqual(overlays.map(({ useDepth, radius, color }) =>
    ({ useDepth, radius, color })), [
    { useDepth: 1, radius: 1, color: 0xff0000 },
    { useDepth: 2, radius: 1, color: 0xff0000 },
    { useDepth: 0, radius: 3, color: 0xff0000 },
  ]);
  assert.match(overlays[0].shader, /isSelfOcclusion/);
  assert.match(overlays[0].shader, /!isInside\(beforeUv\) \|\| !isInside\(otherUv\) \|\| !isInside\(afterUv\)/);
  assert.match(overlays[0].shader, /max\(8\.0 \* distance \* max\(slope, otherSlope\), 2\.0 \* pixelSize\)/);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].material.color.getHex(), 0x00ff00);
  assert.equal(lines[0].material.linewidth, 3);
  assert.equal(lines[0].material.dashed, true);
  assert.equal(lines[0].material.dashSize, 3);
  assert.deepEqual(Array.from(lines[0].geometry.attributes.instanceDistanceStart.data.array), [0, 0.5, 0.5, 1]);
  pass.render(renderer, camera, 2);
  assert.equal(readCount, 2);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], lines[1]);
  setGeometryGroupOutlineSelection(group, [1]);
  pass.render(renderer, camera, 2);
  assert.equal(lines[2].material.color.getHex(), 0xff0000);
  assert.equal(lines[2].material.linewidth, 3);
  assert.equal(lines[2].material.dashed, false);
  assert.deepEqual(getGeometryGroupBodyOutlineStyle(group, 1), { color: 0x00ff00, thickness: 2, dashSize: 3 });
  setGeometryGroupOutlineSelection(group, []);
  pass.render(renderer, camera, 2);
  assert.equal(lines[3].material.color.getHex(), 0x00ff00);
  assert.equal(lines[3].material.dashed, true);
  let disposed = false;
  lines[3].geometry.addEventListener("dispose", () => { disposed = true; });
  setGeometryGroupBodyOutlineStyle(group, { dashSize: 0 }, [1]);
  pass.render(renderer, camera, 2);
  assert.equal(readCount, 8);
  assert.equal(disposed, true);
  assert.equal(lines[4].material.dashed, false);
  camera.position.x = 1;
  camera.updateMatrixWorld();
  pass.render(renderer, camera, 2);
  assert.equal(readCount, 10);
  pass.setSize(120, 100);
  pass.render(renderer, camera, 2);
  assert.equal(readCount, 12);
  setGeometryGroupHiddenBodies(group, new Set([1]));
  pass.render(renderer, camera, 2);
  assert.equal(readCount, 12);
  setGeometryGroupHiddenBodies(group, new Set());
  pass.render(renderer, camera, 2);
  assert.equal(readCount, 14);
  pass.setGroup(group);
  pass.render(renderer, camera, 2);
  assert.equal(readCount, 16);
  setGeometryGroupSelection(group, new Set(), "object");
  setGeometryGroupBodyOutlineStyle(group, { thickness: 0 }, [1]);
  const lineCount = lines.length;
  pass.render(renderer, camera, 2);
  assert.equal(lines.length, lineCount);
  setGeometryGroupOutlineSelection(group, [1]);
  pass.render(renderer, camera, 2);
  assert.equal(lines.at(-1).material.color.getHex(), 0xff0000);
  assert.equal(lines.at(-1).material.linewidth, 1);
  assert.equal(getGeometryGroupBodyOutlineStyle(group, 1).thickness, 0);
  setGeometryGroupOutlineSelection(group, []);
  const selectedLineCount = lines.length;
  pass.render(renderer, camera, 2);
  assert.equal(lines.length, selectedLineCount);
  setGeometryGroupOutlineSelection(group, [1]);
  setGeometryGroupBodyOutlineStyle(group, { thickness: 2 }, [1]);
  pass.render(renderer, camera, 2);
  assert.equal(lines.at(-1).material.color.getHex(), 0xff0000);
  setGeometryGroupOutlineSelection(group, []);
  pass.render(renderer, camera, 2);
  assert.equal(lines.at(-1).material.color.getHex(), 0x00ff00);
  assert.equal(lines.at(-1).material.linewidth, 3);
  pass.dispose();
  disposeGroup(group);
});

test("self-occlusion depth scaling tracks camera projection and drawing buffer size", () => {
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
  ]);
  setGeometryGroupBodyOutlineStyle(group, { thickness: 1 }, [1]);
  const pass = new BodySilhouettePass();
  pass.setGroup(group);
  let target = null;
  const projections = [];
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (value) => { target = value; },
    getClearColor: (value) => value,
    getClearAlpha: () => 1,
    setClearColor: () => {},
    clear: () => {},
    readRenderTargetPixels: () => {},
    render: (scene) => {
      const uniforms = scene.children[0]?.material?.uniforms;
      if (uniforms?.useDepth?.value === 1 && uniforms?.depthProjection) {
        projections.push(uniforms.depthProjection.value.toArray());
      }
    },
  };
  for (const [camera, width, height, perspective] of [
    [new THREE.OrthographicCamera(-4, 4, 2, -2, 0.1, 100), 200, 100, 0],
    [new THREE.PerspectiveCamera(45, 2, 0.1, 100), 400, 200, 1],
  ]) {
    pass.setSize(width, height);
    pass.render(renderer, camera, 1);
    const matrix = camera.projectionMatrix.elements;
    assert.deepEqual(projections.at(-1), [
      matrix[10], matrix[14], Math.max(2 / (width * matrix[0]), 2 / (height * matrix[5])), perspective,
    ]);
  }
  assert.equal(projections.length, 2);
  pass.dispose();
  disposeGroup(group);
});

test("full silhouettes use foreground face opacity without changing overlap contours", () => {
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    { faceIndex: 1, bodyIndex: 2, positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]), indices: new Uint32Array([0, 1, 2]) },
  ]);
  setGeometryGroupBodyOutlineStyle(group, { thickness: 1 }, [1]);
  const pass = new BodySilhouettePass();
  pass.setEdgeDepthBias({ value: 1.25 });
  pass.setSize(100, 100);
  pass.setGroup(group);
  const camera = new THREE.OrthographicCamera();
  const foreground = group.children.find((child) => child.userData.faceIndex === 1 && !child.userData.isEdgeLine);
  let target = null;
  let reads = 0;
  const occluders = [];
  const outlineLines = [];
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (value) => { target = value; },
    getClearColor: (value) => value,
    getClearAlpha: () => 1,
    setClearColor: () => {},
    clear: () => {},
    readRenderTargetPixels: (target, x, y, width, height, pixels) => {
      reads++;
      pixels[(10 * width + 10) * 4] = 255;
    },
    render: (scene) => {
      const material = scene.children[0]?.material;
      if (scene.children[0]?.userData?.isBodyOutline) outlineLines.push(material);
      if (material?.uniforms?.bodyDepth && material.uniforms.opacity) {
        occluders.push({ count: scene.children.length, opacity: material.uniforms.opacity.value, material });
      }
    },
  };
  for (const opacity of [0, 0.5, 1]) {
    foreground.material.opacity = opacity;
    pass.render(renderer, camera, 1);
  }
  assert.deepEqual(occluders.map(({ count, opacity }) => [count, opacity]), [[1, 0], [1, 0.5], [1, 1]]);
  assert.equal(reads, 6);
  pass.render(renderer, camera, 1);
  assert.equal(reads, 6);
  const material = occluders[0].material;
  assert.equal(material.blendSrc, THREE.ZeroFactor);
  assert.equal(material.blendDst, THREE.OneMinusSrcAlphaFactor);
  assert.equal(material.uniforms.edgeDepthBias.value, 1.25);
  assert.equal(material.uniforms.edgeWidth.value, 1.5);
  assert.match(material.fragmentShader, /float biasedDepth\(float depth\)/);
  assert.match(material.fragmentShader, /edgeDepthBias \* edgeWidth \* worldPerPixel/);
  assert.match(material.fragmentShader, /faceDepth >= biasedDepth\(depth\) - 1\.0 \/ 16777215\.0/);
  assert.match(material.fragmentShader, /texture2D\(silhouette, uv\)\.a < 0\.001/);
  assert.match(material.fragmentShader, /sampleDepth < 1\.0 && distance < nearest/);
  assert.match(material.fragmentShader, /#include <logdepthbuf_fragment>/);
  const outlineLine = outlineLines[0];
  assert.ok(outlineLine);
  const shader = { uniforms: {}, fragmentShader: "void main() {}" };
  outlineLine.onBeforeCompile(shader);
  assert.equal(shader.uniforms.edgeDepthBias.value, 1.25);
  assert.equal(shader.uniforms.edgeWidth.value, 1.5);
  assert.match(shader.fragmentShader, /sceneZ < biasedDepth\(outlineZ\)/);
  pass.setEdgeDepthBias({ value: 2 });
  assert.equal(shader.uniforms.edgeDepthBias.value, 2);
  assert.match(pass.overlayMaterial.fragmentShader, /fullInside && fullRight/);
  assert.match(pass.compositeMaterial.fragmentShader, /line\.a \* texture2D\(occlusion, vUv\)\.r/);
  let disposed = false;
  material.addEventListener("dispose", () => { disposed = true; });
  pass.setGroup(group);
  assert.equal(disposed, true);
  pass.dispose();
  disposeGroup(group);
});

test("outline depth passes use and decode logarithmic perspective depth", () => {
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
  ]);
  setGeometryGroupBodyOutlineStyle(group, { thickness: 1 }, [1]);
  const pass = new BodySilhouettePass();
  pass.setGroup(group);
  pass.setSize(100, 100);
  let target = null;
  const logDepthValues = [];
  let ownerMaterial;
  let overlayMaterial;
  const renderer = {
    capabilities: { logarithmicDepthBuffer: true },
    getRenderTarget: () => target,
    setRenderTarget: (value) => { target = value; },
    getClearColor: (value) => value,
    getClearAlpha: () => 1,
    setClearColor: () => {},
    clear: () => {},
    readRenderTargetPixels: () => {},
    render: (scene) => {
      const material = scene.children[0]?.material;
      if (material?.uniforms?.ownerColor) ownerMaterial = material;
      if (material?.uniforms?.useDepth?.value === 1) {
        overlayMaterial = material;
        logDepthValues.push(material.uniforms.logDepthFar.value);
      }
    },
  };
  const perspective = new THREE.PerspectiveCamera(45, 1, 0.001, 10000);
  pass.render(renderer, perspective, 1);
  const coefficient = logDepthValues.at(-1);
  assert.equal(coefficient, Math.log2(perspective.far + 1));
  for (const distance of [0.01, 1, 100, 9999]) {
    const encoded = Math.log2(1 + distance) / coefficient;
    assert.ok(Math.abs((2 ** (encoded * coefficient) - 1) - distance) < 1e-8);
  }
  const distance = 100;
  const levels = 2 ** 24 - 1;
  const quantize = (depth) => Math.round(depth * levels) / levels;
  const standardDepth = (new THREE.Vector3(0, 0, -distance).applyMatrix4(perspective.projectionMatrix).z + 1) / 2;
  const standardNdc = 2 * quantize(standardDepth) - 1;
  const matrix = perspective.projectionMatrix.elements;
  const standardDistance = matrix[14] / (standardNdc + matrix[10]);
  const logDistance = 2 ** (quantize(Math.log2(1 + distance) / coefficient) * coefficient) - 1;
  assert.ok(Math.abs(logDistance - distance) < Math.abs(standardDistance - distance) / 100);
  assert.match(ownerMaterial.vertexShader, /#include <logdepthbuf_vertex>/);
  assert.match(ownerMaterial.fragmentShader, /#include <logdepthbuf_fragment>/);
  assert.match(overlayMaterial.fragmentShader, /exp2\(sampledDepth \* logDepthFar\) - 1\.0/);

  pass.render(renderer, new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100), 1);
  assert.equal(logDepthValues.at(-1), 0);
  renderer.capabilities.logarithmicDepthBuffer = false;
  pass.render(renderer, perspective, 1);
  assert.equal(logDepthValues.at(-1), 0);
  pass.dispose();
  disposeGroup(group);
});

test("face materials preserve polygon offset with logarithmic perspective depth", () => {
  const group = createGeometryGroup([
    { faceIndex: 0, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
  ]);
  const face = group.children.find((child) => child instanceof THREE.Mesh && !child.userData.isEdgeLine);
  for (const shading of ["flat", "original"]) {
    setGeometryGroupShading(group, shading);
    const material = face.material;
    const shader = { fragmentShader: "#include <logdepthbuf_fragment>" };
    material.onBeforeCompile(shader, {});
    assert.equal(material.polygonOffsetFactor, 1);
    assert.equal(material.polygonOffsetUnits, 1);
    assert.match(shader.fragmentShader, /#include <logdepthbuf_fragment>/);
    assert.match(shader.fragmentShader, /if \(vIsPerspective > 0\.5\)/);
    assert.match(shader.fragmentShader, /dFdx\(logDepth\)/);
    assert.match(shader.fragmentShader, /1\.0 \/ 16777215\.0/);
  }
  disposeGroup(group);
});

test("traces connected open and closed boundaries with continuous line distances", () => {
  const width = 6;
  const pixels = new Uint8Array(width * 6 * 4);
  const mark = (x, y, channel) => { pixels[(y * width + x) * 4 + channel] = 255; };
  mark(0, 0, 0);
  mark(0, 1, 0);
  mark(2, 2, 0);
  mark(3, 2, 0);
  mark(3, 1, 1);
  mark(3, 2, 1);
  const contours = traceOutlineContours(pixels, width, 6, 2);
  assert.equal(contours.positions.length, 36);
  assert.deepEqual(contours.distances, [0, 0.5, 0.5, 1, 0, 0.5, 0.5, 1, 1, 1.5, 1.5, 2]);
  const shifted = traceOutlineContours(pixels, width, 6, 2, 20, 10);
  assert.equal(shifted.positions[0], contours.positions[0] + 10);
  assert.equal(shifted.positions[1], contours.positions[1] + 5);
  assert.deepEqual(shifted.distances, contours.distances);
  assert.deepEqual(traceOutlineContours(new Uint8Array(16), 2, 2, 1), { positions: [], distances: [] });
});

test("bounds readback to projected body and conservatively handles near-plane crossings", () => {
  const group = createGeometryGroup([
    { faceIndex: 0, bodyIndex: 1, positions: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0]), indices: new Uint32Array([0, 1, 2]) },
  ]);
  const pass = new BodySilhouettePass();
  pass.setSize(200, 200);
  pass.setGroup(group);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
  camera.position.z = 5;
  camera.updateMatrixWorld();
  group.updateWorldMatrix(true, true);
  assert.deepEqual(pass.getReadbackBounds(1, camera), { x: 71, y: 71, width: 58, height: 58 });
  group.position.x = 20;
  group.updateWorldMatrix(true, true);
  assert.equal(pass.getReadbackBounds(1, camera), undefined);
  group.position.set(0, 0, 5);
  group.updateWorldMatrix(true, true);
  assert.deepEqual(pass.getReadbackBounds(1, camera), { x: 0, y: 0, width: 200, height: 200 });
  pass.dispose();
  disposeGroup(group);
});
