import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

interface Edge {
  positions: Float32Array;
  bodyIndex: number;
  vertexIndices?: [number, number];
  endpointTangents?: [[number, number, number], [number, number, number]];
}

type Endpoint<T extends Edge> = { edge: T; end: 0 | 1; direction: THREE.Vector3 };

export function classifyEdgeCaps<T extends Edge>(edges: Iterable<T>): Map<T, [boolean, boolean]> {
  const caps = new Map<T, [boolean, boolean]>();
  const vertices = new Map<string, Endpoint<T>[]>();
  for (const edge of edges) {
    const p = edge.positions;
    if (p.length < 6) continue;
    caps.set(edge, [false, false]);
    for (const end of [0, 1] as const) {
      const offset = end === 0 ? 0 : p.length - 3;
      const adjacent = end === 0 ? 3 : p.length - 6;
      const key = edge.vertexIndices
        ? `v:${edge.vertexIndices[end]}`
        : `p:${edge.bodyIndex}:${p[offset]},${p[offset + 1]},${p[offset + 2]}`;
      const direction = edge.endpointTangents ? new THREE.Vector3(...edge.endpointTangents[end]) : new THREE.Vector3(
        p[adjacent] - p[offset], p[adjacent + 1] - p[offset + 1], p[adjacent + 2] - p[offset + 2],
      );
      direction.normalize();
      const group = vertices.get(key) ?? [];
      group.push({ edge, end, direction });
      vertices.set(key, group);
    }
  }
  for (const group of vertices.values()) {
    for (const endpoint of group) {
      caps.get(endpoint.edge)![endpoint.end] = group.length === 2 ||
        (group.length > 2 && group.some((other) =>
          other !== endpoint && endpoint.direction.lengthSq() > 0 &&
          endpoint.direction.dot(other.direction) < -0.9999));
    }
  }
  return caps;
}

export function createCappedEdgeGeometry(
  positions: number[], caps: number[],
): LineSegmentsGeometry {
  const geometry = new LineSegmentsGeometry().setPositions(positions);
  geometry.setAttribute("instanceCaps", new THREE.InstancedBufferAttribute(new Float32Array(caps), 2));
  return geometry;
}

export function appendEdgeCaps(caps: number[], pointCount: number, ends: [boolean, boolean]): void {
  for (let segment = 0; segment < pointCount - 1; segment++) {
    caps.push(segment === 0 ? Number(ends[0]) : 1, segment === pointCount - 2 ? Number(ends[1]) : 1);
  }
}

export function enableEdgeCaps(material: LineMaterial): void {
  material.vertexShader = material.vertexShader
    .replace("attribute vec3 instanceStart;", "attribute vec2 instanceCaps;\n\t\tattribute vec3 instanceStart;")
    .replace("offset += - dir;", "offset += - dir * instanceCaps.x;")
    .replace("offset += dir;", "offset += dir * instanceCaps.y;");
}
