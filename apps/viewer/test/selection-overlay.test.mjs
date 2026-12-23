import assert from "node:assert/strict";
import { test } from "node:test";
import { createSelectionOverlay } from "../src/selection-overlay.ts";

class Element extends EventTarget {
  children = [];
  attributes = {};
  classList = { add() {} };
  hidden = false;
  disabled = false;
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes[name] = value; }
  querySelector(name) { return name === "img" ? this.children[0] : null; }
  click() { if (!this.disabled) this.dispatchEvent(new Event("click")); }
}

function setup() {
  const document = { createElement: () => new Element() };
  const scopes = [];
  const groups = [];
  const edgeStyles = [];
  const bodyAction = new Element();
  bodyAction.setAttribute("aria-label", "Hide Body");
  const overlay = createSelectionOverlay(document, (scope) => {
    scopes.push(scope);
    overlay.setScope(scope);
  }, (group) => {
    groups.push(group);
    overlay.setGroup(group);
  }, (style) => edgeStyles.push(style), bodyAction);
  const [scopeOptions, primary, options, edgeStyleIndicator] = overlay.element.children;
  const find = (label) => [...scopeOptions.children, ...options.children]
    .find((button) => button.attributes["aria-label"] === label);
  return {
    overlay, primary, scopeOptions, options, bodyAction, edgeStyleIndicator,
    find, scopes, groups, edgeStyles,
  };
}

test("scope menu starts collapsed and updates primary and available options", () => {
  const { primary, scopeOptions, options, bodyAction, edgeStyleIndicator, find, scopes } = setup();
  assert.equal(primary.attributes["aria-label"], "Body Select");
  assert.equal(primary.attributes["aria-expanded"], "false");
  assert.equal(primary.attributes["data-active"], "true");
  assert.match(primary.children[0].src, /iconL_bodySelect\.png$/);
  assert.equal(scopeOptions.hidden, true);
  assert.equal(options.hidden, true);
  assert.ok([...scopeOptions.children, ...options.children]
    .filter((button) => button.children.length > 0)
    .every((button) => /iconL_.*\.png$/.test(button.children[0].src)));
  primary.click();
  assert.equal(primary.attributes["aria-expanded"], "true");
  assert.equal(find("Body Select").hidden, true);
  assert.equal(find("Face Select").hidden, false);
  assert.equal(find("Outline Select").hidden, true);
  assert.equal(find("Silhouette Edge Group Select").hidden, true);
  assert.equal(find("Edit Visible Lines").hidden, true);
  assert.equal(find("Edit Hidden Lines").hidden, true);
  assert.equal(bodyAction.hidden, false);
  assert.equal(find("Tangent Face Select").hidden, true);
  find("Face Select").click();
  assert.deepEqual(scopes, ["face"]);
  assert.equal(primary.attributes["aria-label"], "Face Select");
  assert.equal(primary.attributes["data-active"], "true");
  assert.equal(find("Face Select").hidden, true);
  assert.equal(find("Body Select").hidden, false);
  assert.equal(find("Outline Select").hidden, true);
  assert.equal(find("Silhouette Edge Group Select").hidden, true);
  assert.equal(bodyAction.hidden, true);
  assert.equal(find("Edit Visible Lines").hidden, true);
  assert.equal(edgeStyleIndicator.hidden, true);
  assert.equal(find("Tangent Face Select").hidden, false);
  primary.click();
  assert.equal(scopeOptions.hidden, true);
  assert.equal(options.hidden, true);
});

