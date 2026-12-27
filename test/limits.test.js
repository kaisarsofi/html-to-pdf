/**
 * Every limit: its default, raising, lowering and switching it off, and what a caller is told. Also
 * uploads cut off on the way, which must be the client's error and not the server's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import zlib from "node:zlib";
import {
  acceptLayouts,
  createPdfHandler,
  createPdfResponder,
  DEFAULT_LIMITS,
  LayoutError,
  nodePdfHandler,
  packLayout,
  pdfFileName,
  renderLayout,
  storePdf,
  unpackLayout,
  validateLayout,
} from "../dist/server.js";
import { htmlToPdf } from "../dist/lite.js";
import { resolveConfig } from "../dist/config.js";
import { declaredSize } from "../dist/fonts/fontkit-adapter.js";
import { nativeFontTools } from "../dist/fonts/native.js";
import { layoutFixture } from "./fixtures/layout.js";

const INTER = "node_modules/@fontsource/inter/files/inter-latin-400-normal";
const noStore = { title: "x", find: async () => null, save: async () => assert.fail("nothing may be stored") };
const refusal = (pattern) => (error) => {
  assert.ok(error instanceof LayoutError, `${error?.stack ?? error}`);
  assert.match(error.message, pattern);
  return true;
};

/** A packed layout of over 100 KB: random words do not compress well. */
async function largeBody() {
  const layout = layoutFixture(1500);
  for (const p of layout.prims) if (p.type === "text") p.text = randomBytes(60).toString("base64");
  const bytes = await packLayout(layout);
  assert.ok(bytes.length > 60_000, `${bytes.length}`);
  return bytes;
}

// ---- uploads that are cut off or too large --------------------------------------------------------

test("a cut-off, damaged or too large upload is a LayoutError everywhere", async () => {
  const bytes = await largeBody();
  const damaged = bytes.slice();
  damaged.fill(0xff, 200, 400);
  for (const [name, body] of [["cut", bytes.slice(0, 50_000)], ["header only", bytes.slice(0, 10)], ["damaged", damaged]]) {
    const told = refusal(/incomplete or damaged|valid JSON/);
    await assert.rejects(renderLayout(body), told, name);
    await assert.rejects(renderLayout(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)), told, name);
    await assert.rejects(storePdf(body, noStore), told, name);
    await assert.rejects(unpackLayout(body, 1e9), told, name);
  }
  const tooLarge = refusal(/larger than the limit of 1000 bytes; raise limits\.maxLayoutBytes/);
  await assert.rejects(renderLayout(bytes, { limits: { maxLayoutBytes: 1000 } }), tooLarge);
  await assert.rejects(storePdf(zlib.gunzipSync(bytes), { ...noStore, limits: { maxLayoutBytes: 1000 } }), tooLarge);
  const bomb = zlib.gzipSync(Buffer.alloc(DEFAULT_LIMITS.maxLayoutBytes + 1, 32));
  await assert.rejects(renderLayout(new Uint8Array(bomb)), refusal(/raise limits\.maxLayoutBytes/));
});

