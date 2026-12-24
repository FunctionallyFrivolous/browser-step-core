import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TrackballControls } from "three/addons/controls/TrackballControls.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import {
  createDepthBiasedLineMaterial,
  DEFAULT_EDGE_DEPTH_BIAS,
  DEFAULT_OUTLINE_DEPTH_BIAS,
  type EdgeDepthBiasUniform,
} from "./edge-depth-bias.ts";
import { BodySilhouettePass, type BodyOutlineStyle } from "./body-silhouette.ts";
import { BodyOutlineLines } from "./body-outline-lines.ts";
import { OutlineVisibility, type OutlineTriangle } from "./outline-visibility.ts";
import { classifyEdgeVisibility, type EdgeVisibilityRequest, type EdgeVisibilityResult } from "./edge-visibility.ts";
import { EdgeVisibilityWorker } from "./edge-visibility-scheduler.ts";
import { capturePng, pngOutlineScale } from "./png.ts";
import type { CameraProjection, StyleState, ViewState } from "@browser-step/core";

export { DEFAULT_EDGE_DEPTH_BIAS, DEFAULT_OUTLINE_DEPTH_BIAS } from "./edge-depth-bias.ts";

export interface TriangleMesh {
  positions: Float32Array;
  indices: Uint32Array;
  faceIndex: number;
  bodyIndex?: number;
  edges?: EdgePolyline[];
}

export interface EdgePolyline {
  edgeIndex: number;
  positions: Float32Array;
}

export type { CameraProjection } from "@browser-step/core";
export type ShadingMode = "flat" | "original";
export type OrbitMode = "constrained" | "free";
export type SelectionScope = "face" | "object" | "edge";
export type EdgeVisibilityStyle = "both" | "visible" | "hidden";

interface EdgeLineStyle {
  color: number;
  thickness: number;
  dashSize: number;
}

type CameraControls = OrbitControls<THREE.Camera> | TrackballControls;

export function createCameraControls(
  camera: THREE.Camera,
  domElement: HTMLElement | null,
  mode: OrbitMode,
  onGestureStart: () => void = () => {},
  onGestureEnd: () => void = () => {},
): CameraControls {
  if (mode === "free") {
    camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
    const controls = new TrackballControls(camera, domElement);
    controls.staticMoving = true;
    controls.addEventListener("start", onGestureStart);
    controls.addEventListener("end", onGestureEnd);
    return controls;
  }

  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = false;
  controls.addEventListener("start", onGestureStart);
  controls.addEventListener("end", onGestureEnd);
  return controls;
}

export interface PickedFace {
  faceIndex: number;
  bodyIndex: number;
}

export interface PickedEdge extends PickedFace {
  edgeIndex: number;
}

interface TopologicalEdge {
  edgeIndex: number;
  positions: Float32Array;
  faceIndices: number[];
  bodyIndex: number;
  incidentTriangles: OutlineTriangle[];
}

export function getCameraViewState(
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  target: THREE.Vector3,
): ViewState {
  const verticalSpan = camera instanceof THREE.OrthographicCamera
    ? (camera.top - camera.bottom) / camera.zoom
    : 2 * camera.position.distanceTo(target) *
      Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2);
  return {
    projection: camera instanceof THREE.OrthographicCamera ? "orthographic" : "perspective",
    position: camera.position.toArray(),
    target: target.toArray(),
    up: camera.up.toArray(),
    verticalSpan,
    near: camera.near,
    far: camera.far,
  };
}

export function alignViewToNormal(
  state: ViewState,
  normal: readonly [number, number, number],
): ViewState {
  const direction = new THREE.Vector3().fromArray(normal);
  if (!normal.every(Number.isFinite) || direction.lengthSq() < 1e-20) {
    throw new Error("Invalid plane normal.");
  }
  direction.normalize();
  const offset = new THREE.Vector3().fromArray(state.position)
    .sub(new THREE.Vector3().fromArray(state.target));
  if (direction.dot(offset) < 0) direction.negate();

  const up = new THREE.Vector3().fromArray(state.up ?? [0, 1, 0]);
  up.addScaledVector(direction, -up.dot(direction));
  if (up.lengthSq() < 1e-12) {
    const fallback = Math.abs(direction.y) < 0.9
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(1, 0, 0);
    up.copy(fallback).addScaledVector(direction, -fallback.dot(direction));
  }
  up.normalize();

  return {
    ...state,
    position: new THREE.Vector3().fromArray(state.target)
      .addScaledVector(direction, offset.length()).toArray(),
    target: [...state.target],
    up: up.toArray(),
  };
}

export function createCameraFromViewState(
  state: ViewState,
  aspect: number,
): THREE.PerspectiveCamera | THREE.OrthographicCamera {
  const distance = new THREE.Vector3().fromArray(state.position)
    .distanceTo(new THREE.Vector3().fromArray(state.target));
  const camera = state.projection === "perspective"
    ? new THREE.PerspectiveCamera(
      THREE.MathUtils.radToDeg(2 * Math.atan(state.verticalSpan / (2 * distance))),
      aspect,
      state.near,
      state.far,
    )
    : new THREE.OrthographicCamera(
      -state.verticalSpan * aspect / 2,
      state.verticalSpan * aspect / 2,
      state.verticalSpan / 2,
      -state.verticalSpan / 2,
      state.near,
      state.far,
    );
  camera.position.fromArray(state.position);
  camera.up.fromArray(state.up ?? [0, 1, 0]);
  camera.lookAt(...state.target);
  camera.updateProjectionMatrix();
  return camera;
}

export function switchCameraProjection(
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  target: THREE.Vector3,
  projection: CameraProjection,
  aspect: number,
): THREE.PerspectiveCamera | THREE.OrthographicCamera {
  const state = getCameraViewState(camera, target);
  if (state.projection === projection) return camera;
  if (projection === "perspective") {
    const direction = camera.position.clone().sub(target).normalize();
    const distance = camera.position.distanceTo(target);
    const perspectiveDistance =
      state.verticalSpan / (2 * Math.tan(THREE.MathUtils.degToRad(45) / 2));
    const distanceChange = perspectiveDistance - distance;
    state.position = target.clone().add(direction.multiplyScalar(perspectiveDistance)).toArray();
    state.near = Math.max(0.001, state.near + distanceChange);
    state.far = Math.max(state.near + 0.001, state.far + distanceChange);
  }
  state.projection = projection;
  return createCameraFromViewState(state, aspect);
}

export class PointerGestureTracker {
  private readonly pointerStarts = new Map<
    number,
    { x: number; y: number }
  >();
  private dragged = false;

  start(pointerId: number, x: number, y: number): void {
    if (this.pointerStarts.size === 0) this.dragged = false;
    this.pointerStarts.set(pointerId, { x, y });
  }

  move(pointerId: number, x: number, y: number): void {
    const start = this.pointerStarts.get(pointerId);
    if (!start) return;

    const deltaX = x - start.x;
    const deltaY = y - start.y;
    if (deltaX * deltaX + deltaY * deltaY > 5 ** 2) {
      this.dragged = true;
    }
  }

  end(pointerId: number, x: number, y: number): void {
    this.move(pointerId, x, y);
    this.pointerStarts.delete(pointerId);
  }

  consumeDrag(): boolean {
    const dragged = this.dragged;
    this.dragged = false;
    return dragged;
  }
}

const FACE_COLOR = 0x9caec2;
const SELECTED_FACE_COLOR = 0xffc7c7;
const EDGE_COLOR = 0x000000;
const SELECTED_EDGE_COLOR = 0xff0000;
const DEFAULT_FACE_OPACITY = 0.5;
const SELECTION_HIGHLIGHT_LAYER = 1;
const EDGE_SELECTION_HIGHLIGHT_LAYER = 2;

export function fitCameraToBounds(
  camera: THREE.PerspectiveCamera,
  bounds: THREE.Box3,
  target: THREE.Vector3,
): void {
  if (bounds.isEmpty()) return;

  const center = bounds.getCenter(new THREE.Vector3());
  const radius = Math.max(bounds.getBoundingSphere(new THREE.Sphere()).radius, 0.01);
  const direction = camera.position.clone().sub(target);
  if (direction.lengthSq() === 0) direction.set(1.8, 1.8, 2.4);
  direction.normalize();
  const verticalFov = THREE.MathUtils.degToRad(camera.fov);
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
  const halfFov = Math.min(verticalFov, horizontalFov) / 2;
  const distance = (radius * 1.15) / Math.sin(halfFov);

  target.copy(center);
  camera.position.copy(center).add(direction.multiplyScalar(distance));
  camera.near = Math.max(radius / 1000, 0.001);
  camera.far = radius * 100;
  camera.lookAt(center);
  camera.updateProjectionMatrix();
}

export function fitOrthographicCameraToBounds(
  camera: THREE.OrthographicCamera,
  bounds: THREE.Box3,
  target: THREE.Vector3,
  aspect: number,
): void {
  if (bounds.isEmpty()) return;

  const center = bounds.getCenter(new THREE.Vector3());
  const radius = Math.max(bounds.getBoundingSphere(new THREE.Sphere()).radius, 0.01);
  const direction = camera.position.clone().sub(target);
  if (direction.lengthSq() === 0) direction.set(1.8, 1.8, 2.4);
  direction.normalize();

  const verticalSpan = (radius * 2.3) / Math.min(aspect, 1);
  camera.left = -(verticalSpan * aspect) / 2;
  camera.right = (verticalSpan * aspect) / 2;
  camera.top = verticalSpan / 2;
  camera.bottom = -verticalSpan / 2;
  camera.zoom = 1;
  target.copy(center);
  camera.position.copy(center).add(direction.multiplyScalar(radius * 3));
  camera.near = Math.max(radius / 1000, 0.001);
  camera.far = radius * 100;
  camera.lookAt(center);
  camera.updateProjectionMatrix();
}

export function createFaceGeometry(mesh: TriangleMesh): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

interface BoundaryEdge {
  start: number;
  end: number;
  faceIndex: number;
  normal: THREE.Vector3;
}

function createFaceBoundaryEdges(mesh: TriangleMesh): BoundaryEdge[] {
  const edges = new Map<string, { start: number; end: number; count: number }>();
  const normals = new Map<string, THREE.Vector3>();

  const addEdge = (start: number, end: number, normal: THREE.Vector3) => {
    const key = `${Math.min(start, end)}:${Math.max(start, end)}`;
    const edge = edges.get(key);
    if (edge) {
      edge.count += 1;
    } else {
      edges.set(key, { start, end, count: 1 });
      normals.set(key, normal);
    }
  };

  for (let index = 0; index < mesh.indices.length; index += 3) {
    const first = mesh.indices[index];
    const second = mesh.indices[index + 1];
    const third = mesh.indices[index + 2];
    const firstOffset = first * 3;
    const secondOffset = second * 3;
    const thirdOffset = third * 3;
    const normal = new THREE.Vector3(
      mesh.positions[secondOffset] - mesh.positions[firstOffset],
      mesh.positions[secondOffset + 1] - mesh.positions[firstOffset + 1],
      mesh.positions[secondOffset + 2] - mesh.positions[firstOffset + 2],
    ).cross(
      new THREE.Vector3(
        mesh.positions[thirdOffset] - mesh.positions[firstOffset],
        mesh.positions[thirdOffset + 1] - mesh.positions[firstOffset + 1],
        mesh.positions[thirdOffset + 2] - mesh.positions[firstOffset + 2],
      ),
    ).normalize();
    addEdge(first, second, normal);
    addEdge(second, third, normal);
    addEdge(third, first, normal);
  }

  return [...edges.entries()]
    .filter(([, edge]) => edge.count === 1)
    .map(([key, edge]) => ({
      ...edge,
      faceIndex: mesh.faceIndex,
      normal: normals.get(key)!,
    }));
}

function getBoundaryEdgeKey(
  mesh: TriangleMesh,
  edge: Pick<BoundaryEdge, "start" | "end">,
): string {
  const coordinates = [edge.start, edge.end].map((vertex) => {
    const offset = vertex * 3;
    return [
      mesh.positions[offset],
      mesh.positions[offset + 1],
      mesh.positions[offset + 2],
    ]
      .map((coordinate) => Math.round(coordinate * 100_000))
      .join(",");
  });
  coordinates.sort();
  return coordinates.join(":");
}

