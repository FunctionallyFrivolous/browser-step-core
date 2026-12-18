import {
  component, DEFAULT_SMOOTH_EDGE_ANGLE_DEGREES, edgeTangent, tangentEdges, tangentFaces,
} from "./tangency.ts";

export { DEFAULT_SMOOTH_EDGE_ANGLE_DEGREES } from "./tangency.ts";

export interface CadKernel {
  initialize(): Promise<void>;
  loadStep(data: ArrayBuffer | Uint8Array): Promise<void>;
  getBodyCount(): number;
  getFaceCount(): number;
  getTessellation(): TriangleMesh[];
  /**
   * Sorted connected component including the face, indexed by TopExp_Explorer.
   * Tests unoriented normal lines at interior points of shared BRep edges.
   */
  getTangentFaces?(faceIndex: number): number[];
  /** BRep edges shared by tangent faces, indexed by TopExp.MapShapes. */
  getSmoothEdges?(maximumAngularDifferenceDegrees?: number): number[];
  /**
   * Sorted connected component including the edge, indexed by TopExp.MapShapes.
   * Tests unoriented BRep tangent lines at shared vertices.
   */
  getTangentEdges?(edgeIndex: number): number[];
}

export interface TriangleMesh {
  positions: Float32Array;
  indices: Uint32Array;
  faceIndex: number;
  bodyIndex: number;
  edges: EdgePolyline[];
  planarNormal?: [number, number, number];
}

export interface EdgePolyline {
  edgeIndex: number;
  positions: Float32Array;
  vertexIndices?: [number, number];
  endpointTangents?: [[number, number, number], [number, number, number]];
}

export class LibcascadeKernel implements CadKernel {
  private initialization?: Promise<void>;
  private oc?: import("libcascade/single/init").OpenCascadeInstance;
  private shape?: import("libcascade/single/init").TopoDS_Shape;
  private stepBytes?: Uint8Array;
  private bodyCount = 0;
  private faceCount = 0;
  private faceTangency?: {
    graph: number[][];
    smoothEdges: number[];
    maximumAngularDifferenceDegrees: number;
  };
  private edgeTangency?: number[][];

  async initialize(): Promise<void> {
    if (!this.initialization) {
      this.initialization = (async () => {
        const { createInstance } = await import("libcascade/single/init");
        const oc =
          typeof window === "undefined"
            ? await createInstance()
            : await import("libcascade/single/wasm?url").then(({ default: wasmUrl }) =>
                createInstance({ locateFile: () => wasmUrl }),
              );

        this.oc = oc;
      })().catch((error: unknown) => {
        this.initialization = undefined;
        throw error;
      });
    }

    await this.initialization;
  }

  async loadStep(data: ArrayBuffer | Uint8Array): Promise<void> {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const previous = this.shape ? this.stepBytes : undefined;

    // WebAssembly memory never shrinks and OpenCascade exhausts it quickly on
    // mobile browsers, so every model after the first gets a fresh instance.
    if (previous) this.resetInstance();

    try {
      await this.readStep(bytes);
    } catch (error) {
      if (previous) {
        this.resetInstance();
        try {
          await this.readStep(previous);
        } catch {
          // Keep reporting the original failure.
        }
      }
      throw error;
    }
  }