test("the handlers answer 4xx, with the reason, for uploads that are cut off or over a limit", async () => {
  const bytes = await largeBody();
  const cases = [
    [bytes.slice(0, 50_000), {}, 400, /incomplete or damaged/],
    [bytes, { limits: { maxLayoutBytes: 1000 } }, 400, /limits\.maxLayoutBytes/],
    [bytes, { options: () => ({ limits: { maxPages: 1 } }) }, 400, /limits\.maxPages/],
    [bytes, { maxBodyBytes: 1000 }, 413, /1000 bytes.*maxBodyBytes/],
  ];
  for (const [body, options, status, reason] of cases) {
    const failures = [];
    const all = { ...options, onError: (e) => failures.push(e) };
    const answers = [];
    const web = await createPdfHandler(all)(new Request("http://x/", { method: "POST", body }));
    answers.push([web.status, await web.text()]);
    const plain = await createPdfResponder(all).respond(body, null);
    answers.push([plain.status, String(plain.body)]);
    const server = http.createServer(nodePdfHandler(all)).listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/`, { method: "POST", body });
      answers.push([res.status, await res.text()]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
    for (const [got, text] of answers) {
      assert.equal(got, status, text);
      assert.match(JSON.parse(text).error, reason);
    }
    assert.equal(failures.length, 0);
  }
});

// ---- each limit -----------------------------------------------------------------------------------

const link = (extra) => ({ type: "link", x: 0, y: 0, w: 10, h: 10, alpha: 1, href: "https://example.com", ...extra });
const vector = (count) => ({
  type: "vector", x: 0, y: 0, w: 10, h: 10, alpha: 1, userToPx: { sx: 1, sy: 1, tx: 0, ty: 0 },
  shapes: Array.from({ length: count }, () => ({
    segments: [{ op: "M", x: 0, y: 0 }, { op: "L", x: 5, y: 5 }], matrix: [1, 0, 0, 1, 0, 0],
    fill: { r: 0, g: 0, b: 0, a: 1 }, stroke: null, strokeWidth: 0,
  })),
});

/** For each limit, a layout holding `n` of what it counts. */
const holding = {
  maxPrims: (l, n) => { while (l.prims.length < n) l.prims.push({ ...l.prims[0] }); },
  maxWidth: (l, n) => { l.width = n; },
  maxHeight: (l, n) => { l.height = n; },
  maxShapes: (l, n) => { l.prims.push(vector(n)); },
  maxEntries: (l, n) => { l.breaks = Array.from({ length: n }, (_, i) => i); },
  maxTextLength: (l, n) => { l.prims[0].text = "a".repeat(n); },
  maxLabelLength: (l, n) => { l.title = "a".repeat(n); },
  maxLinkLength: (l, n) => { l.prims.push(link({ href: `https://example.com/${"a".repeat(n - 20)}` })); },
};

test("each limit refuses one more than it allows, naming itself, and can be raised or switched off", () => {
  for (const [name, fill] of Object.entries(holding)) {
    const make = (n) => {
      const layout = layoutFixture(2);
      fill(layout, n);
      return JSON.stringify(layout);
    };
    const own = name === "maxWidth" || name === "maxHeight" ? 5000 : 50;
    validateLayout(make(own), { [name]: own });
    assert.throws(() => validateLayout(make(own + 1), { [name]: own }), refusal(new RegExp(`limit of ${own}; raise limits\\.${name}$`)), name);
    const max = DEFAULT_LIMITS[name];
    validateLayout(make(max));
    const over = make(max + 1);
    assert.throws(() => validateLayout(over), refusal(new RegExp(`raise limits\\.${name}$`)), name);
    validateLayout(over, { [name]: max + 1 });
    validateLayout(over, { [name]: Infinity });
  }
});

test("header, footer, watermark, metadata, headings and alt text share maxLabelLength", () => {
  const long = "a".repeat(DEFAULT_LIMITS.maxLabelLength + 1);
  for (const config of [
    { page: { header: long } },
    { page: { footer: { left: long } } },
    { page: { watermark: long } },
    { page: { watermark: { text: long } } },
    { metadata: { author: long } },
    { metadata: { keywords: ["ok", long] } },
  ]) {
    const layout = { ...layoutFixture(1), config };
    assert.throws(() => validateLayout(layout), refusal(/raise limits\.maxLabelLength/), JSON.stringify(Object.keys(config)));
    validateLayout(layout, { maxLabelLength: Infinity });
  }
  const layout = layoutFixture(1);
  layout.headings = [{ level: 1, y: 0, text: long }];
  assert.throws(() => validateLayout(layout), refusal(/raise limits\.maxLabelLength/));
});

test("maxPages and field values can be raised and switched off", async () => {
  const body = JSON.stringify(layoutFixture(500));
  await assert.rejects(renderLayout(body, { limits: { maxPages: 2 } }), refusal(/more than 2 pages.*raise limits\.maxPages/));
  const { pageCount } = await renderLayout(body, { limits: { maxPages: Infinity } });
  assert.ok(pageCount > 2);
  const fields = { total: "x".repeat(10_001) };
  const missing = { requireFields: false, fields };
  await assert.rejects(renderLayout(body, missing), refusal(/field "total" has 10001.*raise limits\.maxTextLength/));
  await renderLayout(body, { ...missing, limits: { maxTextLength: Infinity } });
});

test("every limit switched off at once still renders, packed or not", async () => {
  const limits = Object.fromEntries(Object.keys(DEFAULT_LIMITS).map((k) => [k, Infinity]));
  const fonts = [{ family: "Inter", weight: 400, bytes: new Uint8Array(readFileSync(`${INTER}.woff2`)) }];
  for (const body of [await packLayout(layoutFixture(5)), new TextEncoder().encode(JSON.stringify(layoutFixture(5)))]) {
    const { warnings, pageCount } = await renderLayout(body, { limits, fonts });
    assert.equal(pageCount, 1);
    assert.deepEqual(warnings, []);
  }
  const native = await nativeFontTools();
  assert.equal(native.brotli(zlib.brotliCompressSync(Buffer.alloc(1000)), Infinity).length, 1000);
});

test("a font that unpacks to more than maxUnpackedFontBytes refuses the document", async () => {
  for (const ext of ["woff", "woff2"]) {
    const bytes = new Uint8Array(readFileSync(`${INTER}.${ext}`));
    assert.ok(declaredSize(bytes) > bytes.length && declaredSize(bytes) < 1_000_000, `${ext}: ${declaredSize(bytes)}`);
    const layout = layoutFixture(1);
    for (const s of layout.styles) s.fontFamily = "Inter";
    const fonts = [{ family: "Inter", weight: 400, bytes }];
    await renderLayout(layout, { fonts });
    // Remembered from the line above, and still refused.
    await assert.rejects(
      renderLayout(layout, { fonts, limits: { maxUnpackedFontBytes: 1000 } }),
      refusal(/raise limits\.maxUnpackedFontBytes/),
    );
  }
  assert.equal(declaredSize(new Uint8Array(3)), 0);
  assert.equal(declaredSize(new TextEncoder().encode("wOF2")), 0);
});

// ---- who decides, and mistakes --------------------------------------------------------------------

test("a layout cannot change the limits", async () => {
  const layout = layoutFixture(500);
  layout.limits = { maxPages: Infinity };
  layout.config = { limits: { maxPages: Infinity }, maxPages: Infinity };
  await assert.rejects(renderLayout(JSON.stringify(layout), { limits: { maxPages: 2 } }), refusal(/limits\.maxPages/));
});

test("the handler's limits apply to every request, and a request's own win one by one", async () => {
  const body = await packLayout(layoutFixture(500));
  const status = async (options) => (await createPdfResponder(options).respond(body, null)).status;
  assert.equal(await status({ limits: { maxPages: 2 } }), 400);
  assert.equal(await status({ limits: { maxPages: 2 }, options: () => ({ limits: { maxPages: Infinity } }) }), 200);
  assert.equal(await status({ limits: { maxPages: 2 }, options: () => ({ limits: { maxFonts: 1, maxPages: undefined } }) }), 400);
  assert.equal(await status({ maxBodyBytes: Infinity, concurrency: Infinity, maxQueue: Infinity }), 200);
});

test("a value that is not a limit is reported, and undefined keeps the default", async () => {
  for (const bad of [-1, NaN, "50", null, {}]) {
    const mistake = { name: "RangeError", message: /must be a number of 0 or more, or Infinity/ };
    assert.throws(() => validateLayout(layoutFixture(1), { maxPrims: bad }), mistake);
    await assert.rejects(renderLayout(layoutFixture(1), { limits: { maxPages: bad } }), mistake);
    await assert.rejects(htmlToPdf("<p>x</p>", { limits: { maxPages: bad } }), mistake);
    await assert.rejects(htmlToPdf("<p>x</p>", { maxPages: bad }), mistake);
    for (const key of ["maxBodyBytes", "concurrency", "maxQueue"]) assert.throws(() => createPdfHandler({ [key]: bad }), mistake);
    assert.throws(() => nodePdfHandler({ limits: { maxFonts: bad } }), mistake);
    assert.throws(() => acceptLayouts({ addContentTypeParser() {} }, bad), mistake);
    assert.throws(() => resolveConfig({ images: { maxSvgShapes: bad } }), mistake);
  }
  validateLayout(layoutFixture(5), { maxPrims: undefined });
});

test("acceptLayouts takes Infinity, and pdfFileName a longer length", () => {
  let limit;
  acceptLayouts({ addContentTypeParser: (_type, options) => (limit = options.bodyLimit) }, Infinity);
  assert.ok(Number.isInteger(limit) && limit > 1e15);
  assert.equal(pdfFileName("a".repeat(300)).length, 104);
  assert.equal(pdfFileName("a".repeat(300), "document", 200).length, 204);
  assert.equal(pdfFileName("a".repeat(300), "document", Infinity).length, 304);
});

test("a page whose margins leave no room is refused at once", async () => {
  const layout = { ...layoutFixture(5), config: { page: { size: { width: 100, height: 100 }, margin: 60 } } };
  await assert.rejects(renderLayout(layout), refusal(/margins leave no room/));
});

test("lite: pages, SVG elements and image pixels, up and down", async () => {
  const pages = '<p style="break-after:page">x</p>'.repeat(12);
  await assert.rejects(htmlToPdf(pages, { limits: { maxPages: 10 } }), refusal(/raise limits\.maxPages/));
  assert.ok((await htmlToPdf(pages, { maxPages: 10, limits: { maxPages: Infinity } })).pageCount >= 12);
  const svg = `<svg width="100" height="20">${'<rect width="1" height="1"/>'.repeat(30)}</svg>`;
  const warned = async (limits) => (await htmlToPdf(svg, { limits })).warnings.join();
  assert.match(await warned({ maxShapes: 10 }), /limits\.maxShapes/);
  assert.equal(await warned({ maxShapes: Infinity }), "");
  const png = layoutFixture(1).images.i0;
  const img = `<img src="data:image/png;base64,${png}" width="10" height="10">`;
  assert.match((await htmlToPdf(img, { limits: { maxImagePixels: 0 } })).warnings.join(), /limits\.maxImagePixels/);
  assert.deepEqual((await htmlToPdf(img, { limits: { maxImagePixels: Infinity } })).warnings, []);
});

// ---- what is published ----------------------------------------------------------------------------

test("the build holds no file its source does not", () => {
  const generated = new Set(["download/download-worker.js", "headless/measure.js"]);
  const stale = readdirSync("dist", { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".js") && !generated.has(f) && !existsSync(`src/${f.replace(/\.js$/, ".ts")}`));
  assert.deepEqual(stale, []);
  assert.ok(!existsSync("dist/fonts/data/noto-sans-regular.js") && !existsSync("dist/fonts/data/noto-sans-bold.js"));
});
