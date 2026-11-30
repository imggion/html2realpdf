# WASM ABI version 3

`html2realpdf_abi_version()` returns 3. The TypeScript bridge checks the exact
version before creating a context, so an older binary cannot silently ignore
PDF/A, associated-file, or image requests. Version 3 is additive: every ABI 2
export keeps its signature and behavior, and PDF output is byte-identical.

## PDF render options

The JSON render entrypoints additionally accept:

```json
{
  "conformance": "pdfa-3u",
  "attachments": [{
    "name": "invoice.xml",
    "dataPointer": 123456,
    "dataLength": 42,
    "mimeType": "application/xml",
    "relationship": "Data",
    "description": "Original invoice data",
    "modifiedAt": "D:20260909120000Z"
  }]
}
```

Page dimensions and the existing options remain required as before. Omit
conformance for ordinary PDFs. Attachments are optional in both modes.
Dates use canonical UTC PDF syntax and are optional. Unknown conformance or
relationship values fail JSON validation. Data is binary, never JSON/base64.

The caller allocates each selected byte range with `alloc`, copies it into
linear memory, and keeps it alive through the synchronous render. The native
boundary validates pointer-plus-length in a wider integer before dereferencing;
zero-length attachments may have pointer zero. JSON options and HTML input
ranges are also checked. Allocation ownership is never transferred to the
native context; callers free all input buffers even on failure.

## Image rendering (added in version 3)

```
render_html_to_image_with_context_json_options(context, html_ptr, html_len, options_ptr, options_len) -> handle
image_result_width(handle) -> u32
image_result_height(handle) -> u32
```

The options JSON is:

```json
{
  "cssProfile": "web",
  "image": {
    "format": "jpeg",
    "widthCss": 800,
    "scale": 2,
    "quality": 80,
    "chromaSubsampling": "4:2:0",
    "background": "#ffffff"
  }
}
```

- `widthCss` is the canvas width in CSS pixels (1–4096). Layout runs without
  a page fragmentainer, so the image is exactly as tall as the content and
  forced page breaks do not apply.
- `scale` is device pixels per CSS pixel (0.5–4).
- `quality` is the libjpeg integer quality (1–100). The JavaScript wrapper
  converts its public 0–1 value; the native side validates it again and
  never clamps.
- `chromaSubsampling` is optional; when omitted, quality 90 or above uses
  `4:4:4` and lower qualities use `4:2:0`.
- `background` is any supported CSS color; translucent backgrounds are first
  composited over white because JPEG has no alpha channel.

Image renders use the same result-handle shape as PDF renders: read status,
bytes, error text and diagnostics with the `pdf_result_*` accessors, read
pixel dimensions with `image_result_width` / `image_result_height`, and
release the handle with `pdf_result_free`.

Image statuses:

| Status | Meaning |
| --- | --- |
| `-7` | An image option is out of range or unsupported (format, quality, scale, width, subsampling, background). |
| `-8` | The output exceeds 16,777,216 pixels or 65,535 pixels on either side. |

Both statuses, like the existing input-limit statuses, leave the context and
instance usable.

Resources that cannot be rasterized produce warnings instead of errors:
`IMAGE_FORMAT_NOT_RASTERIZED` for embedded JPEG images (browser snapshots
convert them to PNG first), `SVG_NOT_RASTERIZED` for SVG that fails parsing
at raster time, and `IMAGE_DECODE_FAILED` for malformed PNG data. These
diagnostics use phase `raster`.

## Result handles

Every nonzero handle can be inspected for status, bytes, page count, error and
diagnostics, then released with `pdf_result_free`. Copy result views before
freeing handles or making any call that can grow memory. Font registrations
belong to the context; attachments belong exclusively to the individual render.
