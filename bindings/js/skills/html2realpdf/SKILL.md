---
name: html2realpdf
description: Integrate and troubleshoot @imggion/html2realpdf in browser or Node TypeScript or JavaScript projects. Use when rendering HTML strings, DOM elements, or React-compatible refs to selectable PDFs or to JPEG images with renderImage, including server-side rendering of React markup in Node; designing production HTML and CSS templates; configuring deterministic A4 layouts, pagination, cards, tables, legends, resources, fonts, SVG, or canvas output; diagnosing clipped content, blank pages, or alignment issues; previewing, downloading, or exporting PDFs; inspecting diagnostics; or migrating supported html2pdf.js chains.
---

# Use html2realpdf

Install the ESM package and import only from its public root:

```sh
npm install @imggion/html2realpdf
```

In the browser it renders Elements, refs, and HTML strings. In Node the same
import (the `node` export condition, or `@imggion/html2realpdf/node`) renders
HTML strings; see "Render in Node" below. Do not deep-import `dist` files or
construct exported result classes.

## Choose the API

- Use `renderPdf` for convenient page-lifetime rendering.
- Use `createRenderer` for repeated renders, custom fonts, explicit Worker
  selection, or deterministic disposal.
- Use `renderImage` (or `renderer.renderImage`) for a JPEG of a component or
  a whole page; see "Render images" below.
- Use the default export only when adapting a supported html2pdf.js chain.
- Prefer a mounted `Element` or ref-shaped `{ current }` value when computed
  styles, form state, pseudo-elements, canvas pixels, or Shadow DOM matter.

```ts
import { renderPdf, type RenderOptions } from "@imggion/html2realpdf";

const options: RenderOptions = {
  page: { format: "a4", unit: "mm", margin: [15, 12] },
  cssProfile: "web",
  mediaType: "print",
  fallback: "error",
};

const pdf = await renderPdf(document.querySelector("#invoice")!, options);
try {
  pdf.download("invoice.pdf");
  console.table(pdf.diagnostics);
} finally {
  pdf.dispose();
}
```

Treat four-value margins as `[top, left, bottom, right]`, matching the
html2pdf.js compatibility API rather than CSS shorthand order.

## Archival output and attachments

Use `conformance: "pdfa-3u"` for PDF/A-3u, independently of `cssProfile`.
The existing renderer returns `PdfDocument` or throws; it never silently
falls back to ordinary PDF. Keep `metadata` on `RenderOptions`.

```ts
const pdf = await renderer.render(element, {
  conformance: "pdfa-3u",
  metadata: { title: "Invoice" },
  attachments: [{ name: "invoice.xml", data: xmlBytes, mimeType: "application/xml", relationship: "Data" }],
});
```

`attachments` also works on ordinary PDFs. Names must be nonempty and unique;
MIME defaults to `application/octet-stream`, relationship to `Unspecified`.
Allowed relationships are `Source`, `Data`, `Alternative`, `Supplement` and
`Unspecified`. Optional `description` and `modifiedAt: Date` are supported.
No modification date is synthesized. Only the selected Uint8Array view is
copied, and caller buffers remain usable with Worker execution.

PDF/A rejects CMYK JPEGs, missing/invalid Unicode glyph mappings, fonts that
forbid outline embedding, page dimensions outside 3–14400 points and PDF/A
string/name/graphics nesting limits. Fonts forbidding subsets embed fully.
Transparency and supported SVG remain native. This does not provide Tagged
PDF, PDF/UA, signatures, Factur-X or other attachment-specific conformance.
The compatibility adapter accepts the same options via `.set(...)`.

## Author production report templates

Define one page geometry contract. Prefer `page.margin` for application-owned
reports, then size the rendered root against the resulting content box. Do not
also add equivalent `@page` margins and root padding.

```ts
import { renderPdf, type RenderOptions } from "@imggion/html2realpdf";
const reportOptions: RenderOptions = {
  page: { format: "a4", unit: "mm", margin: [12, 13, 12, 13] },
  cssProfile: "web",
  mediaType: "print",
  layoutContext: "page",
  viewport: { width: 1200, height: 1600 },
  pageBreak: { avoid: [".pdf-atomic"], legacy: false },
  fallback: "error",
};
const pdf = await renderPdf(document.querySelector("#report")!, reportOptions);
```

For A4 with 13 mm left and right margins, the content box is 184 mm wide. A
root width of `100%` is usually sufficient; use the explicit maximum only when
the template must remain independent of its host page.

