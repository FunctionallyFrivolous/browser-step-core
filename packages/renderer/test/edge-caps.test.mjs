import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyEdgeCapDirections, classifyEdgeCaps } from "../src/edge-caps.ts";
import { createGeometryGroup, setGeometryGroupEdgeSelection } from "../src/index.ts";

const edge = (edgeIndex, points, vertexIndices, endpointTangents) => ({
  edgeIndex, positions: new Float32Array(points), vertexIndices, endpointTangents, bodyIndex: 0,
});

test("classifies each vertex independently, including branches and closed edges", () => {
  const left = edge(0, [-2, 0, 0, -1, 0, 0, 0, 0, 0], [0, 1]);
  const right = edge(1, [0, 0, 0, 1, 0, 0], [1, 2]);
  const branch = edge(2, [0, 0, 0, 0, 1, 0], [1, 3]);
  const corner = edge(3, [1, 0, 0, 1, 1, 0], [2, 4]);
  const closed = edge(4, [3, 0, 0, 4, 1, 0, 3, 0, 0], [5, 5]);
  const coincident = edge(5, [0, 0, 0, 0, 0, 1], [6, 7]);
  const caps = classifyEdgeCaps([left, right, branch, corner, closed, coincident]);
  assert.deepEqual(caps.get(left), [false, true]);
  assert.deepEqual(caps.get(right), [true, false]);
  assert.deepEqual(caps.get(branch), [false, false]);
  assert.deepEqual(caps.get(corner), [false, false]);
  assert.deepEqual(caps.get(closed), [true, true]);
  assert.deepEqual(caps.get(coincident), [false, false]);
});

test("uses BREP tangents rather than tessellation chords at a junction", () => {
  const a = edge(0, [0, 0, 0, -1, 0.3, 0], [0, 1], [[-1, 0, 0], [1, 0, 0]]);
  const b = edge(1, [0, 0, 0, 1, 0.3, 0], [0, 2], [[1, 0, 0], [-1, 0, 0]]);
  const c = edge(2, [0, 0, 0, 0, 1, 0], [0, 3]);
  const caps = classifyEdgeCaps([a, b, c]);
  assert.equal(caps.get(a)[0], true);
  assert.equal(caps.get(b)[0], true);
  assert.equal(caps.get(c)[0], false);
});

test("angles a flat junction cap along the intersecting continuation", () => {
  const left = edge(0, [-1, 0, 0, 0, 0, 0], [1, 0], [[-1, 0, 0], [1, 0, 0]]);
  const right = edge(1, [0, 0, 0, 1, 0, 0], [0, 2], [[1, 0, 0], [-1, 0, 0]]);
  const stem = edge(2, [0, -1, 0, 0, 0, 0], [3, 0], [[0, 1, 0], [0, -1, 0]]);
  const directions = classifyEdgeCapDirections([left, right, stem]);
  assert.equal(classifyEdgeCaps([left, right, stem]).get(stem)[1], false);
  assert.ok(Math.abs(directions.get(stem)[1][0]) === 1);
  assert.equal(directions.get(stem)[1][1], 0);

  const group = createGeometryGroup([{
    faceIndex: 0, bodyIndex: 0, edges: [left, right, stem],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }]);
  const line = group.children.find((item) => item.userData.edgeIndex === 2);
  assert.deepEqual([...line.geometry.getAttribute("instanceCapEnd").array], [1, 0, 0]);
  assert.deepEqual([...line.geometry.getAttribute("instanceCaps").array], [0, 1]);
  assert.match(line.material.fragmentShader, /dot\( fromEnd, capNormal \) \* inside < 0\.0/);
  assert.match(line.material.fragmentShader, /!angledEndCap/);

  setGeometryGroupEdgeSelection(group, new Set([2]));
  const highlight = group.children.find((item) => item.userData.isEdgeSelectionHighlight);
  assert.deepEqual([...highlight.geometry.getAttribute("instanceCapEnd").array], [1, 0, 0]);
  assert.match(highlight.material.fragmentShader, /dot\( fromEnd, capNormal \) \* inside < 0\.0/);
});

test("keeps end-to-end continuations round and angles non-collinear two-edge corners", () => {
  const first = edge(0, [0, 0, 0, 1, 0, 0], [0, 1], [[1, 0, 0], [-1, 0, 0]]);
  const continuation = edge(1, [1, 0, 0, 2, 0, 0], [1, 2], [[1, 0, 0], [-1, 0, 0]]);
  const continuationCaps = classifyEdgeCaps([first, continuation]);
  assert.equal(continuationCaps.get(first)[1], true);
  assert.equal(continuationCaps.get(continuation)[0], true);

  const firstCorner = edge(2, [0, 0, 0, 1, 0, 0], [4, 5], [[1, 0, 0], [-1, 0, 0]]);
  const corner = edge(3, [1, 0, 0, 1, 1, 0], [5, 6], [[0, 1, 0], [0, -1, 0]]);
  const caps = classifyEdgeCaps([firstCorner, corner]);
  const directions = classifyEdgeCapDirections([firstCorner, corner]);
  assert.equal(caps.get(firstCorner)[1], false);
  assert.equal(caps.get(corner)[0], false);
  assert.deepEqual(directions.get(firstCorner)[1], [0, 1, 0]);
  assert.deepEqual(directions.get(corner)[0], [-1, 0, 0]);
});

test("applies cap flags to first and last segments and selected edge highlights", () => {
  const edges = [
    edge(0, [-2, 0, 0, -1, 0, 0, 0, 0, 0], [0, 1]),
    edge(1, [0, 0, 0, 1, 0, 0], [1, 2]),
  ];
  const mesh = {
    faceIndex: 0, bodyIndex: 0, edges,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const group = createGeometryGroup([mesh]);
  const line = group.children.find((item) => item.userData.isTopologicalEdgeLine && item.userData.edgeIndex === 0);
  assert.deepEqual([...line.geometry.getAttribute("instanceCaps").array], [0, 1, 1, 1]);
  assert.match(line.material.vertexShader, /offset \+= - dir \* instanceCaps\.x/);
  assert.match(line.material.vertexShader, /offset \+= dir \* instanceCaps\.y/);
  assert.match(line.material.vertexShader, /edgeDepthBias/);

  setGeometryGroupEdgeSelection(group, new Set([0, 1]));
  const highlight = group.children.find((item) => item.userData.isEdgeSelectionHighlight);
  assert.deepEqual([...highlight.geometry.getAttribute("instanceCaps").array], [0, 1, 1, 1, 1, 0]);
  assert.match(highlight.material.vertexShader, /offset \+= - dir \* instanceCaps\.x/);
});
