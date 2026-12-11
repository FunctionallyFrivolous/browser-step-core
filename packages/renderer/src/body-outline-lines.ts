import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import type { BodyOutlineStyle } from "./body-silhouette.ts";
import {
  DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS,
  visibleOutlineIntervals,
  type HardEdgeSegment,
  type OutlineRedundancyThresholds,
} from "./outline-redundancy.ts";

interface Triangle {
  normal: THREE.Vector3;
  point: THREE.Vector3;
  faceIndex: number;
}

interface Edge {
  a: number;
  b: number;
  triangles: Triangle[];
}

interface Body {
  vertices: THREE.Vector3[];
  edges: Edge[];
}

// The display mesh is derived from the BRep; these contours never modify topology.
export class BodyOutlineLines {
  private group?: THREE.Group;
  private bodies = new Map<number, Body>();
  private lines: LineSegments2[] = [];
  private meshKey = "";
  private viewKey = "";
  private thresholds = { ...DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS };

  setRedundancyThresholds(thresholds: OutlineRedundancyThresholds): void {
    this.thresholds = {
      parallelismDegrees: Number.isFinite(thresholds.parallelismDegrees)
        ? THREE.MathUtils.clamp(thresholds.parallelismDegrees, 0, DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS.parallelismDegrees * 2)
        : DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS.parallelismDegrees,
      distanceMultiplier: Number.isFinite(thresholds.distanceMultiplier)
        ? THREE.MathUtils.clamp(thresholds.distanceMultiplier, 0, DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS.distanceMultiplier * 2)
        : DEFAULT_OUTLINE_REDUNDANCY_THRESHOLDS.distanceMultiplier,
    };
  }

  setGroup(group: THREE.Group): void {
    this.dispose();
    this.group = group;
  }

