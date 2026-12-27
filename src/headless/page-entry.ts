/**
 * The script injected into a headless page by `pdfFromPage()`: the measuring half of the library,
 * exposed as `globalThis.__htmlToPdf`. Built by scripts/build-browser-bundle.mjs into one file.
 */
import { extractLayout } from "../extract.js";

(globalThis as Record<string, unknown>).__htmlToPdf = { extractLayout };
