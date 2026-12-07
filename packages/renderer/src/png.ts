import * as THREE from "three";

const PNG_LONG_EDGE = 4096;
const PNG_PIXEL_RATIO = 2;

export function capturePng(
  renderer: Pick<THREE.WebGLRenderer,
    "domElement" | "getClearColor" | "getClearAlpha" | "setClearColor" |
    "getSize" | "setSize" | "getPixelRatio" | "setPixelRatio" | "getContext">,
  scene: THREE.Scene,
  render: (transparent: boolean) => void,
  resize: (width: number, height: number) => void,
  transparent: boolean,
): string {
  const background = scene.background;
  const clearColor = renderer.getClearColor(new THREE.Color()).clone();
  const clearAlpha = renderer.getClearAlpha();
  const size = renderer.getSize(new THREE.Vector2());
  const pixelRatio = renderer.getPixelRatio();
  const gl = renderer.getContext();
  const viewportLimit = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
  const longEdge = Math.min(
    PNG_LONG_EDGE,
    gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
    viewportLimit[0],
    viewportLimit[1],
  );
  const scale = longEdge / (PNG_PIXEL_RATIO * Math.max(size.x, size.y));
  const width = Math.max(0.5, size.x * scale);
  const height = Math.max(0.5, size.y * scale);
  try {
    renderer.setPixelRatio(PNG_PIXEL_RATIO);
    renderer.setSize(width, height, false);
    resize(width, height);
    if (transparent) {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
    }
    render(transparent);
    const png = renderer.domElement.toDataURL("image/png");
    if (png === "data:,") throw new Error("The PNG could not be encoded.");
    return png;
  } finally {
    scene.background = background;
    renderer.setClearColor(clearColor, clearAlpha);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(size.x, size.y, false);
    resize(size.x, size.y);
    render(false);
  }
}
