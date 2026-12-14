import * as THREE from "three";

type Interval = [number, number];
interface ProjectedPoint { x: number; y: number; z: number; }
interface Bounds { minX: number; minY: number; maxX: number; maxY: number; }
export interface OutlineTriangle { face: THREE.Mesh; index: number; }
interface Triangle extends Bounds, OutlineTriangle { points: [ProjectedPoint, ProjectedPoint, ProjectedPoint]; }
interface Node extends Bounds { triangles?: Triangle[]; left?: Node; right?: Node; }

const epsilon = 1e-9;

function clipPolygon(points: THREE.Vector4[], distance: (point: THREE.Vector4) => number): THREE.Vector4[] {
  const result: THREE.Vector4[] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const da = distance(a);
    const db = distance(b);
    if (da >= 0) result.push(a);
    if ((da < 0 && db >= 0) || (da >= 0 && db < 0)) {
      result.push(a.clone().lerp(b, da / (da - db)));
    }
  }
  return result;
}

function project(point: THREE.Vector4): ProjectedPoint {
  return { x: point.x / point.w, y: point.y / point.w, z: point.z / point.w };
}

function makeTree(triangles: Triangle[]): Node | undefined {
  if (!triangles.length) return undefined;
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const triangle of triangles) {
    bounds.minX = Math.min(bounds.minX, triangle.minX);
    bounds.minY = Math.min(bounds.minY, triangle.minY);
    bounds.maxX = Math.max(bounds.maxX, triangle.maxX);
    bounds.maxY = Math.max(bounds.maxY, triangle.maxY);
  }
  if (triangles.length <= 8) return { ...bounds, triangles };
  const x = bounds.maxX - bounds.minX >= bounds.maxY - bounds.minY;
  triangles.sort((a, b) => x
    ? a.minX + a.maxX - b.minX - b.maxX
    : a.minY + a.maxY - b.minY - b.maxY);
  const middle = Math.floor(triangles.length / 2);
  return { ...bounds, left: makeTree(triangles.slice(0, middle)), right: makeTree(triangles.slice(middle)) };
}

function intersectLinear(interval: Interval, start: number, end: number): boolean {
  if (start < 0 && end < 0) return false;
  if (start < 0) interval[0] = Math.max(interval[0], start / (start - end));
  if (end < 0) interval[1] = Math.min(interval[1], start / (start - end));
  return interval[0] < interval[1];
}

function cross(a: ProjectedPoint, b: ProjectedPoint, p: ProjectedPoint): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function occludedInterval(
  a: ProjectedPoint,
  b: ProjectedPoint,
  triangle: Triangle,
  depthDifference: (line: number, face: number) => number,
): Interval | undefined {
  const [p, q, r] = triangle.points;
  const area = cross(p, q, r);
  if (Math.abs(area) < 1e-18) return undefined;
  const sign = Math.sign(area);
  const interval: Interval = [0, 1];
  for (const [u, v] of [[p, q], [q, r], [r, p]]) {
    if (!intersectLinear(interval, sign * cross(u, v, a), sign * cross(u, v, b))) return undefined;
  }
  const depth = (point: ProjectedPoint) =>
    (cross(q, r, point) * p.z + cross(r, p, point) * q.z + cross(p, q, point) * r.z) / area;
  if (!intersectLinear(interval, depthDifference(a.z, depth(a)), depthDifference(b.z, depth(b)))) return undefined;
  return interval;
}

export class OutlineVisibility {
  private readonly matrix: THREE.Matrix4;
  private readonly tree?: Node;
  private readonly depthDifference: (line: number, face: number) => number;