function findSmoothBoundaryEdges(meshes: TriangleMesh[]): Set<string> {
  const edgesByKey = new Map<string, BoundaryEdge[]>();
  meshes.forEach((mesh) => {
    for (const edge of createFaceBoundaryEdges(mesh)) {
      const key = getBoundaryEdgeKey(mesh, edge);
      const edges = edgesByKey.get(key) ?? [];
      edges.push(edge);
      edgesByKey.set(key, edges);
    }
  });

  const smoothEdges = new Set<string>();
  const tangentThreshold = Math.cos(THREE.MathUtils.degToRad(30));
  for (const [key, edges] of edgesByKey) {
    if (
      edges.some((edge, index) =>
        edges.slice(index + 1).some(
          (other) =>
            edge.faceIndex !== other.faceIndex &&
            Math.abs(edge.normal.dot(other.normal)) >= tangentThreshold,
        ),
      )
    ) {
      smoothEdges.add(key);
    }
  }

  return smoothEdges;
}

function createFaceBoundaryGeometries(
  mesh: TriangleMesh,
  smoothEdges: Set<string>,
): Map<boolean, LineSegmentsGeometry> {
  const positionsBySmoothness = new Map<boolean, number[]>([
    [false, []],
    [true, []],
  ]);
  for (const edge of createFaceBoundaryEdges(mesh)) {
    const isSmooth = smoothEdges.has(getBoundaryEdgeKey(mesh, edge));
    const positions = positionsBySmoothness.get(isSmooth)!;
    for (const vertex of [edge.start, edge.end]) {
      const offset = vertex * 3;
      positions.push(
        mesh.positions[offset],
        mesh.positions[offset + 1],
        mesh.positions[offset + 2],
      );
    }
  }

  const geometries = new Map<boolean, LineSegmentsGeometry>();
  for (const [isSmooth, positions] of positionsBySmoothness) {
    if (positions.length === 0) continue;
    geometries.set(
      isSmooth,
      new LineSegmentsGeometry().setPositions(positions),
    );
  }
  return geometries;
}

function getTopologicalEdges(meshes: TriangleMesh[]): Map<number, TopologicalEdge> {
  const edges = new Map<number, TopologicalEdge>();
  for (const mesh of meshes) {
    for (const edge of mesh.edges ?? []) {
      const existing = edges.get(edge.edgeIndex);
      if (existing) {
        if (!existing.faceIndices.includes(mesh.faceIndex)) {
          existing.faceIndices.push(mesh.faceIndex);
        }
      } else {
        edges.set(edge.edgeIndex, {
          edgeIndex: edge.edgeIndex,
          positions: edge.positions,
          faceIndices: [mesh.faceIndex],
          bodyIndex: mesh.bodyIndex ?? mesh.faceIndex,
          incidentTriangles: [],
        });
      }
    }
  }
  return edges;
}

function createLineSegmentsFromPolyline(positions: Float32Array): number[] {
  const segments: number[] = [];
  for (let index = 0; index + 3 < positions.length; index += 3) {
    segments.push(
      positions[index],
      positions[index + 1],
      positions[index + 2],
      positions[index + 3],
      positions[index + 4],
      positions[index + 5],
    );
  }
  return segments;
}

function setEdgeLinePositions(
  line: LineSegments2,
  positions: number[],
  distances?: number[],
): void {
  const geometry = new LineSegmentsGeometry().setPositions(positions);
  if (distances) {
    const distanceBuffer = new THREE.InstancedInterleavedBuffer(
      new Float32Array(distances),
      2,
      1,
    );
    geometry.setAttribute(
      "instanceDistanceStart",
      new THREE.InterleavedBufferAttribute(distanceBuffer, 1, 0),
    );
    geometry.setAttribute(
      "instanceDistanceEnd",
      new THREE.InterleavedBufferAttribute(distanceBuffer, 1, 1),
    );
  }
  const previous = line.geometry;
  line.geometry = geometry;
  if (!distances && (line.material as LineMaterial).dashed) {
    line.computeLineDistances();
  }
  previous.dispose();
}

function getTopologicalEdgeKeys(edge: Pick<TopologicalEdge, "positions">): string[] {
  const keys: string[] = [];
  for (let offset = 0; offset + 5 < edge.positions.length; offset += 3) {
    const coordinates = [offset, offset + 3].map((pointOffset) =>
      [
        edge.positions[pointOffset],
        edge.positions[pointOffset + 1],
        edge.positions[pointOffset + 2],
      ].map((coordinate) => Math.round(coordinate * 100_000)).join(","),
    );
    coordinates.sort();
    keys.push(coordinates.join(":"));
  }
  return keys;
}

function addTopologicalEdgeIncidentTriangles(
  mesh: TriangleMesh,
  face: THREE.Mesh,
  edges: Map<number, TopologicalEdge>,
): void {
  const triangles = new Map<string, number[]>();
  const addTriangleEdge = (start: number, end: number, index: number) => {
    const key = getBoundaryEdgeKey(mesh, { start, end });
    const incident = triangles.get(key) ?? [];
    incident.push(index);
    triangles.set(key, incident);
  };
  for (let index = 0; index + 2 < mesh.indices.length; index += 3) {
    const [first, second, third] = [
      mesh.indices[index], mesh.indices[index + 1], mesh.indices[index + 2],
    ];
    addTriangleEdge(first, second, index);
    addTriangleEdge(second, third, index);
    addTriangleEdge(third, first, index);
  }
  for (const edge of mesh.edges ?? []) {
    const topologicalEdge = edges.get(edge.edgeIndex);
    if (!topologicalEdge) continue;
    for (const key of getTopologicalEdgeKeys(edge)) {
      for (const index of triangles.get(key) ?? []) {
        if (!topologicalEdge.incidentTriangles.some((triangle) =>
          triangle.face === face && triangle.index === index)) {
          topologicalEdge.incidentTriangles.push({ face, index });
        }
      }
    }
  }
}

function updateEdgeVisibility(
  object: THREE.Object3D,
  edgeThickness: number,
  showSmoothEdges: boolean,
): void {
  const isSelectedHighlight = object.userData.isSelectionHighlight === true;
  object.visible =
    object.userData.isBodyHidden !== true &&
    edgeThickness > 0 &&
    (!object.userData.isSmoothEdge || showSmoothEdges) &&
    (!isSelectedHighlight || object.userData.isSelected === true) &&
    object.userData.isStyleEdited !== true;
}

function getSelectionHighlightThickness(edgeThickness: number): number {
  return Math.min(Math.max(1, edgeThickness * 1.5), 3);
}

const DEFAULT_BODY_OUTLINE_STYLE: BodyOutlineStyle = { color: 0x000000, thickness: 0, dashSize: 0 };

function createEdgeLineMaterial(
  style: EdgeLineStyle,
  edgeDepthBias: EdgeDepthBiasUniform,
  hidden = false,
): LineMaterial {
  return createDepthBiasedLineMaterial({
    color: style.color,
    linewidth: style.thickness,
    transparent: false,
    depthTest: true,
    depthWrite: !hidden,
    depthFunc: hidden ? THREE.GreaterDepth : THREE.LessEqualDepth,
    dashed: style.dashSize > 0,
    dashSize: style.dashSize,
    gapSize: style.dashSize,
  }, edgeDepthBias, true);
}

