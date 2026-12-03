import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { DEFAULT_SMOOTH_EDGE_ANGLE_DEGREES, LibcascadeKernel } from "../src/index.ts";
import { tangentFaces } from "../src/tangency.ts";

// Sew three quarter-cylinder patches. The middle patch reverses U so its
// circular boundary curves have the opposite parameter direction.
async function curvedFixture(kernel) {
  await kernel.initialize();
  const oc = kernel.oc;
  const axis = new oc.gp_Ax3();
  const cylinder = new oc.gp_Cylinder(axis, 2);
  const reversed = new oc.gp_Cylinder(axis, 2);
  reversed.UReverse();
  const sewing = new oc.BRepBuilderAPI_Sewing();
  const builders = [];
  const faces = [];
  try {
    for (const [surface, start, end] of [
      [cylinder, 0, Math.PI / 2],
      [reversed, -Math.PI, -Math.PI / 2],
      [cylinder, Math.PI, 3 * Math.PI / 2],
    ]) {
      const builder = new oc.BRepBuilderAPI_MakeFace(surface, start, end, 0, 3);
      builders.push(builder);
      const face = builder.Face();
      faces.push(face);
      sewing.Add(face);
    }
    sewing.Perform();
    const shape = sewing.SewedShape();
    const writer = new oc.STEPControl_Writer();
    const progress = new oc.Message_ProgressRange();
    try {
      assert.equal(writer.Transfer(shape, oc.STEPControl_StepModelType.STEPControl_AsIs, true, progress),
        oc.IFSelect_ReturnStatus.IFSelect_RetDone);
      assert.equal(writer.Write("/tangent-fixture.step"), oc.IFSelect_ReturnStatus.IFSelect_RetDone);
      const bytes = oc.FS.readFile("/tangent-fixture.step");
      oc.FS.unlink("/tangent-fixture.step");
      return bytes;
    } finally { progress.delete(); writer.delete(); shape.delete(); }
  } finally {
    for (const face of faces) face.delete();
    for (const builder of builders) builder.delete();
    sewing.delete(); reversed.delete(); cylinder.delete(); axis.delete();
  }
}

function nearlyTangentShape(oc, angleDegrees = 0.1) {
  const firstAxis = new oc.gp_Ax3();
  const origin = new oc.gp_Pnt();
  const xDirection = new oc.gp_Dir(1, 0, 0);
  const angle = angleDegrees * Math.PI / 180;
  const normal = new oc.gp_Dir(0, -Math.sin(angle), Math.cos(angle));
  const secondAxis = new oc.gp_Ax3(origin, normal, xDirection);
  const firstPlane = new oc.gp_Pln(firstAxis);
  const secondPlane = new oc.gp_Pln(secondAxis);
  const sewing = new oc.BRepBuilderAPI_Sewing();
  const toleranceBuilder = new oc.BRep_Builder();
  const builders = [];
  const faces = [];
  try {
    sewing.SetTolerance(0.005);
    for (const [plane, vMin, vMax] of [[firstPlane, 0, 1], [secondPlane, -1, 0]]) {
      const builder = new oc.BRepBuilderAPI_MakeFace(plane, -1, 1, vMin, vMax);
      builders.push(builder);
      const face = builder.Face();
      faces.push(face);
      sewing.Add(face);
    }
    sewing.Perform();
    const shape = sewing.SewedShape();
    const edgeMap = new oc.NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher();
    try {
      oc.TopExp.MapShapes(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, edgeMap);
      const sharedIndices = [];
      const faceExplorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE);
      try {
        while (faceExplorer.More()) {
          const current = faceExplorer.Current();
          const face = oc.TopoDS.Face(current);
          current.delete();
          const edgeExplorer = new oc.TopExp_Explorer(face, oc.TopAbs_ShapeEnum.TopAbs_EDGE);
          try {
            while (edgeExplorer.More()) {
              const edge = edgeExplorer.Current();
              try { sharedIndices.push(edgeMap.FindIndex(edge) - 1); }
              finally { edge.delete(); }
              edgeExplorer.Next();
            }
          } finally { edgeExplorer.delete(); face.delete(); }
          faceExplorer.Next();
        }
      } finally { faceExplorer.delete(); }
      const sharedEdgeIndex = [...new Set(sharedIndices)].find((index) =>
        sharedIndices.filter((candidate) => candidate === index).length > 1,
      );
      assert.notEqual(sharedEdgeIndex, undefined);
      const edgeShape = edgeMap.FindKey(sharedEdgeIndex + 1);
      try {
        const edge = oc.TopoDS.Edge(edgeShape);
        try {
          const currentTolerance = oc.BRep_Tool.Tolerance(edge);
          toleranceBuilder.UpdateEdge(edge, Math.max(0.005, currentTolerance + 0.005));
        }
        finally { edge.delete(); }
      } finally { edgeShape.delete(); }
      return { shape, sharedEdgeIndex };
    } catch (error) {
      shape.delete();
      throw error;
    } finally { edgeMap.delete(); }
  } finally {
    for (const face of faces) face.delete();
    for (const builder of builders) builder.delete();
    toleranceBuilder.delete(); sewing.delete();
    secondPlane.delete(); firstPlane.delete(); secondAxis.delete(); firstAxis.delete();
    normal.delete(); xDirection.delete(); origin.delete();
  }
}