test("edge style buttons toggle their scope and retain a full-size indicator across selection scopes", () => {
  const { overlay, primary, find, groups, edgeStyles, edgeStyleIndicator } = setup();
  assert.equal(find("Outline Select").disabled, true);
  overlay.setModelLoaded(true);
  assert.equal(find("Outline Select").disabled, false);
  overlay.setScope("edge");
  assert.equal(find("Edit Visible Lines").hidden, false);
  assert.equal(find("Edit Hidden Lines").hidden, false);
  assert.equal(edgeStyleIndicator.hidden, true);
  find("Edit Hidden Lines").click();
  assert.deepEqual(edgeStyles, ["hidden"]);
  assert.equal(find("Edit Hidden Lines").attributes["aria-pressed"], "true");
  assert.equal(edgeStyleIndicator.hidden, false);
  assert.equal(edgeStyleIndicator.attributes["data-style"], "hidden");

  primary.click();
  assert.equal(edgeStyleIndicator.hidden, true);
  assert.equal(find("Edit Hidden Lines").hidden, false);
  primary.click();
  assert.equal(edgeStyleIndicator.hidden, false);
  primary.click();
  assert.equal(edgeStyleIndicator.hidden, true);
  find("Edit Hidden Lines").click();
  assert.deepEqual(edgeStyles, ["hidden", "both"]);
  assert.equal(find("Edit Hidden Lines").attributes["aria-pressed"], "false");
  assert.equal(edgeStyleIndicator.hidden, true);

  find("Edit Visible Lines").click();
  assert.deepEqual(edgeStyles, ["hidden", "both", "visible"]);
  assert.equal(find("Edit Visible Lines").attributes["aria-pressed"], "true");

  find("Outline Select").click();
  assert.deepEqual(groups, ["outline"]);
  assert.equal(find("Outline Select").attributes["aria-pressed"], "true");
  overlay.setGroup(undefined);
  assert.equal(find("Outline Select").attributes["aria-pressed"], "false");
  overlay.setScope("object");
  assert.equal(edgeStyleIndicator.hidden, false);
  assert.equal(edgeStyleIndicator.attributes["data-style"], "visible");
  assert.equal(edgeStyleIndicator.attributes["aria-label"], "Edit Visible Lines");
  edgeStyleIndicator.click();
  assert.deepEqual(edgeStyles, ["hidden", "both", "visible", "both"]);
  assert.equal(edgeStyleIndicator.hidden, true);

  overlay.setScope("edge");
  find("Edit Hidden Lines").click();
  assert.deepEqual(edgeStyles, ["hidden", "both", "visible", "both", "hidden"]);
  assert.equal(edgeStyleIndicator.hidden, true);
  overlay.setScope("face");
  assert.equal(find("Edit Hidden Lines").hidden, true);
  assert.deepEqual(edgeStyles, ["hidden", "both", "visible", "both", "hidden"]);
  assert.equal(edgeStyleIndicator.hidden, false);
  assert.equal(edgeStyleIndicator.attributes["data-style"], "hidden");
  edgeStyleIndicator.click();
  assert.deepEqual(edgeStyles, ["hidden", "both", "visible", "both", "hidden", "both"]);
  assert.equal(edgeStyleIndicator.hidden, true);
  overlay.setScope("edge");
  find("Edit Visible Lines").click();
  assert.deepEqual(edgeStyles, ["hidden", "both", "visible", "both", "hidden", "both", "visible"]);
  overlay.setScope("face");
  assert.equal(edgeStyleIndicator.hidden, false);
  assert.equal(edgeStyleIndicator.attributes["data-style"], "visible");
  find("Tangent Face Select").click();
  assert.equal(overlay.tangent, true);
  assert.equal(find("Tangent Face Select").attributes["aria-pressed"], "true");
  overlay.setScope("edge");
  assert.equal(edgeStyleIndicator.hidden, true);
  assert.equal(find("Outline Select").hidden, false);
  assert.equal(find("Silhouette Edge Group Select").hidden, false);
  assert.equal(find("Hide Body").hidden, true);
  assert.equal(find("Tangent Edge Select").hidden, false);
  assert.equal(find("Tangent Edge Select").attributes["aria-pressed"], "true");
  assert.equal(find("Hard Edges Group Select").hidden, false);
  assert.equal(find("Soft Edges Group Select").hidden, false);
  find("Tangent Edge Select").click();
  assert.equal(overlay.tangent, false);
  find("Soft Edges Group Select").click();
  assert.deepEqual(groups, ["outline", "soft"]);
  assert.equal(find("Soft Edges Group Select").attributes["aria-pressed"], "true");
});
