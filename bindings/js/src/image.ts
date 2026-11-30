/**
 * Raster image option normalization and the owned `RenderedImage` result.
 *
 * @packageDocumentation
 */

import type { ChromaSubsampling, Diagnostic, ImageFormat, ImageRenderOptions } from "./types.js";

/** Default `quality`, matching the common `canvas.toBlob(cb, "image/jpeg", 0.8)` choice. */
export const DEFAULT_IMAGE_QUALITY = 0.8;
/** Default canvas width in CSS pixels for HTML strings without a viewport. */
export const DEFAULT_IMAGE_WIDTH = 800;
const MIN_SCALE = 0.5;
const MAX_SCALE = 4;
const MAX_WIDTH = 4096;

/** Image options in the units of the WASM JSON contract. */
export interface NormalizedImageOptions {
  format: ImageFormat;
  widthCss: number;
  scale: number;
  /** Integer encoder quality from 1 to 100. */
  quality: number;
  chromaSubsampling: ChromaSubsampling;
  background: string;
}

/**
 * Validates public image options and converts `quality` from 0...1 to the
 * encoder's 1...100 integer.
 *
 * @remarks
 * Out-of-range values throw instead of clamping, so `quality: 80` written as a
 * percentage fails loudly rather than encoding at maximum quality. Only `0`
 * and tiny positive values are raised to the minimum valid JPEG quality, and
 * that adjustment is reported as a diagnostic.
 *
 * @throws {RangeError} for invalid format, quality, scale, width, or subsampling.
 */
export function normalizeImageOptions(
  options: ImageRenderOptions,
  defaultWidth: number,
): { options: NormalizedImageOptions; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const format = options.format ?? "jpeg";
  if (format !== "jpeg") throw new RangeError(`Unsupported image format ${JSON.stringify(format)}; only "jpeg" is available`);

  const rawQuality = options.quality ?? DEFAULT_IMAGE_QUALITY;
  if (typeof rawQuality !== "number" || Number.isNaN(rawQuality) || rawQuality < 0 || rawQuality > 1) {
    throw new RangeError(`Image quality must be a number from 0 to 1 (0.8 means 80%); received ${String(rawQuality)}`);
  }
  const percent = Math.round(rawQuality * 100);
  const quality = Math.min(Math.max(percent, 1), 100);
  if (quality !== percent) {
    diagnostics.push({
      code: "IMAGE_QUALITY_ADJUSTED",
      severity: "warning",
      message: `JPEG quality ${rawQuality} is below the minimum encoder quality; encoded at 0.01 (1%)`,
      phase: "raster",
    });
  }

  const scale = options.scale ?? 1;
  if (typeof scale !== "number" || !Number.isFinite(scale) || scale < MIN_SCALE || scale > MAX_SCALE) {
    throw new RangeError(`Image scale must be between ${MIN_SCALE} and ${MAX_SCALE}; received ${String(scale)}`);
  }

  const widthCss = options.width ?? defaultWidth;
  if (typeof widthCss !== "number" || !Number.isFinite(widthCss) || widthCss < 1 || widthCss > MAX_WIDTH) {
    throw new RangeError(`Image width must be between 1 and ${MAX_WIDTH} CSS pixels; received ${String(widthCss)}`);
  }

  const chromaSubsampling = options.chromaSubsampling ?? (quality >= 90 ? "4:4:4" : "4:2:0");
  if (chromaSubsampling !== "4:2:0" && chromaSubsampling !== "4:4:4") {
    throw new RangeError(`chromaSubsampling must be "4:2:0" or "4:4:4"; received ${String(chromaSubsampling)}`);
  }

  return {
    options: {
      format,
      widthCss,
      scale,
      quality,
      chromaSubsampling,
      background: options.background ?? "#ffffff",
    },
    diagnostics,
  };
}

/**
 * Encoded image returned by `renderImage`.
 *
 * @remarks
 * Byte exports are defensive copies. `dispose` revokes object URLs created
 * through this instance and invalidates later exports. Instances are
 * renderer-owned results and cannot be constructed directly.
 */
export class RenderedImage {
  /** Diagnostics retained from option normalization, snapshotting, and native rendering. */
  readonly diagnostics: readonly Diagnostic[];
  /** Encoded format. */
  readonly format: ImageFormat = "jpeg";
  /** MIME type of `bytes`. */
  readonly mimeType = "image/jpeg";
  private readonly objectUrls = new Set<string>();
  private disposed = false;

  private constructor(
    private readonly data: Uint8Array,
    /** Width in device pixels (CSS width multiplied by `scale`). */
    readonly width: number,
    /** Height in device pixels, derived from the laid-out content. */
    readonly height: number,
    diagnostics: readonly Diagnostic[],
  ) {
    this.diagnostics = Object.freeze([...diagnostics]);
  }

  /** @internal */
  static create(data: Uint8Array, width: number, height: number, diagnostics: readonly Diagnostic[] = []): RenderedImage {
    return new RenderedImage(data, width, height, diagnostics);
  }

  /** A defensive copy of the encoded bytes. */
  get bytes(): Uint8Array {
    return this.toUint8Array();
  }

  /** Returns a defensive copy of the encoded bytes. */
  toUint8Array(): Uint8Array {
    this.assertActive();
    return this.data.slice();
  }

  /** Returns a standalone copy suitable for storage or transfer APIs. */
  toArrayBuffer(): ArrayBuffer {
    return this.toUint8Array().buffer as ArrayBuffer;
  }

  /** Returns a new Blob typed with `mimeType`. */
  toBlob(): Blob {
    return new Blob([this.toArrayBuffer()], { type: this.mimeType });
  }

  /** Returns a `data:` URL, convenient for small images and `<img src>`. */
  toDataURL(): string {
    const bytes = this.toUint8Array();
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 16_384) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 16_384, bytes.length)));
    }
    return `data:${this.mimeType};base64,${btoa(binary)}`;
  }

  /**
   * Creates an object URL tracked by this image.
   *
   * @remarks Revoke long-lived URLs explicitly or let `dispose` revoke them.
   */
  createObjectURL(): string {
    const url = URL.createObjectURL(this.toBlob());
    this.objectUrls.add(url);
    return url;
  }

  /** Revokes an object URL previously created by this image. */
  revokeObjectURL(url: string): void {
    if (!this.objectUrls.delete(url)) return;
    URL.revokeObjectURL(url);
  }

  /** Starts a browser download and revokes its temporary object URL. */
  download(filename = "image.jpg"): void {
    const url = this.createObjectURL();
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    queueMicrotask(() => this.revokeObjectURL(url));
  }

  /** Revokes object URLs and invalidates byte exports. */
  dispose(): void {
    if (this.disposed) return;
    for (const url of this.objectUrls) URL.revokeObjectURL(url);
    this.objectUrls.clear();
    this.disposed = true;
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("RenderedImage has been disposed");
  }
}
