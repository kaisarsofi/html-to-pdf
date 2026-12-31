/**
 * The documentation, checked against the package: links lead somewhere, code samples import names that
 * exist, every limit is listed with its real default, and the README's numbers are the measured ones.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as main from "../dist/index.js";
import * as server from "../dist/server.js";
import * as lite from "../dist/lite.js";
import * as headless from "../dist/headless/index.js";
import * as nodePool from "../dist/node-pool.js";
import * as react from "../dist/react.js";
import * as reactLazy from "../dist/react-lazy.js";

const read = (file) => readFileSync(file, "utf8");
const FILES = ["README.md", "CHANGELOG.md", "ROADMAP.md", ...readdirSync("docs").filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
const ENTRIES = { "": main, "/server": server, "/lite": lite, "/headless": headless, "/node-pool": nodePool, "/react": react, "/react-lazy": reactLazy };
const prose = (text) => text.replace(/```.*?```/gs, "");
const slug = (heading) => heading.replace(/`/g, "").toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, "").trim().replace(/ /g, "-");

test("every link inside the documentation leads somewhere", () => {
  const broken = [];
  for (const file of FILES) {
    for (const [, link] of prose(read(file)).matchAll(/\]\(((?:\.|#)[^)\s]*)\)/g)) {
      const [to, anchor] = link.split("#");
      const target = to ? path.join(path.dirname(file), to) : file;
      if (!existsSync(target)) broken.push(`${file}: ${link}`);
      else if (anchor && ![...prose(read(target)).matchAll(/^#+ (.*)$/gm)].some(([, h]) => slug(h) === anchor)) broken.push(`${file}: ${link}`);
    }
    for (const [, media] of read(file).matchAll(/html-to-pdf\/main\/(docs\/media\/[\w.-]+)/g)) if (!existsSync(media)) broken.push(`${file}: ${media}`);
  }
  assert.deepEqual(broken, []);
});

test("code samples import only names the package has", () => {
  const wrong = [];
  let seen = 0;
  for (const file of FILES) {
    for (const [, names, entry] of read(file).matchAll(/import \{([^}]*)\} from '@kaisarsofi\/html-to-pdf([\w/-]*)'/g)) {
      for (const name of names.split(",").map((n) => n.trim().split(" as ")[0]).filter((n) => n && !n.startsWith("type "))) {
        seen++;
        if (!(name in (ENTRIES[entry] ?? {}))) wrong.push(`${file}: ${name} from "${entry || "."}"`);
      }
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(seen > 30, `${seen}`);
});

test("limits.md lists every limit with its real default", () => {
  const rows = read("docs/limits.md").replaceAll("_", "");
  for (const [name, value] of Object.entries(server.DEFAULT_LIMITS)) {
    const row = rows.split("\n").find((l) => l.startsWith(`| \`${name}\``));
    assert.ok(row?.includes(`\`${value}\``), `${name}: ${value}`);
  }
});

test("the README's numbers are those of the comparison", () => {
  const cells = (text, label) => text.split("\n").find((l) => l.startsWith(`| ${label}`)).split("|").slice(2, -1).map((c) => c.trim().split(",")[0]);
  const readme = read("README.md");
  const measured = read("docs/comparison.md").split("## Measured")[1];
  // comparison.md: this package, dompdf.js, SnapDOM PDF, jsPDF, html2pdf.js, Chrome.
  for (const [mine, theirs] of [["Words you can select", "Words you can select and"], ["Text drawn as letters", "Text drawn as letters, not"], ["All nine PDFs", "Size of the 9"], ["Average time", "Average time for"]]) {
    const [own, dompdf, snapdom, , html2pdf, chrome] = cells(measured, theirs);
    assert.deepEqual(cells(readme, mine), [own, html2pdf, dompdf, snapdom, chrome], mine);
  }
});
