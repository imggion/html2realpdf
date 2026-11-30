/**
 * Typed ownership bridge for the renderer's handle-based WebAssembly ABI.
 *
 * @packageDocumentation
 */

import type { PdfExtras } from "./attachments.js";
import { WasmRenderError } from "./errors.js";
import type { NormalizedImageOptions } from "./image.js";
import type { NormalizedPage } from "./page.js";
import type { CssProfile, Diagnostic, FontRegistration, PdfMetadata } from "./types.js";
import type { SnapshotPageMarginBox, SnapshotPageRule } from "./snapshot.js";

const EXPECTED_ABI_VERSION = 3;
/** Internal status: the instance must be discarded without further WASM calls. */
export const WASM_TRAP_STATUS = -23;

/** ABI surface implemented by `src/wasm.zig`. */
interface WasmExports {
  html2realpdf_abi_version(): number;
  pdf_context_create(): number;
  pdf_context_free(handle: number): void;
  pdf_context_register_font(
    handle: number,
    familyPointer: number,
    familyLength: number,
    dataPointer: number,
    dataLength: number,
    weight: number,
    style: number,
  ): number;
  memory: WebAssembly.Memory;
  alloc(length: number): number;
  free(pointer: number, length: number): void;
  render_html_to_pdf_with_options(
    pointer: number,
    length: number,
    pageWidthPoints: number,
    pageHeightPoints: number,
    marginTopPoints: number,
    marginRightPoints: number,
    marginBottomPoints: number,
    marginLeftPoints: number,
  ): number;
  render_html_to_pdf_with_json_options(pointer: number, length: number, optionsPointer: number, optionsLength: number): number;
  render_html_to_pdf_with_context_json_options(
    context: number,
    pointer: number,
    length: number,
    optionsPointer: number,
    optionsLength: number,
  ): number;
  pdf_result_status(handle: number): number;
  pdf_result_data_ptr(handle: number): number;
  pdf_result_data_len(handle: number): number;
  pdf_result_page_count(handle: number): number;
  pdf_result_error_ptr(handle: number): number;
  pdf_result_error_len(handle: number): number;
  pdf_result_diagnostics_ptr(handle: number): number;
  pdf_result_diagnostics_len(handle: number): number;
  pdf_result_free(handle: number): void;
  render_html_to_image_with_context_json_options(
    context: number,
    pointer: number,
    length: number,
    optionsPointer: number,
    optionsLength: number,
  ): number;
  image_result_width(handle: number): number;
  image_result_height(handle: number): number;
  html_resource_references_json(pointer: number, length: number): number;
}

/**
 * External resource referenced by an HTML string, as reported by
 * `src/resources.zig`. Offsets are UTF-8 byte positions in the input.
 */
export interface ResourceReference {
  kind: "image" | "stylesheet" | "background";
  /** URL text after HTML character-reference decoding. */
  url: string;
  /** Byte range of the URL text, without quotes. */
  start: number;
  end: number;
  /** Byte range of the whole start tag for `image` and `stylesheet`. */
  tagStart?: number;
  tagEnd?: number;
}

/** Owned JavaScript result copied out of WASM memory. */
export interface WasmRenderResult {
  bytes: Uint8Array;
  pageCount: number;
  diagnostics: Diagnostic[];
}

/** Owned encoded image copied out of WASM memory. */
export interface WasmImageResult {
  bytes: Uint8Array;
  width: number;
  height: number;
  diagnostics: Diagnostic[];
}

/**
 * Owns one native PDF context and its registered fonts.
 *
 * @remarks
 * All temporary allocations and result handles are freed before `render`
 * returns. PDF bytes are copied first because freeing handles or growing WASM
 * memory invalidates borrowed views. After a WASM trap the whole instance is
 * discarded without further calls, including cleanup against damaged state.
 */
/**
 * WebAssembly `i32` results reach JavaScript as signed numbers, so addresses
 * and lengths above 2 GiB would turn negative. Statuses stay signed.
 */
