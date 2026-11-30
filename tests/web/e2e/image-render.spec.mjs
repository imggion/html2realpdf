import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

// renderImage() verification: the React and native harness panels, fidelity
// against Chromium's own rendering of the same element, the PDF of the same
// display list, and byte determinism between Node and the browser.

/**
 * Recorded similarity floors (mean SSIM on luminance, 8x8 windows), set a
 * margin below the values measured in Chromium 1228 when this gate was added:
 * geometry 0.998, SVG chart card 0.999, PDF.js cross-check 0.979. Text is
 * checked geometrically instead: Chromium on Ubuntu CI rounds glyph advances
 * to whole pixels while other hosts use subpixel positioning, so SSIM of a
 * text line measured 0.92 on Arch but 0.66 on Ubuntu for identical layout.
 */
const SSIM_FLOOR = {
  geometry: 0.98,
  component: 0.98,
  pdfCrossCheck: 0.95,
};
/** Text tolerances: inline box position (CSS px) and relative ink coverage. */
const TEXT_TOLERANCE = { boxPx: 4, inkRatio: 0.15 };

const tailwindFixture = `
  <div style="position:relative;width:400px;height:300px;background:#fff">
    <div style="position:absolute;left:0;top:0;width:120px;height:40px;
      background:oklch(0.627955 0.257683 29.2339);border-radius:calc(infinity * 1px)"></div>
    <div style="position:absolute;left:200px;top:0;width:60px;height:60px;background:#0000ff;border-radius:calc(infinity * 1px)"></div>
    <div style="position:absolute;left:0;top:100px;width:60px;height:30px;background:oklab(0 0 0 / 0.4)"></div>
    <div style="position:absolute;left:140px;top:120px;width:220px;height:120px;border-radius:16px;border:2px solid #e2e8f0;
      background:linear-gradient(135deg,#eff6ff,#ede9fe);box-shadow:0 10px 24px rgba(15,23,42,.18)"></div>
  </div>`;

