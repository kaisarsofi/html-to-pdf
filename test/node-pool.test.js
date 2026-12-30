/** PDFs on worker threads: the same PDFs, a server that keeps answering, and every way a job can fail. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createPdfPool, PdfPoolError, LayoutError } from "../dist/node-pool.js";
import { htmlToPdf } from "../dist/lite.js";
import { createPdfHandler, packLayout, renderLayout, storePdf } from "../dist/server.js";
import { layoutFixture } from "./fixtures/layout.js";

const table = (rows) => `<table>${"<tr><td>Some words</td><td>123</td></tr>".repeat(rows)}</table>`;
const SLOW = table(10_000);
const isPdf = (bytes) => Buffer.from(bytes.subarray(0, 5)).toString() === "%PDF-";
const code = (c) => (e) => e instanceof PdfPoolError && e.code === c;
/** The same PDF. Its creation date differs, and so compresses to a few bytes more or less. */
function same({ bytes, ...rest }, { bytes: expected, ...expectedRest }) {
  assert.deepEqual(rest, expectedRest);
  assert.ok(isPdf(bytes) && Math.abs(bytes.length - expected.length) <= 16, `${bytes.length} bytes, not ${expected.length}`);
}

async function withPool(options, run) {
  const pool = createPdfPool(options);
  try {
    await run(pool);
  } finally {
    await pool.close();
  }
}

test("a pool writes the PDFs the main thread writes", () =>
  withPool({ threads: 2 }, async (pool) => {
    const html = "<h1>Invoice {{n}}</h1><img src='x.png'>";
    const options = { data: { n: 42 }, page: { size: "A5" } };
    same(await pool.htmlToPdf(html, options), await htmlToPdf(html, options));

    const layout = layoutFixture(80);
    const expected = await renderLayout(layout);
    const packed = await packLayout(layout);
    const before = packed.slice();
    for (const input of [layout, JSON.stringify(layout), packed, Buffer.from(packed)]) {
      same(await pool.renderLayout(input), expected);
    }
    assert.deepEqual(packed, before, "the caller's bytes are left alone");
  }));

test("template values with methods print as they do without a pool", () =>
  withPool({ threads: 1 }, async (pool) => {
    class Decimal {
      toString() {
        return "12.50";
      }
    }
    // An "[object Object]" for each would take more lines, so more pages.
    const html = "{{#each items}}<p>{{this}} {{this}} {{this}} {{this}} {{this}} {{this}} {{this}} {{this}}</p>{{/each}}";
    const options = { data: { items: Array(60).fill(new Decimal()), unused: () => 1 } };
    const pdf = await pool.htmlToPdf(html, options);
    same(pdf, await htmlToPdf(html, options));
    assert.notEqual(pdf.pageCount, (await htmlToPdf(html, { data: { items: Array(60).fill({}) } })).pageCount);
  }));

const PNG = Buffer.from(layoutFixture(1).images.i0, "base64");

test("an `images` function is asked for each image once, on the main thread", () =>
  withPool({ threads: 1 }, async (pool) => {
    const html = "<img src='a.png'><img src='b.png'><img src='a.png'><img src='none.png'>";
    const loader = (asked) => async (src) => {
      asked.push(src);
      await new Promise((r) => setTimeout(r, 5));
      return src === "none.png" ? null : PNG;
    };
    const asked = [];
    const pdf = await pool.htmlToPdf(html, { images: loader(asked) });
    assert.deepEqual(asked.sort(), ["a.png", "b.png", "none.png"]);
    same(pdf, await htmlToPdf(html, { images: loader([]) }));
    assert.ok(Buffer.from(pdf.bytes).includes("/Image"));
    assert.ok(PNG.length > 0, "the loader's bytes are left alone");

    const mine = new (class NotFound extends Error {})("no such image");
    await assert.rejects(pool.htmlToPdf(html, { images: () => { throw mine; } }), (e) => e === mine);
    await assert.rejects(pool.htmlToPdf(html, { images: () => Promise.reject(mine) }), (e) => e === mine);
    assert.ok(isPdf((await pool.htmlToPdf("next")).bytes));
  }));

test("an image that never comes is a timeout, and the pool carries on", () =>
  withPool({ threads: 1, timeoutMs: 500 }, async (pool) => {
    let late;
    const stuck = pool.htmlToPdf("<img src='a.png'>", { images: () => new Promise((r) => (late = r)) });
    await assert.rejects(stuck, code("timeout"));
    late(PNG);
    assert.ok(isPdf((await pool.htmlToPdf("next")).bytes));
  }));

