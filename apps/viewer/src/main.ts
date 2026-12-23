import {
  CommandManager,
  ModelSession,
  SelectionModel,
  StyleStateModel,
  ViewStateModel,
  type Command,
} from "@browser-step/core";
import {
  alignViewToNormal,
  createStepRenderer,
  DEFAULT_BACKGROUND_COLOR,
  type EdgeVisibilityStyle,
  type CameraProjection,
  type OrbitMode,
  type SelectionScope,
} from "@browser-step/renderer";
import { defaultSample, sampleModels } from "@browser-step/samples";
import { AppearanceEdit, updateEdgeStyleControls, updateFaceStyleControls } from "./selection-style";
import { getContourStyleTargets, getEdgeGroup, getEdgeGroupBodies } from "./edge-groups";
import { InputHistory, snapshotCommand } from "./history";
import { createSelectionOverlay, type EdgeGroup } from "./selection-overlay";

const app = document.querySelector<HTMLDivElement>("#app");

if (!app) {
  throw new Error("Viewer root element was not found.");
}

function setEdgeVisibilityStyle(value: EdgeVisibilityStyle): void {
  edgeVisibilityStyle = value;
  selectionOverlay.setEdgeVisibilityStyle(value);
  if (selectedEdgeGroup === "outline" || selectedEdgeGroup === "silhouette") {
    const silhouette = selectedEdgeGroup === "silhouette";
    updateEdgeStyleControls(
      styleControls,
      renderer.getBodyOutlineStyle(selectedOutlineIndices[0], silhouette),
    );
  } else {
    const edgeIndex = selectedEdgeIndices.values().next().value ??
      renderer.getEdgeIndicesForFaces(selection.selectedFaces)[0] ??
      renderer.getEdgeIndicesForFaces(
        getVisibleBodyIndices().flatMap((bodyIndex) => bodyFaces.get(bodyIndex) ?? []),
      )[0];
    updateEdgeStyleControls(
      styleControls,
      edgeIndex === undefined
        ? undefined
        : renderer.getEdgeStyle(edgeIndex, value === "both" ? "visible" : value),
    );
  }
  updateEdgeDashControl();
  syncControlValues();
}

const heading = document.createElement("h1");
heading.textContent = "STEP Model Viewer";

const fileInput = document.createElement("input");
fileInput.type = "file";
fileInput.accept = ".step,.stp";
fileInput.setAttribute("aria-label", "Load a STEP file");

const sampleSelect = document.createElement("select");
sampleSelect.setAttribute("aria-label", "Sample model");
const samplePlaceholder = document.createElement("option");
samplePlaceholder.value = "";
samplePlaceholder.textContent = "Select a sample model…";
sampleSelect.append(samplePlaceholder);
for (const sample of sampleModels) {
  const option = document.createElement("option");
  option.value = sample.name;
  option.textContent = sample.name;
  sampleSelect.append(option);
}

const fitButton = document.createElement("button");
fitButton.type = "button";
fitButton.textContent = "Fit model to view";
fitButton.disabled = true;

const transparentBackgroundControl = document.createElement("label");
const transparentBackgroundToggle = document.createElement("input");
transparentBackgroundToggle.type = "checkbox";
transparentBackgroundControl.append(transparentBackgroundToggle, "Transparent PNG background");

const squarePngControl = document.createElement("label");
const squarePngToggle = document.createElement("input");
squarePngToggle.type = "checkbox";
squarePngControl.append(squarePngToggle, "Square PNG");

const exportPngButton = document.createElement("button");
exportPngButton.type = "button";
exportPngButton.textContent = "Export PNG";
exportPngButton.disabled = true;

const snapViewButton = document.createElement("button");
snapViewButton.type = "button";
snapViewButton.textContent = "Snap View";
snapViewButton.setAttribute("aria-pressed", "false");
snapViewButton.disabled = true;

const saveViewButton = document.createElement("button");
saveViewButton.type = "button";
saveViewButton.textContent = "Save View";
saveViewButton.disabled = true;

const revertViewButton = document.createElement("button");
revertViewButton.type = "button";
revertViewButton.textContent = "Revert to Saved View";
revertViewButton.disabled = true;

const hideBodiesButton = document.createElement("button");
hideBodiesButton.type = "button";
const hideBodiesIcon = document.createElement("img");
hideBodiesIcon.src = new URL("./icons/iconL_hideBody.png", import.meta.url).href;
hideBodiesIcon.alt = "";
hideBodiesButton.append(hideBodiesIcon);
hideBodiesButton.disabled = true;