/** Installs package and pixel-comparison helpers on the native harness page. */
async function installHelpers(page) {
  await page.goto("/tests/web/index.html");
  await page.evaluate(async () => {
    const manifest = await fetch("/bindings/js/.browser-build/manifest.json", { cache: "no-store" })
      .then((response) => response.json());
    const pkg = await import(`/bindings/js/.browser-build/${manifest.entry}`);
    const wasmModule = await import(`/bindings/js/.browser-build/${manifest.buildId}/wasm.js`);
    const pdfjs = await import(`/bindings/js/.browser-build/${manifest.buildId}/vendor/pdf.min.mjs`);
    pdfjs.GlobalWorkerOptions.workerSrc = `/bindings/js/.browser-build/${manifest.buildId}/vendor/pdf.worker.min.mjs`;

    async function toImageData(blob, width, height) {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = width ?? bitmap.width;
      canvas.height = height ?? bitmap.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height);
    }

    function luminance(image, width, height) {
      const values = new Float32Array(width * height);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const offset = (y * image.width + x) * 4;
          values[y * width + x] = 0.299 * image.data[offset] + 0.587 * image.data[offset + 1] + 0.114 * image.data[offset + 2];
        }
      }
      return values;
    }

    window.__images = {
      pkg,
      wasmUrl: `/bindings/js/.browser-build/${manifest.wasm}`,
      WasmBridge: wasmModule.WasmBridge,
      async renderElement(element, options = {}) {
        const renderer = await pkg.createRenderer({ execution: "main" });
        try {
          const image = await renderer.renderImage(element, options);
          const result = { bytes: image.toUint8Array(), width: image.width, height: image.height, diagnostics: image.diagnostics };
          image.dispose();
          return result;
        } finally {
          renderer.dispose();
        }
      },
      async renderPdf(element, options = {}) {
        const renderer = await pkg.createRenderer({ execution: "main" });
        try {
          const pdf = await renderer.render(element, options);
          const bytes = pdf.toUint8Array();
          pdf.dispose();
          return bytes;
        } finally {
          renderer.dispose();
        }
      },
      async decodeJpeg(bytes) {
        return toImageData(new Blob([bytes], { type: "image/jpeg" }));
      },
      async decodePngBase64(base64) {
        const binary = atob(base64);
        const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
        return toImageData(new Blob([bytes], { type: "image/png" }));
      },
      /** Rasterizes PDF page 1 with PDF.js at `scale` device pixels per CSS pixel. */
      async rasterizePdf(bytes, scale) {
        const handle = await pdfjs.getDocument({ data: bytes.slice() }).promise;
        const pdfPage = await handle.getPage(1);
        const viewport = pdfPage.getViewport({ scale: (4 / 3) * scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const context = canvas.getContext("2d", { willReadFrequently: true });
        await pdfPage.render({ canvasContext: context, viewport }).promise;
        await handle.destroy();
        return context.getImageData(0, 0, canvas.width, canvas.height);
      },
      /** Mean SSIM over non-overlapping 8x8 luminance windows of the shared area. */
      ssim(first, second) {
        const width = Math.min(first.width, second.width);
        const height = Math.min(first.height, second.height);
        const a = luminance(first, width, height);
        const b = luminance(second, width, height);
        const c1 = (0.01 * 255) ** 2;
        const c2 = (0.03 * 255) ** 2;
        let total = 0;
        let windows = 0;
        for (let y = 0; y + 8 <= height; y += 8) {
          for (let x = 0; x + 8 <= width; x += 8) {
            let meanA = 0;
            let meanB = 0;
            for (let dy = 0; dy < 8; dy += 1) for (let dx = 0; dx < 8; dx += 1) {
              meanA += a[(y + dy) * width + x + dx];
              meanB += b[(y + dy) * width + x + dx];
            }
            meanA /= 64;
            meanB /= 64;
            let varianceA = 0;
            let varianceB = 0;
            let covariance = 0;
            for (let dy = 0; dy < 8; dy += 1) for (let dx = 0; dx < 8; dx += 1) {
              const da = a[(y + dy) * width + x + dx] - meanA;
              const db = b[(y + dy) * width + x + dx] - meanB;
              varianceA += da * da;
              varianceB += db * db;
              covariance += da * db;
            }
            varianceA /= 63;
            varianceB /= 63;
            covariance /= 63;
            total += ((2 * meanA * meanB + c1) * (2 * covariance + c2)) / ((meanA ** 2 + meanB ** 2 + c1) * (varianceA + varianceB + c2));
            windows += 1;
          }
        }
        return windows === 0 ? 1 : total / windows;
      },
      /** Leftmost strongly red pixel, used to locate inline boxes after text. */
      firstRedX(image) {
        let result = -1;
        for (let y = 0; y < image.height; y += 1) {
          for (let x = 0; x < image.width; x += 1) {
            const offset = (y * image.width + x) * 4;
            if (image.data[offset] > 200 && image.data[offset + 1] < 80 && image.data[offset + 2] < 80) {
              if (result < 0 || x < result) result = x;
              break;
            }
          }
        }
        return result;
      },
      /** Sum of darkness of non-red pixels: total glyph ink. */
      ink(image) {
        let total = 0;
        for (let offset = 0; offset < image.data.length; offset += 4) {
          const [red, green, blue] = [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
          if (red > 200 && green < 80 && blue < 80) continue;
          total += 255 - (red + green + blue) / 3;
        }
        return total;
      },
      pixel(image, x, y) {
        const offset = (y * image.width + x) * 4;
        return Array.from(image.data.slice(offset, offset + 3));
      },
    };
  });
}

/** Mounts `html`, screenshots it in Chromium, and renders it with renderImage at scale 1. */
async function compareWithScreenshot(page, html, options = {}) {
  // Chromium must draw the reference with the renderer's embedded faces;
  // otherwise host font availability (Noto is absent on Ubuntu CI) decides
  // the score instead of rasterization fidelity.
  await page.evaluate(async () => {
    if (document.querySelector("#image-reference-fonts")) return;
    const style = document.createElement("style");
    style.id = "image-reference-fonts";
    style.textContent = `
      @font-face { font-family: "Noto Sans"; font-weight: 400; src: url("/src/assets/fonts/NotoSans-Regular.ttf"); }
      @font-face { font-family: "Noto Sans"; font-weight: 700; src: url("/src/assets/fonts/NotoSans-Bold.ttf"); }`;
    document.head.append(style);
    await Promise.all([document.fonts.load('400 16px "Noto Sans"'), document.fonts.load('700 16px "Noto Sans"')]);
  });
  await page.evaluate((markup) => {
    const host = document.createElement("section");
    host.id = "image-fixture-host";
    host.style.cssText = "position:absolute;left:0;top:0;padding:0;margin:0;background:#fff;z-index:10";
    host.innerHTML = markup;
    document.body.append(host);
  }, html);
  const element = page.locator("#image-fixture-host > *").first();
  const screenshot = (await element.screenshot({ animations: "disabled" })).toString("base64");
  const result = await page.evaluate(async ({ shot, renderOptions }) => {
    const helpers = window.__images;
    const element = document.querySelector("#image-fixture-host > *");
    const rendered = await helpers.renderElement(element, { quality: 1, scale: 1, chromaSubsampling: "4:4:4", ...renderOptions });
    const ours = await helpers.decodeJpeg(rendered.bytes);
    const chromium = await helpers.decodePngBase64(shot);
    document.querySelector("#image-fixture-host").remove();
    return {
      ssim: helpers.ssim(ours, chromium),
      width: rendered.width,
      height: rendered.height,
      chromiumWidth: chromium.width,
      chromiumHeight: chromium.height,
      diagnostics: rendered.diagnostics,
      redLeft: [helpers.firstRedX(ours), helpers.firstRedX(chromium)],
      ink: [helpers.ink(ours), helpers.ink(chromium)],
      pill: helpers.pixel(ours, 60, 20),
      pillCorner: helpers.pixel(ours, 2, 2),
      overlay: helpers.pixel(ours, 30, 115),
    };
  }, { shot: screenshot, renderOptions: options });
  return result;
}

