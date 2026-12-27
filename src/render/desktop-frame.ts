/**
 * desktop-frame.ts
 *
 * Renders a copy of an element in a hidden frame at desktop width, in a chosen
 * theme, so the PDF is the same no matter how small or dark the user's window is.
 *
 * Responsive CSS reads the VIEWPORT width, not the element's, so a copy placed in
 * the same page would still lay out as narrow as the window. A frame has its own
 * viewport: at 1440px wide every desktop breakpoint applies. The copy keeps the
 * element's own width (measured on the page, then held to a sensible range), so
 * its layout matches the desktop screen rather than filling the frame.
 */

import { materializePseudoElements } from "./pseudo.js";
import type { ResolvedRender } from "../config.js";

export type DesktopRender = {
  /** The copy to export. */
  root: HTMLElement;
  /** Its width in CSS px. */
  contentWidth: number;
  /** Removes the frame. Always call it, even if exporting fails. */
  dispose: () => void;
};

const MIN_FRAME_HEIGHT = 1123;

/** Overrides that stop an ancestor's layout (fixed heights, scrolling, flex) from clipping or reshaping the copy. */
const NEUTRAL_SHELL =
  "display:block;position:static;float:none;width:auto;height:auto;min-width:0;min-height:0;max-width:none;max-height:none;" +
  "overflow:visible;padding:0;margin:0;border:0;transform:none;background:none;box-shadow:none;";

function whenLoaded(node: HTMLLinkElement): Promise<void> {
  return new Promise((resolve) => {
    node.addEventListener("load", () => resolve(), { once: true });
    node.addEventListener("error", () => resolve(), { once: true });
  });
}

function whenImageReady(image: HTMLImageElement): Promise<void> {
  if (image.complete) return Promise.resolve();
  return new Promise((resolve) => {
    image.addEventListener("load", () => resolve(), { once: true });
    image.addEventListener("error", () => resolve(), { once: true });
  });
}

function themeClasses(
  source: Document,
  theme: ResolvedRender["theme"],
): string {
  const kept = Array.from(source.documentElement.classList).filter(
    (c) => c !== "dark" && c !== "light",
  );
  if (theme === "auto")
    return Array.from(source.documentElement.classList).join(" ");
  return kept.concat(theme).join(" ");
}