function withUnsignedAddresses(exports: WasmExports): WasmExports {
  const unsigned = <Args extends unknown[]>(call: (...args: Args) => number) => (...args: Args) => call(...args) >>> 0;
  return {
    ...exports,
    alloc: unsigned(exports.alloc),
    pdf_result_data_ptr: unsigned(exports.pdf_result_data_ptr),
    pdf_result_data_len: unsigned(exports.pdf_result_data_len),
    pdf_result_error_ptr: unsigned(exports.pdf_result_error_ptr),
    pdf_result_error_len: unsigned(exports.pdf_result_error_len),
    pdf_result_diagnostics_ptr: unsigned(exports.pdf_result_diagnostics_ptr),
    pdf_result_diagnostics_len: unsigned(exports.pdf_result_diagnostics_len),
  };
}

export class WasmBridge {
  private readonly encoder = new TextEncoder();
  private disposed = false;

  private constructor(private readonly exports: WasmExports, private readonly context: number) {}

  /** Instantiates the expected ABI, creates a context, and registers its fonts. */
  static async create(wasmUrl: string | URL, fonts: readonly FontRegistration[] = []): Promise<WasmBridge> {
    const response = await fetch(wasmUrl);
    if (!response.ok) throw new WasmRenderError(`Could not load WASM: HTTP ${response.status}`, -10);

    let result: WebAssembly.WebAssemblyInstantiatedSource;
    try {
      result = await WebAssembly.instantiateStreaming(response.clone(), {});
    } catch {
      result = await WebAssembly.instantiate(await response.arrayBuffer(), {});
    }
    return WasmBridge.fromInstance(result.instance, fonts);
  }

  /** Instantiates from module bytes already in memory, such as a file read in Node. */
  static async fromBytes(bytes: BufferSource, fonts: readonly FontRegistration[] = []): Promise<WasmBridge> {
    const result = await WebAssembly.instantiate(bytes, {});
    return WasmBridge.fromInstance(result.instance, fonts);
  }

  private static fromInstance(instance: WebAssembly.Instance, fonts: readonly FontRegistration[]): WasmBridge {
    const exports = withUnsignedAddresses(instance.exports as unknown as WasmExports);
    const abiVersion = exports.html2realpdf_abi_version?.();
    if (abiVersion !== EXPECTED_ABI_VERSION) {
      throw new WasmRenderError(`Unsupported WASM ABI version ${String(abiVersion)}; expected ${EXPECTED_ABI_VERSION}`, -14);
    }
    const context = exports.pdf_context_create();
    if (context === 0) throw new WasmRenderError("WASM context allocation failed", -12);
    const bridge = new WasmBridge(exports, context);
    try {
      for (const registration of fonts) bridge.registerFont(registration);
      return bridge;
    } catch (error) {
      try {
        return bridge.rethrow(error);
      } finally {
        bridge.dispose();
      }
    }
  }

  /** Serializes render options, invokes the native renderer, and returns owned output. */
  render(html: string, page: NormalizedPage, metadata?: PdfMetadata, cssProfile: CssProfile = "document", marginBoxes?: readonly SnapshotPageMarginBox[], pageRules?: readonly SnapshotPageRule[], extras?: PdfExtras): WasmRenderResult {
    return this.invoke(
      html,
      (copy) => {
        const attachments = extras?.attachments?.map(({ data, ...metadataFields }) => ({
          ...metadataFields, dataPointer: copy(data), dataLength: data.byteLength,
        }));
        return {
          pageWidthPoints: page.widthPoints,
          pageHeightPoints: page.heightPoints,
          marginTopPoints: page.marginTopPoints,
          marginRightPoints: page.marginRightPoints,
          marginBottomPoints: page.marginBottomPoints,
          marginLeftPoints: page.marginLeftPoints,
          cssProfile, marginBoxes, pageRules,
          conformance: extras?.conformance,
          attachments,
          metadata: metadata ? {
            ...metadata,
            keywords: Array.isArray(metadata.keywords) ? metadata.keywords.join(", ") : metadata.keywords,
          } : undefined,
        };
      },
      (input, inputLength, options, optionsLength) => this.exports.render_html_to_pdf_with_context_json_options(
        this.context, input, inputLength, options, optionsLength,
      ),
      (handle, bytes, diagnostics) => ({ bytes, pageCount: this.exports.pdf_result_page_count(handle), diagnostics }),
    );
  }

