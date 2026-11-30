import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import jpeg from "jpeg-js";

import { RenderedImage, renderImage, WasmRenderError } from "../dist/index.js";
import { normalizeImageOptions } from "../dist/image.js";
import { WasmBridge } from "../dist/wasm.js";

const wasm = await readFile(new URL("../dist/libhtml2realpdf.wasm", import.meta.url));
const wasmUrl = `data:application/wasm;base64,${wasm.toString("base64")}`;

const card = `<div style="padding:16px;font-family:'Noto Sans';background:#f8fafc">
  <div style="border-radius:12px;background:#2563eb;color:white;padding:12px 16px;box-shadow:0 6px 16px rgba(15,23,42,.25)">
    <strong style="font-size:20px">Revenue €1.34M</strong>
    <p style="margin:4px 0 0">Growth remained broad-based across every channel.</p>
  </div>
  <table style="width:100%;margin-top:12px;border-collapse:collapse">
    <tr><td style="border-bottom:1px solid #cbd5e1">Organic</td><td style="text-align:right;border-bottom:1px solid #cbd5e1">€482,120</td></tr>
    <tr><td>Email</td><td style="text-align:right;color:#16a34a">€289,330</td></tr>
  </table>
</div>`;

function image(bridge, html, options = {}, profile = "web") {
  return bridge.renderImage(html, normalizeImageOptions(options, 320).options, profile);
}

/** Zigzag-ordered quantization table `id` from the DQT segment. */
function quantizationTable(bytes, id) {
  let index = 2;
  while (index + 4 <= bytes.length) {
    const marker = bytes[index + 1];
    const length = (bytes[index + 2] << 8) | bytes[index + 3];
    if (marker === 0xdb) {
      for (let offset = index + 4; offset + 65 <= index + 2 + length; offset += 65) {
        if ((bytes[offset] & 0x0f) === id) return [...bytes.subarray(offset + 1, offset + 65)];
      }
    }
    index += 2 + length;
  }
  return null;
}

function psnr(reference, candidate) {
  let squared = 0;
  let count = 0;
  for (let index = 0; index < reference.length; index += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = reference[index + channel] - candidate[index + channel];
      squared += delta * delta;
      count += 1;
    }
  }
  const mse = squared / count;
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
}

const ANNEX_K_LUMINANCE = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];
const ANNEX_K_LUMINANCE_ZIGZAG = ZIGZAG.map((natural) => ANNEX_K_LUMINANCE[natural]);

test("packaged WASM exposes ABI v3 image exports", async () => {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  assert.equal(instance.exports.html2realpdf_abi_version(), 3);
  for (const name of ["render_html_to_image_with_context_json_options", "image_result_width", "image_result_height"]) {
    assert.equal(typeof instance.exports[name], "function", name);
  }
});

test("renderImage produces a decodable auto-height JPEG", async () => {
  const bridge = await WasmBridge.create(wasmUrl);
  try {
    const result = image(bridge, card, { width: 320, scale: 2 });
    assert.deepEqual([...result.bytes.subarray(0, 4)], [0xff, 0xd8, 0xff, 0xe0]);
    assert.equal(result.width, 640);
    assert.ok(result.height > 150 && result.height < 600, `height ${result.height}`);
    const decoded = jpeg.decode(result.bytes, { useTArray: true });
    assert.equal(decoded.width, result.width);
    assert.equal(decoded.height, result.height);
    assert.deepEqual(result.diagnostics, []);
  } finally {
    bridge.dispose();
  }
});

test("solid fills decode back to their CSS color", async () => {
  const bridge = await WasmBridge.create(wasmUrl);
  try {
    const result = image(bridge, '<div style="height:64px;background:#2563eb"></div>', { width: 64, quality: 1 });
    const decoded = jpeg.decode(result.bytes, { useTArray: true });
    const center = (32 * decoded.width + 32) * 4;
    const [red, green, blue] = decoded.data.subarray(center, center + 3);
    assert.ok(Math.abs(red - 0x25) <= 2 && Math.abs(green - 0x63) <= 2 && Math.abs(blue - 0xeb) <= 2, `${red},${green},${blue}`);
  } finally {
    bridge.dispose();
  }
});

test("quality controls compression: size and PSNR grow with quality", async () => {
  const bridge = await WasmBridge.create(wasmUrl);
  try {
    // Lossless-equivalent reference: every quantizer is 1 and chroma is full resolution.
    const reference = jpeg.decode(image(bridge, card, { width: 320, quality: 1, chromaSubsampling: "4:4:4" }).bytes, { useTArray: true }).data;
    let previousSize = 0;
    let previousPsnr = 0;
    for (const quality of [0.1, 0.5, 0.8, 1]) {
      const result = image(bridge, card, { width: 320, quality, chromaSubsampling: "4:2:0" });
      const score = psnr(reference, jpeg.decode(result.bytes, { useTArray: true }).data);
      assert.ok(result.bytes.length > previousSize, `size at ${quality}`);
      assert.ok(score > previousPsnr, `PSNR at ${quality}: ${score}`);
      previousSize = result.bytes.length;
      previousPsnr = score;
    }
    assert.ok(previousPsnr > 30, `high-quality PSNR ${previousPsnr}`);
  } finally {
    bridge.dispose();
  }
});

