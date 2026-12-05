import assert from "node:assert/strict";
import { test } from "node:test";
import { getEdgeGroup } from "../src/edge-groups.ts";

test("hard and soft groups partition visible edges using kernel smooth indices", () => {
  const visible = [0, 1, 2, 4];
  const smooth = [1, 3, 4];
  assert.deepEqual(getEdgeGroup("soft", visible, smooth), [1, 4]);
  assert.deepEqual(getEdgeGroup("hard", visible, smooth), [0, 2]);
  assert.deepEqual(getEdgeGroup("soft", [], smooth), []);
  assert.deepEqual(getEdgeGroup("hard", visible, []), visible);
});
