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

export class AppearanceEdit {
  private active?: EventTarget;
  private pointerId?: number;
  private keepActiveOnFocusChange = false;
  private colorChanged = false;
  private readonly setEditing: (editing: boolean, target?: EventTarget) => void;

  constructor(
    document: EventTarget,
    setEditing: (editing: boolean, target?: EventTarget) => void,
  ) {
    this.setEditing = setEditing;
    document.addEventListener("pointerdown", (event) => {
      if (event.target !== this.active) this.finish();
    }, true);
    const handleFocusChange = (event: Event) => {
      if (this.keepActiveOnFocusChange && this.colorChanged) {
        this.finish();
      } else if (event.target !== this.active && !this.keepActiveOnFocusChange) {
        this.finish();
      }
    };
    document.addEventListener("focusin", handleFocusChange);
    document.addEventListener("focusout", handleFocusChange);
    const release = (event: Event) => {
      if (this.pointerId !== undefined && (event as PointerEvent).pointerId === this.pointerId) this.finish();
    };
    document.addEventListener("pointerup", release, true);
    document.addEventListener("pointercancel", release, true);
  }

  bind(input: HTMLInputElement): void {
    const start = () => {
      if (this.active === input) return;
      this.finish();
      this.active = input;
      this.keepActiveOnFocusChange = input.type === "color";
      this.colorChanged = false;
      this.setEditing(true);
    };
    if (input.type === "range" || input.type === "color") {
      input.addEventListener("pointerdown", (event) => {
        start();
        if (input.type === "range") this.pointerId = event.pointerId;
      });
    }
    input.addEventListener("input", () => {
      start();
      if (input.type === "color") this.colorChanged = true;
    });
    input.addEventListener("change", () => {
      if (input.type === "color") {
        if (this.active === input) this.colorChanged = true;
      } else if (this.active === input && this.pointerId === undefined) {
        this.finish();
      }
    });
  }

  finish(): void {
    if (!this.active) return;
    const active = this.active;
    this.active = undefined;
    this.pointerId = undefined;
    this.keepActiveOnFocusChange = false;
    this.colorChanged = false;
    this.setEditing(false, active);
  }
}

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
