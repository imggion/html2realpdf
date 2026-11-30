/**
 * Node entry: renders HTML strings to PDF and JPEG without a browser.
 *
 * @remarks
 * Resolved for `import "@imggion/html2realpdf"` under the `node` export
 * condition and always available as `@imggion/html2realpdf/node`. It exports
 * the same names as the browser entry, so server-side rendering code can
 * import shared modules; only `createRenderer`, `renderPdf`, and
 * `renderImage` differ:
 *
 * - the WASM module is read from the packaged file instead of fetched;
 * - renders run on the calling thread;
 * - sources must be HTML strings, because Elements and refs need a DOM;
 * - inline `<svg>` is handled by the core, and external images and
 *   stylesheets reach the render only through `resourceResolver` (nothing is
 *   fetched implicitly).
 *
 * @example
 * ```ts
 * import { renderImage } from "@imggion/html2realpdf";
 * const image = await renderImage(renderToStaticMarkup(<Report />), { width: 1200, scale: 2 });
 * await writeFile("report.jpg", image.bytes);
 * ```
 *
 * @packageDocumentation
 */

import { WasmRenderError } from "./errors.js";
import type { RenderedImage } from "./image.js";
import { nodeSourcePreparation } from "./node-source.js";
import type { PdfDocument } from "./pdf-document.js";
import { Html2RealPdf, MainThreadBackend } from "./renderer.js";
import type { FontRegistration, HtmlSource, ImageRenderOptions, RendererInit, RenderOptions } from "./types.js";
import { WASM_TRAP_STATUS, WasmBridge } from "./wasm.js";

export * from "./index.js";
export { default } from "./index.js";

/** Renderer configuration outside the browser. */
export interface NodeRendererInit extends RendererInit {
  /**
   * Path or `file:` URL of `libhtml2realpdf.wasm`. Defaults to the file
   * shipped next to this module. `wasmUrl` is accepted as an alias.
   */
  wasmPath?: string | URL;
  /** Module bytes already in memory. Takes precedence over `wasmPath`. */
  wasmBytes?: BufferSource;
  /** Embeddable TrueType fonts registered once for every render. */
  fonts?: readonly FontRegistration[];
}

interface NodeFileSystem {
  readFile(path: string | URL): Promise<Uint8Array<ArrayBuffer>>;
}

/**
 * Creates a reusable renderer that loads the packaged WASM from disk.
 *
 * @remarks
 * `execution` is ignored: renders run on the calling thread. Dispose the
 * renderer to free its native context and fonts.
 *
 * @example
 * ```ts
 * const renderer = await createRenderer({ fonts: [{ family: "Inter", data: await readFile("Inter.ttf") }] });
 * try {
 *   const pdf = await renderer.render(html, { cssProfile: "web" });
 *   await writeFile("report.pdf", pdf.bytes);
 * } finally {
 *   renderer.dispose();
 * }
 * ```
 */
export async function createRenderer(init: NodeRendererInit = {}): Promise<Html2RealPdf> {
  const bytes = init.wasmBytes ?? await readWasm(init.wasmPath ?? init.wasmUrl ?? new URL("./libhtml2realpdf.wasm", import.meta.url));
  const bridge = await WasmBridge.fromBytes(bytes, init.fonts ?? []);
  return Html2RealPdf.create(new MainThreadBackend(bridge), nodeSourcePreparation(bridge));
}

let defaultRenderer: Promise<Html2RealPdf> | undefined;

/**
 * Renders an HTML string to PDF with a lazily created default renderer.
 *
 * @throws {@link UnsupportedEnvironmentError} for Element or ref sources.
 */
export async function renderPdf(source: HtmlSource, options: RenderOptions = {}): Promise<PdfDocument> {
  return withDefaultRenderer((renderer) => renderer.render(source, options));
}

/**
 * Renders an HTML string to an auto-height JPEG with the default renderer.
 *
 * @remarks
 * Without `width`, the image is `viewport.width` or 800 CSS pixels wide.
 *
 * @throws {@link UnsupportedEnvironmentError} for Element or ref sources.
 */
export async function renderImage(source: HtmlSource, options: ImageRenderOptions = {}): Promise<RenderedImage> {
  return withDefaultRenderer((renderer) => renderer.renderImage(source, options));
}

async function withDefaultRenderer<T>(render: (renderer: Html2RealPdf) => Promise<T>): Promise<T> {
  defaultRenderer ??= createRenderer().catch((error: unknown) => {
    defaultRenderer = undefined;
    throw error;
  });
  const current = defaultRenderer;
  try {
    return await render(await current);
  } catch (error) {
    // A trap discards the instance; the next call creates a fresh one.
    if (error instanceof WasmRenderError && error.status === WASM_TRAP_STATUS && defaultRenderer === current) {
      defaultRenderer = undefined;
    }
    throw error;
  }
}

async function readWasm(location: string | URL): Promise<Uint8Array<ArrayBuffer>> {
  // A computed specifier keeps browser bundlers from resolving a Node builtin;
  // this module is only selected under the `node` condition.
  const specifier = "node:fs/promises";
  const fs = await import(specifier) as NodeFileSystem;
  try {
    return await fs.readFile(location);
  } catch (error) {
    throw new WasmRenderError(`Could not read WASM module: ${String(location)}`, -10, { cause: error });
  }
}