test("written quantization tables follow the libjpeg quality formula", async () => {
  const bridge = await WasmBridge.create(wasmUrl);
  try {
    const half = image(bridge, card, { quality: 0.5 }).bytes;
    assert.deepEqual(quantizationTable(half, 0), ANNEX_K_LUMINANCE_ZIGZAG);
    const scaled = quantizationTable(image(bridge, card, { quality: 0.8 }).bytes, 0);
    // q=80 -> scale 40: (base * 40 + 50) / 100, at least 1.
    assert.deepEqual(scaled, ANNEX_K_LUMINANCE_ZIGZAG.map((value) => Math.max(Math.floor((value * 40 + 50) / 100), 1)));
    assert.ok(quantizationTable(image(bridge, card, { quality: 1 }).bytes, 0).every((value) => value === 1));
  } finally {
    bridge.dispose();
  }
});

test("quality defaults to 0.8 and high quality switches to 4:4:4", () => {
  const defaults = normalizeImageOptions({}, 640);
  assert.equal(defaults.options.quality, 80);
  assert.equal(defaults.options.chromaSubsampling, "4:2:0");
  assert.equal(defaults.options.widthCss, 640);
  assert.equal(defaults.options.scale, 1);
  assert.deepEqual(defaults.diagnostics, []);
  assert.equal(normalizeImageOptions({ quality: 0.9 }, 640).options.chromaSubsampling, "4:4:4");
  assert.equal(normalizeImageOptions({ quality: 0.95, chromaSubsampling: "4:2:0" }, 640).options.chromaSubsampling, "4:2:0");
});

test("invalid quality is rejected instead of clamped; zero becomes 1 with a diagnostic", () => {
  for (const quality of [80, -0.1, Number.NaN, 1.01, "0.8"]) {
    assert.throws(() => normalizeImageOptions({ quality }, 640), RangeError, String(quality));
  }
  const zero = normalizeImageOptions({ quality: 0 }, 640);
  assert.equal(zero.options.quality, 1);
  assert.equal(zero.diagnostics.length, 1);
  assert.equal(zero.diagnostics[0].code, "IMAGE_QUALITY_ADJUSTED");
  assert.equal(normalizeImageOptions({ quality: 0.004 }, 640).options.quality, 1);
  assert.throws(() => normalizeImageOptions({ scale: 8 }, 640), RangeError);
  assert.throws(() => normalizeImageOptions({ width: 5000 }, 640), RangeError);
  assert.throws(() => normalizeImageOptions({ format: "png" }, 640), RangeError);
  assert.throws(() => normalizeImageOptions({ chromaSubsampling: "4:2:2" }, 640), RangeError);
});

test("native image options are validated with dedicated statuses", async () => {
  const bridge = await WasmBridge.create(wasmUrl);
  try {
    const base = normalizeImageOptions({}, 320).options;
    assert.throws(
      () => bridge.renderImage("<p>x</p>", { ...base, quality: 101 }),
      (error) => error instanceof WasmRenderError && error.status === -7,
    );
    assert.throws(
      () => bridge.renderImage("<p>x</p>", { ...base, quality: 0 }),
      (error) => error instanceof WasmRenderError && error.status === -7,
    );
    assert.throws(
      () => bridge.renderImage('<div style="height:70000px"></div>', { ...base, widthCss: 100 }),
      (error) => error instanceof WasmRenderError && error.status === -8,
    );
    // The context stays usable after rejected options and limits.
    assert.equal(bridge.renderImage("<p>still usable</p>", base).width, 320);
  } finally {
    bridge.dispose();
  }
});

test("image rendering is deterministic", async () => {
  const bridge = await WasmBridge.create(wasmUrl);
  try {
    const first = image(bridge, card, { width: 300, scale: 1.5 });
    const second = image(bridge, card, { width: 300, scale: 1.5 });
    assert.deepEqual(first.bytes, second.bytes);
  } finally {
    bridge.dispose();
  }
});

test("embedded JPEG inputs report IMAGE_FORMAT_NOT_RASTERIZED without failing", async () => {
  const bridge = await WasmBridge.create(wasmUrl);
  try {
    const pixel = image(bridge, '<div style="height:8px;background:red"></div>', { width: 8 }).bytes;
    const html = `<p>photo</p><img src="data:image/jpeg;base64,${Buffer.from(pixel).toString("base64")}" width="40" height="20">`;
    const result = image(bridge, html, { width: 100 });
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "IMAGE_FORMAT_NOT_RASTERIZED" && diagnostic.phase === "raster"));
  } finally {
    bridge.dispose();
  }
});

test("RenderedImage returns defensive copies and typed blobs", () => {
  const result = RenderedImage.create(new Uint8Array([1, 2, 3]), 3, 1);
  const copy = result.bytes;
  copy[0] = 9;
  assert.deepEqual([...result.toUint8Array()], [1, 2, 3]);
  assert.equal(result.mimeType, "image/jpeg");
  assert.equal(result.toBlob().type, "image/jpeg");
  assert.equal(result.toDataURL(), "data:image/jpeg;base64,AQID");
  result.dispose();
  assert.throws(() => result.bytes, /disposed/);
});

test("the browser entry needs a DOM; Node renders strings through the node entry", async () => {
  // dist/index.js is the browser build; `node.test.mjs` covers strings in Node.
  await assert.rejects(renderImage("<p>x</p>"), { name: "UnsupportedEnvironmentError" });
  const { renderImage: renderInNode } = await import("@imggion/html2realpdf");
  const image = await renderInNode("<p>x</p>", { width: 40 });
  assert.equal(image.mimeType, "image/jpeg");
  image.dispose();
  await assert.rejects(renderInNode({ current: null }), { name: "UnsupportedEnvironmentError" });
});