function hasOppositeCurveDirections(kernel, indices) {
  const { oc, shape } = kernel;
  const map = new oc.NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher();
  const endpoints = [];
  try {
    oc.TopExp.MapShapes(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, map);
    for (const index of indices) {
      const key = map.FindKey(index + 1);
      try {
        const edge = oc.TopoDS.Edge(key);
        try {
          const curve = new oc.BRepAdaptor_Curve(edge);
          try {
            for (const first of [true, false]) {
              const vertex = first ? oc.TopExp.FirstVertex(edge, false) : oc.TopExp.LastVertex(edge, false);
              const point = new oc.gp_Pnt();
              const vector = new oc.gp_Vec();
              try {
                curve.D1(first ? curve.FirstParameter() : curve.LastParameter(), point, vector);
                endpoints.push({ index, vertex, direction: [vector.X(), vector.Y(), vector.Z()] });
              } finally { point.delete(); vector.delete(); }
            }
          } finally { curve.delete(); }
        } finally { edge.delete(); }
      } finally { key.delete(); }
    }
    return endpoints.some((a) => endpoints.some((b) =>
      a.index !== b.index && a.vertex.IsSame(b.vertex) &&
      a.direction.reduce((sum, value, i) => sum + value * b.direction[i], 0) < -1e-8));
  } finally {
    for (const endpoint of endpoints) endpoint.vertex.delete();
    map.delete();
  }
}

function reparameterizeSharedEdge(kernel, sameParameter = false) {
  const { oc, shape } = kernel;
  const faces = [];
  const explorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE);
  const map = new oc.NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher();
  try {
    while (explorer.More()) {
      const current = explorer.Current();
      try { faces.push(oc.TopoDS.Face(current)); } finally { current.delete(); }
      explorer.Next();
    }
    oc.TopExp.MapShapes(faces[0], oc.TopAbs_ShapeEnum.TopAbs_EDGE, map);
    const edges = new oc.TopExp_Explorer(faces[1], oc.TopAbs_ShapeEnum.TopAbs_EDGE);
    try {
      while (edges.More()) {
        const key = edges.Current();
        try {
          if (map.FindIndex(key)) {
            const edge = oc.TopoDS.Edge(key);
            const curve = new oc.BRepAdaptor_Curve2d(edge, faces[1]);
            const first = curve.FirstParameter(), last = curve.LastParameter();
            const p1 = curve.Value(first), p2 = curve.Value(last);
            const poles = new oc.NCollection_Array1_gp_Pnt2d(1, 2);
            const knots = new oc.NCollection_Array1_double(1, 2);
            const mults = new oc.NCollection_Array1_int(1, 2);
            const builder = new oc.BRep_Builder();
            try {
              poles.SetValue(1, p1); poles.SetValue(2, p2);
              knots.SetValue(1, 0); knots.SetValue(2, 6);
              mults.SetValue(1, 2); mults.SetValue(2, 2);
              const pcurve = new oc.Geom2d_BSplineCurve(poles, knots, mults, 1, false);
              try {
                builder.UpdateEdge(edge, pcurve, faces[1], 1e-7);
                builder.Range(edge, faces[1], 0, 6);
                builder.SameRange(edge, false);
                builder.SameParameter(edge, sameParameter);
              } finally { pcurve.delete(); }
              assert.equal(oc.BRep_Tool.SameParameter(edge), sameParameter);
              return { edge: oc.TopoDS.Edge(edge), face: oc.TopoDS.Face(faces[1]) };
            } finally {
              builder.delete(); mults.delete(); knots.delete(); poles.delete();
              p2.delete(); p1.delete(); curve.delete(); edge.delete();
            }
          }
        } finally { key.delete(); }
        edges.Next();
      }
    } finally { edges.delete(); }
    throw new Error("Missing shared edge");
  } finally { for (const face of faces) face.delete(); explorer.delete(); map.delete(); }
}