export function createGeometryGroup(
  meshes: TriangleMesh[],
  shadingMode: ShadingMode | number = "flat",
  opacity = DEFAULT_FACE_OPACITY,
  edgeThickness = 1,
  showSmoothEdges = true,
  edgeDepthBias = { value: DEFAULT_EDGE_DEPTH_BIAS },
): THREE.Group {
  const group = new THREE.Group();
  const outlines = new Map<number, BodyOutlineStyle>();
  const silhouettes = new Map<number, BodyOutlineStyle>();
  const clampedEdgeThickness = Math.max(
    Number.isFinite(edgeThickness) ? edgeThickness : 0,
    0,
  );
  const defaultEdgeStyle: EdgeLineStyle = {
    color: EDGE_COLOR,
    thickness: clampedEdgeThickness,
    dashSize: 0,
  };
  const smoothEdges = findSmoothBoundaryEdges(meshes);
  const topologicalEdges = getTopologicalEdges(meshes);
  const hasTopologicalEdgeGeometry = [...topologicalEdges.values()].some(
    (edge) => edge.positions.length >= 6,
  );

  for (const mesh of meshes) {
    const bodyIndex = mesh.bodyIndex ?? mesh.faceIndex;
    if (!outlines.has(bodyIndex)) {
      outlines.set(bodyIndex, { ...DEFAULT_BODY_OUTLINE_STYLE });
      silhouettes.set(bodyIndex, { ...DEFAULT_BODY_OUTLINE_STYLE, thickness: clampedEdgeThickness });
    }

    const material = createFaceMaterial(shadingMode, FACE_COLOR, opacity);
    const object = new THREE.Mesh(createFaceGeometry(mesh), material);
    object.userData.faceIndex = mesh.faceIndex;
    object.userData.bodyIndex = bodyIndex;
    object.renderOrder = 1;
    group.add(object);
    addTopologicalEdgeIncidentTriangles(mesh, object, topologicalEdges);

    for (const [isSmooth, geometry] of createFaceBoundaryGeometries(
      mesh,
      smoothEdges,
    )) {
      if (!hasTopologicalEdgeGeometry) {
        const boundary = new LineSegments2(
          geometry,
          createEdgeLineMaterial(defaultEdgeStyle, edgeDepthBias),
        );
        boundary.userData.isEdgeLine = true;
        boundary.userData.faceIndex = mesh.faceIndex;
        boundary.userData.bodyIndex = bodyIndex;
        boundary.userData.isSmoothEdge = isSmooth;
        boundary.userData.hiddenStyle = { ...defaultEdgeStyle };
        boundary.renderOrder = 0;
        updateEdgeVisibility(boundary, clampedEdgeThickness, showSmoothEdges);
        group.add(boundary);
      }

      const highlight = new LineSegments2(
        geometry,
        new LineMaterial({
          color: SELECTED_EDGE_COLOR,
          linewidth: clampedEdgeThickness*1.5,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
      highlight.userData.isEdgeLine = true;
      highlight.userData.faceIndex = mesh.faceIndex;
      highlight.userData.bodyIndex = bodyIndex;
      highlight.userData.isSmoothEdge = isSmooth;
      highlight.userData.isSelectionHighlight = true;
      highlight.userData.isSelected = false;
      highlight.layers.set(SELECTION_HIGHLIGHT_LAYER);
      highlight.renderOrder = 2;
      updateEdgeVisibility(highlight, clampedEdgeThickness*1.5, showSmoothEdges);
      group.add(highlight);
    }
  }

  if (hasTopologicalEdgeGeometry) {
    for (const edge of topologicalEdges.values()) {
      if (edge.positions.length < 6) continue;
      const line = new LineSegments2(
        new LineSegmentsGeometry().setPositions(
          createLineSegmentsFromPolyline(edge.positions),
        ),
        createEdgeLineMaterial(defaultEdgeStyle, edgeDepthBias),
      );
      line.userData.isEdgeLine = true;
      line.userData.isTopologicalEdgeLine = true;
      line.userData.edgeIndices = [edge.edgeIndex];
      line.userData.edgeIndex = edge.edgeIndex;
      line.userData.edgePolylinePositions = edge.positions;
      line.userData.faceIndices = edge.faceIndices;
      line.userData.bodyIndex = edge.bodyIndex;
      line.userData.isSmoothEdge = getTopologicalEdgeKeys(edge)
        .some((key) => smoothEdges.has(key));
      line.userData.hiddenStyle = { ...defaultEdgeStyle };
      line.renderOrder = 0;
      updateEdgeVisibility(line, clampedEdgeThickness, showSmoothEdges);
      group.add(line);
    }
  }

  group.userData.edgeThickness = clampedEdgeThickness;
  group.userData.showSmoothEdges = showSmoothEdges;
  group.userData.faceColor = FACE_COLOR;
  group.userData.topologicalEdges = topologicalEdges;
  group.userData.edgeThicknessOverrides = new Map<number, number>();
  group.userData.edgeDepthBias = edgeDepthBias;
  group.userData.selectedEdgeIndices = new Set<number>();
  group.userData.edgeLineResolution = { width: 1, height: 1 };
  group.userData.bodyOutlines = outlines;
  group.userData.bodySilhouettes = silhouettes;
  return group;
}

function createFaceMaterial(
  shadingMode: ShadingMode | number,
  color: number,
  opacity: number,
): THREE.MeshBasicMaterial | THREE.MeshStandardMaterial {
  const intensity = getShadingIntensity(shadingMode);
  const material = intensity === 0
    ? new THREE.MeshBasicMaterial({
      color,
      side: THREE.DoubleSide,
      transparent: opacity < 1,
      opacity,
      depthTest: true,
      depthWrite: opacity >= 1,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    })
    : new THREE.MeshStandardMaterial({
      color,
      metalness: 0.1,
      roughness: 0.65,
      side: THREE.DoubleSide,
      transparent: opacity < 1,
      opacity,
      depthTest: true,
      depthWrite: opacity >= 1,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
  material.userData.shadingIntensity = intensity;
  // Writing logarithmic gl_FragDepth bypasses the hardware polygon offset.
  material.onBeforeCompile = (shader) => {
    if (intensity > 0 && intensity < 1) {
      shader.uniforms.shadingIntensity = { value: intensity };
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "uniform float shadingIntensity;\nvoid main() {")
        .replace(
          "#include <opaque_fragment>",
          "outgoingLight = mix(diffuseColor.rgb, outgoingLight, shadingIntensity);\n#include <opaque_fragment>",
        );
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <logdepthbuf_fragment>",
      `#include <logdepthbuf_fragment>
      #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
        if (vIsPerspective > 0.5) {
          float logDepth = log2(vFragDepth) * logDepthBufFC * 0.5;
          gl_FragDepth += max(abs(dFdx(logDepth)), abs(dFdy(logDepth))) + 1.0 / 16777215.0;
        }
      #endif`,
    );
  };
  material.customProgramCacheKey = () => intensity > 0 && intensity < 1
    ? "intermediate-shading"
    : "endpoint-shading";
  return material;
}

function getShadingIntensity(shading: ShadingMode | number): number {
  if (shading === "flat") return 0;
  if (shading === "original") return 1;
  return THREE.MathUtils.clamp(Number.isFinite(shading) ? shading : 0, 0, 1);
}

export interface GeometryAppearance {
  faceColor: number | undefined;
  edgeThickness: number;
  edgeThicknessOverrides: [number, number][];
  outlines: [number, BodyOutlineStyle][];
  silhouettes: [number, BodyOutlineStyle][];
  faces: {
    id: string;
    color: number;
    baseColor: number;
    selected: boolean;
    opacity: number;
    shading: number;
    faceColor: number | undefined;
    faceOpacity: number | undefined;
    selectionColorApplied: boolean | undefined;
  }[];
  edges: {
    id: string;
    color: number;
    thickness: number;
    dashSize: number;
    hiddenStyle?: EdgeLineStyle;
  }[];
}

export function captureGeometryAppearance(group: THREE.Group): GeometryAppearance {
  const faces: GeometryAppearance["faces"] = [];
  const edges: GeometryAppearance["edges"] = [];
  group.traverse((object) => {
    if (object instanceof LineSegments2 && object.userData.isEdgeLine &&
        !object.userData.isSelectionHighlight && !object.userData.isHiddenStyleLine) {
      const material = object.material as LineMaterial;
      edges.push({
        id: object.uuid,
        color: material.color.getHex(),
        thickness: material.linewidth,
        dashSize: material.dashed ? material.dashSize : 0,
        hiddenStyle: { ...(object.userData.hiddenStyle as EdgeLineStyle ?? getLineMaterialStyle(material)) },
      });
    } else if (object instanceof THREE.Mesh && !object.userData.isEdgeLine && !Array.isArray(object.material) &&
      (object.material instanceof THREE.MeshBasicMaterial || object.material instanceof THREE.MeshStandardMaterial)) {
      faces.push({
        id: object.uuid, color: object.material.color.getHex(), opacity: object.material.opacity,
        baseColor: object.userData.isBodyHidden
          ? object.userData.hiddenFaceColor ?? object.userData.faceColor ?? group.userData.faceColor ?? FACE_COLOR
          : object.userData.isSelected && !object.userData.isSelectionColorApplied
            ? object.userData.faceColor ?? object.userData.selectionBaseFaceColor ?? group.userData.faceColor ?? FACE_COLOR
            : object.material.color.getHex(),
        selected: object.userData.isSelected === true,
        shading: object.material.userData.shadingIntensity ?? 0,
        faceColor: object.userData.faceColor, faceOpacity: object.userData.faceOpacity,
        selectionColorApplied: object.userData.isSelectionColorApplied,
      });
    }
  });
  const copyStyles = (key: string): [number, BodyOutlineStyle][] =>
    [...((group.userData[key] as Map<number, BodyOutlineStyle> | undefined) ?? new Map())]
      .map(([index, value]) => [index, { ...value }]);
  return {
    faceColor: group.userData.faceColor,
    edgeThickness: group.userData.edgeThickness,
    edgeThicknessOverrides: [...group.userData.edgeThicknessOverrides],
    outlines: copyStyles("bodyOutlines"), silhouettes: copyStyles("bodySilhouettes"),
    faces, edges,
  };
}

export function restoreGeometryAppearance(group: THREE.Group, state: GeometryAppearance): void {
  group.userData.faceColor = state.faceColor;
  group.userData.edgeThickness = state.edgeThickness;
  group.userData.edgeThicknessOverrides = new Map(state.edgeThicknessOverrides);
  group.userData.bodyOutlines = new Map(state.outlines.map(([index, value]) => [index, { ...value }]));
  group.userData.bodySilhouettes = new Map(state.silhouettes.map(([index, value]) => [index, { ...value }]));
  const faces = new Map(state.faces.map((face) => [face.id, face]));
  const edges = new Map(state.edges.map((edge) => [edge.id, edge]));
  const restoredEdges: LineSegments2[] = [];
  group.traverse((object) => {
    const face = faces.get(object.uuid);
    if (face && object instanceof THREE.Mesh && !Array.isArray(object.material)) {
      const selected = object.userData.isSelected === true;
      const color = selected === face.selected
        ? face.color
        : selected ? SELECTED_FACE_COLOR : face.baseColor;
      object.material.dispose();
      object.material = createFaceMaterial(face.shading, color, face.opacity);
      object.userData.faceColor = face.faceColor;
      object.userData.faceOpacity = face.faceOpacity;
      object.userData.isSelectionColorApplied = selected === face.selected ? face.selectionColorApplied : false;
      if (selected) object.userData.selectionBaseFaceColor = face.baseColor;
      if (object.userData.isBodyHidden) object.userData.hiddenFaceColor = face.baseColor;
    }
    const edge = edges.get(object.uuid);
    if (edge && object instanceof LineSegments2 && !object.userData.isHiddenStyleLine) {
      const material = object.material as LineMaterial;
      applyLineMaterialStyle(material, {
        color: edge.color,
        thickness: edge.thickness,
        dashSize: edge.dashSize,
      }, object);
      object.userData.hiddenStyle = { ...(edge.hiddenStyle ?? {
        color: edge.color,
        thickness: edge.thickness,
        dashSize: edge.dashSize,
      }) };
      restoredEdges.push(object);
    }
  });
  for (const edge of restoredEdges) syncHiddenStyleLine(group, edge);
  refreshStyleEditedSelectionHighlights(group);
  updateFaceSelectionHighlightThickness(group, state.edgeThickness);
  setGeometryGroupEdgeSelection(group, [...group.userData.selectedEdgeIndices]);
}

function setFaceMaterialOpacity(
  material: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial,
  opacity: number,
): void {
  material.opacity = opacity;
  material.transparent = opacity < 1;
  material.depthWrite = opacity >= 1;
}

export function setGeometryGroupShading(
  group: THREE.Group,
  shadingMode: ShadingMode | number,
  opacity?: number,
  selectedBodyIndices: ReadonlySet<number> = new Set(),
): void {
  group.traverse((object) => {
    if (
      !(object instanceof THREE.Mesh) ||
      object.userData.isEdgeLine ||
      object.userData.isBodyHidden ||
      (selectedBodyIndices.size > 0 && !selectedBodyIndices.has(object.userData.bodyIndex))
    ) return;

    const previousMaterial = object.material;
    if (
      !(previousMaterial instanceof THREE.MeshBasicMaterial) &&
      !(previousMaterial instanceof THREE.MeshStandardMaterial)
    ) {
      return;
    }

    const color = previousMaterial.color.getHex();
    object.material = createFaceMaterial(
      shadingMode,
      color,
      opacity ?? previousMaterial.opacity,
    );
    previousMaterial.dispose();
  });
}

export function setGeometryGroupOpacity(
  group: THREE.Group,
  opacity: number,
  selectedFaceIndices: ReadonlySet<number> = new Set(),
): void {
  const clampedOpacity = THREE.MathUtils.clamp(opacity, 0, 1);
  group.traverse((object) => {
    if (
      !(object instanceof THREE.Mesh) ||
      object.userData.isEdgeLine ||
      object.userData.isBodyHidden
    ) return;
    if (selectedFaceIndices.size > 0 && !selectedFaceIndices.has(object.userData.faceIndex)) return;

    if (selectedFaceIndices.size > 0) {
      object.userData.faceOpacity = clampedOpacity;
      object.userData.isSelectionColorApplied = true;
    } else {
      delete object.userData.faceOpacity;
    }

    const materials = Array.isArray(object.material)
      ? object.material
      : [object.material];
    for (const material of materials) {
      if (
        material instanceof THREE.MeshBasicMaterial ||
        material instanceof THREE.MeshStandardMaterial
      ) {
        if (selectedFaceIndices.size > 0) {
          material.color.set(
            object.userData.faceColor ?? group.userData.faceColor ?? FACE_COLOR,
          );
        }
        setFaceMaterialOpacity(material, clampedOpacity);
      }
    }
  });
}

export function setGeometryGroupStyle(group: THREE.Group, style: StyleState): void {
  group.userData.faceColor = style.faceColor;
  group.visible = style.visible;
  group.traverse((object) => {
    if (
      !(object instanceof THREE.Mesh) ||
      object.userData.isEdgeLine ||
      object.userData.isBodyHidden
    ) return;

    const materials = Array.isArray(object.material)
      ? object.material
      : [object.material];
    for (const material of materials) {
      if (
        material instanceof THREE.MeshBasicMaterial ||
        material instanceof THREE.MeshStandardMaterial
      ) {
        material.color.set(
          object.userData.isSelected && !object.userData.isSelectionColorApplied
            ? SELECTED_FACE_COLOR
            : object.userData.faceColor ?? style.faceColor,
        );
        setFaceMaterialOpacity(material, object.userData.faceOpacity ?? style.opacity);
      }
    }
  });
}

export function setGeometryGroupFaceColor(
  group: THREE.Group,
  color: number,
  selectedFaceIndices: ReadonlySet<number>,
): void {
  group.traverse((object) => {
    if (
      !(object instanceof THREE.Mesh) ||
      object.userData.isEdgeLine ||
      object.userData.isBodyHidden
    ) return;
    if (selectedFaceIndices.size > 0 && !selectedFaceIndices.has(object.userData.faceIndex)) return;

    object.userData.faceColor = color;
    object.userData.isSelectionColorApplied = object.userData.isSelected === true;
    if (!Array.isArray(object.material) && "color" in object.material) {
      (object.material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial).color.set(color);
    }
  });
}

export function getGeometryGroupFaceStyle(
  group: THREE.Group,
  faceIndex: number,
): { color: number; opacity: number } | undefined {
  const face = group.children.find((object) =>
    object instanceof THREE.Mesh && !object.userData.isEdgeLine &&
    object.userData.faceIndex === faceIndex,
  ) as THREE.Mesh | undefined;
  if (!face || Array.isArray(face.material)) return undefined;
  return {
    color: face.userData.faceColor ?? group.userData.faceColor ?? FACE_COLOR,
    opacity: face.material.opacity,
  };
}

export function getGeometryGroupEdgeStyle(
  group: THREE.Group,
  edgeIndex: number,
  visibility: Exclude<EdgeVisibilityStyle, "both"> = "visible",
): EdgeLineStyle | undefined {
  const edge = group.children.find((object) =>
    object instanceof LineSegments2 && object.userData.isEdgeLine &&
    !object.userData.isSelectionHighlight && !object.userData.isHiddenStyleLine &&
    object.userData.edgeIndex === edgeIndex,
  ) as LineSegments2 | undefined;
  if (!edge) return undefined;
  return visibility === "hidden"
    ? { ...(edge.userData.hiddenStyle as EdgeLineStyle ?? getEdgeLineStyle(edge)!) }
    : getEdgeLineStyle(edge);
}

export function getGeometryGroupFaceEdgeStyle(
  group: THREE.Group,
  faceIndex: number,
  visibility: Exclude<EdgeVisibilityStyle, "both"> = "visible",
): EdgeLineStyle | undefined {
  const edge = group.children.find((object) =>
    object instanceof LineSegments2 && object.userData.isEdgeLine &&
    !object.userData.isSelectionHighlight && !object.userData.isHiddenStyleLine &&
    (object.userData.faceIndices ?? [object.userData.faceIndex]).includes(faceIndex),
  ) as LineSegments2 | undefined;
  if (!edge) return undefined;
  return visibility === "hidden"
    ? { ...(edge.userData.hiddenStyle as EdgeLineStyle ?? getEdgeLineStyle(edge)!) }
    : getEdgeLineStyle(edge);
}

function getEdgeLineStyle(
  edge: LineSegments2 | undefined,
): EdgeLineStyle | undefined {
  if (!edge) return undefined;
  return getLineMaterialStyle(edge.material as LineMaterial);
}

function getLineMaterialStyle(material: LineMaterial): EdgeLineStyle {
  return {
    color: material.color.getHex(),
    thickness: material.linewidth,
    dashSize: material.dashed ? material.dashSize : 0,
  };
}

function applyLineMaterialStyle(
  material: LineMaterial,
  style: EdgeLineStyle,
  line?: LineSegments2,
): void {
  const dashed = style.dashSize > 0;
  if (dashed && line && !line.geometry.getAttribute("instanceDistanceStart")) {
    line.computeLineDistances();
  }
  if (material.dashed !== dashed) material.needsUpdate = true;
  material.color.setHex(style.color);
  material.linewidth = style.thickness;
  material.dashed = dashed;
  material.dashSize = style.dashSize;
  material.gapSize = style.dashSize;
}

function edgeStyleMatches(first: EdgeLineStyle, second: EdgeLineStyle): boolean {
  return first.color === second.color &&
    first.thickness === second.thickness &&
    first.dashSize === second.dashSize;
}

function getPrimaryEdgeLines(group: THREE.Group): LineSegments2[] {
  return group.children.filter((object): object is LineSegments2 =>
    object instanceof LineSegments2 &&
    object.userData.isEdgeLine &&
    !object.userData.isSelectionHighlight &&
    !object.userData.isHiddenStyleLine,
  );
}

function syncHiddenStyleLine(group: THREE.Group, primary: LineSegments2): void {
  const hiddenStyle = primary.userData.hiddenStyle as EdgeLineStyle;
  const primaryMaterial = primary.material as LineMaterial;
  const visibleStyle = getLineMaterialStyle(primaryMaterial);
  updateEdgeVisibility(
    primary,
    visibleStyle.thickness,
    group.userData.showSmoothEdges !== false,
  );
  const existing = primary.userData.hiddenStyleLine as LineSegments2 | undefined;
  if (edgeStyleMatches(hiddenStyle, visibleStyle)) {
    primaryMaterial.uniforms.edgeDepthBiasWidthScale.value = 1;
    if (primary.userData.isEdgeVisibilitySplit) {
      const positions = primary.userData.edgePolylinePositions as Float32Array;
      setEdgeLinePositions(primary, createLineSegmentsFromPolyline(positions));
      delete primary.userData.isEdgeVisibilitySplit;
    }
    if (existing) {
      group.remove(existing);
      existing.geometry.dispose();
      existing.material.dispose();
      delete primary.userData.hiddenStyleLine;
    }
    return;
  }

  if (!existing) group.userData.edgeStyleVisibilityViewKey = undefined;
  primaryMaterial.uniforms.edgeDepthBiasWidthScale.value = 1;
  const line = existing ?? new LineSegments2(
    primary.geometry.clone(),
    createEdgeLineMaterial(
      hiddenStyle,
      group.userData.edgeDepthBias as EdgeDepthBiasUniform,
      true,
    ),
  );
  if (!existing) {
    line.userData = { ...primary.userData, isHiddenStyleLine: true, primaryEdgeLineId: primary.uuid };
    line.renderOrder = -1;
    group.add(line);
    primary.userData.hiddenStyleLine = line;
  }
  applyLineMaterialStyle(line.material as LineMaterial, hiddenStyle, line);
  (line.material as LineMaterial).uniforms.edgeDepthBiasWidthScale.value =
    visibleStyle.thickness > 0 && hiddenStyle.thickness > 0
      ? visibleStyle.thickness / hiddenStyle.thickness
      : 1;
  const resolution = group.userData.edgeLineResolution as { width: number; height: number };
  (line.material as LineMaterial).resolution.set(resolution.width, resolution.height);
  updateEdgeVisibility(line, hiddenStyle.thickness, group.userData.showSmoothEdges !== false);
}

function refreshStyleEditedSelectionHighlights(group: THREE.Group): void {
  const editedFaces = new Set<number>();
  for (const line of getPrimaryEdgeLines(group)) {
    if (edgeStyleMatches(
      getLineMaterialStyle(line.material as LineMaterial),
      line.userData.hiddenStyle as EdgeLineStyle,
    )) continue;
    const adjacentFaces: number[] = line.userData.faceIndices ?? [line.userData.faceIndex];
    for (const faceIndex of adjacentFaces) editedFaces.add(faceIndex);
  }
  group.traverse((object) => {
    if (!object.userData.isSelectionHighlight || object.userData.isEdgeSelectionHighlight) return;
    object.userData.isStyleEdited = editedFaces.has(object.userData.faceIndex);
    const material = object instanceof LineSegments2 ? object.material as LineMaterial : undefined;
    updateEdgeVisibility(
      object,
      material?.linewidth ?? group.userData.edgeThickness ?? 1,
      group.userData.showSmoothEdges !== false,
    );
  });
}

function updateFaceSelectionHighlightThickness(group: THREE.Group, edgeThickness: number): void {
  const showSmoothEdges = group.userData.showSmoothEdges !== false;
  group.traverse((object) => {
    if (!object.userData.isSelectionHighlight ||
        object.userData.isEdgeSelectionHighlight ||
        object.userData.isBodyHidden ||
        !(object instanceof LineSegments2)) return;
    const thickness = getSelectionHighlightThickness(edgeThickness);
    (object.material as LineMaterial).linewidth = thickness;
    updateEdgeVisibility(object, thickness, showSmoothEdges);
  });
}

function lineMatchesTargets(
  object: LineSegments2,
  faces: ReadonlySet<number>,
  edges: ReadonlySet<number>,
): boolean {
  if (object.userData.isBodyHidden) return false;
  if (faces.size === 0 && edges.size === 0) return true;
  const adjacentFaces: number[] = object.userData.faceIndices ?? [object.userData.faceIndex];
  return edges.has(object.userData.edgeIndex) ||
    adjacentFaces.some((faceIndex) => faces.has(faceIndex));
}

function updateTargetEdgeStyle(
  group: THREE.Group,
  style: Partial<EdgeLineStyle>,
  faceIndices: readonly number[],
  edgeIndices: readonly number[],
  visibility: EdgeVisibilityStyle,
): void {
  const faces = new Set(faceIndices);
  const edges = new Set(edgeIndices);
  for (const line of getPrimaryEdgeLines(group)) {
    if (!lineMatchesTargets(line, faces, edges)) continue;
    const material = line.material as LineMaterial;
    const visibleStyle = getLineMaterialStyle(material);
    const hiddenStyle = { ...(line.userData.hiddenStyle as EdgeLineStyle ?? visibleStyle) };
    const nextVisible = { ...visibleStyle };
    const nextHidden = { ...hiddenStyle };
    if (visibility !== "hidden") Object.assign(nextVisible, style);
    if (visibility !== "visible") Object.assign(nextHidden, style);
    applyLineMaterialStyle(material, nextVisible, line);
    line.userData.hiddenStyle = nextHidden;
    syncHiddenStyleLine(group, line);
  }
  refreshStyleEditedSelectionHighlights(group);
  setGeometryGroupEdgeSelection(group, [...group.userData.selectedEdgeIndices]);
}

export function setGeometryGroupEdgeColor(
  group: THREE.Group,
  color: number,
  faceIndices: readonly number[] = [],
  edgeIndices: readonly number[] = [],
  visibility: EdgeVisibilityStyle = "both",
): void {
  updateTargetEdgeStyle(group, { color }, faceIndices, edgeIndices, visibility);
}

export function setGeometryGroupEdgeDashSize(
  group: THREE.Group,
  dashSize: number,
  faceIndices: readonly number[] = [],
  edgeIndices: readonly number[] = [],
  visibility: EdgeVisibilityStyle = "both",
): void {
  const size = Math.max(Number.isFinite(dashSize) ? dashSize : 0, 0);
  updateTargetEdgeStyle(group, { dashSize: size }, faceIndices, edgeIndices, visibility);
}

export function getGeometryGroupEdgeDashSize(
  group: THREE.Group,
  faceIndices: readonly number[],
  edgeIndices: readonly number[],
): number | undefined {
  const faces = new Set(faceIndices);
  const edges = new Set(edgeIndices);
  let size: number | undefined;
  group.traverse((object) => {
    if (size !== undefined || !(object instanceof LineSegments2) ||
        !object.userData.isEdgeLine || object.userData.isSelectionHighlight ||
        object.userData.isHiddenStyleLine) return;
    const adjacentFaces: number[] = object.userData.faceIndices ?? [object.userData.faceIndex];
    if (!edges.has(object.userData.edgeIndex) &&
        !adjacentFaces.some((faceIndex) => faces.has(faceIndex))) return;
    if (object.userData.isBodyHidden) return;
    const material = object.material as LineMaterial;
    size = material.dashed ? material.dashSize : 0;
  });
  return size;
}

export function setGeometryGroupEdgeThickness(
  group: THREE.Group,
  edgeThickness: number,
  edgeIndices: readonly number[] = [],
  visibility: EdgeVisibilityStyle = "both",
): void {
  const clampedThickness = Math.max(
    Number.isFinite(edgeThickness) ? edgeThickness : 0,
    0,
  );
  const overrides = group.userData.edgeThicknessOverrides as Map<number, number>;
  if (edgeIndices.length > 0) {
    const visibleEdgeIndices = new Set(
      getPrimaryEdgeLines(group)
        .filter((line) => !line.userData.isBodyHidden &&
          edgeIndices.includes(line.userData.edgeIndex as number))
        .map((line) => line.userData.edgeIndex as number),
    );
    if (visibility !== "hidden") {
      for (const edgeIndex of visibleEdgeIndices) overrides.set(edgeIndex, clampedThickness);
    }
    updateTargetEdgeStyle(group, { thickness: clampedThickness }, [], edgeIndices, visibility);
    return;
  }

  if (visibility === "both") {
    const hiddenOverrides = new Map<number, number>();
    for (const line of getPrimaryEdgeLines(group)) {
      if (!line.userData.isBodyHidden || !line.userData.isTopologicalEdgeLine) continue;
      const edgeIndex = line.userData.edgeIndex as number;
      hiddenOverrides.set(edgeIndex, overrides.get(edgeIndex) ?? (line.material as LineMaterial).linewidth);
    }
    group.userData.edgeThickness = clampedThickness;
    overrides.clear();
    for (const [edgeIndex, thickness] of hiddenOverrides) overrides.set(edgeIndex, thickness);
  }
  updateTargetEdgeStyle(group, { thickness: clampedThickness }, [], [], visibility);
  if (visibility === "both") updateFaceSelectionHighlightThickness(group, clampedThickness);
}

export function setGeometryGroupEdgeSelection(
  group: THREE.Group,
  edgeIndices: readonly number[],
): void {
  const selectedEdges = new Set(edgeIndices);
  const overrides = group.userData.edgeThicknessOverrides as Map<number, number>;
  const topologicalEdges = group.userData.topologicalEdges as Map<number, TopologicalEdge>;
  group.userData.selectedEdgeIndices = selectedEdges;
  for (const object of [...group.children]) {
    if (!object.userData.isEdgeSelectionHighlight) continue;
    group.remove(object);
    if (object instanceof THREE.Mesh) {
      object.geometry.dispose();
      (object.material as THREE.Material).dispose();
    }
  }

  const highlights = new Map<string, {
    bodyIndex: number;
    thickness: number;
    edgeIndices: number[];
    positions: number[];
  }>();
  for (const edgeIndex of selectedEdges) {
    const edge = topologicalEdges.get(edgeIndex);
    if (!edge || edge.positions.length < 6) continue;
    const thickness = getSelectionHighlightThickness(
      overrides.get(edgeIndex) ?? (group.userData.edgeThickness as number),
    );
    const key = `${edge.bodyIndex}:${thickness}`;
    const highlight = highlights.get(key) ?? {
      bodyIndex: edge.bodyIndex,
      thickness,
      edgeIndices: [],
      positions: [],
    };
    highlight.edgeIndices.push(edgeIndex);
    highlight.positions.push(...createLineSegmentsFromPolyline(edge.positions));
    highlights.set(key, highlight);
  }

  const resolution = group.userData.edgeLineResolution as {
    width: number;
    height: number;
  };
  for (const highlightData of highlights.values()) {
    const material = new LineMaterial({
      color: SELECTED_EDGE_COLOR,
      linewidth: highlightData.thickness,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    material.resolution.set(resolution.width, resolution.height);
    const highlight = new LineSegments2(
      new LineSegmentsGeometry().setPositions(highlightData.positions),
      material,
    );
    highlight.userData.isEdgeLine = true;
    highlight.userData.isSelectionHighlight = true;
    highlight.userData.isEdgeSelectionHighlight = true;
    highlight.userData.isSelected = true;
    highlight.userData.edgeIndices = highlightData.edgeIndices;
    if (highlightData.edgeIndices.length === 1) {
      highlight.userData.edgeIndex = highlightData.edgeIndices[0];
    }
    highlight.userData.bodyIndex = highlightData.bodyIndex;
    highlight.userData.isBodyHidden =
      (group.userData.hiddenBodies as Set<number> | undefined)?.has(highlightData.bodyIndex) ?? false;
    highlight.layers.set(EDGE_SELECTION_HIGHLIGHT_LAYER);
    highlight.renderOrder = 2;
    updateEdgeVisibility(
      highlight,
      highlightData.thickness,
      group.userData.showSmoothEdges !== false,
    );
    group.add(highlight);
  }
}

export function setGeometryGroupSmoothEdgesVisible(
  group: THREE.Group,
  showSmoothEdges: boolean,
): void {
  group.userData.showSmoothEdges = showSmoothEdges;
  const edgeThickness = group.userData.edgeThickness ?? 1;
  group.traverse((object) => {
    if (!object.userData.isEdgeLine) return;
    const objectThickness = object.userData.isEdgeSelectionHighlight
      ? ((object as THREE.Mesh).material as LineMaterial).linewidth
      : object.userData.isTopologicalEdgeLine
        ? ((object as THREE.Mesh).material as LineMaterial).linewidth
      : edgeThickness;
    updateEdgeVisibility(object, objectThickness, showSmoothEdges);
  });
}

export function setGeometryGroupHiddenBodies(
  group: THREE.Group,
  bodyIndices: ReadonlySet<number>,
): void {
  const previouslyHiddenBodies = group.userData.hiddenBodies as Set<number> | undefined;
  const hiddenBodies = new Set(bodyIndices);
  group.userData.hiddenBodies = hiddenBodies;
  const edgeThickness = group.userData.edgeThickness ?? 1;
  const showSmoothEdges = group.userData.showSmoothEdges !== false;
  group.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const bodyIndex = object.userData.bodyIndex as number;
    const wasHidden = previouslyHiddenBodies?.has(bodyIndex) ?? false;
    const isHidden = hiddenBodies.has(bodyIndex);
    if (!object.userData.isEdgeLine && isHidden && !wasHidden) {
      object.userData.hiddenFaceColor =
        object.userData.isSelected
          ? object.userData.faceColor ??
            object.userData.selectionBaseFaceColor ??
            group.userData.faceColor ??
            FACE_COLOR
          : object.userData.faceColor ??
            (Array.isArray(object.material)
              ? undefined
              : "color" in object.material
                ? object.material.color.getHex()
                : undefined) ??
            group.userData.faceColor ??
            FACE_COLOR;
    } else if (!object.userData.isEdgeLine && !isHidden && wasHidden) {
      delete object.userData.hiddenFaceColor;
    }
    object.userData.isBodyHidden = isHidden;
    if (object.userData.isEdgeLine) {
      const objectThickness = object.userData.isSelectionHighlight ||
        object.userData.isTopologicalEdgeLine
        ? (object.material as LineMaterial).linewidth
        : edgeThickness;
      updateEdgeVisibility(object, objectThickness, showSmoothEdges);
    } else {
      object.visible = !isHidden;
    }
  });
}

export function getGeometryGroupBodyOutlines(group: THREE.Group): number[] {
  return [...((group.userData.bodyOutlines as Map<number, BodyOutlineStyle> | undefined)?.keys() ?? [])];
}

export function getGeometryGroupBodyOutlineStyle(group: THREE.Group, bodyIndex: number, silhouette = false): BodyOutlineStyle | undefined {
  return (group.userData[silhouette ? "bodySilhouettes" : "bodyOutlines"] as Map<number, BodyOutlineStyle> | undefined)?.get(bodyIndex);
}

export function setGeometryGroupOutlineSelection(group: THREE.Group, bodyIndices: readonly number[], silhouette = false): void {
  group.userData[silhouette ? "selectedSilhouettes" : "selectedOutlines"] = new Set(bodyIndices);
}

export function setGeometryGroupBodyOutlineStyle(
  group: THREE.Group,
  style: Partial<BodyOutlineStyle>,
  bodyIndices: readonly number[],
  silhouette = false,
): void {
  const hiddenBodies = group.userData.hiddenBodies as Set<number> | undefined;
  const outlines = group.userData[silhouette ? "bodySilhouettes" : "bodyOutlines"] as Map<number, BodyOutlineStyle> | undefined;
  if (!outlines) return;
  for (const bodyIndex of bodyIndices) {
    const current = outlines.get(bodyIndex);
    if (!current || hiddenBodies?.has(bodyIndex)) continue;
    const next = { ...current };
    if (style.color !== undefined) next.color = style.color;
    if (style.thickness !== undefined && Number.isFinite(style.thickness)) {
      next.thickness = Math.max(style.thickness, 0);
    }
    if (style.dashSize !== undefined && Number.isFinite(style.dashSize)) {
      next.dashSize = Math.max(style.dashSize, 0);
    }
    outlines.set(bodyIndex, next);
  }
}

export function setGeometryGroupSelection(
  group: THREE.Group,
  selectedFaceIndices: ReadonlySet<number>,
  scope: SelectionScope = "object",
): void {
  const facesByBody = new Map<number, number[]>();
  group.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine) return;
    const bodyIndex = object.userData.bodyIndex as number;
    const faceIndices = facesByBody.get(bodyIndex) ?? [];
    faceIndices.push(object.userData.faceIndex as number);
    facesByBody.set(bodyIndex, faceIndices);
  });
  const selectedBodies = new Set(
    [...facesByBody]
      .filter(([, faceIndices]) =>
        faceIndices.length > 0 &&
        faceIndices.every((faceIndex) => selectedFaceIndices.has(faceIndex)),
      )
      .map(([bodyIndex]) => bodyIndex),
  );
  group.userData.selectedBodies = scope === "object" ? selectedBodies : new Set<number>();

  group.traverse((object) => {
    if (object.userData.isEdgeLine) {
      if (object.userData.isEdgeSelectionHighlight) return;
      if (object.userData.isSelectionHighlight) {
        object.userData.isSelected =
          scope === "face" && selectedFaceIndices.has(object.userData.faceIndex);
      }
      updateEdgeVisibility(
        object,
        object.userData.isTopologicalEdgeLine
          ? (object as THREE.Mesh).material instanceof LineMaterial
            ? ((object as THREE.Mesh).material as LineMaterial).linewidth
            : group.userData.edgeThickness ?? 1
          : Math.min(3,Math.max(1,group.userData.edgeThickness ?? 1)),
        group.userData.showSmoothEdges !== false,
      );
      return;
    }

    if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
    if (!("color" in object.material)) return;

    const material = object.material as
      | THREE.MeshBasicMaterial
      | THREE.MeshStandardMaterial;
    const isSelected = selectedFaceIndices.has(object.userData.faceIndex);
    if (isSelected && !object.userData.isSelected) {
      object.userData.selectionBaseFaceColor = material.color.getHex();
    }
    object.userData.isSelected = isSelected;
    object.userData.isSelectionColorApplied = false;
    material.color.set(
      isSelected
        ? SELECTED_FACE_COLOR
        : object.userData.hiddenFaceColor ??
          object.userData.faceColor ??
          object.userData.selectionBaseFaceColor ??
          group.userData.faceColor ??
          FACE_COLOR,
    );
    if (!isSelected) delete object.userData.selectionBaseFaceColor;
  });
}

export function raycastFace(
  raycaster: THREE.Raycaster,
  group: THREE.Group,
): PickedFace | undefined {
  const hit = raycastFaceIntersection(raycaster, group);
  if (!hit) return undefined;
  return {
    faceIndex: hit.object.userData.faceIndex,
    bodyIndex: hit.object.userData.bodyIndex,
  };
}

function raycastFaceIntersection(
  raycaster: THREE.Raycaster,
  group: THREE.Group,
): THREE.Intersection<THREE.Object3D> | undefined {
  if (!group.visible) return undefined;

  const faceMeshes: THREE.Mesh[] = [];
  group.traverse((object) => {
    if (
      object instanceof THREE.Mesh &&
      !object.userData.isEdgeLine &&
      object.visible &&
      object.userData.isBodyHidden !== true &&
      typeof object.userData.faceIndex === "number"
    ) {
      faceMeshes.push(object);
    }
  });

  return raycaster.intersectObjects(faceMeshes)[0];
}

export function raycastEdge(
  raycaster: THREE.Raycaster,
  group: THREE.Group,
  faceIndex?: number,
  hitPoint?: THREE.Vector3,
  viewportHeight = 1,
): PickedEdge | undefined {
  if (!group.visible) return undefined;
  const edges = group.userData.topologicalEdges as Map<number, TopologicalEdge>;
  let closest: PickedEdge | undefined;
  let closestDistanceSq = Number.POSITIVE_INFINITY;
  let rayThresholdSq = 0;
  const hiddenBodies = group.userData.hiddenBodies as Set<number> | undefined;

  for (const edge of edges.values()) {
    if (hiddenBodies?.has(edge.bodyIndex)) continue;
    if (faceIndex !== undefined && !edge.faceIndices.includes(faceIndex)) continue;
    for (let offset = 0; offset + 5 < edge.positions.length; offset += 3) {
      const start = new THREE.Vector3(
        edge.positions[offset],
        edge.positions[offset + 1],
        edge.positions[offset + 2],
      );
      const end = new THREE.Vector3(
        edge.positions[offset + 3],
        edge.positions[offset + 4],
        edge.positions[offset + 5],
      );
      let distanceSq: number;
      if (hitPoint) {
        distanceSq = hitPoint.distanceToSquared(
          new THREE.Line3(start, end).closestPointToPoint(hitPoint, true, new THREE.Vector3()),
        );
      } else {
        const closestRayPoint = new THREE.Vector3();
        distanceSq = raycaster.ray.distanceSqToSegment(
          start,
          end,
          closestRayPoint,
          new THREE.Vector3(),
        );
        if (raycaster.camera) {
          const camera = raycaster.camera;
          const worldUnitsPerPixel = camera instanceof THREE.OrthographicCamera
            ? (camera.top - camera.bottom) / camera.zoom / viewportHeight
            : camera instanceof THREE.PerspectiveCamera
              ? 2 * camera.position.distanceTo(closestRayPoint) *
                Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2) /
                viewportHeight
              : 0;
          rayThresholdSq = (worldUnitsPerPixel * 8) ** 2;
        } else {
          rayThresholdSq = 0.1 ** 2;
        }
      }

      if (distanceSq < closestDistanceSq) {
        closestDistanceSq = distanceSq;
        closest = {
          edgeIndex: edge.edgeIndex,
          faceIndex: faceIndex ?? edge.faceIndices[0],
          bodyIndex: edge.bodyIndex,
        };
      }
    }
  }

  if (!hitPoint && closestDistanceSq > rayThresholdSq) return undefined;
  return closest;
}

