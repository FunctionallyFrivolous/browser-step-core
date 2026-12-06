export function getEdgeGroupBodies(
  visibleBodies: readonly number[],
  selectedBodies: readonly number[],
): number[] {
  if (selectedBodies.length === 0) return [...visibleBodies];
  const selected = new Set(selectedBodies);
  return visibleBodies.filter((bodyIndex) => selected.has(bodyIndex));
}

export function getEdgeGroup(
  group: "hard" | "soft",
  visibleEdges: readonly number[],
  smoothEdges: readonly number[],
): number[] {
  const smooth = new Set(smoothEdges);
  return visibleEdges.filter((edgeIndex) => smooth.has(edgeIndex) === (group === "soft"));
}
