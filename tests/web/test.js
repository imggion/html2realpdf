import {
  analyticsReportHtml,
  complexInvoiceHtml,
  presentationDeckHtml,
  roundedOperationsReportHtml,
} from "./pdf-fixtures.js";
import {
  analyzePdf,
  createPdfArtifact,
  formatBytes,
  measure,
} from "../benchmark/benchmark.js";
import {
  STRESS_REPORT_FILENAME,
  STRESS_REPORT_PAGE_COUNT,
  thirtyPageStressReportHtml,
} from "../benchmark/stress-report.js";

const WASM_URL = "../../zig-out/bin/libhtml2realpdf.wasm";

const htmlHard = ` <!DOCTYPE html>
 <html lang="it">
 <head>
     <meta charset="UTF-8">
     <title>Test Tokenizer</title>
 </head>
 <body>
      <!-- This is a comment -->
      <h1 class="title" id="main-title">Main Title</h1>

      <div class="container" data-info="example">
          <p>Paragraph with <strong>bold text</strong> and <em>italic</em>.</p>

          <table border="1">
              <tr>
                  <th>Name</th>
                  <th>Age</th>
              </tr>
              <tr>
                  <td>Mario</td>
                  <td>25</td>
              </tr>
              <tr>
                  <td>Luigi</td>
                  <td>30</td>
              </tr>
          </table>

          <img src="/image.jpg" alt="Image" width="100" height="auto">
          <br/>
          <input type="text" name="username" placeholder="Enter name">
      </div>

     <footer>
         <p>Footer &copy; 2024</p>
     </footer>
 </body>
 </html>`;

const htmlWithStyles = `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8">
  <title>DOM con CSS</title>
  <style>
    body > main { font-family: serif; color: #222; }
    .invoice-title { color: #1d4ed8; margin-bottom: 12px; }
    #total { font-weight: bold; border-top: 1px solid #111; }
    .note::before { content: "<nota> "; }
  </style>
</head>
<body>
  <main class="invoice">
    <h1 class="invoice-title">Invoice demo</h1>
    <p class="note">This text verifies style raw text and DOM tree.</p>
    <table>
      <tr><th>Item</th><th>Price</th></tr>
      <tr><td>Consulting</td><td>100</td></tr>
      <tr id="total"><td>Total</td><td>100</td></tr>
    </table>
  </main>
</body>
</html>`;

const htmlInvoiceTable = `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8">
  <style>
    body { font-family: sans-serif; }
    .invoice { width: 600px; }
    .invoice-title { font-size: 24px; color: #1d4ed8; text-align: center; }
    .invoice-table { border: 1px solid #333; width: 100%; }
    .invoice-table th { border-bottom: 2px solid #333; text-align: left; }
    .invoice-table td { border-bottom-style: dashed; }
    .invoice-table td { border-bottom-color: #ccc; }
    #total td { border-top-style: solid; page-break-before: avoid; }
    .footer { text-align: right; orphans: 3; }
  </style>
</head>
<body class="invoice">
  <h1 class="invoice-title">INVOICE</h1>
  <table class="invoice-table">
    <tr><th>Item</th><th>Price</th></tr>
    <tr><td>Consulting</td><td>$100</td></tr>
    <tr><td>Development</td><td>$250</td></tr>
    <tr id="total"><td><strong>Total</strong></td><td>$350</td></tr>
  </table>
  <p class="footer">Thank you for your business</p>
</body>
</html>`;

const htmlAnonRow = `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8">
  <style>
    .bare-table { border: 1px solid red; }
    .bare-table td { border-style: dashed; }
  </style>
</head>
<body>
  <table class="bare-table">
    <td>cell without row</td>
  </table>
</body>
</html>`;

const htmlInlineBlock = `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8">
  <style>
    .card { display: inline-block; width: 200px; border: 1px solid #ccc; padding: 10px; }
    .card-title { font-size: 16px; }
  </style>
</head>
<body>
  <div>
    <p>Before the cards</p>
    <span class="card">
      <span class="card-title">Card 1</span>
      <span>content</span>
    </span>
    <span class="card">
      <span class="card-title">Card 2</span>
      <span>content</span>
    </span>
    <p>After the cards</p>
  </div>
</body>
</html>`;

const tokenizeButton = document.querySelector("#tokenize");
const domTreeButton = document.querySelector("#dom-tree");
const boxTreeButton = document.querySelector("#box-tree");
const cascadeTreeButton = document.querySelector("#cascade-tree");

const boxInvoiceButton = document.querySelector("#box-invoice");
const boxAnonRowButton = document.querySelector("#box-anon-row");
const boxInlineBlockButton = document.querySelector("#box-inline-block");
const cascadeInvoiceButton = document.querySelector("#cascade-invoice");
const generatePdfButton = document.querySelector("#generate-pdf");
const generateComplexInvoiceButton = document.querySelector("#generate-complex-invoice");
const generateReportButton = document.querySelector("#generate-report");
const generateRoundedReportButton = document.querySelector("#generate-rounded-report");
const generatePresentationButton = document.querySelector("#generate-presentation");
const previewPdfButton = document.querySelector("#preview-pdf");
const previewThemeToggle = document.querySelector("#preview-theme-toggle");
const downloadPdfButton = document.querySelector("#download-pdf");
const pdfStatus = document.querySelector("#pdf-status");
const pdfPreview = document.querySelector("#pdf-preview");
const previewToolbarButton = document.querySelector("#toggle-preview-toolbar");
const previewPaddingInput = document.querySelector("#preview-padding");
const pdfExport = document.querySelector("#pdf-export");
const packageRenderButton = document.querySelector("#package-render");
const packagePreviewButton = document.querySelector("#package-preview");
const packageSource = document.querySelector("#package-source");
const packageCanvas = document.querySelector("#package-canvas");
const benchmarkDocument = document.querySelector("#benchmark-document");
const benchmarkDocsButton = document.querySelector("#benchmark-docs");
const benchmarkStatus = document.querySelector("#benchmark-status");
const benchmarkResults = document.querySelector("#benchmark-results");
const benchmarkResultsBody = benchmarkResults.querySelector("tbody");

const packageCanvasContext = packageCanvas.getContext("2d");
packageCanvasContext.fillStyle = "rgba(29, 78, 216, 0.45)";
packageCanvasContext.fillRect(2, 2, 20, 20);
const packageStatus = document.querySelector("#package-status");

const output = document.querySelector("#output");
const encoder = new TextEncoder();
const decoder = new TextDecoder();
let wasmInstancePromise;
let generatedPdf;
let selectedPdf;
let selectedPdfFilename = "html2realpdf-document.pdf";
let activePreview;
let previewPdfDocument;
let previewAriaLabel = "Generated PDF preview";
let showPreviewToolbar = true;
let previewPadding;
let packageBuildPromise;
let packageModulePromise;
let packageRendererPromise;
let packagePdf;
let navigationTestPdf;
let benchmarkPdfJsPromise;
const benchmarkArtifacts = new Map();
const systemDarkMode = window.matchMedia("(prefers-color-scheme: dark)");
let previewTheme = "system";

function previewUsesDarkMode() {
  return previewTheme === "dark" || (previewTheme === "system" && systemDarkMode.matches);
}

function applyPreviewTheme() {
  const darkMode = previewUsesDarkMode();
  document.documentElement.dataset.theme = darkMode ? "dark" : "light";
  previewThemeToggle.setAttribute("aria-pressed", String(darkMode));
  activePreview?.setTheme?.(previewTheme);
  const previewHost = pdfPreview.querySelector("[data-html2realpdf-preview]");
  if (previewHost instanceof HTMLElement) previewHost.dataset.theme = previewTheme;
}

previewThemeToggle.addEventListener("click", () => {
  previewTheme = previewUsesDarkMode() ? "light" : "dark";
  applyPreviewTheme();
});
systemDarkMode.addEventListener("change", () => {
  if (previewTheme === "system") applyPreviewTheme();
});
applyPreviewTheme();

function showOutput(label, text) {
  output.textContent = `--- ${label} ---\n${text}`;
}

async function getWasmInstance() {
  wasmInstancePromise ??= fetch(WASM_URL, { cache: "no-store" }).then(async (response) => {
    if (!response.ok) {
      throw new Error(`Cannot load ${WASM_URL}: HTTP ${response.status}`);
    }

    const bytes = await response.arrayBuffer();
    return WebAssembly.instantiate(bytes, {});
  });

  const { instance } = await wasmInstancePromise;
  return instance;
}

function requireWasmExports(instance, names) {
  const missing = names.filter((name) => !instance.exports[name]);
  if (missing.length === 0) return;

  throw new Error(
    `Missing required wasm exports: ${missing.join(", ")}. Available: ${Object.keys(instance.exports)
      .sort()
      .join(", ")}`,
  );
}

function tokenizeHtml(instance, html) {
  const { alloc, free, memory, tokenize_html: tokenizeHtmlExport } = instance.exports;
  requireWasmExports(instance, ["alloc", "free", "memory", "tokenize_html"]);

  const bytes = encoder.encode(html);
  const ptr = alloc(bytes.length);
  if (ptr === 0) {
    throw new Error(`wasm alloc failed for ${bytes.length} bytes`);
  }

  try {
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
    return tokenizeHtmlExport(ptr, bytes.length);
  } finally {
    free(ptr, bytes.length);
  }
}

function generateDomTree(instance, html) {
  const {
    alloc,
    free,
    memory,
    dom_tree_html: domTreeHtmlExport,
    dom_tree_output_len: domTreeOutputLenExport,
  } = instance.exports;

  requireWasmExports(instance, ["alloc", "free", "memory", "dom_tree_html", "dom_tree_output_len"]);

  const bytes = encoder.encode(html);
  const inputPtr = alloc(bytes.length);
  if (inputPtr === 0) {
    throw new Error(`wasm alloc failed for ${bytes.length} bytes`);
  }

  try {
    new Uint8Array(memory.buffer, inputPtr, bytes.length).set(bytes);

    const outputPtr = domTreeHtmlExport(inputPtr, bytes.length);
    const outputLen = domTreeOutputLenExport();
    if (outputPtr === 0 || outputLen === 0) {
      throw new Error("wasm DOM tree generation failed");
    }

    try {
      const outputBytes = new Uint8Array(memory.buffer, outputPtr, outputLen);
      return decoder.decode(outputBytes);
    } finally {
      free(outputPtr, outputLen);
    }
  } finally {
    free(inputPtr, bytes.length);
  }
}

function generateBoxTree(instance, html) {
  const {
    alloc,
    free,
    memory,
    box_tree_html: boxTreeHtmlExport,
    box_tree_output_len: boxTreeOutputLenExport,
  } = instance.exports;

  requireWasmExports(instance, ["alloc", "free", "memory", "box_tree_html", "box_tree_output_len"]);

  const bytes = encoder.encode(html);
  const inputPtr = alloc(bytes.length);
  if (inputPtr === 0) {
    throw new Error(`wasm alloc failed for ${bytes.length} bytes`);
  }

  try {
    new Uint8Array(memory.buffer, inputPtr, bytes.length).set(bytes);

    const outputPtr = boxTreeHtmlExport(inputPtr, bytes.length);
    const outputLen = boxTreeOutputLenExport();
    if (outputPtr === 0 || outputLen === 0) {
      throw new Error("wasm Box Tree generation failed");
    }

    try {
      const outputBytes = new Uint8Array(memory.buffer, outputPtr, outputLen);
      return decoder.decode(outputBytes);
    } finally {
      free(outputPtr, outputLen);
    }
  } finally {
    free(inputPtr, bytes.length);
  }
}

