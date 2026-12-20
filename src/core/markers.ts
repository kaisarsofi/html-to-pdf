/**
 * List markers. A list item's bullet or number is not in the DOM (it is the `::marker` box), so
 * it is worked out here from `list-style-type` and the item's position, the way the browser does.
 */

export type Marker =
  | { kind: "text"; text: string }
  | { kind: "shape"; shape: "disc" | "circle" | "square" | "disclosure-open" | "disclosure-closed" };

const SHAPES = new Set(["disc", "circle", "square", "disclosure-open", "disclosure-closed"]);

function alpha(n: number, upper: boolean): string {
  if (n <= 0) return String(n);
  let s = "";
  while (n > 0) {
    n--;
    s = String.fromCharCode(97 + (n % 26)) + s;
    n = Math.floor(n / 26);
  }
  return upper ? s.toUpperCase() : s;
}

function roman(n: number, upper: boolean): string {
  if (n <= 0 || n >= 4000) return String(n);
  const table: [number, string][] = [
    [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
    [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
  ];
  let s = "";
  for (const [value, letters] of table) {
    while (n >= value) {
      s += letters;
      n -= value;
    }
  }
  return upper ? s.toUpperCase() : s;
}

const GREEK = "αβγδεζηθικλμνξοπρστυφχψω";
function greek(n: number): string {
  if (n <= 0) return String(n);
  let s = "";
  while (n > 0) {
    n--;
    s = GREEK[n % 24] + s;
    n = Math.floor(n / 24);
  }
  return s;
}

/** A counter value in a CSS counter style (the ones browsers ship for lists; others as decimal). */
export function formatCounter(n: number, style: string): string {
  switch (style) {
    case "decimal-leading-zero":
      return n >= 0 && n < 10 ? `0${n}` : String(n);
    case "lower-alpha":
    case "lower-latin":
      return alpha(n, false);
    case "upper-alpha":
    case "upper-latin":
      return alpha(n, true);
    case "lower-roman":
      return roman(n, false);
    case "upper-roman":
      return roman(n, true);
    case "lower-greek":
      return greek(n);
    case "disc":
      return "•";
    case "circle":
      return "◦";
    case "square":
      return "▪";
    case "none":
      return "";
    default:
      return String(n);
  }
}

/** Unquotes a CSS string value: `"→ "` -> `→ `. */
export function cssString(value: string): string | null {
  const m = /^\s*(["'])((?:\\.|(?!\1).)*)\1\s*$/.exec(value);
  if (!m) return null;
  return m[2]!.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16))).replace(/\\(.)/g, "$1");
}

/**
 * The marker for a list item: `type` is its computed `list-style-type`, `content` the computed
 * `content` of its `::marker` (a string overrides everything), `ordinal` its number in the list.
 */
export function markerFor(type: string, ordinal: number, content = "normal"): Marker | null {
  const custom = cssString(content);
  if (custom !== null) return custom.trim() ? { kind: "text", text: custom } : null;
  if (!type || type === "none") return null;
  const quoted = cssString(type);
  if (quoted !== null) return quoted.trim() ? { kind: "text", text: quoted } : null;
  if (SHAPES.has(type)) return { kind: "shape", shape: type as Extract<Marker, { kind: "shape" }>["shape"] };
  return { kind: "text", text: `${formatCounter(ordinal, type)}. ` };
}

type ListItemLike = {
  parentElement: { tagName: string; hasAttribute(n: string): boolean; getAttribute(n: string): string | null; children: ArrayLike<unknown> } | null;
  hasAttribute(n: string): boolean;
  getAttribute(n: string): string | null;
};

/**
 * The item's number: `<ol start>`, `reversed` and `<li value>` as the browser applies them.
 * `isItem` says which siblings are list items (display: list-item).
 */
export function ordinalOf(li: ListItemLike, isItem: (el: unknown) => boolean): number {
  const list = li.parentElement;
  if (!list) return 1;
  const items = Array.from(list.children).filter(isItem);
  const isOl = list.tagName === "OL";
  const reversed = isOl && list.hasAttribute("reversed");
  const start = isOl && list.hasAttribute("start") ? parseInt(list.getAttribute("start") ?? "", 10) : NaN;
  let n = Number.isFinite(start) ? start : reversed ? items.length : 1;
  for (const item of items as ListItemLike[]) {
    const value = parseInt(item.getAttribute("value") ?? "", 10);
    if (item.hasAttribute("value") && Number.isFinite(value)) n = value;
    if (item === li) return n;
    n += reversed ? -1 : 1;
  }
  return n;
}
