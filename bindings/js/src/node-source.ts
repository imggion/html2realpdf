/**
 * HTML-string preparation for hosts without a DOM (Node).
 *
 * The browser snapshot embeds every resource and replaces inline SVG before
 * the core runs. Without a DOM the core does the structural work itself
 * (inline `<svg>` becomes a replaced element natively); this module only
 * routes external resources through `resourceResolver`, using byte ranges the
 * core tokenizer reports, and maps core diagnostics onto the caller's
 * policies after the render. Nothing is ever fetched implicitly.
 *
 * @packageDocumentation
 */

import { ResourceLoadError, UnsupportedCssError, UnsupportedEnvironmentError } from "./errors.js";
import type { SourcePreparation } from "./renderer.js";
import type { SnapshotOptions, SnapshotResult } from "./snapshot.js";
import type { Diagnostic, HtmlSource } from "./types.js";
import type { ResourceReference, WasmBridge } from "./wasm.js";

const EMBEDDED_IMAGE = /^data:image\/(?:png|jpeg|jpg|svg\+xml);base64,/i;
const SVG_DATA_URL = /^data:image\/svg\+xml(?:;charset=[^;,]+)?,/i;
const EMBEDDABLE_BLOB_TYPES = new Set(["image/png", "image/jpeg", "image/svg+xml"]);

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Source preparation for one Node renderer and its WASM bridge. */
export function nodeSourcePreparation(bridge: WasmBridge): SourcePreparation {
  return {
    prepare: (source, options) => prepareHtmlString(bridge, source, options),
    check: enforceNodePolicies,
  };
}

async function prepareHtmlString(bridge: WasmBridge, source: HtmlSource, options: SnapshotOptions): Promise<SnapshotResult> {
  if (typeof source !== "string") {
    throw new UnsupportedEnvironmentError("Element and ref sources need a browser DOM; pass an HTML string when rendering in Node");
  }
  const diagnostics: Diagnostic[] = [];
  const references = bridge.resourceReferences(source);
  if (references.length === 0) return { html: source, diagnostics };

  const edits: Edit[] = [];
  for (const reference of references) {
    let replacement: string;
    try {
      replacement = await resolveReference(reference, options);
    } catch (error) {
      if (options.resourcePolicy === "error") throw new ResourceLoadError(reference.url, { cause: error });
      // Backgrounds stay in place: the core omits non-embedded URLs and
      // reports them itself. Elements are removed like the browser snapshot.
      if (reference.kind === "background" || reference.tagStart === undefined || reference.tagEnd === undefined) continue;
      addEdit(edits, { start: reference.tagStart, end: reference.tagEnd, text: "" });
      diagnostics.push({
        code: "RESOURCE_OMITTED",
        severity: "warning",
        message: `${reference.kind === "stylesheet" ? "Stylesheet" : "Image"} resource was omitted: ${reference.url}`,
        phase: "snapshot",
      });
      continue;
    }
    if (reference.kind === "stylesheet" && reference.tagStart !== undefined && reference.tagEnd !== undefined) {
      addEdit(edits, { start: reference.tagStart, end: reference.tagEnd, text: replacement });
    } else {
      addEdit(edits, { start: reference.start, end: reference.end, text: replacement });
    }
  }
  return { html: applyEdits(source, edits), diagnostics };
}