  /**
   * Renders one auto-height image. `image.quality` must already be the
   * encoder's 1...100 integer; the native side rejects anything else.
   */
  renderImage(html: string, image: NormalizedImageOptions, cssProfile: CssProfile = "web"): WasmImageResult {
    return this.invoke(
      html,
      () => ({ cssProfile, image }),
      (input, inputLength, options, optionsLength) => this.exports.render_html_to_image_with_context_json_options(
        this.context, input, inputLength, options, optionsLength,
      ),
      (handle, bytes, diagnostics) => ({
        bytes,
        width: this.exports.image_result_width(handle),
        height: this.exports.image_result_height(handle),
        diagnostics,
      }),
    );
  }

  /** Lists the external resources an HTML string references. */
  resourceReferences(html: string): ResourceReference[] {
    return this.invoke(
      html,
      () => ({}),
      (input, inputLength) => this.exports.html_resource_references_json(input, inputLength),
      (_handle, bytes) => JSON.parse(new TextDecoder().decode(bytes)) as ResourceReference[],
    );
  }

  /**
   * Shared result-handle lifecycle: copy inputs into WASM, call the
   * renderer, copy owned output out, then free the handle and every input
   * allocation (unless a trap discarded the instance).
   */
  private invoke<T>(
    html: string,
    buildOptions: (copy: (bytes: Uint8Array) => number) => object,
    call: (inputPointer: number, inputLength: number, optionsPointer: number, optionsLength: number) => number,
    read: (handle: number, bytes: Uint8Array, diagnostics: Diagnostic[]) => T,
  ): T {
    if (this.disposed) throw new WasmRenderError("WASM bridge has been disposed", -15);
    const allocations: { pointer: number; length: number }[] = [];
    const copy = (bytes: Uint8Array): number => {
      const length = Math.max(bytes.length, 1);
      const pointer = this.exports.alloc(length);
      if (pointer === 0) throw new WasmRenderError("WASM input allocation failed", -11);
      allocations.push({ pointer, length });
      new Uint8Array(this.exports.memory.buffer, pointer, bytes.length).set(bytes);
      return pointer;
    };
    let resultHandle = 0;
    try {
      const options = buildOptions(copy);
      const input = this.encoder.encode(html);
      const inputPointer = copy(input);
      const renderOptions = this.encoder.encode(JSON.stringify(options));
      const optionsPointer = copy(renderOptions);
      resultHandle = call(inputPointer, input.length, optionsPointer, renderOptions.length);
      if (resultHandle === 0) throw new WasmRenderError("WASM result allocation failed", -12);

      const status = this.exports.pdf_result_status(resultHandle);
      if (status !== 0) {
        const detail = this.readResultString(resultHandle, "error");
        throw new WasmRenderError(detail || `WASM rendering failed with status ${status}`, status);
      }

      const pointer = this.exports.pdf_result_data_ptr(resultHandle);
      const length = this.exports.pdf_result_data_len(resultHandle);
      if (pointer === 0 || length === 0) throw new WasmRenderError("WASM returned an empty result", -13);

      const bytes = new Uint8Array(this.exports.memory.buffer, pointer, length).slice();
      return read(resultHandle, bytes, this.readDiagnostics(resultHandle));
    } catch (error) {
      return this.rethrow(error);
    } finally {
      if (!this.disposed) {
        try {
          if (resultHandle !== 0) this.exports.pdf_result_free(resultHandle);
          for (const { pointer, length } of allocations) this.exports.free(pointer, length);
        } catch (error) {
          this.rethrow(error);
        }
      }
    }
  }

