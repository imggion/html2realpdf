/**
 * Renderer factories, execution backends, and per-render pipeline ownership.
 *
 * @packageDocumentation
 */

import { UnsupportedEnvironmentError, WasmRenderError } from "./errors.js";
import { DEFAULT_IMAGE_WIDTH, normalizeImageOptions, RenderedImage, type NormalizedImageOptions } from "./image.js";
import { normalizePage, type NormalizedPage } from "./page.js";
import { PdfDocument } from "./pdf-document.js";
import { snapshotSource, type SnapshotOptions, type SnapshotPageMarginBox, type SnapshotPageRule, type SnapshotResult } from "./snapshot.js";
import type { CssProfile, Diagnostic, FontRegistration, HtmlSource, ImageRenderOptions, PageBreakRules, PdfMetadata, RendererInit, RenderOptions } from "./types.js";
import { preparePdfExtras, type PdfExtras } from "./attachments.js";
import { WASM_TRAP_STATUS, WasmBridge, type WasmImageResult, type WasmRenderResult } from "./wasm.js";

/**
 * Turns a public source into the HTML the core renders. Not part of the
 * public API: the browser snapshots live DOM state; Node prepares strings
 * (see `node-source.ts`) and checks core diagnostics against the caller's
 * policies after the render.
 */
export interface SourcePreparation {
  prepare(source: HtmlSource, options: SnapshotOptions): Promise<SnapshotResult>;
  check?(diagnostics: readonly Diagnostic[], options: SnapshotOptions): void;
}

const browserPreparation: SourcePreparation = { prepare: snapshotSource };

/** Common ownership boundary for main-thread and Worker WASM contexts. */
export interface Backend {
  render(html: string, page: NormalizedPage, metadata?: PdfMetadata, cssProfile?: CssProfile, marginBoxes?: readonly SnapshotPageMarginBox[], pageRules?: readonly SnapshotPageRule[], signal?: AbortSignal, extras?: PdfExtras): Promise<WasmRenderResult>;
  renderImage(html: string, image: NormalizedImageOptions, cssProfile: CssProfile, signal?: AbortSignal): Promise<WasmImageResult>;
  dispose(): void;
}

/** Executes the synchronous bridge on the caller's thread. */
export class MainThreadBackend implements Backend {
  constructor(private readonly bridge: WasmBridge) {}

  render(html: string, page: NormalizedPage, metadata?: PdfMetadata, cssProfile?: CssProfile, marginBoxes?: readonly SnapshotPageMarginBox[], pageRules?: readonly SnapshotPageRule[], signal?: AbortSignal, extras?: PdfExtras): Promise<WasmRenderResult> {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    return Promise.resolve(this.bridge.render(html, page, metadata, cssProfile, marginBoxes, pageRules, extras));
  }

  renderImage(html: string, image: NormalizedImageOptions, cssProfile: CssProfile, signal?: AbortSignal): Promise<WasmImageResult> {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    return Promise.resolve(this.bridge.renderImage(html, image, cssProfile));
  }

  dispose(): void {
    this.bridge.dispose();
  }
}

/** Raw Worker result fields shared by PDF and image renders. */
interface WorkerResultMessage {
  bytes: ArrayBuffer | Uint8Array;
  pageCount?: number;
  width?: number;
  height?: number;
  diagnostics?: unknown;
}

/** Caller state retained while a Worker render is in flight. */
interface PendingRender {
  resolve: (result: WorkerResultMessage) => void;
  reject: (error: unknown) => void;
  removeAbort?: () => void;
}

/** Owns a module Worker and routes concurrent results by request identifier. */
class WorkerBackend implements Backend {
  private readonly worker: Worker;
  private readonly pending = new Map<number, PendingRender>();
  private readonly ready: Promise<void>;
  private nextId = 1;
  private disposed = false;
  private failure: unknown;

