<div align="center">
  <img src="https://raw.githubusercontent.com/imggion/html2realpdf/main/docs/assets/html2realpdf-logo.webp" alt="html2realpdf logo" width="180">
  <h1>html2realpdf</h1>
  <p><strong>A real PDF, not a screenshot.</strong></p>
  <p>
    <a href="https://www.npmjs.com/package/@imggion/html2realpdf">
      <img src="https://img.shields.io/npm/v/@imggion/html2realpdf.svg?style=flat-square" alt="npm version">
    </a>
    <a href="#compliance">
      <img src="https://img.shields.io/badge/PDF%2FA--3u-d32f2f?style=flat-square&amp;logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0Ij48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjEuNSIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIgZD0iTTE0IDJINXYyMGgxNFY3ek0xNCAydjVoNSIvPjx0ZXh0IHg9IjEyIiB5PSIxNyIgZmlsbD0id2hpdGUiIGZvbnQtZmFtaWx5PSJBcmlhbCxzYW5zLXNlcmlmIiBmb250LXNpemU9IjciIGZvbnQtd2VpZ2h0PSJib2xkIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5QREY8L3RleHQ%2BPC9zdmc%2B" alt="PDF/A-3u">
    </a>
    <a href="#compliance">
      <img src="https://img.shields.io/badge/PDF%2FA--3b-d32f2f?style=flat-square&amp;logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0Ij48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjEuNSIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIgZD0iTTE0IDJINXYyMGgxNFY3ek0xNCAydjVoNSIvPjx0ZXh0IHg9IjEyIiB5PSIxNyIgZmlsbD0id2hpdGUiIGZvbnQtZmFtaWx5PSJBcmlhbCxzYW5zLXNlcmlmIiBmb250LXNpemU9IjciIGZvbnQtd2VpZ2h0PSJib2xkIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5QREY8L3RleHQ%2BPC9zdmc%2B" alt="PDF/A-3b">
    </a>
    <img src="https://img.shields.io/badge/-zig-f39b34?style=flat-square&amp;logo=zig&amp;logoColor=white" alt="Zig">
    <img src="https://img.shields.io/badge/-WASM-654ff0?style=flat-square&amp;logo=webassembly&amp;logoColor=white" alt="WebAssembly">
    <img src="https://img.shields.io/badge/-TypeScript-3178c6?style=flat-square&amp;logo=typescript&amp;logoColor=white" alt="TypeScript">
  </p>
  <p>
    Generate selectable, searchable, vector-based PDFs and JPEG images from HTML, in the browser or in Node.<br>
    Written in Zig, compiled to WebAssembly, and packaged with a typed TypeScript API.
  </p>
</div>

## Contents

