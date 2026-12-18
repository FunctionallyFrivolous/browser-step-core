import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import {
  createDepthBiasedLineMaterial,
  DEFAULT_OUTLINE_DEPTH_BIAS,
  type EdgeDepthBiasUniform,
} from "./edge-depth-bias.ts";
import type { BodyOutlineStyle } from "./body-silhouette.ts";
import { OutlineVisibility, type OutlineTriangle } from "./outline-visibility.ts";

interface Triangle extends OutlineTriangle {
  normal: THREE.Vector3;
  point: THREE.Vector3;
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
  private includeOccluded = true;
  private edgeDepthBias: EdgeDepthBiasUniform = { value: DEFAULT_OUTLINE_DEPTH_BIAS };

  setEdgeDepthBias(edgeDepthBias: EdgeDepthBiasUniform): void {
    this.edgeDepthBias = edgeDepthBias;
  }

  setIncludeOccluded(include: boolean): void {
    if (this.includeOccluded === include) return;
    this.includeOccluded = include;
    this.viewKey = "";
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
    const silhouetteStyles = (group.userData.bodySilhouettes as Map<number, BodyOutlineStyle> | undefined) ?? styles;
    const selected = group.userData.appearanceEditing ? undefined : group.userData.selectedOutlines as Set<number> | undefined;
    const selectedSilhouettes = group.userData.appearanceEditing ? undefined : group.userData.selectedSilhouettes as Set<number> | undefined;
    const hidden = group.userData.hiddenBodies as Set<number> | undefined;
    const active = new Set([...styles].filter(([index, style]) =>
      !hidden?.has(index) && (style.thickness > 0 || (silhouetteStyles.get(index)?.thickness ?? 0) > 0 ||
        selected?.has(index) || selectedSilhouettes?.has(index)),
    ).map(([index]) => index));
    if (!active.size) {
      this.clearLines();
      this.bodies.clear();
      this.meshKey = "";
      this.viewKey = "";
      return;
    }
    const faces: THREE.Mesh[] = [];
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine ||
          hidden?.has(object.userData.bodyIndex)) return;
      for (let parent: THREE.Object3D | null = object; parent && parent !== group; parent = parent.parent) {
        if (!parent.visible) return;
      }
      faces.push(object);
    });
    const inverse = group.matrixWorld.clone().invert();
    const meshKey = JSON.stringify([faces.map((face) => {
      const position = face.geometry.getAttribute("position");
      return [
        face.uuid, face.userData.bodyIndex, face.geometry.uuid,
        position instanceof THREE.InterleavedBufferAttribute ? position.data.version : position?.version,
        face.geometry.getIndex()?.version, new THREE.Matrix4().multiplyMatrices(inverse, face.matrixWorld).elements,
      ];
    }), [...active]]);
    if (meshKey !== this.meshKey) {
      this.bodies = this.buildBodies(faces.filter((face) => active.has(face.userData.bodyIndex)), inverse);
      this.meshKey = meshKey;
      this.viewKey = "";
    }

    const viewKey = JSON.stringify([
      camera.matrixWorld.elements, camera.projectionMatrix.elements, group.matrixWorld.elements,
      width, height, [...styles], [...silhouetteStyles], [...(selected ?? [])],
      [...(selectedSilhouettes ?? [])], [...(hidden ?? [])], [...active],
    ]);
    if (viewKey === this.viewKey) return;
    this.clearLines();
    this.viewKey = viewKey;
    const perspective = camera instanceof THREE.PerspectiveCamera;
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse);
    const direction = new THREE.Vector3(0, 0, 1)
      .transformDirection(camera.matrixWorld).transformDirection(inverse);
    let visibility: OutlineVisibility | undefined;

    for (const [bodyIndex, body] of this.bodies) {
      const outlineStyle = styles.get(bodyIndex);
      const silhouetteStyle = silhouetteStyles.get(bodyIndex) ?? outlineStyle;
      if (!outlineStyle || !silhouetteStyle || hidden?.has(bodyIndex)) continue;
      const outlineSelected = selected?.has(bodyIndex) ?? false;
      const silhouetteSelected = selectedSilhouettes?.has(bodyIndex) ?? false;
      const needsOutline = outlineStyle.thickness > 0 || outlineSelected;
      const needsSilhouette = silhouetteStyle.thickness > 0 || silhouetteSelected;
      const outlineEdges: Edge[] = [];
      const silhouetteEdges: Edge[] = [];
      for (const edge of body.edges) {
        if (!needsOutline && !needsSilhouette) continue;
        let front = false;
        let back = false;
        const faceSides = needsSilhouette ? new Map<THREE.Mesh, number>() : undefined;
        for (const triangle of edge.triangles) {
          const view = perspective ? eye.clone().sub(triangle.point) : direction;
          const side = triangle.normal.dot(view) > 0 ? 1 : 2;
          if (side === 1) front = true;
          else back = true;
          if (faceSides) faceSides.set(triangle.face, (faceSides.get(triangle.face) ?? 0) | side);
        }
        if (edge.triangles.length !== 1 && !(front && back)) continue;
        if (needsOutline) outlineEdges.push(edge);
        if (faceSides && [...faceSides.values()].some((sides) => sides === 3)) silhouetteEdges.push(edge);
      }
      const batches = [
        { edges: outlineEdges, style: outlineStyle, isSelected: outlineSelected, isSilhouette: false },
        { edges: silhouetteEdges, style: silhouetteStyle, isSelected: silhouetteSelected, isSilhouette: true },
      ];
      for (const { edges, style, isSelected, isSilhouette } of batches) {
        if (!isSelected && style.thickness <= 0) continue;
        const includeOccluded = this.includeOccluded || isSilhouette;
        const passes = includeOccluded && !isSilhouette && !isSelected ? [true, false] : [includeOccluded];
        for (const depthTested of passes) {
          if (!isSilhouette && !depthTested) visibility ??= new OutlineVisibility(faces, camera, group);
          const { positions, distances } = this.chainEdges(body.vertices, edges, depthTested || isSilhouette ? undefined : visibility);
          if (!positions.length) continue;
          const geometry = new LineSegmentsGeometry().setPositions(positions);
          const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(distances), 2, 1);
          geometry.setAttribute("instanceDistanceStart", new THREE.InterleavedBufferAttribute(buffer, 1, 0));
          geometry.setAttribute("instanceDistanceEnd", new THREE.InterleavedBufferAttribute(buffer, 1, 1));
          const materialOptions = {
            color: isSelected ? 0xff0000 : style.color,
            linewidth: isSelected ? Math.min(Math.max(1, style.thickness * 1.5), 3) : style.thickness,
            dashed: !isSelected && style.dashSize > 0,
            dashSize: style.dashSize,
            gapSize: style.dashSize,
            depthTest: depthTested && !isSelected,
            depthWrite: depthTested && !isSelected,
            transparent: !depthTested || isSelected,
          };
          const material = isSelected
            ? new LineMaterial(materialOptions)
            : createDepthBiasedLineMaterial(materialOptions, this.edgeDepthBias);
          material.resolution.set(width, height);
          const line = new LineSegments2(geometry, material);
          line.userData.isEdgeLine = true;
          line.userData.isBodyOutline = true;
          line.userData.isBodySilhouette = isSilhouette;
          line.userData.bodyIndex = bodyIndex;
          line.userData.isSelectionHighlight = isSelected;
          if (isSelected) line.layers.set(1);
          line.renderOrder = depthTested && !isSelected ? 0 : 2;
          line.frustumCulled = false;
          this.lines.push(line);
        }
      }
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
        const triangle = { point, normal, face, index: i };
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

  private chainEdges(vertices: THREE.Vector3[], edges: Edge[], visibility?: OutlineVisibility): { positions: number[]; distances: number[] } {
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
    const visited = new Uint8Array(edges.length);
    const walk = (start: number, first: number) => {
      let vertex = start;
      let current = first;
      let distance = 0;
      while (!visited[current]) {
        visited[current] = 1;
        const edge = edges[current];
        const next = edge.a === vertex ? edge.b : edge.a;
        const a = vertices[vertex];
        const b = vertices[next];
        const end = distance + a.distanceTo(b);
        for (const [startFraction, endFraction] of visibility?.visibleIntervals(a, b, edge.triangles) ?? [[0, 1]]) {
          const start = a.clone().lerp(b, startFraction);
          const finish = a.clone().lerp(b, endFraction);
          positions.push(start.x, start.y, start.z, finish.x, finish.y, finish.z);
          distances.push(distance + (end - distance) * startFraction, distance + (end - distance) * endFraction);
        }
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
    return { positions, distances };
  }
}