```html
<main id="report" class="pdf-document">
  <header class="pdf-header">
    <img class="pdf-logo" src="/brand/logo.svg" alt="Example Company" />
    <div><p class="pdf-eyebrow">Assessment report</p><h1>Candidate name</h1></div>
  </header>
  <section class="pdf-section">
    <h2 class="pdf-keep-with-next">Profile</h2>
    <dl class="pdf-metadata-grid">
      <div><dt>Role</dt><dd>Product Designer</dd></div>
      <div><dt>Interview date</dt><dd>28 July 2026</dd></div>
    </dl>
  </section>
  <section class="pdf-section">
    <h2 class="pdf-keep-with-next">Summary</h2>
    <article class="pdf-card pdf-atomic">
      <h3>Key finding</h3>
      <p>Keep short, related content together inside a bounded card.</p>
    </article>
  </section>
</main>
```

```css
@media print {
  .pdf-document, .pdf-document * { box-sizing: border-box; }
  .pdf-document {
    width: 100%;
    max-width: 184mm;
    margin: 0 auto;
    color: #172033;
    background: #fff;
    font-family: Inter, Arial, sans-serif;
    font-size: 10pt;
    line-height: 1.45;
  }
  .pdf-header {
    display: flex;
    align-items: center;
    gap: 8mm;
    padding-bottom: 6mm;
    border-bottom: 0.3mm solid #d8dee9;
  }
  .pdf-logo { display: block; width: 30mm; height: auto; }
  .pdf-section { margin-top: 8mm; }
  .pdf-section > :first-child { margin-top: 0; }
  .pdf-section > :last-child { margin-bottom: 0; }
  .pdf-metadata-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4mm 8mm;
    margin: 0;
  }
  .pdf-metadata-grid > div { min-width: 0; }
  .pdf-metadata-grid dt { color: #667085; font-size: 8.5pt; }
  .pdf-metadata-grid dd { margin: 1mm 0 0; overflow-wrap: anywhere; }
}
```

Use a mounted `Element` rather than an HTML string when the template depends
on computed styles, pseudo-elements, responsive rules, live form values, or
canvas state.

### Compose pagination deliberately

Use a small set of named pagination primitives instead of applying avoidance
to every container.

```css
.pdf-flow { break-inside: auto; page-break-inside: auto; }
.pdf-atomic { break-inside: avoid; page-break-inside: avoid; }
.pdf-keep-with-next { break-after: avoid; page-break-after: avoid; }
.pdf-break-before { break-before: page; page-break-before: always; }
```

- Apply `.pdf-atomic` only to content known to fit on one page. Let long prose,
  lists, and tables fragment normally.
- Keep a heading with the following block, but do not combine adjacent
  `break-after` and `break-before` rules for the same boundary.
- Prefer authored CSS plus narrow `pageBreak.avoid` selectors. Do not use
  `avoidAll: true` or broad selectors such as every `div` in production.
- Use one explicit page-break strategy. Do not insert empty spacer elements or
  mutate the DOM after measuring page positions.

### Keep cards intact

Use semantic, bounded cards and give every painted surface an explicit
background.

```css
.pdf-card {
  padding: 5mm;
  border: 0.3mm solid #d8dee9;
  border-radius: 3mm;
  background-color: #fff;
}
.pdf-card > :first-child { margin-top: 0; }
.pdf-card > :last-child { margin-bottom: 0; }
```

If a card can grow beyond one page, remove `.pdf-atomic`, allow the content to
flow, and avoid clipping overflow on its wrapper.

### Render tables predictably

Use semantic tables, declare column tracks explicitly, and keep cell widths
consistent across every row.

```html
<div class="pdf-table-frame">
  <table class="pdf-table">
    <colgroup><col class="pdf-col-label" /><col /><col class="pdf-col-indicator" /></colgroup>
    <thead><tr><th>Competency</th><th>Evidence</th><th>Level</th></tr></thead>
    <tbody>
      <tr>
        <th scope="row">Collaboration</th>
        <td>Concise evidence that may wrap onto multiple lines.</td>
        <td class="pdf-indicator-cell">
          <span class="pdf-level"><span class="pdf-dot pdf-dot-good"></span>High</span>
        </td>
      </tr>
    </tbody>
  </table>
</div>
```

