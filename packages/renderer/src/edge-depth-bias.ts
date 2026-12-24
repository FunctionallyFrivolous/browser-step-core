import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type * as THREE from "three";

export const DEFAULT_EDGE_DEPTH_BIAS = 0.75;
export const DEFAULT_OUTLINE_DEPTH_BIAS = 1.5;

export interface EdgeDepthBiasUniform {
  value: number;
}

interface DepthBiasedLineOptions {
  color: number;
  linewidth: number;
  depthTest: boolean;
  depthWrite: boolean;
  transparent: boolean;
  dashed?: boolean;
  dashSize?: number;
  gapSize?: number;
  depthFunc?: THREE.DepthModes;
}

export function addRoundDashCaps(material: LineMaterial): void {
  material.fragmentShader = material.fragmentShader.replace(
    `if ( vUv.y < - 1.0 || vUv.y > 1.0 ) discard; // discard endcaps

				if ( mod( vLineDistance + dashOffset, dashSize + gapSize ) > dashSize ) discard; // todo - FIX`,
    `float dashPhase = mod( vLineDistance + dashOffset, dashSize + gapSize );
    float distancePerPixel = length( vec2( dFdx( vLineDistance ), dFdy( vLineDistance ) ) );
    if ( vUv.y < -1.0 || vUv.y > 1.0 ) discard;
    if ( dashPhase > dashSize ) {
      float gapDistance = min( dashPhase - dashSize, dashSize + gapSize - dashPhase );
      float capDistance = gapDistance / max( distancePerPixel * linewidth * 0.5, 1e-10 );
      if ( dot( vec2( vUv.x, capDistance ), vec2( vUv.x, capDistance ) ) > 1.0 ) discard;
    }`,
  );
}

export function createDepthBiasedLineMaterial(
  options: DepthBiasedLineOptions,
  edgeDepthBias: EdgeDepthBiasUniform,
  widthIndependentBias = false,
): LineMaterial {
  const material = new LineMaterial(options);
  addRoundDashCaps(material);
  material.uniforms.edgeDepthBias = edgeDepthBias;
  if (widthIndependentBias) {
    material.uniforms.edgeDepthBiasWidthScale = { value: 1 };
  }
  material.vertexShader = material.vertexShader
    .replace(
      "uniform float linewidth;",
      `uniform float linewidth;\n\t\tuniform float edgeDepthBias;${widthIndependentBias
        ? "\n\t\tuniform float edgeDepthBiasWidthScale;"
        : ""}`,
    )
    .replace(
      "#include <logdepthbuf_vertex>",
      `// Move only the depth, leaving the screen-space line and picking geometry unchanged.
      float unitsPerPixel = 2.0 / (projectionMatrix[1][1] * max(resolution.y, 1.0));
      float bias = edgeDepthBias * linewidth${widthIndependentBias ? " * edgeDepthBiasWidthScale" : ""} * unitsPerPixel;
      if (perspective) bias = min(bias * max(-mvPosition.z, 0.0), max(-mvPosition.z, 0.0) * 0.5);
      vec4 biasedClip = projectionMatrix * vec4(mvPosition.xy, mvPosition.z + bias, 1.0);
      gl_Position.z = biasedClip.z / biasedClip.w * gl_Position.w;
      #include <logdepthbuf_vertex>
      #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
        if (perspective) vFragDepth = 1.0 + max(-mvPosition.z - bias, 0.0);
      #endif`,
    );
  return material;
}
