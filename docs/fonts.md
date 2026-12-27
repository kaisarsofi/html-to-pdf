# Fonts

[Docs](./README.md) › Fonts

By default (`fonts: 'auto'`) the package reads the page's own `@font-face` rules and embeds
the files it can, so the PDF uses the typeface the reader sees.

## What is embedded

| Format | Embeds |
|---|---|
| TTF, OTF, WOFF | Yes |
| WOFF2 | Yes |
| Variable fonts (one file, many weights) | Yes, once per weight the text uses |
| EOT, SVG fonts | No: a standard font is used and `warnings` says so |

WOFF2 variable fonts are what Google Fonts, Fontsource and `next/font` serve, so most pages
need nothing. pdf-lib's subsetter cannot read WOFF2 and only knows a variable font's default
weight; this package rebuilds each glyph it embeds from its outline at the right weight, so
the PDF has the same weights the page shows (`src/fonts/fontkit-adapter.ts`).

Fonts are read from the page's `@font-face` rules. A stylesheet on another origin (the
Google Fonts CSS) cannot be read by script unless its `<link>` has `crossorigin`; if text
falls back to a standard font, add `crossorigin="anonymous"` to the link or pass the font:

## Passing fonts yourself

```ts
await downloadPdf(el, 'report.pdf', {
  fonts: [{ family: 'Inter', weight: '100 900', url: '/fonts/InterVariable.woff2' }],
});
```

Each entry is `{ family, weight?, style?, url }` or `{ family, …, bytes }` if you already
have the file. `weight` is a number for a static file or a range (`'100 900'`) for a variable
one. Text is matched to the nearest weight supplied.

## Scripts and symbols no font has

Arabic, Hebrew, Chinese, Japanese, Korean, Thai and emoji are usually drawn with the
computer's own fonts, which a web page cannot read. A word no font in the PDF can draw is
drawn by the browser as a high-resolution picture, correctly shaped, with invisible text over
it so it can still be copied, searched and read aloud. For real text, pass a font that has
the characters in `fallbackFonts` (for example Noto Sans Arabic or Noto Sans SC); to draw "?"
instead, set `rasterFallback: false`.

## Bundled fonts

Two things are bundled and used only when needed:

- **Inter** — used when the page's text is set in Inter but the page declares no `@font-face`
  for it that can be read (Inter installed on the computer, or a cross-origin stylesheet).
  Turn off with `bundledInter: false`.
- **Noto Sans** — used for characters nothing else can draw, including `₹`. Turn off with
  `bundledFallbackFont: false`.

Both are SIL Open Font License; see [`NOTICE`](../NOTICE). They are the bulk of the
package's size, and are loaded lazily at runtime — a PDF that needs neither never
fetches them.

## Subsets and fallbacks

A face whose `unicode-range` does not cover basic Latin (a Cyrillic or Latin-Extended file)
is used automatically for just the characters the main face lacks. You can add your own
chain with `fallbackFonts`, tried in order before the bundled Noto Sans.
