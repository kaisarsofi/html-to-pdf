/**
 * `::before` and `::after` are boxes the browser draws that are not in the DOM, so nothing can
 * measure them. In the desktop copy (never the user's page), each one is replaced by a real
 * element with the pseudo-element's computed style and its content resolved to text: strings,
 * `attr()`, `counter()`, `counters()` and quotes. It then lays out, and is measured, like the
 * rest. Decorative pseudo-elements with empty content (dots, dividers, custom checkboxes) come
 * along as boxes.
 *
 * Inserting an element could change which `:first-child`-style rules match. The size of each
 * affected element and its children is compared before and after, and any replacement that
 * changed the layout is undone, so the result is never worse than leaving the pseudo-element out.
 */

import { formatCounter, cssString } from "../core/markers.js";

const TAG = "h2p-pseudo";
const MARK_BEFORE = "data-h2p-before";
const MARK_AFTER = "data-h2p-after";
/** Style properties not copied: the replacement must not count or generate content itself. */
const SKIP = new Set(["content", "counter-increment", "counter-reset", "counter-set", "quotes"]);

type Win = Window & typeof globalThis;

/** Splits a computed `content` value into its parts: strings, functions and keywords. */
export function contentTokens(value: string): string[] {
  const tokens: string[] = [];
  const re = /\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[a-z-]+\((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)])*\)|\/|[^\s"'/]+)/gy;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) tokens.push(m[1]!);
  return tokens;
}

/** The counter values in scope for each element, worked out in document order the CSS way. */
type Counters = Map<string, number[]>;

function parseCounterList(value: string, defaultValue: number): [string, number][] {
  if (!value || value === "none") return [];
  const out: [string, number][] = [];
  const parts = value.trim().split(/\s+/);
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i]!;
    const next = Number(parts[i + 1]);
    if (parts[i + 1] !== undefined && Number.isFinite(next)) {
      out.push([name, next]);
      i++;
    } else out.push([name, defaultValue]);
  }
  return out;
}

/**
 * Replaces the pseudo-elements under `root` with real elements. Returns how many were replaced.
 * `root` must be attached to a document with its stylesheets.
 */
