import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { LibcascadeKernel } from "../src/index.ts";

test("loads a STEP solid and reports body and face counts", async () => {
  const data = await readFile(new URL("./fixtures/sample.step", import.meta.url));
  const kernel = new LibcascadeKernel();

  assert.throws(() => kernel.getTessellation(), /No STEP geometry has been loaded/);

  await kernel.loadStep(data);

  assert.equal(kernel.getBodyCount(), 1);
  assert.equal(kernel.getFaceCount(), 6);

  const meshes = kernel.getTessellation();
  assert.ok(meshes.length > 0);
  assert.ok(meshes.every((mesh) => mesh.bodyIndex === 0));
  assert.ok(meshes.every((mesh) => mesh.positions.length > 0 && mesh.indices.length > 0));
  assert.deepEqual(
    meshes.map((mesh) => mesh.planarNormal.map((value) => Math.round(value)).join(",")).sort(),
    ["-1,0,0", "0,-1,0", "0,0,-1", "0,0,1", "0,1,0", "1,0,0"],
  );
  assert.ok(
    meshes.every((mesh) => [...mesh.indices].every((index) => index < mesh.positions.length / 3)),
  );
  const edgeFaces = new Map();
  for (const mesh of meshes) {
    for (const edge of mesh.edges) {
      const faces = edgeFaces.get(edge.edgeIndex) ?? [];
      faces.push(mesh.faceIndex);
      edgeFaces.set(edge.edgeIndex, faces);
      assert.ok(edge.positions.length >= 6);
      assert.equal(edge.positions.length % 3, 0);
    }
  }
  assert.equal(edgeFaces.size, 12);
  assert.ok([...edgeFaces.values()].every((faces) => faces.length === 2));
  const uniqueEdges = new Map(meshes.flatMap((mesh) => mesh.edges.map((edge) => [edge.edgeIndex, edge])));
  const vertexPositions = new Map();
  for (const edge of uniqueEdges.values()) {
    assert.equal(edge.vertexIndices.length, 2);
    for (const [end, vertex] of edge.vertexIndices.entries()) {
      const offset = end === 0 ? 0 : edge.positions.length - 3;
      const position = [...edge.positions.slice(offset, offset + 3)];
      const previous = vertexPositions.get(vertex);
      if (previous) assert.deepEqual(position, previous);
      else vertexPositions.set(vertex, position);
    }
  }
  assert.equal(vertexPositions.size, 8);

  await assert.rejects(kernel.loadStep(new Uint8Array([0, 1, 2])));
  assert.equal(kernel.getBodyCount(), 1);
  assert.equal(kernel.getFaceCount(), 6);
});

test("classifies BREP planes and curved faces with oriented world-space normals", async () => {
  const data = await readFile(
    new URL("../../samples/src/models/GDT_Hole_Str.step", import.meta.url),
  );
  const kernel = new LibcascadeKernel();
  await kernel.loadStep(data);
  const meshes = kernel.getTessellation();
  const planes = meshes.filter((mesh) => mesh.planarNormal);
  assert.ok(planes.length > 0);
  assert.ok(meshes.some((mesh) => !mesh.planarNormal));
  for (const { positions, indices, planarNormal: normal } of planes) {
    assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-10);
    const [i, j, k] = indices;
    const a = [0, 1, 2].map((n) => positions[j * 3 + n] - positions[i * 3 + n]);
    const b = [0, 1, 2].map((n) => positions[k * 3 + n] - positions[i * 3 + n]);
    const cross = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    assert.ok(cross.reduce((sum, value, n) => sum + value * normal[n], 0) > 0);
  }
});

test("assigns each face to its containing solid", async () => {
  const data = await readFile(
    new URL("../../samples/src/models/multibodyTest.step", import.meta.url),
  );
  const kernel = new LibcascadeKernel();
  await kernel.loadStep(data);

  const meshes = kernel.getTessellation();
  const bodyIndices = new Set(meshes.map((mesh) => mesh.bodyIndex));
  const edgeFaces = new Map();
  for (const mesh of meshes) {
    for (const edge of mesh.edges) {
      const faces = edgeFaces.get(edge.edgeIndex) ?? [];
      faces.push(mesh.faceIndex);
      edgeFaces.set(edge.edgeIndex, faces);
    }
  }

  assert.equal(kernel.getBodyCount(), 3);
  assert.deepEqual([...bodyIndices].sort(), [0, 1, 2]);
  assert.ok(edgeFaces.size > 0);
  assert.ok([...edgeFaces.values()].every((faces) => faces.length === 2));
});

test("reinitializes after a WebAssembly trap", async () => {
  const kernel = new LibcascadeKernel();
  const data = await readFile(new URL("./fixtures/sample.step", import.meta.url));
  kernel.oc = undefined;
  await kernel.initialize();
  kernel.oc.STEPControl_Reader = class {
    ReadFile() {
      throw new WebAssembly.RuntimeError("memory access out of bounds");
    }
    delete() {}
  };

  await assert.rejects(kernel.loadStep(data), WebAssembly.RuntimeError);
  assert.equal(kernel.getFaceCount(), 0);

  await kernel.loadStep(data);
  assert.equal(kernel.getFaceCount(), 6);
});

test("uses a fresh instance for each model and restores the previous one on failure", async () => {
  const kernel = new LibcascadeKernel();
  const data = await readFile(new URL("./fixtures/sample.step", import.meta.url));
  await kernel.loadStep(data);
  const first = kernel.oc;

  await kernel.loadStep(data);
  assert.notEqual(kernel.oc, first);
  assert.equal(kernel.getFaceCount(), 6);

  await assert.rejects(kernel.loadStep(new Uint8Array([0, 1, 2])));
  assert.equal(kernel.getFaceCount(), 6);
  assert.equal(kernel.getTessellation().length, 6);
});