const undoButton = document.createElement("button");
undoButton.type = "button";
undoButton.textContent = "Undo";
undoButton.disabled = true;
const redoButton = document.createElement("button");
redoButton.type = "button";
redoButton.textContent = "Redo";
redoButton.disabled = true;

const projectionSelect = document.createElement("select");
projectionSelect.setAttribute("aria-label", "Camera projection");
for (const projection of ["orthographic", "perspective"] as const) {
  const option = document.createElement("option");
  option.value = projection;
  option.textContent = `${projection[0].toUpperCase()}${projection.slice(1)}`;
  projectionSelect.append(option);
}
projectionSelect.value = "orthographic";

const orbitModeControl = document.createElement("label");
const freeOrbitToggle = document.createElement("input");
freeOrbitToggle.type = "checkbox";
freeOrbitToggle.setAttribute("aria-label", "Free orbit controls");
orbitModeControl.append(freeOrbitToggle, "Free Orbit");

const occludedOutlinesControl = document.createElement("label");
const occludedOutlinesToggle = document.createElement("input");
occludedOutlinesToggle.type = "checkbox";
occludedOutlinesToggle.checked = true;
occludedOutlinesControl.append(occludedOutlinesToggle, "Include occluded outlines");

const lightingControl = document.createElement("label");
lightingControl.className = "shading-control";
const shadingSlider = document.createElement("input");
shadingSlider.type = "range";
shadingSlider.min = "0";
shadingSlider.max = "1";
shadingSlider.step = "0.01";
shadingSlider.value = "0";
shadingSlider.setAttribute("aria-label", "Model Shading");
const shadingValue = document.createElement("output");
shadingValue.value = "0%";
shadingValue.textContent = shadingValue.value;
lightingControl.append("Model Shading", shadingSlider, shadingValue);

const faceColorControl = document.createElement("label");
const faceColorInput = document.createElement("input");
faceColorInput.type = "color";
faceColorInput.setAttribute("aria-label", "Face color");
faceColorControl.append("Face color", faceColorInput);

const edgeColorControl = document.createElement("label");
const edgeColorInput = document.createElement("input");
edgeColorInput.type = "color";
edgeColorInput.value = "#000000";
edgeColorInput.setAttribute("aria-label", "Edge color");
edgeColorControl.append("Edge color", edgeColorInput);

const backgroundColorControl = document.createElement("label");
const backgroundColorInput = document.createElement("input");
backgroundColorInput.type = "color";
backgroundColorInput.value = `#${DEFAULT_BACKGROUND_COLOR.toString(16).padStart(6, "0")}`;
backgroundColorInput.setAttribute("aria-label", "Background color");
backgroundColorControl.append("Background color", backgroundColorInput);

const opacityControl = document.createElement("label");
const opacitySlider = document.createElement("input");
opacitySlider.type = "range";
opacitySlider.min = "0";
opacitySlider.max = "1";
opacitySlider.step = "0.01";
opacitySlider.value = "1";
opacitySlider.setAttribute("aria-label", "Model opacity");
const opacityValue = document.createElement("output");
opacityValue.value = "100%";
opacityValue.textContent = opacityValue.value;
opacityControl.append("Model opacity", opacitySlider, opacityValue);

const edgeThicknessControl = document.createElement("label");
edgeThicknessControl.className = "edge-thickness-control";
const edgeThicknessSlider = document.createElement("input");
edgeThicknessSlider.type = "range";
edgeThicknessSlider.min = "0";
edgeThicknessSlider.max = "10";
edgeThicknessSlider.step = "0.1";
edgeThicknessSlider.value = "1";
edgeThicknessSlider.setAttribute("aria-label", "Edge Line");
const edgeThicknessValue = document.createElement("output");
edgeThicknessValue.value = "1 px";
edgeThicknessValue.textContent = edgeThicknessValue.value;
edgeThicknessControl.append(
  "Edge Line",
  edgeThicknessSlider,
  edgeThicknessValue,
);

const edgeDashControl = document.createElement("label");
edgeDashControl.className = "edge-dash-control";
const edgeDashSlider = document.createElement("input");
edgeDashSlider.type = "range";
edgeDashSlider.min = "0";
edgeDashSlider.max = "20";
edgeDashSlider.step = "0.5";
edgeDashSlider.value = "0";
edgeDashSlider.setAttribute("aria-label", "Edge Dash");
const edgeDashValue = document.createElement("output");
edgeDashValue.value = "Solid";
edgeDashValue.textContent = edgeDashValue.value;
edgeDashControl.append("Edge Dash", edgeDashSlider, edgeDashValue);