export function materializePseudoElements(root: Element): number {
  const doc = root.ownerDocument;
  const win = doc.defaultView as Win;
  const candidates = pseudoCandidates(root, win);
  if (!candidates.length) return 0;

  const style = doc.createElement("style");
  style.textContent = `[${MARK_BEFORE}]::before{content:none!important}[${MARK_AFTER}]::after{content:none!important}`;
  doc.head.appendChild(style);

  // Counters, only when some content uses them: simulated over the whole tree in order.
  const needCounters = candidates.some(({ el }) =>
    ["::before", "::after"].some((p) => /counters?\(/.test(win.getComputedStyle(el, p).content)),
  );
  const countersAt = needCounters ? simulateCounters(root, win) : null;

  type Done = { el: Element; nodes: Element[]; sizes: number[] };
  const done: Done[] = [];
  const sizesOf = (el: Element) => {
    const list = [el, ...Array.from(el.children).filter((c) => c.tagName.toLowerCase() !== TAG)];
    return list.flatMap((e) => {
      const r = e.getBoundingClientRect();
      return [r.width, r.height];
    });
  };
  const before = new Map<Element, number[]>();
  for (const { el } of candidates) before.set(el, sizesOf(el));

  let depth = 0; // quote nesting, approximate: open-quote / close-quote in document order
  for (const { el } of candidates) {
    const nodes: Element[] = [];
    for (const which of ["::before", "::after"] as const) {
      const cs = win.getComputedStyle(el, which);
      if (!cs.content || cs.content === "none" || cs.content === "normal" || cs.display === "none") continue;
      const counters = countersAt?.get(el)?.[which === "::before" ? 0 : 1] ?? new Map();
      const resolved = resolveContent(cs.content, el, counters, cs.quotes, () => depth++, () => (depth = Math.max(0, depth - 1)), depth);
      if (resolved === null) continue;
      const node = doc.createElement(TAG);
      for (let i = 0; i < cs.length; i++) {
        const prop = cs.item(i);
        if (!SKIP.has(prop)) node.style.setProperty(prop, cs.getPropertyValue(prop));
      }
      if (resolved.image) {
        const img = doc.createElement("img");
        img.src = resolved.image;
        img.alt = "";
        node.appendChild(img);
      } else if (resolved.text) node.textContent = resolved.text;
      if (which === "::before") {
        el.insertBefore(node, el.firstChild);
        el.setAttribute(MARK_BEFORE, "");
      } else {
        el.appendChild(node);
        el.setAttribute(MARK_AFTER, "");
      }
      nodes.push(node);
    }
    if (nodes.length) done.push({ el, nodes, sizes: before.get(el)! });
  }

  // Undo any replacement that changed the size of its element or of the element's children.
  let kept = 0;
  for (const d of done) {
    const now = sizesOf(d.el);
    const same = now.length === d.sizes.length && now.every((v, i) => Math.abs(v - d.sizes[i]!) < 0.6);
    if (same) {
      kept += d.nodes.length;
      continue;
    }
    d.nodes.forEach((n) => n.remove());
    d.el.removeAttribute(MARK_BEFORE);
    d.el.removeAttribute(MARK_AFTER);
  }
  return kept;
}

/** Elements that have a ::before or ::after with content. */
function pseudoCandidates(root: Element, win: Win): { el: Element }[] {
  // Narrow the search with the stylesheets' own selectors when they can be read; any sheet that
  // cannot (cross-origin) means every element has to be checked.
  const selectors: string[] = [];
  let unreadable = false;
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      const r = rule as CSSStyleRule & { cssRules?: CSSRuleList };
      if (r.selectorText && /::?(before|after)\b/i.test(r.selectorText)) {
        for (const part of r.selectorText.split(",")) {
          if (/::?(before|after)\b/i.test(part)) selectors.push(part.replace(/::?(before|after)\b/gi, "").trim() || "*");
        }
      }
      if (r.cssRules) walk(r.cssRules);
    }
  };
  for (const sheet of Array.from(root.ownerDocument.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {
      unreadable = true;
    }
  }
  let pool: Element[];
  if (unreadable) pool = [root, ...Array.from(root.querySelectorAll("*"))].slice(0, 30000);
  else {
    const set = new Set<Element>();
    for (const sel of selectors) {
      try {
        if (root.matches(sel)) set.add(root);
        root.querySelectorAll(sel).forEach((e) => set.add(e));
      } catch {
        /* a selector that only made sense with its pseudo-element */
      }
    }
    pool = [...set];
  }
  const out: { el: Element }[] = [];
  for (const el of pool) {
    if (el.tagName.toLowerCase() === TAG) continue;
    const b = win.getComputedStyle(el, "::before").content;
    const a = win.getComputedStyle(el, "::after").content;
    const has = (v: string) => v && v !== "none" && v !== "normal";
    if (has(b) || has(a)) out.push({ el });
  }
  // Document order, so quotes nest the way they read.
  out.sort((x, y) => (x.el.compareDocumentPosition(y.el) & 4 ? -1 : 1));
  return out;
}

const QUOTE_DEFAULTS = ["\u201c", "\u201d", "\u2018", "\u2019"];

