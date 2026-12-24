import type { EdgeVisibilityRequest, EdgeVisibilityResult } from "./edge-visibility.ts";

export class EdgeVisibilityWorker {
  private pending = false;
  private wanted?: string;
  private ready?: { key: string; results: EdgeVisibilityResult[] };
  private failed = false;
  private readonly worker?: Worker;

  constructor(worker?: Worker) {
    this.worker = worker;
    if (!worker) {
      this.failed = true;
      return;
    }
    worker.onmessage = (event: MessageEvent<{ key: string; results: EdgeVisibilityResult[] }>) => {
      this.pending = false;
      if (event.data.key === this.wanted) this.ready = event.data;
    };
    worker.onerror = () => {
      this.pending = false;
      this.failed = true;
      worker.terminate();
    };
  }

  get(key: string, createRequest: () => EdgeVisibilityRequest): EdgeVisibilityResult[] | undefined {
    this.wanted = key;
    if (this.ready?.key === key) return this.ready.results;
    this.ready = undefined;
    if (!this.pending && !this.failed) {
      this.pending = true;
      try {
        this.worker!.postMessage(createRequest());
      } catch {
        this.pending = false;
        this.failed = true;
        this.worker?.terminate();
      }
    }
    return undefined;
  }

  dispose(): void {
    this.worker?.terminate();
  }
}