```css
.pdf-table-frame { border: 0.3mm solid #d8dee9; border-radius: 3mm; }
.pdf-table { width: 100%; border-collapse: separate; border-spacing: 0; }
.pdf-col-label { width: 26%; }
.pdf-col-indicator { width: 24mm; }
.pdf-table th, .pdf-table td {
  padding: 3mm;
  border-bottom: 0.3mm solid #e8ecf2;
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.pdf-table thead th { background-color: #172b4d; color: #fff; }
.pdf-table thead th:first-child { border-top-left-radius: 2.7mm; }
.pdf-table thead th:last-child { border-top-right-radius: 2.7mm; }
.pdf-table thead, .pdf-table tr {
  break-inside: avoid;
  page-break-inside: avoid;
}
.pdf-table tbody tr:nth-child(odd) > * { background-color: transparent; }
.pdf-table tbody tr:nth-child(even) > * { background-color: #f7f9fc; }
.pdf-indicator-cell { text-align: right; white-space: nowrap; }
```

Declare tracks through `<colgroup>`; `table-layout: fixed` is not supported and may be diagnosed.
Apply header backgrounds and radii to `<th>` cells: a parent radius does not clip descendants
without `overflow: hidden`, which conflicts with fragmented tables; cell radii repeat with `thead`.

Let the table and `tbody` fragment while keeping individual rows intact. Add
`.pdf-atomic` to the frame only when the application can prove the complete
table fits on one page, using measured or bounded row heights. For long tables,
do not set `overflow: hidden` on the frame; clipping conflicts with
fragmentation. Transparent rows must retain painted-row geometry; if a background
changes cell width or alignment, treat it as a renderer regression, not a workaround.

### Align legends, badges, and indicators

Use flex alignment and fixed geometry. Avoid baseline nudges, negative margins,
and transforms such as `translateY`.

```css
.pdf-level, .pdf-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 1.5mm;
  min-height: 5mm;
  line-height: 1.2;
  vertical-align: middle;
}
.pdf-dot {
  display: inline-block;
  flex: 0 0 3mm;
  width: 3mm;
  height: 3mm;
  border-radius: 50%;
}
.pdf-dot-good { background-color: #16865c; }
```

### Avoid fragile PDF CSS

- Do not simulate a page with fixed heights such as `min-height: 940px`.
- Do not use `margin-top: auto`, empty blocks, or absolute positioning as a
  pagination mechanism.
- Do not duplicate margins across `page.margin`, `@page`, and root padding.
- Do not put `overflow: hidden` on content that may fragment across pages.
- Do not use `line-height: 0`, transforms, or negative offsets to align icons.
- Scope report styles below `.pdf-document`; avoid host-wide `body` rules when
  rendering a mounted fragment.
- Do not inject a complete `<html>` document into a generic `div`. Mount the
  report subtree or pass a self-contained HTML string intentionally.

### Validate production output

- Build with the production bundler and verify Worker and WASM asset loading.
- Inspect diagnostics and fail on unsupported layout when fidelity matters.
- Confirm text selection, links, and embedded fonts in the generated PDF.
- Test empty, short, and long data, including a table that spans pages and a
  paragraph or list crossing a page boundary.
- Test `break-before: page` at page start with no extra blank; inspect every table page for one
  repeated header, stable tracks, matching radii, preserved borders, and indicator alignment.
- Render with the same viewport, media type, fonts, and chart export strategy
  used in production.

## Configuration reference

Use these tables as the quick option reference. Treat the package's generated
TypeScript declarations as authoritative when the installed version differs.

### Renderer lifetime

Pass only renderer-owned resources and execution settings to `createRenderer`:

| Option | Values and default | Use |
| --- | --- | --- |
| `execution` | `"worker"` (default) or `"main"` | Keep synchronous WASM work off the UI thread unless Worker execution is unavailable. |
| `wasmUrl` | `string \| URL`; package-relative WASM by default | Override only when deployment cannot serve the bundled asset. |
| `fonts` | `FontRegistration[]`; none by default | Register reusable TrueType faces once for every render owned by this renderer. |

Configure each font registration with `family`, binary `data`, optional
`weight` (`400` by default, any CSS weight from `1` to `1000`, or
`"normal"`/`"bold"`), and optional `style` (`"normal"` by default or
`"italic"`). Register one face per weight you use, such as Regular `400`,
Medium `500`, and SemiBold `600`: faces are chosen with CSS font matching, and
only the same family, weight, and style replaces an earlier face. Pass
TrueType (`.ttf`) bytes; WOFF and WOFF2 files are rejected.

### Per-render options

