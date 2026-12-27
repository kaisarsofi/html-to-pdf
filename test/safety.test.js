/** Hostile input: what would hang the process, or get past its limits. */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import zlib from "node:zlib";
import { renderLayout, nodePdfHandler, createPdfHandler } from "../dist/server.js";
import { layoutFixture } from "./fixtures/layout.js";

const chunk = (type, data = Buffer.alloc(0)) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : 0, body.length + 4);
  return out;
};
const header = (w, h) => {
  const data = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0]);
  data.writeUInt32BE(w, 0);
  data.writeUInt32BE(h, 4);
  return chunk("IHDR", data);
};
const pixels = (bytes) => chunk("IDAT", zlib.deflateSync(Buffer.alloc(bytes)));
const png = (...chunks) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks]);

async function render(image) {
  const layout = layoutFixture(1);
  layout.images.a = image.toString("base64");
  layout.prims.push({ type: "image", x: 0, y: 0, w: 10, h: 10, radii: null, alpha: 1, fit: "fill", ref: "a" });
  return (await renderLayout(JSON.stringify(layout))).warnings.join();
}

test("an ordinary PNG, with a text chunk, is embedded", async () => {
  assert.doesNotMatch(await render(png(header(4, 4), chunk("tEXt", Buffer.from("a\0b")), pixels(20), chunk("IEND"))), /image/);
});

// Before the fix this never returned.
test("an unterminated text chunk does not hang", { timeout: 20_000 }, async () => {
  const unterminated = Buffer.concat([chunk("tEXt", Buffer.from("aaaa")).subarray(0, 12), Buffer.alloc(4, 255)]);
  assert.doesNotMatch(await render(png(header(1, 1), pixels(2), unterminated)), /image/);
});

test("a PNG cannot hide its real size behind another chunk", async () => {
  const decoy = chunk("teSt", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1]));
  assert.match(await render(png(decoy, header(8, 8), pixels(72), chunk("IEND"))), /damaged/);
  assert.match(await render(png(header(1, 1), header(8, 8), pixels(72), chunk("IEND"))), /damaged/);
});

test("animated PNGs are refused before decoding", async () => {
  const animation = chunk("acTL", Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]));
  assert.match(await render(png(header(4, 4), animation, pixels(20), chunk("IEND"))), /Animated/);
});

test("pixel data far larger than the picture is refused", async () => {
  assert.match(await render(png(header(1, 1), pixels(5_000_000), chunk("IEND"))), /far more data/);
});

test("cut-off pixel data is refused", async () => {
  const whole = zlib.deflateSync(Buffer.alloc(72));
  assert.match(await render(png(header(8, 8), chunk("IDAT", whole.subarray(0, 8)), chunk("IEND"))), /damaged/);
});

test("an authorize that throws answers 500", async () => {
  const seen = [];
  const options = {
    authorize: () => {
      throw new Error("bad token");
    },
    onError: (error) => seen.push(error.message),
  };
  const web = await createPdfHandler(options)(new Request("http://localhost/", { method: "POST", body: "{}" }));
  assert.equal(web.status, 500);
  const server = http.createServer(nodePdfHandler(options));
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const res = await fetch(`http://localhost:${server.address().port}/`, { method: "POST", body: "{}" });
    assert.equal(res.status, 500);
    assert.doesNotMatch(await res.text(), /bad token/);
  } finally {
    server.close();
  }
  assert.deepEqual(seen, ["bad token", "bad token"]);
});
