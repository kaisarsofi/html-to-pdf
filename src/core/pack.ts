/**
 * A layout gzipped for the trip to the server. Layout JSON is very repetitive (the same keys and
 * styles on every word), so it shrinks about tenfold: a 4 MB layout of a 5000-row table travels as
 * a few hundred KB. Uses the platform's CompressionStream (every current browser, Node 18+).
 */

import { DEFAULT_LIMITS, LayoutError, limitOf } from "./limits.js";
import type { PdfLayout } from "./wire.js";

const GZIP = [0x1f, 0x8b];

/** The layout as gzipped JSON, ready to send (`fetch(url, { method: 'POST', body })`). */
export async function packLayout(layout: PdfLayout): Promise<Uint8Array> {
  const json = new TextEncoder().encode(JSON.stringify(layout));
  const stream = new Blob([json as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const isGzip = (bytes: Uint8Array): boolean => bytes[0] === GZIP[0] && bytes[1] === GZIP[1];

/**
 * Text of a packed (or plain UTF-8) layout. Refuses more than `maxBytes` (`limits.maxLayoutBytes`)
 * once unpacked, so a small upload cannot expand into gigabytes. Throws `LayoutError` for that, and
 * for an upload that was cut off or damaged on its way.
 */
export async function unpackLayout(bytes: Uint8Array, maxBytes?: number): Promise<string> {
  const max = limitOf("maxBytes", maxBytes, DEFAULT_LIMITS.maxLayoutBytes);
  const tooLarge = () => new LayoutError(`it is larger than the limit of ${max} bytes; raise limits.maxLayoutBytes`);
  if (!isGzip(bytes)) {
    if (bytes.length > max) throw tooLarge();
    return decode(bytes);
  }
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let part: Awaited<ReturnType<typeof reader.read>>;
    try {
      part = await reader.read();
    } catch {
      throw new LayoutError("the upload is incomplete or damaged (it does not unpack)");
    }
    if (part.done) break;
    total += part.value.length;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(part.value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return decode(all);
}

/** With the limit raised or off, a layout can still be longer than the runtime's longest string. */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder().decode(bytes);
  } catch {
    throw new LayoutError(`its ${bytes.length} bytes are more than this JavaScript runtime can hold as text`);
  }
}
