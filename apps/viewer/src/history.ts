import type { Command } from "@browser-step/core";

export function snapshotCommand<T>(
  capture: () => T,
  restore: (state: T) => void,
  change: () => void,
): Command {
  let before: T;
  let after: T;
  let initialized = false;
  return {
    execute() {
      if (initialized) {
        restore(after);
      } else {
        before = capture();
        change();
        after = capture();
        initialized = true;
      }
    },
    undo() { restore(before); },
    isNoop() { return JSON.stringify(before) === JSON.stringify(after); },
  };
}
