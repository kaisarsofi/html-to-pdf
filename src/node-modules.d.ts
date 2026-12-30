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
  export const isMainThread: boolean;
  export const parentPort: {
    postMessage(message: unknown, transfer?: ArrayBufferLike[]): void;
    on(event: "message", listener: (message: never) => void): unknown;
  } | null;
}

declare module "node:module" {
  export function createRequire(from: string): { resolve(id: string): string };
}

declare module "node:url" {
  export function pathToFileURL(path: string): URL;
}

declare module "node:process" {
  export function cwd(): string;
}

declare module "node:os" {
  const os: { availableParallelism?: () => number; cpus(): unknown[] };
  export default os;
}