export function getEdgeIndicesForFaces(
  group: THREE.Group,
  faceIndices: readonly number[],
): number[] {
  const selectedFaces = new Set(faceIndices);
  const edges = group.userData.topologicalEdges as Map<number, TopologicalEdge>;
  return [...edges.values()]
    .filter((edge) => edge.faceIndices.some((faceIndex) => selectedFaces.has(faceIndex)))
    .map((edge) => edge.edgeIndex);
}

export function raycastFaceIndex(
  raycaster: THREE.Raycaster,
  group: THREE.Group,
): number | undefined {
  return raycastFace(raycaster, group)?.faceIndex;
}

function disposeGeometryGroup(group: THREE.Group): void {
  const materials = new Set<THREE.Material>();

  group.traverse((object) => {
    if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
      object.geometry.dispose();
      const meshMaterials = Array.isArray(object.material)
        ? object.material
        : [object.material];
      meshMaterials.forEach((material) => materials.add(material));
    }
  });

  materials.forEach((material) => material.dispose());
}

export function renderSceneWithDepthPrepass(
  renderer: Pick<THREE.WebGLRenderer, "clear" | "render">,
  scene: THREE.Scene,
  camera: THREE.Camera,
  geometryGroup?: THREE.Group,
  clearPrepassDepth = false,
  updateStyledEdges = true,
  worker?: EdgeVisibilityWorker,
): void {
  const hasSplitEdgeStyles = geometryGroup?.children.some((object) =>
    object.userData.isHiddenStyleLine === true,
  ) ?? false;
  if (hasSplitEdgeStyles && geometryGroup) {
    renderSceneWithSplitEdgeStyles(renderer, scene, camera, geometryGroup, updateStyledEdges, worker);
    return;
  }

  renderer.clear(true, true, true);

  if (!geometryGroup) {
    renderer.render(scene, camera);
    return;
  }

  const materialStates = new Map<
    THREE.Material,
    { colorWrite: boolean; depthWrite: boolean; transparent: boolean }
  >();
  const visibilityStates = new Map<THREE.Object3D, boolean>();

  geometryGroup.traverse((object) => {
    if (object.userData.isEdgeLine) {
      visibilityStates.set(object, object.visible);
      object.visible = false;
      return;
    }

    if (!(object instanceof THREE.Mesh)) return;
    const materials = Array.isArray(object.material)
      ? object.material
      : [object.material];
    for (const material of materials) {
      materialStates.set(material, {
        colorWrite: material.colorWrite,
        depthWrite: material.depthWrite,
        transparent: material.transparent,
      });
      material.colorWrite = false;
      material.depthWrite = true;
      material.transparent = false;
    }
  });

  try {
    renderer.render(scene, camera);
  } finally {
    for (const [material, state] of materialStates) {
      material.colorWrite = state.colorWrite;
      material.depthWrite = state.depthWrite;
      material.transparent = state.transparent;
    }
    for (const [object, visible] of visibilityStates) {
      object.visible = visible;
    }
  }

  // A colored scene background clears depth on each render; match that for PNGs without one.
  if (clearPrepassDepth) renderer.clear(false, true, false);
  renderer.render(scene, camera);
}

