/** What each thread of `createPdfPool()` runs: takes a job, writes its PDF, sends the bytes back. */

import { parentPort } from "node:worker_threads";
import type { PdfResult } from "./config.js";
import { htmlToPdf } from "./lite.js";
import type { PoolJob, PoolReply } from "./node-pool.js";
import { renderLayout } from "./render-layout.js";

const port = parentPort;
if (!port) throw new Error("html-to-pdf: pool-worker.js is started by createPdfPool(), not imported");

const run = (job: PoolJob): Promise<PdfResult> =>
  job.kind === "html" ? htmlToPdf(job.input, job.options) : renderLayout(job.input, job.options);

port.on("message", async (job: PoolJob) => {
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