export async function createDesktopRender(
  source: Element,
  config: ResolvedRender,
): Promise<DesktopRender> {
  const sourceDoc = source.ownerDocument;
  const measured = source.getBoundingClientRect().width;
  const contentWidth =
    config.contentWidth === "auto"
      ? Math.round(
          Math.min(
            config.maxContentWidth,
            Math.max(config.minContentWidth, measured > 0 ? measured : 900),
          ),
        )
      : config.contentWidth;

  const frame = sourceDoc.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  Object.assign(frame.style, {
    position: "fixed",
    left: "-10000px",
    top: "0",
    width: `${config.viewportWidth}px`,
    height: `${MIN_FRAME_HEIGHT}px`,
    border: "0",
    pointerEvents: "none",
    visibility: "hidden",
  });
  sourceDoc.body.appendChild(frame);
  const dispose = () => frame.remove();

  try {
    const doc = frame.contentDocument;
    if (!doc) throw new Error("could not create the render frame");

    const scheme =
      config.theme === "dark"
        ? "dark"
        : config.theme === "light"
          ? "light"
          : "";
    doc.open();
    doc.write(
      `<!doctype html><html${scheme ? ` data-theme="${scheme}" style="color-scheme:${scheme}"` : ""}><head><meta charset="utf-8"></head><body></body></html>`,
    );
    doc.close();

    doc.documentElement.className = themeClasses(sourceDoc, config.theme);
    if (sourceDoc.documentElement.lang)
      doc.documentElement.lang = sourceDoc.documentElement.lang;
    if (sourceDoc.documentElement.dir)
      doc.documentElement.dir = sourceDoc.documentElement.dir;
    doc.body.className = sourceDoc.body.className;

    // Stylesheets: the same ones the page uses, so every rule (and font-face) applies.
    const sheetLoads: Promise<void>[] = [];
    sourceDoc.head
      .querySelectorAll<HTMLElement>('link[rel="stylesheet"], style')
      .forEach((node) => {
        const copy = node.cloneNode(true) as HTMLElement;
        if (copy instanceof HTMLLinkElement) sheetLoads.push(whenLoaded(copy));
        doc.head.appendChild(copy);
      });
    await Promise.all(sheetLoads);
    if (config.media === "print") usePrintRules(doc);

    // Ancestors: empty shells with the same tag and classes, so descendant selectors
    // and inherited text styles still apply, with their layout neutralised.
    let parent: HTMLElement = doc.body;
    const chain: Element[] = [];
    for (
      let el = source.parentElement;
      el && el !== sourceDoc.body && el !== sourceDoc.documentElement;
      el = el.parentElement
    ) {
      chain.unshift(el);
    }
    for (const ancestor of chain) {
      const shell = doc.createElement(ancestor.tagName.toLowerCase());
      if (ancestor.className && typeof ancestor.className === "string")
        shell.className = ancestor.className;
      for (const attr of Array.from(ancestor.attributes)) {
        if (
          attr.name.startsWith("data-") ||
          attr.name === "dir" ||
          attr.name === "lang"
        )
          shell.setAttribute(attr.name, attr.value);
      }
      shell.style.cssText = NEUTRAL_SHELL;
      parent.appendChild(shell);
      parent = shell;
    }

    const root = doc.importNode(source, true) as HTMLElement;
    await copyLiveState(source, root);
    const frames = copyFrames(source, root);
    if (config.hide)
      root.querySelectorAll(config.hide).forEach((node) => node.remove());
    root
      .querySelectorAll("img")
      .forEach((image) => image.removeAttribute("loading"));
    doc.body.style.margin = "0";
    // Keep the document at the width it has on a desktop screen; the (wider) frame
    // only decides which responsive rules apply.
    root.style.width = `${contentWidth}px`;
    root.style.maxWidth = "none";
    root.style.flex = "none";
    root.style.margin = "0";
    parent.appendChild(root);
    // A template kept hidden on screen (display: none, the hidden attribute) is shown in the copy.
    root.removeAttribute("hidden");
    if (doc.defaultView!.getComputedStyle(root).display === "none") root.style.display = "block";
    if (doc.defaultView!.getComputedStyle(root).visibility === "hidden") root.style.visibility = "visible";

    await doc.fonts?.ready;
    await Promise.all(
      Array.from(root.querySelectorAll("img")).map(whenImageReady),
    );
    await Promise.all(frames.map(([from, to]) => readyFrame(from, to, config.expandScrollAreas)));
    if (config.expandScrollAreas) expandScrollAreas(root);
    // ::before / ::after become real elements, so they can be measured and drawn.
    materializePseudoElements(root);
    await Promise.all(
      Array.from(root.querySelectorAll<HTMLImageElement>("h2p-pseudo img")).map(whenImageReady),
    );

    frame.style.height = `${Math.max(root.scrollHeight, MIN_FRAME_HEIGHT)}px`;
    return { root, contentWidth, dispose };
  } catch (err) {
    dispose();
    throw err;
  }
}

/**
 * `importNode` copies attributes, not state: what the user typed into a field, ticked, or chose,
 * and what a script drew on a canvas, would all be lost. Both trees have the same shape here, so
 * the controls pair up in document order.
 */
