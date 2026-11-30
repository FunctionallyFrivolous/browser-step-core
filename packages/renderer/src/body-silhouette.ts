import * as THREE from "three";

export interface BodyOutlineStyle {
  color: number;
  thickness: number;
  dashSize: number;
}

const MAX_OUTLINE_RADIUS = 6;

// Temporary troubleshooting settings for the outline overlay.
export interface OutlineDebugSettings {
  depthTest: boolean;
  depthWrite: boolean;
  renderOrder: number;
}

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
  private readonly sceneTarget = createDepthTarget();
  private readonly depthMaterial = new THREE.MeshBasicMaterial({
    side: THREE.DoubleSide,
    colorWrite: false,
  });
  private readonly depthScene = new THREE.Scene();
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
      sceneDepth: { value: this.sceneTarget.depthTexture },
      useDepth: { value: 0 },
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
      uniform float useDepth;
      uniform vec3 color;
      uniform float dashSize;
      varying vec2 vUv;
      void main() {
        if (texture2D(mask, vUv).r > 0.5) discard;
        float covered = 0.0;
        float nearest = 1.0;
        for (int x = -6; x <= 6; x++) {
          for (int y = -6; y <= 6; y++) {
            vec2 offset = vec2(float(x), float(y));
            if (length(offset) <= radius) {
              vec2 uv = vUv + offset * texel;
              if (texture2D(mask, uv).r > 0.5) {
                covered = 1.0;
                nearest = min(nearest, texture2D(bodyDepth, uv).r);
              }
            }
          }
        }
        if (covered < 0.5) discard;
        if (useDepth > 0.5 && texture2D(sceneDepth, vUv).r < nearest - 0.0001) discard;
        if (dashSize > 0.0 && mod(gl_FragCoord.x + gl_FragCoord.y, dashSize * 2.0) > dashSize) discard;
        gl_FragColor = vec4(color, 1.0);
        gl_FragDepth = nearest;
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  private group?: THREE.Group;
  private readonly bodies = new Map<
    number,
    Array<{ source: THREE.Mesh; mask: THREE.Mesh; outlineMask: THREE.Mesh; depth: THREE.Mesh }>
  >();

  private readonly overlayMesh = new THREE.Mesh(this.overlayGeometry, this.overlayMaterial);
  readonly outlineDebug: OutlineDebugSettings = { depthTest: false, depthWrite: false, renderOrder: 0 };

  constructor() {
    this.overlayScene.add(this.overlayMesh);
  }

  setSize(width: number, height: number): void {
    this.target.setSize(width, height);
    this.sceneTarget.setSize(width, height);
    this.overlayMaterial.uniforms.texel.value.set(1 / width, 1 / height);
  }

  setGroup(group: THREE.Group): void {
    this.group = group;
    this.bodies.clear();
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.isEdgeLine) return;
      const bodyIndex = object.userData.bodyIndex as number;
      const body = this.bodies.get(bodyIndex) ?? [];
      const mask = new THREE.Mesh(object.geometry, this.maskMaterial);
      mask.matrixAutoUpdate = false;
      const outlineMask = new THREE.Mesh(object.geometry, this.outlineMaskMaterial);
      outlineMask.matrixAutoUpdate = false;
      const depth = new THREE.Mesh(object.geometry, this.depthMaterial);
      depth.matrixAutoUpdate = false;
      body.push({ source: object, mask, outlineMask, depth });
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
    try {
      if (outlinedBodies.length > 0) {
        for (const body of this.bodies.values()) {
          for (const { source, depth } of body) {
            if (!source.visible) continue;
            depth.matrix.copy(source.matrixWorld);
            this.depthScene.add(depth);
          }
        }
        renderer.setRenderTarget(this.sceneTarget);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, true, false);
        renderer.render(this.depthScene, camera);
        this.depthScene.clear();
        uniforms.useDepth.value = 1;
        this.overlayMaterial.depthTest = this.outlineDebug.depthTest;
        this.overlayMaterial.depthWrite = this.outlineDebug.depthWrite;
        this.overlayMesh.renderOrder = this.outlineDebug.renderOrder;
        for (const [bodyIndex, style] of outlinedBodies) {
          uniforms.color.value.set(style.color);
          uniforms.dashSize.value = style.dashSize * pixelRatio;
          uniforms.radius.value = Math.min(style.thickness * 1.5 * pixelRatio, MAX_OUTLINE_RADIUS);
          this.drawBody(renderer, camera, bodyIndex, true, previousTarget);
        }
      }
      uniforms.useDepth.value = 0;
      this.overlayMaterial.depthTest = false;
      this.overlayMaterial.depthWrite = false;
      this.overlayMesh.renderOrder = 0;
      uniforms.color.value.set(0xff0000);
      uniforms.dashSize.value = 0;
      uniforms.radius.value =
        Math.min(Math.max(1, (group.userData.edgeThickness ?? 1) * 1.5), 3) * pixelRatio;
      for (const bodyIndex of selectedBodies ?? []) {
        this.drawBody(renderer, camera, bodyIndex, false, previousTarget);
      }
    } finally {
      this.maskScene.clear();
      this.depthScene.clear();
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
    this.sceneTarget.dispose();
    this.depthMaterial.dispose();
    this.outlineMaskMaterial.dispose();
    this.maskMaterial.dispose();
    this.overlayGeometry.dispose();
    this.overlayMaterial.dispose();
  }
}
