export function getEdgeGroupBodies(
  visibleBodies: readonly number[],
  selectedBodies: readonly number[],
): number[] {
  if (selectedBodies.length === 0) return [...visibleBodies];
  const selected = new Set(selectedBodies);
  return visibleBodies.filter((bodyIndex) => selected.has(bodyIndex));
}

export function getContourStyleTargets(
  group: "hard" | "soft" | "outline" | "silhouette" | undefined,
  visibleBodies: readonly number[],
  selectedBodies: readonly number[],
  hasSelection: boolean,
  selectedContours: readonly number[],
): { bodies: number[]; silhouette: boolean } {
  if (group === "outline" || group === "silhouette") {
    return { bodies: [...selectedContours], silhouette: group === "silhouette" };
  }
  if (group) return { bodies: [], silhouette: true };
  return {
    bodies: hasSelection ? visibleBodies.filter((body) => selectedBodies.includes(body)) : [...visibleBodies],
    silhouette: true,
  };
}

export function getEdgeGroup(
  group: "hard" | "soft",
  visibleEdges: readonly number[],
  smoothEdges: readonly number[],
): number[] {
  const smooth = new Set(smoothEdges);
  return visibleEdges.filter((edgeIndex) => smooth.has(edgeIndex) === (group === "soft"));
}
