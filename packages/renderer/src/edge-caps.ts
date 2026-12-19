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

function groupEdgeEndpoints<T extends Edge>(edges: Iterable<T>): Endpoint<T>[][] {
  const vertices = new Map<string, Endpoint<T>[]>();
  for (const edge of edges) {
    const p = edge.positions;
    if (p.length < 6) continue;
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
  return [...vertices.values()];
}

function isRoundCap<T extends Edge>(group: Endpoint<T>[], endpoint: Endpoint<T>): boolean {
  if (group.length === 2) {
    const other = group.find((candidate) => candidate !== endpoint)!;
    return other.edge === endpoint.edge ||
      endpoint.direction.dot(other.direction) < -0.9999;
  }
  return group.length > 2 && group.some((other) =>
      other !== endpoint && endpoint.direction.lengthSq() > 0 &&
      endpoint.direction.dot(other.direction) < -0.9999);
}

export function classifyEdgeCaps<T extends Edge>(edges: Iterable<T>): Map<T, [boolean, boolean]> {
  const caps = new Map<T, [boolean, boolean]>();
  const groups = groupEdgeEndpoints(edges);
  for (const group of groups) {
    for (const endpoint of group) caps.set(endpoint.edge, [false, false]);
  }
  for (const group of groups) {
    for (const endpoint of group) {
      caps.get(endpoint.edge)![endpoint.end] = isRoundCap(group, endpoint);
    }
  }
  return caps;
}

export function classifyEdgeCapDirections<T extends Edge>(
  edges: Iterable<T>,
): Map<T, [number[] | undefined, number[] | undefined]> {
  const directions = new Map<T, [number[] | undefined, number[] | undefined]>();
  const groups = groupEdgeEndpoints(edges);
  for (const group of groups) {
    for (const endpoint of group) directions.set(endpoint.edge, [undefined, undefined]);
  }
  for (const group of groups) {
    for (const endpoint of group) {
      if (isRoundCap(group, endpoint)) continue;
      const candidates = group.filter((other) =>
        other.edge !== endpoint.edge && other.direction.lengthSq() > 0);
      const continuations = candidates.filter((candidate) =>
        group.some((other) =>
          other !== candidate && other.edge !== endpoint.edge &&
          candidate.direction.dot(other.direction) < -0.9999));
      const intersectingEdges = continuations.length ? continuations : candidates;
      intersectingEdges.sort((a, b) =>
        Math.abs(endpoint.direction.dot(a.direction)) -
        Math.abs(endpoint.direction.dot(b.direction)));
      const intersectingEdge = intersectingEdges[0];
      if (intersectingEdge) {
        directions.get(endpoint.edge)![endpoint.end] = intersectingEdge.direction.toArray();
      }
    }
  }
  return directions;
}

export function createCappedEdgeGeometry(
  positions: number[], caps: number[], capDirections: number[] = [],
): LineSegmentsGeometry {
  const geometry = new LineSegmentsGeometry().setPositions(positions);
  geometry.setAttribute("instanceCaps", new THREE.InstancedBufferAttribute(new Float32Array(caps), 2));
  const directions = capDirections.length
    ? capDirections
    : new Array(positions.length).fill(0);
  geometry.setAttribute(
    "instanceCapStart",
    new THREE.InstancedBufferAttribute(
      new Float32Array(directions.filter((_, index) => index % 6 < 3)),
      3,
    ),
  );
  geometry.setAttribute(
    "instanceCapEnd",
    new THREE.InstancedBufferAttribute(
      new Float32Array(directions.filter((_, index) => index % 6 >= 3)),
      3,
    ),
  );
  return geometry;
}

export function appendEdgeCaps(
  caps: number[],
  pointCount: number,
  ends: [boolean, boolean],
  capDirections: [number[] | undefined, number[] | undefined] = [undefined, undefined],
): void {
  for (let segment = 0; segment < pointCount - 1; segment++) {
    const start = segment === 0;
    const end = segment === pointCount - 2;
    caps.push(
      start ? Number(ends[0] || capDirections[0] !== undefined) : 1,
      end ? Number(ends[1] || capDirections[1] !== undefined) : 1,
    );
  }
}

export function appendEdgeCapDirections(
  directions: number[],
  pointCount: number,
  capDirections: [number[] | undefined, number[] | undefined],
): void {
  for (let segment = 0; segment < pointCount - 1; segment++) {
    directions.push(
      ...(segment === 0 ? capDirections[0] ?? [0, 0, 0] : [0, 0, 0]),
      ...(segment === pointCount - 2 ? capDirections[1] ?? [0, 0, 0] : [0, 0, 0]),
    );
  }
}

export function enableEdgeCaps(material: LineMaterial): void {
  material.vertexShader = material.vertexShader
    .replace(
      "uniform vec2 resolution;",
      `uniform vec2 resolution;
      attribute vec2 instanceCaps;
      attribute vec3 instanceCapStart;
      attribute vec3 instanceCapEnd;
      varying vec2 vLineDirection;
      varying float vLineLength;
      varying float vLinePosition;
      varying vec3 vCapStartDirection;
      varying vec3 vCapEndDirection;`,
    )
    .replace(
      "dir = normalize( dir );",
      `dir = normalize( dir );
      vLineDirection = dir;
      vCapStartDirection = vec3( 0.0 );
      vCapEndDirection = vec3( 0.0 );
      if ( dot( instanceCapStart, instanceCapStart ) > 0.0 ) {
        vec4 viewDirection = modelViewMatrix * vec4( instanceCapStart, 0.0 );
        vec4 clipDirection = projectionMatrix * viewDirection;
        vec2 screenDirection =
          ( clipDirection.xy * clipStart.w - clipStart.xy * clipDirection.w ) /
          ( clipStart.w * clipStart.w );
        screenDirection.x *= aspect;
        float screenDirectionLength = length( screenDirection );
        if ( screenDirectionLength > 1e-8 ) {
          vCapStartDirection = vec3( screenDirection / screenDirectionLength, 1.0 );
        }
      }
      if ( dot( instanceCapEnd, instanceCapEnd ) > 0.0 ) {
        vec4 viewDirection = modelViewMatrix * vec4( instanceCapEnd, 0.0 );
        vec4 clipDirection = projectionMatrix * viewDirection;
        vec2 screenDirection =
          ( clipDirection.xy * clipEnd.w - clipEnd.xy * clipDirection.w ) /
          ( clipEnd.w * clipEnd.w );
        screenDirection.x *= aspect;
        float screenDirectionLength = length( screenDirection );
        if ( screenDirectionLength > 1e-8 ) {
          vCapEndDirection = vec3( screenDirection / screenDirectionLength, 1.0 );
        }
      }
      float capStartExtension = 1.0;
      float capEndExtension = 1.0;
      vec2 lineSide = vec2( vLineDirection.y, -vLineDirection.x );
      if ( vCapStartDirection.z > 0.5 ) {
        vec2 capNormal = vec2( -vCapStartDirection.y, vCapStartDirection.x );
        capStartExtension = min( 32.0, max( 1.0,
          abs( dot( capNormal, lineSide ) ) /
          max( abs( dot( capNormal, vLineDirection ) ), 1e-5 ) ) );
      }
      if ( vCapEndDirection.z > 0.5 ) {
        vec2 capNormal = vec2( -vCapEndDirection.y, vCapEndDirection.x );
        capEndExtension = min( 32.0, max( 1.0,
          abs( dot( capNormal, lineSide ) ) /
          max( abs( dot( capNormal, vLineDirection ) ), 1e-5 ) ) );
      }
      vLineLength = 0.0;
      vLinePosition = 0.0;
      if ( dot( instanceCapStart, instanceCapStart ) > 0.0 ||
           dot( instanceCapEnd, instanceCapEnd ) > 0.0 ) {
        vLineLength = length( ( ndcEnd.xy - ndcStart.xy ) * vec2( aspect, 1.0 ) ) *
          resolution.y / max( linewidth, 1e-8 );
        vLinePosition = position.y < 0.0 ? -capStartExtension :
          ( position.y > 1.0 ? vLineLength + capEndExtension : position.y * vLineLength );
      }`,
    )
    .replace("offset += - dir;", "offset += - dir * instanceCaps.x * capStartExtension;")
    .replace("offset += dir;", "offset += dir * instanceCaps.y * capEndExtension;");
  material.fragmentShader = material.fragmentShader
    .replace(
      "varying float vLineDistance;",
      `varying float vLineDistance;
      varying vec2 vLineDirection;
      varying float vLineLength;
      varying float vLinePosition;
      varying vec3 vCapStartDirection;
      varying vec3 vCapEndDirection;`,
    )
    .replace(
      "#include <clipping_planes_fragment>",
      `#include <clipping_planes_fragment>
      vec2 lineSide = vec2( vLineDirection.y, -vLineDirection.x );
      if ( vCapStartDirection.z > 0.5 ) {
        vec2 capNormal = vec2( -vCapStartDirection.y, vCapStartDirection.x );
        float inside = dot( vLineDirection, capNormal );
        vec2 fromStart = vUv.x * lineSide + vLinePosition * vLineDirection;
        if ( abs( inside ) > 1e-5 && dot( fromStart, capNormal ) * inside < 0.0 ) discard;
      }
      if ( vCapEndDirection.z > 0.5 ) {
        vec2 capNormal = vec2( -vCapEndDirection.y, vCapEndDirection.x );
        float inside = dot( -vLineDirection, capNormal );
        vec2 fromEnd = vUv.x * lineSide + ( vLinePosition - vLineLength ) * vLineDirection;
        if ( abs( inside ) > 1e-5 && dot( fromEnd, capNormal ) * inside < 0.0 ) discard;
      }
      bool angledEndCap =
        ( vUv.y < -1.0 && vCapStartDirection.z > 0.5 ) ||
        ( vUv.y > 1.0 && vCapEndDirection.z > 0.5 );`,
    )
    .replaceAll("if ( abs( vUv.y ) > 1.0 ) {", "if ( abs( vUv.y ) > 1.0 && !angledEndCap ) {");
}