function updateSplitEdgeStyleGeometry(
  group: THREE.Group,
  camera: THREE.Camera,
  allowUpdate: boolean,
  worker?: EdgeVisibilityWorker,
): boolean {
  if (!allowUpdate) {
    for (const primary of getPrimaryEdgeLines(group)) {
      if (!primary.userData.isEdgeVisibilitySplit) continue;
      const hiddenLine = primary.userData.hiddenStyleLine as LineSegments2 | undefined;
      const edgePositions = primary.userData.edgePolylinePositions as Float32Array | undefined;
      if (!hiddenLine || !edgePositions) continue;
      setEdgeLinePositions(primary, createLineSegmentsFromPolyline(edgePositions));
      setEdgeLinePositions(hiddenLine, createLineSegmentsFromPolyline(edgePositions));
      primary.userData.isEdgeVisibilitySplit = false;
    }
    group.userData.edgeStyleVisibilityViewKey = undefined;
    return false;
  }

  group.updateWorldMatrix(true, true);
  camera.updateWorldMatrix(true, false);
  const faces: THREE.Mesh[] = [];
  group.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine ||
        object.userData.isBodyHidden || !object.visible) return;
    for (let parent: THREE.Object3D | null = object.parent; parent && parent !== group; parent = parent.parent) {
      if (!parent.visible) return;
    }
    faces.push(object);
  });
  const viewKey = JSON.stringify([
    group.uuid,
    camera.matrixWorld.elements,
    camera.projectionMatrix.elements,
    group.matrixWorld.elements,
    faces.map((face) => {
      const positions = face.geometry.getAttribute("position");
      return [
        face.uuid,
        face.geometry.uuid,
        face.matrixWorld.elements,
        positions instanceof THREE.InterleavedBufferAttribute
          ? positions.data.version
          : positions?.version,
        face.geometry.getIndex()?.version,
      ];
    }),
    getPrimaryEdgeLines(group).filter((line) => line.userData.hiddenStyleLine).map((line) => line.uuid),
  ]);
  if (viewKey === group.userData.edgeStyleVisibilityViewKey) return true;

  if (worker) {
    const results = worker.get(viewKey, () => createEdgeVisibilityRequest(viewKey, faces, camera, group));
    if (!results) {
      updateSplitEdgeStyleGeometry(group, camera, false);
      return false;
    }
    applyEdgeVisibilityResults(group, results);
    group.userData.edgeStyleVisibilityViewKey = viewKey;
    return true;
  }

  const visibility = new OutlineVisibility(faces, camera, group);
  const results: EdgeVisibilityResult[] = [];
  for (const primary of getPrimaryEdgeLines(group)) {
    const hiddenLine = primary.userData.hiddenStyleLine as LineSegments2 | undefined;
    const edgePositions = primary.userData.edgePolylinePositions as Float32Array | undefined;
    if (!hiddenLine || !edgePositions) continue;

    const topologicalEdges = group.userData.topologicalEdges as Map<number, TopologicalEdge>;
    const incident = topologicalEdges.get(primary.userData.edgeIndex)?.incidentTriangles ?? [];
    results.push(classifyEdgeVisibility(visibility, primary.uuid, edgePositions, incident));
  }
  applyEdgeVisibilityResults(group, results);
  group.userData.edgeStyleVisibilityViewKey = viewKey;
  return true;
}