function generateCascadeTree(instance, html) {
  const {
    alloc,
    free,
    memory,
    cascade_tree_html: cascadeTreeHtmlExport,
    cascade_tree_output_len: cascadeTreeOutputLenExport,
  } = instance.exports;

  requireWasmExports(instance, ["alloc", "free", "memory", "cascade_tree_html", "cascade_tree_output_len"]);

  const bytes = encoder.encode(html);
  const inputPtr = alloc(bytes.length);
  if (inputPtr === 0) {
    throw new Error(`wasm alloc failed for ${bytes.length} bytes`);
  }

  try {
    new Uint8Array(memory.buffer, inputPtr, bytes.length).set(bytes);

    const outputPtr = cascadeTreeHtmlExport(inputPtr, bytes.length);
    const outputLen = cascadeTreeOutputLenExport();
    if (outputPtr === 0 || outputLen === 0) {
      throw new Error("wasm Cascade Tree generation failed");
    }

    try {
      const outputBytes = new Uint8Array(memory.buffer, outputPtr, outputLen);
      return decoder.decode(outputBytes);
    } finally {
      free(outputPtr, outputLen);
    }
  } finally {
    free(inputPtr, bytes.length);
  }
}

function generatePdf(instance, html) {
  const {
    alloc,
    free,
    memory,
    render_html_to_pdf: renderHtmlToPdf,
    pdf_result_status: resultStatus,
    pdf_result_data_ptr: resultDataPtr,
    pdf_result_data_len: resultDataLen,
    pdf_result_page_count: resultPageCount,
    pdf_result_free: resultFree,
    html2realpdf_abi_version: abiVersion,
  } = instance.exports;

  requireWasmExports(instance, [
    "alloc",
    "free",
    "memory",
    "render_html_to_pdf",
    "pdf_result_status",
    "pdf_result_data_ptr",
    "pdf_result_data_len",
    "pdf_result_page_count",
    "pdf_result_free",
    "html2realpdf_abi_version",
  ]);
  if (abiVersion() !== 3) throw new Error(`Unsupported WASM ABI version ${abiVersion()}`);

  const input = encoder.encode(html);
  const inputPtr = alloc(input.length);
  if (inputPtr === 0) throw new Error(`wasm alloc failed for ${input.length} bytes`);

  let resultHandle = 0;
  try {
    new Uint8Array(memory.buffer, inputPtr, input.length).set(input);
    resultHandle = renderHtmlToPdf(inputPtr, input.length);
    if (resultHandle === 0) throw new Error("WASM could not allocate a PDF result");

    const status = resultStatus(resultHandle);
    if (status !== 0) throw new Error(`PDF rendering failed with status ${status}`);

    const dataPtr = resultDataPtr(resultHandle);
    const dataLen = resultDataLen(resultHandle);
    if (dataPtr === 0 || dataLen === 0) throw new Error("PDF rendering returned no bytes");

    // Copy before freeing the WASM result. `memory.buffer` may also be replaced
    // by memory.grow during any future render call.
    const bytes = new Uint8Array(memory.buffer, dataPtr, dataLen).slice();
    return { bytes, pageCount: resultPageCount(resultHandle) };
  } finally {
    if (resultHandle !== 0) resultFree(resultHandle);
    free(inputPtr, input.length);
  }
}

async function ensureGeneratedPdf() {
  if (generatedPdf) return generatedPdf;
  const instance = await getWasmInstance();
  generatedPdf = generatePdf(instance, htmlInvoiceTable);
  pdfStatus.textContent = `Generated ${generatedPdf.bytes.length.toLocaleString()} bytes across ${generatedPdf.pageCount} page(s).`;
  return generatedPdf;
}

function getPackageBuild() {
  packageBuildPromise ??= fetch(`../../bindings/js/.browser-build/manifest.json?cache=${Date.now()}`, { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) throw new Error("Browser package build is missing; run `make wasm` before opening this page");
      const manifest = await response.json();
      if (!manifest.buildId || !manifest.entry || !manifest.wasm) throw new Error("Browser package manifest is invalid; run `make wasm` again");
      const distUrl = new URL("../../bindings/js/.browser-build/", window.location.href);
      return {
        buildId: manifest.buildId,
        distUrl,
        entryUrl: new URL(manifest.entry, distUrl),
        wasmUrl: new URL(manifest.wasm, distUrl),
      };
    })
    .catch((error) => {
      packageBuildPromise = undefined;
      throw error;
    });
  return packageBuildPromise;
}

function getPackageModule() {
  packageModulePromise ??= getPackageBuild()
    .then(({ entryUrl }) => import(entryUrl.href))
    .catch((error) => {
      packageModulePromise = undefined;
      throw error;
    });
  return packageModulePromise;
}

function getBenchmarkPdfJs() {
  benchmarkPdfJsPromise ??= getPackageBuild()
    .then(async ({ buildId, distUrl }) => {
      const pdfJs = await import(new URL(`${buildId}/vendor/pdf.min.mjs`, distUrl).href);
      pdfJs.GlobalWorkerOptions.workerSrc = new URL(`${buildId}/vendor/pdf.worker.min.mjs`, distUrl).href;
      return pdfJs;
    })
    .catch((error) => {
      benchmarkPdfJsPromise = undefined;
      throw error;
    });
  return benchmarkPdfJsPromise;
}

async function getPackageRenderer() {
  packageRendererPromise ??= Promise.all([getPackageModule(), getPackageBuild()])
    .then(([{ createRenderer }, { wasmUrl }]) => createRenderer({ wasmUrl }))
    .catch((error) => {
      packageRendererPromise = undefined;
      throw error;
    });
  return packageRendererPromise;
}

function disposeActivePreview() {
  const preview = activePreview;
  activePreview = undefined;
  window.__html2realpdfPreview = undefined;
  if (typeof preview === "function") {
    preview();
    return;
  }
  preview?.dispose?.();
}

function requirePreviewController(preview) {
  if (
    !preview
    || typeof preview.dispose !== "function"
    || typeof preview.fitToWidth !== "function"
    || typeof preview.previousPage !== "function"
    || typeof preview.nextPage !== "function"
    || typeof preview.goToPage !== "function"
    || typeof preview.currentPage !== "number"
  ) {
    if (typeof preview === "function") preview();
    throw new Error("Preview API is stale; run `make wasm` and reload the page to use the current cache-safe browser build");
  }
  return preview;
}

function updatePreviewToolbarButton() {
  previewToolbarButton.disabled = !previewPdfDocument;
  previewToolbarButton.textContent = showPreviewToolbar ? "Hide toolbar" : "Show toolbar";
  previewToolbarButton.setAttribute("aria-pressed", String(showPreviewToolbar));
}

async function renderPdfPreview(pdf, ariaLabel) {
  disposeActivePreview();
  const pageChanges = [];
  const progressMessages = [];
  window.__html2realpdfPreviewPageChanges = pageChanges;
  window.__html2realpdfPreviewProgressMessages = progressMessages;
  activePreview = requirePreviewController(await pdf.preview(pdfPreview, {
    initialScale: "fit-width",
    ariaLabel,
    showToolbar: showPreviewToolbar,
    padding: previewPadding,
    theme: previewTheme,
    onProgress() {
      const summary = pdfPreview.querySelector("[data-html2realpdf-preview]")?.shadowRoot?.querySelector(".summary");
      if (summary?.textContent) progressMessages.push(summary.textContent);
    },
    onPageChange(currentPage, totalPages) {
      pageChanges.push({ currentPage, totalPages });
    },
  }));
  window.__html2realpdfPreview = activePreview;
  previewPdfDocument = pdf;
  previewAriaLabel = ariaLabel;
  updatePreviewToolbarButton();
  return activePreview;
}

async function selectRawPdf(rawPdf, filename, label) {
  const { PdfDocument } = await getPackageModule();
  selectPdfDocument(new PdfDocument(rawPdf.bytes, rawPdf.pageCount), filename, label);
}

function selectPdfDocument(pdf, filename, label) {
  disposeActivePreview();
  selectedPdf?.dispose();
  selectedPdf = pdf;
  selectedPdfFilename = filename;
  previewPdfDocument = pdf;
  previewAriaLabel = `${filename} integrated preview`;
  updatePreviewToolbarButton();
  window.__html2realpdfLastPdf = pdf.toUint8Array();
  pdfExport.setAttribute("data-pdf", bytesToBase64(window.__html2realpdfLastPdf));
  pdfPreview.replaceChildren(createPreviewEmpty(`Preview ${label} to inspect every generated page.`));
  pdfStatus.textContent = `${label} generated: ${pdf.toUint8Array().length.toLocaleString()} bytes across ${pdf.pageCount} page(s).`;
}

function createPreviewEmpty(message) {
  const empty = document.createElement("div");
  empty.className = "preview-empty";
  empty.textContent = message;
  return empty;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 16_384, bytes.length)));
  }
  return btoa(binary);
}

const benchmarkFixtureCatalog = new Map([
  ["invoice", {
    label: "Colored invoice",
    html: complexInvoiceHtml,
    filename: "northstar-invoice",
    page: { format: "a4", margin: [32, 36, 32, 36], unit: "pt" },
  }],
  ["analytics", {
    label: "Analytics report",
    html: analyticsReportHtml,
    filename: "northstar-analytics-report",
    page: { format: "a4", margin: [32, 36, 32, 36], unit: "pt" },
  }],
  ["operations", {
    label: "Rounded tables",
    html: roundedOperationsReportHtml,
    filename: "northstar-rounded-operations",
    page: { format: "a4", margin: [32, 36, 32, 36], unit: "pt" },
  }],
  ["presentation", {
    label: "Presentation deck",
    html: presentationDeckHtml,
    filename: "northstar-strategy-deck",
    page: { format: "a4", orientation: "landscape", margin: [24, 24, 24, 24], unit: "pt" },
  }],
  ["stress-30", {
    label: `${STRESS_REPORT_PAGE_COUNT}-page enterprise stress report`,
    html: thirtyPageStressReportHtml,
    filename: STRESS_REPORT_FILENAME,
    expectedPages: STRESS_REPORT_PAGE_COUNT,
    page: { format: "a4", margin: [28, 28, 28, 28], unit: "pt" },
  }],
]);

function disposeBenchmarkArtifacts() {
  for (const artifact of benchmarkArtifacts.values()) artifact.dispose();
  benchmarkArtifacts.clear();
}

function renderBenchmarkRows(results) {
  const rows = results.map((result) => {
    const row = document.createElement("tr");
    row.dataset.engine = result.id;
    row.dataset.status = result.error ? "failed" : "complete";

    const engineCell = document.createElement("th");
    engineCell.scope = "row";
    engineCell.textContent = result.label;
    row.append(engineCell);

    for (const [metric, value] of [
      ["cold", result.error ? "—" : `${result.coldMs.toFixed(1)} ms`],
      ["warm", result.error ? "—" : `${result.warmMs.toFixed(1)} ms`],
      ["size", result.error ? "—" : formatBytes(result.size)],
      ["pages", result.error ? "—" : String(result.analysis.pageCount)],
    ]) {
      const cell = document.createElement("td");
      cell.dataset.metric = metric;
      if (!result.error) {
        const numericValue = metric === "cold"
          ? result.coldMs
          : metric === "warm"
            ? result.warmMs
            : metric === "size"
              ? result.size
              : result.analysis.pageCount;
        cell.dataset.value = String(numericValue);
      }
      cell.textContent = value;
      row.append(cell);
    }

    const typeCell = document.createElement("td");
    if (result.error) {
      typeCell.className = "benchmark-error";
      typeCell.textContent = `Failed: ${result.error}`;
    } else {
      row.dataset.classification = result.analysis.contentModel;
      typeCell.textContent = result.analysis.contentModel;
      typeCell.title = `${result.analysis.pageCount} page(s), ${result.analysis.textCharacters} text characters, ${result.analysis.imagePaints} image paints`;
    }
    row.append(typeCell);

    const outputCell = document.createElement("td");
    if (result.artifact) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Download";
      button.addEventListener("click", () => {
        result.artifact.download();
        benchmarkStatus.textContent = `Downloaded ${result.artifact.filename} from the measured bytes.`;
      });
      outputCell.append(button);
    } else {
      outputCell.textContent = "—";
    }
    row.append(outputCell);
    return row;
  });

  benchmarkResultsBody.replaceChildren(...rows);
  benchmarkResults.hidden = results.length === 0;
}

