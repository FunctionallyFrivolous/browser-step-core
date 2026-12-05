export function getEdgeGroup(
  group: "hard" | "soft",
  visibleEdges: readonly number[],
  smoothEdges: readonly number[],
): number[] {
  const smooth = new Set(smoothEdges);
  return visibleEdges.filter((edgeIndex) => smooth.has(edgeIndex) === (group === "soft"));
}