async function copyLiveState(source: Element, copy: Element): Promise<void> {
  const selector = "input, textarea, select, canvas";
  const from = Array.from(source.querySelectorAll(selector));
  const to = Array.from(copy.querySelectorAll(selector));
  if (source.matches(selector)) {
    from.unshift(source);
    to.unshift(copy);
  }
  const copies: Promise<void>[] = [];
  from.forEach((src, i) => {
    const dst = to[i];
    if (!dst || dst.tagName !== src.tagName) return;
    if (src instanceof HTMLInputElement || (src as Element).tagName === "INPUT") {
      const a = src as HTMLInputElement;
      const b = dst as HTMLInputElement;
      if (a.type === "checkbox" || a.type === "radio") {
        b.checked = a.checked;
        b.indeterminate = a.indeterminate;
      } else if (a.type !== "file") b.value = a.value;
    } else if (src.tagName === "TEXTAREA") {
      (dst as HTMLTextAreaElement).value = (src as HTMLTextAreaElement).value;
    } else if (src.tagName === "SELECT") {
      const a = src as HTMLSelectElement;
      const b = dst as HTMLSelectElement;
      Array.from(a.options).forEach((o, j) => {
        if (b.options[j]) b.options[j]!.selected = o.selected;
      });
    } else if (src.tagName === "CANVAS") {
      const a = src as HTMLCanvasElement;
      const b = dst as HTMLCanvasElement;
      copies.push(copyCanvas(a, b));
    }
  });
  await Promise.all(copies);
}

/**
 * Copies a canvas's pixels. A WebGL canvas made without `preserveDrawingBuffer` reads as blank
 * once the browser has shown it, but not during the frame in which it is drawn: an animating
 * scene draws again every frame, and a callback asked for now runs right after its drawing, so
 * a blank copy is retried there.
 */
async function copyCanvas(a: HTMLCanvasElement, b: HTMLCanvasElement): Promise<void> {
  b.width = a.width;
  b.height = a.height;
  const ctx = b.getContext("2d");
  if (!ctx || !a.width || !a.height) return;
  const copy = () => {
    try {
      ctx.clearRect(0, 0, b.width, b.height);
      ctx.drawImage(a, 0, 0);
      return !isBlank(ctx, b.width, b.height);
    } catch {
      return true; /* tainted or detached: nothing more to try */
    }
  };
  if (copy()) return;
  const win = a.ownerDocument.defaultView;
  if (!win?.requestAnimationFrame) return;
  for (let i = 0; i < 2; i++) {
    const done = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 200); // a hidden tab runs no frames
      win.requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve(copy());
      });
    });
    if (done) return;
  }
}