function applyEdgeVisibilityResults(group: THREE.Group, results: EdgeVisibilityResult[]): void {
  const lines = new Map(getPrimaryEdgeLines(group).map((line) => [line.uuid, line]));
  for (const result of results) {
    const primary = lines.get(result.id);
    const hiddenLine = primary?.userData.hiddenStyleLine as LineSegments2 | undefined;
    if (!primary || !hiddenLine) continue;
    setEdgeLinePositions(primary, result.visiblePositions, result.visibleDistances);
    setEdgeLinePositions(hiddenLine, result.hiddenPositions, result.hiddenDistances);
    primary.userData.isEdgeVisibilitySplit = true;
  }
}

function createEdgeVisibilityRequest(
  key: string, faces: THREE.Mesh[], camera: THREE.Camera, group: THREE.Group,
): EdgeVisibilityRequest {
  const topologicalEdges = group.userData.topologicalEdges as Map<number, TopologicalEdge>;
  return {
    key,
    perspective: camera instanceof THREE.PerspectiveCamera,
    cameraWorld: camera.matrixWorld.toArray(),
    projection: camera.projectionMatrix.toArray(),
    groupWorld: group.matrixWorld.toArray(),
    faces: faces.map((face) => {
      const positions = face.geometry.getAttribute("position");
      const indices = face.geometry.getIndex();
      const values = positions instanceof THREE.BufferAttribute && positions.itemSize === 3 &&
        !positions.normalized && positions.array instanceof Float32Array
        ? positions.array
        : new Float32Array(positions.count * 3);
      if (values !== positions.array) {
        for (let i = 0; i < positions.count; i++) {
          values[i * 3] = positions.getX(i);
          values[i * 3 + 1] = positions.getY(i);
          values[i * 3 + 2] = positions.getZ(i);
        }
      }
      return {
        id: face.uuid,
        positions: values,
        indices: indices
          ? indices.array instanceof Uint32Array
            ? indices.array
            : Uint32Array.from({ length: indices.count }, (_, i) => indices.getX(i))
          : null,
        world: face.matrixWorld.toArray(),
      };
    }),
    edges: getPrimaryEdgeLines(group).flatMap((line) => {
      const positions = line.userData.edgePolylinePositions as Float32Array | undefined;
      if (!line.userData.hiddenStyleLine || !positions) return [];
      return [{
        id: line.uuid,
        positions,
        incident: (topologicalEdges.get(line.userData.edgeIndex)?.incidentTriangles ?? [])
          .map(({ face, index }) => ({ faceId: face.uuid, index })),
      }];
    }),
  };
}

function renderSceneWithSplitEdgeStyles(
  renderer: Pick<THREE.WebGLRenderer, "clear" | "render">,
  scene: THREE.Scene,
  camera: THREE.Camera,
  group: THREE.Group,
  allowVisibilityUpdate: boolean,
  worker?: EdgeVisibilityWorker,
): void {
  const visibilityIsCurrent = updateSplitEdgeStyleGeometry(
    group,
    camera,
    allowVisibilityUpdate,
    worker,
  );
  const visibility = new Map<THREE.Object3D, boolean>();
  const depthWrites = new Map<THREE.Material, boolean>();
  const depthTests = new Map<THREE.Material, boolean>();
  const background = scene.background;
  const setLineVisibility = (predicate: (object: THREE.Object3D) => boolean) => {
    group.traverse((object) => {
      if (!object.userData.isEdgeLine) return;
      if (!visibility.has(object)) visibility.set(object, object.visible);
      object.visible = visibility.get(object)! && predicate(object);
    });
  };
  const setFaceVisibility = (visible: boolean) => {
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine) return;
      if (!visibility.has(object)) visibility.set(object, object.visible);
      object.visible = visibility.get(object)! && visible;
    });
  };
  const setLineDepthWrites = (enabled: boolean) => {
    group.traverse((object) => {
      if (!object.userData.isEdgeLine || !(object instanceof LineSegments2)) return;
      const material = object.material as LineMaterial;
      if (!depthWrites.has(material)) depthWrites.set(material, material.depthWrite);
      material.depthWrite = enabled;
    });
  };
  const disableSplitLineDepthTests = () => {
    group.traverse((object) => {
      if (!object.userData.isHiddenStyleLine && !object.userData.hiddenStyleLine) return;
      const materials = object instanceof LineSegments2
        ? [object.material as LineMaterial]
        : [];
      for (const material of materials) {
        if (!depthTests.has(material)) depthTests.set(material, material.depthTest);
        material.depthTest = false;
      }
    });
  };
  const setFaceMaterialsForDepth = () => {
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (depthWrites.has(material)) continue;
        depthWrites.set(material, material.depthWrite);
        material.colorWrite = false;
        material.depthWrite = true;
        material.transparent = false;
      }
    });
  };
  const materialStates = new Map<THREE.Material, {
    colorWrite: boolean;
    depthWrite: boolean;
    transparent: boolean;
  }>();
  const cameraLayers = camera.layers.mask;
  group.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      materialStates.set(material, {
        colorWrite: material.colorWrite,
        depthWrite: material.depthWrite,
        transparent: material.transparent,
      });
    }
  });

  try {
    renderer.clear(true, true, true);
    setLineVisibility(() => false);
    renderer.render(scene, camera);

    renderer.clear(false, true, false);
    setFaceMaterialsForDepth();
    scene.background = null;
    renderer.render(scene, camera);

    for (const [material, state] of materialStates) {
      material.colorWrite = state.colorWrite;
      material.depthWrite = state.depthWrite;
      material.transparent = state.transparent;
    }

    setLineVisibility((object) => object.userData.isEdgeSelectionHighlight === true);
    setFaceVisibility(false);
    camera.layers.enable(EDGE_SELECTION_HIGHLIGHT_LAYER);
    renderer.render(scene, camera);
    camera.layers.mask = cameraLayers;

    setLineVisibility((object) => object.userData.isHiddenStyleLine === true);
    setLineDepthWrites(false);
    if (visibilityIsCurrent) disableSplitLineDepthTests();
    renderer.render(scene, camera);

    setLineVisibility((object) => object.userData.isHiddenStyleLine !== true &&
      !object.userData.isSelectionHighlight);
    renderer.render(scene, camera);
  } finally {
    scene.background = background;
    camera.layers.mask = cameraLayers;
    for (const [object, visible] of visibility) object.visible = visible;
    for (const [material, depthWrite] of depthWrites) material.depthWrite = depthWrite;
    for (const [material, depthTest] of depthTests) material.depthTest = depthTest;
    for (const [material, state] of materialStates) {
      material.colorWrite = state.colorWrite;
      material.depthWrite = state.depthWrite;
      material.transparent = state.transparent;
    }
  }
}

