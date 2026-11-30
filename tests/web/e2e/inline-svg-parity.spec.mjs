import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

// Inline <svg> reaches the core in two ways: browser snapshots replace it with
// a validated data-URL image, while HTML strings rendered without a browser
// (Node) keep it in the DOM and the core turns the subtree into a replaced
// element itself. Both paths must draw the same picture.

/**
 * Mean SSIM (luminance, 8x8 windows) between the Element snapshot path and
 * the Node string path. Measured 0.99+ in Chromium when this gate was added;
 * the floor leaves room for engine-specific computed-style serialization.
 * Fixtures set line-height on every element: HTML strings do not yet inherit
 * line-height or resolve \`normal\` from font metrics, while snapshots inline
 * the browser's computed value, so that difference is kept out of this gate.
 */
const PARITY_SSIM_FLOOR = 0.97;

const report = await readFile(new URL("../../../bindings/js/test/fixtures/report-document.html", import.meta.url), "utf8");

const layouts = `<style>
  *{line-height:1.5}
  .icons{display:flex;gap:8px;align-items:center;color:#0f766e;font-family:"Noto Sans",sans-serif}
  .icons .alert{color:#dc2626}
  .grid{display:grid;grid-template-columns:120px 1fr;gap:8px;margin-top:8px}
  .bar{fill:#6366f1}.bar.muted{fill:#cbd5e1}
  .tick{fill:#475569;font-size:12px}
</style>
<div style="width:360px;padding:8px;background:#fff">
  <div class="icons">
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/></svg>
    <svg class="alert" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L22 20H2Z"/></svg>
    <span>Status</span>
  </div>
  <div class="grid">
    <svg viewBox="0 0 120 60"><rect class="bar" x="10" y="20" width="30" height="40"/><rect class="bar muted" x="50" y="5" width="30" height="55"/><rect class="bar" x="90" y="30" width="20" height="30"/></svg>
    <svg viewBox="0 0 200 60" style="width:100%"><polyline points="0,50 50,30 100,40 150,10 200,20" fill="none" stroke="#0ea5e9" stroke-width="3"/><text class="tick" x="4" y="58">Q1</text><text class="tick" x="196" y="58" text-anchor="end">Q4</text></svg>
  </div>
</div>`;

async function compareStringAndElement(page, html, width) {
  const { createRenderer } = await import("../../../bindings/js/dist/node.js");
  const renderer = await createRenderer();
  let nodeImage;
  try {
    const image = await renderer.renderImage(html, { width, scale: 2 });
    nodeImage = { bytes: Array.from(image.bytes), diagnostics: image.diagnostics };
    image.dispose();
  } finally {
    renderer.dispose();
  }

  await page.goto("/tests/web/index.html");
  return page.evaluate(async ({ markup, width: cssWidth, nodeBytes }) => {
    const manifest = await fetch("/bindings/js/.browser-build/manifest.json", { cache: "no-store" }).then((response) => response.json());
    const pkg = await import(`/bindings/js/.browser-build/${manifest.entry}`);
    // The harness page's own stylesheet must not reach the fixture: the
    // string path sees only the fixture's CSS.
    for (const sheet of document.querySelectorAll("style, link[rel~='stylesheet']")) sheet.remove();
    document.body.removeAttribute("style");
    const host = document.createElement("div");
    host.style.cssText = `width:${cssWidth}px;margin:0;padding:0;background:#fff`;
    host.innerHTML = markup;
    document.body.prepend(host);

    const renderer = await pkg.createRenderer({ execution: "main" });
    let browserImage;
    try {
      browserImage = await renderer.renderImage(host, { width: cssWidth, scale: 2 });
    } finally {
      renderer.dispose();
      host.remove();
    }

    async function decode(bytes) {
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height);
    }

    function ssim(first, second) {
      const width = Math.min(first.width, second.width);
      const height = Math.min(first.height, second.height);
      const luma = (image) => {
        const values = new Float32Array(width * height);
        for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
          const offset = (y * image.width + x) * 4;
          values[y * width + x] = 0.299 * image.data[offset] + 0.587 * image.data[offset + 1] + 0.114 * image.data[offset + 2];
        }
        return values;
      };
      const a = luma(first);
      const b = luma(second);
      const c1 = (0.01 * 255) ** 2;
      const c2 = (0.03 * 255) ** 2;
      let total = 0;
      let windows = 0;
      for (let y = 0; y + 8 <= height; y += 8) for (let x = 0; x + 8 <= width; x += 8) {
        let meanA = 0, meanB = 0;
        for (let dy = 0; dy < 8; dy += 1) for (let dx = 0; dx < 8; dx += 1) {
          meanA += a[(y + dy) * width + x + dx];
          meanB += b[(y + dy) * width + x + dx];
        }
        meanA /= 64;
        meanB /= 64;
        let varA = 0, varB = 0, covariance = 0;
        for (let dy = 0; dy < 8; dy += 1) for (let dx = 0; dx < 8; dx += 1) {
          const da = a[(y + dy) * width + x + dx] - meanA;
          const db = b[(y + dy) * width + x + dx] - meanB;
          varA += da * da;
          varB += db * db;
          covariance += da * db;
        }
        varA /= 63;
        varB /= 63;
        covariance /= 63;
        total += ((2 * meanA * meanB + c1) * (2 * covariance + c2)) / ((meanA ** 2 + meanB ** 2 + c1) * (varA + varB + c2));
        windows += 1;
      }
      return total / windows;
    }

    const fromString = await decode(new Uint8Array(nodeBytes));
    const fromElement = await decode(browserImage.bytes);
    const result = {
      ssim: ssim(fromString, fromElement),
      sizes: [[fromString.width, fromString.height], [fromElement.width, fromElement.height]],
      browserDiagnostics: browserImage.diagnostics.map((diagnostic) => diagnostic.code),
    };
    browserImage.dispose();
    return result;
  }, { markup: html, width, nodeBytes: nodeImage.bytes }).then((result) => ({ ...result, nodeDiagnostics: nodeImage.diagnostics }));
}

test("inline SVG in an HTML string matches the browser snapshot of the same markup", async ({ page, browserName }) => {
  const cases = [["report fixture", report, 808]];
  // WebKit sizes a viewBox-only SVG grid item against the grid container
  // (360x180 in a 120px column) where Chromium and Firefox use the grid area
  // (120x60, which the core matches), so this case is compared there only.
  if (browserName !== "webkit") cases.push(["icons, flex, grid, classes", layouts, 376]);
  for (const [name, html, width] of cases) {
    const result = await compareStringAndElement(page, html, width);
    console.log(`${name}: string vs element SSIM ${result.ssim.toFixed(4)}, sizes ${JSON.stringify(result.sizes)}`);
    expect(result.nodeDiagnostics, name).toEqual([]);
    expect(result.sizes[0], `${name} size`).toEqual(result.sizes[1]);
    expect(result.ssim, name).toBeGreaterThanOrEqual(PARITY_SSIM_FLOOR);
  }
});
