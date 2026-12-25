/**
 * What Node does natively for fonts: Brotli (WOFF2 files are Brotli inside; fontkit's own decoder
 * is JavaScript) and SHA-256, which names a font by its content so that a server parses the same
 * file once and not on every request. Absent in a browser, where neither is needed.
 */

export type NativeFontTools = {
  /** Throws when the data is invalid or decompresses to more than `maxBytes` (`Infinity`: any size). */
  brotli(bytes: Uint8Array, maxBytes: number): Uint8Array;
  sha256(bytes: Uint8Array): string;
};

let tools: Promise<NativeFontTools | null> | undefined;

async function load(): Promise<NativeFontTools | null> {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (!proc?.versions?.node) return null;
  try {
    const zlibName = "node:zlib";
    const cryptoName = "node:crypto";
    const bufferName = "node:buffer";
    const zlib = (await import(/* @vite-ignore */ /* webpackIgnore: true */ zlibName)) as {
      brotliDecompressSync(b: Uint8Array, o: { maxOutputLength: number }): Uint8Array;
    };
    const crypto = (await import(/* @vite-ignore */ /* webpackIgnore: true */ cryptoName)) as {
      createHash(name: string): { update(b: Uint8Array): { digest(encoding: "hex"): string } };
    };
    const { constants } = (await import(/* @vite-ignore */ /* webpackIgnore: true */ bufferName)) as {
      constants: { MAX_LENGTH: number };
    };
    return {
      // zlib takes 1 to the largest buffer there can be, and throws for Infinity.
      brotli: (bytes, maxBytes) =>
        zlib.brotliDecompressSync(bytes, { maxOutputLength: Math.min(constants.MAX_LENGTH, Math.max(1, maxBytes)) }),
      sha256: (bytes) => crypto.createHash("sha256").update(bytes).digest("hex"),
    };
  } catch {
    return null;
  }
}

export const nativeFontTools = (): Promise<NativeFontTools | null> => (tools ??= load());