function resolveContent(
  value: string,
  el: Element,
  counters: Counters,
  quotes: string,
  open: () => number,
  close: () => void,
  depth: number,
): { text: string; image?: string } | null {
  const tokens = contentTokens(value);
  const slash = tokens.indexOf("/");
  const parts = slash >= 0 ? tokens.slice(0, slash) : tokens;
  const quoteList = quotes && quotes !== "auto" && quotes !== "none" ? contentTokens(quotes).map((q) => cssString(q) ?? "") : QUOTE_DEFAULTS;
  let text = "";
  for (const t of parts) {
    const str = cssString(t);
    if (str !== null) {
      text += str;
      continue;
    }
    const fn = /^([a-z-]+)\((.*)\)$/s.exec(t);
    if (fn) {
      const [, name, rawArgs] = fn;
      const args = rawArgs!.split(",").map((a) => a.trim());
      if (name === "attr") text += el.getAttribute(args[0]!.split(/\s+/)[0]!) ?? "";
      else if (name === "counter") {
        const list = counters.get(args[0]!) ?? [0];
        text += formatCounter(list[list.length - 1]!, args[1] || "decimal");
      } else if (name === "counters") {
        const list = counters.get(args[0]!) ?? [0];
        const sep = cssString(args[1] ?? '""') ?? "";
        text += list.map((n) => formatCounter(n, args[2] || "decimal")).join(sep);
      } else if (name === "url") {
        const url = cssString(args[0]!) ?? args[0]!;
        return { text: "", image: url };
      }
      continue;
    }
    if (t === "open-quote") {
      const d = open();
      text += quoteList[(d % 2) * 2] ?? "";
    } else if (t === "close-quote") {
      close();
      text += quoteList[((Math.max(0, depth - 1)) % 2) * 2 + 1] ?? "";
    } else if (t === "no-open-quote") open();
    else if (t === "no-close-quote") close();
  }
  return { text };
}

/**
 * For each element with pseudo-elements, the counters in scope at its ::before and ::after, by
 * walking the tree in document order: `counter-reset` starts a new counter (scoped to the element,
 * its descendants and its following siblings), `counter-set` sets it, `counter-increment` adds.
 * Pseudo-elements have their own increments (`li::before { counter-increment: step }`).
 */
function simulateCounters(root: Element, win: Win): Map<Element, [Counters, Counters]> {
  const result = new Map<Element, [Counters, Counters]>();
  // name -> stack of [value, scope owner (the parent whose children share it)]
  const stacks = new Map<string, { value: number; owner: Element | null }[]>();
  const snapshot = (): Counters => {
    const out: Counters = new Map();
    for (const [name, stack] of stacks) if (stack.length) out.set(name, stack.map((s) => s.value));
    return out;
  };
  const apply = (style: CSSStyleDeclaration, owner: Element | null) => {
    for (const [name, v] of parseCounterList(style.counterReset, 0)) {
      const stack = stacks.get(name) ?? [];
      stack.push({ value: v, owner });
      stacks.set(name, stack);
    }
    for (const [name, v] of parseCounterList(style.getPropertyValue("counter-set"), 0)) {
      const stack = stacks.get(name);
      if (stack?.length) stack[stack.length - 1]!.value = v;
      else stacks.set(name, [{ value: v, owner }]);
    }
    for (const [name, v] of parseCounterList(style.counterIncrement, 1)) {
      const stack = stacks.get(name);
      if (stack?.length) stack[stack.length - 1]!.value += v;
      else stacks.set(name, [{ value: v, owner }]);
    }
  };
  const visit = (el: Element) => {
    const style = win.getComputedStyle(el);
    if (style.display === "none") return;
    apply(style, el.parentElement);
    const before = win.getComputedStyle(el, "::before");
    const hasBefore = before.content && before.content !== "none" && before.content !== "normal";
    if (hasBefore) apply(before, el);
    const atBefore = snapshot();
    for (const child of Array.from(el.children)) visit(child);
    // Counters created by this element's children end with this element.
    for (const stack of stacks.values()) {
      while (stack.length && stack[stack.length - 1]!.owner === el) stack.pop();
    }
    const after = win.getComputedStyle(el, "::after");
    if (after.content && after.content !== "none" && after.content !== "normal") apply(after, el);
    const atAfter = snapshot();
    if (hasBefore || atAfter.size) result.set(el, [atBefore, atAfter]);
  };
  visit(root);
  return result;
}