- [Why real PDFs](#why-real-pdfs)
- [Install](#install)
- [Quick start](#quick-start)
- [React](#react)
- [Vue](#vue)
- [Preview](#preview)
- [Page layouts](#page-layouts)
- [Images](#images)
- [Node and servers](#node-and-servers)
- [PDF/A and attachments](#pdfa-and-attachments)
- [Compliance](#compliance)
- [Benchmark](#benchmark)
- [Contributing](#contributing)
- [License](#license)

## Why real PDFs

Screenshot-based PDF tools turn a page into an image. `html2realpdf` keeps text
as text, links as PDF annotations, fonts as embedded subsets, and supported
graphics as vectors.

The text includes Unicode mappings, so people can select, copy, and search the
result. Tools and LLMs can read the document text without first running OCR.
Text-heavy documents are also often smaller and stay sharp at every zoom level.

Zig performs the layout and PDF writing, while WebAssembly brings the renderer
to the browser. The result is one portable pipeline for invoices, reports,
tickets, letters, slides, and other web-generated documents.

See the [CSS support matrix](docs/css-support.md) for the current layout and
rendering coverage. The current release provides machine-readable text and accessible
preview controls; it does not claim PDF/UA or fully tagged PDF compliance.

## Install

Install the stable release with your package manager:

```sh
npm install @imggion/html2realpdf
pnpm add @imggion/html2realpdf
yarn add @imggion/html2realpdf
bun add @imggion/html2realpdf
```

## Quick start

Render an HTML element, download the PDF, then release its resources:

```ts
import { renderPdf } from "@imggion/html2realpdf";

const invoice = document.querySelector<HTMLElement>("#invoice");
if (!invoice) throw new Error("Invoice not found");

const pdf = await renderPdf(invoice);
pdf.download("invoice.pdf");
pdf.dispose();
```

HTML strings are supported too:

```ts
const pdf = await renderPdf("<h1>Hello from a real PDF</h1>");
```

PDF link annotations keep absolute `http`, `https`, `mailto`, `tel`, and `ftp`
URLs. Browser snapshots resolve relative links against `baseUrl` and canonicalize
international URLs; direct native/WASM input must already use canonical ASCII.
Unresolved, active, or local values such as `javascript`, `data`, and `file` are
removed. Set `enableLinks: false` to remove every link annotation.

## React

Pass a ref to a mounted element. The package understands React-shaped refs
without depending on React itself.

```tsx
const reportRef = useRef<HTMLDivElement>(null);

async function downloadReport() {
  if (!reportRef.current) return;

  const pdf = await renderPdf(reportRef);
  pdf.download("report.pdf");
  pdf.dispose();
}

return <Report ref={reportRef} />;
```

`Report` can be a component that forwards its ref to its root element. Pass the
mounted ref, not an unmounted component definition.

## Vue

Pass the mounted DOM element behind a template ref. With Vue 3.5 or newer,
`useTemplateRef()` keeps the element typed without wrapping the renderer in a
Vue-specific adapter.

```vue
<script setup lang="ts">
import { useTemplateRef } from "vue";
import { renderPdf } from "@imggion/html2realpdf";

const report = useTemplateRef<HTMLElement>("report");

async function downloadReport() {
  if (!report.value) return;

  const pdf = await renderPdf(report.value);
  try {
    pdf.download("report.pdf");
  } finally {
    pdf.dispose();
  }
}
</script>

<template>
  <article ref="report">
    <h1>Quarterly report</h1>
    <p>This content stays selectable in the PDF.</p>
  </article>

  <button type="button" @click="downloadReport">Download PDF</button>
</template>
```

On Vue 3.4 or earlier, use
`const report = ref<HTMLElement | null>(null)` with the same template ref and
pass `report.value` to `renderPdf()`.

## Preview

The preview renders the actual generated PDF inside your page. It uses isolated
Shadow DOM and canvas pages instead of an iframe, browser PDF plugin, or fake
HTML copy.

```ts
const pdf = await renderPdf(invoice);
const previewTarget = document.querySelector<HTMLElement>("#pdf-preview");
if (!previewTarget) throw new Error("Preview target not found");
const previousButton = document.querySelector<HTMLButtonElement>("#previous-page")!;
const nextButton = document.querySelector<HTMLButtonElement>("#next-page")!;
const pageCounter = document.querySelector<HTMLOutputElement>("#page-counter")!;

const preview = await pdf.preview(previewTarget, {
  initialScale: "fit-width",
  onPageChange(currentPage, totalPages) {
    pageCounter.textContent = `Page ${currentPage} of ${totalPages}`;
    previousButton.disabled = currentPage === 1;
    nextButton.disabled = currentPage === totalPages;
  },
});

previousButton.addEventListener("click", () => preview.previousPage());
nextButton.addEventListener("click", () => preview.nextPage());
preview.goToPage(7); // Clamped to the first or last page when outside the document range.
console.log(preview.currentPage); // 1-based and synchronized with manual scrolling

// Later, when closing the preview:
preview.dispose();
pdf.dispose();
```

## Page layouts

Use the named `a4` and `letter` formats in portrait or landscape mode. A4
landscape works well for presentation decks:

```ts
const pdf = await renderPdf(slides, {
  page: {
    format: "a4",
    orientation: "landscape",
    unit: "mm",
    margin: [12, 12],
  },
});
```

For postcards or any other size, pass custom `[width, height]` dimensions:

```ts
const pdf = await renderPdf(postcard, {
  page: { format: [148, 105], unit: "mm", margin: 8 },
});
```

## Images

`renderImage()` takes the same sources and snapshot options as `renderPdf()`
(elements, refs, HTML strings, `resourceResolver`, `resourcePolicy`,
`mediaType`, `viewport`, `canvasToSvg`, ...) and returns a JPEG. The same
layout and display list feed a rasterizer and JPEG encoder written in Zig,
so text, borders, gradients, shadows, PNG images, canvases, and inline SVG
charts all become pixels without a browser screenshot API.

```ts
import { renderImage } from "@imggion/html2realpdf";

const image = await renderImage(chartRef, {
  width: 800,      // CSS width; defaults to the element's rendered width
  scale: 2,        // device pixels per CSS pixel (0.5–4), default 1
  quality: 0.8,    // 0–1, default 0.8 = 80%, like canvas.toBlob
  chromaSubsampling: "4:4:4", // default "4:2:0", or "4:4:4" when quality >= 0.9
  background: "#ffffff",
});
image.width; image.height; // device pixels
image.download("chart.jpg");
image.dispose();
```

The image height follows the content, so a whole report becomes one tall
image and page breaks are ignored. `quality` uses the libjpeg scale shared by
Photoshop, Lightroom, and `canvas.toBlob`. Values outside 0–1 (for example
`quality: 80`) throw a `RangeError` instead of being clamped; `0` encodes at
the minimum quality (1%) and adds an `IMAGE_QUALITY_ADJUSTED` diagnostic.
Output is limited to 16,777,216 pixels and a 4096 CSS pixel width. The
default `cssProfile` for images is `web`.

JPEG resources inside the page are converted to PNG during the browser
snapshot. Link annotations have no pixel representation and are omitted.
`createRenderer()` instances expose the same method as `renderer.renderImage()`.

## Node and servers

In Node the same import renders HTML strings without a browser, for example
markup from React's `renderToStaticMarkup`:

```ts
import { readFile, writeFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { createRenderer } from "@imggion/html2realpdf"; // or "@imggion/html2realpdf/node"

const renderer = await createRenderer({
  fonts: [{ family: "Inter", data: await readFile("fonts/Inter-Regular.ttf") }],
});
try {
  const html = renderToStaticMarkup(<ReportDocument data={data} />);
  const image = await renderer.renderImage(html, { width: 1200, scale: 2, quality: 0.8 });
  await writeFile("report.jpg", image.bytes);

  const pdf = await renderer.render(html, { cssProfile: "web" });
  await writeFile("report.pdf", pdf.toUint8Array());
} finally {
  renderer.dispose();
}
```

The package `exports` select this build under the `node` condition, so
browser bundles never include it. Differences from the browser:

- Sources must be HTML strings; Elements and refs throw
  `UnsupportedEnvironmentError` because they need a DOM.
- The WASM module is read from the packaged file (override with `wasmPath`
  or `wasmBytes`) and renders run on the calling thread.
- Nothing is fetched. `<img src>`, `<link rel="stylesheet">`, and CSS
  `url(...)` references go through `resourceResolver`, which must return CSS
  text for stylesheets and a PNG, JPEG, or SVG data URL or `Blob` for images.
  Relative URLs need `baseUrl`. Without a resolver, or when it returns
  `null`, `resourcePolicy` decides: `"error"` (default) throws
  `ResourceLoadError`, `"omit"` removes the resource with a `RESOURCE_OMITTED`
  diagnostic.
- Fonts other than the built-in Noto families must be registered with
  `createRenderer({ fonts })`.
- Inline `<svg>` is drawn natively at its CSS or `width`/`height`/`viewBox`
  size, with `currentColor`, presentation attributes, inline styles, and
  stylesheet rules (classes, `var()`) applied to its elements. SVG outside the
  native subset (`<foreignObject>`, filters, `<use>`, ...) cannot be
  rasterized without a browser: it throws `UnsupportedCssError` with the
  default `fallback: "error"`, and is left blank with an
  `INLINE_SVG_UNSUPPORTED` diagnostic otherwise. Malformed SVG follows
  `resourcePolicy` (`INLINE_SVG_INVALID`). SVG text never becomes page text.
- JPEG `<img>` sources are embedded in PDFs but not decoded by the image
  rasterizer (`IMAGE_FORMAT_NOT_RASTERIZED`); use PNG for `renderImage`.
- Browser-only options (`viewport`, `mediaType`, `includeShadowDom`,
  `canvasToSvg`, `enableLinks: false`) have no effect. `toBlob()` works,
  `download()` and `preview()` need a browser.
- HTML strings are styled by the core cascade. It matches type, class, id,
  universal, descendant, and child selectors; rules using pseudo-classes or
  attribute selectors are skipped, and pseudo-element selectors are dropped
  from their selector list. `line-height` does not inherit yet and `normal`
  is 1.2em, so set it on the elements where it matters.

## PDF/A and attachments

Opt into PDF/A-3u independently of the CSS profile:

```ts
const pdf = await renderPdf(invoice, {
  conformance: "pdfa-3u",
  metadata: { title: "Invoice" },
  attachments: [{
    name: "invoice.xml",
    data: new TextEncoder().encode(xml),
    mimeType: "application/xml",
    relationship: "Data",
  }],
});
```

The writer embeds sRGB, synchronized XMP metadata and Unicode font mappings.
Incompatible resources produce an error; there is no fallback to ordinary PDF.
CMYK JPEGs, missing glyphs and fonts that forbid outline embedding are rejected.
Transparency and supported SVG remain native PDF graphics. This is PDF/A-3u,
not a claim of Tagged PDF, PDF/UA, digital signatures or Factur-X compliance.

Attachments also work without `conformance`. Their bytes are preserved, and
caller buffers stay usable in both Worker and main-thread execution. MIME type
defaults to `application/octet-stream` and relationship to `Unspecified`.
Optional `description` and `modifiedAt: Date` are supported; dates are never
invented. Empty/duplicate names, malformed MIME types and invalid dates fail.
The html2pdf.js adapter accepts the same options through `.set(...)`.

See [PDF/A implementation and validation](https://github.com/imggion/html2realpdf/blob/main/docs/pdfa.md)
for limits and the pinned veraPDF gate. Existing calls without these options
keep their ordinary PDF output.

## Resource limits and untrusted input

The native renderer rejects documents deeper than 64 nested elements
(`DocumentTooDeep`). CSS `var()` substitution is limited to 64 KiB per value,
8 MiB of cumulative expansion including intermediate values, and 65,536
substitutions per cascade (`CssExpansionLimitExceeded`). PNGs are limited to
16,777,216 pixels (`ImageTooLarge`); alpha PNG decompression must fit the exact
scanline size declared by the image (`InvalidPng` otherwise). These limits
also apply to trusted documents and cannot be raised through render options.

These errors leave the renderer usable. An unexpected WASM trap instead
discards its instance: recreate an explicit `createRenderer()` instance, or
call `renderPdf()` again to create a fresh default Worker. Failed documents
are never retried automatically.

Returning `null` from `resourceResolver` denies an image, background image, or
stylesheet without fetching the original URL. `resourcePolicy: "error"`
rejects the render; `"omit"` skips the resource and returns a diagnostic.
Without a resolver, image URLs can be fetched normally. Already embedded
image data URLs bypass the resolver, and live DOM resources may already have
been loaded by the host page.

These are targeted safeguards, not a general CPU or memory quota. Keep Worker
execution for untrusted documents and apply application-level input-size and
resource allowlists; native service integrations also need process isolation
and external time/memory limits.

## Compliance

<p align="center">
  <img src="https://raw.githubusercontent.com/imggion/html2realpdf/bacb5d0c1f8e240593c4813c4e78cf529f48e710/docs/assets/pdfa-3u-validation.png" alt="veraPDF 1.30.2 report for test.pdf: PDF/A-3u validation passed, with 14,749 passed checks and zero failed checks." width="600">
</p>

Try it yourself: render a document with `conformance: "pdfa-3u"`, download it,
and open it in [veraPDF](https://verapdf.org/), or check both profiles with its
[CLI](https://docs.verapdf.org/cli/validation/):

```sh
verapdf --flavour 3u --format text invoice.pdf
verapdf --flavour 3b --format text invoice.pdf
```

To run the repository's PDF/A-3u validation suite, use `make test-pdfa` after
completing the [contributor setup](#contributing).

## Benchmark

One recorded run of the deterministic 30-page stress report produced:

| Engine | First PDF | Warm render | File size | Pages | Content model |
| --- | ---: | ---: | ---: | ---: | --- |
| `html2realpdf` | 1595.9 ms | 1451.2 ms | 441.1 kB | 30 | Native/selectable PDF |
| `html2pdf.js` | 2124.6 ms | 1952.4 ms | 3.11 MB | 30 | Raster image PDF |

**Main differences versus html2pdf.js**

- **33.1% faster first PDF**
- **34.5% faster warm render**
- **85.8% smaller file**
- and, of course, a REAL PDF 😏

## Contributing

You need Zig `0.16.0`, Node.js `20.16+`, npm, and Make. The PDF/A gate
also needs Java 17+, Poppler, curl and unzip. On a fresh checkout,
install the JavaScript dependencies once:

```sh
npm ci --prefix bindings/js
npm ci --prefix tests/react
npm ci --prefix tests/web
```

| Command | Purpose |
| --- | --- |
| `make test` | Run the Zig and renderer tests |
| `make release` | Build the native release binary |
| `make wasm` | Build the default `ReleaseFast` WebAssembly and browser package |
| `make wasm-small` | Build the optional size-oriented `ReleaseSmall` package asset |
| `make react` | Start the React integration app |
| `make test-pdfa` | Validate PDF/A-3u with veraPDF 1.30.2 and benchmark 30 pages |
| `make test-release` | Run the complete release gate |

To open the small browser test harness:

```sh
make wasm
python3 -m http.server 8765
```

Visit [http://localhost:8765/tests/web/index.html](http://localhost:8765/tests/web/index.html).

## License

The project code is released under the MIT License. See [LICENSE.md](LICENSE.md)
for the complete project and third-party license inventory.
