import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  renderLayout,
  validateLayout,
  LayoutError,
  LAYOUT_FORMAT,
  LAYOUT_VERSION,
} from "../dist/server.js";
import { planPages, computePageBreaks } from "../dist/core/page-breaker.js";
import { fillTemplate } from "../dist/core/layout-writer.js";

// A 2x2 red PNG and a 1x1 JPEG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwyBNBAwQBkoAAB8CAj9d0eEPAAAAABJRU5ErkJggg==";
const JPG =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

const style = {
  fontSizePt: 12,
  bold: false,
  italic: false,
  fontFamily: "sans-serif",
  fontWeight: "400",
  color: { r: 0, g: 0, b: 0, a: 1 },
  ascent: 13,
  letterSpacingPt: 0,
  transform: "none",
  underline: false,
  visible: true,
};

const text = (t, y) => ({ type: "text", text: t, x: 10, y, w: 200, h: 18, s: 0 });

/** A valid serialised layout: `lines` lines of text, 20px apart, and two images. */
function layout(lines = 10, extra = {}) {
  const prims = [];
  const avoid = [];
  for (let i = 0; i < lines; i++) {
    prims.push(text(`Line ${i + 1}`, i * 20));
    avoid.push([i * 20, i * 20 + 18]);
  }
  prims.push(
    { type: "image", x: 300, y: 0, w: 40, h: 40, radii: null, alpha: 1, fit: "fill", ref: "i0" },
    { type: "image", x: 360, y: 0, w: 40, h: 40, radii: null, alpha: 1, fit: "fill", ref: "i1" },
    { type: "link", x: 10, y: 0, w: 60, h: 18, href: "https://example.com", alpha: 1 },
  );
  return {
    format: LAYOUT_FORMAT,
    version: LAYOUT_VERSION,
    width: 600,
    height: lines * 20,
    prims,
    styles: [style],
    shared: [],
    avoid,
    paragraphs: [],
    breaks: [],
    repeats: [],
    anchors: {},
    headings: [{ level: 1, text: "Top", y: 0 }],
    notes: [],
    warnings: [],
    title: "Server test",
    language: "en",
    config: { page: { footer: "Page {page} of {pages}" } },
    fonts: [],
    fallbackFonts: [],
    bundledInter: false,
    images: { i0: PNG, i1: JPG },
    ...extra,
  };
}

test("renderLayout writes a PDF in plain Node, from an object or from JSON text", async () => {
  for (const input of [layout(200), JSON.stringify(layout(200))]) {
    const result = await renderLayout(input);
    assert.ok(result.pageCount >= 2);
    const doc = await PDFDocument.load(result.bytes, { updateMetadata: false });
    assert.equal(doc.getPageCount(), result.pageCount);
    assert.equal(doc.getTitle(), "Server test");
    assert.equal(doc.getProducer(), "@kaisarsofi/html-to-pdf");
  }
});

test("renderLayout embeds PNG and JPEG resources by their signature", async () => {
  const result = await renderLayout(layout(3));
  assert.deepEqual(result.warnings, []);
  const doc = await PDFDocument.load(result.bytes, { updateMetadata: false });
  const xobjects = doc.getPages()[0].node.Resources().lookup(
    (await import("pdf-lib")).PDFName.of("XObject"),
  );
  assert.equal(xobjects.keys().length, 2, "both images embedded");
});

test("the server's config overrides the layout's", async () => {
  const result = await renderLayout(layout(3), {
    config: { page: { size: "LETTER" }, metadata: { title: "Forced" } },
  });
  const doc = await PDFDocument.load(result.bytes, { updateMetadata: false });
  const { width, height } = doc.getPages()[0].getSize();
  assert.equal(Math.round(width), 612);
  assert.equal(Math.round(height), 792);
  assert.equal(doc.getTitle(), "Forced");
});

test("validateLayout refuses what a server must not render", () => {
  const bad = [
    ["not an object", 42],
    ["wrong format", layout(1, { format: "other" })],
    ["newer version", layout(1, { version: 99 })],
    ["unknown prim", layout(1, { prims: [{ type: "script", x: 0, y: 0, w: 1, h: 1 }] })],
    ["javascript link", layout(1, { prims: [{ type: "link", x: 0, y: 0, w: 1, h: 1, href: "javascript:alert(1)", alpha: 1 }] })],
    ["image by URL", layout(1, { prims: [{ type: "image", x: 0, y: 0, w: 1, h: 1, radii: null, alpha: 1, fit: "fill", src: "http://169.254.169.254/" }] })],
    ["missing image", layout(1, { prims: [{ type: "image", x: 0, y: 0, w: 1, h: 1, radii: null, alpha: 1, fit: "fill", ref: "nope" }] })],
    ["unclosed scope", layout(1, { prims: [{ type: "clip-start", x: 0, y: 0, w: 1, h: 1, radii: null }] })],
    ["stray scope end", layout(1, { prims: [{ type: "clip-end" }] })],
    ["non-finite", layout(1, { width: null })],
    ["huge text", layout(1, { prims: [{ ...text("x".repeat(20001), 0) }] })],
    ["style out of range", layout(1, { prims: [{ ...text("x", 0), s: 7 }] })],
    ["bad style", layout(1, { styles: [{ fontFamily: "x" }] })],
    ["bad band", layout(1, { avoid: [[0, 1, 9]] })],
    ["shared out of range", layout(1, { prims: [{ type: "rect", x: 0, y: 0, w: 1, h: 1, radii: null, color: 3, alpha: 1 }] })],
    ["huge page", layout(1, { config: { page: { size: { width: 1e9, height: 10 } } } })],
    ["bad header", layout(1, { config: { page: { header: { center: 5 } } } })],
  ];
  for (const [why, input] of bad) {
    assert.throws(() => validateLayout(input), LayoutError, why);
  }
});