const status = document.createElement("p");
status.className = "status";
status.setAttribute("aria-live", "polite");
status.textContent = "Choose a STEP file to display.";

const selectionStatus = document.createElement("p");
selectionStatus.className = "status";
selectionStatus.setAttribute("aria-live", "polite");
selectionStatus.textContent = "0 faces selected";

const viewport = document.createElement("div");
viewport.className = "viewport";
const selectionOverlay = createSelectionOverlay(document, changeSelectionScope, (group) => {
  if (selectedEdgeGroup === group) clearSelection();
  else selectEdgeGroup(group);
}, setEdgeVisibilityStyle, hideBodiesButton);
viewport.append(selectionOverlay.element);

const viewer = document.createElement("section");
viewer.className = "viewer";
viewer.append(heading, status, selectionStatus, viewport);

const controls = document.createElement("section");
controls.className = "controls";
controls.append(
  fileInput,
  sampleSelect,
  undoButton,
  redoButton,
  faceColorControl,
  edgeColorControl,
  backgroundColorControl,
  opacityControl,
  edgeThicknessControl,
  edgeDashControl,
  occludedOutlinesControl,
  projectionSelect,
  orbitModeControl,
  lightingControl,
  fitButton,
  transparentBackgroundControl,
  squarePngControl,
  exportPngButton,
  snapViewButton,
  saveViewButton,
  revertViewButton,
);

app.append(viewer, controls);

const session = new ModelSession();
const commandManager = new CommandManager();
const selection = new SelectionModel();
const style = new StyleStateModel();
const view = new ViewStateModel();
let hasInitialSavedView = false;
let selectionScope: SelectionScope = "object";
const selectedEdgeIndices = new Set<number>();
let selectedOutlineIndices: number[] = [];
let selectedEdgeGroup: EdgeGroup | undefined;
let edgeVisibilityStyle: EdgeVisibilityStyle = "both";
let globalEdgeDashSize = 0;
let bodyFaces = new Map<number, number[]>();
let hiddenBodies = new Set<number>();
let updatingViewFromRenderer = false;
let snappingView = false;
let planarNormals = new Map<number, [number, number, number]>();
const renderer = createStepRenderer(viewport, (faceIndex, bodyIndex, edgeIndex) => {
  if (snappingView) {
    const normal = faceIndex === undefined ? undefined : planarNormals.get(faceIndex);
    if (normal) {
      view.setState(alignViewToNormal(view.state, normal));
      setSnapViewMode(false);
    }
    return;
  }

  if (selectionScope === "edge") {
    if (edgeIndex === undefined) {
      clearSelection();
      return;
    } else {
      if (selectedEdgeGroup === "outline" || selectedEdgeGroup === "silhouette") clearSelection();
      else if (selectedEdgeGroup) {
        selectedEdgeGroup = undefined;
        selectionOverlay.setGroup(undefined);
      }
      const edges = selectionOverlay.tangent ? session.getTangentEdges(edgeIndex) : [edgeIndex];
      const shouldDeselect = edges.every((index) => selectedEdgeIndices.has(index));
      for (const index of edges) {
        if (shouldDeselect) selectedEdgeIndices.delete(index);
        else selectedEdgeIndices.add(index);
      }
      if (!shouldDeselect) updateSelectedEdgeControls(edgeIndex);
    }
    renderer.setSelectedEdges([...selectedEdgeIndices]);
    updateSelectionStatus();
    return;
  }

  if (selectedEdgeGroup === "outline" || selectedEdgeGroup === "silhouette") clearSelection();
  if (faceIndex === undefined) {
    clearSelection();
  } else if (selectionScope === "object") {
    const faces = bodyFaces.get(bodyIndex ?? faceIndex) ?? [faceIndex];
    const shouldDeselect = faces.every((index) => selection.selectedFaces.includes(index));
    selection.toggleAll(faces);
    if (!shouldDeselect) updateSelectedFaceControls(faceIndex);
  } else {
    const faces = selectionOverlay.tangent ? session.getTangentFaces(faceIndex) : [faceIndex];
    const shouldDeselect = faces.every((index) => selection.selectedFaces.includes(index));
    selection.toggleAll(faces);
    if (!shouldDeselect) updateSelectedFaceControls(faceIndex);
  }
}, (state) => {
  updatingViewFromRenderer = true;
  try {
    view.setState(state);
  } finally {
    updatingViewFromRenderer = false;
  }
});

