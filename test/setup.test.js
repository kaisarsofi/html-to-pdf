import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import {
  acceptLayouts,
  LAYOUT_CONTENT_TYPE,
  LayoutError,
  packLayout,
  pdfFileName,
  pdfKey,
  storePdf,
  VERSION,
} from "../dist/server.js";
import { layoutFixture } from "./fixtures/layout.js";

const body = () => packLayout(layoutFixture());

function shelf() {
  const files = new Map();
  const calls = { find: 0, save: 0 };
  return {
    files,
    calls,
    find: async (key) => (calls.find++, files.get(key) ?? null),
    save: async (key, pdf) => {
      calls.save++;
      files.set(key, pdf);
      return pdf;
    },
  };
}

test("VERSION is the version in package.json", () => {
  assert.equal(VERSION, JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version);
});

test("pdfKey hashes the version, the parts and the body; the same input gives the same key", async () => {
  const bytes = await body();
  const expected = createHash("sha256").update(JSON.stringify([VERSION, "A title"])).update(bytes).digest("hex");
  assert.equal(await pdfKey(bytes, "A title"), expected);
  assert.notEqual(await pdfKey(bytes, "Another title"), expected);
  assert.equal(await pdfKey(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), "A title"), expected);
  assert.equal(await pdfKey('{"a":"é"}'), await pdfKey(new TextEncoder().encode('{"a":"é"}')));
});

test("pdfFileName keeps only what is safe in a path or a header", () => {
  assert.equal(pdfFileName("Kashmir – 5 days / 4 nights"), "Kashmir-5-days-4-nights.pdf");
  assert.equal(pdfFileName('../../etc/passwd"\r\nX: 1'), "etc-passwd-X-1.pdf");
  assert.equal(pdfFileName("कश्मीर", "itinerary"), "itinerary.pdf");
  assert.equal(pdfFileName("a".repeat(300)).length, 104);
});

test("storePdf writes a PDF once and returns the stored one after that", async () => {
  const store = shelf();
  const bytes = await body();
  const first = await storePdf(bytes, { title: "INV-1", ...store });
  const again = await storePdf(bytes, { title: "INV-1", ...store });

  assert.equal(first.created, true);
  assert.equal(again.created, false);
  assert.equal(again.key, first.key);
  assert.equal(again.stored, first.stored);
  assert.equal(store.calls.save, 1);
  const pdf = await PDFDocument.load(first.stored.bytes);
  assert.equal(pdf.getTitle(), "INV-1");
});

test("storePdf's title wins over the browser's and over config; other metadata is kept", async () => {
  const store = shelf();
  const { stored } = await storePdf(await body(), {
    title: "Mine",
    config: { metadata: { title: "Not this", author: "Northwind" } },
    ...store,
  });
  const pdf = await PDFDocument.load(stored.bytes);
  assert.equal(pdf.getTitle(), "Mine");
  assert.equal(pdf.getAuthor(), "Northwind");
});

test("storePdf refuses a body that is not a layout, and stores nothing", async () => {
  for (const bad of [undefined, null, {}, "", new Uint8Array(), "not json", '{"format":"other"}']) {
    const store = shelf();
    await assert.rejects(storePdf(bad, { title: "x", ...store }), LayoutError, `${bad}`);
    assert.equal(store.calls.save, 0);
  }
  const store = shelf();
  await assert.rejects(storePdf(await body(), { title: "x", limits: { maxPrims: 1 }, ...store }), LayoutError);
});

test("storePdf lets a storage failure through", async () => {
  const failing = { find: async () => null, save: async () => { throw new Error("bucket down"); } };
  await assert.rejects(storePdf(await body(), { title: "x", ...failing }), /bucket down/);
});

test("acceptLayouts registers one parser, for layouts only, with the limit", () => {
  const calls = [];
  acceptLayouts({ addContentTypeParser: (...args) => calls.push(args) }, 1234);
  const [[type, options, parser]] = calls;
  assert.equal(calls.length, 1);
  assert.equal(type, LAYOUT_CONTENT_TYPE);
  assert.deepEqual(options, { parseAs: "buffer", bodyLimit: 1234 });
  let parsed;
  parser(null, "bytes", (_error, value) => (parsed = value));
  assert.equal(parsed, "bytes");
});