test("limits: too many prims, too many pages, too large images", async () => {
  assert.throws(() => validateLayout(layout(50), { maxPrims: 10 }), /limit of 10/);
  assert.throws(() => validateLayout(layout(5), { maxImageBytes: 10 }), /limit of 10/);
  await assert.rejects(renderLayout(layout(500), { limits: { maxPages: 2 } }), /more than 2 pages/);
});

test("planPages: forced breaks win, and pages inside a table reserve room for its header", () => {
  const plan = planPages({
    totalHeight: 1000,
    pageHeight: 300,
    forced: [100],
    repeats: [{ from: 150, to: 900, height: 30, id: 0 }],
  });
  assert.equal(plan.cuts[1], 100, "the forced break ends page 1");
  assert.equal(plan.cuts[2], 400, "page 2 is full: it starts at 100, before the table body");
  assert.equal(plan.repeat[2], 0, "page 3 starts inside the table, so it repeats the header");
  assert.equal(plan.cuts[3], 670, "and has 30px less room");
  assert.equal(plan.repeat.length, plan.cuts.length - 1);
  // Without the new inputs, the old behaviour is untouched.
  assert.deepEqual(computePageBreaks({ totalHeight: 1000, pageHeight: 300 }), [0, 300, 600, 900, 1000]);
});

test("fillTemplate fills the known tokens and leaves the rest", () => {
  assert.equal(
    fillTemplate("{title}: page {page} of {pages} ({date}) {other}", {
      page: "2",
      pages: "9",
      title: "Report",
      date: "2026-12-20",
    }),
    "Report: page 2 of 9 (2026-12-20) {other}",
  );
});

test("a layout that asks for the bundled Inter gets it on the server", async () => {
  const base = layout(3);
  base.styles = [{ ...style, fontFamily: "Inter, sans-serif" }];
  base.prims = base.prims.map((p) => (p.type === "text" ? { ...p, text: "Total ₹ 1,200" } : p));
  const result = await renderLayout({ ...base, bundledInter: true });
  assert.deepEqual(result.warnings, []);
  const doc = await PDFDocument.load(result.bytes, { updateMetadata: false });
  const { PDFDict, PDFName } = await import("pdf-lib");
  const fonts = doc.context
    .enumerateIndirectObjects()
    .map(([, obj]) => obj)
    .filter((obj) => obj instanceof PDFDict && obj.get(PDFName.of("Type")) === PDFName.of("Font"))
    .map((obj) => String(obj.get(PDFName.of("BaseFont"))));
  assert.ok(fonts.some((f) => /^\/Inter-/.test(f)), `Inter is embedded as a subset: ${fonts.join(", ")}`);
});

test("a layout built to make the page planner spin fails fast", async () => {
  const hostile = layout(3, {
    height: 1_900_000,
    config: { page: { size: { width: 600, height: 40 }, margin: 0 } },
  });
  const started = Date.now();
  await assert.rejects(renderLayout(hostile), /more than 1000 pages/);
  assert.ok(Date.now() - started < 2000, "rejected quickly");
});

test("@page size values parse the way CSS defines them", async () => {
  const { parsePageSize, lengthToPt } = await import("../dist/core/page-rule.js");
  const near = (a, b) => Math.abs(a - b) < 0.05;
  const a4 = parsePageSize("A4");
  assert.ok(near(a4.width, 595.28) && near(a4.height, 841.89));
  const land = parsePageSize("a4 landscape");
  assert.ok(near(land.width, 841.89) && near(land.height, 595.28));
  assert.deepEqual(parsePageSize("letter"), { width: 612, height: 792 });
  const mm = parsePageSize("210mm 297mm");
  assert.ok(near(mm.width, 595.28) && near(mm.height, 841.89));
  assert.deepEqual(parsePageSize("8in"), { width: 576, height: 576 });
  assert.equal(parsePageSize("auto"), null);
  assert.equal(parsePageSize("banana"), null);
  assert.ok(near(lengthToPt("15mm"), 42.52));
  assert.equal(lengthToPt("0"), 0);
  assert.equal(lengthToPt("10%"), null);
});