  constructor(wasmUrl: string, fonts: readonly FontRegistration[]) {
    this.worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module", name: "html2realpdf" });
    this.ready = new Promise<void>((resolve, reject) => {
      const onError = (event: ErrorEvent) => {
        this.worker.removeEventListener("message", onMessage);
        reject(new WasmRenderError(event.message || "PDF Worker initialization failed", -20));
      };
      const onMessage = (event: MessageEvent) => {
        if (event.data?.type === "ready") {
          this.worker.removeEventListener("message", onMessage);
          this.worker.removeEventListener("error", onError);
          resolve();
        } else if (event.data?.type === "init-error") {
          this.worker.removeEventListener("message", onMessage);
          this.worker.removeEventListener("error", onError);
          reject(new WasmRenderError(event.data.error, -20));
        }
      };
      this.worker.addEventListener("message", onMessage);
      this.worker.addEventListener("error", onError, { once: true });
    });
    this.worker.addEventListener("message", (event) => this.handleMessage(event));
    this.worker.addEventListener("error", (event) => {
      this.stop(new WasmRenderError(event.message || "PDF Worker failed", WASM_TRAP_STATUS));
    });
    this.worker.postMessage({ type: "init", wasmUrl, fonts });
  }

  async render(html: string, page: NormalizedPage, metadata?: PdfMetadata, cssProfile?: CssProfile, marginBoxes?: readonly SnapshotPageMarginBox[], pageRules?: readonly SnapshotPageRule[], signal?: AbortSignal, extras?: PdfExtras): Promise<WasmRenderResult> {
    const result = await this.request(
      { type: "render", html, page, metadata, cssProfile, marginBoxes, pageRules, extras },
      extras?.attachments?.map((attachment) => attachment.data.buffer) ?? [],
      signal,
    );
    return {
      bytes: new Uint8Array(result.bytes),
      pageCount: result.pageCount ?? 0,
      diagnostics: Array.isArray(result.diagnostics) ? result.diagnostics : [],
    };
  }

  async renderImage(html: string, image: NormalizedImageOptions, cssProfile: CssProfile, signal?: AbortSignal): Promise<WasmImageResult> {
    const result = await this.request({ type: "render-image", html, image, cssProfile }, [], signal);
    return {
      bytes: new Uint8Array(result.bytes),
      width: result.width ?? 0,
      height: result.height ?? 0,
      diagnostics: Array.isArray(result.diagnostics) ? result.diagnostics : [],
    };
  }

  /** Posts one request after initialization and resolves its raw result. */
  private async request(message: Record<string, unknown>, transfer: Transferable[], signal?: AbortSignal): Promise<WorkerResultMessage> {
    if (this.disposed) throw this.failure;
    if (signal?.aborted) throw abortReason(signal);
    await this.ready;
    if (this.disposed) throw this.failure;
    if (signal?.aborted) throw abortReason(signal);

    const id = this.nextId++;
    return new Promise<WorkerResultMessage>((resolve, reject) => {
      const pending: PendingRender = { resolve, reject };
      if (signal) {
        const onAbort = () => {
          this.pending.delete(id);
          reject(abortReason(signal));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        pending.removeAbort = () => signal.removeEventListener("abort", onAbort);
      }
      this.pending.set(id, pending);
      try {
        this.worker.postMessage({ ...message, id }, transfer);
      } catch (error) {
        this.pending.delete(id);
        pending.removeAbort?.();
        reject(error);
      }
    });
  }

  dispose(): void {
    this.stop(new Error("Renderer was disposed"));
  }

  private stop(error: unknown): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failure = error;
    this.worker.terminate();
    for (const pending of this.pending.values()) {
      pending.removeAbort?.();
      pending.reject(error);
    }
    this.pending.clear();
  }

  private handleMessage(event: MessageEvent): void {
    const message = event.data;
    if (message?.type !== "render-result" && message?.type !== "render-error") return;
    // Even an aborted request can report a trap that invalidates other work.
    if (message.type === "render-error" && message.status === WASM_TRAP_STATUS) {
      this.stop(new WasmRenderError(message.error, WASM_TRAP_STATUS));
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    pending.removeAbort?.();

    if (message.type === "render-error") {
      // Input-limit and option statuses stay distinguishable from Worker failures.
      pending.reject(new WasmRenderError(message.error, typeof message.status === "number" && message.status < 0 ? message.status : -21));
    } else {
      pending.resolve(message);
    }
  }
}

/**
 * Reusable renderer backed by one Worker or main-thread WASM context.
 *
 * @remarks
 * Create instances with `createRenderer`. Fonts and execution mode belong to
 * the renderer lifetime; each returned `PdfDocument` has its own shorter
 * lifetime. Call `dispose` when the renderer is no longer needed. Input-limit
 * errors leave it reusable; an unexpected WASM trap disposes it permanently.
 */
export class Html2RealPdf {
  private disposed = false;

