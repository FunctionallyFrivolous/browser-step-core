import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { traceOutlineContours } from "./outline-contours.ts";

export interface BodyOutlineStyle {
  color: number;
  thickness: number;
  dashSize: number;
}

const MAX_OUTLINE_RADIUS = 6;

function createDepthTarget(): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
  });
  target.depthTexture = new THREE.DepthTexture(1, 1);
  return target;
}

export class BodySilhouettePass {
  private readonly target = createDepthTarget();
  private readonly ownerTarget = createDepthTarget();
  private readonly contourTarget = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
  });
  private readonly lineScene = new THREE.Scene();
  private readonly lineCamera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  private readonly lines = new Map<number, LineSegments2>();
  private outlineKey = "";
  private readonly ownerMaterials = new Map<number, THREE.ShaderMaterial>();
  private readonly ownerScene = new THREE.Scene();
  private readonly outlineMaskMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  private readonly maskMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  });
  private readonly maskScene = new THREE.Scene();
  private readonly overlayScene = new THREE.Scene();
  private readonly overlayCamera = new THREE.Camera();
  private readonly overlayGeometry = new THREE.PlaneGeometry(2, 2);
  private readonly overlayMaterial = new THREE.ShaderMaterial({
    uniforms: {
      mask: { value: this.target.texture },
      texel: { value: new THREE.Vector2(1, 1) },
      radius: { value: 1 },
      bodyDepth: { value: this.target.depthTexture },
      useDepth: { value: 0 },
      depthProjection: { value: new THREE.Vector4() },
      logDepthFar: { value: 0 },
      color: { value: new THREE.Color(1, 0, 0) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D mask;
      uniform vec2 texel;
      uniform float radius;
      uniform sampler2D bodyDepth;
      uniform float useDepth;
      uniform vec4 depthProjection;
      uniform float logDepthFar;
      uniform vec3 color;
      varying vec2 vUv;
      bool isInside(vec2 uv) {
        return texture2D(mask, uv).r >= 0.5;
      }
      float viewDepth(vec2 uv) {
        float sampledDepth = texture2D(bodyDepth, uv).r;
        if (depthProjection.w > 0.5 && logDepthFar > 0.0) {
          return exp2(sampledDepth * logDepthFar) - 1.0;
        }
        float ndcDepth = sampledDepth * 2.0 - 1.0;
        return depthProjection.w > 0.5
          ? depthProjection.y / (ndcDepth + depthProjection.x)
          : (depthProjection.y - ndcDepth) / depthProjection.x;
      }
      // Require a substantial jump compared with both local slopes and the
      // world-space size of a pixel, to avoid unstable near-continuous edges.
      bool isSelfOcclusion(vec2 uv, vec2 direction, float distance) {
        vec2 otherUv = uv + direction * distance;
        vec2 beforeUv = uv - direction;
        vec2 afterUv = otherUv + direction;
        if (any(lessThan(beforeUv, vec2(0.0))) || any(greaterThan(beforeUv, vec2(1.0))) ||
            any(lessThan(afterUv, vec2(0.0))) || any(greaterThan(afterUv, vec2(1.0))) ||
            !isInside(beforeUv) || !isInside(otherUv) || !isInside(afterUv)) return false;
        float depth = viewDepth(uv);
        float otherDepth = viewDepth(otherUv);
        float slope = abs(depth - viewDepth(beforeUv));
        float otherSlope = abs(viewDepth(afterUv) - otherDepth);
        float pixelSize = depthProjection.z * (depthProjection.w > 0.5 ? min(depth, otherDepth) : 1.0);
        return abs(otherDepth - depth) > max(8.0 * distance * max(slope, otherSlope), 2.0 * pixelSize);
      }
      void main() {
        if (useDepth > 0.5) {
          vec2 right = vUv + vec2(texel.x, 0.0);
          vec2 up = vUv + vec2(0.0, texel.y);
          bool inside = isInside(vUv);
          bool rightInside = isInside(right);
          bool upInside = isInside(up);
          bool vertical = right.x < 1.0 && (inside != rightInside ||
            (inside && rightInside && isSelfOcclusion(vUv, vec2(texel.x, 0.0), 1.0)));
          bool horizontal = up.y < 1.0 && (inside != upInside ||
            (inside && upInside && isSelfOcclusion(vUv, vec2(0.0, texel.y), 1.0)));
          gl_FragColor = vec4(vertical ? 1.0 : 0.0, horizontal ? 1.0 : 0.0, 0.0, 1.0);
          return;
        }
        float nearest = radius + 1.0;
        if (isInside(vUv)) {
          discard;
        } else {
          for (int x = -6; x <= 6; x++) {
            for (int y = -6; y <= 6; y++) {
              vec2 offset = vec2(float(x), float(y));
              float dist = length(offset);
              if (dist <= radius && dist < nearest && isInside(vUv + offset * texel)) {
                nearest = dist;
              }
            }
          }
          if (nearest > radius) discard;
        }
        gl_FragColor = vec4(color, 1.0);
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  private group?: THREE.Group;
  private readonly bodies = new Map<
    number,
    Array<{ source: THREE.Mesh; mask: THREE.Mesh; outlineMask: THREE.Mesh; owner: THREE.Mesh }>
  >();

  constructor() {
    this.outlineMaskMaterial.onBeforeCompile = (shader) => {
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
    this.overlayScene.add(new THREE.Mesh(this.overlayGeometry, this.overlayMaterial));
  }

  setSize(width: number, height: number): void {
    this.clearLines();
    this.target.setSize(width, height);
    this.ownerTarget.setSize(width, height);
    this.contourTarget.setSize(width, height);
    this.overlayMaterial.uniforms.texel.value.set(1 / width, 1 / height);
    this.outlineKey = "";
  }

  setGroup(group: THREE.Group): void {
    this.group = group;
    this.clearLines();
    this.outlineKey = "";
    this.bodies.clear();
    for (const material of this.ownerMaterials.values()) material.dispose();
    this.ownerMaterials.clear();
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine) return;
      const bodyIndex = object.userData.bodyIndex as number;
      const body = this.bodies.get(bodyIndex) ?? [];
      const mask = new THREE.Mesh(object.geometry, this.maskMaterial);
      mask.matrixAutoUpdate = false;
      const outlineMask = new THREE.Mesh(object.geometry, this.outlineMaskMaterial);
      outlineMask.matrixAutoUpdate = false;
      let ownerMaterial = this.ownerMaterials.get(bodyIndex);
      if (!ownerMaterial) {
        ownerMaterial = new THREE.ShaderMaterial({
          uniforms: { ownerColor: { value: new THREE.Vector4() } },
          vertexShader: `
            #include <common>
            #include <logdepthbuf_pars_vertex>
            void main() {
              gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
              #include <logdepthbuf_vertex>
            }
          `,
          fragmentShader: `
            uniform vec4 ownerColor;
            #include <logdepthbuf_pars_fragment>
            void main() {
              #include <logdepthbuf_fragment>
              #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
                if (vIsPerspective > 0.5) {
                  float logDepth = log2(vFragDepth) * logDepthBufFC * 0.5;
                  gl_FragDepth += max(abs(dFdx(logDepth)), abs(dFdy(logDepth))) + 1.0 / 16777215.0;
                }
              #endif
              gl_FragColor = ownerColor;
            }
          `,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });
        this.ownerMaterials.set(bodyIndex, ownerMaterial);
      }
      const owner = new THREE.Mesh(object.geometry, ownerMaterial);
      owner.matrixAutoUpdate = false;
      body.push({ source: object, mask, outlineMask, owner });
      this.bodies.set(bodyIndex, body);
    });
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, pixelRatio: number): void {
    const group = this.group;
    if (!group?.visible) return;
    const selectedBodies = group.userData.selectedBodies as Set<number> | undefined;
    const outlines = group.userData.bodyOutlines as Map<number, BodyOutlineStyle> | undefined;
    const hiddenBodies = group.userData.hiddenBodies as Set<number> | undefined;
    const outlinedBodies = [...(outlines ?? [])].filter(
      ([bodyIndex, style]) => style.thickness > 0 && !hiddenBodies?.has(bodyIndex),
    );
    if (outlinedBodies.length === 0 && this.outlineKey) {
      this.clearLines();
      this.outlineKey = "";
    }
    if (!selectedBodies?.size && outlinedBodies.length === 0) return;

    group.updateWorldMatrix(true, true);
    const previousTarget = renderer.getRenderTarget();
    const previousColor = renderer.getClearColor(new THREE.Color());
    const previousAlpha = renderer.getClearAlpha();
    const uniforms = this.overlayMaterial.uniforms;
    const projection = camera.projectionMatrix.elements;
    uniforms.depthProjection.value.set(
      projection[10], projection[14],
      Math.max(2 / (this.target.width * projection[0]), 2 / (this.target.height * projection[5])),
      camera instanceof THREE.PerspectiveCamera ? 1 : 0,
    );
    uniforms.logDepthFar.value = renderer.capabilities?.logarithmicDepthBuffer &&
      camera instanceof THREE.PerspectiveCamera ? Math.log2(camera.far + 1) : 0;
    try {
      const key = outlinedBodies.length === 0 ? "" : JSON.stringify([
        this.target.width, this.target.height, pixelRatio,
        camera.projectionMatrix.elements, camera.matrixWorldInverse.elements,
        outlinedBodies,
        [...this.bodies].map(([index, body]) => [
          index, body.map(({ source }) => [source.visible, source.matrixWorld.elements]),
        ]),
      ]);
      if (key !== this.outlineKey) {
        this.clearLines();
        this.outlineKey = "";
      }
      if (outlinedBodies.length > 0 && key !== this.outlineKey) {
        const outlinedStyles = new Map(outlinedBodies);
        let ownerId = 0;
        const ownerIds = new Map<number, THREE.Vector3>();
        for (const [bodyIndex, body] of this.bodies) {
          const style = outlinedStyles.get(bodyIndex);
          const ownerColor = this.ownerMaterials.get(bodyIndex)?.uniforms.ownerColor.value as
            THREE.Vector4 | undefined;
          ownerId++;
          const id = new THREE.Vector3(
            (ownerId & 255) / 255, ((ownerId >> 8) & 255) / 255, ((ownerId >> 16) & 255) / 255,
          );
          ownerColor?.set(id.x, id.y, id.z, 1);
          if (style) {
            ownerIds.set(bodyIndex, id);
          }
          for (const { source, owner } of body) {
            if (!source.visible) continue;
            owner.matrix.copy(source.matrixWorld);
            this.ownerScene.add(owner);
          }
        }
        renderer.setRenderTarget(this.ownerTarget);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, true, false);
        renderer.render(this.ownerScene, camera);
        this.ownerScene.clear();
        uniforms.useDepth.value = 1;
        for (const [bodyIndex, style] of outlinedBodies) {
          if (!this.drawBody(renderer, camera, bodyIndex, true, this.contourTarget)) continue;
          const bounds = this.getReadbackBounds(bodyIndex, camera);
          if (!bounds) continue;
          const { x, y, width, height } = bounds;
          const pixels = new Uint8Array(width * height * 4);
          renderer.readRenderTargetPixels(
            this.contourTarget, x, y, width, height, pixels,
          );
          this.createLines(bodyIndex, style, pixels, pixelRatio, ownerIds.get(bodyIndex)!, bounds);
        }
        this.outlineKey = key;
      }
      if (outlinedBodies.length > 0 && this.lines.size > 0) {
        this.lineCamera.right = this.target.width / pixelRatio;
        this.lineCamera.top = this.target.height / pixelRatio;
        this.lineCamera.updateProjectionMatrix();
        for (const [bodyIndex] of outlinedBodies) {
          const line = this.lines.get(bodyIndex);
          if (!line || !this.drawBodyMask(renderer, camera, bodyIndex)) continue;
          this.lineScene.add(line);
          renderer.setRenderTarget(previousTarget);
          renderer.render(this.lineScene, this.lineCamera);
          this.lineScene.clear();
        }
      }
      uniforms.useDepth.value = 0;
      uniforms.color.value.setHex(0xff0000, THREE.LinearSRGBColorSpace);
      uniforms.radius.value =
        Math.min(Math.max(1, (group.userData.edgeThickness ?? 1) * 1.5), 3) * pixelRatio;
      for (const bodyIndex of selectedBodies ?? []) {
        this.drawBody(renderer, camera, bodyIndex, false, previousTarget);
      }
    } finally {
      this.maskScene.clear();
      this.ownerScene.clear();
      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(previousColor, previousAlpha);
    }
  }

  private getReadbackBounds(
    bodyIndex: number,
    camera: THREE.Camera,
  ): { x: number; y: number; width: number; height: number } | undefined {
    const width = this.target.width;
    const height = this.target.height;
    const full = { x: 0, y: 0, width, height };
    const projection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const transform = new THREE.Matrix4();
    const point = new THREE.Vector4();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { source } of this.bodies.get(bodyIndex) ?? []) {
      if (!source.visible) continue;
      if (!source.geometry.boundingBox) source.geometry.computeBoundingBox();
      const box = source.geometry.boundingBox;
      if (!box || box.isEmpty()) continue;
      transform.multiplyMatrices(projection, source.matrixWorld);
      for (let i = 0; i < 8; i++) {
        point.set(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z,
          1,
        ).applyMatrix4(transform);
        if (point.w <= 0 || point.z < -point.w) return full;
        const x = (point.x / point.w * 0.5 + 0.5) * width;
        const y = (point.y / point.w * 0.5 + 0.5) * height;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    if (!Number.isFinite(minX)) return undefined;
    const x = Math.max(0, Math.floor(minX) - 4);
    const y = Math.max(0, Math.floor(minY) - 4);
    const right = Math.min(width, Math.ceil(maxX) + 4);
    const top = Math.min(height, Math.ceil(maxY) + 4);
    return right > x && top > y ? { x, y, width: right - x, height: top - y } : undefined;
  }

  private createLines(
    bodyIndex: number,
    style: BodyOutlineStyle,
    pixels: Uint8Array,
    pixelRatio: number,
    ownerId: THREE.Vector3,
    bounds: { x: number; y: number; width: number; height: number },
  ): void {
    const { positions, distances } = traceOutlineContours(
      pixels, bounds.width, bounds.height, pixelRatio, bounds.x, bounds.y,
    );
    if (positions.length === 0) return;
    const geometry = new LineSegmentsGeometry().setPositions(positions);
    const distanceBuffer = new THREE.InstancedInterleavedBuffer(new Float32Array(distances), 2, 1);
    geometry.setAttribute("instanceDistanceStart", new THREE.InterleavedBufferAttribute(distanceBuffer, 1, 0));
    geometry.setAttribute("instanceDistanceEnd", new THREE.InterleavedBufferAttribute(distanceBuffer, 1, 1));
    const material = new LineMaterial({
      color: style.color,
      linewidth: Math.min(style.thickness * 1.5 * pixelRatio, MAX_OUTLINE_RADIUS) / pixelRatio,
      dashed: style.dashSize > 0,
      dashSize: style.dashSize,
      gapSize: style.dashSize,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    material.resolution.set(this.target.width / pixelRatio, this.target.height / pixelRatio);
    material.onBeforeCompile = (shader) => {
      shader.uniforms.ownerMask = { value: this.ownerTarget.texture };
      shader.uniforms.outlineOwner = { value: ownerId };
      shader.uniforms.outlineSize = { value: new THREE.Vector2(this.target.width, this.target.height) };
      shader.uniforms.bodyDepth = { value: this.target.depthTexture };
      shader.uniforms.sceneDepth = { value: this.ownerTarget.depthTexture };
      shader.fragmentShader = shader.fragmentShader.replace(
        "void main() {",
        `uniform sampler2D ownerMask;
         uniform vec3 outlineOwner;
         uniform vec2 outlineSize;
        uniform sampler2D bodyDepth;
        uniform sampler2D sceneDepth;
        void main() {
          vec2 outlineUv = gl_FragCoord.xy / outlineSize;
          vec4 owner = texture2D(ownerMask, outlineUv);
          if (owner.a > 0.5 && any(greaterThan(abs(owner.rgb - outlineOwner), vec3(0.001)))) discard;
          if (texture2D(bodyDepth, outlineUv).r > texture2D(sceneDepth, outlineUv).r + 0.00001) discard;`,
      );
    };
    const line = new LineSegments2(geometry, material);
    line.frustumCulled = false;
    this.lines.set(bodyIndex, line);
    this.lineScene.add(line);
  }

  private clearLines(): void {
    for (const line of this.lines.values()) {
      line.geometry.dispose();
      (line.material as LineMaterial).dispose();
    }
    this.lines.clear();
    this.lineScene.clear();
  }

  private drawBody(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    bodyIndex: number,
    depthTested: boolean,
    previousTarget: THREE.WebGLRenderTarget | null,
  ): boolean {
    if (!this.drawBodyMask(renderer, camera, bodyIndex, depthTested)) return false;
    renderer.setRenderTarget(previousTarget);
    renderer.render(this.overlayScene, this.overlayCamera);
    return true;
  }

  private drawBodyMask(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    bodyIndex: number,
    depthTested = true,
  ): boolean {
    const body = this.bodies.get(bodyIndex);
    if (!body) return false;
    for (const { source, mask, outlineMask } of body) {
      if (!source.visible) continue;
      const mesh = depthTested ? outlineMask : mask;
      mesh.matrix.copy(source.matrixWorld);
      this.maskScene.add(mesh);
    }
    if (this.maskScene.children.length === 0) return false;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(this.maskScene, camera);
    this.maskScene.clear();
    return true;
  }

  dispose(): void {
    this.bodies.clear();
    this.target.dispose();
    this.ownerTarget.dispose();
    this.contourTarget.dispose();
    this.clearLines();
    for (const material of this.ownerMaterials.values()) material.dispose();
    this.ownerMaterials.clear();
    this.outlineMaskMaterial.dispose();
    this.maskMaterial.dispose();
    this.overlayGeometry.dispose();
    this.overlayMaterial.dispose();
  }
}
