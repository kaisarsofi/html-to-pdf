/** The few parts of Node that /node-pool uses, so the package needs no @types/node. Not published. */

declare module "node:worker_threads" {
  export class Worker {
    constructor(
      file: URL,
      options?: { execArgv?: string[]; name?: string; resourceLimits?: { maxOldGenerationSizeMb?: number } },
    );
    postMessage(message: unknown, transfer?: ArrayBufferLike[]): void;
    on(event: "message", listener: (message: never) => void): this;
    on(event: "error", listener: (error: unknown) => void): this;
    on(event: "exit", listener: (code: number) => void): this;
    ref(): void;
    unref(): void;
    terminate(): Promise<number>;
  }
  export const parentPort: {
    postMessage(message: unknown, transfer?: ArrayBufferLike[]): void;
    on(event: "message", listener: (message: never) => void): unknown;
  } | null;
}

declare module "node:os" {
  const os: { availableParallelism?: () => number; cpus(): unknown[] };
  export default os;
}