test("a bundle that lost the thread's file uses the installed one", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "html-to-pdf-"));
  try {
    const outfile = path.join(dir, "bundle.mjs");
    await build({ entryPoints: ["dist/node-pool.js"], outfile, bundle: true, format: "esm", platform: "node", logLevel: "error" });
    const { createPdfPool: bundled } = await import(pathToFileURL(outfile).href);
    const body = await packLayout(layoutFixture(5));
    const pool = bundled({ threads: 2 });
    const pdfs = await Promise.all([pool.htmlToPdf("a"), pool.renderLayout(body), pool.htmlToPdf("c"), pool.htmlToPdf("d")]);
    await pool.close();
    for (const { bytes } of pdfs) assert.ok(isPdf(bytes));

    // Nowhere to be found: the reason is given, and nothing waits forever.
    const cwd = process.cwd();
    const lost = bundled({ threads: 2 });
    process.chdir(dir);
    try {
      const failed = await Promise.allSettled([lost.htmlToPdf("a"), lost.htmlToPdf("b"), lost.htmlToPdf("c")]);
      for (const { reason } of failed) assert.match(reason.message, /serverExternalPackages/);
      await lost.close();
    } finally {
      process.chdir(cwd);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the main thread stays free while a long PDF is written", () =>
  withPool({ threads: 1 }, async (pool) => {
    await pool.htmlToPdf("warm");
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const { pageCount } = await pool.htmlToPdf(SLOW);
    clearInterval(timer);
    assert.ok(pageCount > 50);
    // On the main thread this is a handful at most.
    assert.ok(ticks > 20, `${ticks} ticks`);
  }));

test("past maxQueue a PDF is refused at once, and the others are written", () =>
  withPool({ threads: 1, maxQueue: 1 }, async (pool) => {
    const jobs = [pool.htmlToPdf("a"), pool.htmlToPdf("b")];
    await assert.rejects(pool.htmlToPdf("c"), code("busy"));
    for (const { bytes } of await Promise.all(jobs)) assert.ok(isPdf(bytes));
    assert.ok(isPdf((await pool.htmlToPdf("d")).bytes));
  }));

test("a PDF over timeoutMs is stopped, and the pool carries on", () =>
  withPool({ threads: 1, timeoutMs: 3000 }, async (pool) => {
    const slow = pool.htmlToPdf(table(200_000), { limits: { maxPages: Infinity } });
    const next = pool.htmlToPdf("next");
    await assert.rejects(slow, code("timeout"));
    assert.ok(isPdf((await next).bytes));
  }));

test("a thread that runs out of memory fails its own PDF only", () =>
  withPool({ threads: 1, maxMemoryMb: 64 }, async (pool) => {
    const big = pool.htmlToPdf(table(200_000), { limits: { maxPages: Infinity } });
    const next = pool.htmlToPdf("next");
    await assert.rejects(big, (e) => code("crashed")(e) && /maxMemoryMb/.test(e.message));
    assert.ok(isPdf((await next).bytes));
  }));

test("errors keep their class and message", () =>
  withPool({ threads: 1 }, async (pool) => {
    const message = (run) => run().then(() => assert.fail("no error"), (e) => e.message);
    await assert.rejects(pool.renderLayout("{}"), LayoutError);
    assert.equal(await message(() => pool.renderLayout("{}")), await message(() => renderLayout("{}")));
    await assert.rejects(pool.htmlToPdf(null), TypeError);
    await assert.rejects(pool.htmlToPdf("a", { limits: { maxPages: -1 } }), RangeError);
  }));

test("what cannot be sent to a thread is refused with a reason", () =>
  withPool({ threads: 1 }, async (pool) => {
    await assert.rejects(pool.htmlToPdf("a", { fontkit: {} }), /`fontkit`/);
    await assert.rejects(pool.renderLayout("{}", { fields: { a: () => 1 } }), /cannot be sent/);
    assert.ok(isPdf((await pool.htmlToPdf("still works")).bytes));
  }));

test("close() finishes accepted PDFs and refuses new ones", async () => {
  const pool = createPdfPool({ threads: 1 });
  const jobs = [pool.htmlToPdf("a"), pool.htmlToPdf("b")];
  const done = pool.close();
  await assert.rejects(pool.htmlToPdf("c"), code("closed"));
  await done;
  for (const { bytes } of await Promise.all(jobs)) assert.ok(isPdf(bytes));
  await pool.close();
  await createPdfPool().close();
});

test("an idle pool does not keep the process running", () => {
  const url = new URL("../dist/node-pool.js", import.meta.url).href;
  const script = `import { createPdfPool } from ${JSON.stringify(url)};
    const pool = createPdfPool({ threads: 2 });
    const { pageCount } = await pool.htmlToPdf("a");
    await createPdfPool().renderLayout("{}", { fields: { a: () => 1 } }).catch(() => {});
    console.log(pageCount);`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { timeout: 20_000, encoding: "utf8" });
  assert.equal(out.trim(), "1");
});

test("mistakes in the setup show at once", () => {
  for (const bad of [{ threads: 0 }, { threads: 1.5 }, { threads: Infinity }, { maxQueue: -1 }, { timeoutMs: "5" }, { maxMemoryMb: 0 }]) {
    assert.throws(() => createPdfPool(bad), RangeError, JSON.stringify(bad));
  }
});

test("the handler and storePdf write on the pool they are given", () =>
  withPool({ threads: 1, maxQueue: 0 }, async (pool) => {
    const body = await packLayout(layoutFixture(5));
    const post = (handler, content = body) => handler(new Request("http://x/", { method: "POST", body: content }));
    let used = 0;
    const counted = { renderLayout: (...args) => (used++, pool.renderLayout(...args)) };
    const handler = createPdfHandler({ pool: counted });

    const ok = await post(handler);
    assert.equal(ok.status, 200);
    assert.ok(isPdf(new Uint8Array(await ok.arrayBuffer())));
    assert.equal((await post(handler, "{}")).status, 400);

    const { stored } = await storePdf(body, { title: "T", pool: counted, find: () => null, save: async (_key, pdf) => pdf.bytes });
    assert.ok(isPdf(stored));
    assert.equal(used, 3);

    const busy = pool.htmlToPdf(SLOW);
    assert.equal((await post(handler)).status, 503);
    await busy;
  }));

test("a timeout in the handler is a 500 that onError hears about", () =>
  withPool({ threads: 1, timeoutMs: 1 }, async (pool) => {
    const errors = [];
    const handler = createPdfHandler({ pool, onError: (e) => errors.push(e) });
    const answer = await handler(new Request("http://x/", { method: "POST", body: await packLayout(layoutFixture(5)) }));
    assert.equal(answer.status, 500);
    assert.ok(code("timeout")(errors[0]));
  }));