/** Returns the embedded replacement text, or throws when the resource is unavailable. */
async function resolveReference(reference: ResourceReference, options: SnapshotOptions): Promise<string> {
  let url: URL;
  try {
    url = options.baseUrl === undefined ? new URL(reference.url) : new URL(reference.url, options.baseUrl);
  } catch (error) {
    throw new Error(`Relative resource URL "${reference.url}" needs baseUrl outside the browser`, { cause: error });
  }
  const resolver = options.resourceResolver;
  if (!resolver) throw new Error("Resources are never fetched outside the browser; provide resourceResolver");
  const kind = reference.kind === "stylesheet" ? "stylesheet" : "image";
  const resolved = await resolver({ kind, url });
  if (resolved === null || resolved === undefined) throw new Error(`The ${kind} resource was declined by resourceResolver`);

  if (kind === "stylesheet") {
    const css = typeof resolved === "string" ? resolved : await resolved.text();
    // Raw-text content cannot contain its own end tag.
    return `<style data-html2realpdf-resolved-from="${escapeAttribute(url.href)}">${css.replace(/<\/style/gi, "<\\/style")}</style>`;
  }
  if (typeof resolved === "string") {
    if (EMBEDDED_IMAGE.test(resolved)) return resolved;
    if (SVG_DATA_URL.test(resolved)) {
      const payload = decodeURIComponent(resolved.slice(resolved.indexOf(",") + 1));
      return `data:image/svg+xml;base64,${base64(new TextEncoder().encode(payload))}`;
    }
    throw new Error("Outside the browser an image resolver must return a PNG, JPEG, or SVG data URL or Blob; replacement URLs are not fetched");
  }
  const type = resolved.type.toLowerCase();
  if (!EMBEDDABLE_BLOB_TYPES.has(type)) {
    throw new Error(`Image type "${resolved.type || "unknown"}" cannot be embedded outside the browser; use PNG, JPEG, or SVG`);
  }
  return `data:${type};base64,${base64(new Uint8Array(await resolved.arrayBuffer()))}`;
}

/**
 * Maps core diagnostics onto the browser-equivalent policies. The browser
 * rasterizes unsupported SVG only after `fallback: "rasterize-subtree"`;
 * Node cannot rasterize, so it keeps the omission and its diagnostic.
 */
function enforceNodePolicies(diagnostics: readonly Diagnostic[], options: SnapshotOptions): void {
  const has = (code: string) => diagnostics.some((diagnostic) => diagnostic.code === code);
  if (options.fallback === "error" && has("INLINE_SVG_UNSUPPORTED")) {
    throw new UnsupportedCssError("Inline SVG uses features outside the native vector subset and cannot be rasterized outside the browser");
  }
  if (options.unsupportedCss === "error" && has("UNSUPPORTED_CSS_PROPERTY")) {
    const property = diagnostics.find((diagnostic) => diagnostic.code === "UNSUPPORTED_CSS_PROPERTY")?.property ?? "unknown";
    throw new UnsupportedCssError(`Unsupported CSS property: ${property}`);
  }
  if (options.resourcePolicy === "error") {
    const failed = diagnostics.find((diagnostic) => diagnostic.code === "INLINE_SVG_INVALID" || diagnostic.code === "RESOURCE_OMITTED");
    if (failed) throw new ResourceLoadError(failed.code === "INLINE_SVG_INVALID" ? "inline SVG" : failed.message);
  }
}

/** Keeps edits disjoint: an element removal supersedes edits inside it. */
function addEdit(edits: Edit[], edit: Edit): void {
  if (edits.some((existing) => edit.start >= existing.start && edit.end <= existing.end && existing.end - existing.start > edit.end - edit.start)) return;
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const existing = edits[index]!;
    if (existing.start >= edit.start && existing.end <= edit.end) edits.splice(index, 1);
  }
  edits.push(edit);
}

/** Applies byte-range edits to the UTF-8 encoding of `source`. */
function applyEdits(source: string, edits: readonly Edit[]): string {
  if (edits.length === 0) return source;
  const encoder = new TextEncoder();
  const bytes = encoder.encode(source);
  const decoder = new TextDecoder();
  let output = "";
  let cursor = 0;
  for (const edit of [...edits].sort((left, right) => left.start - right.start)) {
    output += decoder.decode(bytes.subarray(cursor, edit.start)) + edit.text;
    cursor = edit.end;
  }
  return output + decoder.decode(bytes.subarray(cursor));
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