export function renderSceneWithOutlines(
  renderer: Pick<THREE.WebGLRenderer, "clear" | "render">,
  scene: THREE.Scene,
  camera: THREE.Camera,
  geometryGroup: THREE.Group | undefined,
  renderOutlines: () => void,
  clearPrepassDepth = false,
  updateStyledEdges = true,
  worker?: EdgeVisibilityWorker,
): void {
  const cameraLayers = camera.layers.mask;
  const hasSplitEdgeStyles = geometryGroup?.children.some((object) =>
    object.userData.isHiddenStyleLine === true,
  ) ?? false;
  try {
    camera.layers.disable(SELECTION_HIGHLIGHT_LAYER);
    camera.layers.disable(EDGE_SELECTION_HIGHLIGHT_LAYER);
    renderSceneWithDepthPrepass(
      renderer,
      scene,
      camera,
      geometryGroup,
      clearPrepassDepth,
      updateStyledEdges,
      worker,
    );
    renderOutlines();

    if (!geometryGroup?.visible || geometryGroup.userData.appearanceEditing || !geometryGroup.children.some(
      (object) => object.userData.isSelectionHighlight && object.visible,
    )) return;

    const background = scene.background;
    try {
      scene.background = null;
      camera.layers.set(SELECTION_HIGHLIGHT_LAYER);
      if (!hasSplitEdgeStyles) camera.layers.enable(EDGE_SELECTION_HIGHLIGHT_LAYER);
      renderer.render(scene, camera);
    } finally {
      scene.background = background;
    }
  } finally {
    camera.layers.mask = cameraLayers;
  }
}

export function renderWithSelectionColors(group: THREE.Group | undefined, render: () => void): void {
  const colors = new Map<THREE.MeshBasicMaterial | THREE.MeshStandardMaterial, THREE.Color>();
  group?.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine || !object.userData.isSelected ||
        !(object.material instanceof THREE.MeshBasicMaterial || object.material instanceof THREE.MeshStandardMaterial)) return;
    const material = object.material;
    colors.set(material, material.color.clone());
    material.color.set(group.userData.appearanceEditing
      ? object.userData.faceColor ?? object.userData.selectionBaseFaceColor ?? group.userData.faceColor ?? FACE_COLOR
      : SELECTED_FACE_COLOR);
  });
  try {
    render();
  } finally {
    for (const [material, color] of colors) material.color.copy(color);
  }
}

export const DEFAULT_BACKGROUND_COLOR = 0xf1f3f5;

