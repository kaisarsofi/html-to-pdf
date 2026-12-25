/**
 * Tagged PDF: the structure screen readers and reflowing viewers read (headings, paragraphs, lists,
 * tables, figures with their alt text), and everything decorative (backgrounds, borders, headers,
 * footers, watermarks) marked as an artifact they skip. This is what PDF/UA and WCAG ask of a PDF.
 *
 * The extractor gives each word and image a `tag`: an index into `layout.tags`, which says the
 * element's role and its parent. Here each one becomes a marked-content sequence on its page, and
 * the tags become the structure tree, in reading (document) order.
 */

import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  type PDFDocument,
  type PDFPage,
  type PDFRef,
} from "pdf-lib";

/** One structure element: its role (PDF standard structure type), parent, and alt text. */
export type StructTag = { role: string; parent?: number; alt?: string; lang?: string };

export const artifactStart = () => PDFOperator.of(PDFOperatorNames.BeginMarkedContent, [PDFName.of("Artifact")]);
export const artifactEnd = () => PDFOperator.of(PDFOperatorNames.EndMarkedContent);

type Elem = { tag: number; ref: PDFRef; kids: (Elem | { page: PDFPage; mcid: number })[]; attached: boolean };

export function createTagger(pdfDoc: PDFDocument, tags: StructTag[]) {
  const ctx = pdfDoc.context;
  const elems = new Map<number, Elem>();
  const root: Elem = { tag: -1, ref: ctx.nextRef(), kids: [], attached: true };
  const pages = new Map<PDFPage, { index: number; elems: PDFRef[] }>();

  const elemOf = (tag: number): Elem => {
    let e = elems.get(tag);
    if (e) return e;
    e = { tag, ref: ctx.nextRef(), kids: [], attached: false };
    elems.set(tag, e);
    // Attached to its parent the first time it is reached: children in reading order.
    const parentTag = tags[tag]?.parent;
    const parent = parentTag !== undefined && tags[parentTag] ? elemOf(parentTag) : root;
    parent.kids.push(e);
    e.attached = true;
    return e;
  };

  /** Opens the marked content for the element `tag` on `page`. Close with `end()`. */
  function begin(page: PDFPage, tag: number): void {
    const t = tags[tag];
    if (!t) {
      page.pushOperators(artifactStart());
      return;
    }
    let info = pages.get(page);
    if (!info) pages.set(page, (info = { index: pages.size, elems: [] }));
    const mcid = info.elems.length;
    const e = elemOf(tag);
    info.elems.push(e.ref);
    e.kids.push({ page, mcid });
    page.pushOperators(
      PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [
        PDFName.of(t.role),
        // an inline dictionary is a valid operand; pdf-lib's types list only names and arrays
        ctx.obj({ MCID: mcid }) as unknown as PDFName,
      ]),
    );
  }
  const end = (page: PDFPage) => page.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent));

  /** Writes the structure tree. Call once, after every page is drawn. */
  function finish(language?: string): void {
    const treeRef = ctx.nextRef();
    const write = (e: Elem, parentRef: PDFRef) => {
      const t = tags[e.tag];
      const kids = ctx.obj([]) as PDFArray;
      for (const k of e.kids) {
        if ("mcid" in k) kids.push(ctx.obj({ Type: "MCR", Pg: k.page.ref, MCID: k.mcid }));
        else {
          write(k, e.ref);
          kids.push(k.ref);
        }
      }
      const dict = ctx.obj({ Type: "StructElem", S: t ? t.role : "Document", P: parentRef, K: kids }) as PDFDict;
      if (t?.alt) dict.set(PDFName.of("Alt"), PDFHexString.fromText(t.alt));
      if (t?.lang) dict.set(PDFName.of("Lang"), PDFHexString.fromText(t.lang));
      ctx.assign(e.ref, dict);
    };
    write(root, treeRef);

    const nums = ctx.obj([]) as PDFArray;
    for (const [page, info] of pages) {
      page.node.set(PDFName.of("StructParents"), PDFNumber.of(info.index));
      // Tab order follows the structure.
      page.node.set(PDFName.of("Tabs"), PDFName.of("S"));
      nums.push(PDFNumber.of(info.index));
      nums.push(ctx.obj(info.elems));
    }
    ctx.assign(
      treeRef,
      ctx.obj({
        Type: "StructTreeRoot",
        K: root.ref,
        ParentTree: ctx.obj({ Nums: nums }),
        ParentTreeNextKey: pages.size,
      }),
    );
    const catalog = pdfDoc.catalog;
    catalog.set(PDFName.of("StructTreeRoot"), treeRef);
    catalog.set(PDFName.of("MarkInfo"), ctx.obj({ Marked: true }));
    catalog.set(PDFName.of("ViewerPreferences"), ctx.obj({ DisplayDocTitle: true }));
    if (language) catalog.set(PDFName.of("Lang"), PDFHexString.fromText(language));
  }

  return { begin, end, finish };
}
