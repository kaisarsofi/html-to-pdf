/**
 * CSS for the lite engine: parses style sheets and `style` attributes, matches selectors and
 * cascades them (specificity, order, `!important`, inheritance) into one map of properties per
 * element. Shorthands are expanded into their longhands as they are read.
 */

import type { LiteElement } from "./html.js";

export type Declarations = Map<string, { value: string; important: boolean }>;
export type Computed = Record<string, string>;

type Compound = {
  tag?: string;
  id?: string;
  classes: string[];
  attrs: { name: string; op?: string; value?: string }[];
  pseudos: string[];
};
/** A complex selector, right to left: each compound and how it joins the one before it. */
type Selector = { parts: { compound: Compound; combinator: " " | ">" | "+" | "~" | "" }[]; specificity: number };
type Rule = { selectors: Selector[]; declarations: Declarations; order: number };

export type FontFace = { family: string; weight?: string; style?: string; src: string };
export type StyleSheet = { rules: Rule[]; page: Declarations | null; fontFaces: FontFace[] };

const INHERITED = new Set([
  "color", "font-family", "font-size", "font-style", "font-weight", "line-height", "letter-spacing",
  "word-spacing", "text-align", "text-transform", "white-space", "list-style-type", "visibility",
  "direction", "text-indent", "border-collapse", "border-spacing", "font-variant",
  "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "fill-rule",
  "clip-rule", "fill-opacity", "stroke-opacity", "text-anchor",
]);

/** SVG's attributes that are CSS properties: `<path fill="red">`. */
const SVG_ATTRIBUTES = [
  "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "fill-rule",
  "clip-rule", "fill-opacity", "stroke-opacity", "opacity", "font-family", "font-size", "font-weight",
  "font-style", "letter-spacing", "text-anchor", "dominant-baseline", "display", "visibility", "stop-color",
  "stop-opacity", "clip-path",
];

/** What a browser gives these elements before any style sheet. */
export const USER_AGENT_CSS = `
address, article, aside, blockquote, center, dd, details, div, dl, dt, fieldset, figcaption, figure,
footer, form, h1, h2, h3, h4, h5, h6, header, hr, main, nav, ol, p, pre, section, summary, ul,
legend { display: block }
li { display: list-item }
table { display: table; box-sizing: border-box; border-collapse: separate; border-spacing: 2px }
thead { display: table-header-group } tbody { display: table-row-group } tfoot { display: table-footer-group }
tr { display: table-row } td, th { display: table-cell; padding: 1px } caption { display: table-caption; text-align: center }
col, colgroup { display: none }
th { font-weight: bold; text-align: center }
head, script, style, template, title, meta, link, noscript, canvas, video, audio, iframe, object, embed, input, select { display: none }
html, body { display: block; margin: 0 }
h1 { font-size: 2em; margin: 0.67em 0; font-weight: bold }
h2 { font-size: 1.5em; margin: 0.83em 0; font-weight: bold }
h3 { font-size: 1.17em; margin: 1em 0; font-weight: bold }
h4 { margin: 1.33em 0; font-weight: bold }
h5 { font-size: 0.83em; margin: 1.67em 0; font-weight: bold }
h6 { font-size: 0.67em; margin: 2.33em 0; font-weight: bold }
p, dl, blockquote, figure, pre { margin: 1em 0 }
blockquote, figure { margin-left: 40px; margin-right: 40px }
ul, ol { margin: 1em 0; padding-left: 40px }
ul { list-style-type: disc } ol { list-style-type: decimal }
ul ul, ul ol, ol ul, ol ol { margin-top: 0; margin-bottom: 0 }
ul ul, ol ul { list-style-type: circle }
ul ul ul, ul ol ul, ol ul ul, ol ol ul { list-style-type: square }
dd { margin-left: 40px }
b, strong { font-weight: bold }
i, em, cite, var, dfn { font-style: italic }
u, ins { text-decoration: underline } s, strike, del { text-decoration: line-through }
small { font-size: 0.83em } big { font-size: 1.2em }
sub { font-size: 0.83em; vertical-align: sub } sup { font-size: 0.83em; vertical-align: super }
code, kbd, samp, pre, tt { font-family: monospace }
pre { white-space: pre }
a[href] { color: #0000ee; text-decoration: underline }
hr { border-top: 1px solid #888; margin: 0.5em 0 }
center { text-align: center }
mark { background-color: yellow }
img, svg { display: inline-block }
`;

