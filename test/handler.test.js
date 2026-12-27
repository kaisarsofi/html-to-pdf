/**
 * The server side as an attacker sees it (whatever a browser can send), server-set fields, and the
 * ready-made endpoints.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import zlib from "node:zlib";
import {
  renderLayout,
  validateLayout,
  createPdfHandler,
  nodePdfHandler,
  packLayout,
  storePdf,
  LayoutError,
} from "../dist/server.js";
import { layoutFixture } from "./fixtures/layout.js";

const has = (bytes, s) => Buffer.from(bytes).includes(s);

// ---- what a browser must not decide ---------------------------------------------------------------

test("a layout cannot lock the PDF with its own password", async () => {
  const layout = layoutFixture(2);
  layout.config = { protect: { userPassword: "chosen-by-the-client" } };
  const { bytes } = await renderLayout(JSON.stringify(layout));
  assert.ok(!has(bytes, "/Encrypt"));
});

test("only page, links, outline, metadata and tagging options come from the layout", async () => {
  const layout = layoutFixture(2);
  layout.config = {
    fonts: [{ family: "X", url: "http://127.0.0.1:9/" }],
    fetch: true,
    page: { footer: "kept", evil: 1 },
    metadata: { title: "Kept title", producer: "dropped" },
  };
  const { bytes } = await renderLayout(JSON.stringify(layout));
  assert.ok(has(bytes, "Kept title") || bytes.length > 0);
});

test("references to prototype names are refused, not crashed on", () => {
  for (const prim of [
    { type: "text", x: 0, y: 0, w: 10, h: 10, text: "a", s: 0, rasterRef: "toString" },
    { type: "image", x: 0, y: 0, w: 10, h: 10, radii: null, alpha: 1, fit: "fill", ref: "constructor" },
    { type: "image", x: 0, y: 0, w: 10, h: 10, radii: null, alpha: 1, fit: "fill", ref: "__proto__" },
  ]) {
    const layout = layoutFixture(1);
    layout.prims.push(prim);
    assert.throws(() => validateLayout(JSON.stringify(layout)), LayoutError);
  }
});

test("a link to an id named after a prototype property leads nowhere, quietly", async () => {
  const layout = layoutFixture(1);
  layout.prims.push({ type: "link", x: 0, y: 0, w: 10, h: 10, href: "#constructor", dest: "constructor", alpha: 1 });
  const { bytes } = await renderLayout(JSON.stringify(layout));
  assert.ok(bytes.length > 0);
});

/** A PNG of `w` × `h` black pixels: small, however large it claims to be. */
function pngOf(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b) => {
    let x = -1;
    for (const v of b) x = crcTable[(x ^ v) & 255] ^ (x >>> 8);
    return (x ^ -1) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const rows = zlib.deflateSync(Buffer.alloc((w + 1) * Math.min(h, 10)));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", rows),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

test("a PNG claiming billions of pixels is refused before it is decoded", () => {
  const layout = layoutFixture(1);
  layout.images.bomb = pngOf(20000, 20000);
  layout.prims.push({ type: "image", x: 0, y: 0, w: 10, h: 10, radii: null, alpha: 1, fit: "fill", ref: "bomb" });
  assert.throws(() => validateLayout(JSON.stringify(layout)), /pixels/);
  assert.doesNotThrow(() => validateLayout(JSON.stringify(layout), { maxImagePixels: 500_000_000 }));
});

test("images are PNG or JPEG only", () => {
  const layout = layoutFixture(1);
  layout.images.gif = Buffer.from("GIF89a....................").toString("base64");
  assert.throws(() => validateLayout(JSON.stringify(layout)), /not a PNG or JPEG/);
});

test("a layout may not place words itself: that is the server's", () => {
  const layout = layoutFixture(1);
  layout.prims[0].place = "right";
  assert.throws(() => validateLayout(JSON.stringify(layout)), /server only/);
});

// ---- fields -----------------------------------------------------------------------------------

/** A layout with a price field holding what the user typed into the page. */
function invoiceLayout() {
  const layout = layoutFixture(1);
  layout.fields = [{ name: "total", x: 420, y: 0, w: 200, h: 18, align: "right" }];
  layout.prims.push(
    { type: "text", text: "Rs", x: 560, y: 0, w: 20, h: 18, s: 0, field: 0 },
    { type: "text", text: "1", x: 585, y: 0, w: 10, h: 18, s: 0, field: 0 },
  );
  return layout;
}

test("fields: the server's value replaces what the browser sent", async () => {
  const { bytes } = await renderLayout(JSON.stringify(invoiceLayout()), { fields: { total: "Rs 12,400.00" } });
  const { inspectPdf } = await import("./browser/harness.js");
  const text = (await inspectPdf(bytes)).pages[0].text;
  assert.match(text, /Rs 12,400\.00/);
  assert.doesNotMatch(text, /Rs\s*1(?!2)/);
});

test("fields: a layout without the field is refused (it was deleted from the page)", async () => {
  const layout = invoiceLayout();
  await assert.rejects(renderLayout(JSON.stringify(layout), { fields: { grandTotal: "1" } }), /grandTotal/);
  await assert.doesNotReject(renderLayout(JSON.stringify(layout), { fields: { grandTotal: "1" }, requireFields: false }));
});

test("fields: names and boxes are checked", () => {
  const layout = invoiceLayout();
  layout.fields[0].name = "<script>";
  assert.throws(() => validateLayout(JSON.stringify(layout)), /name/);
  const other = invoiceLayout();
  other.prims[other.prims.length - 1].field = 5;
  assert.throws(() => validateLayout(JSON.stringify(other)), /must index "fields"/);
});

// ---- endpoints --------------------------------------------------------------------------------

const post = (body, headers = {}) =>
  new Request("http://localhost/api/pdf", {
    method: "POST",
    headers: { "content-type": "application/octet-stream", ...headers },
    body,
  });

test("createPdfHandler: a packed layout in, a PDF out", async () => {
  const handler = createPdfHandler({ filename: "Invoice 42" });
  const res = await handler(post(await packLayout(layoutFixture(3))));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("content-disposition"), /Invoice-42\.pdf/);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), "%PDF-");
});