async function setRangeValue(locator, value) {
  await locator.evaluate((input, next) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(next));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

test("React panel renders whole pages and single chart components to JPEG", async ({ page }) => {
  await page.goto("http://127.0.0.1:4174/");
  await expect(page.locator("#image-quality-value")).toHaveText("80%");
  const result = page.locator("#react-image-result");

  for (const target of ["report", "report-kpis", "report-chart", "report-table", "gallery-kpi", "gallery-donut", "gallery-bars"]) {
    await page.selectOption("#image-target", target);
    await page.click("#image-render");
    await expect(result, `rendered ${target}`).toBeVisible();
    const width = Number(await result.getAttribute("data-width"));
    const height = Number(await result.getAttribute("data-height"));
    expect(width, target).toBeGreaterThan(100);
    expect(height, target).toBeGreaterThan(40);
    const natural = await result.locator("img").evaluate(async (image) => {
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
    expect(natural).toEqual([width, height]);
    await expect(page.locator("#image-status")).toContainText("80% quality");
  }

  // The whole report page keeps its A4-width content box at 2x.
  await page.selectOption("#image-target", "report");
  await page.click("#image-render");
  await expect(result).toBeVisible();
  const reportWidth = Number(await result.getAttribute("data-width"));
  const elementWidth = await page.locator(".report-document").evaluate((element) => Math.ceil(element.getBoundingClientRect().width));
  expect(reportWidth).toBe(elementWidth * 2);

  const sizes = [];
  await page.selectOption("#image-target", "gallery-donut");
  for (const quality of [0.3, 0.95]) {
    await setRangeValue(page.locator("#image-quality"), quality);
    await expect(page.locator("#image-quality-value")).toHaveText(`${Math.round(quality * 100)}%`);
    await page.click("#image-render");
    await expect(result).toBeVisible();
    sizes.push(Number(await result.getAttribute("data-bytes")));
  }
  expect(sizes[1]).toBeGreaterThan(sizes[0]);

  const download = page.waitForEvent("download");
  await page.click("#image-download");
  expect((await download).suggestedFilename()).toBe("gallery-donut-q95@2x.jpg");
});

test("native harness renders fixtures and the DOM source to JPEG", async ({ page }) => {
  await page.goto("/tests/web/index.html");
  for (const fixture of ["analytics", "dom"]) {
    await page.selectOption("#image-fixture", fixture);
    await page.click("#image-render");
    const image = page.locator("#image-output img");
    await expect(image).toBeVisible();
    expect(Number(await image.getAttribute("data-width"))).toBeGreaterThan(100);
    await expect(page.locator("#image-status")).toContainText("80% quality");
  }
});

test("renderImage matches Chromium on the Tailwind v4 regression geometry", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Chromium is the declared raster reference");
  await installHelpers(page);
  const result = await compareWithScreenshot(page, tailwindFixture);
  console.log(`Tailwind fixture SSIM vs Chromium: ${result.ssim.toFixed(4)}`);
  expect(result.diagnostics).toEqual([]);
  expect([result.width, result.height]).toEqual([result.chromiumWidth, result.chromiumHeight]);
  expect(result.ssim).toBeGreaterThanOrEqual(SSIM_FLOOR.geometry);
  expect(result.pillCorner).toEqual([255, 255, 255]);
  expect(result.pill[0]).toBeGreaterThan(235);
  expect(result.pill[1]).toBeLessThan(30);
  for (const channel of result.overlay) expect(Math.abs(channel - 153)).toBeLessThanOrEqual(3);
});

test("renderImage matches Chromium on chart components and text", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Chromium is the declared raster reference");
  await installHelpers(page);
  const chart = await compareWithScreenshot(page, `<article style="width:300px;padding:18px;border:1px solid #e2e8f0;border-radius:16px;background:#fff;font-family:'Noto Sans'">
    <svg viewBox="0 0 280 150" width="280" height="150">
      <line x1="34" y1="16" x2="272" y2="16" stroke="#e2e8f0"/><line x1="34" y1="120" x2="272" y2="120" stroke="#e2e8f0"/>
      <rect x="50" y="60" width="34" height="60" rx="6" fill="#2563eb"/><rect x="106" y="40" width="34" height="80" rx="6" fill="#2563eb"/>
      <rect x="162" y="50" width="34" height="70" rx="6" fill="#2563eb"/><rect x="218" y="20" width="34" height="100" rx="6" fill="#16a34a"/>
    </svg></article>`);
  console.log(`SVG bar chart card SSIM vs Chromium: ${chart.ssim.toFixed(4)}`);
  expect(chart.ssim).toBeGreaterThanOrEqual(SSIM_FLOOR.component);

  const text = await compareWithScreenshot(page, `<div style="width:400px;font-size:24px;line-height:32px;font-family:'Noto Sans';background:#fff">
    <p style="margin:0">AVAWAY Tax Year A Total<span style="display:inline-block;width:30px;height:16px;background:#f00"></span></p></div>`);
  console.log(`Kerned text: box at ${text.redLeft.join(" vs ")} px, ink ${(text.ink[0] / text.ink[1]).toFixed(3)} of Chromium, SSIM ${text.ssim.toFixed(4)}`);
  expect(text.redLeft[0]).toBeGreaterThan(0);
  expect(Math.abs(text.redLeft[0] - text.redLeft[1])).toBeLessThanOrEqual(TEXT_TOLERANCE.boxPx);
  expect(Math.abs(text.ink[0] / text.ink[1] - 1)).toBeLessThanOrEqual(TEXT_TOLERANCE.inkRatio);
});

test("renderImage agrees with the PDF of the same display list", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "One engine suffices for the PDF/raster cross-check");
  await installHelpers(page);
  const ssim = await page.evaluate(async (markup) => {
    const helpers = window.__images;
    const host = document.createElement("section");
    host.innerHTML = markup;
    document.body.append(host);
    const element = host.firstElementChild;
    const image = await helpers.renderElement(element, { quality: 1, scale: 2, chromaSubsampling: "4:4:4", width: 400 });
    // A page exactly as tall as the image keeps the PDF on one page.
    const pdf = await helpers.renderPdf(element, {
      cssProfile: "web",
      page: { format: [400, image.height / 2], unit: "px", margin: 0 },
    });
    host.remove();
    return helpers.ssim(await helpers.decodeJpeg(image.bytes), await helpers.rasterizePdf(pdf, 2));
  }, tailwindFixture);
  console.log(`PDF.js page vs renderImage SSIM: ${ssim.toFixed(4)}`);
  expect(ssim).toBeGreaterThanOrEqual(SSIM_FLOOR.pdfCrossCheck);
});