// ---- parsing ---------------------------------------------------------------------------------

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** `a: b; c: d !important` into longhands. */
export function parseDeclarations(text: string, into: Declarations = new Map()): Declarations {
  for (const part of splitOutside(text, ";")) {
    const colon = part.indexOf(":");
    if (colon < 1) continue;
    const written = part.slice(0, colon).trim();
    const name = written.startsWith("--") ? written : written.toLowerCase();
    let value = part.slice(colon + 1).trim();
    const important = /!\s*important$/i.test(value);
    if (important) value = value.replace(/!\s*important$/i, "").trim();
    if (!value) continue;
    // A value using var() is expanded once the variable is known (see `cascade`).
    const parts: [string, string][] = name.startsWith("--") || value.includes("var(") ? [[name, value]] : expand(name, value);
    for (const [longhand, v] of parts) {
      const prev = into.get(longhand);
      if (prev?.important && !important) continue;
      into.delete(longhand); // so that the map keeps the order declarations win in
      into.set(longhand, { value: v, important });
    }
  }
  return into;
}

/** Splits on `sep` outside brackets and quotes. */
export function splitOutside(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === sep && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

/** Splits a value on whitespace outside brackets: `1px solid rgb(0, 0, 0)` → 3 parts. */
export function splitValue(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of value.trim()) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (/\s/.test(c) && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

const SIDES = ["top", "right", "bottom", "left"] as const;
const BORDER_STYLES = new Set(["none", "hidden", "solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset"]);
const isLengthLike = (v: string) => /^-?[\d.]/.test(v) || /^(thin|medium|thick)$/.test(v) || /^(calc|min|max|clamp)\(/.test(v);

function fourSides(value: string): [string, string, string, string] {
  const p = splitValue(value);
  const [t, r = t, b = t, l = r] = p as [string, string?, string?, string?];
  return [t, r!, b!, l!];
}

function borderParts(value: string): { width?: string; style?: string; color?: string } {
  const out: { width?: string; style?: string; color?: string } = {};
  for (const p of splitValue(value)) {
    if (BORDER_STYLES.has(p)) out.style = p;
    else if (isLengthLike(p)) out.width = p;
    else out.color = p;
  }
  return out;
}

/** A shorthand as its longhands; any other property as itself. */
function expand(name: string, value: string): [string, string][] {
  switch (name) {
    case "margin":
    case "padding": {
      const v = fourSides(value);
      return SIDES.map((s, i) => [`${name}-${s}`, v[i]!]);
    }
    case "border-width":
    case "border-style":
    case "border-color": {
      const v = fourSides(value);
      const kind = name.slice(7);
      return SIDES.map((s, i) => [`border-${s}-${kind}`, v[i]!]);
    }
    case "border":
    case "border-top":
    case "border-right":
    case "border-bottom":
    case "border-left": {
      const b = borderParts(value);
      const sides = name === "border" ? SIDES : [name.slice(7)];
      return sides.flatMap((s) => [
        [`border-${s}-width`, b.width ?? "medium"],
        [`border-${s}-style`, b.style ?? "none"],
        [`border-${s}-color`, b.color ?? "currentcolor"],
      ] as [string, string][]);
    }
    case "border-radius": {
      const v = fourSides(value.split("/")[0]!);
      return [
        ["border-top-left-radius", v[0]], ["border-top-right-radius", v[1]],
        ["border-bottom-right-radius", v[2]], ["border-bottom-left-radius", v[3]],
      ];
    }
    case "background": {
      let color = "transparent";
      const images: string[] = [];
      for (const layer of splitOutside(value, ",")) {
        for (const p of splitValue(layer)) {
          if (/^(url\(|[a-z-]*gradient\()/i.test(p)) images.push(p);
          else if (/^(#|rgb|hsl)/i.test(p) || NAMED_COLORS[p.toLowerCase()] || /^(transparent|currentcolor)$/i.test(p)) color = p;
        }
      }
      return [["background-color", color], ["background-image", images.length ? images.join(", ") : "none"]];
    }
    case "font": {
      // [style] [variant] [weight] size[/line-height] family
      const m = /^((?:[a-z-]+\s+|\d{3}\s+)*)([\d.]+(?:[a-z]+|%))(?:\s*\/\s*(\S+))?\s+(.+)$/i.exec(value.trim());
      if (!m) return [];
      const out: [string, string][] = [
        ["font-style", "normal"], ["font-weight", "normal"], ["font-size", m[2]!], ["font-family", m[4]!],
        ["line-height", m[3] ?? "normal"],
      ];
      for (const p of splitValue(m[1]!)) {
        if (p === "italic" || p === "oblique") out[0] = ["font-style", p];
        else if (/^(bold|bolder|lighter|\d{3})$/.test(p)) out[1] = ["font-weight", p];
      }
      return out;
    }
    case "background-image":
    case "border-image": return [[name, value]];
    case "text-decoration":
      return [["text-decoration-line", value]];
    case "list-style": {
      const t = splitValue(value).find((p) => /^(none|disc|circle|square|decimal|lower-alpha|upper-alpha|lower-roman|upper-roman|lower-latin|upper-latin)$/.test(p));
      return t ? [["list-style-type", t]] : [];
    }
    case "flex": {
      if (value === "none") return [["flex-grow", "0"], ["flex-shrink", "0"], ["flex-basis", "auto"]];
      const p = splitValue(value);
      const factors = p.filter((v) => /^[\d.]+$/.test(v));
      const basis = p.find((v) => !/^[\d.]+$/.test(v));
      return [["flex-grow", factors[0] ?? "1"], ["flex-shrink", factors[1] ?? "1"], ["flex-basis", basis ?? "0px"]];
    }
    case "flex-flow":
      return splitValue(value).map((p) => [/wrap/.test(p) ? "flex-wrap" : "flex-direction", p]);
    case "grid-gap":
    case "gap": {
      const [r, c = r] = splitValue(value);
      return [["row-gap", r!], ["column-gap", c!]];
    }
    case "grid-row-gap":
    case "grid-column-gap": return [[name.slice(5), value]];
    case "place-items":
    case "place-content":
    case "place-self": {
      const [a, j = a] = splitValue(value);
      return [[`align-${name.slice(6)}`, a!], [`justify-${name.slice(6)}`, j!]];
    }
    case "grid-row":
    case "grid-column":
    case "grid-area": {
      const p = splitOutside(value, "/").map((v) => v.trim());
      // A line or area name given once stands for both ends.
      const or = (v: string | undefined, start: string | undefined) => v ?? (start && !/^(auto|span\b.*|[-+\d].*)$/.test(start) ? start : "auto");
      if (name !== "grid-area") return [[`${name}-start`, p[0]!], [`${name}-end`, or(p[1], p[0])]];
      return [
        ["grid-row-start", p[0]!], ["grid-column-start", or(p[1], p[0])],
        ["grid-row-end", or(p[2], p[0])], ["grid-column-end", or(p[3], p[1] ?? p[0])],
      ];
    }
    case "grid":
    case "grid-template": {
      const [rows = "none", cols = "none"] = splitOutside(value, "/").map((v) => v.trim());
      const areas = rows.match(/"[^"]*"|'[^']*'/g);
      const sizes = rows.replace(/"[^"]*"|'[^']*'/g, " ").trim();
      return [["grid-template-columns", cols], ["grid-template-rows", sizes || "none"], ["grid-template-areas", areas ? areas.join(" ") : "none"]];
    }
    case "page-break-before":
    case "page-break-after":
      return [[name.slice(5), value === "always" ? "page" : value]];
    case "page-break-inside":
      return [["break-inside", value]];
    default:
      return [[name, value]];
  }
}

/**
 * Escapes in selectors, as Tailwind's `.py-3\\.5` and `.text-\\[8px\\]` have: each escaped character
 * becomes one that is an ordinary part of a name, until `unescapeName` turns it back.
 */
const escapeNames = (selector: string) =>
  selector.replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi, (_, hex?: string, char?: string) => {
    const code = hex ? parseInt(hex, 16) : char!.charCodeAt(0);
    return code < 0xa0 ? String.fromCharCode(0xe000 + code) : code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
const unescapeName = (name: string) => name.replace(/[\ue000-\ue09f]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));

function parseCompound(text: string): Compound | null {
  const c: Compound = { classes: [], attrs: [], pseudos: [] };
  const re = /([.#]?)(-?[_a-zA-Z0-9\u00a0-\uffff-]+|\*)|\[\s*([^\]=~|^$*\s]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\s*\]|::?([a-z-]+)(\([^)]*\))?/gy;
  let m: RegExpExecArray | null;
  let at = 0;
  while (at < text.length && (re.lastIndex = at, (m = re.exec(text)))) {
    at = re.lastIndex;
    if (m[3]) c.attrs.push({ name: m[3].toLowerCase(), ...(m[4] ? { op: m[4], value: m[5] ?? m[6] ?? m[7] ?? "" } : {}) });
    else if (m[8]) c.pseudos.push(m[8] + (m[9] ?? ""));
    else if (m[1] === ".") c.classes.push(unescapeName(m[2]!));
    else if (m[1] === "#") c.id = unescapeName(m[2]!);
    else if (m[2] !== "*") c.tag = m[2]!.toLowerCase();
  }
  return at === text.length ? c : null;
}

function parseSelector(text: string): Selector | null {
  // Compounds and combinators; brackets may hold either's characters: `:nth-child(2n + 1)`.
  const tokens = text.match(/[>+~]|(?:\([^)]*\)|\[[^\]]*\]|[^\s>+~([])+/g) ?? [];
  const parts: Selector["parts"] = [];
  let combinator: Selector["parts"][number]["combinator"] = "";
  let a = 0, b = 0, c = 0;
  for (const t of tokens) {
    if (t === ">" || t === "+" || t === "~") {
      combinator = t;
      continue;
    }
    const compound = parseCompound(t);
    if (!compound) return null;
    // Pseudo-elements and dynamic states never match a printed page.
    if (compound.pseudos.some((p) => /^(before|after|hover|focus|active|visited|focus-within|focus-visible|placeholder|selection|marker)/.test(p))) return null;
    parts.push({ compound, combinator: parts.length ? (combinator || " ") : "" });
    combinator = "";
    if (compound.id) a++;
    b += compound.classes.length + compound.attrs.length + compound.pseudos.length;
    if (compound.tag) c++;
  }
  return parts.length ? { parts: parts.reverse(), specificity: a * 10000 + b * 100 + c } : null;
}

/** Parses a style sheet. `@media print` and `@media all` apply; other media blocks are skipped. */
export function parseStyleSheet(css: string): StyleSheet {
  const sheet: StyleSheet = { rules: [], page: null, fontFaces: [] };
  let order = 0;
  const walk = (text: string, depth = 0) => {
    // No real style sheet nests this far; further would overflow the stack.
    if (depth > 100) return;
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open === -1) break;
      const prelude = text.slice(i, open).trim();
      // The block's end, nesting included.
      let depth = 1;
      let j = open + 1;
      for (; j < text.length && depth; j++) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
      }
      const body = text.slice(open + 1, j - 1);
      i = j;
      if (prelude.startsWith("@")) {
        const at = prelude.toLowerCase();
        if (at.startsWith("@media")) {
          if (/\bprint\b|\ball\b/.test(at) && !/\bnot\b|\bscreen\b/.test(at)) walk(body, depth + 1);
        } else if (at.startsWith("@layer")) {
          walk(body, depth + 1);
        } else if (at === "@page") {
          // Not `@page :first` and the like: every page has the same margins here.
          sheet.page = parseDeclarations(body, sheet.page ?? new Map());
        } else if (at.startsWith("@font-face")) {
          const d = parseDeclarations(body);
          const get = (k: string) => d.get(k)?.value;
          const family = get("font-family")?.replace(/^["']|["']$/g, "");
          const weight = get("font-weight"), style = get("font-style");
          if (family) sheet.fontFaces.push({ family, src: get("src") ?? "", ...(weight ? { weight } : {}), ...(style ? { style } : {}) });
        }
        continue;
      }
      const selectors = splitOutside(escapeNames(prelude), ",").map(parseSelector).filter((s): s is Selector => !!s);
      if (selectors.length) sheet.rules.push({ selectors, declarations: parseDeclarations(body), order: order++ });
    }
  };
  walk(stripComments(css).replace(/@(?:import|charset|namespace)\b(?:"[^"]*"|'[^']*'|\([^)]*\)|[^;"'(])*;/gi, ""));
  return sheet;
}

// ---- matching --------------------------------------------------------------------------------

const elementChildren = (e: LiteElement) => e.children.filter((n): n is LiteElement => n.kind === "element");

/** An element's place among its siblings, worked out once per parent (a table may have 5000 rows). */
const siblingCache = new WeakMap<LiteElement, { list: LiteElement[]; index: Map<LiteElement, number> }>();
function position(el: LiteElement): { siblings: LiteElement[]; i: number } {
  if (!el.parent) return { siblings: [el], i: 0 };
  let c = siblingCache.get(el.parent);
  if (!c) {
    const list = elementChildren(el.parent);
    siblingCache.set(el.parent, (c = { list, index: new Map(list.map((e, k) => [e, k])) }));
  }
  return { siblings: c.list, i: c.index.get(el)! };
}

const classCache = new WeakMap<LiteElement, string[]>();
function classesOf(el: LiteElement): string[] {
  let c = classCache.get(el);
  if (!c) classCache.set(el, (c = (el.attrs.class ?? "").split(/\s+/).filter(Boolean)));
  return c;
}

function nth(expr: string, index: number): boolean {
  const e = expr.replace(/\s/g, "").toLowerCase();
  if (e === "odd") return index % 2 === 1;
  if (e === "even") return index % 2 === 0;
  const m = /^(-?\d*)n([+-]\d+)?$/.exec(e);
  if (!m) return Number(e) === index;
  const a = m[1] === "" ? 1 : m[1] === "-" ? -1 : Number(m[1]);
  const b = Number(m[2] ?? 0);
  return a === 0 ? index === b : (index - b) / a >= 0 && Number.isInteger((index - b) / a);
}

function matchesCompound(el: LiteElement, c: Compound): boolean {
  if (c.tag && el.tag !== c.tag) return false;
  if (c.id && el.attrs.id !== c.id) return false;
  if (c.classes.length) {
    const list = classesOf(el);
    if (!c.classes.every((k) => list.includes(k))) return false;
  }
  for (const a of c.attrs) {
    const v = el.attrs[a.name];
    if (v === undefined) return false;
    if (!a.op) continue;
    const want = a.value ?? "";
    const ok =
      a.op === "=" ? v === want
      : a.op === "~=" ? v.split(/\s+/).includes(want)
      : a.op === "^=" ? v.startsWith(want)
      : a.op === "$=" ? v.endsWith(want)
      : a.op === "*=" ? v.includes(want)
      : a.op === "|=" ? v === want || v.startsWith(want + "-")
      : false;
    if (!ok) return false;
  }
  for (const p of c.pseudos) {
    const { siblings, i } = position(el);
    const m = /^([a-z-]+)(?:\((.*)\))?$/.exec(p);
    const name = m?.[1];
    const arg = m?.[2] ?? "";
    if (name === "root" && el.parent) return false;
    else if (name === "first-child" && i !== 0) return false;
    else if (name === "last-child" && i !== siblings.length - 1) return false;
    else if (name === "only-child" && siblings.length !== 1) return false;
    else if (name === "nth-child" && !nth(arg, i + 1)) return false;
    else if (name === "nth-last-child" && !nth(arg, siblings.length - i)) return false;
    else if (name === "first-of-type" && siblings.find((s) => s.tag === el.tag) !== el) return false;
    else if (name === "last-of-type" && [...siblings].reverse().find((s) => s.tag === el.tag) !== el) return false;
    else if (name === "nth-of-type" && !nth(arg, siblings.filter((s) => s.tag === el.tag).indexOf(el) + 1)) return false;
    else if (name === "empty" && el.children.some((n) => n.kind === "element" || n.text.trim())) return false;
    else if (name === "not") {
      const inner = parseCompound(arg.trim());
      if (!inner || matchesCompound(el, inner)) return false;
    } else if (!["first-child", "last-child", "only-child", "nth-child", "nth-last-child", "first-of-type", "last-of-type", "nth-of-type", "empty", "not", "root"].includes(name ?? "")) return false;
  }
  return true;
}

function matches(el: LiteElement, sel: Selector, part = 0): boolean {
  const { compound } = sel.parts[part]!;
  if (!matchesCompound(el, compound)) return false;
  if (part === sel.parts.length - 1) return true;
  const join = sel.parts[part + 1] ? sel.parts[part]!.combinator || " " : " ";
  if (join === ">") return !!el.parent && matches(el.parent, sel, part + 1);
  if (join === " ") {
    for (let p = el.parent; p; p = p.parent) if (matches(p, sel, part + 1)) return true;
    return false;
  }
  const { siblings, i } = position(el);
  if (join === "+") return i > 0 && matches(siblings[i - 1]!, sel, part + 1);
  for (let k = i - 1; k >= 0; k--) if (matches(siblings[k]!, sel, part + 1)) return true;
  return false;
}

// ---- cascade ---------------------------------------------------------------------------------

type Indexed = { sel: Selector; rule: Rule; origin: number; order: number };

/** Selectors by what their last compound needs, so an element is only tested against likely ones. */
function indexRules(sheets: StyleSheet[]) {
  const byKey = new Map<string, Indexed[]>();
  let order = 0;
  sheets.forEach((sheet, i) => {
    for (const rule of sheet.rules) {
      order++;
      for (const sel of rule.selectors) {
        const c = sel.parts[0]!.compound;
        const key = c.id ? `#${c.id}` : c.classes.length ? `.${c.classes[0]}` : (c.tag ?? "*");
        const list = byKey.get(key) ?? [];
        list.push({ sel, rule, origin: i === 0 ? 0 : 1, order });
        byKey.set(key, list);
      }
    }
  });
  return (el: LiteElement): Indexed[] => {
    const best = new Map<Rule, Indexed>();
    const keys = new Set([el.tag, "*", ...(el.attrs.id ? [`#${el.attrs.id}`] : []), ...classesOf(el).map((k) => `.${k}`)]);
    for (const key of keys) {
      for (const r of byKey.get(key) ?? []) {
        const had = best.get(r.rule);
        if (had && had.sel.specificity >= r.sel.specificity) continue;
        if (matches(el, r.sel)) best.set(r.rule, r);
      }
    }
    return [...best.values()].sort(
      (a, b) => a.origin - b.origin || a.sel.specificity - b.sel.specificity || a.order - b.order,
    );
  };
}

/** HTML's presentational attributes: above the browser's own styles, below any style sheet. */
function attributeStyles(el: LiteElement): Computed {
  const out: Computed = {};
  const { attrs } = el;
  const size = (v: string) => (/%$/.test(v) ? v : `${parseFloat(v)}px`);
  if (attrs.align) {
    if (el.tag === "table" && attrs.align === "center") out["margin-left"] = out["margin-right"] = "auto";
    else if (el.tag !== "img" && el.tag !== "table") out["text-align"] = attrs.align.toLowerCase();
  }
  if (attrs.bgcolor) out["background-color"] = attrs.bgcolor;
  if (attrs.width && /^[\d.]+(px|%)?$/.test(attrs.width)) out.width = size(attrs.width);
  if (attrs.height && /^[\d.]+(px)?$/.test(attrs.height)) out.height = size(attrs.height);
  if (attrs.color) out.color = attrs.color;
  if (attrs.valign) out["vertical-align"] = attrs.valign.toLowerCase();
  if (attrs.nowrap !== undefined) out["white-space"] = "nowrap";
  if (attrs.hidden !== undefined) out.display = "none";
  const numbering = el.tag === "ol" && attrs.type ? { a: "lower-alpha", A: "upper-alpha", i: "lower-roman", I: "upper-roman", "1": "decimal" }[attrs.type] : undefined;
  if (numbering) out["list-style-type"] = numbering;
  const bordered = (v: string | undefined) => v !== undefined && v !== "0";
  if (el.tag === "table") {
    if (attrs.cellspacing !== undefined) out["border-spacing"] = size(attrs.cellspacing);
    if (bordered(attrs.border)) for (const [k, v] of expand("border", `${parseFloat(attrs.border!) || 1}px solid #808080`)) out[k] = v;
  } else if (el.tag === "td" || el.tag === "th") {
    let table = el.parent;
    while (table && table.tag !== "table") table = table.parent;
    if (table?.attrs.cellpadding !== undefined) for (const [k, v] of expand("padding", size(table.attrs.cellpadding))) out[k] = v;
    if (table && bordered(table.attrs.border)) for (const [k, v] of expand("border", "1px solid #808080")) out[k] = v;
  }
  return out;
}

/** `value` with its var()s replaced; null when one has neither a value nor a fallback. */
function resolveVars(value: string, vars: Computed, depth = 0): string | null {
  const at = value.indexOf("var(");
  if (at === -1) return value;
  if (depth > 20) return null;
  let level = 1;
  let end = at + 4;
  for (; end < value.length && level; end++) {
    if (value[end] === "(") level++;
    else if (value[end] === ")") level--;
  }
  const inner = value.slice(at + 4, end - 1);
  const comma = inner.indexOf(",");
  const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
  const known = Object.prototype.hasOwnProperty.call(vars, name) ? vars[name]! : comma === -1 ? null : inner.slice(comma + 1).trim();
  if (known === null) return null;
  return resolveVars(value.slice(0, at) + known + value.slice(end), vars, depth + 1);
}

/**
 * Every element's computed properties: as written, with inheritance, `var()` and `rem` resolved and
 * font sizes in px. The first sheet is the browser's own: any author rule beats it.
 */
export function cascade(root: LiteElement, sheets: StyleSheet[]): Map<LiteElement, Computed> {
  const rulesFor = indexRules(sheets);
  const out = new Map<LiteElement, Computed>();
  let rem = 16;

  const visit = (el: LiteElement, parent: Computed, inSvg: boolean) => {
    inSvg ||= el.tag === "svg";
    const hits = rulesFor(el);
    const inline = el.attrs.style ? parseDeclarations(el.attrs.style) : null;
    // In the order they win: the browser's, attributes, author rules, the style attribute, then
    // the !important ones again on top.
    const layers: [string, string][] = [];
    const take = (d: Declarations, important: boolean) => {
      for (const [k, v] of d) if (v.important === important) layers.push([k, v.value]);
    };
    for (const h of hits) if (h.origin === 0) take(h.rule.declarations, false);
    layers.push(...Object.entries(attributeStyles(el)));
    if (inSvg) for (const k of SVG_ATTRIBUTES) if (el.attrs[k]) layers.push([k, el.attrs[k]!]);
    for (const h of hits) if (h.origin === 1) take(h.rule.declarations, false);
    if (inline) take(inline, false);
    for (const h of hits) take(h.rule.declarations, true);
    if (inline) take(inline, true);

    const computed: Computed = {};
    for (const k of Object.keys(parent)) if (INHERITED.has(k) || k.startsWith("--")) computed[k] = parent[k]!;
    for (const [k, v] of layers) if (k.startsWith("--")) computed[k] = v;

    let fontSize: string | undefined;
    const set = (k: string, v: string) => {
      if (v === "inherit" || ((v === "unset" || v === "revert") && INHERITED.has(k))) {
        if (k === "font-size") fontSize = undefined;
        else if (parent[k] !== undefined) computed[k] = parent[k]!;
        else delete computed[k];
      } else if (v === "initial" || v === "unset" || v === "revert") {
        if (k === "font-size") fontSize = "16px";
        else delete computed[k];
      } else if (k === "font-size") fontSize = v;
      else computed[k] = v;
    };
    for (const [k, raw] of layers) {
      if (k.startsWith("--")) continue;
      const value = resolveVars(raw, computed);
      if (value === null) continue;
      const v = value.includes("rem") ? value.replace(/(-?[\d.]+)rem\b/g, (_, n: string) => `${parseFloat(n) * rem}px`) : value;
      if (raw !== value) for (const [k2, v2] of expand(k, v)) set(k2, v2);
      else set(k, v);
    }
    computed["font-size"] = resolveFontSize(fontSize, parent["font-size"] ?? "16px");
    if (!el.parent) rem = parseFloat(computed["font-size"]);
    // Relative line heights and spacings are inherited as lengths, not as ratios.
    const px = parseFloat(computed["font-size"]);
    for (const k of ["line-height", "letter-spacing", "word-spacing"]) {
      const v = computed[k];
      if (v && /(em|%)$/.test(v)) computed[k] = `${toPx(v, px, px) ?? px}px`;
    }
    out.set(el, computed);
    for (const child of el.children) if (child.kind === "element") visit(child, computed, inSvg);
  };
  visit(root, { "font-size": "16px", color: "#000", "font-family": "sans-serif", "line-height": "normal" }, false);
  return out;
}

const FONT_KEYWORDS: Record<string, number> = {
  "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32,
};

function resolveFontSize(value: string | undefined, parent: string): string {
  const p = parseFloat(parent) || 16;
  if (!value || value === "inherit") return `${p}px`;
  if (FONT_KEYWORDS[value]) return `${FONT_KEYWORDS[value]}px`;
  if (value === "smaller") return `${p / 1.2}px`;
  if (value === "larger") return `${p * 1.2}px`;
  const n = parseFloat(value);
  if (!Number.isFinite(n)) return `${p}px`;
  if (value.endsWith("em") && !value.endsWith("rem")) return `${n * p}px`;
  if (value.endsWith("%")) return `${(n / 100) * p}px`;
  return `${toPx(value, p) ?? p}px`;
}

/** A length in px. `em` is relative to `fontSize`, `%` to `percentOf` (null when there is none). */
export function toPx(value: string | undefined, fontSize: number, percentOf: number | null = null): number | null {
  if (value === undefined) return null;
  const v = value.trim().toLowerCase();
  if (v === "0") return 0;
  if (v === "thin") return 1;
  if (v === "medium") return 3;
  if (v === "thick") return 5;
  if (/^(calc|min|max|clamp)\(/.test(v)) return calcPx(v, fontSize, percentOf);
  const m = /^(-?[\d.]+)(px|pt|pc|em|rem|%|mm|cm|in|q|vw|vh|ex|ch)?$/.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]!);
  switch (m[2]) {
    case undefined:
    case "px": return n;
    case "pt": return (n * 96) / 72;
    case "pc": return n * 16;
    case "em": return n * fontSize;
    case "rem": return n * 16;
    case "ex": return n * fontSize * 0.5;
    case "ch": return n * fontSize * 0.55;
    case "%": return percentOf === null ? null : (n / 100) * percentOf;
    case "mm": return (n * 96) / 25.4;
    case "cm": return (n * 96) / 2.54;
    case "q": return (n * 96) / 101.6;
    case "in": return n * 96;
    default: return null;
  }
}

/** `calc()`: + - * / and brackets, with `min()`, `max()` and `clamp()` inside. */
function calcPx(expr: string, fontSize: number, percentOf: number | null): number | null {
  const tokens = expr.match(/(?:calc|min|max|clamp)?\(|\)|,|[*/]|[+-](?=\s)|[+-]?[\d.]+(?:e[+-]?\d+)?(?:[a-z]+|%)?/g) ?? [];
  let i = 0;
  let depth = 0;
  // NaN stands for what cannot be worked out, and spreads.
  const factor = (): number => {
    const t = tokens[i++];
    if (t === undefined || depth > 50) return NaN;
    if (!t.endsWith("(")) return toPx(t, fontSize, percentOf) ?? NaN;
    depth++;
    const args = [sum()];
    while (tokens[i] === "," && args.length < 100) {
      i++;
      args.push(sum());
    }
    if (tokens[i++] !== ")") return NaN;
    depth--;
    if (t === "min(") return Math.min(...args);
    if (t === "max(") return Math.max(...args);
    if (t === "clamp(") return Math.max(args[0]!, Math.min(args[1] ?? NaN, args[2] ?? NaN));
    return args[0]!;
  };
  const product = (): number => {
    let v = factor();
    while (tokens[i] === "*" || tokens[i] === "/") v = tokens[i++] === "*" ? v * factor() : v / factor();
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (tokens[i] === "+" || tokens[i] === "-") v = tokens[i++] === "+" ? v + product() : v - product();
    return v;
  };
  const v = sum();
  return i === tokens.length && Number.isFinite(v) ? v : null;
}

export const NAMED_COLORS: Record<string, string> = {
  black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff",
  yellow: "#ffff00", gray: "#808080", grey: "#808080", silver: "#c0c0c0", maroon: "#800000",
  purple: "#800080", fuchsia: "#ff00ff", lime: "#00ff00", olive: "#808000", navy: "#000080",
  teal: "#008080", aqua: "#00ffff", orange: "#ffa500", pink: "#ffc0cb", brown: "#a52a2a",
  darkgray: "#a9a9a9", darkgrey: "#a9a9a9", lightgray: "#d3d3d3", lightgrey: "#d3d3d3",
  dimgray: "#696969", dimgrey: "#696969", gainsboro: "#dcdcdc", whitesmoke: "#f5f5f5",
  darkblue: "#00008b", darkgreen: "#006400", darkred: "#8b0000", lightblue: "#add8e6",
  lightgreen: "#90ee90", lightyellow: "#ffffe0", gold: "#ffd700", indigo: "#4b0082",
  violet: "#ee82ee", crimson: "#dc143c", coral: "#ff7f50", salmon: "#fa8072", tomato: "#ff6347",
  orangered: "#ff4500", khaki: "#f0e68c", beige: "#f5f5dc", ivory: "#fffff0", linen: "#faf0e6",
  lavender: "#e6e6fa", skyblue: "#87ceeb", steelblue: "#4682b4", royalblue: "#4169e1",
  slategray: "#708090", slategrey: "#708090", darkslategray: "#2f4f4f", midnightblue: "#191970",
  seagreen: "#2e8b57", forestgreen: "#228b22", darkorange: "#ff8c00", firebrick: "#b22222",
  chocolate: "#d2691e", tan: "#d2b48c", wheat: "#f5deb3", snow: "#fffafa", honeydew: "#f0fff0",
  aliceblue: "#f0f8ff", ghostwhite: "#f8f8ff", mintcream: "#f5fffa", azure: "#f0ffff",
  cornsilk: "#fff8dc", seashell: "#fff5ee", oldlace: "#fdf5e6", floralwhite: "#fffaf0",
  mistyrose: "#ffe4e1", lightcyan: "#e0ffff", lightpink: "#ffb6c1", lightsalmon: "#ffa07a",
  lightseagreen: "#20b2aa", lightskyblue: "#87cefa", lightslategray: "#778899",
  lightsteelblue: "#b0c4de", darkcyan: "#008b8b", darkmagenta: "#8b008b", darkolivegreen: "#556b2f",
  darkviolet: "#9400d3", deeppink: "#ff1493", deepskyblue: "#00bfff", dodgerblue: "#1e90ff",
  goldenrod: "#daa520", hotpink: "#ff69b4", magenta: "#ff00ff", cyan: "#00ffff",
  mediumblue: "#0000cd", cadetblue: "#5f9ea0", cornflowerblue: "#6495ed", rebeccapurple: "#663399",
};

