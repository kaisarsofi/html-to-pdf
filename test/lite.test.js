/** The lite engine: HTML to PDF with no browser (its layout is compared with browsers' in test/browser/lite.browser.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { fillTemplate, htmlToPdf, layoutHtml } from '../dist/lite.js';
import { inspectPdf } from './browser/harness.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAIAAADzBuo/AAAAEklEQVR4nGP4z8CAB+GTo7U0AEcnMc9o0FB3AAAAAElFTkSuQmCC';
const read = async (html, options) => {
  const r = await htmlToPdf(html, options);
  return { ...r, ...(await inspectPdf(r.bytes)) };
};
const example = (name) => [
  fs.readFileSync(new URL(`../examples/lite/${name}.html`, import.meta.url), 'utf8'),
  JSON.parse(fs.readFileSync(new URL(`../examples/lite/${name}.json`, import.meta.url), 'utf8')),
];

test('writes a document with its title, text, links and footer', async () => {
  const r = await read('<!doctype html><title>Hello &amp; co</title><h1 id="top">Hi</h1><p>See <a href="https://example.com/x">site</a> or <a href="#top">top</a>', {
    page: { footer: 'Page {page} of {pages}' },
  });
  assert.equal(r.pageCount, 1);
  assert.match(r.pages[0].text, /Hi.*See.*site.*or.*top.*Page 1 of 1/);
  assert.deepEqual(r.pages[0].annotations.map((a) => a.url ?? a.destPage), ['https://example.com/x', 1]);
  assert.deepEqual(r.warnings, []);
  assert.match(new TextDecoder('latin1').decode(r.bytes), /^%PDF-/);
});

test('the example documents render without warnings', async () => {
  const photo = Buffer.from(PNG, 'base64');
  for (const [name, pages] of [['invoice', 1], ['quote', 1], ['statement', 3], ['itinerary', 2]]) {
    const [html, data] = example(name);
    const r = await read(html, { data, images: () => photo });
    assert.equal(r.pageCount, pages, name);
    assert.deepEqual(r.warnings.filter((w) => !w.includes('Georgia')), [], name);
    assert.ok(!r.pages.some((p) => /\{\{|undefined/.test(p.text)), name);
  }
});

test('a long table repeats its header and never cuts a row', async () => {
  const [html, data] = example('statement');
  const r = await read(html, { data });
  for (const p of r.pages) assert.match(p.text, /Date\s+Details\s+Amount\s+Balance/);
  const amounts = r.pages.flatMap((p) => p.items.filter((i) => /^\d\d \w{3} 2026$/.test(i.str)));
  assert.equal(amounts.length, 90);
});

test('@page sets the size and margins, and the options win over it', async () => {
  const html = '<style>@page { size: A5 landscape; margin: 20mm 10mm }</style><p>x</p>';
  const a = await read(html);
  assert.ok(Math.abs(a.pages[0].width - 595.28) < 1 && Math.abs(a.pages[0].height - 419.53) < 1);
  assert.ok(Math.abs(a.pages[0].items[0].x - 28.35) < 0.5);
  const b = await read(html, { page: { size: 'LETTER' } });
  assert.equal(b.pages[0].width, 612);
});

test('page breaks: forced, avoided, and a heading kept with its text', async () => {
  const forced = await read('<p>a</p><p style="break-before:page">b</p><div style="page-break-after:always">c</div><p>d</p>');
  assert.deepEqual(forced.pages.map((p) => p.text), ['a', 'b c', 'd']);
  const page = { size: { width: 300, height: 200 }, margin: 0 };
  const kept = await read('<div style="height:200px"></div><div style="break-inside:avoid"><p>one</p><p>two</p><p>three</p></div>', { page });
  assert.match(kept.pages[1].text, /one two three/);
  const heading = await read('<div style="height:215px"></div><h2 style="margin:0">Heading</h2><p style="margin:0">text below</p>', { page });
  assert.match(heading.pages.at(-1).text, /Heading text below/);
});

test('templates: values, loops, conditions, escaping', () => {
  const t = '{{#each items}}{{@number}}.{{name}}{{#if last}}!{{else}},{{/if}}{{/each}} {{who.name}} {{{raw}}} {{missing}}';
  assert.equal(fillTemplate(t, { items: [{ name: 'a' }, { name: '<b>', last: true }], who: { name: 'A&B' }, raw: '<i>x</i>' }), '1.a,2.&lt;b&gt;! A&amp;B <i>x</i> ');
  assert.equal(fillTemplate('{{constructor.name}}{{__proto__}}{{toString}}', {}), '');
  assert.throws(() => fillTemplate('{{#each a}}x', {}), /never closed/);
  assert.throws(() => fillTemplate('{{#if a}}x{{/each}}', {}), /html-to-pdf/);
});

test('data cannot inject markup, and braces are text without data', async () => {
  const r = await read('<p>{{x}}</p>', { data: { x: '<a href="https://evil.example">k</a>' } });
  assert.equal(r.pages[0].annotations.length, 0);
  assert.match(r.pages[0].text, /<a href=/);
  assert.match((await read('<p>{{x}}</p>')).pages[0].text, /\{\{x\}\}/);
});

test('never fetches or reads files: images come from the caller', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail('fetched');
  try {
    const asked = [];
    const html = '<img src="/etc/passwd"><img src="http://169.254.169.254/x.png"><link rel="stylesheet" href="https://x.example/a.css"><style>@import url(https://x.example/b.css); p{color:red}</style><p>x</p>';
    const none = await htmlToPdf(html);
    assert.equal(none.warnings.filter((w) => w.includes('was left out')).length, 2);
    assert.ok(none.warnings.some((w) => w.includes('style sheets are not loaded')));
    await htmlToPdf(html, { images: (src) => void asked.push(src) });
    assert.deepEqual(asked, ['/etc/passwd', 'http://169.254.169.254/x.png']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('images: a map, a function and data: URLs; huge ones are refused', async () => {
  const bytes = Buffer.from(PNG, 'base64');
  const images = async (html, options) => (await layoutHtml(html, options)).layout.prims.filter((p) => p.type === 'image');
  assert.equal((await images('<img src="a.png">', { images: { 'a.png': bytes } })).length, 1);
  assert.equal((await images('<img src="a.png">', { images: async () => bytes })).length, 1);
  const [img] = await images(`<img src="data:image/png;base64,${PNG}" width="40">`);
  assert.deepEqual([img.w, img.h], [40, 20]);
  const huge = Buffer.from(bytes);
  huge.writeUInt32BE(20000, 16);
  huge.writeUInt32BE(20000, 20);
  const r = await htmlToPdf('<img src="a.png">', { images: { 'a.png': huge } });
  assert.match(r.warnings.join(), /too large/);
});

test('fonts: given ones are used, unknown ones are named, Hindi is shaped', async () => {
  const lora = new Uint8Array(fs.readFileSync(new URL('../examples/assets/fonts/Lora-Regular.ttf', import.meta.url)));
  const r = await htmlToPdf('<p style="font-family:Lora">x</p>', { fonts: [{ family: 'Lora', bytes: lora }] });
  assert.match(new TextDecoder('latin1').decode(r.bytes.slice(0)), /%PDF/);
  assert.deepEqual(r.warnings, []);
  const embedded = await htmlToPdf(`<style>@font-face{font-family:L;src:url(data:font/ttf;base64,${Buffer.from(lora).toString('base64')})}</style><p style="font-family:L">x</p>`);
  assert.deepEqual(embedded.warnings, []);
  assert.match((await htmlToPdf('<p style="font-family:Nope">x</p>')).warnings.join(), /"Nope"/);

  const hindi = await htmlToPdf('<p>नमस्ते ₹12,400</p>');
  assert.deepEqual(hindi.warnings, []);
  assert.equal(globalThis.regeneratorRuntime, undefined);
  // Shaped: the conjunct makes the word narrower than its letters one by one.
  const width = async (t) => (await layoutHtml(`<p>${t}</p>`)).layout.prims.find((p) => p.type === 'text').w;
  let apart = 0;
  for (const ch of 'नमस्ते') apart += await width(ch);
  assert.ok((await width('नमस्ते')) < apart * 0.9);
});

test('says what it does not support', async () => {
  const r = await htmlToPdf('<div style="box-shadow:inset 0 0 2px red;background:url(x.png)">a<p style="position:absolute;float:left;transform:rotate(3deg)">b</p></div><svg><rect width="9" height="9" filter="url(#f)"/></svg><canvas></canvas><p>שלום</p>');
  const all = r.warnings.join('\n');
  for (const s of ['inset box-shadows', 'background images', 'position: absolute', 'float', 'transform', '<canvas>', 'right-to-left']) assert.ok(all.includes(s), s);
});

test('tagged, protected, metadata, outline', async () => {
  const r = await read('<html lang="en"><h1>One</h1><h2>Two</h2><ul><li>x</li></ul><table><tr><th>h</th></tr></table>', { tagged: true, outline: true, metadata: { title: 'T' } });
  assert.match(new TextDecoder('latin1').decode(r.bytes), /StructTreeRoot|ObjStm/);
  const { layout } = await layoutHtml('<h1>One</h1><ul><li>x</li></ul><table><tr><th>h</th></tr></table>', { tagged: true });
  assert.deepEqual(layout.tags.map((t) => t.role), ['H1', 'L', 'LI', 'Table', 'TBody', 'TR', 'TH'].filter((t) => layout.tags.some((x) => x.role === t)));
  await assert.rejects(inspectPdf((await htmlToPdf('x', { protect: { userPassword: 'secret' } })).bytes), /password/i);
});

test('broken and hostile HTML is survived', async () => {
  const cases = [
    '', '<', '</p></div>', '<table><td>x', '<!-- open', '<p title="open', '<div>'.repeat(5000) + 'x', '<span>'.repeat(5000) + 'x',
    '<table><tr><td>'.repeat(200) + 'x', '<table><tr><td colspan=999999 rowspan=999999>x', '<div id="__proto__" style="__proto__:1;toString:2">x</div><a href="#constructor">y</a>',
    '<style>:root{--a:var(--b);--b:var(--a)}p{color:var(--a);width:calc(1px/0)}</style><p>x', '<style>' + '('.repeat(50000), '<p style="font-size:-5px;margin:auto auto;width:NaNpx">x', 'a\0b\u0001',
  ];
  for (const html of cases) assert.ok((await htmlToPdf(html)).pageCount >= 1, html.slice(0, 40));
  await assert.rejects(htmlToPdf('<p style="break-after:page">x</p>'.repeat(30), { maxPages: 10 }), /more than 10 pages/);
  await assert.rejects(htmlToPdf('x', { page: { margin: 900 } }), /no room/);
  assert.equal((await read('<a href="javascript:alert(1)">x</a><a href="file:///etc/passwd">y</a>')).pages[0].annotations.length, 0);
});

test('a large document takes seconds, not minutes', async () => {
  const t = performance.now();
  const r = await htmlToPdf('<table><thead><tr><th>a</th><th>b</th></tr></thead>' + '<tr><td>some text here</td><td>12.00</td></tr>'.repeat(5000) + '</table>');
  assert.ok(r.pageCount > 90);
  assert.ok(performance.now() - t < 15000);
});

test('list numbering', async () => {
  const marks = async (html) => (await layoutHtml(html)).layout.prims.filter((p) => p.type === 'text' && p.text.endsWith('.')).map((p) => p.text);
  assert.deepEqual(await marks('<ol type="a" start="26"><li>x<li>y</ol>'), ['z.', 'aa.']);
  assert.deepEqual(await marks('<ol style="list-style:upper-roman"><li>x<li value="9">y</ol>'), ['I.', 'IX.']);
  assert.deepEqual(await marks('<ul><li>x</ul><ol style="list-style:none"><li>x</ol>'), []);
});

test('gradients, shadows, SVG and rounded corners are drawn, and move with their box', async () => {
  const kinds = async (html) => (await layoutHtml(html)).layout.prims;
  const box = (style) => `<div style="display:flex;height:200px;align-items:flex-end"><div style="width:100px;height:50px;${style}"></div></div>`;
  const [linear] = (await kinds(box('background:linear-gradient(red,blue)'))).filter((p) => p.type === 'gradient');
  assert.ok(Math.abs(linear.axis.y0 - linear.y) < 0.01 && Math.abs(linear.axis.y1 - linear.y - 50) < 0.01, 'the axis is the box');
  assert.equal(linear.y, 150);
  const [radial] = (await kinds(box('background:radial-gradient(red,blue)'))).filter((p) => p.type === 'image');
  assert.equal(String.fromCharCode(...radial.bytes.slice(1, 4)), 'PNG');
  const prims = await kinds(box('box-shadow:0 2px 8px #0005;background:#fff'));
  assert.ok(prims.findIndex((p) => p.type === 'shadow') < prims.findIndex((p) => p.type === 'rect'));
  const svg = await kinds('<div style="display:flex;height:200px;align-items:flex-end"><svg width="20" height="20" viewBox="0 0 10 10"><rect width="10" height="10"/></svg></div>');
  const vector = svg.find((p) => p.type === 'vector');
  assert.ok(vector.userToPx.ty > 150);
  const cut = (await kinds('<div style="overflow:hidden;border-radius:9px"><p>x</p></div>')).map((p) => p.type);
  assert.ok(cut.indexOf('clip-start') >= 0 && cut.indexOf('clip-start') < cut.indexOf('text') && cut.indexOf('text') < cut.indexOf('clip-end'));
});

test('an SVG image keeps its styles and text; its scripts and links do nothing', async () => {
  const file = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="90" height="30"><style>.a{fill:#0a0}p{color:red}</style><script>x</script><rect class="a" width="9" height="9"/><image href="http://x.example/"/><text y="20">Chart label</text></svg>';
  const r = await read('<p>Page</p><img src="a.svg">', { images: { 'a.svg': Buffer.from(file) } });
  assert.match(r.pages[0].text, /Page.*Chart label/);
  const { layout } = await layoutHtml('<p>Page</p><img src="a.svg">', { images: { 'a.svg': Buffer.from(file) } });
  assert.deepEqual(layout.prims.find((p) => p.type === 'text').style.color, { r: 0, g: 0, b: 0, a: 1 }, 'its styles stay inside it');
});

test('grid rows are not cut by a page break', async () => {
  const cell = '<div style="border:1px solid">one<br>two<br>three<br>four</div>';
  const r = await read(`<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">${cell.repeat(60)}</div>`);
  assert.ok(r.pageCount > 1);
  for (const p of r.pages) assert.equal(p.text.match(/one/g).length, p.text.match(/four/g).length);
});

test('hostile grids and SVGs are bounded', async () => {
  const start = performance.now();
  const grid = (style, items) => htmlToPdf(`<div style="display:grid;${style}">${items}</div>`);
  await grid('grid-template-columns:repeat(999999,repeat(9999,1fr))', '<i>a</i>');
  await grid('', '<i style="grid-row:span 9999;grid-column:span 9999">a</i>'.repeat(20));
  await grid('grid-auto-flow:dense;grid-template-columns:repeat(9,1fr)', '<i></i>'.repeat(20000));
  await grid('', '<i style="grid-row:99999999">a</i><i style="grid-column:99999999">b</i>');
  await htmlToPdf('<svg><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></svg>');
  const bomb = Array.from({ length: 20 }, (_, i) => `<g id="l${i + 1}">${`<use href="#l${i}"/>`.repeat(10)}</g>`).join('');
  assert.match((await htmlToPdf(`<svg><rect id="l0" width="1" height="1"/>${bomb}</svg>`)).warnings.join(), /more than 20000 elements/);
  assert.ok(performance.now() - start < 15000);
});

test("Tailwind's CSS: escaped class names, nested calc(), space-y, layers", async () => {
  const css = String.raw`@layer utilities { .text-\[8px\] { font-size: 8px } }
    .py-3\.5 { padding-top: 14px } .w-1\/2 { width: 50% } .\32xl { font-size: 32px } .a\,b { color: #f00 }
    .space-y-5 > :not([hidden]) ~ :not([hidden]) { --r: 0; margin-top: calc(1.25rem * calc(1 - var(--r))); margin-bottom: calc(1.25rem * var(--r)) }
    li:nth-child(2n + 1) { color: #0f0 } .m { width: min(100%, 120px); height: clamp(10px, 2em, 20px); background: red }`;
  const text = async (html, t) => (await layoutHtml(`<style>${css}</style>${html}`)).layout.prims.find((p) => p.type === 'text' && p.text.includes(t));
  assert.equal((await text('<p class="text-[8px]">x</p>', 'x')).style.fontSizePt, 6);
  assert.equal((await text('<p class="2xl">x</p>', 'x')).style.fontSizePt, 24);
  assert.equal((await text('<p class="a,b">x</p>', 'x')).style.color.r, 1);
  assert.equal((await text('<ul><li>x</li><li>y</li></ul>', 'x')).style.color.g, 1);
  const plain = (await text('<div>x</div>', 'x')).y;
  assert.equal((await text('<div class="py-3.5">x</div>', 'x')).y - plain, 14);
  const gap = async (c) => (await text(`<div class="${c}"><div>a</div><div>b</div></div>`, 'b')).y;
  assert.equal((await gap('space-y-5')) - (await gap('')), 20);
  const box = (await layoutHtml(`<style>${css}</style><div class="m"></div>`)).layout.prims.find((p) => p.type === 'rect');
  assert.deepEqual([box.w, box.h], [120, 20]);
});

test('a dashed line on one side is dashed', async () => {
  const { bytes } = await htmlToPdf('<div style="border-top:1px dashed red;padding:5px">x</div>');
  const doc = await PDFDocument.load(bytes);
  const drawn = doc.context.enumerateIndirectObjects().flatMap(([, o]) => (o instanceof PDFRawStream ? [Buffer.from(decodePDFRawStream(o).decode()).toString('latin1')] : []));
  assert.match(drawn.join(), /\[\s*2\.25 1\.5\s*\] 0 d/);
});

test('templates: unclosed braces take no time', () => {
  const start = performance.now();
  for (const t of [`{{${' '.repeat(600)}`, `{{{${' '.repeat(600)}`, '{{'.repeat(40000)]) assert.equal(fillTemplate(t, {}), t);
  assert.ok(performance.now() - start < 1000);
  assert.equal(fillTemplate('{{  a  }}|{{{  a  }}}|{{#if a }}y{{ else }}n{{/if }}', { a: '<' }), '&lt;|<|y');
});

test('hostile input fails with a clear message, or not at all', async () => {
  const data = { a: 1, o: Object.create(null), t: JSON.parse('{"toString":1}') };
  assert.equal(fillTemplate('[{{o}}{{{o}}}{{t}}{{{t}}}]', data), '[]');
  assert.throws(() => fillTemplate('{{#if a}}'.repeat(20000) + '{{/if}}'.repeat(20000), data), /^Error: html-to-pdf: template nests blocks/);
  await htmlToPdf(`<style>${'@media print{'.repeat(20000)}p{color:red}</style><p>x</p>`);
  for (const html of [null, undefined, 42]) await assert.rejects(htmlToPdf(html), /^TypeError: html-to-pdf: htmlToPdf\(\) takes the HTML as a string/);
});
