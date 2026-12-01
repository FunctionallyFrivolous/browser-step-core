import * as THREE from "three";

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
  private readonly ownerMaterials = new Map<number, THREE.ShaderMaterial>();
  private readonly ownerScene = new THREE.Scene();
  private readonly outlineMaskMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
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
      sceneDepth: { value: this.ownerTarget.depthTexture },
      owner: { value: this.ownerTarget.texture },
      useDepth: { value: 0 },
      depthProjection: { value: new THREE.Vector4() },
      color: { value: new THREE.Color(1, 0, 0) },
      dashSize: { value: 0 },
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
      uniform sampler2D sceneDepth;
      uniform sampler2D owner;
      uniform float useDepth;
      uniform vec4 depthProjection;
      uniform vec3 color;
      uniform float dashSize;
      varying vec2 vUv;
      bool isInside(vec2 uv) {
        if (texture2D(mask, uv).r < 0.5) return false;
        return useDepth < 0.5 || texture2D(bodyDepth, uv).r <= texture2D(sceneDepth, uv).r + 0.00001;
      }
      bool isGeometry(vec2 uv) {
        return useDepth > 0.5 && texture2D(sceneDepth, uv).r < 0.999999;
      }
      float viewDepth(vec2 uv) {
        float ndcDepth = texture2D(bodyDepth, uv).r * 2.0 - 1.0;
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
        float halfReach = max(radius * 0.5, 1.0);
        float nearest = radius + 1.0;
        if (isInside(vUv)) {
          // Inner half of the line, centered on the boundary, in this body's color.
          if (useDepth < 0.5) discard;
          for (int x = -6; x <= 6; x++) {
            for (int y = -6; y <= 6; y++) {
              vec2 offset = vec2(float(x), float(y));
              float dist = length(offset);
              if (dist <= halfReach && dist < nearest) {
                vec2 uv = vUv + offset * texel;
                if (!isInside(uv)) nearest = dist;
              }
            }
          }
          if (nearest > halfReach) {
            bool selfOcclusion = false;
            for (int i = 1; i <= 3; i++) {
              float distance = float(i);
              if (distance > halfReach) break;
              if (isSelfOcclusion(vUv, vec2(texel.x, 0.0), distance) ||
                  isSelfOcclusion(vUv, vec2(-texel.x, 0.0), distance) ||
                  isSelfOcclusion(vUv, vec2(0.0, texel.y), distance) ||
                  isSelfOcclusion(vUv, vec2(0.0, -texel.y), distance)) {
                selfOcclusion = true;
                break;
              }
            }
            if (!selfOcclusion) discard;
          }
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
          float reach = radius;
          if (useDepth > 0.5) {
            // Outer half of the centered line; an outlined neighbor draws its own half.
            if (isGeometry(vUv) && texture2D(owner, vUv).a > 0.5) discard;
            reach = halfReach;
          }
          if (nearest > reach) discard;
        }
        if (dashSize > 0.0 && mod(gl_FragCoord.x + gl_FragCoord.y, dashSize * 2.0) > dashSize) discard;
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
    this.overlayScene.add(new THREE.Mesh(this.overlayGeometry, this.overlayMaterial));
  }

  setSize(width: number, height: number): void {
    this.target.setSize(width, height);
    this.ownerTarget.setSize(width, height);
    this.overlayMaterial.uniforms.texel.value.set(1 / width, 1 / height);
  }

  setGroup(group: THREE.Group): void {
    this.group = group;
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
            void main() {
              gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
          `,
          fragmentShader: `
            uniform vec4 ownerColor;
            void main() {
              gl_FragColor = ownerColor;
            }
          `,
          side: THREE.DoubleSide,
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
    try {
      if (outlinedBodies.length > 0) {
        const outlinedStyles = new Map(outlinedBodies);
        for (const [bodyIndex, body] of this.bodies) {
          const style = outlinedStyles.get(bodyIndex);
          const ownerColor = this.ownerMaterials.get(bodyIndex)?.uniforms.ownerColor.value as
            THREE.Vector4 | undefined;
          if (style) {
            const rgb = new THREE.Color().setHex(style.color, THREE.LinearSRGBColorSpace);
            ownerColor?.set(rgb.r, rgb.g, rgb.b, 1);
          } else {
            ownerColor?.set(0, 0, 0, 0);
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
          uniforms.color.value.setHex(style.color, THREE.LinearSRGBColorSpace);
          uniforms.dashSize.value = style.dashSize * pixelRatio;
          uniforms.radius.value = Math.min(style.thickness * 1.5 * pixelRatio, MAX_OUTLINE_RADIUS);
          this.drawBody(renderer, camera, bodyIndex, true, previousTarget);
        }
      }
      uniforms.useDepth.value = 0;
      uniforms.color.value.setHex(0xff0000, THREE.LinearSRGBColorSpace);
      uniforms.dashSize.value = 0;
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

  private drawBody(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    bodyIndex: number,
    depthTested: boolean,
    previousTarget: THREE.WebGLRenderTarget | null,
  ): void {
    const body = this.bodies.get(bodyIndex);
    if (!body) return;
    for (const { source, mask, outlineMask } of body) {
      if (!source.visible) continue;
      const mesh = depthTested ? outlineMask : mask;
      mesh.matrix.copy(source.matrixWorld);
      this.maskScene.add(mesh);
    }
    if (this.maskScene.children.length === 0) return;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(this.maskScene, camera);
    renderer.setRenderTarget(previousTarget);
    renderer.render(this.overlayScene, this.overlayCamera);
    this.maskScene.clear();
  }

  dispose(): void {
    this.bodies.clear();
    this.target.dispose();
    this.ownerTarget.dispose();
    for (const material of this.ownerMaterials.values()) material.dispose();
    this.ownerMaterials.clear();
    this.outlineMaskMaterial.dispose();
    this.maskMaterial.dispose();
    this.overlayGeometry.dispose();
    this.overlayMaterial.dispose();
  }
}
