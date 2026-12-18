import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyEdgeCaps } from "../src/edge-caps.ts";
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
  assert.deepEqual(caps.get(right), [true, true]);
  assert.deepEqual(caps.get(branch), [false, false]);
  assert.deepEqual(caps.get(corner), [true, false]);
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