function setSnapViewMode(enabled: boolean): void {
  snappingView = enabled;
  renderer.setFacePickingOnly(enabled);
  snapViewButton.setAttribute("aria-pressed", String(enabled));
  snapViewButton.textContent = enabled ? "Cancel Snap View (select a planar face)" : "Snap View";
}

view.subscribe((state) => {
  projectionSelect.value = state.projection;
  if (!updatingViewFromRenderer) renderer.setViewState(state);
});
renderer.setViewState(view.state);
style.subscribe((state) => {
  renderer.setStyleState(state);
});
const initialStyle = style.state;
faceColorInput.value = `#${initialStyle.faceColor.toString(16).padStart(6, "0")}`;
opacitySlider.value = String(initialStyle.opacity);
opacityValue.value = `${Math.round(initialStyle.opacity * 100)}%`;
opacityValue.textContent = opacityValue.value;
renderer.setStyleState(initialStyle);
selection.subscribe((selectedFaceIndices) => {
  renderer.setSelectedFaces(selectedFaceIndices);
  updateSelectionStatus();
  updateBodyVisibilityControl();
});

const styleControls = {
  faceColor: faceColorInput,
  opacity: opacitySlider,
  opacityValue,
  edgeColor: edgeColorInput,
  edgeThickness: edgeThicknessSlider,
  edgeThicknessValue,
  edgeDash: edgeDashSlider,
  edgeDashValue,
};

const historyControls = [
  faceColorInput, opacitySlider, opacityValue, edgeColorInput, edgeThicknessSlider,
  edgeThicknessValue, edgeDashSlider, edgeDashValue, shadingSlider, shadingValue,
];
let controlValues = historyControls.map((control) => [control.value, control.textContent ?? ""]);

function syncControlValues(): void {
  controlValues = historyControls.map((control) => [control.value, control.textContent ?? ""]);
}

function restoreControlValues(values: string[][]): void {
  values.forEach(([value, text], index) => {
    historyControls[index].value = value;
    historyControls[index].textContent = text;
  });
  syncControlValues();
}

function updateHistoryButtons(): void {
  undoButton.disabled = !commandManager.canUndo;
  redoButton.disabled = !commandManager.canRedo;
}

let lastCommand: Promise<void> = Promise.resolve();
function executeCommand(command: Command): void {
  lastCommand = commandManager.execute(command).then(updateHistoryButtons).catch((error: unknown) => {
    status.textContent = error instanceof Error ? error.message : "The action failed.";
  });
}

const inputHistory = new InputHistory(executeCommand);
const appearanceEdit = new AppearanceEdit(document, (editing, target) => {
  renderer.setAppearanceEditing(editing);
  if (!editing && target) inputHistory.finish(target);
});
document.addEventListener("pointerdown", (event) => inputHistory.finishOther(event.target), true);
document.addEventListener("focusin", (event) => inputHistory.finishOther(event.target));

function record<T>(capture: () => T, restore: (state: T) => void, change: () => void): void {
  executeCommand(snapshotCommand(capture, restore, () => {
    change();
    syncControlValues();
  }));
}

function restoreHiddenBodies(bodyIndices: number[]): void {
  hiddenBodies = new Set(bodyIndices);
  renderer.setHiddenBodies(bodyIndices);
  updateBodyVisibilityControl();
}

function recordVisibility(change: () => void): void {
  record(() => [...hiddenBodies], restoreHiddenBodies, change);
}

function captureAppearance() {
  return {
    renderer: renderer.captureAppearance(),
    style: style.state,
    globalEdgeDashSize,
    controls: controlValues.map((value) => [...value]),
  };
}

function restoreAppearance(state: ReturnType<typeof captureAppearance>): void {
  style.setState(state.style);
  globalEdgeDashSize = state.globalEdgeDashSize;
  renderer.restoreAppearance(state.renderer);
  restoreControlValues(state.controls);
}

function bindHistoryInput<T>(
  input: HTMLInputElement, capture: () => T, restore: (state: T) => void, change: () => void,
): void {
  input.addEventListener("input", () => inputHistory.preview(input, capture, restore, () => {
    change();
    syncControlValues();
  }));
  if (input.type !== "color") input.addEventListener("change", () => inputHistory.finish(input));
}

