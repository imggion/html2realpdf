/**
 * Browser-first HTML-to-PDF and HTML-to-image rendering with selectable text,
 * native vectors, typed configuration, and an html2pdf.js compatibility layer.
 *
 * @packageDocumentation
 */
import html2pdf from "./compat.js";

export default html2pdf;
export { CompatWorker } from "./compat.js";
export * from "./errors.js";
export { PdfDocument } from "./pdf-document.js";
export { PdfPreview, type PdfPreviewOptions, type PdfPreviewTheme } from "./preview.js";
export { RenderedImage } from "./image.js";
export { createRenderer, Html2RealPdf, renderImage, renderPdf } from "./renderer.js";
export type * from "./types.js";
