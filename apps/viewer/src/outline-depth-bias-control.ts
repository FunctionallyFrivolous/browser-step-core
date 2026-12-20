export function createOutlineDepthBiasControl(
  document: Document,
  initialValue: number,
  setBias: (bias: number) => void,
): HTMLLabelElement {
  const control = document.createElement("label");
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = "10";
  slider.step = "0.05";
  slider.value = String(initialValue);
  slider.setAttribute("aria-label", "Outline depth bias");
  const value = document.createElement("output");
  value.value = slider.value;
  value.textContent = value.value;
  slider.addEventListener("input", () => {
    value.value = slider.value;
    value.textContent = value.value;
    setBias(Number(slider.value));
  });
  control.append("Outline depth bias", slider, value);
  return control;
}
