/**
 * previewPageBreaks: draws where the PDF's pages will break on top of the live element, so a
 * layout can be tuned (a `break-before`, a `data-pdf-break="avoid"`) without downloading PDFs.
 */

import { resolveConfig, type PdfConfig } from "./config.js";
import { analyzeLayout } from "./core/layout-extractor.js";
import { planLayoutPages } from "./core/render.js";
import { resolveSource, skipSelector, withCssPage } from "./extract.js";

export type PageBreakPreview = {
  /** Pages the PDF will have. */
  pageCount: number;
  /** Where each page starts, in CSS px from the top of the element. */
  pageTops: number[];
  /** Takes the overlay off the page. */
  remove(): void;
};

/**
 * Measures the element as it is on screen, plans the pages exactly as `generatePdf` would with
 * `render: false`, and draws a dashed line with the page number at each break. Development aid:
 * call `remove()` on the result (or call this again) to clear it.
 */
export async function previewPageBreaks(
  source: Element | string,
  config: PdfConfig = {},
): Promise<PageBreakPreview> {
  const element = resolveSource(source);
  const doc = element.ownerDocument;
  doc.querySelectorAll("[data-html-to-pdf-preview]").forEach((n) => n.remove());

  const cfg = resolveConfig(withCssPage({ ...config, render: false }, doc));
  const layout = await analyzeLayout(element, { skip: skipSelector(cfg) });
  const { plan } = planLayoutPages(layout, cfg);
  const pageTops = plan.cuts.slice(0, -1);

  const rect = element.getBoundingClientRect();
  const win = doc.defaultView!;
  const overlay = doc.createElement("div");
  overlay.setAttribute("data-html-to-pdf-preview", "");
  overlay.setAttribute("aria-hidden", "true");
  Object.assign(overlay.style, {
    position: "absolute",
    left: `${rect.left + win.scrollX}px`,
    top: `${rect.top + win.scrollY}px`,
    width: `${rect.width}px`,
    height: `${Math.max(rect.height, layout.height)}px`,
    pointerEvents: "none",
    zIndex: "2147483647",
  });

  pageTops.forEach((top, i) => {
    const line = doc.createElement("div");
    Object.assign(line.style, {
      position: "absolute",
      left: "-8px",
      right: "-8px",
      // The break is a line's top edge: draw just above it, in the gap between lines.
      top: `${top - 2}px`,
      borderTop: i === 0 ? "0" : "2px dashed #e11d48",
    });
    const label = doc.createElement("span");
    label.textContent = `Page ${i + 1}${plan.repeat[i] !== null && plan.repeat[i] !== undefined ? " (table header repeats)" : ""}`;
    Object.assign(label.style, {
      position: "absolute",
      right: "0",
      top: "4px",
      font: "600 11px/1.4 system-ui, sans-serif",
      color: "#fff",
      background: "#e11d48",
      padding: "1px 6px",
      borderRadius: "3px",
    });
    line.appendChild(label);
    overlay.appendChild(line);
  });
  doc.body.appendChild(overlay);

  return {
    pageCount: pageTops.length,
    pageTops,
    remove: () => overlay.remove(),
  };
}
