import * as THREE from "three";

export function capturePng(
  renderer: Pick<THREE.WebGLRenderer, "domElement" | "getClearColor" | "getClearAlpha" | "setClearColor">,
  scene: THREE.Scene,
  render: (transparent: boolean) => void,
  transparent: boolean,
): string {
  const background = scene.background;
  const clearColor = renderer.getClearColor(new THREE.Color()).clone();
  const clearAlpha = renderer.getClearAlpha();
  try {
    if (transparent) {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
    }
    render(transparent);
    return renderer.domElement.toDataURL("image/png");
  } finally {
    scene.background = background;
    renderer.setClearColor(clearColor, clearAlpha);
    render(false);
  }
}