Pass these options to `renderPdf` or `renderer.render`:

| Option | Values and default | Use |
| --- | --- | --- |
| `page` | Captured `@page`, otherwise A4 portrait with zero margins | Override captured page geometry explicitly. See page settings below. |
| `cssProfile` | `"document"` (default), `"web"`, or `"strict"` | Select stable report layout, broader browser layout, or broader layout with rejection defaults. |
| `strict` | `false` | Promote unsupported snapshot CSS to errors without selecting the web profile. Explicit `unsupportedCss` wins. |
| `mediaType` | `"screen"` (default) or `"print"` | Select the media environment used for computed styles and media queries. |
| `layoutContext` | `"source"` (default) or `"page"` | Preserve the mounted root width or reflow an implicit root width and auto inline margins against the PDF content box. |
| `viewport` | `{ width, height }`; source environment by default | Make responsive layout deterministic in CSS pixels. |
| `unsupportedCss` | `"warn"` (default), `"error"`, or `"ignore"`; strict modes default to `"error"` | Choose whether unsupported CSS records diagnostics, rejects, or is omitted silently. |
| `fallback` | `"error"` (default) or `"rasterize-subtree"` | Keep unsupported SVG native-only or allow explicit scoped rasterization. |
| `canvasToSvg` | Adapter function; none by default | Convert live canvas charts to validated SVG through the source library's exporter. |
| `canvasFallback` | `"error"` (default) or `"rasterize"` | Handle an intentional `null` result from `canvasToSvg`; thrown or malformed output still rejects. |
| `includeShadowDom` | `false` | Flatten open Shadow DOM into the snapshot; closed roots remain inaccessible. |
| `baseUrl` | `string \| URL`; source document URL by default | Resolve relative image and stylesheet URLs. |
| `resourcePolicy` | `"error"` (default) or `"omit"` | Reject failed resources or omit them with diagnostics. |
| `resourceResolver` | Resolver function; none by default | Supply protected or virtual images and stylesheets. Register fonts on the renderer instead. |
| `pageBreak` | `PageBreakRules`; none by default | Add selector-driven pagination overrides while retaining authored CSS breaks. |
| `metadata` | `PdfMetadata`; none by default | Write `title`, `author`, `subject`, `keywords`, and `creator` into the PDF information dictionary. |
| `enableLinks` | `true` | Preserve PDF link annotations; set `false` to remove captured link targets. |
| `signal` | `AbortSignal`; none by default | Cancel at snapshot and render boundaries; synchronous WASM already in progress cannot be preempted. |
| `onProgress` | Callback; none by default | Receive coarse `snapshot`, `wasm`, and `complete` phase updates, not per-page progress. |

Configure explicit `page` geometry with:

| Page option | Values and default |
| --- | --- |
| `format` | `"a4"` (default), `"letter"`, or custom `[width, height]` |
| `orientation` | `"portrait"` (default) or `"landscape"` |
| `unit` | `"pt"` (default), `"px"`, `"mm"`, `"cm"`, or `"in"` |
| `margin` | One number, `[vertical, horizontal]`, or `[top, left, bottom, right]`; zero by default |

Named formats retain their physical dimensions regardless of `unit`; custom
dimensions and margins use the selected unit. Reject margins that leave no
positive content area.

Configure `pageBreak` with selector strings or arrays in `before`, `after`, and
`avoid`. Set `avoidAll: true` to apply `break-inside: avoid` globally. Set
`legacy: true` to honor `.html2pdf__page-break`. Authored inline `!important`
break declarations retain precedence.

### Render images

`renderImage(source, options)` accepts the same sources and snapshot/resource
options as `renderPdf` (except `page`, `pageBreak`, `metadata`,
`conformance`, `attachments`, and `enableLinks`) and returns a
`RenderedImage` with `bytes`, `width`, `height`, `mimeType`, `diagnostics`,
`toBlob()`, `toDataURL()`, `createObjectURL()`, `download()`, and `dispose()`.

