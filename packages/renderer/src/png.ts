import * as THREE from "three";

const PNG_LONG_EDGE = 4096;
// Outline masks use several render targets and CPU readbacks per body.
const PNG_OUTLINE_LONG_EDGE = 1024;

export function pngOutlineScale(width: number, height: number): number {
  return Math.min(1, PNG_OUTLINE_LONG_EDGE / Math.max(width, height));
}

export function capturePng(
  renderer: Pick<THREE.WebGLRenderer,
    "domElement" | "getClearColor" | "getClearAlpha" | "setClearColor" |
    "getSize" | "setSize" | "getPixelRatio" | "setPixelRatio" | "getContext">,
  scene: THREE.Scene,
  render: (transparent: boolean, lineScale: number) => void,
  resize: (width: number, height: number, exporting: boolean) => void,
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
  const exportPixelRatio = longEdge / Math.max(size.x, size.y);
  try {
    renderer.setPixelRatio(exportPixelRatio);
    renderer.setSize(size.x, size.y, false);
    resize(size.x, size.y, true);
    if (transparent) {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
    }
    render(transparent, exportPixelRatio / pixelRatio);
    const png = renderer.domElement.toDataURL("image/png");
    if (png === "data:,") throw new Error("The PNG could not be encoded.");
    return png;
  } finally {
    scene.background = background;
    renderer.setClearColor(clearColor, clearAlpha);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(size.x, size.y, false);
    resize(size.x, size.y, false);
    render(false, 1);
  }
}