export function createStepRenderer(
  container: HTMLElement,
  onPick: (
    faceIndex: number | undefined,
    bodyIndex?: number,
    edgeIndex?: number,
  ) => void = () => {},
  onViewChange: (state: ViewState) => void = () => {},
): {
  renderMeshes(meshes: TriangleMesh[], style: StyleState): void;
  setSelectedFaces(faceIndices: readonly number[]): void;
  setSelectedEdges(edgeIndices: readonly number[]): void;
  setAppearanceEditing(editing: boolean): void;
  getEdgeIndicesForFaces(faceIndices: readonly number[]): number[];
  setSelectionScope(scope: SelectionScope): void;
  setFacePickingOnly(enabled: boolean): void;
  setHiddenBodies(bodyIndices: readonly number[]): void;
  setIncludeOccludedOutlines(include: boolean): void;
  getBodyOutlines(): number[];
  getBodyOutlineStyle(bodyIndex: number, silhouette?: boolean): BodyOutlineStyle | undefined;
  setSelectedOutlines(bodyIndices: readonly number[], silhouette?: boolean): void;
  setBodyOutlineStyle(style: Partial<BodyOutlineStyle>, bodyIndices: readonly number[], silhouette?: boolean): void;
  setStyleState(style: StyleState): void;
  captureAppearance(): { geometry: GeometryAppearance | undefined; shading: number; edgeThickness: number; edgeDashSize: number };
  restoreAppearance(state: { geometry: GeometryAppearance | undefined; shading: number; edgeThickness: number; edgeDashSize: number }): void;
  setBackgroundColor(color: number): void;
  setFaceColor(color: number, faceIndices: readonly number[]): void;
  getFaceStyle(faceIndex: number): { color: number; opacity: number } | undefined;
  getFaceEdgeStyle(faceIndex: number, visibility?: Exclude<EdgeVisibilityStyle, "both">): EdgeLineStyle | undefined;
  setEdgeColor(color: number, faceIndices: readonly number[], edgeIndices: readonly number[], visibility?: EdgeVisibilityStyle): void;
  getEdgeStyle(edgeIndex: number, visibility?: Exclude<EdgeVisibilityStyle, "both">): EdgeLineStyle | undefined;
  setEdgeDashSize(size: number, faceIndices: readonly number[], edgeIndices: readonly number[], visibility?: EdgeVisibilityStyle): void;
  getEdgeDashSize(faceIndices: readonly number[], edgeIndices: readonly number[]): number | undefined;
  setFaceOpacity(opacity: number, faceIndices: readonly number[]): void;
  fitToView(): void;
  setProjection(projection: CameraProjection): void;
  setOrbitMode(mode: OrbitMode): void;
  setViewState(state: ViewState): void;
  setShadingMode(shadingMode: ShadingMode): void;
  setShadingIntensity(intensity: number, bodyIndices?: readonly number[]): void;
  setEdgeThickness(edgeThickness: number, edgeIndices?: readonly number[], visibility?: EdgeVisibilityStyle): void;
  setEdgeDepthBias(bias: number): void;
  setOutlineDepthBias(bias: number): void;
  setShowSmoothEdges(showSmoothEdges: boolean): void;
  exportPng(transparent: boolean, square?: boolean): string;
  dispose(): void;
} {
  const scene = new THREE.Scene();
  const background = new THREE.Color(DEFAULT_BACKGROUND_COLOR);
  scene.background = background;

  let aspect = 1;
  let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera =
    new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100000);
  camera.position.set(1.8, 1.8, 2.4);
  const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, alpha: true });
  renderer.autoClear = false;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.append(renderer.domElement);
  const silhouettePass = new BodySilhouettePass();
  const outlineLines = new BodyOutlineLines();
  let visibilityWorker: Worker | undefined;
  try {
    visibilityWorker = new Worker(new URL("./edge-visibility-worker.ts", import.meta.url), { type: "module" });
  } catch {
    visibilityWorker = undefined;
  }
  const edgeVisibilityWorker = new EdgeVisibilityWorker(visibilityWorker);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x596575, 2));
  const light = new THREE.DirectionalLight(0xffffff, 2);
  light.position.set(1, 2, 3);
  scene.add(light);

  let orbitMode: OrbitMode = "constrained";
  let cameraGestureActive = false;
  const handleCameraGestureStart = () => { cameraGestureActive = true; };
  const handleCameraGestureEnd = () => {
    cameraGestureActive = false;
  };
  let controls: CameraControls = createCameraControls(
    camera,
    renderer.domElement,
    orbitMode,
    handleCameraGestureStart,
    handleCameraGestureEnd,
  );
  let geometryGroup: THREE.Group | undefined;
  let appearanceEditing = false;
  let shadingIntensity = 0;
  let selectionScope: SelectionScope = "object";
  let selectedFaceIndices: readonly number[] = [];
  let selectedEdgeIndices: readonly number[] = [];
  let edgeThickness = 1;
  const edgeDepthBias = { value: DEFAULT_EDGE_DEPTH_BIAS };
  const outlineDepthBias = { value: DEFAULT_OUTLINE_DEPTH_BIAS };
  silhouettePass.setEdgeDepthBias(outlineDepthBias);
  outlineLines.setEdgeDepthBias(outlineDepthBias);
  let edgeDashSize = 0;
  let showSmoothEdges = true;
  let animationFrame = 0;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const pointerGestures = new PointerGestureTracker();

  let outlineScale = 1;
  const resizeRenderBuffers = (width: number, height: number, exporting = false) => {
    const drawingBufferSize = renderer.getDrawingBufferSize(new THREE.Vector2());
    outlineScale = exporting ? pngOutlineScale(drawingBufferSize.x, drawingBufferSize.y) : 1;
    silhouettePass.setSize(
      Math.max(1, Math.round(drawingBufferSize.x * outlineScale)),
      Math.max(1, Math.round(drawingBufferSize.y * outlineScale)),
    );
    if (geometryGroup) {
      geometryGroup.userData.edgeLineResolution = { width, height };
    }
    geometryGroup?.traverse((object) => {
      if (object instanceof THREE.Mesh && object.userData.isEdgeLine) {
        (object.material as LineMaterial).resolution.set(width, height);
      }
    });
  };

  const resize = () => {
    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    renderer.setSize(width, height);
    resizeRenderBuffers(width, height);
    aspect = width / height;
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.aspect = aspect;
    } else if (camera instanceof THREE.OrthographicCamera) {
      const verticalSpan = Math.max(
        camera.top - camera.bottom,
        (camera.right - camera.left) / aspect,
      );
      const horizontalSpan = verticalSpan * aspect;
      camera.top = verticalSpan / 2;
      camera.bottom = -verticalSpan / 2;
      camera.left = -horizontalSpan / 2;
      camera.right = horizontalSpan / 2;
    }
    camera.updateProjectionMatrix();
    if (controls instanceof TrackballControls) controls.handleResize();
    onViewChange(getCameraViewState(camera, controls.target));
  };

  const render = (transparent = false, lineScale = 1, updateStyledEdges = true, worker?: EdgeVisibilityWorker) => {
    renderWithSelectionColors(geometryGroup, () => {
      const size = renderer.getSize(new THREE.Vector2());
      outlineLines.update(camera, size.x, size.y);
      outlineLines.attach();
      try {
        renderSceneWithOutlines(renderer, scene, camera, geometryGroup, () => {
          silhouettePass.render(renderer, camera, renderer.getPixelRatio() * outlineScale, lineScale * outlineScale, 1 / outlineScale, false);
        }, transparent, updateStyledEdges, worker);
      } finally {
        outlineLines.detach();
      }
    });
  };

  const draw = () => {
    controls.update();
    const updateStyledEdges = !cameraGestureActive;
    onViewChange(getCameraViewState(camera, controls.target));
    render(false, 1, updateStyledEdges, edgeVisibilityWorker);
    animationFrame = window.requestAnimationFrame(draw);
  };

  const fitToView = () => {
    if (!geometryGroup) return;

    const bounds = new THREE.Box3();
    geometryGroup.traverse((object) => {
      if (
        object instanceof THREE.Mesh &&
        !object.userData.isEdgeLine &&
        object.visible
      ) {
        bounds.expandByObject(object);
      }
    });
    if (camera instanceof THREE.PerspectiveCamera) {
      fitCameraToBounds(camera, bounds, controls.target);
    } else if (camera instanceof THREE.OrthographicCamera) {
      fitOrthographicCameraToBounds(camera, bounds, controls.target, aspect);
    }
    controls.update();
    onViewChange(getCameraViewState(camera, controls.target));
  };

  const setProjection = (projection: CameraProjection) => {
    const wantsPerspective = projection === "perspective";
    if (
      (wantsPerspective && camera instanceof THREE.PerspectiveCamera) ||
      (!wantsPerspective && camera instanceof THREE.OrthographicCamera)
    ) {
      return;
    }

    const target = controls.target.clone();
    const nextCamera = switchCameraProjection(camera, target, projection, aspect);
    controls.dispose();
    camera = nextCamera;
    controls = createCameraControls(
      camera,
      renderer.domElement,
      orbitMode,
      handleCameraGestureStart,
      handleCameraGestureEnd,
    );
    controls.target.copy(target);
    controls.update();
    onViewChange(getCameraViewState(camera, controls.target));
  };

  const setOrbitMode = (mode: OrbitMode) => {
    if (orbitMode === mode) return;

    const target = controls.target.clone();
    controls.dispose();
    orbitMode = mode;
    controls = createCameraControls(
      camera,
      renderer.domElement,
      orbitMode,
      handleCameraGestureStart,
      handleCameraGestureEnd,
    );
    controls.target.copy(target);
    controls.update();
    onViewChange(getCameraViewState(camera, controls.target));
  };

  const setViewState = (state: ViewState) => {
    controls.dispose();
    camera = createCameraFromViewState(state, aspect);
    controls = createCameraControls(
      camera,
      renderer.domElement,
      orbitMode,
      handleCameraGestureStart,
      handleCameraGestureEnd,
    );
    controls.target.fromArray(state.target);
    controls.update();
  };

  const setShadingIntensity = (intensity: number, bodyIndices: readonly number[] = []) => {
    const nextIntensity = getShadingIntensity(intensity);
    shadingIntensity = nextIntensity;
    if (geometryGroup) {
      setGeometryGroupShading(
        geometryGroup,
        shadingIntensity,
        undefined,
        new Set(bodyIndices),
      );
    }
  };

  const setShadingMode = (mode: ShadingMode) => {
    setShadingIntensity(getShadingIntensity(mode));
  };

  const setStyleState = (style: StyleState) => {
    if (geometryGroup) setGeometryGroupStyle(geometryGroup, style);
  };

  const setFaceColor = (color: number, faceIndices: readonly number[]) => {
    if (geometryGroup) setGeometryGroupFaceColor(geometryGroup, color, new Set(faceIndices));
  };

  const setEdgeColor = (
    color: number,
    faceIndices: readonly number[],
    edgeIndices: readonly number[],
    visibility: EdgeVisibilityStyle = "both",
  ) => {
    if (geometryGroup) setGeometryGroupEdgeColor(geometryGroup, color, faceIndices, edgeIndices, visibility);
  };

  const setEdgeDashSize = (
    size: number,
    faceIndices: readonly number[],
    edgeIndices: readonly number[],
    visibility: EdgeVisibilityStyle = "both",
  ) => {
    if (visibility === "both" && faceIndices.length === 0 && edgeIndices.length === 0) {
      edgeDashSize = Math.max(Number.isFinite(size) ? size : 0, 0);
    }
    if (geometryGroup) setGeometryGroupEdgeDashSize(geometryGroup, size, faceIndices, edgeIndices, visibility);
  };

  const getEdgeDashSize = (faceIndices: readonly number[], edgeIndices: readonly number[]) =>
    geometryGroup ? getGeometryGroupEdgeDashSize(geometryGroup, faceIndices, edgeIndices) : undefined;

  const setFaceOpacity = (opacity: number, faceIndices: readonly number[]) => {
    if (geometryGroup) setGeometryGroupOpacity(geometryGroup, opacity, new Set(faceIndices));
  };

  const setEdgeThickness = (
    nextEdgeThickness: number,
    edgeIndices?: readonly number[],
    visibility: EdgeVisibilityStyle = "both",
  ) => {
    if (edgeIndices && edgeIndices.length > 0 || visibility !== "both") {
      if (geometryGroup) {
        setGeometryGroupEdgeThickness(geometryGroup, nextEdgeThickness, edgeIndices, visibility);
      }
      return;
    }

    edgeThickness = Math.max(
      Number.isFinite(nextEdgeThickness) ? nextEdgeThickness : 0,
      0,
    );
    if (geometryGroup) {
      setGeometryGroupEdgeThickness(geometryGroup, edgeThickness);
    }
  };

  const setShowSmoothEdges = (nextShowSmoothEdges: boolean) => {
    showSmoothEdges = nextShowSmoothEdges;
    if (geometryGroup) {
      setGeometryGroupSmoothEdgesVisible(geometryGroup, showSmoothEdges);
    }
  };

  const setSelectedFaces = (faceIndices: readonly number[]) => {
    selectedFaceIndices = [...faceIndices];
    if (geometryGroup) {
      setGeometryGroupSelection(
        geometryGroup,
        new Set(selectedFaceIndices),
        selectionScope,
      );
    }
  };

  const setSelectedEdges = (edgeIndices: readonly number[]) => {
    selectedEdgeIndices = [...edgeIndices];
    if (geometryGroup) {
      setGeometryGroupEdgeSelection(geometryGroup, selectedEdgeIndices);
    }
  };

  const getSelectedEdgeIndicesForFaces = (faceIndices: readonly number[]) =>
    geometryGroup ? getEdgeIndicesForFaces(geometryGroup, faceIndices) : [];

  const setSelectionScope = (scope: SelectionScope) => {
    selectionScope = scope;
    if (geometryGroup) {
      setGeometryGroupSelection(
        geometryGroup,
        new Set(selectedFaceIndices),
        selectionScope,
      );
    }
  };

  let facePickingOnly = false;
  const setFacePickingOnly = (enabled: boolean) => {
    facePickingOnly = enabled;
  };

  const setHiddenBodies = (bodyIndices: readonly number[]) => {
    if (geometryGroup) {
      setGeometryGroupHiddenBodies(geometryGroup, new Set(bodyIndices));
    }
  };

  const getBodyOutlines = () => geometryGroup ? getGeometryGroupBodyOutlines(geometryGroup) : [];

  const getBodyOutlineStyle = (bodyIndex: number, silhouette = false) =>
    geometryGroup ? getGeometryGroupBodyOutlineStyle(geometryGroup, bodyIndex, silhouette) : undefined;

  const setSelectedOutlines = (bodyIndices: readonly number[], silhouette = false) => {
    if (geometryGroup) setGeometryGroupOutlineSelection(geometryGroup, bodyIndices, silhouette);
  };

  const setBodyOutlineStyle = (style: Partial<BodyOutlineStyle>, bodyIndices: readonly number[], silhouette = false) => {
    if (geometryGroup) setGeometryGroupBodyOutlineStyle(geometryGroup, style, bodyIndices, silhouette);
  };

  const handleCanvasClick = (event: MouseEvent) => {
    if (pointerGestures.consumeDrag()) return;
    if (!geometryGroup) return;

    const bounds = renderer.domElement.getBoundingClientRect();
    if (bounds.width === 0 || bounds.height === 0) return;
    pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
    pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);

    const faceHit = raycastFaceIntersection(raycaster, geometryGroup);
    if (selectionScope === "edge" && !facePickingOnly) {
      const faceIndex = faceHit?.object.userData.faceIndex as number | undefined;
      const pickedEdge = faceHit
        ? raycastEdge(
          raycaster,
          geometryGroup,
          faceIndex,
          faceHit.point,
          bounds.height,
        )
        : raycastEdge(raycaster, geometryGroup, undefined, undefined, bounds.height);
      onPick(
        pickedEdge?.faceIndex,
        pickedEdge?.bodyIndex,
        pickedEdge?.edgeIndex,
      );
    } else {
      const faceIndex = faceHit?.object.userData.faceIndex as number | undefined;
      const bodyIndex = faceHit?.object.userData.bodyIndex as number | undefined;
      onPick(faceIndex, bodyIndex);
    }
  };

  const handlePointerDown = (event: PointerEvent) => {
    pointerGestures.start(event.pointerId, event.clientX, event.clientY);
  };

  const handlePointerMove = (event: PointerEvent) => {
    pointerGestures.move(event.pointerId, event.clientX, event.clientY);
  };

  const handlePointerEnd = (event: PointerEvent) => {
    pointerGestures.end(event.pointerId, event.clientX, event.clientY);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") onPick(undefined);
  };

  const renderMeshes = (meshes: TriangleMesh[], style: StyleState) => {
    if (geometryGroup) {
      outlineLines.dispose();
      scene.remove(geometryGroup);
      disposeGeometryGroup(geometryGroup);
    }

    geometryGroup = createGeometryGroup(
      meshes,
      shadingIntensity,
      DEFAULT_FACE_OPACITY,
      edgeThickness,
      showSmoothEdges,
      edgeDepthBias,
    );
    geometryGroup.userData.appearanceEditing = appearanceEditing;
    geometryGroup.userData.edgeLineResolution = {
      width: Math.max(container.clientWidth, 1),
      height: Math.max(container.clientHeight, 1),
    };
    setGeometryGroupEdgeDashSize(geometryGroup, edgeDashSize);
    silhouettePass.setGroup(geometryGroup);
    outlineLines.setGroup(geometryGroup);
    setGeometryGroupStyle(geometryGroup, style);
    setGeometryGroupSelection(
      geometryGroup,
      new Set(selectedFaceIndices),
      selectionScope,
    );
    setGeometryGroupEdgeSelection(geometryGroup, selectedEdgeIndices);
    scene.add(geometryGroup);
    geometryGroup.traverse((object) => {
      if (object instanceof THREE.Mesh && object.userData.isEdgeLine) {
        (object.material as LineMaterial).resolution.set(
          Math.max(container.clientWidth, 1),
          Math.max(container.clientHeight, 1),
        );
      }
    });
    fitToView();
  };

  resize();
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);
  renderer.domElement.addEventListener("pointerdown", handlePointerDown);
  window.addEventListener("pointermove", handlePointerMove);
  window.addEventListener("pointerup", handlePointerEnd);
  window.addEventListener("pointercancel", handlePointerEnd);
  renderer.domElement.addEventListener("click", handleCanvasClick);
  window.addEventListener("keydown", handleKeyDown);
  draw();

  return {
    renderMeshes,
    setSelectedFaces,
    setSelectedEdges,
    setAppearanceEditing(editing) {
      appearanceEditing = editing;
      if (geometryGroup) geometryGroup.userData.appearanceEditing = editing;
    },
    getEdgeIndicesForFaces: getSelectedEdgeIndicesForFaces,
    setSelectionScope,
    setFacePickingOnly,
    setHiddenBodies,
    setIncludeOccludedOutlines: (include) => outlineLines.setIncludeOccluded(include),
    getBodyOutlines,
    getBodyOutlineStyle,
    setSelectedOutlines,
    setBodyOutlineStyle,
    fitToView,
    setProjection,
    setOrbitMode,
    setViewState,
    setShadingMode,
    setShadingIntensity,
    setStyleState,
    captureAppearance: () => ({
      geometry: geometryGroup ? captureGeometryAppearance(geometryGroup) : undefined,
      shading: shadingIntensity, edgeThickness, edgeDashSize,
    }),
    restoreAppearance: (state) => {
      shadingIntensity = state.shading;
      edgeThickness = state.edgeThickness;
      edgeDashSize = state.edgeDashSize;
      if (geometryGroup && state.geometry) restoreGeometryAppearance(geometryGroup, state.geometry);
    },
    setBackgroundColor: (color) => background.set(color),
    setFaceColor,
    getFaceStyle: (faceIndex) => geometryGroup ? getGeometryGroupFaceStyle(geometryGroup, faceIndex) : undefined,
    getFaceEdgeStyle: (faceIndex, visibility) =>
      geometryGroup ? getGeometryGroupFaceEdgeStyle(geometryGroup, faceIndex, visibility) : undefined,
    setEdgeColor,
    getEdgeStyle: (edgeIndex, visibility) => geometryGroup ? getGeometryGroupEdgeStyle(geometryGroup, edgeIndex, visibility) : undefined,
    setEdgeDashSize,
    getEdgeDashSize,
    setFaceOpacity,
    setEdgeThickness,
    setEdgeDepthBias: (bias) => {
      edgeDepthBias.value = Math.max(Number.isFinite(bias) ? bias : 0, 0);
    },
    setOutlineDepthBias: (bias) => {
      outlineDepthBias.value = Math.max(Number.isFinite(bias) ? bias : 0, 0);
      silhouettePass.setEdgeDepthBias(outlineDepthBias);
    },
    setShowSmoothEdges,
    exportPng: (transparent, square) => capturePng(renderer, scene, render, resizeRenderBuffers, transparent, square),
    dispose() {
      window.cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
      renderer.domElement.removeEventListener("click", handleCanvasClick);
      window.removeEventListener("keydown", handleKeyDown);
      controls.dispose();
      edgeVisibilityWorker.dispose();
      silhouettePass.dispose();
      outlineLines.dispose();
      if (geometryGroup) disposeGeometryGroup(geometryGroup);
      renderer.dispose();
      container.removeChild(renderer.domElement);
    },
  };
}
