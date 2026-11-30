import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";

import jpeg from "jpeg-js";

// Self-reference through the package name exercises the `node` export condition.
import * as root from "@imggion/html2realpdf";
import * as nodeEntry from "@imggion/html2realpdf/node";
import { renderImage as browserRenderImage } from "../dist/index.js";

const { createRenderer, renderImage, renderPdf } = root;
const report = await readFile(new URL("./fixtures/report-document.html", import.meta.url), "utf8");
const wasm = await readFile(new URL("../dist/libhtml2realpdf.wasm", import.meta.url));

// Node renders must never touch the network.
globalThis.fetch = () => {
  throw new Error("fetch must not be called outside the browser");
};

function decode(image) {
  return jpeg.decode(image.bytes, { useTArray: true, formatAsRGBA: false });
}

function pixel(decoded, x, y) {
  const offset = (y * decoded.width + x) * 3;
  return [...decoded.data.subarray(offset, offset + 3)];
}

function near(actual, expected, tolerance = 24) {
  return actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance);
}

/** One-color PNG with valid chunk CRCs and zlib stream. */
function solidPng(width, height, [red, green, blue]) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) row.set([red, green, blue], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([length, Buffer.from(type), data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Box Tree dump from the debug ABI: the boxes layout will see. */
async function boxTree(html) {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const api = instance.exports;
  const input = new TextEncoder().encode(html);
  const pointer = api.alloc(input.length);
  new Uint8Array(api.memory.buffer, pointer, input.length).set(input);
  const output = api.box_tree_html(pointer, input.length);
  return new TextDecoder().decode(new Uint8Array(api.memory.buffer, output, api.box_tree_output_len()));
}

test("the package resolves to the Node entry under the node condition", () => {
  assert.equal(root.renderImage, nodeEntry.renderImage);
  assert.equal(root.createRenderer, nodeEntry.createRenderer);
  assert.notEqual(root.renderImage, browserRenderImage);
  // Shared names stay importable for server-side rendering code.
  for (const name of ["PdfDocument", "RenderedImage", "PdfPreview", "Html2RealPdf", "ResourceLoadError", "default"]) {
    assert.ok(name in root, name);
  }
});

test("renderImage draws inline SVG from an HTML string at the right size without a browser", async () => {
  const html = `<div style="width:300px;padding:0;margin:0">
    <svg viewBox="0 0 300 100" style="width:100%"><rect width="150" height="100" fill="#ff0000"/><rect x="150" width="150" height="100" fill="#0000ff"/>
      <text x="10" y="50">Never page text</text></svg>
    <svg width="20" height="20" viewBox="0 0 20 20" style="color:#00aa00;display:block"><rect width="20" height="20" fill="currentColor"/></svg>
  </div>`;
  const image = await renderImage(html, { width: 300, scale: 1, quality: 0.95 });
  try {
    assert.equal(image.mimeType, "image/jpeg");
    assert.equal(image.width, 300);
    assert.deepEqual(image.diagnostics, []);
    const decoded = decode(image);
    assert.ok(near(pixel(decoded, 60, 70), [255, 0, 0]), "left half is red");
    assert.ok(near(pixel(decoded, 240, 70), [0, 0, 255]), "right half is blue");
    // The viewBox-only chart fills its 300px container: 100px tall, then the 20px icon.
    assert.ok(near(pixel(decoded, 10, 110), [0, 170, 0]), "currentColor icon follows the chart");
  } finally {
    image.dispose();
  }
});

test("the report fixture renders charts, logo, and icons, and no SVG text enters the page flow", async () => {
  const dump = await boxTree(report);
  for (const label of ["Jan", "Jun", "Acme Labs", "Monthly revenue area chart"]) {
    assert.equal(dump.includes(label), false, `${label} must stay inside its SVG`);
  }
  assert.equal((dump.match(/replaced svg/g) ?? []).length, 10, "logo, 8 icons, and the chart are replaced boxes");

  const image = await renderImage(report, { width: 808, scale: 1 });
  const pdf = await renderPdf(report, { cssProfile: "web" });
  try {
    assert.deepEqual(image.diagnostics, []);
    assert.deepEqual(pdf.diagnostics, []);
    assert.equal(pdf.pageCount, 1);
    const bytes = pdf.toUint8Array();
    const forms = new TextDecoder("latin1").decode(bytes).match(/\/Subtype \/Form/g) ?? [];
    assert.equal(forms.length, 10, "every SVG is a native PDF form");
    const decoded = decode(image);
    // Logo square (indigo) and the chart's area fill are painted.
    assert.ok(near(pixel(decoded, 36, 40), [79, 70, 229], 40), `logo ${pixel(decoded, 36, 40)}`);
    assert.ok(image.height > 450 && image.height < 600, `height ${image.height}`);
  } finally {
    image.dispose();
    pdf.dispose();
  }
});

test("Element and ref sources still need a DOM", async () => {
  await assert.rejects(renderImage({ current: null }), { name: "UnsupportedEnvironmentError" });
  await assert.rejects(renderPdf({ current: null }), { name: "UnsupportedEnvironmentError" });
});

test("registered fonts work without a browser", async () => {
  const fixture = await readFile(new URL("../../../tests/assets/fonts/Html2RealPdfEmojiFixture.ttf", import.meta.url));
  const renderer = await createRenderer({ fonts: [{ family: "Fixture", data: fixture }] });
  try {
    const image = await renderer.renderImage("<p style=\"font-family:'Noto Sans','Fixture'\">Fonts 😀</p>", { width: 200 });
    assert.deepEqual(image.diagnostics, []);
    image.dispose();
    // Without the registration the emoji has no glyph.
    const plain = await createRenderer();
    try {
      await assert.rejects(plain.renderImage("<p>Fonts 😀</p>", { width: 200 }), { name: "WasmRenderError" });
    } finally {
      plain.dispose();
    }
  } finally {
    renderer.dispose();
  }
});

test("external resources pass only through resourceResolver", async () => {
  const requests = [];
  const red = `data:image/png;base64,${solidPng(4, 4, [255, 0, 0]).toString("base64")}`;
  const html = `<link rel="stylesheet" href="theme.css">
    <div class="box"></div>
    <img src="img/logo.png?v=1&amp;x=2" width="40" height="20" style="display:block">
    <div style="height:20px;background:url('/bg.png') no-repeat;background-size:100% 100%"></div>`;
  const image = await renderImage(html, {
    width: 40,
    scale: 1,
    quality: 1,
    baseUrl: "https://cdn.example/app/",
    resourceResolver: async ({ kind, url }) => {
      requests.push(`${kind} ${url.href}`);
      if (kind === "stylesheet") return ".box{height:20px;background:#0000ff} body{margin:0}";
      if (url.pathname.endsWith("/bg.png")) return new Blob([solidPng(2, 2, [0, 160, 0])], { type: "image/png" });
      return red;
    },
  });
  try {
    assert.deepEqual(requests, [
      "stylesheet https://cdn.example/app/theme.css",
      "image https://cdn.example/app/img/logo.png?v=1&x=2",
      "image https://cdn.example/bg.png",
    ]);
    assert.deepEqual(image.diagnostics, []);
    const decoded = decode(image);
    assert.ok(near(pixel(decoded, 20, 10), [0, 0, 255]), "resolved stylesheet applies");
    assert.ok(near(pixel(decoded, 20, 30), [255, 0, 0]), "resolved image paints");
    assert.ok(near(pixel(decoded, 20, 50), [0, 160, 0]), "resolved background paints");
  } finally {
    image.dispose();
  }
});

test("unresolved resources follow resourcePolicy and are never fetched", async () => {
  const html = `<img src="https://cdn.example/logo.png" width="10" height="10"><p style="background-image:url(https://cdn.example/bg.png)">x</p>`;
  await assert.rejects(renderImage(html), { name: "ResourceLoadError" });
  await assert.rejects(renderPdf(html, { resourceResolver: () => null }), { name: "ResourceLoadError" });
  // A replacement URL would need a fetch, which Node renders never do.
  await assert.rejects(renderPdf(html, { resourceResolver: () => "https://mirror.example/logo.png" }), { name: "ResourceLoadError" });

  const omitted = await renderPdf(html, { resourcePolicy: "omit", cssProfile: "web" });
  try {
    const codes = omitted.diagnostics.map((diagnostic) => diagnostic.code);
    assert.deepEqual(codes, ["RESOURCE_OMITTED", "RESOURCE_OMITTED"]);
    assert.match(omitted.diagnostics[0].message, /logo\.png/);
    assert.match(omitted.diagnostics[1].message, /bg\.png/);
  } finally {
    omitted.dispose();
  }
});

test("unsupported and malformed inline SVG follow fallback and resourcePolicy", async () => {
  const unsupported = `<svg width="10" height="10"><foreignObject width="10" height="10"><p>Leak</p></foreignObject></svg><p>after</p>`;
  const malformed = `<svg width="10" height="10"><path d="M 0 0 L x"/></svg>`;
  await assert.rejects(renderImage(unsupported), { name: "UnsupportedCssError" });
  await assert.rejects(renderImage(malformed), { name: "ResourceLoadError" });

  const image = await renderImage(unsupported + malformed, { fallback: "rasterize-subtree", resourcePolicy: "omit", width: 100 });
  try {
    assert.deepEqual(image.diagnostics.map((diagnostic) => diagnostic.code), ["INLINE_SVG_UNSUPPORTED", "INLINE_SVG_INVALID"]);
  } finally {
    image.dispose();
  }
});
