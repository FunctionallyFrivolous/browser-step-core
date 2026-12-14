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

function makeTree(triangles: Triangle[], start = 0, end = triangles.length): Node | undefined {
  if (start === end) return undefined;
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = start; i < end; i++) {
    const triangle = triangles[i];
    bounds.minX = Math.min(bounds.minX, triangle.minX);
    bounds.minY = Math.min(bounds.minY, triangle.minY);
    bounds.maxX = Math.max(bounds.maxX, triangle.maxX);
    bounds.maxY = Math.max(bounds.maxY, triangle.maxY);
  }
  if (end - start <= 8) return { ...bounds, triangles: triangles.slice(start, end) };
  const x = bounds.maxX - bounds.minX >= bounds.maxY - bounds.minY;
  const center = (triangle: Triangle) => x ? triangle.minX + triangle.maxX : triangle.minY + triangle.maxY;
  const middle = Math.floor((start + end) / 2);
  let lo = start;
  let hi = end - 1;
  while (lo < hi) {
    const pivot = center(triangles[Math.floor((lo + hi) / 2)]);
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (center(triangles[i]) < pivot) i++;
      while (center(triangles[j]) > pivot) j--;
      if (i <= j) {
        [triangles[i], triangles[j]] = [triangles[j], triangles[i]];
        i++;
        j--;
      }
    }
    if (middle <= j) hi = j;
    else if (middle >= i) lo = i;
    else break;
  }
  return { ...bounds, left: makeTree(triangles, start, middle), right: makeTree(triangles, middle, end) };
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
      const vertices: (THREE.Vector4 | undefined)[] = [];
      const vertex = (index: number) => {
        if (indices && vertices[index]) return vertices[index]!;
        const point = new THREE.Vector4(positions.getX(index), positions.getY(index), positions.getZ(index), 1)
          .applyMatrix4(transform);
        if (indices) vertices[index] = point;
        return point;
      };
      for (let i = 0; i + 2 < count; i += 3) {
        let polygon = [
          vertex(indices ? indices.getX(i) : i),
          vertex(indices ? indices.getX(i + 1) : i + 1),
          vertex(indices ? indices.getX(i + 2) : i + 2),
        ];
        if (polygon.every((p) => p.z + p.w < 0) || polygon.every((p) => p.w - p.z < 0)) continue;
        if (polygon.some((p) => p.z + p.w < 0)) polygon = clipPolygon(polygon, (p) => p.z + p.w);
        if (polygon.some((p) => p.w - p.z < 0)) polygon = clipPolygon(polygon, (p) => p.w - p.z);
        if (polygon.length < 3) continue;
        const projected = polygon.map(project);
        for (let j = 1; j + 1 < projected.length; j++) {
          const points: Triangle["points"] = [projected[0], projected[j], projected[j + 1]];
          triangles.push({
            points, face, index: i,
            minX: Math.min(points[0].x, points[1].x, points[2].x),
            maxX: Math.max(points[0].x, points[1].x, points[2].x),
            minY: Math.min(points[0].y, points[1].y, points[2].y),
            maxY: Math.max(points[0].y, points[1].y, points[2].y),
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
          if (triangle.maxX < bounds.minX || triangle.minX > bounds.maxX ||
              triangle.maxY < bounds.minY || triangle.minY > bounds.maxY) continue;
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
