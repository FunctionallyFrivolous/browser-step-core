import assert from "node:assert/strict";
import { test } from "node:test";
import { getContourStyleTargets, getEdgeGroup, getEdgeGroupBodies } from "../src/edge-groups.ts";

test("hard and soft groups partition visible edges using kernel smooth indices", () => {
  const visible = [0, 1, 2, 4];
  const smooth = [1, 3, 4];
  assert.deepEqual(getEdgeGroup("soft", visible, smooth), [1, 4]);
  assert.deepEqual(getEdgeGroup("hard", visible, smooth), [0, 2]);
  assert.deepEqual(getEdgeGroup("soft", [], smooth), []);
  assert.deepEqual(getEdgeGroup("hard", visible, []), visible);
});

test("edge groups target selected visible bodies or all visible bodies when none are selected", () => {
  const visibleBodies = [0, 1, 3];
  assert.deepEqual(getEdgeGroupBodies(visibleBodies, []), [0, 1, 3]);
  assert.deepEqual(getEdgeGroupBodies(visibleBodies, [1]), [1]);
  assert.deepEqual(getEdgeGroupBodies(visibleBodies, [3, 0]), [0, 3]);
  assert.deepEqual(getEdgeGroupBodies(visibleBodies, [1, 2]), [1]);
  assert.deepEqual(getEdgeGroupBodies(visibleBodies, [2]), []);
  assert.deepEqual(getEdgeGroupBodies([], []), []);
});

test("contour edits target silhouettes globally or by body, and outlines only when explicitly selected", () => {
  const targets = (group, selectedBodies = [], hasSelection = false, selectedContours = []) =>
    getContourStyleTargets(group, [0, 1, 3], selectedBodies, hasSelection, selectedContours);
  assert.deepEqual(targets(undefined), { bodies: [0, 1, 3], silhouette: true });
  assert.deepEqual(targets(undefined, [1, 2], true), { bodies: [1], silhouette: true });
  assert.deepEqual(targets(undefined, [], true), { bodies: [], silhouette: true });
  assert.deepEqual(targets("hard", [], false, [1]), { bodies: [], silhouette: true });
  assert.deepEqual(targets("soft", [], false, [1]), { bodies: [], silhouette: true });
  assert.deepEqual(targets("outline", [], false, [1, 3]), { bodies: [1, 3], silhouette: false });
  assert.deepEqual(targets("silhouette", [], false, [1, 3]), { bodies: [1, 3], silhouette: true });
});
