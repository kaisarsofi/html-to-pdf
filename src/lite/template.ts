/**
 * Filling an HTML template with data, Mustache-style:
 *
 *   {{ customer.name }}         the value, HTML-escaped
 *   {{{ notesHtml }}}           the value as HTML (only for HTML you trust)
 *   {{#each items}} … {{/each}}  once per item; inside, {{ name }} is the item's, {{ @index }} counts from 0,
 *                               {{ @number }} from 1, {{ this }} is the item itself, {{ ../title }} the outer value
 *   {{#if paid}} … {{else}} … {{/if}}   and {{#unless}}: empty arrays, "", 0, null and false are false
 *
 * Escaping is the default, so a customer's name can never inject markup into the document.
 */

type Scope = { value: unknown; parent: Scope | null; index?: number };

/** `v` as text; nothing for an object that cannot be one (no prototype, or `{ "toString": 1 }` from JSON). */
const text = (v: unknown) => {
  try {
    return String(v ?? "");
  } catch {
    return "";
  }
};

const escape = (v: unknown) =>
  text(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const own = (o: unknown, k: string) => o !== null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);

function lookup(path: string, scope: Scope): unknown {
  let s: Scope | null = scope;
  let p = path.trim();
  while (p.startsWith("../")) {
    s = s?.parent ?? s;
    p = p.slice(3);
  }
  if (!s) return undefined;
  if (p === "this" || p === ".") return s.value;
  if (p === "@index") return s.index;
  if (p === "@number") return s.index === undefined ? undefined : s.index + 1;
  const keys = p.replace(/^this\./, "").split(".");
  // The nearest scope that has the first key, as Mustache does.
  for (let at: Scope | null = s; at; at = at.parent) {
    if (!own(at.value, keys[0]!)) continue;
    let v: unknown = at.value;
    for (const k of keys) v = own(v, k) ? (v as Record<string, unknown>)[k] : undefined;
    return v;
  }
  return undefined;
}

const truthy = (v: unknown) => (Array.isArray(v) ? v.length > 0 : !!v);

type Node =
  | { kind: "text"; text: string }
  | { kind: "value"; path: string; raw: boolean }
  | { kind: "block"; name: "each" | "if" | "unless"; path: string; body: Node[]; otherwise: Node[] };

// One quantifier in each, and no brace inside: overlapping `\s*` here once took a minute over 1,000 spaces.
const TAG = /\{\{\{([^{}]*)\}\}\}|\{\{([^{}]*)\}\}/g;
const SIGIL = /^([#/]?)(?:(each|if|unless|else)\b)?/;
/** Blocks inside blocks: more would overflow the stack when filled. */
const MAX_DEPTH = 500;

function parse(template: string): Node[] {
  const root: Node[] = [];
  const stack: { node: Extract<Node, { kind: "block" }>; inElse: boolean }[] = [];
  const out = () => {
    const top = stack[stack.length - 1];
    return top ? (top.inElse ? top.node.otherwise : top.node.body) : root;
  };
  let last = 0;
  for (const m of template.matchAll(TAG)) {
    if (m.index! > last) out().push({ kind: "text", text: template.slice(last, m.index) });
    last = m.index! + m[0].length;
    if (m[1] !== undefined) {
      out().push({ kind: "value", path: m[1].trim(), raw: true });
      continue;
    }
    const inner = m[2]!.trim();
    const [head, sigil, keyword] = SIGIL.exec(inner)!;
    const rest = inner.slice(head.length).trim();
    if (sigil === "#" && keyword && keyword !== "else") {
      const node: Extract<Node, { kind: "block" }> = { kind: "block", name: keyword as "each" | "if" | "unless", path: rest, body: [], otherwise: [] };
      if (stack.length >= MAX_DEPTH) throw new Error(`html-to-pdf: template nests blocks more than ${MAX_DEPTH} deep`);
      out().push(node);
      stack.push({ node, inElse: false });
    } else if (sigil === "/" && keyword) {
      if (stack[stack.length - 1]?.node.name === keyword) stack.pop();
      else throw new Error(`html-to-pdf: template has {{/${keyword}}} without its {{#${keyword}}}`);
    } else if (keyword === "else" && !sigil) {
      const top = stack[stack.length - 1];
      if (!top) throw new Error("html-to-pdf: template has {{else}} outside {{#if}} or {{#each}}");
      top.inElse = true;
    } else {
      out().push({ kind: "value", path: keyword ? `${keyword} ${rest}`.trim() : rest, raw: false });
    }
  }
  if (stack.length) throw new Error(`html-to-pdf: template's {{#${stack[stack.length - 1]!.node.name}}} is never closed`);
  if (last < template.length) root.push({ kind: "text", text: template.slice(last) });
  return root;
}

function render(nodes: Node[], scope: Scope): string {
  let out = "";
  for (const n of nodes) {
    if (n.kind === "text") out += n.text;
    else if (n.kind === "value") {
      const v = lookup(n.path, scope);
      out += n.raw ? text(v) : escape(v);
    } else {
      const v = lookup(n.path, scope);
      if (n.name === "each") {
        const list = Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v) : [];
        if (!list.length) out += render(n.otherwise, scope);
        list.forEach((item, index) => (out += render(n.body, { value: item, parent: scope, index })));
      } else {
        const yes = n.name === "if" ? truthy(v) : !truthy(v);
        out += render(yes ? n.body : n.otherwise, scope);
      }
    }
  }
  return out;
}

/** `template` with `{{ }}` filled from `data`. Throws on an unbalanced block. */
export function fillTemplate(template: string, data: unknown): string {
  return render(parse(template), { value: data, parent: null });
}