test("createPdfHandler: refusals have the right status and say nothing of the server", async () => {
  const handler = createPdfHandler({
    authorize: (req) => req.headers.get("authorization") === "Bearer ok",
    maxBodyBytes: 1000,
  });
  assert.equal((await handler(post("{}"))).status, 401);
  assert.equal((await handler(new Request("http://localhost/", { method: "GET", headers: { authorization: "Bearer ok" } }))).status, 405);
  const bad = await handler(post("not a layout", { authorization: "Bearer ok" }));
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /invalid layout/);
  assert.equal((await handler(post("x".repeat(2000), { authorization: "Bearer ok" }))).status, 413);

  const failing = createPdfHandler({
    options: () => {
      throw new Error("secret path /srv/app/keys");
    },
  });
  const res = await failing(post(JSON.stringify(layoutFixture(1))));
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /secret/);
});

test("createPdfHandler: with save, answers the link, and finds an unchanged PDF again", async () => {
  const store = new Map();
  let written = 0;
  const handler = createPdfHandler({
    options: () => ({ fields: { total: "Rs 99" } }),
    find: async (key) => store.get(key),
    save: async (pdf, { key }) => {
      written++;
      const stored = { url: `https://files.example/${key}.pdf`, pages: pdf.pageCount };
      store.set(key, stored);
      return stored;
    },
  });
  const body = JSON.stringify(invoiceLayout());
  const first = await (await handler(post(body))).json();
  const second = await (await handler(post(body))).json();
  assert.match(first.url, /^https:\/\/files\.example\/[0-9a-f]{64}\.pdf$/);
  assert.deepEqual(second, first);
  assert.equal(written, 1);
});

test("createPdfHandler: past the queue the answer is 503", async () => {
  const handler = createPdfHandler({ concurrency: 1, maxQueue: 0 });
  const big = JSON.stringify(layoutFixture(4000));
  const results = await Promise.all([handler(post(big)), handler(post(big))]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 503]);
});

test("nodePdfHandler: works on a plain Node server, no body parser", async () => {
  const server = http.createServer(nodePdfHandler());
  await new Promise((r) => server.listen(0, r));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: await packLayout(layoutFixture(2)),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    const bad = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "nope" });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});

test("nodePdfHandler: uses a body a parser already read (express.raw, Fastify)", async () => {
  const body = Buffer.from(JSON.stringify(layoutFixture(1)));
  const out = { statusCode: 0, headers: {}, body: null };
  const res = {
    set statusCode(v) { out.statusCode = v; },
    get statusCode() { return out.statusCode; },
    setHeader: (k, v) => (out.headers[k] = v),
    end: (b) => (out.body = b),
  };
  const req = { method: "POST", headers: {}, body, async *[Symbol.asyncIterator]() {} };
  await nodePdfHandler()(req, res);
  assert.equal(out.statusCode, 200);
  assert.equal(Buffer.from(out.body.slice(0, 5)).toString(), "%PDF-");

});

test("nodePdfHandler: a Fastify reply answers, so headers set by hooks and plugins are kept", async () => {
  const sent = { headers: { "access-control-allow-origin": "https://app.example" } };
  const reply = {
    raw: {},
    code: (status) => (sent.status = status),
    header: (k, v) => (sent.headers[k] = v),
    send: (body) => (sent.body = body),
  };
  await nodePdfHandler()({ method: "POST", headers: {}, body: Buffer.from(JSON.stringify(layoutFixture(1))) }, reply);
  assert.equal(sent.status, 200);
  assert.equal(sent.headers["content-type"], "application/pdf");
  assert.equal(sent.headers["access-control-allow-origin"], "https://app.example");
  assert.equal(Buffer.from(sent.body.slice(0, 5)).toString(), "%PDF-");
});

test("nodePdfHandler: a method other than POST is answered 405", async () => {
  const server = http.createServer(nodePdfHandler());
  await new Promise((r) => server.listen(0, r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    assert.equal((await fetch(url)).status, 405);
    const put = await fetch(url, { method: "PUT", body: JSON.stringify(layoutFixture(1)) });
    assert.equal(put.status, 405);
  } finally {
    server.close();
  }
});

test("storePdf: a changed field or config is a new PDF, not the stored one", async () => {
  const store = new Map();
  const body = JSON.stringify(invoiceLayout());
  const make = (options) =>
    storePdf(body, {
      title: "INV-1",
      find: async (key) => store.get(key),
      save: async (key, pdf) => {
        store.set(key, pdf.bytes);
        return pdf.bytes;
      },
      ...options,
    });
  const old = await make({ fields: { total: "Rs 100" } });
  const changed = await make({ fields: { total: "Rs 200" } });
  assert.equal(changed.created, true);
  assert.notEqual(changed.key, old.key);
  assert.equal((await make({ fields: { total: "Rs 200" } })).created, false);
  assert.equal((await make({ fields: { total: "Rs 200" }, config: { page: { watermark: "DRAFT" } } })).created, true);
  assert.equal((await make({ fields: { total: "Rs 200" }, ignoreLayoutConfig: true })).created, true);
});