test("normalizes differently parameterized pcurves without modifying the loaded model", async () => {
  const kernel = new LibcascadeKernel();
  await kernel.loadStep(await curvedFixture(kernel));
  const oc = kernel.oc;
  const { edge, face } = reparameterizeSharedEdge(kernel);
  try {
    const meshes = kernel.getTessellation();
    const secondFaceEdges = new Set(meshes[1].edges.map((item) => item.edgeIndex));
    const sharedEdge = meshes[0].edges.find((item) => secondFaceEdges.has(item.edgeIndex)).edgeIndex;
    const snapshot = () => {
      const curve = new oc.BRepAdaptor_Curve2d(edge, face);
      try {
        const point = curve.Value(1.5);
        try { return [curve.FirstParameter(), curve.LastParameter(), point.X(), point.Y()]; }
        finally { point.delete(); }
      } finally { curve.delete(); }
    };
    const before = snapshot();
    assert.deepEqual(before.slice(0, 2), [0, 6]);
    assert.deepEqual(kernel.getTangentFaces(0), [0, 1, 2]);
    assert.ok(kernel.getSmoothEdges().includes(sharedEdge));
    assert.equal(oc.BRep_Tool.SameParameter(edge), false);
    assert.deepEqual(snapshot(), before);
  } finally { face.delete(); edge.delete(); }
});

test("matches smooth faces with different p-curve parameter ranges", async () => {
  const kernel = new LibcascadeKernel();
  await kernel.loadStep(await curvedFixture(kernel));
  const { edge, face } = reparameterizeSharedEdge(kernel, true);
  try {
    const meshes = kernel.getTessellation();
    const secondFaceEdges = new Set(meshes[1].edges.map((item) => item.edgeIndex));
    const sharedEdge = meshes[0].edges.find((item) => secondFaceEdges.has(item.edgeIndex)).edgeIndex;
    assert.deepEqual(kernel.getTangentFaces(0), [0, 1, 2]);
    assert.ok(kernel.getSmoothEdges().includes(sharedEdge));
  } finally { face.delete(); edge.delete(); }
});

test("accepts near-tangent faces within the BRep tolerance", async () => {
  const kernel = new LibcascadeKernel();
  await kernel.initialize();
  const { oc } = kernel;
  const { shape, sharedEdgeIndex } = nearlyTangentShape(oc);
  try {
    const result = tangentFaces(oc, shape);
    assert.deepEqual(result.graph, [[1], [0]]);
    assert.ok(result.smoothEdges.includes(sharedEdgeIndex));
  } finally { shape.delete(); }
});