function bindAppearanceInput(input: HTMLInputElement, change: () => void): void {
  appearanceEdit.bind(input);
  bindHistoryInput(input, captureAppearance, restoreAppearance, change);
}

async function navigateHistory(direction: "undo" | "redo"): Promise<void> {
  try {
    inputHistory.finish();
    appearanceEdit.finish();
    await lastCommand;
    await commandManager[direction]();
    updateHistoryButtons();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "History navigation failed.";
  }
}

undoButton.addEventListener("click", () => void navigateHistory("undo"));
redoButton.addEventListener("click", () => void navigateHistory("redo"));
window.addEventListener("keydown", (event) => {
  const target = event.target;
  if (!(event.ctrlKey || event.metaKey) || event.altKey ||
      (target instanceof HTMLElement && (target.isContentEditable ||
        (target instanceof HTMLInputElement && ["text", "search", "number"].includes(target.type)) ||
        target instanceof HTMLTextAreaElement))) return;
  const key = event.key.toLowerCase();
  if (key !== "z" && key !== "y") return;
  event.preventDefault();
  void navigateHistory(key === "y" || event.shiftKey ? "redo" : "undo");
});

function updateSelectedFaceControls(faceIndex: number): void {
  updateFaceStyleControls(styleControls, renderer.getFaceStyle(faceIndex));
  updateEdgeStyleControls(
    styleControls,
    renderer.getFaceEdgeStyle(faceIndex, edgeVisibilityStyle === "both" ? "visible" : edgeVisibilityStyle),
  );
  syncControlValues();
}

function updateSelectedEdgeControls(edgeIndex: number): void {
  updateEdgeStyleControls(
    styleControls,
    renderer.getEdgeStyle(edgeIndex, edgeVisibilityStyle === "both" ? "visible" : edgeVisibilityStyle),
  );
  syncControlValues();
}

function updateSelectionStatus(): void {
  if (selectedEdgeGroup === "outline" || selectedEdgeGroup === "silhouette") {
    const count = selectedOutlineIndices.length;
    const name = selectedEdgeGroup === "silhouette" ? "silhouette" : "outline";
    selectionStatus.textContent = `${count} ${name}${count === 1 ? "" : "s"} selected`;
    return;
  }
  const faceCount = selection.selectedFaces.length;
  const edgeCount = selectedEdgeIndices.size;
  if ((selectionScope === "edge" && faceCount > 0) ||
      (selectionScope !== "edge" && edgeCount > 0)) {
    selectionStatus.textContent = `${faceCount} face${faceCount === 1 ? "" : "s"}, ${edgeCount} edge${edgeCount === 1 ? "" : "s"} selected`;
    return;
  }
  if (selectionScope === "edge") {
    const count = edgeCount;
    selectionStatus.textContent = `${count} edge${count === 1 ? "" : "s"} selected`;
  } else {
    const count = faceCount;
    selectionStatus.textContent = `${count} face${count === 1 ? "" : "s"} selected`;
  }
}

function clearSelection(): void {
  selectedEdgeGroup = undefined;
  selectionOverlay.setGroup(undefined);
  selectedOutlineIndices = [];
  renderer.setSelectedOutlines([]);
  renderer.setSelectedOutlines([], true);
  selectedEdgeIndices.clear();
  renderer.setSelectedEdges([]);
  selection.clear();
  updateSelectionStatus();
}

function getEdgeDashTargets(): { faces: readonly number[]; edges: number[] } {
  return selectionScope === "edge"
    ? { faces: [], edges: [...selectedEdgeIndices] }
    : { faces: selection.selectedFaces, edges: [] };
}

function updateEdgeDashControl(): void {
  if (selectedEdgeGroup === "outline" || selectedEdgeGroup === "silhouette") {
    updateEdgeStyleControls(styleControls, renderer.getBodyOutlineStyle(selectedOutlineIndices[0], selectedEdgeGroup === "silhouette"));
    return;
  }
  const { faces, edges } = getEdgeDashTargets();
  const visibleFaces = getVisibleBodyIndices().flatMap((bodyIndex) => bodyFaces.get(bodyIndex) ?? []);
  const modelEdges = renderer.getEdgeIndicesForFaces(visibleFaces);
  const sampleEdge = edges[0] ?? (faces.length > 0
    ? renderer.getEdgeIndicesForFaces(faces)[0]
    : modelEdges[0]);
  const style = sampleEdge === undefined
    ? undefined
    : renderer.getEdgeStyle(sampleEdge, edgeVisibilityStyle === "both" ? "visible" : edgeVisibilityStyle);
  const size = style?.dashSize ?? renderer.getEdgeDashSize(faces, edges) ?? globalEdgeDashSize;
  edgeDashSlider.value = String(size);
  edgeDashValue.value = size === 0 ? "Solid" : `${size} units`;
  edgeDashValue.textContent = edgeDashValue.value;
}

