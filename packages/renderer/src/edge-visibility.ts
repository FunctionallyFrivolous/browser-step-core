import * as THREE from "three";
import { OutlineVisibility, type OutlineTriangle } from "./outline-visibility.ts";

export interface EdgeVisibilityResult {
  id: string;
  visiblePositions: number[];
  visibleDistances: number[];
  hiddenPositions: number[];
  hiddenDistances: number[];
}

export function classifyEdgeVisibility(
  visibility: OutlineVisibility,
  id: string,
  edgePositions: Float32Array,
  incident: readonly OutlineTriangle[],
): EdgeVisibilityResult {
  const result: EdgeVisibilityResult = {
    id, visiblePositions: [], visibleDistances: [], hiddenPositions: [], hiddenDistances: [],
  };
  let pathDistance = 0;
  const append = (
    positions: number[], distances: number[], start: THREE.Vector3, end: THREE.Vector3,
    segmentDistance: number, intervalStart: number, intervalEnd: number,
  ) => {
    if (intervalEnd - intervalStart <= 1e-8) return;
    const first = start.clone().lerp(end, intervalStart);
    const last = start.clone().lerp(end, intervalEnd);
    positions.push(first.x, first.y, first.z, last.x, last.y, last.z);
    distances.push(pathDistance + segmentDistance * intervalStart, pathDistance + segmentDistance * intervalEnd);
  };
  for (let offset = 0; offset + 5 < edgePositions.length; offset += 3) {
    const start = new THREE.Vector3().fromArray(edgePositions, offset);
    const end = new THREE.Vector3().fromArray(edgePositions, offset + 3);
    const segmentDistance = start.distanceTo(end);
    const intervals = visibility.visibleIntervals(start, end, incident);
    let cursor = 0;
    for (const [intervalStart, intervalEnd] of intervals) {
      append(result.hiddenPositions, result.hiddenDistances, start, end, segmentDistance, cursor, intervalStart);
      append(result.visiblePositions, result.visibleDistances, start, end, segmentDistance, intervalStart, intervalEnd);
      cursor = Math.max(cursor, intervalEnd);
    }
    append(result.hiddenPositions, result.hiddenDistances, start, end, segmentDistance, cursor, 1);
    pathDistance += segmentDistance;
  }
  return result;
}

export interface EdgeVisibilityRequest {
  key: string;
  perspective: boolean;
  cameraWorld: number[];
  projection: number[];
  groupWorld: number[];
  faces: { id: string; positions: Float32Array; indices: Uint32Array | null; world: number[] }[];
  edges: { id: string; positions: Float32Array; incident: { faceId: string; index: number }[] }[];
}

export function calculateEdgeVisibility(request: EdgeVisibilityRequest): EdgeVisibilityResult[] {
  const camera = request.perspective ? new THREE.PerspectiveCamera() : new THREE.OrthographicCamera();
  camera.matrixAutoUpdate = false;
  camera.matrix.fromArray(request.cameraWorld);
  camera.projectionMatrix.fromArray(request.projection);
  camera.updateMatrixWorld(true);
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.matrix.fromArray(request.groupWorld);
  group.updateMatrixWorld(true);
  const faces = request.faces.map((data) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
    if (data.indices) geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    const face = new THREE.Mesh(geometry);
    face.matrixAutoUpdate = false;
    face.matrix.fromArray(data.world);
    face.updateMatrixWorld(true);
    return face;
  });
  const faceById = new Map(request.faces.map((face, index) => [face.id, faces[index]]));
  const visibility = new OutlineVisibility(faces, camera, group);
  return request.edges.map((edge) => classifyEdgeVisibility(
    visibility, edge.id, edge.positions,
    edge.incident.flatMap(({ faceId, index }) => {
      const face = faceById.get(faceId);
      return face ? [{ face, index }] : [];
    }),
  ));
}