  private constructor(private readonly backend: Backend, private readonly preparation: SourcePreparation) {}

  /** @internal */
  static create(backend: Backend, preparation: SourcePreparation = browserPreparation): Html2RealPdf {
    return new Html2RealPdf(backend, preparation);
  }

  /**
   * Snapshots browser state and renders one PDF.
   *
   * @throws {@link InvalidSourceError} when a ref is null or the source shape is invalid.
   * @throws {@link UnsupportedCssError} when strict CSS or fallback policy rejects input.
   * @throws {@link ResourceLoadError} when required resources cannot be materialized.
   * @throws {@link WasmRenderError} when native limits reject input or WASM fails.
   */
  async render(source: HtmlSource, options: RenderOptions = {}): Promise<PdfDocument> {
    if (this.disposed) throw new Error("Renderer has been disposed");
    if (options.signal?.aborted) throw abortReason(options.signal);
    const extras = preparePdfExtras(options);
    options.onProgress?.({ phase: "snapshot", completed: 0, total: 1 });
    const snapshotOptions = snapshotOptionsFor(options, options.cssProfile ?? "document");
    if (options.enableLinks !== undefined) snapshotOptions.enableLinks = options.enableLinks;
    const snapshot = await this.preparation.prepare(source, snapshotOptions);
    if (options.signal?.aborted) throw abortReason(options.signal);
    options.onProgress?.({ phase: "snapshot", completed: 1, total: 1 });

    options.onProgress?.({ phase: "wasm", completed: 0, total: 1 });
    const page = options.page !== undefined ? normalizePage(options.page) : snapshot.page ?? normalizePage();
    let rendered: WasmRenderResult;
    try {
      rendered = await this.backend.render(
        applyPageBreakRules(snapshot.html, options.pageBreak),
        page,
        options.metadata,
        options.cssProfile ?? "document",
        snapshot.pageMarginBoxes,
        options.page === undefined ? snapshot.pageRules : undefined,
        options.signal,
        extras,
      );
    } catch (error) {
      if (error instanceof WasmRenderError && error.status === WASM_TRAP_STATUS) this.dispose();
      throw error;
    }
    this.preparation.check?.(rendered.diagnostics, snapshotOptions);
    options.onProgress?.({ phase: "wasm", completed: 1, total: 1 });
    options.onProgress?.({ phase: "complete", completed: 1, total: 1 });
    return PdfDocument.create(rendered.bytes, rendered.pageCount, [...snapshot.diagnostics, ...rendered.diagnostics]);
  }

  /**
   * Snapshots browser state and renders one auto-height image.
   *
   * @remarks
   * Accepts the same sources and snapshot/resource options as `render`. The
   * image is `width` CSS pixels wide (multiplied by `scale`) and exactly as
   * tall as the laid-out content. Option errors are thrown before any
   * snapshot work begins.
   *
   * @throws {RangeError} when `quality`, `scale`, `width`, `format`, or `chromaSubsampling` is invalid.
   * @throws {@link InvalidSourceError} when a ref is null or the source shape is invalid.
   * @throws {@link UnsupportedCssError} when strict CSS or fallback policy rejects input.
   * @throws {@link ResourceLoadError} when required resources cannot be materialized.
   * @throws {@link WasmRenderError} when native limits reject input or WASM fails.
   */
  async renderImage(source: HtmlSource, options: ImageRenderOptions = {}): Promise<RenderedImage> {
    if (this.disposed) throw new Error("Renderer has been disposed");
    if (options.signal?.aborted) throw abortReason(options.signal);
    const normalized = normalizeImageOptions(options, defaultImageWidth(source, options));
    const cssProfile = options.cssProfile ?? "web";
    options.onProgress?.({ phase: "snapshot", completed: 0, total: 1 });
    const snapshotOptions = snapshotOptionsFor(options, cssProfile);
    // Images have no annotations, and the raster backend reads PNG pixels.
    snapshotOptions.enableLinks = false;
    snapshotOptions.imageTarget = true;
    const snapshot = await this.preparation.prepare(source, snapshotOptions);
    if (options.signal?.aborted) throw abortReason(options.signal);
    options.onProgress?.({ phase: "snapshot", completed: 1, total: 1 });

    options.onProgress?.({ phase: "wasm", completed: 0, total: 1 });
    let rendered: WasmImageResult;
    try {
      rendered = await this.backend.renderImage(snapshot.html, normalized.options, cssProfile, options.signal);
    } catch (error) {
      if (error instanceof WasmRenderError && error.status === WASM_TRAP_STATUS) this.dispose();
      throw error;
    }
    this.preparation.check?.(rendered.diagnostics, snapshotOptions);
    options.onProgress?.({ phase: "wasm", completed: 1, total: 1 });
    options.onProgress?.({ phase: "complete", completed: 1, total: 1 });
    return RenderedImage.create(rendered.bytes, rendered.width, rendered.height, [
      ...normalized.diagnostics,
      ...snapshot.diagnostics,
      ...rendered.diagnostics,
    ]);
  }

