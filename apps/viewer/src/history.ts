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

export class InputHistory {
  private active?: { target: EventTarget; finish: () => void };
  private readonly commit: (command: Command) => void;

  constructor(commit: (command: Command) => void) {
    this.commit = commit;
  }

  preview<T>(target: EventTarget, capture: () => T, restore: (state: T) => void, change: () => void): void {
    if (this.active && this.active.target !== target) this.finish();
    if (!this.active) {
      const before = capture();
      this.active = {
        target,
        finish: () => {
          const after = capture();
          let firstExecution = true;
          this.commit({
            execute() {
              if (firstExecution) firstExecution = false;
              else restore(after);
            },
            undo() { restore(before); },
            isNoop() { return JSON.stringify(before) === JSON.stringify(after); },
          });
        },
      };
    }
    change();
  }

  finish(target?: EventTarget): void {
    if (!this.active || (target && this.active.target !== target)) return;
    const active = this.active;
    this.active = undefined;
    active.finish();
  }

  finishOther(target: EventTarget | null): void {
    if (this.active && this.active.target !== target) this.finish();
  }

  cancel(): void {
    this.active = undefined;
  }
}