function getSelectedEdgeIndices(): number[] | undefined {
  if (selectionScope === "edge") {
    return selectedEdgeIndices.size > 0 ? [...selectedEdgeIndices] : undefined;
  }

  const selectedFaces = selection.selectedFaces;
  if (selectedFaces.length === 0) return undefined;
  const edgeIndices = renderer.getEdgeIndicesForFaces(selectedFaces);
  return edgeIndices.length > 0 ? edgeIndices : undefined;
}

function getSelectedBodyIndices(): number[] {
  const selectedFaces = new Set(selection.selectedFaces);
  return [...bodyFaces]
    .filter(([, faceIndices]) =>
      faceIndices.length > 0 &&
      faceIndices.every((faceIndex) => selectedFaces.has(faceIndex)),
    )
    .map(([bodyIndex]) => bodyIndex);
}

function updateBodyVisibilityControl(): void {
  const selectedBodies = getSelectedBodyIndices();
  const showAllBodies = selectedBodies.length === 0 && hiddenBodies.size > 0;
  const action = selectedBodies.length === 0 ? "Show All Bodies" : "Hide Body";
  hideBodiesButton.title = action;
  hideBodiesButton.setAttribute("aria-label", action);
  hideBodiesButton.disabled = selectedBodies.length === 0 && !showAllBodies;
}

function getVisibleBodyIndices(): number[] {
  return [...bodyFaces.keys()].filter((bodyIndex) => !hiddenBodies.has(bodyIndex));
}

function setContourStyle(style: { color?: number; thickness?: number; dashSize?: number }): void {
  const hasSelection = selectionScope === "edge"
    ? selectedEdgeIndices.size > 0
    : selection.selectedFaces.length > 0;
  const { bodies, silhouette } = getContourStyleTargets(
    selectedEdgeGroup, getVisibleBodyIndices(), selectionScope === "edge" ? [] : getSelectedBodyIndices(),
    hasSelection, selectedOutlineIndices,
  );
  renderer.setBodyOutlineStyle(style, bodies, silhouette);
}

hideBodiesButton.addEventListener("click", () => recordVisibility(() => {
  const selectedBodies = getSelectedBodyIndices();
  if (selectedBodies.length > 0) {
    for (const bodyIndex of selectedBodies) hiddenBodies.add(bodyIndex);
    renderer.setHiddenBodies([...hiddenBodies]);
    selection.clear();
  } else if (hiddenBodies.size > 0) {
    hiddenBodies.clear();
    renderer.setHiddenBodies([]);
  }
  updateBodyVisibilityControl();
}));

function changeSelectionScope(scope: SelectionScope): void {
  if (scope !== "edge" && edgeVisibilityStyle !== "both") {
    setEdgeVisibilityStyle("both");
  }
  if (selectedEdgeGroup === "outline" || selectedEdgeGroup === "silhouette") clearSelection();
  else if (selectedEdgeGroup) {
    selectedEdgeGroup = undefined;
    selectionOverlay.setGroup(undefined);
  }
  const previousScope = selectionScope;
  selectionScope = scope;
  selectionOverlay.setScope(scope);
  if (previousScope === "face" && selectionScope === "edge") {
    let firstAddedEdge: number | undefined;
    for (const edgeIndex of renderer.getEdgeIndicesForFaces(selection.selectedFaces)) {
      if (!selectedEdgeIndices.has(edgeIndex) && firstAddedEdge === undefined) firstAddedEdge = edgeIndex;
      selectedEdgeIndices.add(edgeIndex);
    }
    renderer.setSelectedEdges([...selectedEdgeIndices]);
    if (firstAddedEdge !== undefined) updateSelectedEdgeControls(firstAddedEdge);
  }
  renderer.setSelectionScope(selectionScope);
  updateSelectionStatus();
}