test("uses the supplied angle threshold for geometric smoothness", async () => {
  const kernel = new LibcascadeKernel();
  await kernel.initialize();
  const { oc } = kernel;
  const { shape, sharedEdgeIndex } = nearlyTangentShape(oc, 3.5);
  try {
    const strict = tangentFaces(oc, shape, 3);
    const permissive = tangentFaces(oc, shape);
    assert.equal(DEFAULT_SMOOTH_EDGE_ANGLE_DEGREES, 4);
    assert.ok(!strict.smoothEdges.includes(sharedEdgeIndex));
    assert.ok(permissive.smoothEdges.includes(sharedEdgeIndex));
    for (const invalid of [-1, 90.1, NaN, Infinity]) {
      assert.throws(() => tangentFaces(oc, shape, invalid), RangeError);
    }
  } finally { shape.delete(); }
});

test("rejects creases beyond the smooth-edge angular tolerance", async () => {
  const kernel = new LibcascadeKernel();
  await kernel.initialize();
  const { oc } = kernel;
  const { shape, sharedEdgeIndex } = nearlyTangentShape(oc, 5);
  try {
    const result = tangentFaces(oc, shape);
    assert.deepEqual(result.graph, [[], []]);
    assert.ok(!result.smoothEdges.includes(sharedEdgeIndex));
  } finally { shape.delete(); }
});

test("selects G1 edges on the 346-face multibody sample", async () => {
  const kernel = new LibcascadeKernel();
  await kernel.loadStep(await readFile(
    new URL("../../samples/src/models/multibodyTest.step", import.meta.url),
  ));
  const { oc, shape } = kernel;
  const meshes = kernel.getTessellation();
  const bodyByFace = new Map(meshes.map(({ faceIndex, bodyIndex }) => [faceIndex, bodyIndex]));
  const bodyFaceCounts = new Map();
  for (const bodyIndex of bodyByFace.values()) {
    bodyFaceCounts.set(bodyIndex, (bodyFaceCounts.get(bodyIndex) ?? 0) + 1);
  }
  const targetBody = [...bodyFaceCounts].find(([, count]) => count === 346)?.[0];
  assert.notEqual(targetBody, undefined);
  const edgeMap = new oc.NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher();
  const faces = [];
  const incidents = [];
  try {
    oc.TopExp.MapShapes(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, edgeMap);
    const faceExplorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE);
    try {
      while (faceExplorer.More()) {
        const current = faceExplorer.Current();
        try { faces.push(oc.TopoDS.Face(current)); } finally { current.delete(); }
        const faceIndex = faces.length - 1;
        const edgeExplorer = new oc.TopExp_Explorer(faces[faceIndex], oc.TopAbs_ShapeEnum.TopAbs_EDGE);
        try {
          while (edgeExplorer.More()) {
            const edge = edgeExplorer.Current();
            try {
              const edgeIndex = edgeMap.FindIndex(edge) - 1;
              if (edgeIndex >= 0) (incidents[edgeIndex] ??= []).push(faceIndex);
            } finally { edge.delete(); }
            edgeExplorer.Next();
          }
        } finally { edgeExplorer.delete(); }
        faceExplorer.Next();
      }
    } finally { faceExplorer.delete(); }

    const expected = [];
    for (const [edgeIndex, group] of incidents.entries()) {
      if (!group || !group.some((faceIndex) => bodyByFace.get(faceIndex) === targetBody)) continue;
      const edgeShape = edgeMap.FindKey(edgeIndex + 1);
      try {
        const edge = oc.TopoDS.Edge(edgeShape);
        try {
          if (group.some((faceIndex, index) => group.slice(index + 1).some((otherIndex) =>
            oc.BRep_Tool.Continuity(edge, faces[faceIndex], faces[otherIndex]) !==
              oc.GeomAbs_Shape.GeomAbs_C0,
          ))) expected.push(edgeIndex);
        } finally { edge.delete(); }
      } finally { edgeShape.delete(); }
    }

    assert.ok(expected.length >= 20);
    const actual = new Set(kernel.getSmoothEdges());
    assert.deepEqual(expected.filter((edgeIndex) => !actual.has(edgeIndex)), []);
    const strict = new Set(kernel.getSmoothEdges(0));
    assert.ok([...strict].every((edgeIndex) => actual.has(edgeIndex)));
    assert.ok(strict.size < actual.size);
    assert.deepEqual(kernel.getSmoothEdges(), [...actual]);
    const selectedTargetEdgeCount = [...actual].filter((edgeIndex) =>
      incidents[edgeIndex]?.some((faceIndex) => bodyByFace.get(faceIndex) === targetBody),
    ).length;
    assert.ok(selectedTargetEdgeCount >= 440);
  } finally {
    for (const face of faces) face.delete();
    edgeMap.delete();
  }
});