function isBlank(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  try {
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Same-origin frames: the copy gets the frame's current document (its scripts left out, so
 * nothing runs twice), so it shows what the reader sees. Frames from another site cannot be read
 * and load as they are. Returns the pairs to wait for.
 */
function copyFrames(source: Element, copy: Element): [HTMLIFrameElement, HTMLIFrameElement][] {
  const from = Array.from(source.querySelectorAll("iframe"));
  const to = Array.from(copy.querySelectorAll("iframe"));
  const pairs: [HTMLIFrameElement, HTMLIFrameElement][] = [];
  from.forEach((a, i) => {
    const b = to[i];
    let inner: Document | null = null;
    try {
      inner = a.contentDocument;
    } catch {
      inner = null;
    }
    if (!b || !inner?.documentElement) return;
    const html = inner.documentElement.cloneNode(true) as HTMLElement;
    html.querySelectorAll("script").forEach((node) => node.remove());
    const head = html.querySelector("head");
    if (head) {
      const base = inner.createElement("base");
      base.href = inner.baseURI;
      head.prepend(base);
    }
    b.removeAttribute("src");
    b.srcdoc = `<!DOCTYPE html>${html.outerHTML}`;
    pairs.push([a, b]);
  });
  return pairs;
}

/** Waits for a copied frame to load, brings over its live state, and (optionally) unrolls it. */
async function readyFrame(from: HTMLIFrameElement, to: HTMLIFrameElement, unroll: boolean): Promise<void> {
  await new Promise<void>((resolve) => {
    const doc = to.contentDocument;
    if (doc && doc.readyState === "complete" && doc.body?.childNodes.length) return resolve();
    const timer = setTimeout(resolve, 5000);
    to.addEventListener("load", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
  const a = from.contentDocument;
  const b = to.contentDocument;
  if (!a?.body || !b?.body) return;
  await copyLiveState(a.body, b.body);
  await b.fonts?.ready;
  await Promise.all(Array.from(b.querySelectorAll("img")).map(whenImageReady));
  materializePseudoElements(b.body);
  if (unroll) {
    expandScrollAreas(b.body);
    const height = Math.max(b.documentElement.scrollHeight, b.body.scrollHeight);
    if (height > to.clientHeight + 1) {
      to.style.setProperty("height", `${height + (to.offsetHeight - to.clientHeight)}px`, "important");
      to.style.setProperty("box-sizing", "border-box", "important");
    }
  }
}

/**
 * Unrolls boxes that scroll vertically, so the PDF has everything a reader could scroll to. Boxes
 * that clip on purpose (overflow: hidden, clip) are left alone. Outermost first, so an inner box
 * is measured once its container has grown.
 */
function expandScrollAreas(root: HTMLElement): void {
  const win = root.ownerDocument.defaultView!;
  for (const el of [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))]) {
    const s = win.getComputedStyle(el);
    const scrollsY = /^(auto|scroll|overlay)$/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1;
    const scrollsX = /^(auto|scroll|overlay)$/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1;
    if (!scrollsY && !scrollsX) continue;
    if (scrollsY) {
      el.style.setProperty("overflow-y", "visible", "important");
      el.style.setProperty("height", "auto", "important");
      el.style.setProperty("max-height", "none", "important");
    }
    if (scrollsX && el !== root && (s.transform === "none" || !s.transform)) shrinkToFit(el, s);
  }
}

/**
 * Content wider than its scrolling box (a wide table): the box is made wide enough for all of it
 * and scaled down to its old width, so every column prints. Its margins absorb the difference,
 * so nothing around it moves.
 */
function shrinkToFit(el: HTMLElement, s: CSSStyleDeclaration): void {
  const extra = el.scrollWidth - el.clientWidth;
  const width = el.offsetWidth;
  if (!width || extra <= 0) return;
  const scale = width / (width + extra);
  const marginRight = parseFloat(s.marginRight) || 0;
  const marginBottom = parseFloat(s.marginBottom) || 0;
  const set = (name: string, value: string) => el.style.setProperty(name, value, "important");
  set("box-sizing", "border-box");
  set("width", `${width + extra}px`);
  set("min-width", "0");
  set("max-width", "none");
  set("flex", "none");
  set("overflow", "visible");
  set("transform", `scale(${scale})`);
  set("transform-origin", "0 0");
  set("margin-right", `${marginRight - extra}px`);
  set("margin-bottom", `${marginBottom - el.offsetHeight * (1 - scale)}px`);
}

/**
 * `render.media: 'print'`: the page's print rules apply instead of its screen rules, as when the
 * browser prints. `@media print` blocks and `media="print"` sheets are switched on, `screen` ones
 * off. (A stylesheet from another origin cannot be read, so its blocks stay as they are.)
 */
function usePrintRules(doc: Document): void {
  const swap = (text: string) =>
    text
      .split(",")
      .map((q) => q.replace(/\bprint\b/gi, "all").replace(/^\s*(only\s+)?screen\b/i, "not all"))
      .join(",");
  doc.head.querySelectorAll<HTMLLinkElement | HTMLStyleElement>("link, style").forEach((node) => {
    const media = node.getAttribute("media");
    if (media) node.setAttribute("media", swap(media));
  });
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      // Rules of the frame's document come from another window: no instanceof across windows.
      const media = (rule as CSSMediaRule).media;
      if (media && typeof media.mediaText === "string") {
        const before = media.mediaText;
        const after = swap(before);
        if (after !== before) media.mediaText = after;
        walk((rule as CSSMediaRule).cssRules);
      } else if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules) {
        walk((rule as CSSGroupingRule).cssRules);
      }
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {
      /* cross-origin: unreadable */
    }
  }
}