  constructor(faces: THREE.Mesh[], camera: THREE.Camera, group: THREE.Group) {
    camera.updateWorldMatrix(true, false);
    const projection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.matrix = projection.clone().multiply(group.matrixWorld);
    const projectionElements = camera.projectionMatrix.elements;
    const p10 = projectionElements[10];
    const p14 = projectionElements[14];
    this.depthDifference = camera instanceof THREE.PerspectiveCamera
      ? (line, face) => (face + p10) / p14 - (line + p10) / p14 * (1 + 1e-7)
      : (line, face) => (p14 - line) / p10 * (1 - 1e-7) - (p14 - face) / p10;
    const triangles: Triangle[] = [];
    for (const face of faces) {
      const positions = face.geometry.getAttribute("position");
      if (!positions) continue;
      const indices = face.geometry.getIndex();
      const transform = projection.clone().multiply(face.matrixWorld);
      const count = indices?.count ?? positions.count;
      for (let i = 0; i + 2 < count; i += 3) {
        let polygon = [0, 1, 2].map((offset) => {
          const index = indices ? indices.getX(i + offset) : i + offset;
          return new THREE.Vector4(positions.getX(index), positions.getY(index), positions.getZ(index), 1).applyMatrix4(transform);
        });
        polygon = clipPolygon(polygon, (p) => p.z + p.w);
        polygon = clipPolygon(polygon, (p) => p.w - p.z);
        if (polygon.length < 3) continue;
        const projected = polygon.map(project);
        for (let j = 1; j + 1 < projected.length; j++) {
          const points: Triangle["points"] = [projected[0], projected[j], projected[j + 1]];
          triangles.push({
            points, face, index: i,
            minX: Math.min(...points.map((p) => p.x)), maxX: Math.max(...points.map((p) => p.x)),
            minY: Math.min(...points.map((p) => p.y)), maxY: Math.max(...points.map((p) => p.y)),
          });
        }
      }
    }
    this.tree = makeTree(triangles);
  }

  visibleIntervals(start: THREE.Vector3, end: THREE.Vector3, incident: readonly OutlineTriangle[] = []): Interval[] {
    const a = new THREE.Vector4(start.x, start.y, start.z, 1).applyMatrix4(this.matrix);
    const b = new THREE.Vector4(end.x, end.y, end.z, 1).applyMatrix4(this.matrix);
    const clipped: Interval = [0, 1];
    if (!intersectLinear(clipped, a.z + a.w, b.z + b.w) ||
        !intersectLinear(clipped, a.w - a.z, b.w - b.z)) return [];
    const first = a.clone().lerp(b, clipped[0]);
    const last = a.clone().lerp(b, clipped[1]);
    const p = project(first);
    const q = project(last);
    const bounds = {
      minX: Math.min(p.x, q.x), maxX: Math.max(p.x, q.x),
      minY: Math.min(p.y, q.y), maxY: Math.max(p.y, q.y),
    };
    const hidden: Interval[] = [];
    const visit = (node?: Node) => {
      if (!node || node.maxX < bounds.minX || node.minX > bounds.maxX ||
          node.maxY < bounds.minY || node.minY > bounds.maxY) return;
      if (node.triangles) {
        for (const triangle of node.triangles) {
          if (incident.some(({ face, index }) => face === triangle.face && index === triangle.index)) continue;
          const interval = occludedInterval(p, q, triangle, this.depthDifference);
          if (interval) hidden.push(interval);
        }
      } else {
        visit(node.left);
        visit(node.right);
      }
    };
    visit(this.tree);
    hidden.sort((a, b) => a[0] - b[0]);
    const visible: Interval[] = [];
    let cursor = 0;
    for (const [lo, hi] of hidden) {
      if (lo > cursor + epsilon) visible.push([cursor, lo]);
      cursor = Math.max(cursor, hi);
    }
    if (cursor < 1 - epsilon) visible.push([cursor, 1]);
    const toModel = (t: number) => {
      const local = t * first.w / ((1 - t) * last.w + t * first.w);
      return clipped[0] + local * (clipped[1] - clipped[0]);
    };
    return visible.map(([lo, hi]) => [toModel(lo), toModel(hi)]);
  }
}
