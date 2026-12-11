import * as THREE from "three";

export interface HardEdgeSegment {
  a: THREE.Vector3;
  b: THREE.Vector3;
  thickness: number;
}

export const DEFAULT_OUTLINE_PARALLELISM_DEGREES = THREE.MathUtils.radToDeg(Math.asin(0.1));
export const DEFAULT_OUTLINE_DISTANCE_MULTIPLIER = 1;

export interface OutlineRedundancyThresholds {
  parallelismDegrees: number;
  distanceMultiplier: number;
}

export const DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS: Readonly<OutlineRedundancyThresholds> = {
  parallelismDegrees: DEFAULT_OUTLINE_PARALLELISM_DEGREES,
  distanceMultiplier: DEFAULT_OUTLINE_DISTANCE_MULTIPLIER,
};

// Segments are in camera space; line widths are in CSS pixels.
export function visibleOutlineIntervals(
  a: THREE.Vector3,
  b: THREE.Vector3,
  edges: readonly HardEdgeSegment[],
  thickness: number,
  camera: THREE.Camera,
  height: number,
  thresholds: Readonly<OutlineRedundancyThresholds> = DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS,
): Array<[number, number]> {
  const direction = b.clone().sub(a);
  const lengthSq = direction.lengthSq();
  if (!lengthSq || height <= 0) return [[0, 1]];
  const perspective = camera instanceof THREE.PerspectiveCamera;
  const scale = Math.abs(camera.projectionMatrix.elements[5]) * height / 2;
  if (!scale || (perspective && (a.z >= 0 || b.z >= 0))) return [[0, 1]];
  const covered: Array<[number, number]> = [];
  const sinTolerance = Math.sin(THREE.MathUtils.degToRad(thresholds.parallelismDegrees));
  for (const edge of edges) {
    if (perspective && (edge.a.z >= 0 || edge.b.z >= 0)) continue;
    const edgeDirection = edge.b.clone().sub(edge.a);
    const edgeLengthSq = edgeDirection.lengthSq();
    if (!edgeLengthSq ||
        new THREE.Vector3().crossVectors(direction, edgeDirection).lengthSq() >
          lengthSq * edgeLengthSq * sinTolerance * sinTolerance) continue;
    const start = edge.a.clone().sub(a).dot(direction) / lengthSq;
    const end = edge.b.clone().sub(a).dot(direction) / lengthSq;
    let lo = Math.max(0, Math.min(start, end));
    let hi = Math.min(1, Math.max(start, end));
    if (hi <= lo) continue;

    // At each outline parameter, compare points at the same longitudinal position.
    const length = Math.sqrt(lengthSq);
    const offset = a.clone().sub(edge.a).addScaledVector(edgeDirection, start / (end - start)).divideScalar(length);
    const delta = direction.clone().addScaledVector(edgeDirection, -1 / (end - start)).divideScalar(length);
    const radius = thresholds.distanceMultiplier * (thickness + edge.thickness) / (scale * length);
    const r0 = perspective ? -radius * (a.z + edge.a.z - edgeDirection.z * start / (end - start)) / 2 : radius;
    const rd = perspective ? -radius * (direction.z + edgeDirection.z / (end - start)) / 2 : 0;
    const qa = delta.lengthSq() - rd * rd;
    const qb = 2 * (offset.dot(delta) - r0 * rd);
    const qc = offset.lengthSq() - r0 * r0;
    const cuts = [lo, hi];
    if (Math.abs(qa) < 1e-14) {
      if (Math.abs(qb) > 1e-14) cuts.push(-qc / qb);
    } else {
      const discriminant = qb * qb - 4 * qa * qc;
      if (discriminant >= 0) {
        const root = Math.sqrt(discriminant);
        cuts.push((-qb - root) / (2 * qa), (-qb + root) / (2 * qa));
      }
    }
    const sorted = cuts.filter((t) => t >= lo && t <= hi).sort((x, y) => x - y);
    for (let i = 0; i + 1 < sorted.length; i++) {
      const mid = (sorted[i] + sorted[i + 1]) / 2;
      if ((qa * mid + qb) * mid + qc <= 0) covered.push([sorted[i], sorted[i + 1]]);
    }
  }
  covered.sort((x, y) => x[0] - y[0]);
  const visible: Array<[number, number]> = [];
  let cursor = 0;
  for (const [lo, hi] of covered) {
    if (lo > cursor) visible.push([cursor, lo]);
    cursor = Math.max(cursor, hi);
  }
  if (cursor < 1) visible.push([cursor, 1]);
  return visible;
}