  private async readStep(bytes: Uint8Array): Promise<void> {
    await this.initialize();

    const oc = this.oc!;
    const filePath = "/model.step";
    const reader = new oc.STEPControl_Reader();

    try {
      oc.FS.writeFile(filePath, bytes);

      if (reader.ReadFile(filePath) !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
        throw new Error("The STEP file could not be read.");
      }

      reader.TransferRoots();
      if (reader.NbShapes() === 0) {
        throw new Error("The STEP file does not contain any transferable shapes.");
      }

      const shape = reader.OneShape();
      if (shape.IsNull()) {
        shape.delete();
        throw new Error("The STEP file does not contain a valid shape.");
      }

      try {
        const bodyCount = this.countSubshapes(shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID);
        const faceCount = this.countSubshapes(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE);
        if (faceCount === 0) {
          throw new Error("The STEP file does not contain any faces (the device may be out of memory).");
        }

        this.shape?.delete();
        this.shape = shape;
        this.stepBytes = bytes;
        this.bodyCount = bodyCount;
        this.faceCount = faceCount;
        this.faceTangency = undefined;
        this.edgeTangency = undefined;
      } catch (error) {
        shape.delete();
        throw error;
      }
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) this.resetInstance();
      throw error;
    } finally {
      try {
        reader.delete();
        oc.FS.unlink(filePath);
      } catch {
        // The instance may be unusable after a WebAssembly trap.
      }
    }
  }

  /** Discards the WebAssembly instance (and its heap) so the next load starts clean. */
  private resetInstance(): void {
    try {
      this.shape?.delete();
    } catch {
      // The instance is being discarded anyway.
    }
    this.shape = undefined;
    this.stepBytes = undefined;
    this.bodyCount = 0;
    this.faceCount = 0;
    this.faceTangency = undefined;
    this.edgeTangency = undefined;
    this.oc = undefined;
    this.initialization = undefined;
  }

  getBodyCount(): number {
    return this.bodyCount;
  }

  getFaceCount(): number {
    return this.faceCount;
  }

  getTangentFaces(faceIndex: number): number[] {
    if (!this.oc || !this.shape) throw new Error("No STEP geometry has been loaded.");
    return component(faceIndex, this.getFaceTangency().graph);
  }

  getSmoothEdges(
    maximumAngularDifferenceDegrees = DEFAULT_SMOOTH_EDGE_ANGLE_DEGREES,
  ): number[] {
    if (!this.oc || !this.shape) throw new Error("No STEP geometry has been loaded.");
    return [...this.getFaceTangency(maximumAngularDifferenceDegrees).smoothEdges];
  }

  private getFaceTangency(
    maximumAngularDifferenceDegrees = DEFAULT_SMOOTH_EDGE_ANGLE_DEGREES,
  ): NonNullable<LibcascadeKernel["faceTangency"]> {
    if (!this.oc || !this.shape) throw new Error("No STEP geometry has been loaded.");
    if (this.faceTangency?.maximumAngularDifferenceDegrees !== maximumAngularDifferenceDegrees) {
      this.faceTangency = {
        ...tangentFaces(this.oc, this.shape, maximumAngularDifferenceDegrees),
        maximumAngularDifferenceDegrees,
      };
    }
    return this.faceTangency;
  }

  getTangentEdges(edgeIndex: number): number[] {
    if (!this.oc || !this.shape) throw new Error("No STEP geometry has been loaded.");
    this.edgeTangency ??= tangentEdges(this.oc, this.shape);
    return component(edgeIndex, this.edgeTangency);
  }

  getTessellation(): TriangleMesh[] {
    try {
      return this.tessellate();
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) this.resetInstance();
      throw error;
    }
  }

  private tessellate(): TriangleMesh[] {
    if (!this.oc || !this.shape) {
      throw new Error("No STEP geometry has been loaded.");
    }

    const oc = this.oc;
    const mesher = new oc.BRepMesh_IncrementalMesh(this.shape, 0.1, false, 0.5, true);
    const meshes: TriangleMesh[] = [];
    const edgeMap = new oc.NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher();
    const vertexMap = new oc.NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher();

    try {
      oc.TopExp.MapShapes(
        this.shape,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        edgeMap,
      );
      const bodyIndices: number[] = [];
      const solidExplorer = new oc.TopExp_Explorer(
        this.shape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      );

      try {
        let bodyIndex = 0;
        while (solidExplorer.More()) {
          const current = solidExplorer.Current();

          try {
            const solid = oc.TopoDS.Solid(current);
            try {
              const faceExplorer = new oc.TopExp_Explorer(
                solid,
                oc.TopAbs_ShapeEnum.TopAbs_FACE,
              );

              try {
                while (faceExplorer.More()) {
                  bodyIndices.push(bodyIndex);
                  faceExplorer.Next();
                }
              } finally {
                faceExplorer.delete();
              }
            } finally {
              solid.delete();
            }
          } finally {
            current.delete();
          }

          bodyIndex += 1;
          solidExplorer.Next();
        }
      } finally {
        solidExplorer.delete();
      }

      const explorer = new oc.TopExp_Explorer(this.shape, oc.TopAbs_ShapeEnum.TopAbs_FACE);

      try {
        let faceIndex = 0;
        const edgePolylines = new Map<number, Float32Array>();
        const edgeVertices = new Map<number, [number, number]>();
        const edgeTangents = new Map<number, [[number, number, number], [number, number, number]]>();
        while (explorer.More()) {
          const current = explorer.Current();

          try {
            const face = oc.TopoDS.Face(current);
            const location = new oc.TopLoc_Location();

            try {
              const triangulation = oc.BRep_Tool.Triangulation(face, location, 0);

              try {
                if (triangulation && triangulation.NbNodes() > 0) {
                  const transform = location.Transformation();
                  const positions: number[] = [];
                  const indices: number[] = [];
                  const edges = new Map<number, Float32Array>();

                  try {
                    for (
                      let nodeIndex = 1;
                      nodeIndex <= triangulation.NbNodes();
                      nodeIndex += 1
                    ) {
                      const point = triangulation.Node(nodeIndex);
                      try {
                        point.Transform(transform);
                        positions.push(point.X(), point.Y(), point.Z());
                      } finally {
                        point.delete();
                      }
                    }

                    const reversed =
                      face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;

                    for (
                      let triangleIndex = 1;
                      triangleIndex <= triangulation.NbTriangles();
                      triangleIndex += 1
                    ) {
                      const triangle = triangulation.Triangle(triangleIndex);
                      try {
                        const { theN1, theN2, theN3 } = triangle.Get();
                        indices.push(
                          theN1 - 1,
                          (reversed ? theN3 : theN2) - 1,
                          (reversed ? theN2 : theN3) - 1,
                        );
                      } finally {
                        triangle.delete();
                      }
                    }
                  } finally {
                    transform.delete();
                  }

                  const edgeExplorer = new oc.TopExp_Explorer(
                    face,
                    oc.TopAbs_ShapeEnum.TopAbs_EDGE,
                  );
                  try {
                    while (edgeExplorer.More()) {
                      const edgeShape = edgeExplorer.Current();
                      try {
                        const edgeIndex = edgeMap.FindIndex(edgeShape) - 1;
                        if (!edges.has(edgeIndex)) {
                          let edgePositions = edgePolylines.get(edgeIndex);
                          if (!edgePositions) {
                            const edge = oc.TopoDS.Edge(edgeShape);
                            try {
                              edgePositions = this.getEdgePolyline(
                                edge,
                                triangulation,
                              );
                              if (edgePositions.length > 0) {
                                edgePolylines.set(edgeIndex, edgePositions);
                                const first = oc.TopExp.FirstVertex(edge, false);
                                const last = oc.TopExp.LastVertex(edge, false);
                                try {
                                  if (!first.IsNull() && !last.IsNull()) {
                                    const point = oc.BRep_Tool.Pnt(first);
                                    try {
                                      const distance = (offset: number) => Math.hypot(
                                        edgePositions![offset] - point.X(),
                                        edgePositions![offset + 1] - point.Y(),
                                        edgePositions![offset + 2] - point.Z(),
                                      );
                                      const vertices: [number, number] = [
                                        vertexMap.Add(first) - 1, vertexMap.Add(last) - 1,
                                      ];
                                      const reversed = distance(0) > distance(edgePositions.length - 3);
                                      if (reversed) vertices.reverse();
                                      edgeVertices.set(edgeIndex, vertices);
                                      const start = edgeTangent(oc, edge, true);
                                      const end = edgeTangent(oc, edge, false);
                                      if (start && end) {
                                        const outwardEnd: [number, number, number] = [-end[0], -end[1], -end[2]];
                                        edgeTangents.set(edgeIndex, reversed ? [outwardEnd, start] : [start, outwardEnd]);
                                      }
                                    } finally { point.delete(); }
                                  }
                                } finally { first.delete(); last.delete(); }
                              }
                            } finally {
                              edge.delete();
                            }
                          }
                          if (edgePositions?.length) edges.set(edgeIndex, edgePositions);
                        }
                      } finally {
                        edgeShape.delete();
                      }
                      edgeExplorer.Next();
                    }
                  } finally {
                    edgeExplorer.delete();
                  }

                  if (indices.length > 0) {
                    const surface = new oc.BRepAdaptor_Surface(face);
                    let planarNormal: [number, number, number] | undefined;
                    try {
                      if (surface.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Plane) {
                        const plane = surface.Plane();
                        try {
                          const { theA, theB, theC } = plane.Coefficients();
                          const sign = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1;
                          planarNormal = [sign * theA, sign * theB, sign * theC];
                        } finally {
                          plane.delete();
                        }
                      }
                    } finally {
                      surface.delete();
                    }
                    meshes.push({
                      positions: new Float32Array(positions),
                      indices: new Uint32Array(indices),
                      faceIndex,
                      bodyIndex: bodyIndices[faceIndex] ?? this.bodyCount,
                      edges: [...edges].map(([edgeIndex, edgePositions]) => ({
                        edgeIndex,
                        positions: edgePositions,
                        vertexIndices: edgeVertices.get(edgeIndex),
                        endpointTangents: edgeTangents.get(edgeIndex),
                      })),
                      planarNormal,
                    });
                  }
                }
              } finally {
                triangulation?.delete();
              }

              faceIndex += 1;
            } finally {
              location.delete();
              face.delete();
            }
          } finally {
            current.delete();
          }

          explorer.Next();
        }
      } finally {
        explorer.delete();
      }
    } finally {
      vertexMap.delete();
      edgeMap.delete();
      mesher.delete();
    }

    return meshes;
  }

  private countSubshapes(
    shape: import("libcascade/single/init").TopoDS_Shape,
    type: import("libcascade/single/init").TopAbs_ShapeEnum,
  ): number {
    const explorer = new this.oc!.TopExp_Explorer(shape, type);
    let count = 0;

    try {
      while (explorer.More()) {
        count += 1;
        explorer.Next();
      }
    } finally {
      explorer.delete();
    }

    return count;
  }

  private getEdgePolyline(
    edge: import("libcascade/single/init").TopoDS_Edge,
    triangulation: import("libcascade/single/init").Poly_Triangulation,
  ): Float32Array {
    const oc = this.oc!;
    const location = new oc.TopLoc_Location();
    const polygon = oc.BRep_Tool.PolygonOnTriangulation(
      edge,
      triangulation,
      location,
    );
    if (!polygon) {
      location.delete();
      return this.getCurvePolyline(edge);
    }

    const nodes = polygon.Nodes();
    const transform = location.Transformation();
    const positions: number[] = [];

    try {
      for (let index = nodes.Lower(); index <= nodes.Upper(); index += 1) {
        const point = triangulation.Node(nodes.Value(index));
        try {
          point.Transform(transform);
          positions.push(point.X(), point.Y(), point.Z());
        } finally {
          point.delete();
        }
      }
    } finally {
      transform.delete();
      nodes.delete();
      polygon.delete();
      location.delete();
    }

    if (positions.length >= 6) return new Float32Array(positions);
    return this.getCurvePolyline(edge);
  }

  private getCurvePolyline(
    edge: import("libcascade/single/init").TopoDS_Edge,
  ): Float32Array {
    const oc = this.oc!;
    const location = new oc.TopLoc_Location();
    const curveResult = oc.BRep_Tool.Curve(edge, location);
    const curve = curveResult.returnValue;
    if (!curve || !Number.isFinite(curveResult.First) || !Number.isFinite(curveResult.Last)) {
      curve?.delete();
      location.delete();
      return new Float32Array();
    }

    const transform = location.Transformation();
    const positions: number[] = [];
    const sampleCount = 32;

    try {
      for (let index = 0; index <= sampleCount; index += 1) {
        const parameter = curveResult.First +
          (curveResult.Last - curveResult.First) * index / sampleCount;
        const point = curve.Value(parameter);
        try {
          point.Transform(transform);
          positions.push(point.X(), point.Y(), point.Z());
        } finally {
          point.delete();
        }
      }
    } finally {
      transform.delete();
      curve.delete();
      location.delete();
    }

    return new Float32Array(positions);
  }
}