async function benchmarkHtml2RealPdf(fixture, dependencies) {
  let renderer;
  let coldPdf;
  let warmPdf;

  try {
    const cold = await measure(async () => {
      renderer = await dependencies.createRenderer({ wasmUrl: dependencies.wasmUrl });
      return renderer.render(fixture.html, {
        page: fixture.page,
        layoutContext: "page",
        fallback: "error",
      });
    });
    coldPdf = cold.value;
    coldPdf.toUint8Array();
    coldPdf.dispose();
    coldPdf = undefined;

    const warm = await measure(() => renderer.render(fixture.html, {
      page: fixture.page,
      layoutContext: "page",
      fallback: "error",
    }));
    warmPdf = warm.value;
    if (warmPdf.diagnostics.some((diagnostic) => diagnostic.property === "border-spacing")) {
      throw new Error(`border-spacing emitted a diagnostic: ${JSON.stringify(warmPdf.diagnostics)}`);
    }
    const bytes = warmPdf.toUint8Array().slice();
    const analysis = await analyzePdf(bytes, dependencies.pdfJs);
    const artifact = createPdfArtifact(bytes, `${fixture.filename}-html2realpdf.pdf`);
    benchmarkArtifacts.set("html2realpdf", artifact);

    return {
      id: "html2realpdf",
      label: "html2realpdf",
      coldMs: cold.durationMs,
      warmMs: warm.durationMs,
      size: bytes.length,
      analysis,
      artifact,
    };
  } finally {
    coldPdf?.dispose();
    warmPdf?.dispose();
    renderer?.dispose();
  }
}

function html2PdfJsOptions(page) {
  const [top, right, bottom, left] = page.margin;
  return {
    margin: [top, left, bottom, right],
    filename: "benchmark.pdf",
    image: { type: "jpeg", quality: 0.95 },
    html2canvas: { scale: 1, useCORS: true },
    jsPDF: {
      unit: "pt",
      format: page.format,
      orientation: page.orientation ?? "portrait",
    },
    pagebreak: { mode: ["css", "legacy"] },
    enableLinks: true,
  };
}

async function renderHtml2PdfJs(html2pdf, fixture) {
  const output = await html2pdf()
    .set(html2PdfJsOptions(fixture.page))
    .from(fixture.html, "string")
    .outputPdf("arraybuffer");
  return new Uint8Array(output).slice();
}

async function benchmarkHtml2PdfJs(fixture, dependencies) {
  const cold = await measure(() => renderHtml2PdfJs(dependencies.html2pdf, fixture));
  const warm = await measure(() => renderHtml2PdfJs(dependencies.html2pdf, fixture));
  const bytes = warm.value;
  const analysis = await analyzePdf(bytes, dependencies.pdfJs);
  const artifact = createPdfArtifact(bytes, `${fixture.filename}-html2pdfjs.pdf`);
  benchmarkArtifacts.set("html2pdfjs", artifact);

  return {
    id: "html2pdfjs",
    label: "html2pdf.js",
    coldMs: cold.durationMs,
    warmMs: warm.durationMs,
    size: bytes.length,
    analysis,
    artifact,
  };
}

