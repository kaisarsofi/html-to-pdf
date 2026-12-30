/** What each thread of `createPdfPool()` runs: takes a job, writes its PDF, sends the bytes back. */

import { parentPort } from "node:worker_threads";
import type { PdfResult } from "./config.js";
import { htmlToPdf } from "./lite.js";
import type { PoolImage, PoolJob, PoolReply } from "./node-pool.js";
import { renderLayout } from "./render-layout.js";

const port = parentPort;
if (!port) throw new Error("html-to-pdf: pool-worker.js is started by createPdfPool(), not imported");

/** Images asked for and not here yet, by `src`: a document asks for each once. */
const awaited = new Map<string, { resolve(bytes: Uint8Array | null): void; reject(error: Error): void }>();

const askForImage = (src: string) =>
  new Promise<Uint8Array | null>((resolve, reject) => {
    awaited.set(src, { resolve, reject });
    port.postMessage({ imageSrc: src } satisfies PoolReply);
  });

function run(job: PoolJob): Promise<PdfResult> {
  if (job.kind === "layout") return renderLayout(job.input, { ...job.options, pool: false });
  return htmlToPdf(job.input, { ...job.options, pool: false, ...(job.asksForImages ? { images: askForImage } : {}) });
}

port.on("message", async (job: PoolJob | PoolImage) => {
  if (job.kind === "image") {
    const image = awaited.get(job.src);
    awaited.delete(job.src);
    if (job.failed) image?.reject(new Error("the image could not be loaded"));
    else image?.resolve(job.bytes);
    return;
  }
  awaited.clear();
  let reply: PoolReply;
  try {
    const pdf = await run(job);
    // Moved to the other thread, not copied, so it must be all there is in its buffer.
    const whole = pdf.bytes.byteLength === pdf.bytes.buffer.byteLength;
    reply = { pdf: whole ? pdf : { ...pdf, bytes: pdf.bytes.slice() } };
  } catch (error) {
    // An Error loses its class on the way: send what is needed to make it again.
    const e = error instanceof Error ? error : new Error(String(error));
    reply = { error: { name: e.name, message: e.message, stack: e.stack } };
  }
  port.postMessage(reply, "pdf" in reply ? [reply.pdf.bytes.buffer] : []);
});

port.postMessage({ ready: true } satisfies PoolReply);