  /** Frees the renderer context and every font copied into it. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.exports.pdf_context_free(this.context);
  }

  /** Copies one font registration across the ABI into context-owned storage. */
  private registerFont(registration: FontRegistration): void {
    const family = this.encoder.encode(registration.family.trim());
    const data = registration.data instanceof Uint8Array
      ? registration.data
      : new Uint8Array(registration.data);
    if (family.length === 0 || data.length === 0) throw new WasmRenderError("Font family and data must not be empty", -16);
    // WOFF and WOFF2 wrap compressed tables that the native TrueType parser
    // cannot read. Keep the native invalid-font status, but name the cause.
    const signature = data.length >= 4 ? String.fromCharCode(data[0]!, data[1]!, data[2]!, data[3]!) : "";
    if (signature === "wOFF" || signature === "wOF2") {
      throw new WasmRenderError(
        `Font "${registration.family}" is ${signature === "wOF2" ? "WOFF2" : "WOFF"}; register the TrueType (.ttf) file instead`,
        -6,
      );
    }
    const familyPointer = this.exports.alloc(family.length);
    const dataPointer = this.exports.alloc(data.length);
    if (familyPointer === 0 || dataPointer === 0) {
      if (familyPointer !== 0) this.exports.free(familyPointer, family.length);
      if (dataPointer !== 0) this.exports.free(dataPointer, data.length);
      throw new WasmRenderError("WASM font allocation failed", -11);
    }
    try {
      new Uint8Array(this.exports.memory.buffer, familyPointer, family.length).set(family);
      new Uint8Array(this.exports.memory.buffer, dataPointer, data.length).set(data);
      const numericWeight = registration.weight === "bold" ? 700 : registration.weight === "normal" || registration.weight === undefined
        ? 400
        : registration.weight;
      const status = this.exports.pdf_context_register_font(
        this.context,
        familyPointer,
        family.length,
        dataPointer,
        data.length,
        numericWeight,
        registration.style === "italic" ? 1 : 0,
      );
      if (status !== 0) throw new WasmRenderError(`WASM font registration failed with status ${status}`, status);
    } catch (error) {
      this.rethrow(error);
    } finally {
      if (!this.disposed) {
        try {
          this.exports.free(familyPointer, family.length);
          this.exports.free(dataPointer, data.length);
        } catch (error) {
          this.rethrow(error);
        }
      }
    }
  }

  private rethrow(error: unknown): never {
    if (error instanceof WebAssembly.RuntimeError) {
      // A trap may leave the stack or allocator invalid, including during free.
      this.disposed = true;
      throw new WasmRenderError(`WASM instance was discarded after a trap: ${error.message}`, WASM_TRAP_STATUS, { cause: error });
    }
    throw error;
  }

  private readResultString(handle: number, kind: "error" | "diagnostics"): string {
    const pointer = kind === "error"
      ? this.exports.pdf_result_error_ptr(handle)
      : this.exports.pdf_result_diagnostics_ptr(handle);
    const length = kind === "error"
      ? this.exports.pdf_result_error_len(handle)
      : this.exports.pdf_result_diagnostics_len(handle);
    if (pointer === 0 || length === 0) return "";
    return new TextDecoder().decode(new Uint8Array(this.exports.memory.buffer, pointer, length));
  }

  private readDiagnostics(handle: number): Diagnostic[] {
    const serialized = this.readResultString(handle, "diagnostics");
    if (!serialized) return [];
    try {
      const parsed: unknown = JSON.parse(serialized);
      return Array.isArray(parsed) ? parsed as Diagnostic[] : [];
    } catch {
      return [{ code: "INVALID_WASM_DIAGNOSTICS", severity: "warning", message: "WASM returned malformed diagnostics" }];
    }
  }
}