| Option | Values and default | Use |
| --- | --- | --- |
| `width` | 1–4096 CSS px; element width for Element/ref, `viewport.width` or 800 for strings | Canvas width. Height always follows the content; page breaks do not apply. |
| `scale` | 0.5–4; `1` | Device pixels per CSS pixel (use `2` for retina-sharp output). |
| `quality` | 0–1; `0.8` | JPEG quality on the `canvas.toBlob` scale. Out-of-range values throw `RangeError` (do not pass `80`); `0` encodes at 1% with an `IMAGE_QUALITY_ADJUSTED` diagnostic. |
| `chromaSubsampling` | `"4:2:0"` or `"4:4:4"`; `4:4:4` when `quality >= 0.9`, else `4:2:0` | Prefer `4:4:4` for small colored text. |
| `background` | CSS color; `"#ffffff"` | Opaque color behind transparent content. |
| `cssProfile` | `"web"` (default for images), `"document"`, or `"strict"` | Same profiles as PDF rendering. |
| `format` | `"jpeg"` | The only encoder; other values throw. |

```ts
const image = await renderImage(cardRef, { scale: 2, quality: 0.85 });
previewImg.src = image.createObjectURL(); // revoked by image.dispose()
downloadButton.onclick = () => image.download("card.jpg");
```

Inline SVG charts, canvases, gradients, shadows, and PNG images rasterize
natively. JPEG resources are converted to PNG during the browser snapshot.
Outputs above 16,777,216 pixels fail with `WasmRenderError` status `-8`; very
long documents at high scale may need a smaller `scale` or `width`.

### Render in Node

Use Node for server-side output from HTML strings, for example
`renderToStaticMarkup(<Report />)`:

```ts
import { createRenderer } from "@imggion/html2realpdf";

const renderer = await createRenderer({ fonts }); // reads the packaged WASM from disk
try {
  const image = await renderer.renderImage(html, { width: 1200, scale: 2 });
  await writeFile("report.jpg", image.bytes);
  const pdf = await renderer.render(html, { cssProfile: "web" });
  await writeFile("report.pdf", pdf.toUint8Array());
} finally {
  renderer.dispose();
}
```

- Pass strings only; Elements and refs throw `UnsupportedEnvironmentError`.
- Nothing is fetched. Supply `<img>`, `<link rel="stylesheet">`, and CSS
  `url()` resources through `resourceResolver` (CSS text; PNG, JPEG, or SVG
  data URL or `Blob`) with `baseUrl` for relative URLs, or set
  `resourcePolicy: "omit"` to drop them with `RESOURCE_OMITTED`.
- Inline `<svg>` renders natively at its `width`/`height`/`viewBox` or CSS
  size, with `currentColor`, presentation attributes, inline styles, and
  stylesheet classes applied. Its text never becomes page text. Unsupported
  SVG cannot be rasterized in Node: `fallback: "error"` (default) throws
  `UnsupportedCssError`, otherwise it is left blank with
  `INLINE_SVG_UNSUPPORTED`; malformed SVG follows `resourcePolicy`
  (`INLINE_SVG_INVALID`).
- Prefer PNG over JPEG `<img>` for `renderImage`; JPEG inputs stay blank in
  raster output (`IMAGE_FORMAT_NOT_RASTERIZED`).
- The core cascade styles strings: type, class, id, universal, descendant,
  and child selectors. Rules with pseudo-classes or attribute selectors are
  skipped. Set `line-height` on each element that needs it; it does not
  inherit yet. Prefer inline styles or simple class rules for server templates.

### Preview options

Pass these options to `PdfDocument.preview`:

| Option | Values and default |
| --- | --- |
| `showToolbar` | `true` by default; set to `false` to hide page navigation and zoom controls |
| `padding` | Non-negative CSS pixel value; `28` by default and `16` on narrow screens |
| `initialScale` | `"fit-width"` (default) or a numeric scale |
| `minScale` | `0.25` by default, clamped to at least `0.1` |
| `maxScale` | `3` by default, clamped to at least `minScale` |
| `zoomStep` | `0.25` by default, clamped to at least `0.05` |
| `maxPixelRatio` | `2` by default; caps page-canvas device pixel ratio |
| `ariaLabel` | `"PDF preview"` by default |
| `onProgress` | Callback after each page canvas completes |
| `onPageChange` | Callback after initial loading and whenever the 1-based current page changes |

### html2pdf.js compatibility options

Use the default export only for this supported PDF-oriented option subset:

