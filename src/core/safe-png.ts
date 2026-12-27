/**
 * pdf-lib's PNG decoder (UPNG) trusts its input: a text chunk can send it into an endless loop, every
 * frame of an animation is decoded before it is refused, and it reads the size from whichever IHDR
 * comes last. So it is only given a PNG rebuilt from the chunks that make the picture, once they have
 * been checked.
 */

const SIGNATURE = 8;
/** What pdf-lib needs to draw: the size, the colours and the pixels. */
const KEPT = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const broken = () => new Error("the PNG is damaged");

export async function safePng(bytes: Uint8Array): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, SIGNATURE)];
  const data: Uint8Array[] = [];
  let header: { height: number; rowBytes: number } | null = null;
  let ended = false;
  for (let at = SIGNATURE; !ended && at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    const end = at + 12 + length;
    if (end > bytes.length) throw broken();
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (type === "acTL" || type === "fcTL" || type === "fdAT") throw new Error("Animated PNGs are not supported");
    // One IHDR, and first: the size checked against the limits is then the size decoded.
    if ((type === "IHDR") !== (header === null)) throw broken();
    if (type === "IHDR") {
      if (length !== 13) throw broken();
      const width = view.getUint32(at + 8);
      const height = view.getUint32(at + 12);
      const depth = bytes[at + 16]!;
      const channels = CHANNELS[bytes[at + 17]!];
      if (!width || !height || !channels || ![1, 2, 4, 8, 16].includes(depth)) throw broken();
      header = { height, rowBytes: Math.ceil((width * channels * depth) / 8) };
    }
    if (type === "IDAT") data.push(bytes.subarray(at + 8, end - 4));
    if (KEPT.has(type)) parts.push(bytes.subarray(at, end));
    ended = type === "IEND";
    at = end;
  }
  if (!header || !data.length) throw broken();
  // Twice the rows and their filter bytes is room to spare, interlaced or not.
  await checkInflatedSize(data, 2 * (header.rowBytes + 2) * header.height + 1024);
  if (!ended) parts.push(new Uint8Array([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]));
  return join(parts);
}

/**
 * Refuses pixel data that unpacks to far more than the picture's size needs. Reads the bytes UPNG
 * reads: past the two of the header and short of the four of the checksum, neither of which it checks.
 */
async function checkInflatedSize(data: Uint8Array[], max: number): Promise<void> {
  const packed = join(data).subarray(2, -4);
  const tooMuch = () => new Error("the PNG holds far more data than its size needs");
  // Node's own zlib where there is one: Node 18 has no "deflate-raw" stream.
  const name = "node:zlib";
  const zlib = (await import(/* @vite-ignore */ /* webpackIgnore: true */ name).catch(() => null)) as {
    inflateRawSync?(bytes: Uint8Array, options: { maxOutputLength: number }): Uint8Array;
  } | null;
  if (zlib?.inflateRawSync) {
    try {
      zlib.inflateRawSync(packed, { maxOutputLength: Math.min(max, 2 ** 31 - 1) });
    } catch (error) {
      throw (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? tooMuch() : broken();
    }
    return;
  }
  if (typeof DecompressionStream === "undefined") return;
  const reader = new Blob([packed as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let total = 0;
  for (;;) {
    const part = await reader.read().catch(() => {
      throw broken();
    });
    if (part.done) return;
    total += part.value.length;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw tooMuch();
    }
  }
}

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