test("image bytes are identical in Node and in the browser", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Determinism is checked once per run");
  await installHelpers(page);
  const html = `<div style="padding:16px;background:#f8fafc;font-family:'Noto Sans'"><div style="border-radius:12px;background:#2563eb;color:#fff;padding:12px;box-shadow:0 4px 12px rgba(0,0,0,.2)"><b>Determinism</b> check €1.34M</div></div>`;
  const options = { format: "jpeg", widthCss: 320, scale: 2, quality: 80, chromaSubsampling: "4:2:0", background: "#ffffff" };
  const browserBytes = await page.evaluate(async ({ markup, image }) => {
    const bridge = await window.__images.WasmBridge.create(window.__images.wasmUrl);
    try {
      return Array.from(bridge.renderImage(markup, image, "web").bytes);
    } finally {
      bridge.dispose();
    }
  }, { markup: html, image: options });

  const { WasmBridge } = await import("../../../bindings/js/dist/wasm.js");
  const wasm = await readFile(new URL("../../../bindings/js/dist/libhtml2realpdf.wasm", import.meta.url));
  const bridge = await WasmBridge.create(`data:application/wasm;base64,${wasm.toString("base64")}`);
  try {
    const nodeBytes = bridge.renderImage(html, options, "web").bytes;
    const digest = (bytes) => createHash("sha256").update(Buffer.from(bytes)).digest("hex");
    expect(digest(browserBytes)).toBe(digest(nodeBytes));
  } finally {
    bridge.dispose();
  }
});
