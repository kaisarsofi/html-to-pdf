/**
 * A layout gzipped for the trip to the server. Layout JSON is very repetitive (the same keys and
 * styles on every word), so it shrinks about tenfold: a 4 MB layout of a 5000-row table travels as
 * a few hundred KB. Uses the platform's CompressionStream (every current browser, Node 18+).
 */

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
 * Text of a packed (or plain UTF-8) layout. Refuses more than `maxBytes` once unpacked, so a small
 * upload cannot expand into gigabytes.
 */
export async function unpackLayout(bytes: Uint8Array, maxBytes: number): Promise<string> {
  if (!isGzip(bytes)) {
    if (bytes.length > maxBytes) throw new Error(`html-to-pdf: the layout is larger than ${maxBytes} bytes`);
    return new TextDecoder().decode(bytes);
  }
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`html-to-pdf: the layout unpacks to more than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}
