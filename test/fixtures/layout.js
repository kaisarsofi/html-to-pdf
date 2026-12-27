import { LAYOUT_FORMAT, LAYOUT_VERSION } from "../../dist/server.js";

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
export function layoutFixture(lines = 10, extra = {}) {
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