test("curved BRep face and edge chains are transitive and use tessellation indices", async () => {
  const kernel = new LibcascadeKernel();
  const data = await curvedFixture(kernel);
  await kernel.loadStep(data);
  assert.equal(kernel.getFaceCount(), 3);
  const meshes = kernel.getTessellation();
  assert.equal(meshes.length, 3);
  for (const face of meshes) assert.deepEqual(kernel.getTangentFaces(face.faceIndex), [0, 1, 2]);
  const expectedSmooth = meshes.flatMap((face, index) =>
    face.edges.filter((edge) => meshes.slice(index + 1).some((other) =>
      other.edges.some((candidate) => candidate.edgeIndex === edge.edgeIndex),
    )).map((edge) => edge.edgeIndex),
  ).sort((a, b) => a - b);
  assert.equal(expectedSmooth.length, 2);
  assert.deepEqual(kernel.getSmoothEdges(), expectedSmooth);
  kernel.getSmoothEdges().pop();
  assert.deepEqual(kernel.getSmoothEdges(), expectedSmooth);

  const edges = new Map(meshes.flatMap((m) => m.edges.map((e) => [e.edgeIndex, e])));
  const bottomArcs = [...edges.values()].filter(({ positions }) =>
    [...positions].filter((_, i) => i % 3 === 2).every((z) => Math.abs(z) < 1e-5) &&
    positions.length > 6);
  assert.equal(bottomArcs.length, 3);
  const expected = bottomArcs.map((e) => e.edgeIndex).sort((a, b) => a - b);
  assert.ok(hasOppositeCurveDirections(kernel, expected), "fixture must contain opposite curve directions");
  for (const edge of bottomArcs) assert.deepEqual(kernel.getTangentEdges(edge.edgeIndex), expected);

  const faceBefore = kernel.getTangentFaces(0);
  const edgeBefore = kernel.getTangentEdges(expected[0]);
  await assert.rejects(kernel.loadStep(new Uint8Array([0, 1, 2])));
  assert.deepEqual(kernel.getTangentFaces(0), faceBefore);
  assert.deepEqual(kernel.getTangentEdges(expected[0]), edgeBefore);

  const cube = await readFile(new URL("./fixtures/sample.step", import.meta.url));
  await kernel.loadStep(cube);
  assert.deepEqual(kernel.getSmoothEdges(), []);
  for (let i = 0; i < 6; i++) assert.deepEqual(kernel.getTangentFaces(i), [i]);
  for (const i of new Set(kernel.getTessellation().flatMap((m) => m.edges.map((e) => e.edgeIndex)))) {
    assert.deepEqual(kernel.getTangentEdges(i), [i]);
  }
});

test("queries reject missing models and invalid topology indices", async () => {
  const kernel = new LibcascadeKernel();
  assert.throws(() => kernel.getTangentFaces(0), /No STEP geometry/);
  assert.throws(() => kernel.getTangentEdges(0), /No STEP geometry/);
  assert.throws(() => kernel.getSmoothEdges(), /No STEP geometry/);
  await kernel.loadStep(await readFile(new URL("./fixtures/sample.step", import.meta.url)));
  assert.throws(() => kernel.getSmoothEdges(-1), RangeError);
  for (const index of [-1, 6, 0.5, NaN]) assert.throws(() => kernel.getTangentFaces(index), RangeError);
  for (const index of [-1, 12, 0.5, NaN]) assert.throws(() => kernel.getTangentEdges(index), RangeError);
});