  /** Terminates the owned backend and rejects future renders. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.backend.dispose();
  }
}

/**
 * Creates a reusable renderer with explicit backend and font ownership.
 *
 * @example
 * ```ts
 * const renderer = await createRenderer({ fonts });
 * try {
 *   const pdf = await renderer.render(element);
 *   try { pdf.download("report.pdf"); } finally { pdf.dispose(); }
 * } finally {
 *   renderer.dispose();
 * }
 * ```
 *
 * @throws {@link UnsupportedEnvironmentError} outside a browser or when the
 * requested execution backend is unavailable.
 */
export async function createRenderer(init: RendererInit = {}): Promise<Html2RealPdf> {
  if (typeof window === "undefined") throw new UnsupportedEnvironmentError();
  if (init.execution !== "main" && typeof Worker === "undefined") {
    throw new UnsupportedEnvironmentError("html2realpdf Worker execution is unavailable; use execution: 'main' as a fallback");
  }
  const wasmUrl = new URL(init.wasmUrl ?? new URL("./libhtml2realpdf.wasm", import.meta.url), window.location.href).href;
  const backend: Backend = init.execution === "main"
    ? new MainThreadBackend(await WasmBridge.create(wasmUrl, init.fonts ?? []))
    : new WorkerBackend(wasmUrl, init.fonts ?? []);
  return Html2RealPdf.create(backend);
}

let defaultRenderer: Promise<Html2RealPdf> | undefined;

/**
 * Renders with a lazily created package-default Worker renderer.
 *
 * @remarks
 * The default renderer is cached for the application lifetime and cannot be
 * configured with custom fonts. Use `createRenderer` when deterministic
 * backend disposal or renderer-level configuration is required. The returned
 * document must still be disposed by the caller. After an unexpected WASM trap,
 * the failed render is rejected and the next call creates a fresh renderer;
 * the failed document is never retried automatically.
 *
 * @example
 * ```ts
 * const pdf = await renderPdf(document.querySelector("#invoice")!);
 * try { pdf.download("invoice.pdf"); } finally { pdf.dispose(); }
 * ```
 */
export async function renderPdf(source: HtmlSource, options: RenderOptions = {}): Promise<PdfDocument> {
  defaultRenderer ??= createRenderer().catch((error: unknown) => {
    defaultRenderer = undefined;
    throw error;
  });
  const current = defaultRenderer;
  try {
    return await (await current).render(source, options);
  } catch (error) {
    if (error instanceof WasmRenderError && error.status === WASM_TRAP_STATUS && defaultRenderer === current) {
      defaultRenderer = undefined;
    }
    throw error;
  }
}

/**
 * Renders one image with the lazily created package-default Worker renderer.
 *
 * @remarks
 * Shares the default renderer, its caching, and its trap recovery with
 * `renderPdf`. Dispose the returned image when its object URLs are no
 * longer needed.
 *
 * @example
 * ```ts
 * const image = await renderImage(chartRef, { width: 800, scale: 2, quality: 0.8 });
 * try { image.download("chart.jpg"); } finally { image.dispose(); }
 * ```
 */
export async function renderImage(source: HtmlSource, options: ImageRenderOptions = {}): Promise<RenderedImage> {
  defaultRenderer ??= createRenderer().catch((error: unknown) => {
    defaultRenderer = undefined;
    throw error;
  });
  const current = defaultRenderer;
  try {
    return await (await current).renderImage(source, options);
  } catch (error) {
    if (error instanceof WasmRenderError && error.status === WASM_TRAP_STATUS && defaultRenderer === current) {
      defaultRenderer = undefined;
    }
    throw error;
  }
}

/** Builds snapshot policy shared by PDF and image renders. */
export function snapshotOptionsFor(options: RenderOptions | ImageRenderOptions, cssProfile: CssProfile): SnapshotOptions {
  const snapshotOptions: SnapshotOptions = {
    resourcePolicy: options.resourcePolicy ?? "error",
    cssProfile,
    // Preserve the historical browser snapshot behavior unless callers
    // explicitly request print media. The web-profile example in the public
    // API opts into print rather than silently changing existing documents.
    mediaType: options.mediaType ?? "screen",
    unsupportedCss: options.unsupportedCss ?? (cssProfile === "strict" || options.strict ? "error" : "warn"),
    // Raster fallback is deliberately opt-in. A caller must acknowledge the
    // loss of native PDF primitives for the affected subtree explicitly.
    fallback: options.fallback ?? "error",
  };
  if (options.baseUrl !== undefined) snapshotOptions.baseUrl = options.baseUrl;
  if (options.resourceResolver !== undefined) snapshotOptions.resourceResolver = options.resourceResolver;
  if (options.strict !== undefined) snapshotOptions.strict = options.strict;
  if (options.layoutContext !== undefined) snapshotOptions.layoutContext = options.layoutContext;
  if (options.viewport !== undefined) snapshotOptions.viewport = options.viewport;
  if (options.includeShadowDom !== undefined) snapshotOptions.includeShadowDom = options.includeShadowDom;
  if (options.canvasToSvg !== undefined) snapshotOptions.canvasToSvg = options.canvasToSvg;
  if (options.canvasFallback !== undefined) snapshotOptions.canvasFallback = options.canvasFallback;
  return snapshotOptions;
}

/**
 * Element and ref sources default to their rendered width so the image
 * matches what is on screen; strings use the viewport or 800 CSS pixels.
 */
function defaultImageWidth(source: HtmlSource, options: ImageRenderOptions): number {
  if (typeof source === "string") return Math.min(options.viewport?.width ?? DEFAULT_IMAGE_WIDTH, 4096);
  const element = "current" in source ? source.current : source;
  if (!element || typeof element.getBoundingClientRect !== "function") return DEFAULT_IMAGE_WIDTH;
  const width = Math.ceil(element.getBoundingClientRect().width);
  return width >= 1 ? Math.min(width, 4096) : DEFAULT_IMAGE_WIDTH;
}

function applyPageBreakRules(html: string, rules?: PageBreakRules): string {
  if (!rules) return html;
  const declarations: string[] = [];
  // DOM snapshots carry computed break properties as inline declarations.
  // Option-driven rules therefore need author importance to override the
  // snapshot's inline `auto` value while still yielding to inline !important.
  appendSelectorRule(declarations, rules.before, "break-before:page!important");
  appendSelectorRule(declarations, rules.after, "break-after:page!important");
  appendSelectorRule(declarations, rules.avoid, "break-inside:avoid!important");
  if (rules.legacy) declarations.push(".html2pdf__page-break{break-before:page!important}");
  if (rules.avoidAll) declarations.push("body *{break-inside:avoid!important}");
  return declarations.length === 0 ? html : `<style data-html2realpdf-pagebreak>${declarations.join("")}</style>${html}`;
}

function appendSelectorRule(output: string[], input: string | readonly string[] | undefined, declaration: string): void {
  const selectors = typeof input === "string" ? [input] : input ?? [];
  const safe = selectors.map((selector) => selector.trim()).filter((selector) => selector && !/[{};]/.test(selector));
  if (safe.length > 0) output.push(`${safe.join(",")}{${declaration}}`);
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}
