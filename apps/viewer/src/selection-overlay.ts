import type { EdgeVisibilityStyle, SelectionScope } from "@browser-step/renderer";

export type EdgeGroup = "hard" | "soft" | "outline" | "silhouette";

const scopes: { scope: SelectionScope; label: string; icon: string }[] = [
  { scope: "object", label: "Body", icon: new URL("./icons/iconL_bodySelect.png", import.meta.url).href },
  { scope: "face", label: "Face", icon: new URL("./icons/iconL_faceSelect.png", import.meta.url).href },
  { scope: "edge", label: "Edge", icon: new URL("./icons/iconL_edgeSelect.png", import.meta.url).href },
];

const options: { id: EdgeGroup | "tangent"; scope: SelectionScope; label: string; icon: string }[] = [
  { id: "tangent", scope: "face", label: "Tangent Face Select", icon: new URL("./icons/iconL_tangentFaceSelect.png", import.meta.url).href },
  { id: "tangent", scope: "edge", label: "Tangent Edge Select", icon: new URL("./icons/iconL_tangentEdgeSelect.png", import.meta.url).href },
  { id: "hard", scope: "edge", label: "Hard Edges Group Select", icon: new URL("./icons/iconL_hardEdges.png", import.meta.url).href },
  { id: "soft", scope: "edge", label: "Soft Edges Group Select", icon: new URL("./icons/iconL_softEdges.png", import.meta.url).href },
  { id: "outline", scope: "edge", label: "Outline Select", icon: new URL("./icons/iconL_outline.png", import.meta.url).href },
  { id: "silhouette", scope: "edge", label: "Silhouette Edge Group Select", icon: new URL("./icons/iconL_silhouetteEdges.png", import.meta.url).href },
];

export function createSelectionOverlay(
  document: Document,
  onScope: (scope: SelectionScope) => void,
  onGroup: (group: EdgeGroup) => void,
  onEdgeVisibilityStyle: (style: EdgeVisibilityStyle) => void,
  bodyAction: HTMLButtonElement,
) {
  const element = document.createElement("div");
  element.className = "selection-overlay";
  element.setAttribute("aria-label", "Selection controls");
  const scopeOptions = document.createElement("div");
  scopeOptions.className = "selection-overlay-scopes";
  const additionalOptions = document.createElement("div");
  additionalOptions.className = "selection-overlay-options";
  bodyAction.classList.add("selection-overlay-body-action");
  bodyAction.classList.add("selection-overlay-button");
  additionalOptions.append(bodyAction);

  function button(label: string, icon: string): HTMLButtonElement {
    const result = document.createElement("button");
    result.type = "button";
    result.className = "selection-overlay-button";
    result.title = label;
    result.setAttribute("aria-label", label);
    const image = document.createElement("img");
    image.src = icon;
    image.alt = "";
    result.append(image);
    return result;
  }

  let scope: SelectionScope = "object";
  let expanded = false;
  let tangent = false;
  let group: EdgeGroup | undefined;
  let edgeVisibilityStyle: EdgeVisibilityStyle = "both";
  let modelLoaded = false;
  const primary = button("Body Select", scopes[0].icon);
  primary.setAttribute("aria-expanded", "false");
  const scopeButtons = scopes.map((item) => {
    const control = button(`${item.label} Select`, item.icon);
    control.addEventListener("click", () => onScope(item.scope));
    scopeOptions.append(control);
    return { ...item, control };
  });
  const optionButtons = options.map((item) => {
    const control = button(item.label, item.icon);
    control.addEventListener("click", () => {
      if (item.id === "tangent") {
        tangent = !tangent;
        render();
      } else {
        onGroup(item.id);
      }
    });
    additionalOptions.append(control);
    return { ...item, control };
  });
  const edgeStyleButtons = ([
    ["visible", "Edit Visible Lines"],
    ["hidden", "Edit Hidden Lines"],
  ] as const).map(([style, label]) => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "selection-overlay-edge-style";
    control.setAttribute("aria-label", label);
    control.setAttribute("title", label);
    control.setAttribute("data-style", style);
    control.addEventListener("click", () => {
      edgeVisibilityStyle = edgeVisibilityStyle === style ? "both" : style;
      onEdgeVisibilityStyle(edgeVisibilityStyle);
      render();
    });
    additionalOptions.append(control);
    return { style, label, control };
  });
  const edgeStyleIndicator = document.createElement("button");
  edgeStyleIndicator.type = "button";
  edgeStyleIndicator.className = "selection-overlay-edge-style-indicator";
  edgeStyleIndicator.addEventListener("click", () => {
    edgeVisibilityStyle = "both";
    onEdgeVisibilityStyle(edgeVisibilityStyle);
    render();
  });

  function render(): void {
    const current = scopes.find((item) => item.scope === scope)!;
    element.setAttribute("data-menu-expanded", String(expanded));
    primary.title = `${current.label} Select`;
    primary.setAttribute("aria-label", `${current.label} Select`);
    primary.setAttribute("data-active", "true");
    primary.setAttribute("aria-expanded", String(expanded));
    primary.querySelector("img")!.src = current.icon;
    scopeOptions.hidden = !expanded;
    additionalOptions.hidden = !expanded;
    bodyAction.hidden = scope !== "object";
    for (const item of scopeButtons) item.control.hidden = item.scope === scope;
    for (const item of optionButtons) {
      item.control.hidden = item.scope !== scope;
      item.control.disabled = item.id !== "tangent" && !modelLoaded;
      item.control.setAttribute("aria-pressed", String(item.id === "tangent" ? tangent : item.id === group));
    }
    for (const item of edgeStyleButtons) {
      item.control.hidden = scope !== "edge";
      item.control.disabled = !modelLoaded;
      item.control.setAttribute("aria-pressed", String(item.style === edgeVisibilityStyle));
    }
    const activeStyle = edgeStyleButtons.find((item) => item.style === edgeVisibilityStyle);
    edgeStyleIndicator.hidden = edgeVisibilityStyle === "both" || (expanded && scope === "edge");
    edgeStyleIndicator.setAttribute("data-style", edgeVisibilityStyle);
    if (activeStyle) {
      edgeStyleIndicator.setAttribute("aria-label", activeStyle.label);
      edgeStyleIndicator.setAttribute("title", activeStyle.label);
    }
  }

  primary.addEventListener("click", () => {
    expanded = !expanded;
    render();
  });
  element.append(scopeOptions, primary, additionalOptions);
  element.append(edgeStyleIndicator);
  render();
  return {
    element,
    get tangent() { return tangent; },
    setScope(value: SelectionScope) { scope = value; render(); },
    setGroup(value: EdgeGroup | undefined) { group = value; render(); },
    setEdgeVisibilityStyle(value: EdgeVisibilityStyle) { edgeVisibilityStyle = value; render(); },
    setModelLoaded(value: boolean) { modelLoaded = value; render(); },
  };
}
