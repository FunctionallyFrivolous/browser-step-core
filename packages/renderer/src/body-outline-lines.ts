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

interface Triangle {
  normal: THREE.Vector3;
  point: THREE.Vector3;
  face: THREE.Mesh;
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
  private occluderKey = "";
  private includeOccludedOutlines = true;
  private readonly occluderTarget = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  private readonly occluderMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff, side: THREE.DoubleSide, colorWrite: false,
  });
  private edgeDepthBias: EdgeDepthBiasUniform = { value: DEFAULT_OUTLINE_DEPTH_BIAS };

  constructor() {
    this.occluderTarget.depthTexture = new THREE.DepthTexture(1, 1);
  }

  setIncludeOccludedOutlines(include: boolean): void {
    if (this.includeOccludedOutlines === include) return;
    this.includeOccludedOutlines = include;
    this.viewKey = "";
    this.occluderKey = "";
  }

  setEdgeDepthBias(edgeDepthBias: EdgeDepthBiasUniform): void {
    this.edgeDepthBias = edgeDepthBias;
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
      this.occluderKey = "";
      return;
    }
    const faces: THREE.Mesh[] = [];
    group.traverse((object) => {
      if (object instanceof THREE.Mesh && !object.userData.isEdgeLine &&
          active.has(object.userData.bodyIndex)) faces.push(object);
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
      width, height, [...styles], [...silhouetteStyles], [...(selected ?? [])],
      [...(selectedSilhouettes ?? [])], [...(hidden ?? [])],
    ]);
    if (viewKey === this.viewKey) return;
    this.clearLines();
    this.viewKey = viewKey;
    this.occluderKey = "";
    const perspective = camera instanceof THREE.PerspectiveCamera;
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse);
    const direction = new THREE.Vector3(0, 0, 1)
      .transformDirection(camera.matrixWorld).transformDirection(inverse);
    for (const [bodyIndex, body] of this.bodies) {
      const outlineStyle = styles.get(bodyIndex);
      const silhouetteStyle = silhouetteStyles.get(bodyIndex) ?? outlineStyle;
      if (!outlineStyle || !silhouetteStyle || hidden?.has(bodyIndex)) continue;
      const outlineEdges: Edge[] = [];
      const silhouetteEdges: Edge[] = [];
      for (const edge of body.edges) {
        let front = false;
        let back = false;
        const faceSides = new Map<THREE.Mesh, number>();
        for (const triangle of edge.triangles) {
          const view = perspective ? eye.clone().sub(triangle.point) : direction;
          const side = triangle.normal.dot(view) > 0 ? 1 : 2;
          if (side === 1) front = true;
          else back = true;
          faceSides.set(triangle.face, (faceSides.get(triangle.face) ?? 0) | side);
        }
        if (edge.triangles.length !== 1 && !(front && back)) continue;
        const silhouette = [...faceSides.values()].some((sides) => sides === 3);
        if (silhouette) silhouetteEdges.push(edge);
        outlineEdges.push(edge);
      }
      const outlineSelected = selected?.has(bodyIndex) ?? false;
      const silhouetteSelected = selectedSilhouettes?.has(bodyIndex) ?? false;
      const batches = [
        { edges: outlineEdges, style: outlineStyle, isSelected: outlineSelected, isSilhouette: false },
        { edges: silhouetteEdges, style: silhouetteStyle, isSelected: silhouetteSelected, isSilhouette: true },
      ];
      for (const { edges, style, isSelected, isSilhouette } of batches) {
        if (!isSelected && style.thickness <= 0) continue;
        const { positions, distances } = this.chainEdges(body.vertices, edges);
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
          depthTest: !isSelected,
          depthWrite: !isSelected,
          transparent: isSelected,
        };
        const material = isSelected
          ? new LineMaterial(materialOptions)
          : createDepthBiasedLineMaterial(materialOptions, this.edgeDepthBias);
        if (!this.includeOccludedOutlines) {
          material.uniforms.occluderDepth = { value: this.occluderTarget.depthTexture };
          material.uniforms.occluderSize = { value: new THREE.Vector2(1, 1) };
          material.uniforms.occluderViewport = { value: new THREE.Vector2(1, 1) };
          material.vertexShader = material.vertexShader
            .replace("uniform float linewidth;", `uniform float linewidth;
              varying float outlineUnbiasedDepth;
              varying float outlineUnbiasedViewDepth;`);
          const unbiasedDepth = `
            vec4 unbiasedClip = projectionMatrix * vec4(mvPosition.xy, mvPosition.z, 1.0);
            outlineUnbiasedDepth = unbiasedClip.z / unbiasedClip.w * 0.5 + 0.5;
            outlineUnbiasedViewDepth = 1.0 + max(-mvPosition.z, 0.0);
          `;
          if (material.vertexShader.includes("float unitsPerPixel =")) {
            material.vertexShader = material.vertexShader.replace(
              "float unitsPerPixel =",
              `${unbiasedDepth}\n float unitsPerPixel =`,
            );
          } else {
            material.vertexShader = material.vertexShader.replace(
              "#include <logdepthbuf_vertex>",
              `${unbiasedDepth}\n #include <logdepthbuf_vertex>`,
            );
          }
          material.fragmentShader = material.fragmentShader
            .replace("uniform float linewidth;", `uniform float linewidth;
              uniform sampler2D occluderDepth;
              uniform vec2 occluderSize;
              uniform vec2 occluderViewport;
              varying float outlineUnbiasedDepth;
              varying float outlineUnbiasedViewDepth;`)
            .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
              float outlineDepth = outlineUnbiasedDepth;
              #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
                if (vIsPerspective != 0.0) {
                  outlineDepth = log2(outlineUnbiasedViewDepth) * logDepthBufFC * 0.5;
                }
              #endif
              float faceDepth = texture2D(occluderDepth, gl_FragCoord.xy / occluderViewport).x;
              if (faceDepth < 1.0 && outlineDepth > faceDepth + 0.000001) discard;`);
        }
        material.resolution.set(width, height);
        const line = new LineSegments2(geometry, material);
        line.userData.isEdgeLine = true;
        line.userData.isBodyOutline = true;
        line.userData.isBodySilhouette = isSilhouette;
        line.userData.bodyIndex = bodyIndex;
        line.userData.isSelectionHighlight = isSelected;
        if (isSelected) line.layers.set(1);
        line.renderOrder = isSelected ? 2 : 0;
        line.frustumCulled = false;
        this.lines.push(line);
      }
    }
  }

  renderOccluderDepth(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    if (this.includeOccludedOutlines || !this.group) return;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const key = `${this.viewKey},${size.x},${size.y}`;
    if (this.occluderKey === key) return;
    const scale = Math.min(
      1, 2048 / Math.max(size.x, size.y),
      Math.sqrt(2 * 1024 * 1024 / (size.x * size.y)),
    );
    const occluderWidth = Math.max(1, Math.round(size.x * scale));
    const occluderHeight = Math.max(1, Math.round(size.y * scale));
    const target = renderer.getRenderTarget();
    const color = renderer.getClearColor(new THREE.Color());
    const alpha = renderer.getClearAlpha();
    const scene = new THREE.Scene();
    try {
      if (this.occluderTarget.width !== occluderWidth || this.occluderTarget.height !== occluderHeight) {
        this.occluderTarget.setSize(occluderWidth, occluderHeight);
        this.occluderTarget.depthTexture!.image.width = occluderWidth;
        this.occluderTarget.depthTexture!.image.height = occluderHeight;
      }
      const hidden = this.group.userData.hiddenBodies as Set<number> | undefined;
      this.group.traverse((object) => {
        if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine ||
            hidden?.has(object.userData.bodyIndex) || !object.visible) return;
        const mesh = new THREE.Mesh(object.geometry, this.occluderMaterial);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(object.matrixWorld);
        scene.add(mesh);
      });
      renderer.setRenderTarget(this.occluderTarget);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);
      scene.clear();
      for (const line of this.lines) {
        const material = line.material as LineMaterial;
        if (!material.uniforms.occluderDepth) continue;
        material.uniforms.occluderSize.value.set(occluderWidth, occluderHeight);
        material.uniforms.occluderViewport.value.copy(size);
      }
      this.occluderKey = key;
    } finally {
      renderer.setRenderTarget(target);
      renderer.setClearColor(color, alpha);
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
    this.occluderKey = "";
    this.occluderTarget.dispose();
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
        const triangle = { point, normal, face };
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

  private chainEdges(vertices: THREE.Vector3[], edges: Edge[]): { positions: number[]; distances: number[] } {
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
    return { positions, distances };
  }
}
