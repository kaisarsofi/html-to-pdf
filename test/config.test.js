import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { brotliCompressSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { resolveConfig, RENDER_DEFAULTS } from "../dist/config.js";
import { unicodeRangeCovers } from "../dist/core/font-registry.js";
import { createRegistry } from "../dist/fonts/runtime.js";
import fontkit from "@pdf-lib/fontkit";
import { adaptFontkit, withVariation } from "../dist/fonts/fontkit-adapter.js";
import { nativeFontTools } from "../dist/fonts/native.js";
import { createLru } from "../dist/core/lru.js";
import { facesForText } from "../dist/core/font-discovery.js";

test("opting into one continuous page drops the page margin to zero", () => {
  // 'continuous' makes the page exactly as tall as the document, so a margin
  // would show up as a border around the whole thing rather than page padding.
  const c = resolveConfig({ page: { mode: "continuous" } });
  assert.equal(c.page.mode, "continuous");
  assert.deepEqual(c.page.margin, { top: 0, bottom: 0, left: 0 });
});

test("an explicit margin wins over whatever the mode would default to", () => {
  assert.deepEqual(resolveConfig({ page: { mode: "continuous", margin: 24 } }).page.margin,
    { top: 24, bottom: 24, left: 24 });
  assert.deepEqual(resolveConfig({ page: { margin: 0 } }).page.margin,
    { top: 0, bottom: 0, left: 0 });
});

test("no config at all gives the zero-setup defaults", () => {
  const c = resolveConfig();
  assert.equal(c.layout, "preserve");
  assert.equal(c.page.mode, "paginated");
  assert.deepEqual(c.page.margin, { top: 36, bottom: 36, left: 36 });
  assert.equal(c.fonts, "auto");
  assert.equal(c.links, true);
  assert.equal(c.bundledFallbackFont, true);
  assert.deepEqual(c.render, RENDER_DEFAULTS);
  assert.equal(c.render.viewportWidth, 1440);
  assert.equal(c.render.theme, "light");
  assert.equal(c.render.contentWidth, "auto");
  assert.deepEqual(c.images.resolution, {
    pixelRatio: 2,
    jpegQuality: 0.95,
    recompressAbove: 1.5,
  });
});

test("paginated pages default to a 36pt margin and A4", () => {
  const c = resolveConfig({ page: { mode: "paginated" } });
  assert.deepEqual(c.page.margin, { top: 36, bottom: 36, left: 36 });
  assert.equal(c.page.size.width, 595.28);
});

test("a single margin number applies to every side, and named sizes resolve", () => {
  const c = resolveConfig({ page: { margin: 12, size: "LETTER" } });
  assert.deepEqual(c.page.margin, { top: 12, bottom: 12, left: 12 });
  assert.equal(c.page.size.width, 612);
});

test("user settings override only what they name", () => {
  const c = resolveConfig({
    render: { viewportWidth: 1280, theme: "auto" },
    images: { quality: 0.8 },
    links: false,
  });
  assert.equal(c.render.viewportWidth, 1280);
  assert.equal(c.render.theme, "auto");
  assert.equal(c.render.hide, "[data-pdf-hide]");
  assert.equal(c.images.resolution.jpegQuality, 0.8);
  assert.equal(c.images.resolution.pixelRatio, 2);
  assert.equal(c.links, false);
});

test("render:false and resample:false switch those stages off", () => {
  assert.equal(resolveConfig({ render: false }).render, null);
  assert.equal(
    resolveConfig({ images: { resample: false } }).images.resolution,
    null,
  );
});

test("unicode-range matching handles ranges, single points and wildcards", () => {
  const latin = "U+0000-00FF, U+0131, U+0152-0153, U+2000-206F";
  assert.equal(unicodeRangeCovers(latin, 0x41), true);
  assert.equal(unicodeRangeCovers(latin, 0x131), true);
  assert.equal(unicodeRangeCovers(latin, 0x20b9), false);
  assert.equal(unicodeRangeCovers("U+25??", 0x2550), true);
  assert.equal(unicodeRangeCovers("U+25??", 0x2650), false);
  assert.equal(
    unicodeRangeCovers(undefined, 0x20b9),
    true,
    "no range means every character",
  );
});

test("the bundled Unicode font is loaded only when a character needs it", async () => {
  const run = {
    fontFamily: "Arial, sans-serif",
    fontWeight: "400",
    bold: false,
    italic: false,
  };

  const plain = await PDFDocument.create();
  const reg1 = createRegistry(plain);
  await reg1.prepareText([{ run, text: "Hello" }]);
  assert.equal(
    reg1.fallbackFor(run, 0x20b9),
    null,
    "nothing was needed, so nothing was loaded",
  );

  const rupee = await PDFDocument.create();
  const reg2 = createRegistry(rupee);
  await reg2.prepareText([{ run, text: "Cost ₹500" }]);
  const face = reg2.fallbackFor(run, 0x20b9);
  assert.ok(face, "the bundled font now covers the rupee sign");
  assert.equal(reg2.canDraw(face, 0x20b9), true);
  assert.deepEqual(reg2.warnings, []);
});

test("with the bundled fallback off, an undrawable character is reported, not thrown", async () => {
  const run = {
    fontFamily: "Arial, sans-serif",
    fontWeight: "400",
    bold: false,
    italic: false,
  };
  const doc = await PDFDocument.create();
  const reg = createRegistry(doc, { bundledFallback: false });
  await reg.prepareText([{ run, text: "₹" }]);
  assert.equal(reg.fallbackFor(run, 0x20b9), null);
});

test("a variable WOFF2 font is embedded once per weight, at that weight", async () => {
  const bytes = new Uint8Array(
    readFileSync("node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"),
  );
  const doc = await PDFDocument.create();
  const reg = createRegistry(doc, {
    fonts: [{ family: "Inter", weight: "100 900", bytes }],
    bundledFallback: false,
  });
  const run = (w) => ({ fontFamily: "Inter, sans-serif", fontWeight: String(w), bold: w >= 600, italic: false });
  await reg.prepareText([300, 400, 800].map((w) => ({ run: run(w), text: "Hamburgefonstiv Äé" })));
  assert.deepEqual(reg.warnings, []);
  const fonts = [300, 400, 800].map((w) => reg.resolve(run(w)));
  assert.equal(new Set(fonts).size, 3, "one embedded font per weight");
  const widths = fonts.map((f) => f.widthOfTextAtSize("Hamburgefonstiv", 20));
  assert.ok(widths[0] < widths[1] && widths[1] < widths[2], `heavier is wider: ${widths}`);
  assert.ok(reg.canDraw(fonts[2], 0xc4), "composite glyphs (Ä) are there");
  // The subsets survive being written and read back.
  const page = doc.addPage();
  fonts.forEach((font, i) => page.drawText("Hamburgefonstiv Äé", { font, size: 20, x: 20, y: 700 - i * 30 }));
  const saved = await doc.save();
  assert.ok((await PDFDocument.load(saved)).getPageCount() === 1);
});

test("every letter of a variable WOFF2 font survives subsetting at any weight", async () => {
  // fontkit wrote a dangling repeat flag for a glyph whose last points share a flag, so the
  // subset's `x` decoded to garbage and vanished from the PDF. The fixture is the Inter that
  // next/font serves (Google Fonts build); the fontsource build does not trigger it.
  const bytes = new Uint8Array(
    readFileSync("test/fixtures/inter-latin-wght-nextfont.woff2"),
  );
  const text = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789&@%";
  for (const wght of [300, 400, 500, 600, 700, 800]) {
    const font = adaptFontkit(fontkit).create(withVariation(bytes, { wght }));
    const subset = font.createSubset();
    for (const ch of text) subset.includeGlyph(font.glyphForCodePoint(ch.codePointAt(0)));
    const chunks = [];
    await new Promise((resolve) => {
      const stream = subset.encodeStream();
      stream.on("data", (c) => chunks.push(c));
      stream.on("end", resolve);
    });
    const written = fontkit.create(Buffer.concat(chunks));
    // Written glyph i is source glyph subset.glyphs[i]: its outline must be the same shape.
    subset.glyphs.forEach((sourceId, i) => {
      const source = font.getGlyph(sourceId).path;
      const copy = written.getGlyph(i).path;
      const label = `glyph ${sourceId} at weight ${wght}`;
      assert.equal(copy.commands.length > 0, source.commands.length > 0, `${label} is drawn`);
      for (const edge of ["minX", "minY", "maxX", "maxY"]) {
        assert.ok(Math.abs(copy.bbox[edge] - source.bbox[edge]) <= 1, `${label} keeps its ${edge}`);
      }
    });
  }
});

const INTER = "test/fixtures/inter-latin-wght-nextfont.woff2";
const outlineOf = (font, ch) => font.glyphForCodePoint(ch.codePointAt(0)).path.toSVG();

test("a font already parsed is reused only for the same file at the same weight", async () => {
  const native = await nativeFontTools();
  const kit = { ...fontkit }; // its own cache, untouched by the other tests
  const bytes = () => new Uint8Array(readFileSync(INTER));
  const create = (b, wght) => adaptFontkit(kit, native).create(withVariation(b, { wght }));
  const regular = create(bytes(), 400);
  assert.equal(create(bytes(), 400), regular, "the same content, from another request, is reused");
  assert.notEqual(create(bytes(), 700), regular, "another weight is another font");
  const other = new Uint8Array(readFileSync("node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"));
  assert.notEqual(create(other, 400), regular, "another file is another font");
  assert.notEqual(adaptFontkit(kit).create(withVariation(bytes(), { wght: 400 })), regular, "no reuse without native tools");
});

test("native decompression reads the same outlines as fontkit's own", async () => {
  // In a separate process: the native decoder, once installed, serves every later WOFF2 font.
  const script = `
    import fontkit from "@pdf-lib/fontkit";
    import { readFileSync } from "node:fs";
    import { adaptFontkit, withVariation } from "./dist/fonts/fontkit-adapter.js";
    import { nativeFontTools } from "./dist/fonts/native.js";
    const read = (native) => {
      const font = adaptFontkit(fontkit, native).create(withVariation(new Uint8Array(readFileSync("${INTER}")), { wght: 600 }));
      return [..."explore 6N/7D Äé"].map((c) => font.glyphForCodePoint(c.codePointAt(0)).path.toSVG()).join("|");
    };
    const before = read(null);
    console.log(before.length > 500 && before === read(await nativeFontTools()));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(out.trim(), "true");
});

test("a WOFF2 font that unpacks to more than it declares is refused", async () => {
  const native = await nativeFontTools();
  const bomb = brotliCompressSync(Buffer.alloc(5_000_000));
  assert.throws(() => native.brotli(bomb, 1000));
  assert.equal(native.brotli(bomb, 5_000_000).length, 5_000_000);
});

test("a remembered word is shaped like a fresh one, and documents sharing a font do not mix", async () => {
  const bytes = () => new Uint8Array(readFileSync(INTER));
  const run = { fontFamily: "Inter", fontWeight: "500", bold: false, italic: false };
  const start = async () => {
    const doc = await PDFDocument.create();
    const reg = createRegistry(doc, { fonts: [{ family: "Inter", weight: "100 900", bytes: bytes() }], bundledFallback: false });
    await reg.prepareText([{ run, text: "abc" }]);
    return { doc, font: reg.resolve(run) };
  };
  const alone = await start();
  const expected = ["office", "AVATAR"].map((w) => String(alone.font.encodeText(w)));
  const a = await start();
  const b = await start();
  // b meets the words in another order in between: its glyph numbers are its own.
  const got = [String(a.font.encodeText("office"))];
  b.font.encodeText("AVATAR");
  got.push(String(a.font.encodeText("AVATAR")));
  assert.deepEqual(got, expected);
  assert.equal(a.font.widthOfTextAtSize("office", 10), a.font.widthOfTextAtSize("office", 20) / 2);
  const plain = fontkit.create(readFileSync("node_modules/@fontsource/inter/files/inter-latin-600-normal.woff"));
  const adapted = adaptFontkit(fontkit).create(readFileSync("node_modules/@fontsource/inter/files/inter-latin-600-normal.woff"));
  const ids = (font) => font.layout("office").glyphs.map((g) => g.id);
  assert.deepEqual(ids(adapted), ids(plain));
  assert.deepEqual(ids(adapted), ids(plain), "and again from memory");
  assert.equal(outlineOf(adapted, "x"), outlineOf(plain, "x"));
});

test("the cache drops the entries used longest ago, and never holds one over its limit", () => {
  const lru = createLru(10);
  lru.set("a", 1, 4);
  lru.set("b", 2, 4);
  lru.get("a");
  lru.set("c", 3, 4);
  assert.deepEqual([lru.get("a"), lru.get("b"), lru.get("c")], [1, undefined, 3]);
  lru.set("huge", 4, 11);
  assert.equal(lru.get("huge"), undefined);
  assert.equal(lru.size, 2);
  lru.set("a", 5, 1);
  lru.set("d", 6, 5);
  assert.deepEqual([lru.get("a"), lru.get("c"), lru.get("d")], [5, 3, 6], "replacing an entry frees its old cost");
});

test("only the font files for scripts the text contains are sent", () => {
  const latin = { family: "Inter", unicodeRange: "U+0-FF, U+2000-206F" };
  const latinExt = { family: "Inter", unicodeRange: "U+100-2BA, U+20A0-20C0" };
  const cyrillic = { family: "Inter", unicodeRange: "U+400-45F" };
  const whole = { family: "Lora" };
  const symbols = { family: "Icons", unicodeRange: "U+E000-E0FF" };
  const all = [latin, latinExt, cyrillic, whole, symbols];
  const send = (text) => facesForText(all, new Set([...text].map((c) => c.codePointAt(0))));
  assert.deepEqual(send("Hello – world"), [latin, whole, symbols]);
  assert.deepEqual(send("₹ 45,000"), [latin, latinExt, whole, symbols]);
  assert.deepEqual(send("Привет"), [latin, cyrillic, whole, symbols]);
});

test("a static WOFF2 font is embedded", async () => {
  const bytes = new Uint8Array(readFileSync("node_modules/@fontsource/inter/files/inter-latin-600-normal.woff2"));
  const doc = await PDFDocument.create();
  const reg = createRegistry(doc, { fonts: [{ family: "Inter", weight: 600, bytes }], bundledFallback: false });
  const run = { fontFamily: "Inter", fontWeight: "600", bold: true, italic: false };
  await reg.prepareText([{ run, text: "Hello" }]);
  assert.deepEqual(reg.warnings, []);
  const font = reg.resolve(run);
  assert.match(font.name, /Inter/);
  doc.addPage().drawText("Hello world", { font, size: 20, x: 20, y: 700 });
  await doc.save();
});

test("a corrupt font file becomes a warning, never a thrown error or a hang", async () => {
  const doc = await PDFDocument.create();
  const reg = createRegistry(doc, {
    fonts: [
      {
        family: "Broken",
        weight: 400,
        bytes: new Uint8Array([0, 1, 2, 3, 4, 5]),
      },
    ],
    bundledFallback: false,
  });
  const run = {
    fontFamily: "Broken, sans-serif",
    fontWeight: "400",
    bold: false,
    italic: false,
  };
  await reg.prepareText([{ run, text: "Hello" }]);
  assert.ok(
    reg.warnings.some((w) => w.includes('could not embed font "Broken"')),
  );
  assert.ok(reg.canDraw(reg.resolve(run), 72));
});

test("page.maxHeight defaults to no limit and accepts a positive number", () => {
  assert.equal(resolveConfig().page.maxHeight, null);
  assert.equal(
    resolveConfig({ page: { maxHeight: 1600 } }).page.maxHeight,
    1600,
  );
  assert.equal(resolveConfig({ page: { maxHeight: 0 } }).page.maxHeight, null);
});