fitButton.addEventListener("click", renderer.fitToView);
exportPngButton.addEventListener("click", () => {
  try {
    const link = document.createElement("a");
    link.download = "step-view.png";
    link.href = renderer.exportPng(transparentBackgroundToggle.checked, squarePngToggle.checked);
    link.click();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "The PNG could not be exported.";
  }
});
snapViewButton.addEventListener("click", () => setSnapViewMode(!snappingView));
saveViewButton.addEventListener("click", () => view.saveBookmark("saved-view"));
revertViewButton.addEventListener("click", () => view.restoreBookmark("saved-view"));
projectionSelect.addEventListener("change", () => {
  const projection: CameraProjection =
    projectionSelect.value === "perspective" ? "perspective" : "orthographic";
  record(() => view.state.projection, (state) => renderer.setProjection(state), () => renderer.setProjection(projection));
});
freeOrbitToggle.addEventListener("change", () => {
  const mode: OrbitMode = freeOrbitToggle.checked ? "free" : "constrained";
  renderer.setOrbitMode(mode);
});
occludedOutlinesToggle.addEventListener("change", () => {
  renderer.setIncludeOccludedOutlines(occludedOutlinesToggle.checked);
});
bindAppearanceInput(shadingSlider, () => {
  const intensity = Number(shadingSlider.value);
  renderer.setShadingIntensity(intensity, getSelectedBodyIndices());
  shadingValue.value = `${Math.round(intensity * 100)}%`;
  shadingValue.textContent = shadingValue.value;
});
bindAppearanceInput(faceColorInput, () => {
  const color = Number.parseInt(faceColorInput.value.slice(1), 16);
  const selectedFaces = selection.selectedFaces;
  renderer.setFaceColor(color, selectedFaces);
  if (selectedFaces.length === 0) {
    style.setState({ ...style.state, faceColor: color });
  }
});
bindAppearanceInput(edgeColorInput, () => {
  const color = Number.parseInt(edgeColorInput.value.slice(1), 16);
  if (!selectedEdgeGroup || ((selectedEdgeGroup === "hard" || selectedEdgeGroup === "soft") && selectedEdgeIndices.size > 0)) {
    renderer.setEdgeColor(color, selection.selectedFaces, [...selectedEdgeIndices], edgeVisibilityStyle);
  }
  if (edgeVisibilityStyle === "both") setContourStyle({ color });
});
let backgroundColor = DEFAULT_BACKGROUND_COLOR;
function setBackgroundColor(value: number): void {
  backgroundColor = value;
  backgroundColorInput.value = `#${value.toString(16).padStart(6, "0")}`;
  renderer.setBackgroundColor(value);
}
bindHistoryInput(backgroundColorInput, () => backgroundColor, setBackgroundColor, () => {
  setBackgroundColor(Number.parseInt(backgroundColorInput.value.slice(1), 16));
});
bindAppearanceInput(opacitySlider, () => {
  const opacity = Number(opacitySlider.value);
  const selectedFaces = selection.selectedFaces;
  renderer.setFaceOpacity(opacity, selectedFaces);
  opacityValue.value = `${Math.round(opacity * 100)}%`;
  opacityValue.textContent = opacityValue.value;
  if (selectedFaces.length === 0) {
    style.setState({ ...style.state, opacity });
  }
});
bindAppearanceInput(edgeThicknessSlider, () => {
  const thickness = Number(edgeThicknessSlider.value);
  const targetEdgeIndices = getSelectedEdgeIndices();
  if (!selectedEdgeGroup || ((selectedEdgeGroup === "hard" || selectedEdgeGroup === "soft") && selectedEdgeIndices.size > 0)) {
    renderer.setEdgeThickness(thickness, targetEdgeIndices, edgeVisibilityStyle);
  }
  if (edgeVisibilityStyle === "both") setContourStyle({ thickness });
  edgeThicknessValue.value = `${thickness} px`;
  edgeThicknessValue.textContent = edgeThicknessValue.value;
});
bindAppearanceInput(edgeDashSlider, () => {
  const size = Number(edgeDashSlider.value);
  const { faces, edges } = getEdgeDashTargets();
  if (!selectedEdgeGroup || ((selectedEdgeGroup === "hard" || selectedEdgeGroup === "soft") && edges.length > 0)) {
    renderer.setEdgeDashSize(size, faces, edges, edgeVisibilityStyle);
  }
  if (edgeVisibilityStyle === "both") setContourStyle({ dashSize: size });
  if (!selectedEdgeGroup && faces.length === 0 && edges.length === 0) globalEdgeDashSize = size;
  updateEdgeDashControl();
});
function selectEdgeGroup(group: EdgeGroup): void {
  const targetBodies = getEdgeGroupBodies(getVisibleBodyIndices(), getSelectedBodyIndices());
  const targetFaces = targetBodies.flatMap((bodyIndex) => bodyFaces.get(bodyIndex) ?? []);
  const targetEdges = renderer.getEdgeIndicesForFaces(targetFaces);
  setSnapViewMode(false);
  clearSelection();
  if ((group === "outline" || group === "silhouette") && edgeVisibilityStyle !== "both") {
    setEdgeVisibilityStyle("both");
  }
  selectedEdgeGroup = group;
  selectionOverlay.setGroup(group);
  if (group === "outline" || group === "silhouette") {
    const targetBodySet = new Set(targetBodies);
    selectedOutlineIndices = renderer.getBodyOutlines().filter((bodyIndex) => targetBodySet.has(bodyIndex));
    renderer.setSelectedOutlines(selectedOutlineIndices, group === "silhouette");
    updateEdgeStyleControls(styleControls, renderer.getBodyOutlineStyle(selectedOutlineIndices[0], group === "silhouette"));
    syncControlValues();
  } else {
    for (const edgeIndex of getEdgeGroup(group, targetEdges, session.getSmoothEdges())) {
      selectedEdgeIndices.add(edgeIndex);
    }
    const firstEdge = selectedEdgeIndices.values().next().value;
    if (firstEdge !== undefined) updateSelectedEdgeControls(firstEdge);
  }
  renderer.setSelectedEdges([...selectedEdgeIndices]);
  updateSelectionStatus();
}

fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  if (!file) return;

  sampleSelect.value = "";
  await loadModel(file.name, () => file.arrayBuffer());
  fileInput.value = "";
});

sampleSelect.addEventListener("change", () => {
  const sample = sampleModels.find(({ name }) => name === sampleSelect.value);
  if (sample) void loadSampleModel(sample.name);
});

async function loadModel(name: string, readData: () => Promise<ArrayBuffer>): Promise<void> {
  fileInput.disabled = true;
  sampleSelect.disabled = true;
  status.textContent = `Loading ${name}…`;

  try {
    await session.load(await readData());
    inputHistory.cancel();
    appearanceEdit.finish();
    commandManager.clear();
    updateHistoryButtons();
    const meshes = session.tessellation;
    setSnapViewMode(false);
    planarNormals = new Map(
      meshes.flatMap((mesh) => mesh.planarNormal ? [[mesh.faceIndex, mesh.planarNormal] as const] : []),
    );
    selection.clear();
    selectedEdgeGroup = undefined;
    selectionOverlay.setGroup(undefined);
    selectedOutlineIndices = [];
    selectedEdgeIndices.clear();
    renderer.setSelectedEdges([]);
    updateSelectionStatus();
    bodyFaces = new Map();
    for (const mesh of meshes) {
      const bodyIndex = mesh.bodyIndex ?? mesh.faceIndex;
      const faces = bodyFaces.get(bodyIndex) ?? [];
      faces.push(mesh.faceIndex);
      bodyFaces.set(bodyIndex, faces);
    }
    hiddenBodies = new Set();
    updateBodyVisibilityControl();
    renderer.renderMeshes(meshes, style.state);
    selectionOverlay.setModelLoaded(true);
    updateEdgeDashControl();
    syncControlValues();
    fitButton.disabled = false;
    exportPngButton.disabled = false;
    snapViewButton.disabled = false;
    if (!hasInitialSavedView) {
      view.saveBookmark("saved-view");
      hasInitialSavedView = true;
      saveViewButton.disabled = false;
      revertViewButton.disabled = false;
    }
    status.textContent =
      `${name} — ${session.bodyCount} bodies, ${session.faceCount} faces`;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "The STEP file could not be loaded.";
  } finally {
    fileInput.disabled = false;
    sampleSelect.disabled = false;
  }
}

async function loadSampleModel(name: string): Promise<void> {
  const sample = sampleModels.find((model) => model.name === name);
  if (!sample) return;

  await loadModel(sample.name, async () => {
    const response = await fetch(sample.url);
    if (!response.ok) {
      throw new Error(`The sample model ${sample.name} could not be loaded.`);
    }
    return response.arrayBuffer();
  });
}

if (defaultSample) {
  sampleSelect.value = defaultSample.name;
  void loadSampleModel(defaultSample.name);
}
