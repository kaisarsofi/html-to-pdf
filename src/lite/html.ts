/**
 * A small, forgiving HTML parser for documents written to be printed: invoices, quotes, statements.
 * It builds a tree of elements and text, closes what the author left open the way browsers do for
 * the common cases (`<p>`, `<li>`, `<td>`, `<tr>`), and never throws.
 */

export type LiteText = { kind: "text"; text: string; parent: LiteElement | null };
export type LiteElement = {
  kind: "element";
  tag: string;
  attrs: Record<string, string>;
  children: LiteNode[];
  parent: LiteElement | null;
};
export type LiteNode = LiteElement | LiteText;

const VOID = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
]);
const RAW_TEXT = new Set(["style", "script", "textarea", "title"]);
/** Starting one of these closes an open `<p>`. */
const CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "div", "dl", "fieldset", "footer", "form", "h1", "h2",
  "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", reg: "®", trade: "™",
  hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•",
  middot: "·", times: "×", divide: "÷", euro: "€", pound: "£", yen: "¥", cent: "¢", rupee: "₹",
  deg: "°", plusmn: "±", sect: "§", para: "¶", laquo: "«", raquo: "»", larr: "←", rarr: "→",
  uarr: "↑", darr: "↓", check: "✓", frac12: "½", frac14: "¼", frac34: "¾", ensp: "\u2002",
  emsp: "\u2003", thinsp: "\u2009", zwj: "\u200d", zwnj: "\u200c", shy: "\u00ad",
};

export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const cp = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function element(tag: string, attrs: Record<string, string>, parent: LiteElement | null): LiteElement {
  return { kind: "element", tag, attrs, children: [], parent };
}

const ATTR = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null);
  for (const m of source.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

const MAX_DEPTH = 250;

/** Parses `html` into `<html><body>…`, whether it is a whole document or a fragment. */
export function parseHtml(html: string): { root: LiteElement; styles: string[]; stylesheetLinks: string[]; title?: string; lang?: string } {
  const htmlEl = element("html", Object.create(null), null);
  const root = element("body", Object.create(null), htmlEl);
  htmlEl.children.push(root);
  const styles: string[] = [];
  const stylesheetLinks: string[] = [];
  let title: string | undefined;
  let lang: string | undefined;
  let current = root;
  const depths = new Map<LiteElement, number>();
  let i = 0;

  const open = (tag: string) => {
    for (let e: LiteElement | null = current; e && e !== root; e = e.parent) if (e.tag === tag) return e;
    return null;
  };
  const closeTo = (target: LiteElement) => {
    current = target.parent ?? root;
  };
  /** Closes the innermost open `names`, without leaving the element that contains them. */
  const autoClose = (tag: string) => {
    if (CLOSES_P.has(tag)) {
      const p = open("p");
      if (p) closeTo(p);
    }
    /** The outermost of `names` that is open, not looking past `stopAt`. */
    const closeIfOpen = (names: string[], stopAt: string[]) => {
      let found: LiteElement | null = null;
      for (let e: LiteElement | null = current; e && e !== root && !stopAt.includes(e.tag); e = e.parent) if (names.includes(e.tag)) found = e;
      if (found) closeTo(found);
    };
    if (tag === "li") closeIfOpen(["li"], ["ul", "ol"]);
    if (tag === "dt" || tag === "dd") closeIfOpen(["dt", "dd"], ["dl"]);
    if (tag === "td" || tag === "th") closeIfOpen(["td", "th"], ["tr", "table"]);
    if (tag === "tr") closeIfOpen(["tr", "td", "th"], ["table", "thead", "tbody", "tfoot"]);
    if (tag === "thead" || tag === "tbody" || tag === "tfoot") closeIfOpen(["thead", "tbody", "tfoot", "tr", "td", "th"], ["table"]);
    if (tag === "option") closeIfOpen(["option"], ["select"]);
  };

  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      addText(html.slice(i));
      break;
    }
    if (lt > i) addText(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = html.indexOf(">", lt);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    const closing = html[lt + 1] === "/";
    const nameMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(html.slice(lt + (closing ? 2 : 1), lt + 40));
    if (!nameMatch) {
      addText("<");
      i = lt + 1;
      continue;
    }
    const tag = nameMatch[0].toLowerCase();
    // The end of the tag, skipping `>` inside quoted attribute values.
    let j = lt + 1 + (closing ? 1 : 0) + tag.length;
    let quote = "";
    for (; j < html.length; j++) {
      const c = html[j];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    const inner = html.slice(lt + 1 + (closing ? 1 : 0) + tag.length, j);
    i = j + 1;

    if (closing) {
      const target = open(tag);
      if (target) closeTo(target);
      else if (tag === "p") current.children.push(element("p", Object.create(null), current)); // `</p>` alone is an empty p
      continue;
    }
    const attrs = parseAttrs(inner);
    if (tag === "html" && attrs.lang) lang = attrs.lang;
    if (tag === "html" || tag === "body") Object.assign(tag === "html" ? htmlEl.attrs : root.attrs, attrs);
    if (tag === "html" || tag === "head" || tag === "body") continue;

    if (RAW_TEXT.has(tag)) {
      const end = html.toLowerCase().indexOf(`</${tag}`, i);
      const content = html.slice(i, end === -1 ? html.length : end);
      i = end === -1 ? html.length : html.indexOf(">", end) + 1 || html.length;
      if (tag === "style") styles.push(content);
      else if (tag === "title") {
        if (!open("svg")) title = decodeEntities(content).trim();
      }
      else if (tag === "textarea") {
        const el = element(tag, attrs, current);
        el.children.push({ kind: "text", text: decodeEntities(content), parent: el });
        current.children.push(el);
      }
      continue;
    }
    if (tag === "link" && /stylesheet/i.test(attrs.rel ?? "")) stylesheetLinks.push(attrs.href ?? "");
    if (tag === "meta" || tag === "link" || tag === "base") continue;

    autoClose(tag);
    const el = element(tag, attrs, current);
    current.children.push(el);
    // Like browsers, no deeper than a limit: what is nested further becomes siblings.
    if (!VOID.has(tag) && !(inner.trimEnd().endsWith("/") && tag !== "div" && tag !== "span" && tag !== "p")) {
      depths.set(el, (depths.get(current) ?? 0) + 1);
      if (depths.get(el)! < MAX_DEPTH) current = el;
    }
  }
  return { root: htmlEl, styles, stylesheetLinks, ...(title ? { title } : {}), ...(lang ? { lang } : {}) };

  function addText(raw: string) {
    // HTML drops a line break right after <pre>.
    if (current.tag === "pre" && !current.children.length) raw = raw.replace(/^\r?\n/, "");
    if (!raw) return;
    // Control characters are nothing to see, and no font has them.
    const text = decodeEntities(raw).replace(/[\0-\x08\x0B\x0E-\x1F\x7F]/g, "");
    if (text) current.children.push({ kind: "text", text, parent: current });
  }
}
