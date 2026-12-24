import { calculateEdgeVisibility, type EdgeVisibilityRequest } from "./edge-visibility.ts";

self.onmessage = (event: MessageEvent<EdgeVisibilityRequest>) => {
  self.postMessage({ key: event.data.key, results: calculateEdgeVisibility(event.data) });
};
