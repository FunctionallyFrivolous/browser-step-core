type FaceStyle = { color: number; opacity: number };
type EdgeStyle = { color: number; thickness: number; dashSize: number };

type Controls = {
  faceColor: HTMLInputElement;
  opacity: HTMLInputElement;
  opacityValue: HTMLOutputElement;
  edgeColor: HTMLInputElement;
  edgeThickness: HTMLInputElement;
  edgeThicknessValue: HTMLOutputElement;
  edgeDash: HTMLInputElement;
  edgeDashValue: HTMLOutputElement;
};

function colorValue(color: number): string {
  return `#${color.toString(16).padStart(6, "0")}`;
}

export function updateFaceStyleControls(controls: Controls, style: FaceStyle | undefined): void {
  if (!style) return;
  controls.faceColor.value = colorValue(style.color);
  controls.opacity.value = String(style.opacity);
  controls.opacityValue.value = `${Math.round(style.opacity * 100)}%`;
  controls.opacityValue.textContent = controls.opacityValue.value;
}

export function updateEdgeStyleControls(controls: Controls, style: EdgeStyle | undefined): void {
  if (!style) return;
  controls.edgeColor.value = colorValue(style.color);
  controls.edgeThickness.value = String(style.thickness);
  controls.edgeThicknessValue.value = `${style.thickness} px`;
  controls.edgeThicknessValue.textContent = controls.edgeThicknessValue.value;
  controls.edgeDash.value = String(style.dashSize);
  controls.edgeDashValue.value = style.dashSize === 0 ? "Solid" : `${style.dashSize} units`;
  controls.edgeDashValue.textContent = controls.edgeDashValue.value;
}