async function runPdfBenchmark() {
  const fixture = benchmarkFixtureCatalog.get(benchmarkDocument.value);
  if (!fixture) throw new Error(`Unknown benchmark document: ${benchmarkDocument.value}`);
  if (typeof window.html2pdf !== "function") throw new Error("html2pdf.js did not load from the local test dependency");

  benchmarkDocsButton.disabled = true;
  benchmarkDocument.disabled = true;
  benchmarkResults.dataset.runId = String(Date.now());
  document.documentElement.dataset.benchmarkStatus = "running";
  disposeBenchmarkArtifacts();
  renderBenchmarkRows([]);

  try {
    benchmarkStatus.textContent = "Loading both engines and the PDF analyzer...";
    const [{ createRenderer }, { wasmUrl }, pdfJs] = await Promise.all([
      getPackageModule(),
      getPackageBuild(),
      getBenchmarkPdfJs(),
    ]);
    const dependencies = { createRenderer, wasmUrl, pdfJs, html2pdf: window.html2pdf };
    const results = [];

    for (const [label, benchmark] of [
      ["html2realpdf", benchmarkHtml2RealPdf],
      ["html2pdf.js", benchmarkHtml2PdfJs],
    ]) {
      benchmarkStatus.textContent = `Rendering ${fixture.label} with ${label}...`;
      try {
        results.push(await benchmark(fixture, dependencies));
      } catch (error) {
        results.push({
          id: label === "html2realpdf" ? "html2realpdf" : "html2pdfjs",
          label,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      renderBenchmarkRows(results);
    }

    const successful = results.filter((result) => result.artifact);
    for (const result of successful) result.artifact.download();
    const pageMismatch = fixture.expectedPages
      ? successful.find((result) => result.analysis.pageCount !== fixture.expectedPages)
      : undefined;
    document.documentElement.dataset.benchmarkStatus = successful.length > 0 && !pageMismatch ? "complete" : "failed";
    benchmarkStatus.textContent = pageMismatch
      ? `${pageMismatch.label} produced ${pageMismatch.analysis.pageCount} pages; expected ${fixture.expectedPages}.`
      : successful.length === 2
        ? `Benchmark complete for ${fixture.label}. Both measured PDFs were downloaded.`
        : `Benchmark finished with ${successful.length} successful engine(s); available PDFs were downloaded.`;
  } finally {
    benchmarkDocsButton.disabled = false;
    benchmarkDocument.disabled = false;
  }
}

async function renderFixture(html, metadata, options = {}) {
  const renderer = await getPackageRenderer();
  return renderer.render(html, {
    page: { format: "a4", margin: [32, 36, 32, 36], unit: "pt" },
    metadata,
    ...options,
  });
}

async function renderComplexInvoice() {
  return renderFixture(complexInvoiceHtml, {
    title: "Northstar Studio Invoice NS-2026-041",
    author: "Northstar Studio",
    subject: "Production invoice fixture",
  });
}

async function renderAnalyticsReport() {
  return renderFixture(analyticsReportHtml, {
    title: "Northstar Commerce Analytics Q2 2026",
    author: "Northstar Commerce",
    subject: "Quarterly business review fixture",
    keywords: ["analytics", "revenue", "quarterly report"],
  }, { fallback: "error" });
}

async function renderRoundedOperationsReport() {
  return renderFixture(roundedOperationsReportHtml, {
    title: "Northstar Operations Service Delivery Health",
    author: "Northstar Operations",
    subject: "Rounded table and status surface fixture",
    keywords: ["operations", "rounded tables", "service health"],
  });
}

async function renderPresentationDeck() {
  const renderer = await getPackageRenderer();
  return renderer.render(presentationDeckHtml, {
    page: { format: "a4", orientation: "landscape", margin: [24, 24, 24, 24], unit: "pt" },
    metadata: {
      title: "Northstar Product Strategy Presentation",
      author: "Northstar Strategy",
      subject: "Landscape presentation-style PDF fixture",
      keywords: ["presentation", "strategy", "landscape"],
    },
  });
}

async function renderWithPackageApi() {
  packagePdf?.dispose();
  packagePdf = undefined;
  packageStatus.textContent = "Rendering DOM source through the npm package...";
  const renderer = await getPackageRenderer();
  packagePdf = await renderer.render(packageSource, {
    page: { format: "a4", margin: [36, 36, 36, 36], unit: "pt" },
    metadata: { title: "Browser package QA" },
  });
  const bytes = packagePdf.toUint8Array();
  if (decoder.decode(bytes.subarray(0, 8)) !== "%PDF-1.7") throw new Error("Package API returned an invalid PDF header");
  if (!decoder.decode(bytes).includes("/SMask")) throw new Error("Canvas transparency was not preserved as a PDF soft mask");
  const pdfStructure = decoder.decode(bytes);
  if ((pdfStructure.match(/\/Subtype \/Image/g) ?? []).length < 2) throw new Error("Canvas snapshot was not embedded as a PDF image with transparency");
  if (!pdfStructure.includes("/Subtype /Form")) throw new Error("Supported inline SVG was not preserved as a PDF vector Form XObject");
  if (!decoder.decode(bytes).includes("/Title (Browser package QA)")) throw new Error("Package metadata did not reach the PDF info dictionary");
  if (packagePdf.pageCount !== 1) throw new Error(`DOM snapshot produced ${packagePdf.pageCount} pages instead of 1`);
  // Keep a defensive copy available to automated browser QA. This never
  // participates in the package API or the preview lifecycle.
  window.__html2realpdfLastPdf = bytes.slice();
  packageStatus.textContent = `Package API generated ${bytes.length.toLocaleString()} bytes across ${packagePdf.pageCount} page(s).`;
  return packagePdf;
}

async function verifyDomSnapshotFidelity() {
  const { buildId, distUrl } = await getPackageBuild();
  const { snapshotSource } = await import(new URL(`${buildId}/snapshot.js`, distUrl).href);
  const fixture = document.createElement("section");
  fixture.style.backgroundColor = "rgb(15, 23, 42)";
  fixture.innerHTML = `
    <p style="direction: rtl; text-align: start; word-spacing: 3px; text-indent: 12px; text-transform: uppercase; word-break: break-all; overflow-wrap: anywhere; overflow: hidden; text-overflow: ellipsis; vertical-align: super; text-decoration: underline overline wavy rgb(180, 20, 90) 2px">Transparent child</p>
    <ul><li>List item</li></ul>
    <label>Live value <input value="initial"></label>
    <button type="button">Action</button>
    <img alt="fit probe" style="width:120px;height:80px;aspect-ratio:3/2;object-fit:cover;object-position:75% 25%">
    <table style="border-collapse:separate;border-spacing:7px 3px"><tbody><tr><td>Gap probe</td></tr></tbody></table>
  `;
  document.body.append(fixture);
  const input = fixture.querySelector("input");
  input.value = "React state value";
  const fitCanvas = document.createElement("canvas");
  fitCanvas.width = 2;
  fitCanvas.height = 1;
  const fitImage = fixture.querySelector("img");
  if (fitImage) {
    fitImage.src = fitCanvas.toDataURL("image/png");
    await fitImage.decode();
  }

  try {
    const snapshot = await snapshotSource({ current: fixture }, {
      resourcePolicy: "error",
      enableLinks: true,
    });
    const template = document.createElement("template");
    template.innerHTML = snapshot.html;
    const root = template.content.firstElementChild;
    const paragraph = root?.querySelector("p");
    const listItem = root?.querySelector("li");
    const control = root?.querySelector("label span");
    const button = root?.querySelector("span[type='button']");
    const image = root?.querySelector("img");
    const table = root?.querySelector("table");
    if (!root?.style.backgroundColor) throw new Error("root background was not materialized");
    if (!root.style.width) throw new Error("source layout context did not preserve the mounted root width");
    if (paragraph?.style.backgroundColor) throw new Error("transparent child background was serialized");
    if (paragraph?.style.height) throw new Error("auto block height was frozen into the snapshot");
    if (paragraph?.style.wordSpacing !== "3px") throw new Error("computed word-spacing was not captured");
    if (paragraph?.style.textIndent !== "12px") throw new Error("computed text-indent was not captured");
    if (paragraph?.style.textTransform !== "uppercase") throw new Error("computed text-transform was not captured");
    if (paragraph?.style.direction !== "rtl" || paragraph.style.textAlign !== "start") throw new Error("computed bidi base direction was not captured");
    if (paragraph?.style.wordBreak !== "break-all") throw new Error("computed word-break was not captured");
    if (paragraph?.style.overflowWrap !== "anywhere") throw new Error("computed overflow-wrap was not captured");
    if (paragraph?.style.overflow !== "hidden") throw new Error("computed overflow was not captured");
    if (paragraph?.style.textOverflow !== "ellipsis") throw new Error("computed text-overflow was not captured");
    if (paragraph?.style.verticalAlign !== "super") throw new Error("computed vertical-align was not captured");
    if (!paragraph?.style.textDecorationLine.includes("underline") || !paragraph.style.textDecorationLine.includes("overline")) throw new Error("computed text-decoration-line was not captured");
    if (paragraph?.style.textDecorationStyle !== "wavy") throw new Error("computed text-decoration-style was not captured");
    if (paragraph?.style.textDecorationColor !== "rgb(180, 20, 90)") throw new Error("computed text-decoration-color was not captured");
    if (paragraph?.style.textDecorationThickness !== "2px") throw new Error("computed text-decoration-thickness was not captured");
    if (listItem?.style.display !== "list-item") throw new Error("list-item display was not preserved");
    if (control?.textContent !== "React state value") throw new Error("live input value was not captured");
    if (control?.style.display !== "inline-block") throw new Error("form control geometry was not preserved");
    if (button?.textContent !== "Action") throw new Error("button content was not captured");
    if (image?.style.aspectRatio !== "3 / 2" || image.style.objectFit !== "cover" || image.style.objectPosition !== "75% 25%") {
      throw new Error("replaced-element sizing properties were not captured");
    }
    if (image?.getAttribute("data-html2realpdf-intrinsic-width") !== "2" || image.getAttribute("data-html2realpdf-intrinsic-height") !== "1") {
      throw new Error("image intrinsic dimensions were not captured");
    }
    if (table?.style.borderSpacing !== "7px 3px") throw new Error("computed border-spacing was not captured");
    if (snapshot.diagnostics.some((diagnostic) => diagnostic.property === "border-spacing")) {
      throw new Error(`supported border-spacing emitted a diagnostic: ${JSON.stringify(snapshot.diagnostics)}`);
    }

    fixture.style.margin = "0 auto";
    const pageSnapshot = await snapshotSource({ current: fixture }, {
      resourcePolicy: "error",
      layoutContext: "page",
    });
    const pageTemplate = document.createElement("template");
    pageTemplate.innerHTML = pageSnapshot.html;
    const pageRoot = pageTemplate.content.firstElementChild;
    if (pageRoot?.style.width) throw new Error("page layout context froze an implicit root width");
    if (pageRoot?.style.marginLeft !== "auto" || pageRoot.style.marginRight !== "auto") {
      throw new Error("page layout context did not preserve authored auto inline margins");
    }
  } finally {
    fixture.remove();
  }
}

async function verifyComputedVariablesAndPseudoElements() {
  const { buildId, distUrl } = await getPackageBuild();
  const { snapshotSource } = await import(new URL(`${buildId}/snapshot.js`, distUrl).href);
  const style = document.createElement("style");
  style.textContent = `
    .computed-profile-fixture { --accent: rgb(14, 116, 144); --gutter: 20px; width: calc(240px - var(--gutter)); color: var(--accent); }
    .computed-profile-fixture::before { content: "Prefix " attr(data-code) " \\2192 "; font-weight: 700; color: var(--accent); }
    .computed-profile-fixture::after { content: " suffix"; }
    .counter-profile { counter-reset: item; }
    .counter-profile ol { counter-reset: item; }
    .counter-profile li { counter-increment: item; }
    .counter-profile li::before { content: counters(item, ".") ". "; }
    .counter-profile li::after { content: " [" counter(item, upper-roman) "]"; }
    .sibling-counter h2:first-of-type { counter-reset: section 3; }
    .sibling-counter h2:last-of-type { counter-reset: section 10; }
    .sibling-counter h3 { counter-increment: section; }
    .sibling-counter h3::before { content: counter(section) ". "; }
    .sibling-counter p { counter-reset: step 1; counter-increment: step 4; counter-set: step 9; }
    .sibling-counter p::before { content: counter(step) ". "; }
  `;
  const fixture = document.createElement("div");
  fixture.className = "computed-profile-fixture";
  fixture.dataset.code = "A17";
  fixture.textContent = "content";
  const counterFixture = document.createElement("ol");
  counterFixture.className = "counter-profile";
  counterFixture.innerHTML = "<li>first<ol><li>nested one</li><li>nested two</li></ol></li><li>second</li>";
  const siblingCounterFixture = document.createElement("div");
  siblingCounterFixture.className = "sibling-counter";
  siblingCounterFixture.innerHTML = "<h2>first scope</h2><h3>one</h3><h3>two</h3><h2>second scope</h2><h3>three</h3><p>set order</p>";
  document.head.append(style);
  document.body.append(fixture);
  document.body.append(counterFixture);
  document.body.append(siblingCounterFixture);

  try {
    const snapshot = await snapshotSource(fixture, { resourcePolicy: "error", enableLinks: true });
    const template = document.createElement("template");
    template.innerHTML = snapshot.html;
    const root = template.content.firstElementChild;
    const before = root?.querySelector("[data-html2realpdf-pseudo='before']");
    const after = root?.querySelector("[data-html2realpdf-pseudo='after']");
    if (root?.style.width !== "220px") throw new Error(`computed calc/var width was ${root?.style.width || "missing"}`);
    if (root?.style.color !== "rgb(14, 116, 144)") throw new Error("computed custom-property color was not canonicalized");
    if (before?.textContent !== "Prefix A17 →") throw new Error(`::before content was not materialized: ${before?.textContent}`);
    if (after?.textContent !== " suffix") throw new Error("::after content was not materialized");
    if ((before instanceof HTMLElement ? before.style.fontWeight : "") !== "700") throw new Error("::before computed style was not captured");

    const counterSnapshot = await snapshotSource(counterFixture, { resourcePolicy: "error" });
    const counterTemplate = document.createElement("template");
    counterTemplate.innerHTML = counterSnapshot.html;
    const snapshottedListItem = counterTemplate.content.querySelector("li");
    if (snapshottedListItem?.style.display !== "list-item" || !snapshottedListItem.style.listStyleType) {
      throw new Error("list-item display or computed marker style was not preserved");
    }
    const beforeCounters = [...counterTemplate.content.querySelectorAll("[data-html2realpdf-pseudo='before']")].map((node) => node.textContent);
    const afterCounters = [...counterTemplate.content.querySelectorAll("[data-html2realpdf-pseudo='after']")].map((node) => node.textContent);
    if (beforeCounters.join("|") !== "1. |1.1. |1.2. |2. ") throw new Error(`nested counters were not materialized: ${beforeCounters.join("|")}`);
    if (afterCounters.join("|") !== " [I]| [II]| [I]| [II]") throw new Error(`counter styles were not materialized: ${afterCounters.join("|")}`);

    const secondItem = counterFixture.children[1];
    if (!secondItem) throw new Error("counter fixture lost its second item");
    const subtreeSnapshot = await snapshotSource(secondItem, { resourcePolicy: "error" });
    const subtreeTemplate = document.createElement("template");
    subtreeTemplate.innerHTML = subtreeSnapshot.html;
    if (subtreeTemplate.content.querySelector("[data-html2realpdf-pseudo='before']")?.textContent !== "2. ") {
      throw new Error("Element/ref snapshot did not retain counter state from preceding siblings");
    }

    const siblingSnapshot = await snapshotSource(siblingCounterFixture, { resourcePolicy: "error" });
    const siblingTemplate = document.createElement("template");
    siblingTemplate.innerHTML = siblingSnapshot.html;
    const siblingCounters = [...siblingTemplate.content.querySelectorAll("[data-html2realpdf-pseudo='before']")].map((node) => node.textContent);
    if (siblingCounters.join("|") !== "4. |5. |11. |9. ") {
      throw new Error(`sibling counter scope or operation order was wrong: ${siblingCounters.join("|")}`);
    }
  } finally {
    fixture.remove();
    counterFixture.remove();
    siblingCounterFixture.remove();
    style.remove();
  }
}

async function verifyRequestedMediaAndViewport() {
  const { buildId, distUrl } = await getPackageBuild();
  const { snapshotSource } = await import(new URL(`${buildId}/snapshot.js`, distUrl).href);
  const source = `
    <style>
      .media-probe { color: rgb(10, 20, 30); width: 100px; transition: width 30s linear; }
      @media print { .media-probe { color: rgb(200, 10, 20); } }
      @media screen { .media-probe { color: rgb(10, 20, 30); } }
      @media (min-width: 900px) { .media-probe { width: 321px; } }
    </style>
    <div class="media-probe">media probe</div>
  `;

  const print = await snapshotSource(source, {
    resourcePolicy: "error",
    mediaType: "print",
    viewport: { width: 1000, height: 700 },
  });
  const screen = await snapshotSource(source, {
    resourcePolicy: "error",
    mediaType: "screen",
    viewport: { width: 800, height: 700 },
  });
  const printTemplate = document.createElement("template");
  const screenTemplate = document.createElement("template");
  printTemplate.innerHTML = print.html;
  screenTemplate.innerHTML = screen.html;
  const printProbe = printTemplate.content.querySelector(".media-probe");
  const screenProbe = screenTemplate.content.querySelector(".media-probe");
  if (printProbe?.style.color !== "rgb(200, 10, 20)") throw new Error(`print media was not selected: ${printProbe?.style.color}`);
  if (screenProbe?.style.color !== "rgb(10, 20, 30)") throw new Error(`screen media was not selected: ${screenProbe?.style.color}`);
  if (printProbe?.style.width !== "321px") throw new Error(`1000px viewport did not activate min-width query: ${printProbe?.style.width}`);
  if (screenProbe?.style.width !== "100px") throw new Error(`800px viewport unexpectedly activated min-width query: ${screenProbe?.style.width}`);
  if (printProbe?.style.transition) throw new Error("transition leaked into the immutable computed snapshot");

  const style = document.createElement("style");
  style.textContent = `
    .media-ancestor .dom-media-probe { color: rgb(20, 30, 40); width: 100px; }
    @media print { .media-ancestor .dom-media-probe { color: rgb(180, 20, 40); } }
    @media (min-width: 900px) { .media-ancestor .dom-media-probe { width: 345px; } }
  `;
  const ancestor = document.createElement("section");
  ancestor.className = "media-ancestor";
  ancestor.innerHTML = '<div class="dom-media-probe"><input value="initial"></div>';
  const liveInput = ancestor.querySelector("input");
  liveInput.value = "live environment value";
  document.head.append(style);
  document.body.append(ancestor);
  try {
    const domSnapshot = await snapshotSource(ancestor.querySelector(".dom-media-probe"), {
      resourcePolicy: "error",
      mediaType: "print",
      viewport: { width: 1000, height: 700 },
    });
    const domTemplate = document.createElement("template");
    domTemplate.innerHTML = domSnapshot.html;
    const domProbe = domTemplate.content.firstElementChild;
    if (domProbe?.style.color !== "rgb(180, 20, 40)" || domProbe?.style.width !== "345px") {
      throw new Error(`Element/ref environment was not deterministic: ${domProbe?.getAttribute("style")}`);
    }
    if (!domProbe?.textContent?.includes("live environment value")) throw new Error("Element/ref live control state was lost in isolated media snapshot");
  } finally {
    ancestor.remove();
    style.remove();
  }
}

async function verifyShadowDomOptIn() {
  const { buildId, distUrl } = await getPackageBuild();
  const { snapshotSource } = await import(new URL(`${buildId}/snapshot.js`, distUrl).href);
  const host = document.createElement("section");
  host.innerHTML = '<span slot="content">slotted value</span>';
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      .shadow-card { color: rgb(12, 74, 110); font-weight: 700; }
      @media (min-width: 900px) { .shadow-card { width: 222px; } }
    </style>
    <div class="shadow-card">shadow content: <slot name="content"></slot></div>
  `;
  document.body.append(host);

  try {
    const omitted = await snapshotSource(host, { resourcePolicy: "error", includeShadowDom: false });
    const included = await snapshotSource(host, { resourcePolicy: "error", includeShadowDom: true, viewport: { width: 1000, height: 700 } });
    if (omitted.html.includes("shadow content")) throw new Error("Shadow DOM was included without opt-in");
    const template = document.createElement("template");
    template.innerHTML = included.html;
    const root = template.content.firstElementChild;
    const card = root?.querySelector(".shadow-card");
    if (root?.getAttribute("data-html2realpdf-shadow-host") !== "open") throw new Error("Shadow host marker is missing");
    if (!card?.textContent?.includes("shadow content: slotted value")) throw new Error("composed Shadow DOM content was not flattened");
    if (card.style.color !== "rgb(12, 74, 110)") throw new Error("Shadow DOM computed style was not materialized");
    if (card.style.width !== "222px") throw new Error(`Shadow DOM did not use the requested isolated viewport: ${card.getAttribute("style")}`);
  } finally {
    host.remove();
  }
}

async function verifyControlledStylesheetResources() {
  const { buildId, distUrl } = await getPackageBuild();
  const { snapshotSource } = await import(new URL(`${buildId}/snapshot.js`, distUrl).href);
  const requests = [];
  const snapshot = await snapshotSource(`
    <link rel="stylesheet" href="/assets/report.css">
    <div class="resolved-sheet">resolved stylesheet</div>
  `, {
    baseUrl: "https://fixtures.example.test/reports/",
    resourcePolicy: "error",
    resourceResolver(request) {
      requests.push({ kind: request.kind, url: request.url.href });
      return ".resolved-sheet { color: rgb(8, 145, 178); width: 234px; }";
    },
  });
  const template = document.createElement("template");
  template.innerHTML = snapshot.html;
  const target = template.content.querySelector(".resolved-sheet");
  if (requests.length !== 1 || requests[0].kind !== "stylesheet") throw new Error("stylesheet did not pass through resourceResolver");
  if (requests[0].url !== "https://fixtures.example.test/assets/report.css") throw new Error(`stylesheet base URL was wrong: ${requests[0].url}`);
  if (target?.style.color !== "rgb(8, 145, 178)" || target?.style.width !== "234px") {
    throw new Error("resolved stylesheet did not participate in computed style");
  }

  const omitted = await snapshotSource('<link rel="stylesheet" href="/missing.css"><p>safe</p>', {
    baseUrl: "https://fixtures.example.test/",
    resourcePolicy: "omit",
  });
  if (!omitted.diagnostics.some((diagnostic) => diagnostic.code === "RESOURCE_OMITTED")) throw new Error("omitted stylesheet diagnostic is missing");
  if (omitted.html.includes("missing.css")) throw new Error("omitted stylesheet survived the inert snapshot");
}

async function verifyInertHtmlStringComputedSnapshot() {
  const { buildId, distUrl } = await getPackageBuild();
  const { snapshotSource } = await import(new URL(`${buildId}/snapshot.js`, distUrl).href);
  const snapshot = await snapshotSource(`
    <style>
      body { --page-width: 320px; }
      .string-card { width: calc(var(--page-width) - 32px); color: rgb(124, 58, 237); }
      .auto-card { width: auto; }
      .string-card::before { content: "String " attr(data-code) ": "; font-weight: 700; }
    </style>
    <div class="string-card" data-code="S1">safe body</div>
    <div class="auto-card">auto body</div>
    <script>window.__html2realpdfScriptExecuted = true</script>
  `, { resourcePolicy: "error", enableLinks: true });
  const template = document.createElement("template");
  template.innerHTML = snapshot.html;
  const card = template.content.querySelector(".string-card");
  const autoCard = template.content.querySelector(".auto-card");
  const before = card?.querySelector("[data-html2realpdf-pseudo='before']");
  if ((card instanceof HTMLElement ? card.style.width : "") !== "288px") throw new Error(`HTML string computed width was ${card instanceof HTMLElement ? card.style.width : "missing"}`);
  if (autoCard instanceof HTMLElement && autoCard.style.width !== "") throw new Error(`HTML string width:auto froze to ${autoCard.style.width}`);
  if (before?.textContent !== "String S1: ") throw new Error(`HTML string ::before was not materialized: ${before?.textContent}`);
  if (template.content.querySelector("script")) throw new Error("active script survived the inert snapshot");
  if (Reflect.get(window, "__html2realpdfScriptExecuted")) throw new Error("HTML string script executed during snapshot");
}

async function verifyPdfLinkProtocolSafety() {
  const { buildId, distUrl } = await getPackageBuild();
  const { snapshotSource } = await import(new URL(`${buildId}/snapshot.js`, distUrl).href);
  const source = `
    <a data-link="relative" href="/reports/weekly">Relative report</a>
    <a data-link="https" href="https://safe.example/report">HTTPS report</a>
    <a data-link="mailto" href="mailto:owner@example.com">Email owner</a>
    <a data-link="mailto-query" href="mailto:?subject=Report">Email report</a>
    <a data-link="idn" href="https://例え.テスト/路径">International report</a>
    <a data-link="underscore" href="https://foo_bar.example/report">Invalid host</a>
    <a data-link="javascript" href="javascript:alert('unsafe')">Script link</a>
    <a data-link="data" href="data:text/html,unsafe">Data link</a>
    <a data-link="file" href="file:///etc/passwd">File link</a>
    <a data-link="invalid" href="http://[invalid">Invalid link</a>
  `;
  const snapshot = await snapshotSource(source, {
    baseUrl: "https://app.example.test/",
    resourcePolicy: "error",
    enableLinks: true,
  });
  const template = document.createElement("template");
  template.innerHTML = snapshot.html;
  for (const name of ["relative", "https", "mailto", "mailto-query", "idn"]) {
    const anchor = template.content.querySelector(`[data-link="${name}"]`);
    if (!anchor?.hasAttribute("href")) {
      throw new Error(`${name} PDF link was removed`);
    }
  }
  if (template.content.querySelector('[data-link="relative"]')?.getAttribute("href") !== "https://app.example.test/reports/weekly") {
    throw new Error("relative PDF link was not resolved to an absolute URL");
  }
  if (template.content.querySelector('[data-link="idn"]')?.getAttribute("href") !== "https://xn--r8jz45g.xn--zckzah/%E8%B7%AF%E5%BE%84") {
    throw new Error("international PDF link was not canonicalized");
  }
  for (const name of ["javascript", "data", "file", "invalid", "underscore"]) {
    if (template.content.querySelector(`[data-link="${name}"]`)?.hasAttribute("href")) {
      throw new Error(`${name} PDF link survived protocol filtering`);
    }
  }

  const disabled = await snapshotSource(source, {
    baseUrl: "https://app.example.test/",
    resourcePolicy: "error",
    enableLinks: false,
  });
  const disabledTemplate = document.createElement("template");
  disabledTemplate.innerHTML = disabled.html;
  if (disabledTemplate.content.querySelector("a[href]")) throw new Error("enableLinks:false retained a PDF link");

  const unsafeRoot = document.createElement("a");
  unsafeRoot.href = "javascript:alert('unsafe-root')";
  unsafeRoot.textContent = "Unsafe root";
  document.body.append(unsafeRoot);
  try {
    const rootSnapshot = await snapshotSource(unsafeRoot, { resourcePolicy: "error", enableLinks: true });
    const rootTemplate = document.createElement("template");
    rootTemplate.innerHTML = rootSnapshot.html;
    if (rootTemplate.content.querySelector("a")?.hasAttribute("href")) throw new Error("root anchor bypassed protocol filtering");
  } finally {
    unsafeRoot.remove();
  }

  const renderer = await getPackageRenderer();
  const pdf = await renderer.render(source, {
    baseUrl: "https://app.example.test/",
    cssProfile: "strict",
    enableLinks: true,
  });
  try {
    const serialized = decoder.decode(pdf.toUint8Array());
    if (!serialized.includes("https://safe.example/report")) throw new Error("safe HTTPS annotation is missing from the PDF");
    for (const unsafe of ["javascript:alert", "data:text/html", "file:///etc/passwd"]) {
      if (serialized.includes(unsafe)) throw new Error(`${unsafe} survived in a PDF annotation`);
    }
  } finally {
    pdf.dispose();
  }
}

async function verifySelectorPageBreak() {
  const renderer = await getPackageRenderer();
  const pdf = await renderer.render("<main><p>First page</p><p id='second'>Second page</p></main>", {
    page: { format: "a4", margin: 36, unit: "pt" },
    pageBreak: { before: "#second" },
  });
  try {
    if (pdf.pageCount !== 2) throw new Error(`selector page break produced ${pdf.pageCount} pages instead of 2`);
  } finally {
    pdf.dispose();
  }
}

async function verifyWebTypographyProfile() {
  const renderer = await getPackageRenderer();
  const pdf = await renderer.render("<p>office مرحبا שלום</p>", {
    cssProfile: "web",
    page: { format: "a4", margin: 36, unit: "pt" },
  });
  try {
    const source = decoder.decode(pdf.toUint8Array());
    if (!/<\w{4}> <006600660069>/.test(source)) throw new Error("OpenType ffi ligature cluster is missing from ToUnicode");
    if (!source.includes("HREALP+NotoSansArabic-Regular")) throw new Error("Arabic fallback was not embedded");
    if (!source.includes("HREALP+NotoSansHebrew-Regular")) throw new Error("Hebrew fallback was not embedded");
  } finally {
    pdf.dispose();
  }
}

async function verifyWebFloatSnapshotAndRender() {
  const { buildId, distUrl } = await getPackageBuild();
  const { snapshotSource } = await import(new URL(`${buildId}/snapshot.js`, distUrl).href);
  const source = `
    <section style="width:320px">
      <div class="left" style="float:left;width:80px;height:60px">left</div>
      <div class="right" style="float:right;width:60px;height:40px">right</div>
      <p style="margin:0">flow</p>
      <p class="clear" style="clear:both">clear</p>
    </section>
  `;
  const snapshot = await snapshotSource(source, { resourcePolicy: "error", cssProfile: "web" });
  const template = document.createElement("template");
  template.innerHTML = snapshot.html;
  if (template.content.querySelector(".left")?.style.cssFloat !== "left") throw new Error("left float was not materialized");
  if (template.content.querySelector(".right")?.style.cssFloat !== "right") throw new Error("right float was not materialized");
  if (template.content.querySelector(".clear")?.style.clear !== "both") throw new Error("clear:both was not materialized");

  const renderer = await getPackageRenderer();
  const pdf = await renderer.render(source, {
    cssProfile: "web",
    page: { format: "a4", margin: 36, unit: "pt" },
  });
  try {
    const bytes = pdf.toUint8Array();
    const pdfSource = decoder.decode(bytes);
    if (!pdfSource.startsWith("%PDF-1.7")) throw new Error("float fixture did not produce a PDF");
    if (pdfSource.includes("/Subtype /Image")) throw new Error("float fixture was rasterized");
  } finally {
    pdf.dispose();
  }
}

tokenizeButton.addEventListener("click", async () => {
  output.textContent = "";

  try {
    const instance = await getWasmInstance();
    const tokenCount = tokenizeHtml(instance, htmlHard);

    console.log("html_hard input:", htmlHard);
    console.log("wasm exports:", Object.keys(instance.exports));
    console.log("token count:", tokenCount);

    showOutput("tokenize", `Token count: ${tokenCount}`);
  } catch (error) {
    console.error("WASM tokenize failed:", error);
    output.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
});

domTreeButton.addEventListener("click", async () => {
  output.textContent = "";

  try {
    const instance = await getWasmInstance();
    const domTree = generateDomTree(instance, htmlWithStyles);

    console.log("html_with_styles input:", htmlWithStyles);
    console.log("wasm exports:", Object.keys(instance.exports));
    console.log("DOM tree:\n", domTree);

    showOutput("DOM tree", domTree);
  } catch (error) {
    console.error("WASM DOM tree generation failed:", error);
    output.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
});

boxTreeButton.addEventListener("click", async () => {
  output.textContent = "";

  try {
    const instance = await getWasmInstance();
    const boxTree = generateBoxTree(instance, htmlWithStyles);

    console.log("html_with_styles input:", htmlWithStyles);
    console.log("Box Tree:\n", boxTree);

    showOutput("Box Tree", boxTree);
  } catch (error) {
    console.error("WASM Box Tree generation failed:", error);
    output.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
});

cascadeTreeButton.addEventListener("click", async () => {
  output.textContent = "";

  try {
    const instance = await getWasmInstance();
    const cascadeTree = generateCascadeTree(instance, htmlWithStyles);

    console.log("html_with_styles input:", htmlWithStyles);
    console.log("Cascade Tree:\n", cascadeTree);

    showOutput("Cascade Tree", cascadeTree);
  } catch (error) {
    console.error("WASM Cascade Tree generation failed:", error);
    output.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
});

boxInvoiceButton.addEventListener("click", async () => {
  output.textContent = "";

  try {
    const instance = await getWasmInstance();
    const boxTree = generateBoxTree(instance, htmlInvoiceTable);

    console.log("Invoice table input:", htmlInvoiceTable);
    console.log("Box Tree:\n", boxTree);

    showOutput("Box Tree — invoice table", boxTree);
  } catch (error) {
    console.error("WASM Box Tree generation failed:", error);
    output.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
});

boxAnonRowButton.addEventListener("click", async () => {
  output.textContent = "";

  try {
    const instance = await getWasmInstance();
    const boxTree = generateBoxTree(instance, htmlAnonRow);

    console.log("Anonymous row input:", htmlAnonRow);
    console.log("Box Tree:\n", boxTree);

    showOutput("Box Tree — anonymous table-row", boxTree);
  } catch (error) {
    console.error("WASM Box Tree generation failed:", error);
    output.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
});

boxInlineBlockButton.addEventListener("click", async () => {
  output.textContent = "";

  try {
    const instance = await getWasmInstance();
    const boxTree = generateBoxTree(instance, htmlInlineBlock);

    console.log("Inline-block input:", htmlInlineBlock);
    console.log("Box Tree:\n", boxTree);

    showOutput("Box Tree — inline-block cards", boxTree);
  } catch (error) {
    console.error("WASM Box Tree generation failed:", error);
    output.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
});

cascadeInvoiceButton.addEventListener("click", async () => {
  output.textContent = "";

  try {
    const instance = await getWasmInstance();
    const cascadeTree = generateCascadeTree(instance, htmlInvoiceTable);

    console.log("Cascade invoice input:", htmlInvoiceTable);
    console.log("Cascade Tree:\n", cascadeTree);

    showOutput("Cascade Tree — invoice", cascadeTree);
  } catch (error) {
    console.error("WASM Cascade Tree generation failed:", error);
    output.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
});

generatePdfButton.addEventListener("click", async () => {
  pdfStatus.textContent = "Generating PDF...";
  try {
    generatedPdf = undefined;
    const pdf = await ensureGeneratedPdf();
    await selectRawPdf(pdf, "html2realpdf-smoke-invoice.pdf", "Smoke invoice");
    showOutput("PDF", `Header: ${decoder.decode(pdf.bytes.subarray(0, 8))}\nPages: ${pdf.pageCount}\nBytes: ${pdf.bytes.length}`);
  } catch (error) {
    pdfStatus.textContent = `PDF generation failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

generateComplexInvoiceButton.addEventListener("click", async () => {
  pdfStatus.textContent = "Generating colored invoice...";
  try {
    const pdf = await renderComplexInvoice();
    selectPdfDocument(pdf, "northstar-invoice.pdf", "Colored invoice");
  } catch (error) {
    pdfStatus.textContent = `Invoice generation failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

generateReportButton.addEventListener("click", async () => {
  pdfStatus.textContent = "Generating analytics report...";
  try {
    const pdf = await renderAnalyticsReport();
    selectPdfDocument(pdf, "northstar-analytics-report.pdf", "Analytics report");
  } catch (error) {
    pdfStatus.textContent = `Report generation failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

generateRoundedReportButton.addEventListener("click", async () => {
  pdfStatus.textContent = "Generating rounded operations report...";
  try {
    const pdf = await renderRoundedOperationsReport();
    selectPdfDocument(pdf, "northstar-rounded-operations.pdf", "Rounded operations report");
  } catch (error) {
    pdfStatus.textContent = `Rounded report generation failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

generatePresentationButton.addEventListener("click", async () => {
  pdfStatus.textContent = "Generating landscape presentation deck...";
  try {
    const pdf = await renderPresentationDeck();
    selectPdfDocument(pdf, "northstar-strategy-deck.pdf", "Presentation deck");
  } catch (error) {
    pdfStatus.textContent = `Presentation generation failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

previewPdfButton.addEventListener("click", async () => {
  try {
    if (!selectedPdf) {
      const rawPdf = await ensureGeneratedPdf();
      await selectRawPdf(rawPdf, "html2realpdf-smoke-invoice.pdf", "Smoke invoice");
    }
    await renderPdfPreview(selectedPdf, `${selectedPdfFilename} integrated preview`);
    pdfStatus.textContent = `${selectedPdfFilename} is rendered inside the page at ${Math.round(activePreview.currentScale * 100)}% zoom.`;
  } catch (error) {
    pdfStatus.textContent = `PDF preview failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

previewToolbarButton.addEventListener("click", async () => {
  const pdf = previewPdfDocument;
  if (!pdf) return;
  const previousValue = showPreviewToolbar;
  showPreviewToolbar = !showPreviewToolbar;
  previewToolbarButton.disabled = true;
  try {
    await renderPdfPreview(pdf, previewAriaLabel);
    pdfStatus.textContent = `Preview toolbar ${showPreviewToolbar ? "shown" : "hidden"}.`;
  } catch (error) {
    showPreviewToolbar = previousValue;
    updatePreviewToolbarButton();
    pdfStatus.textContent = `Preview toolbar update failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

previewPaddingInput.addEventListener("change", async () => {
  const value = previewPaddingInput.valueAsNumber;
  previewPadding = Number.isFinite(value) ? Math.max(value, 0) : undefined;
  if (previewPadding !== undefined) previewPaddingInput.value = String(previewPadding);
  const pdf = previewPdfDocument;
  if (!pdf) return;
  previewPaddingInput.disabled = true;
  try {
    await renderPdfPreview(pdf, previewAriaLabel);
    pdfStatus.textContent = `Preview padding ${previewPadding === undefined ? "reset to responsive default" : `set to ${previewPadding}px`}.`;
  } catch (error) {
    pdfStatus.textContent = `Preview padding update failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    previewPaddingInput.disabled = false;
  }
});

downloadPdfButton.addEventListener("click", async () => {
  try {
    if (!selectedPdf) {
      const rawPdf = await ensureGeneratedPdf();
      await selectRawPdf(rawPdf, "html2realpdf-smoke-invoice.pdf", "Smoke invoice");
    }
    selectedPdf.download(selectedPdfFilename);
    pdfStatus.textContent = `Download triggered for ${selectedPdfFilename}.`;
  } catch (error) {
    pdfStatus.textContent = `PDF download failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

benchmarkDocsButton.addEventListener("click", () => {
  runPdfBenchmark().catch((error) => {
    document.documentElement.dataset.benchmarkStatus = "failed";
    benchmarkStatus.textContent = `Benchmark failed: ${error instanceof Error ? error.message : String(error)}`;
    benchmarkDocsButton.disabled = false;
    benchmarkDocument.disabled = false;
  });
});

window.addEventListener("pagehide", () => {
  disposeActivePreview();
  disposeBenchmarkArtifacts();
  selectedPdf?.dispose();
  packagePdf?.dispose();
  void packageRendererPromise?.then((renderer) => renderer.dispose());
});

packageRenderButton.addEventListener("click", () => {
  renderWithPackageApi().catch((error) => {
    packageStatus.textContent = `Package API render failed: ${error instanceof Error ? error.message : String(error)}`;
  });
});

packagePreviewButton.addEventListener("click", async () => {
  try {
    if (!packagePdf) await renderWithPackageApi();
    await renderPdfPreview(packagePdf, "DOM package PDF integrated preview");
    packageStatus.textContent = `Package PDF rendered as ${packagePdf.pageCount} in-page canvas page(s).`;
  } catch (error) {
    packageStatus.textContent = `Package preview failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});

// ── Image export ──────────────────────────────────────────────────

const imageFixtureSelect = document.querySelector("#image-fixture");
const imageQualityInput = document.querySelector("#image-quality");
const imageQualityValue = document.querySelector("#image-quality-value");
const imageScaleSelect = document.querySelector("#image-scale");
const imageRenderButton = document.querySelector("#image-render");
const imageDownloadButton = document.querySelector("#image-download");
const imageStatus = document.querySelector("#image-status");
const imageOutput = document.querySelector("#image-output");
let renderedImage;

/** CSS content widths matching the fixtures' A4 PDF page boxes. */
const imageFixtures = {
  invoice: { label: "Colored invoice", source: () => complexInvoiceHtml, width: 698 },
  analytics: { label: "Analytics report", source: () => analyticsReportHtml, width: 698, options: { fallback: "error" } },
  operations: { label: "Rounded tables", source: () => roundedOperationsReportHtml, width: 698 },
  presentation: { label: "Presentation deck", source: () => presentationDeckHtml, width: 1059 },
  dom: { label: "DOM source element", source: () => document.querySelector("#package-source") },
};

function clearRenderedImage() {
  renderedImage?.dispose();
  renderedImage = undefined;
  imageOutput.replaceChildren();
  imageDownloadButton.disabled = true;
}

async function renderSelectedImage() {
  const fixture = imageFixtures[imageFixtureSelect.value];
  const quality = Number(imageQualityInput.value);
  const scale = Number(imageScaleSelect.value);
  clearRenderedImage();
  imageRenderButton.disabled = true;
  imageStatus.textContent = `Rendering ${fixture.label} to JPEG...`;
  try {
    const renderer = await getPackageRenderer();
    const timed = await measure(() => renderer.renderImage(fixture.source(), {
      quality,
      scale,
      ...(fixture.width ? { width: fixture.width } : {}),
      ...fixture.options,
    }));
    renderedImage = timed.value;
    const image = document.createElement("img");
    image.src = renderedImage.createObjectURL();
    image.alt = `${fixture.label} rendered as JPEG`;
    image.width = renderedImage.width / scale;
    image.dataset.width = String(renderedImage.width);
    image.dataset.height = String(renderedImage.height);
    imageOutput.replaceChildren(image);
    imageDownloadButton.disabled = false;
    const notes = renderedImage.diagnostics.length > 0 ? ` · ${renderedImage.diagnostics.length} diagnostic(s)` : "";
    imageStatus.textContent = `${fixture.label}: ${renderedImage.width}×${renderedImage.height} px, ${formatBytes(renderedImage.toUint8Array().length)}, ${timed.durationMs.toFixed(1)} ms at ${Math.round(quality * 100)}% quality${notes}.`;
  } catch (error) {
    imageStatus.textContent = `Image render failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    imageRenderButton.disabled = false;
  }
}

imageQualityInput.addEventListener("input", () => {
  imageQualityValue.textContent = `${Math.round(Number(imageQualityInput.value) * 100)}%`;
});
imageRenderButton.addEventListener("click", () => void renderSelectedImage());
imageDownloadButton.addEventListener("click", () => {
  renderedImage?.download(`${imageFixtureSelect.value}-q${Math.round(Number(imageQualityInput.value) * 100)}.jpg`);
});
window.addEventListener("pagehide", () => renderedImage?.dispose());

// ── Snapshot test runner ──────────────────────────────────────────

const runWasmTestsButton = document.querySelector("#run-wasm-tests");
const testResults = document.querySelector("#test-results");

const testCases = [
  { name: "tokenize_htmlHard", html: htmlHard, pipeline: "tokenize" },
  { name: "dom_htmlWithStyles", html: htmlWithStyles, pipeline: "dom" },
  { name: "box_htmlWithStyles", html: htmlWithStyles, pipeline: "box" },
  { name: "cascade_htmlWithStyles", html: htmlWithStyles, pipeline: "cascade" },
  { name: "box_htmlInvoiceTable", html: htmlInvoiceTable, pipeline: "box" },
  { name: "cascade_htmlInvoiceTable", html: htmlInvoiceTable, pipeline: "cascade" },
  { name: "box_htmlAnonRow", html: htmlAnonRow, pipeline: "box" },
  { name: "box_htmlInlineBlock", html: htmlInlineBlock, pipeline: "box" },
];

function verifyPdf(instance) {
  const result = generatePdf(instance, htmlInvoiceTable);
  const text = decoder.decode(result.bytes);
  if (!text.startsWith("%PDF-1.7")) throw new Error("missing PDF 1.7 header");
  if (!text.includes("xref") || !text.endsWith("%%EOF\n")) throw new Error("missing PDF xref or trailer");
  if (text.includes("/Subtype /Image")) throw new Error("document was unexpectedly flattened into an image");
  if (result.pageCount < 1) throw new Error("invalid PDF page count");
  return result;
}

function verifyComplexDocument(pdf, expectedPages, options = {}) {
  const bytes = pdf.toUint8Array();
  const text = decoder.decode(bytes);
  if (!text.startsWith("%PDF-1.7")) throw new Error("missing PDF 1.7 header");
  if (pdf.pageCount !== expectedPages) throw new Error(`expected ${expectedPages} pages, received ${pdf.pageCount}`);
  if (bytes.length < (options.minimumBytes ?? 100_000)) throw new Error(`complex fixture is unexpectedly small at ${bytes.length} bytes`);
  if (options.minimumImages && (text.match(/\/Subtype \/Image/g) ?? []).length < options.minimumImages) {
    throw new Error("report chart images were not embedded");
  }
  if (options.forbidImages && text.includes("/Subtype /Image")) {
    throw new Error("report charts were unexpectedly rasterized");
  }
  if (options.minimumForms && (text.match(/\/Subtype \/Form/g) ?? []).length < options.minimumForms) {
    throw new Error("report charts were not preserved as native PDF Forms");
  }
  return bytes.length;
}

async function verifyEmbeddedPreview(pdf) {
  if (!navigationTestPdf) throw new Error("multi-page preview fixture was not generated");
  showPreviewToolbar = true;
  previewPadding = undefined;
  previewPaddingInput.value = "";
  await renderPdfPreview(navigationTestPdf, "Automated integrated PDF preview");
  const host = pdfPreview.querySelector("[data-html2realpdf-preview]");
  const shadow = host?.shadowRoot;
  if (!shadow) throw new Error("preview did not create an integrated shadow-DOM viewer");
  if (pdfPreview.querySelector("iframe,object,embed")) throw new Error("preview delegated to the browser PDF plugin");
  const canvases = [...shadow.querySelectorAll("canvas")];
  if (canvases.length !== navigationTestPdf.pageCount) {
    throw new Error(`preview rendered ${canvases.length} canvases for ${navigationTestPdf.pageCount} pages`);
  }
  if (canvases.some((canvas) => canvas.width === 0 || canvas.height === 0)) throw new Error("preview contains an empty page canvas");
  const toolbar = shadow.querySelector(".toolbar");
  if (!(toolbar instanceof HTMLElement) || toolbar.hidden) throw new Error("preview toolbar is not visible by default");
  const navigation = shadow.querySelector(".navigation");
  const zoomControls = shadow.querySelector(".controls");
  if (!(navigation instanceof HTMLElement) || !(zoomControls instanceof HTMLElement) || navigation.parentElement !== toolbar || zoomControls.parentElement !== toolbar) {
    throw new Error("preview navigation and zoom controls are not distinct toolbar groups");
  }
  const summary = shadow.querySelector(".summary");
  if (summary?.textContent !== `Page 1 of ${navigationTestPdf.pageCount}`) throw new Error("preview did not show the initial page counter");
  const pages = shadow.querySelector(".pages");
  if (!(pages instanceof HTMLElement) || getComputedStyle(pages).paddingLeft !== "28px") throw new Error("preview did not retain its default padding");
  if (!shadow.querySelector('button[aria-label="Zoom in"]')) throw new Error("preview zoom controls are missing");
  const previousButton = shadow.querySelector('button[aria-label="Previous page"]');
  const nextButton = shadow.querySelector('button[aria-label="Next page"]');
  if (!(previousButton instanceof HTMLButtonElement) || !(nextButton instanceof HTMLButtonElement)) {
    throw new Error("preview page navigation controls are missing or are not native buttons");
  }
  if (previousButton.type !== "button" || nextButton.type !== "button") throw new Error("preview navigation buttons can submit a host form");
  if (!previousButton.disabled || nextButton.disabled) throw new Error("preview initial navigation limits are incorrect");
  for (const button of [previousButton, nextButton]) {
    const rect = button.getBoundingClientRect();
    const icon = button.querySelector("svg");
    if (rect.width !== 44 || rect.height !== 44) throw new Error("preview navigation targets are not 44 by 44 CSS pixels");
    if (icon?.getAttribute("aria-hidden") !== "true" || icon.getAttribute("focusable") !== "false") {
      throw new Error("preview navigation SVGs are not decorative");
    }
  }
  nextButton.focus({ preventScroll: true });
  if (shadow.activeElement !== nextButton) throw new Error("preview navigation button cannot receive focus");
  const initialChanges = window.__html2realpdfPreviewPageChanges;
  if (initialChanges.length !== 1 || initialChanges[0].currentPage !== 1 || initialChanges[0].totalPages !== navigationTestPdf.pageCount) {
    throw new Error("preview did not emit exactly one initial page change");
  }
  if (!window.__html2realpdfPreviewProgressMessages.includes(`Rendering page ${navigationTestPdf.pageCount} of ${navigationTestPdf.pageCount}`)) {
    throw new Error("preview rendering progress was not retained before the final page counter");
  }

  const hostScrollTop = window.scrollY;
  nextButton.click();
  await waitForPreviewScrollFrame();
  if (activePreview.currentPage !== 2 || summary.textContent !== `Page 2 of ${navigationTestPdf.pageCount}`) {
    throw new Error("preview toolbar did not navigate to the next page");
  }
  if (window.scrollY !== hostScrollTop) {
    throw new Error(`preview navigation scrolled the host page from ${hostScrollTop} to ${window.scrollY}`);
  }
  if (initialChanges.length !== 2) throw new Error("preview emitted duplicate callbacks for toolbar navigation");

  activePreview.previousPage();
  await waitForPreviewScrollFrame();
  if (activePreview.currentPage !== 1 || !previousButton.disabled) throw new Error("preview API did not navigate to the previous-page limit");
  const firstLimitChanges = initialChanges.length;
  activePreview.previousPage();
  if (activePreview.currentPage !== 1 || initialChanges.length !== firstLimitChanges) throw new Error("previousPage was not a no-op at the first page");

  activePreview.nextPage();
  activePreview.nextPage();
  await waitForPreviewScrollFrame();
  if (activePreview.currentPage !== 3 || initialChanges.length !== firstLimitChanges + 2) {
    throw new Error("consecutive nextPage calls were not deterministic");
  }

  const directNavigationChanges = initialChanges.length;
  activePreview.goToPage(-10);
  if (activePreview.currentPage !== 1) throw new Error("goToPage did not clamp a negative page to the first page");
  activePreview.goToPage(navigationTestPdf.pageCount + 10);
  if (activePreview.currentPage !== navigationTestPdf.pageCount) throw new Error("goToPage did not clamp an oversized page to the last page");
  activePreview.goToPage(2);
  activePreview.goToPage(2);
  if (activePreview.currentPage !== 2 || initialChanges.length !== directNavigationChanges + 3) {
    throw new Error("goToPage navigation or duplicate callback suppression is incorrect");
  }

  pages.scrollTop = pages.scrollHeight;
  await waitForPreviewScrollFrame();
  if (activePreview.currentPage !== navigationTestPdf.pageCount || !nextButton.disabled) {
    throw new Error("manual preview scrolling did not select the last visible page");
  }
  const lastLimitChanges = initialChanges.length;
  activePreview.nextPage();
  if (activePreview.currentPage !== navigationTestPdf.pageCount || initialChanges.length !== lastLimitChanges) {
    throw new Error("nextPage was not a no-op at the final page");
  }

  const pageBeforeZoom = activePreview.currentPage;
  const changesBeforeZoom = initialChanges.length;
  const initialScale = activePreview.currentScale;
  await activePreview.setScale(Math.min(initialScale + 0.25, 3));
  if (activePreview.currentScale <= initialScale) throw new Error("preview zoom API did not increase the scale");
  if (activePreview.currentPage !== pageBeforeZoom || initialChanges.length !== changesBeforeZoom) {
    throw new Error("preview zoom did not preserve the current page");
  }
  await activePreview.fitToWidth();
  if (activePreview.currentPage !== pageBeforeZoom || initialChanges.length !== changesBeforeZoom) {
    throw new Error("fitToWidth did not preserve the current page");
  }

  showPreviewToolbar = false;
  previewPadding = 0;
  previewPaddingInput.value = "0";
  await renderPdfPreview(navigationTestPdf, "Automated integrated PDF preview");
  const hiddenHost = pdfPreview.querySelector("[data-html2realpdf-preview]");
  const hiddenShadow = hiddenHost?.shadowRoot;
  const hiddenToolbar = hiddenShadow?.querySelector(".toolbar");
  if (!(hiddenToolbar instanceof HTMLElement) || !hiddenToolbar.hidden || getComputedStyle(hiddenToolbar).display !== "none") {
    throw new Error("preview toolbar was not hidden by configuration");
  }
  const unpaddedPages = hiddenShadow?.querySelector(".pages");
  if (!(unpaddedPages instanceof HTMLElement) || getComputedStyle(unpaddedPages).paddingLeft !== "0px") {
    throw new Error("preview padding was not applied by configuration");
  }
  const hiddenCanvases = hiddenShadow?.querySelectorAll("canvas").length ?? 0;
  if (hiddenCanvases !== navigationTestPdf.pageCount) throw new Error("toolbar-free preview did not render every page");
  activePreview.nextPage();
  await waitForPreviewScrollFrame();
  if (activePreview.currentPage !== 2 || window.__html2realpdfPreviewPageChanges.length !== 2) {
    throw new Error("toolbar-free preview navigation API is not synchronized");
  }

  showPreviewToolbar = true;
  await renderPdfPreview(pdf, "Automated single-page PDF preview");
  const singleShadow = pdfPreview.querySelector("[data-html2realpdf-preview]")?.shadowRoot;
  const singleSummary = singleShadow?.querySelector(".summary");
  const singlePrevious = singleShadow?.querySelector('button[aria-label="Previous page"]');
  const singleNext = singleShadow?.querySelector('button[aria-label="Next page"]');
  if (singleSummary?.textContent !== "Page 1 of 1") throw new Error("single-page preview counter is incorrect");
  if (!(singlePrevious instanceof HTMLButtonElement) || !(singleNext instanceof HTMLButtonElement) || !singlePrevious.disabled || !singleNext.disabled) {
    throw new Error("single-page preview navigation is not disabled");
  }
  activePreview.previousPage();
  activePreview.nextPage();
  activePreview.goToPage(-1);
  activePreview.goToPage(2);
  if (activePreview.currentPage !== 1 || window.__html2realpdfPreviewPageChanges.length !== 1) {
    throw new Error("single-page navigation was not a callback-free no-op");
  }
  const disposedPreview = activePreview;
  disposedPreview.dispose();
  for (const navigate of [() => disposedPreview.previousPage(), () => disposedPreview.nextPage(), () => disposedPreview.goToPage(1)]) {
    try {
      navigate();
      throw new Error("disposed preview navigation did not throw");
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("disposed")) throw error;
    }
  }

  showPreviewToolbar = false;
  await renderPdfPreview(navigationTestPdf, "Automated integrated PDF preview");
  return hiddenCanvases;
}

function waitForPreviewScrollFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

window.__html2realpdfShowSinglePagePreview = async () => {
  if (!packagePdf) throw new Error("single-page preview fixture was not generated");
  showPreviewToolbar = true;
  await renderPdfPreview(packagePdf, "Automated single-page PDF preview");
};

function runPipeline(instance, html, pipeline) {
  switch (pipeline) {
    case "tokenize":
      return String(tokenizeHtml(instance, html));
    case "dom":
      return generateDomTree(instance, html);
    case "box":
      return generateBoxTree(instance, html);
    case "cascade":
      return generateCascadeTree(instance, html);
  }
}

function showDiff(name, expected, actual) {
  const expLines = expected.split("\n");
  const actLines = actual.split("\n");
  const maxLen = Math.max(expLines.length, actLines.length);
  let diffsShown = 0;
  let text = `\n${name}:\n`;
  for (let i = 0; i < maxLen && diffsShown < 5; i++) {
    const exp = i < expLines.length ? expLines[i] : "(missing)";
    const act = i < actLines.length ? actLines[i] : "(missing)";
    if (exp !== act) {
      text += `  line ${i + 1}:\n    expected: ${exp}\n    actual:   ${act}\n`;
      diffsShown++;
    }
  }
  if (diffsShown === 0 && expLines.length !== actLines.length) {
    text += `  Length mismatch: expected ${expLines.length} lines, got ${actLines.length}\n`;
  }
  return text;
}

async function runWasmTests() {
  document.documentElement.dataset.testStatus = "running";
  testResults.textContent = "Loading snapshots...\n";

  const instance = await getWasmInstance();

  let snapshots;
  try {
    const response = await fetch("./snapshots.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    snapshots = await response.json();
  } catch (err) {
    testResults.textContent = `Failed to load snapshots.json: ${err.message}`;
    document.documentElement.dataset.testStatus = "failed";
    return;
  }

  testResults.textContent = "";
  let passed = 0;
  let failed = 0;
  const failures = [];

  for (const test of testCases) {
    const expected = snapshots[test.name];
    if (expected === undefined) {
      testResults.textContent += `✗ SKIP: ${test.name} — no snapshot\n`;
      continue;
    }

    try {
      const actual = runPipeline(instance, test.html, test.pipeline);
      if (actual === expected) {
        passed++;
        testResults.textContent += `✓ PASS: ${test.name}\n`;
      } else {
        failed++;
        testResults.textContent += `✗ FAIL: ${test.name}\n`;
        failures.push({ name: test.name, expected, actual });
      }
    } catch (err) {
      failed++;
      testResults.textContent += `✗ ERROR: ${test.name} — ${err.message}\n`;
    }
  }

  try {
    const pdf = verifyPdf(instance);
    passed++;
    testResults.textContent += `✓ PASS: real_pdf (${pdf.bytes.length} bytes, ${pdf.pageCount} page(s))\n`;
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: real_pdf — ${err.message}\n`;
  }

  try {
    await verifyDomSnapshotFidelity();
    passed++;
    testResults.textContent += "✓ PASS: dom_snapshot_fidelity\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: dom_snapshot_fidelity — ${err.message}\n`;
  }

  try {
    await verifySelectorPageBreak();
    passed++;
    testResults.textContent += "✓ PASS: selector_page_break (2 pages)\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: selector_page_break — ${err.message}\n`;
  }

  try {
    await verifyWebTypographyProfile();
    passed++;
    testResults.textContent += "✓ PASS: web_opentype_typography\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: web_opentype_typography — ${err.message}\n`;
  }

  try {
    await verifyWebFloatSnapshotAndRender();
    passed++;
    testResults.textContent += "✓ PASS: web_float_snapshot_and_render\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: web_float_snapshot_and_render — ${err.message}\n`;
  }

  try {
    await verifyComputedVariablesAndPseudoElements();
    passed++;
    testResults.textContent += "✓ PASS: computed_variables_and_pseudo_elements\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: computed_variables_and_pseudo_elements — ${err.message}\n`;
  }

  try {
    await verifyInertHtmlStringComputedSnapshot();
    passed++;
    testResults.textContent += "✓ PASS: inert_html_string_computed_snapshot\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: inert_html_string_computed_snapshot — ${err.message}\n`;
  }

  try {
    await verifyPdfLinkProtocolSafety();
    passed++;
    testResults.textContent += "✓ PASS: pdf_link_protocol_safety\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: pdf_link_protocol_safety — ${err.message}\n`;
  }

  try {
    await verifyRequestedMediaAndViewport();
    passed++;
    testResults.textContent += "✓ PASS: requested_media_and_viewport\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: requested_media_and_viewport — ${err.message}\n`;
  }

  try {
    await verifyShadowDomOptIn();
    passed++;
    testResults.textContent += "✓ PASS: shadow_dom_opt_in\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: shadow_dom_opt_in — ${err.message}\n`;
  }

  try {
    await verifyControlledStylesheetResources();
    passed++;
    testResults.textContent += "✓ PASS: controlled_stylesheet_resources\n";
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: controlled_stylesheet_resources — ${err.message}\n`;
  }

  try {
    const pdf = await renderWithPackageApi();
    passed++;
    testResults.textContent += `✓ PASS: npm_package_dom_api (${pdf.toUint8Array().length} bytes, ${pdf.pageCount} page(s))\n`;
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: npm_package_dom_api — ${err.message}\n`;
  }

  try {
    const pdf = await renderComplexInvoice();
    const size = verifyComplexDocument(pdf, 2, { minimumBytes: 100_000 });
    pdf.dispose();
    passed++;
    testResults.textContent += `✓ PASS: complex_colored_invoice (${size} bytes, 2 pages)\n`;
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: complex_colored_invoice — ${err.message}\n`;
  }

  try {
    const pdf = await renderAnalyticsReport();
    const size = verifyComplexDocument(pdf, 3, { minimumBytes: 70_000, forbidImages: true, minimumForms: 2 });
    if (pdf.diagnostics.length !== 0) throw new Error(`analytics report emitted diagnostics: ${JSON.stringify(pdf.diagnostics)}`);
    pdf.dispose();
    passed++;
    testResults.textContent += `✓ PASS: analytics_report_with_charts (${size} bytes, 3 pages)\n`;
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: analytics_report_with_charts — ${err.message}\n`;
  }

  try {
    const pdf = await renderRoundedOperationsReport();
    const size = verifyComplexDocument(pdf, 2, { minimumBytes: 90_000 });
    pdf.dispose();
    passed++;
    testResults.textContent += `✓ PASS: rounded_operations_tables (${size} bytes, 2 pages)\n`;
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: rounded_operations_tables — ${err.message}\n`;
  }

  try {
    const pdf = await renderPresentationDeck();
    const size = verifyComplexDocument(pdf, 4, { minimumBytes: 100_000 });
    const text = decoder.decode(pdf.toUint8Array());
    if (!text.includes("/MediaBox [0 0 841.890 595.276]")) throw new Error("presentation pages are not A4 landscape");
    navigationTestPdf?.dispose();
    navigationTestPdf = pdf;
    passed++;
    testResults.textContent += `✓ PASS: landscape_presentation_deck (${size} bytes, 4 pages)\n`;
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: landscape_presentation_deck — ${err.message}\n`;
  }

  try {
    if (!packagePdf) throw new Error("package PDF was not generated");
    const pageCount = await verifyEmbeddedPreview(packagePdf);
    passed++;
    testResults.textContent += `✓ PASS: embedded_canvas_preview (${pageCount} page canvas(es))\n`;
  } catch (err) {
    failed++;
    testResults.textContent += `✗ ERROR: embedded_canvas_preview — ${err.message}\n`;
  }

  testResults.textContent += `\n${passed} passed, ${failed} failed\n`;
  document.documentElement.dataset.testStatus = failed === 0 ? "passed" : "failed";

  if (failures.length > 0) {
    testResults.textContent += `\n--- Failure details ---`;
    for (const f of failures) {
      testResults.textContent += showDiff(f.name, f.expected, f.actual);
    }
  }
}

runWasmTestsButton.addEventListener("click", () => {
  runWasmTests().catch((err) => {
    testResults.textContent = `Internal error: ${err instanceof Error ? err.message : String(err)}`;
    document.documentElement.dataset.testStatus = "failed";
  });
});