  update(camera: THREE.Camera, width: number, height: number): void {
    const group = this.group;
    if (!group) return;
    group.updateWorldMatrix(true, true);
    camera.updateWorldMatrix(true, false);
    const styles = group.userData.bodyOutlines as Map<number, BodyOutlineStyle>;
    const selected = group.userData.selectedOutlines as Set<number> | undefined;
    const hidden = group.userData.hiddenBodies as Set<number> | undefined;
    const active = new Set([...styles].filter(([index, style]) =>
      !hidden?.has(index) && (style.thickness > 0 || selected?.has(index)),
    ).map(([index]) => index));
    if (!active.size) {
      this.clearLines();
      this.bodies.clear();
      this.meshKey = "";
      this.viewKey = "";
      return;
    }
    const faces: THREE.Mesh[] = [];
    const hardLines: LineSegments2[] = [];
    group.traverse((object) => {
      if (object instanceof THREE.Mesh && !object.userData.isEdgeLine &&
          active.has(object.userData.bodyIndex)) faces.push(object);
      if (object instanceof LineSegments2 && object.userData.isEdgeLine &&
          !object.userData.isBodyOutline && !object.userData.isSelectionHighlight &&
          !object.userData.isSmoothEdge && active.has(object.userData.bodyIndex)) hardLines.push(object);
    });
    const inverse = group.matrixWorld.clone().invert();
    const meshKey = JSON.stringify(faces.map((face) => [
      face.uuid, face.visible, new THREE.Matrix4().multiplyMatrices(inverse, face.matrixWorld).elements,
    ]));
    if (meshKey !== this.meshKey) {
      this.bodies = this.buildBodies(faces, inverse);
      this.meshKey = meshKey;
      this.viewKey = "";
    }

    const viewKey = JSON.stringify([
      camera.matrixWorld.elements, camera.projectionMatrix.elements, group.matrixWorld.elements,
      width, height, [...styles], [...(selected ?? [])], [...(hidden ?? [])], this.thresholds,
      hardLines.map((line) => {
        const attribute = line.geometry.getAttribute("instanceStart");
        return [
          line.uuid, line.visible, line.matrixWorld.elements, (line.material as LineMaterial).linewidth,
          line.userData.faceIndex, line.userData.faceIndices,
          attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.version : attribute?.version,
        ];
      }),
    ]);
    if (viewKey === this.viewKey) return;
    this.clearLines();
    this.viewKey = viewKey;
    const perspective = camera instanceof THREE.PerspectiveCamera;
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse);
    const direction = new THREE.Vector3(0, 0, 1)
      .transformDirection(camera.matrixWorld).transformDirection(inverse);
    const cameraFromGroup = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, group.matrixWorld);
    const hardEdges = new Map<string, HardEdgeSegment[]>();
    for (const line of hardLines) {
      const thickness = (line.material as LineMaterial).linewidth;
      if (!line.visible || thickness <= 0) continue;
      const start = line.geometry.getAttribute("instanceStart");
      const end = line.geometry.getAttribute("instanceEnd");
      if (!start || !end) continue;
      const transform = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, line.matrixWorld);
      const faceIndices: number[] = line.userData.faceIndices ?? [line.userData.faceIndex];
      for (let i = 0; i < start.count; i++) {
        const segment = {
          a: new THREE.Vector3().fromBufferAttribute(start, i).applyMatrix4(transform),
          b: new THREE.Vector3().fromBufferAttribute(end, i).applyMatrix4(transform),
          thickness,
        };
        for (const faceIndex of faceIndices) {
          if (typeof faceIndex !== "number") continue;
          const key = `${line.userData.bodyIndex}:${faceIndex}`;
          const list = hardEdges.get(key) ?? [];
          list.push(segment);
          hardEdges.set(key, list);
        }
      }
    }

    for (const [bodyIndex, body] of this.bodies) {
      const style = styles.get(bodyIndex);
      const isSelected = selected?.has(bodyIndex) ?? false;
      if (!style || hidden?.has(bodyIndex) || (!isSelected && style.thickness <= 0)) continue;
      const silhouette = body.edges.filter((edge) => {
        if (edge.triangles.length === 1) return true;
        let front = false;
        let back = false;
        for (const triangle of edge.triangles) {
          const view = perspective ? eye.clone().sub(triangle.point) : direction;
          if (triangle.normal.dot(view) > 0) front = true;
          else back = true;
        }
        return front && back;
      });
      const chained = this.chainEdges(body.vertices, silhouette);
      const positions: number[] = [];
      const distances: number[] = [];
      const thickness = isSelected ? Math.min(Math.max(1, style.thickness * 1.5), 3) : style.thickness;
      chained.edges.forEach((edge, index) => {
        const offset = index * 6;
        const a = new THREE.Vector3().fromArray(chained.positions, offset);
        const b = new THREE.Vector3().fromArray(chained.positions, offset + 3);
        const candidates = new Set<HardEdgeSegment>();
        for (const triangle of edge.triangles) {
          for (const candidate of hardEdges.get(`${bodyIndex}:${triangle.faceIndex}`) ?? []) {
            candidates.add(candidate);
          }
        }
        const intervals = visibleOutlineIntervals(
          a.clone().applyMatrix4(cameraFromGroup), b.clone().applyMatrix4(cameraFromGroup),
          [...candidates], thickness, camera, height, this.thresholds,
        );
        for (const [start, end] of intervals) {
          positions.push(...a.clone().lerp(b, start).toArray(), ...a.clone().lerp(b, end).toArray());
          const d0 = chained.distances[index * 2];
          const length = chained.distances[index * 2 + 1] - d0;
          distances.push(d0 + start * length, d0 + end * length);
        }
      });
      if (!positions.length) continue;
      const geometry = new LineSegmentsGeometry().setPositions(positions);
      const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(distances), 2, 1);
      geometry.setAttribute("instanceDistanceStart", new THREE.InterleavedBufferAttribute(buffer, 1, 0));
      geometry.setAttribute("instanceDistanceEnd", new THREE.InterleavedBufferAttribute(buffer, 1, 1));
      const material = new LineMaterial({
        color: isSelected ? 0xff0000 : style.color,
        linewidth: thickness,
        dashed: !isSelected && style.dashSize > 0,
        dashSize: style.dashSize,
        gapSize: style.dashSize,
        depthTest: !isSelected,
        depthWrite: !isSelected,
        transparent: isSelected,
      });
      material.resolution.set(width, height);
      const line = new LineSegments2(geometry, material);
      line.userData.isEdgeLine = true;
      line.userData.isBodyOutline = true;
      line.userData.bodyIndex = bodyIndex;
      line.userData.isSelectionHighlight = isSelected;
      if (isSelected) line.layers.set(1);
      line.renderOrder = isSelected ? 2 : 0;
      line.frustumCulled = false;
      this.lines.push(line);
    }
  }

  attach(): void {
    if (this.group && this.lines.length) this.group.add(...this.lines);
  }

  detach(): void {
    for (const line of this.lines) line.removeFromParent();
  }

  dispose(): void {
    this.clearLines();
    this.group = undefined;
    this.bodies.clear();
    this.meshKey = "";
    this.viewKey = "";
  }

  private clearLines(): void {
    this.detach();
    for (const line of this.lines) {
      line.geometry.dispose();
      (line.material as LineMaterial).dispose();
    }
    this.lines = [];
  }

  private buildBodies(faces: THREE.Mesh[], inverse: THREE.Matrix4): Map<number, Body> {
    const result = new Map<number, Body>();
    const vertexMaps = new Map<number, Map<string, number>>();
    const edgeMaps = new Map<number, Map<string, Edge>>();
    for (const face of faces) {
      if (!face.visible) continue;
      const bodyIndex = face.userData.bodyIndex as number;
      let body = result.get(bodyIndex);
      if (!body) {
        body = { vertices: [], edges: [] };
        result.set(bodyIndex, body);
        vertexMaps.set(bodyIndex, new Map());
        edgeMaps.set(bodyIndex, new Map());
      }
      const vertices = vertexMaps.get(bodyIndex)!;
      const edges = edgeMaps.get(bodyIndex)!;
      const transform = new THREE.Matrix4().multiplyMatrices(inverse, face.matrixWorld);
      const attribute = face.geometry.getAttribute("position");
      const index = face.geometry.getIndex();
      if (!attribute) continue;
      const ids: number[] = [];
      for (let i = 0; i < attribute.count; i++) {
        const point = new THREE.Vector3().fromBufferAttribute(attribute, i).applyMatrix4(transform);
        const key = `${point.x},${point.y},${point.z}`;
        let id = vertices.get(key);
        if (id === undefined) {
          id = body.vertices.length;
          vertices.set(key, id);
          body.vertices.push(point);
        }
        ids.push(id);
      }
      const count = index?.count ?? attribute.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = ids[index ? index.getX(i) : i];
        const b = ids[index ? index.getX(i + 1) : i + 1];
        const c = ids[index ? index.getX(i + 2) : i + 2];
        const point = body.vertices[a];
        const normal = new THREE.Vector3().subVectors(body.vertices[b], point)
          .cross(new THREE.Vector3().subVectors(body.vertices[c], point));
        if (normal.lengthSq() === 0) continue;
        const triangle = { point, normal, faceIndex: face.userData.faceIndex as number };
        for (const [u, v] of [[a, b], [b, c], [c, a]]) {
          const key = u < v ? `${u},${v}` : `${v},${u}`;
          let edge = edges.get(key);
          if (!edge) {
            edge = { a: u, b: v, triangles: [] };
            edges.set(key, edge);
            body.edges.push(edge);
          }
          edge.triangles.push(triangle);
        }
      }
    }
    return result;
  }

  private chainEdges(vertices: THREE.Vector3[], edges: Edge[]): { positions: number[]; distances: number[]; edges: Edge[] } {
    const adjacency = new Map<number, number[]>();
    edges.forEach((edge, index) => {
      for (const vertex of [edge.a, edge.b]) {
        const incident = adjacency.get(vertex) ?? [];
        incident.push(index);
        adjacency.set(vertex, incident);
      }
    });
    const positions: number[] = [];
    const distances: number[] = [];
    const orderedEdges: Edge[] = [];
    const visited = new Uint8Array(edges.length);
    const walk = (start: number, first: number) => {
      let vertex = start;
      let current = first;
      let distance = 0;
      while (!visited[current]) {
        visited[current] = 1;
        const edge = edges[current];
        orderedEdges.push(edge);
        const next = edge.a === vertex ? edge.b : edge.a;
        const a = vertices[vertex];
        const b = vertices[next];
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
        const end = distance + a.distanceTo(b);
        distances.push(distance, end);
        distance = end;
        vertex = next;
        const incident = adjacency.get(vertex)!;
        if (incident.length !== 2) break;
        const following = incident.find((index) => !visited[index]);
        if (following === undefined) break;
        current = following;
      }
    };
    for (const [vertex, incident] of adjacency) {
      if (incident.length !== 2) for (const index of incident) if (!visited[index]) walk(vertex, index);
    }
    edges.forEach((edge, index) => { if (!visited[index]) walk(edge.a, index); });
    return { positions, distances, edges: orderedEdges };
  }
}