| Option | Values and default | Compatibility |
| --- | --- | --- |
| `margin` | Same one-, two-, or four-value forms as modern `page.margin` | Supported |
| `filename` | `"file.pdf"` | Used by `save` when no method argument is supplied. |
| `enableLinks` | `true` | Supported |
| `pagebreak.mode` | `"css"`, `"legacy"`, `"avoid-all"`, or an array; `css` and `legacy` when the `pagebreak` object omits `mode` | Supported; authored CSS breaks remain native. |
| `pagebreak.before` / `after` / `avoid` | Selector string or array | Supported |
| `jsPDF.unit` | `"mm"` by compatibility default; modern supported units only | Supported |
| `jsPDF.format` | `"a4"`, `"letter"`, or custom dimensions | Supported |
| `jsPDF.orientation` | `"portrait"` or `"landscape"` | Supported |
| `html2canvas` | No supported value | Reject explicitly; there is no full-page canvas pipeline. |
| `image` | No supported value | Reject explicitly; PDF pages are not encoded as raster images. |

## Reuse a renderer

Register embeddable TrueType fonts during renderer creation. Keep the renderer
for a batch of documents, then dispose it.

```ts
import { createRenderer } from "@imggion/html2realpdf";

const renderer = await createRenderer({
  execution: "worker",
  fonts: [{
    family: "Inter",
    data: await (await fetch("/fonts/Inter-Regular.ttf")).arrayBuffer(),
    weight: 400,
    style: "normal",
  }],
});

try {
  const pdf = await renderer.render(
    '<p style="font-family: Inter">Selectable text</p>',
  );
  try {
    const blob = pdf.toBlob();
    // Store or upload blob.
  } finally {
    pdf.dispose();
  }
} finally {
  renderer.dispose();
}
```

Use `execution: "main"` only when Worker execution is unavailable. Override
`wasmUrl` only for a deployment that cannot serve package-relative assets.

## Preview and export

Use `toBlob`, `toArrayBuffer`, or `toUint8Array` for application-owned output.
Use `createObjectURL` with `revokeObjectURL` when managing a URL manually.
Dispose previews before their document, or let `PdfDocument.dispose()` dispose
all previews it owns.

```ts
const preview = await pdf.preview(document.querySelector("#preview")!, {
  initialScale: "fit-width",
  onPageChange(currentPage, totalPages) {
    document.querySelector("#page-count")!.textContent = `Page ${currentPage} of ${totalPages}`;
  },
});

document.querySelector("#previous")!.addEventListener("click", () => preview.previousPage());
document.querySelector("#next")!.addEventListener("click", () => preview.nextPage());
preview.goToPage(7); // Clamped to the first or last page when outside the document range.
console.log(preview.currentPage);

preview.dispose();
pdf.dispose();
```

## Resolve resources and browser state

- Set `baseUrl` for relative URLs.
- Use `resourceResolver` for images and stylesheets that cannot be fetched
  directly. Register fonts through `createRenderer`, not the resolver.
- Remember that stylesheets in HTML-string input are inert unless the resolver
  supplies them.
- Inspect `pdf.diagnostics`; use `strict`, `unsupportedCss`, and
  `fallback: "error"` when unsupported output must fail.
- Opt into `fallback: "rasterize-subtree"` only for the affected unsupported
  SVG subtree. Never describe the result as fully vector after fallback.
- Check an `AbortSignal` result normally, but do not assume an already-running
  synchronous WASM render can be preempted.

For a live canvas chart, prefer the chart library's SVG exporter:

```ts
const pdf = await renderer.render(dashboardElement, {
  canvasToSvg: ({ canvas, cssWidth, cssHeight }) =>
    chartFor(canvas).toSvg({ width: cssWidth, height: cssHeight }),
  canvasFallback: "error",
  fallback: "error",
});
```

## Use React refs

Keep the package framework-agnostic. Call it from client-side code after the
ref is mounted; do not add React as a wrapper dependency.

```tsx
const reportRef = useRef<HTMLDivElement>(null);

async function downloadReport() {
  if (!reportRef.current) return;
  const pdf = await renderPdf(reportRef, { cssProfile: "web" });
  try {
    pdf.download("report.pdf");
  } finally {
    pdf.dispose();
  }
}
```

## Migrate html2pdf.js chains

Use only PDF-oriented compatibility stages:

```ts
import html2pdf from "@imggion/html2realpdf";

await html2pdf()
  .set({
    filename: "invoice.pdf",
    margin: [10, 12],
    jsPDF: { format: "a4", unit: "mm", orientation: "portrait" },
  })
  .from(document.querySelector("#invoice")!)
  .save();
```

Do not use `toCanvas`, `toImg`, `outputImg`, canvas/image input stages,
`html2canvas` options, or raster `image` options. They throw
`UnsupportedCompatibilityFeatureError` by design.

Use the package's generated declarations as the complete option and return-type
reference. Keep examples aligned with public root exports.
