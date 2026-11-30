//! Top-level HTML-to-PDF renderer orchestration.
//!
//! All parser, tree, layout, and display-list allocations live for one render.
//! Only the returned PDF byte slice is owned by the caller.

const std = @import("std");
const html = @import("html.zig");
const dom = @import("dom.zig");
const css = @import("css.zig");
const box = @import("box.zig");
const layout = @import("layout.zig");
const pagination = @import("pagination.zig");
const display_list = @import("display_list.zig");
const paged_media = @import("paged_media.zig");
const pdf = @import("pdf.zig");
const font = @import("font.zig");
const diagnostics = @import("diagnostics.zig");
const geometry = @import("geometry.zig");
const raster = @import("raster.zig");
const jpeg = @import("encode/jpeg.zig");
const svg = @import("svg.zig");

pub const Diagnostic = diagnostics.Diagnostic;
pub const serializeDiagnostics = diagnostics.serialize;

pub const CssProfile = enum { document, web, strict };
pub const MarginBoxName = paged_media.MarginBoxName;
pub const MarginBox = paged_media.MarginBox;
pub const PageMarginRule = paged_media.MarginRule;
pub const PageRule = pagination.PageRule;
pub const PageSelector = pagination.PageSelector;

pub const Options = struct {
    page_format: pagination.PageFormat = .a4,
    orientation: pagination.Orientation = .portrait,
    margins_points: pagination.Margins = .{},
    custom_page_width_points: ?f32 = null,
    custom_page_height_points: ?f32 = null,
    metadata: pdf.Metadata = .{},
    conformance: ?pdf.Conformance = null,
    attachments: []const pdf.Attachment = &.{},
    font_registry: ?*const font.Registry = null,
    css_profile: CssProfile = .document,
    margin_boxes: []const MarginBox = &.{},
    page_margin_rules: []const PageMarginRule = &.{},
    page_rules: []const PageRule = &.{},
};

pub const Error = error{
    UnsupportedCss,
    UnsupportedPositionedLayout,
    UnsupportedFloatLayout,
    UnsupportedDisplayLayout,
    UnsupportedTransform,
    UnsupportedPaintEffects,
    MissingGlyph,
};

pub const Result = struct {
    bytes: []u8,
    page_count: usize,
    diagnostics_json: []u8,

    pub fn deinit(self: *Result, allocator: std.mem.Allocator) void {
        allocator.free(self.bytes);
        allocator.free(self.diagnostics_json);
        self.* = undefined;
    }
};

pub fn renderHtml(
    output_allocator: std.mem.Allocator,
    source: []const u8,
    options: Options,
) !Result {
    if (options.conformance != null) {
        // Native callers can supply registries directly, bypassing WASM registration.
        if (options.font_registry) |registry| for (registry.fonts) |registered| {
            _ = try font.Metrics.parse(registered.data);
        };
    }
    var arena_state = std.heap.ArenaAllocator.init(output_allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var diagnostic_list = try std.ArrayList(diagnostics.Diagnostic).initCapacity(arena, 0);
    var shaping_cache: font.ShapingCache = .{};
    font.beginShapingScope(&shaping_cache);
    defer font.endShapingScope(&shaping_cache);

    const page_spec = if (options.custom_page_width_points != null and options.custom_page_height_points != null)
        pagination.PageSpec{
            .width_points = @max(options.custom_page_width_points.?, 1),
            .height_points = @max(options.custom_page_height_points.?, 1),
            .margins_points = options.margins_points,
        }
    else
        pagination.PageSpec.standard(
            options.page_format,
            options.orientation,
            options.margins_points,
        );

    if (options.conformance != null) {
        try pdf.pdfa.validatePage(page_spec.width_points, page_spec.height_points);
        for (options.page_rules) |rule| {
            try pdf.pdfa.validatePage(rule.width_points orelse page_spec.width_points, rule.height_points orelse page_spec.height_points);
        }
    }

    var laid_out = try layoutSource(arena, source, .{
        .page_spec = page_spec,
        .paged = true,
        .page_rules = options.page_rules,
        .font_registry = options.font_registry,
        .css_profile = options.css_profile,
        .diagnostics = &diagnostic_list,
    });
    defer laid_out.deinit(arena);

    var pages = try pagination.paginateWithRules(arena, &laid_out, page_spec, options.page_rules);
    defer pages.deinit(arena);

    var display = try display_list.build(arena, &pages);
    defer display.deinit(arena);
    try paged_media.appendMarginBoxes(
        arena,
        &display,
        options.margin_boxes,
        options.page_margin_rules,
        laid_out.page_names.items,
        laid_out.blank_pages.items,
        options.font_registry,
        shapingMode(options.css_profile),
    );

    const temporary_pdf = try pdf.writeWithOptions(arena, &display, .{
        .metadata = options.metadata,
        .conformance = options.conformance,
        .attachments = options.attachments,
        .font_registry = options.font_registry,
        .shaping_mode = shapingMode(options.css_profile),
    });
    const owned_pdf = try output_allocator.dupe(u8, temporary_pdf);
    errdefer output_allocator.free(owned_pdf);
    const diagnostics_json = try diagnostics.serialize(output_allocator, diagnostic_list.items);

    return .{
        .bytes = owned_pdf,
        .page_count = pages.page_count,
        .diagnostics_json = diagnostics_json,
    };
}

/// Raster output limits enforced before layout or pixel allocation.
pub const min_image_scale: f32 = 0.5;
pub const max_image_scale: f32 = 4;
pub const max_image_width_css: f32 = 4096;
pub const max_image_pixels: usize = raster.max_output_pixels;

pub const ImageFormat = enum { jpeg };
pub const ChromaSubsampling = jpeg.ChromaSubsampling;

pub const ImageOptions = struct {
    format: ImageFormat = .jpeg,
    /// CSS width of the canvas; the height follows the laid-out content.
    width_css: f32 = 800,
    /// Device pixels per CSS pixel.
    scale: f32 = 1,
    /// Encoder quality from 1 to 100 (libjpeg scale). Out-of-range values are
    /// rejected rather than clamped so caller unit mistakes surface.
    quality: u8 = 80,
    subsampling: ChromaSubsampling = .@"4:2:0",
    /// Opaque color under transparent content; JPEG has no alpha channel.
    background: geometry.Color = geometry.Color.white,
    font_registry: ?*const font.Registry = null,
    css_profile: CssProfile = .web,
};

pub const ImageError = error{
    InvalidImageWidth,
    InvalidImageScale,
    InvalidImageQuality,
    OutputImageTooLarge,
};

pub const ImageResult = struct {
    bytes: []u8,
    width: usize,
    height: usize,
    diagnostics_json: []u8,

    pub fn deinit(self: *ImageResult, allocator: std.mem.Allocator) void {
        allocator.free(self.bytes);
        allocator.free(self.diagnostics_json);
        self.* = undefined;
    }
};

/// Renders HTML into one auto-height image through the same layout and
/// display list as PDF output. Only the returned bytes and diagnostics are
/// owned by `output_allocator`.
pub fn renderHtmlToImage(
    output_allocator: std.mem.Allocator,
    source: []const u8,
    options: ImageOptions,
) !ImageResult {
    if (!std.math.isFinite(options.width_css) or options.width_css < 1 or options.width_css > max_image_width_css) return ImageError.InvalidImageWidth;
    if (!std.math.isFinite(options.scale) or options.scale < min_image_scale or options.scale > max_image_scale) return ImageError.InvalidImageScale;
    if (options.quality < 1 or options.quality > 100) return ImageError.InvalidImageQuality;

    var arena_state = std.heap.ArenaAllocator.init(output_allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var diagnostic_list = try std.ArrayList(diagnostics.Diagnostic).initCapacity(arena, 0);
    var shaping_cache: font.ShapingCache = .{};
    font.beginShapingScope(&shaping_cache);
    defer font.endShapingScope(&shaping_cache);

    const width_spec = pagination.PageSpec{
        .width_points = options.width_css * geometry.css_px_to_pdf_points,
        .height_points = options.width_css * geometry.css_px_to_pdf_points,
    };
    const laid_out = try layoutSource(arena, source, .{
        .page_spec = width_spec,
        .paged = false,
        .font_registry = options.font_registry,
        .css_profile = options.css_profile,
        .diagnostics = &diagnostic_list,
    });
    const pages = try pagination.paginateAutoHeight(arena, &laid_out, width_spec);
    const display = try display_list.build(arena, &pages);

    const size = raster.pageSize(&display, 0, options.scale);
    if (size.width > jpeg.max_dimension or size.height > jpeg.max_dimension or
        size.width * size.height > max_image_pixels) return ImageError.OutputImageTooLarge;

    const pixmap = try raster.renderPage(arena, &display, 0, .{
        .scale = options.scale,
        .font_registry = options.font_registry,
        .shaping_mode = shapingMode(options.css_profile),
        .diagnostics = &diagnostic_list,
    });
    const rgb = try raster.flattenToRgb(arena, pixmap, options.background);
    const bytes = switch (options.format) {
        .jpeg => try jpeg.encodeRgb(output_allocator, rgb, pixmap.width, pixmap.height, .{
            .quality = options.quality,
            .subsampling = options.subsampling,
            .density_dpi = @intFromFloat(@round(96 * options.scale)),
        }),
    };
    errdefer output_allocator.free(bytes);
    const diagnostics_json = try diagnostics.serialize(output_allocator, diagnostic_list.items);
    return .{ .bytes = bytes, .width = pixmap.width, .height = pixmap.height, .diagnostics_json = diagnostics_json };
}

fn shapingMode(profile: CssProfile) font.ShapingMode {
    return if (profile == .document) .identity else .harfbuzz;
}

const LayoutRequest = struct {
    page_spec: pagination.PageSpec,
    /// False lays out continuously for auto-height raster pages.
    paged: bool,
    page_rules: []const PageRule = &.{},
    font_registry: ?*const font.Registry,
    css_profile: CssProfile,
    diagnostics: *std.ArrayList(diagnostics.Diagnostic),
};

/// Parses, cascades, validates, and lays out `source` in the render arena.
/// Shared by PDF and raster output so both consume the same fragments.
fn layoutSource(arena: std.mem.Allocator, source: []const u8, request: LayoutRequest) !layout.LayoutDocument {
    const tokens = try html.Tokenizer.tokenizeHtml(arena, source);
    var document = try dom.Parser.parse(arena, source, tokens.items);
    const page_spec = request.page_spec;

    const styles = try css.styleArrayFromDocumentWithContext(arena, &document, .{
        .viewport_width = page_spec.contentWidthCssPx(),
        .viewport_height = page_spec.contentHeightCssPx(),
        .diagnostics = request.diagnostics,
    });
    const profile = request.css_profile;
    if (profile == .strict and request.diagnostics.items.len > 0) return Error.UnsupportedCss;
    for (styles) |style| {
        if (!style.layout_supported) return Error.UnsupportedDisplayLayout;
        if ((style.display == .flex or style.display == .inlineFlex) and profile == .document) return Error.UnsupportedDisplayLayout;
        if ((style.display == .grid or style.display == .inlineGrid) and profile == .document) return Error.UnsupportedDisplayLayout;
        if (style.position != .static and profile == .document) return Error.UnsupportedPositionedLayout;
        if (style.float_direction != .none and profile == .document) return Error.UnsupportedFloatLayout;
        if (style.transform.len > 0 and profile == .document) return Error.UnsupportedTransform;
        if (profile == .document and
            (!std.ascii.eqlIgnoreCase(style.background_image, "none") or
                !std.ascii.eqlIgnoreCase(style.box_shadow, "none") or
                !std.ascii.eqlIgnoreCase(style.text_shadow, "none"))) return Error.UnsupportedPaintEffects;
    }
    var tree = try box.Builder.build(arena, &document, styles, document.root);
    try validateGlyphCoverage(&tree, request.font_registry);
    try validateReplacedSources(arena, &document, &tree, request.diagnostics);

    const laid_out = try layout.layout(arena, &tree, &document, .{
        .content_width = page_spec.contentWidthCssPx(),
        .page_height = if (request.paged) page_spec.contentHeightCssPx() else null,
        .font_registry = request.font_registry,
        .shaping_mode = shapingMode(profile),
        .atomic_inline_baselines = profile != .document,
        .web_sizing = profile != .document,
        .page_spec = if (request.paged) page_spec else null,
        .page_rules = request.page_rules,
    });
    try reportExternalBackgrounds(arena, &laid_out, request.diagnostics);
    return laid_out;
}

/// Checks replaced-element sources that only HTML strings rendered without a
/// browser can carry; browser snapshots always embed validated data URLs.
///
/// Inline `<svg>` subtrees cannot fall back to browser rasterization, so one
/// that fails validation keeps its layout box, paints nothing, and is
/// reported. Callers map the codes onto their policies:
/// `INLINE_SVG_UNSUPPORTED` (valid SVG outside the native subset),
/// `INLINE_SVG_INVALID` (malformed or over the size limits), and
/// `RESOURCE_OMITTED` (an `<img>` whose `src` is not embedded data; the core
/// never fetches).
fn validateReplacedSources(
    arena: std.mem.Allocator,
    document: *const dom.Document,
    tree: *box.BoxTree,
    collector: *std.ArrayList(diagnostics.Diagnostic),
) !void {
    for (tree.boxes.items) |*source_box| {
        if (source_box.kind != .replaced) continue;
        const source = source_box.replaced_source orelse {
            const node_id = source_box.node orelse continue;
            const element = switch (document.nodes.items[node_id].kind) {
                .element => |value| value,
                else => continue,
            };
            const src = elementAttribute(element, "src") orelse continue;
            if (src.len == 0 or display_list.isEmbeddedImageSource(src)) continue;
            source_box.replaced_source = "";
            try collector.append(arena, .{
                .code = "RESOURCE_OMITTED",
                .severity = .warning,
                .message = try std.fmt.allocPrint(arena, "Image resource is not embedded data and was omitted: {s}", .{src}),
                .phase = .paint,
            });
            continue;
        };
        if (!svg.isMarkup(source)) continue;

        var parsed = svg.parseSource(arena, source) catch |err| {
            if (err == error.OutOfMemory) return error.OutOfMemory;
            source_box.replaced_source = "";
            const unsupported = err == svg.Error.UnsupportedSvg;
            try collector.append(arena, .{
                .code = if (unsupported) "INLINE_SVG_UNSUPPORTED" else "INLINE_SVG_INVALID",
                .severity = .warning,
                .message = if (unsupported)
                    "Inline SVG uses features outside the native vector subset and was omitted"
                else
                    "Inline SVG is malformed or exceeds the SVG limits and was omitted",
                .phase = .paint,
            });
            continue;
        };
        parsed.deinit(arena);
    }
}

fn reportExternalBackgrounds(
    arena: std.mem.Allocator,
    laid_out: *const layout.LayoutDocument,
    collector: *std.ArrayList(diagnostics.Diagnostic),
) !void {
    var reported: std.StringHashMapUnmanaged(void) = .empty;
    for (laid_out.fragments.items) |fragment| {
        const url = display_list.firstExternalBackground(fragment.background_image) orelse continue;
        const entry = try reported.getOrPut(arena, url);
        if (entry.found_existing) continue;
        try collector.append(arena, .{
            .code = "RESOURCE_OMITTED",
            .severity = .warning,
            .message = try std.fmt.allocPrint(arena, "Background image is not embedded data and was omitted: {s}", .{url}),
            .phase = .paint,
        });
    }
}

fn elementAttribute(element: dom.Element, name: []const u8) ?[]const u8 {
    for (element.attributes) |attribute| {
        if (std.ascii.eqlIgnoreCase(attribute.name, name)) return attribute.value;
    }
    return null;
}

fn validateGlyphCoverage(tree: *const box.BoxTree, registry: ?*const font.Registry) Error!void {
    for (tree.boxes.items) |source_box| {
        const text = source_box.text orelse continue;
        var iterator = font.Utf8Iterator{ .bytes = text };
        while (iterator.next() catch return Error.MissingGlyph) |codepoint| {
            if (isCssControlWhitespace(codepoint)) continue;
            if (font.resolveForCodepoint(registry, source_box.style.font_family, source_box.style.font_weight, source_box.style.font_style, codepoint) == null) return Error.MissingGlyph;
        }
    }
}

fn isCssControlWhitespace(codepoint: u21) bool {
    return codepoint == '\t' or codepoint == '\n' or codepoint == '\r' or codepoint == 0x0C;
}

test "render HTML into a real PDF byte stream" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<html><body><h1>Invoice</h1><p>Selectable text output.</p></body></html>",
        .{ .margins_points = .{ .top = 36, .right = 36, .bottom = 36, .left = 36 } },
    );
    defer result.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 1), result.page_count);
    try std.testing.expect(std.mem.startsWith(u8, result.bytes, "%PDF-1.7"));
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Type0") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/ToUnicode") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
}

test "ignore non-painted CSS control whitespace during glyph validation" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<p>\n\tselectable text\r\n</p>",
        .{},
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.startsWith(u8, result.bytes, "%PDF-1.7"));
}

test "reject positioned and floating layout instead of silently misrendering" {
    const allocator = std.testing.allocator;
    try std.testing.expectError(
        Error.UnsupportedPositionedLayout,
        renderHtml(allocator, "<div style=\"position:absolute\">no</div>", .{}),
    );
    try std.testing.expectError(
        Error.UnsupportedFloatLayout,
        renderHtml(allocator, "<div style=\"float:left\">no</div>", .{}),
    );
    try std.testing.expectError(
        Error.UnsupportedDisplayLayout,
        renderHtml(allocator, "<div style=\"display:flex\">no</div>", .{}),
    );
    try std.testing.expectError(
        Error.UnsupportedTransform,
        renderHtml(allocator, "<div style=\"transform:translateX(10px)\">no</div>", .{}),
    );
    try std.testing.expectError(
        Error.UnsupportedPaintEffects,
        renderHtml(allocator, "<div style=\"background-image:linear-gradient(red,blue)\">no</div>", .{}),
    );
    try std.testing.expectError(
        Error.MissingGlyph,
        renderHtml(allocator, "<p>Unsupported emoji 😀</p>", .{}),
    );
}

test "render Web positioned layout as native PDF content" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<div style='position:relative;width:200px;height:100px'>" ++
            "<span style='position:absolute;right:10px;top:12px'>positioned</span></div>",
        .{ .css_profile = .web },
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.startsWith(u8, result.bytes, "%PDF-1.7"));
}

test "render Web 2D transforms as native PDF matrices" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<a href='https://example.com/transform' style='display:block;width:120px;height:40px;transform:translate(20px,10px) rotate(12deg);transform-origin:left top;background:#2563eb;color:white'>matrix</a>",
        .{ .css_profile = .web },
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.startsWith(u8, result.bytes, "%PDF-1.7"));
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Link") != null);
}

test "render Web gradient backgrounds as native PDF shadings" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<div style='width:240px;height:100px;border-radius:12px;background:linear-gradient(120deg,#2563eb 0%,#7c3aed 55%,#db2777 100%) no-repeat'>gradient</div>",
        .{ .css_profile = .web },
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/ShadingType 2") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
}

test "render Web PNG data URL backgrounds as scoped image objects" {
    const allocator = std.testing.allocator;
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X1y8WQAAAABJRU5ErkJggg==";
    const source = try std.fmt.allocPrint(allocator, "<div style=\"width:120px;height:70px;background-image:url('{s}');background-size:20px 20px;background-repeat:space round\"></div>", .{png});
    defer allocator.free(source);
    var result = try renderHtml(allocator, source, .{ .css_profile = .web });
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") != null);
}

test "render Web shadows and nested opacity as native PDF effects" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<div style='width:220px;height:90px;opacity:.65;border-radius:14px;background:#fff;box-shadow:0 10px 24px rgba(15,23,42,.35),inset 0 0 6px #2563eb'>" ++
            "<strong style='opacity:.7;text-shadow:2px 3px 4px rgba(0,0,0,.45)'>native effects</strong></div>",
        .{ .css_profile = .web },
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Group << /S /Transparency /I true") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Artifact BMC") == null); // compressed page/form content
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
}

test "render Web floats and clear as native PDF content" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<div><div style='float:left;width:80px;height:60px;background:#fee2e2'>float</div><p>flowing selectable text</p><p style='clear:both'>clear</p></div>",
        .{ .css_profile = .web },
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.startsWith(u8, result.bytes, "%PDF-1.7"));
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
}

test "return structured diagnostics for ignored CSS declarations" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<p style=\"filter:blur(2px); color:#123456\">diagnostic</p>",
        .{},
    );
    defer result.deinit(allocator);

    try std.testing.expect(std.mem.indexOf(u8, result.diagnostics_json, "\"code\":\"UNSUPPORTED_CSS_PROPERTY\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.diagnostics_json, "\"property\":\"filter\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.diagnostics_json, "\"phase\":\"computed\"") != null);
}

test "strict profile rejects unsupported native declarations" {
    try std.testing.expectError(
        Error.UnsupportedCss,
        renderHtml(
            std.testing.allocator,
            "<p style=\"filter:blur(2px);color:red\">strict</p>",
            .{ .css_profile = .strict },
        ),
    );
}

test "preserve CSS alpha as a native PDF graphics state" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<p style=\"background:rgba(255, 0, 0, 0.5);color:rgba(0, 0, 255, 0.75)\">alpha</p>",
        .{},
    );
    defer result.deinit(allocator);

    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/ExtGState <<") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/ca 0.5000 /CA 0.5000") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/ca 0.7500 /CA 0.7500") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
}

test "render anchor elements as PDF link annotations" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<p>Visit <a href=\"https://example.com/docs\">the docs</a>.</p>",
        .{},
    );
    defer result.deinit(allocator);

    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Link") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "https://example.com/docs") != null);
}

test "reject unsafe and unresolved PDF link annotations in the core renderer" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        \\ <p>
        \\   <a href="https://safe.example/report">safe</a>
        \\   <a href="mailto:owner@example.com">mail</a>
        \\   <a href="mailto:?subject=Report">mail query</a>
        \\   <a href="/relative/report">relative</a>
        \\   <a href="http://[]">malformed host</a>
        \\   <a href="javascript:alert(1)">script</a>
        \\   <a href="file:///etc/passwd">file</a>
        \\ </p>
    ,
        .{},
    );
    defer result.deinit(allocator);

    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "https://safe.example/report") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "mailto:owner@example.com") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "mailto:?subject=Report") != null);
    const rejected = [_][]const u8{ "/relative/report", "http://[]", "javascript:alert", "file:///etc/passwd" };
    for (rejected) |value| {
        try std.testing.expect(std.mem.indexOf(u8, result.bytes, value) == null);
    }
}

test "write ASCII and Unicode document metadata" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(allocator, "<p>metadata</p>", .{
        .metadata = .{ .title = "Fattura €", .author = "Example Author" },
    });
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Author (Example Author)") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Title <FEFF") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Info ") != null);
}

test "resolve and embed a registered TrueType font family" {
    const allocator = std.testing.allocator;
    const registered = [_]font.RegisteredFont{.{
        .family = "Custom Report",
        .postscript_name = "CustomReport-Regular",
        .data = font.Face.regular.bytes(),
    }};
    const registry = font.Registry{ .fonts = &registered };
    var result = try renderHtml(
        allocator,
        "<p style=\"font-family:'Custom Report'\">custom font</p>",
        .{ .font_registry = &registry },
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "HREALP+CustomReport-Regular") != null);
}

test "split one text node across registered per-glyph fallback fonts" {
    const allocator = std.testing.allocator;
    const uppercase = [_]font.UnicodeRange{.{ .start = 'A', .end = 'Z' }};
    const registered = [_]font.RegisteredFont{
        .{
            .family = "Primary Latin",
            .postscript_name = "PrimaryLatin-Regular",
            .data = font.Face.regular.bytes(),
            .unicode_ranges = &uppercase,
        },
        .{
            .family = "Fallback Full",
            .postscript_name = "FallbackFull-Regular",
            .data = font.Face.regular.bytes(),
        },
    };
    const registry = font.Registry{ .fonts = &registered };
    var result = try renderHtml(
        allocator,
        "<p style=\"font-family:'Primary Latin','Fallback Full'\">Aé</p>",
        .{ .font_registry = &registry },
    );
    defer result.deinit(allocator);

    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "HREALP+PrimaryLatin-Regular") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "HREALP+FallbackFull-Regular") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
}

test "render semantic bold and italic text with distinct PDF fonts" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<p><strong>bold</strong> and <em>italic</em></p>",
        .{},
    );
    defer result.deinit(allocator);

    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/CMapName /NotoSans-Bold-UCS") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/CMapName /NotoSans-Italic-UCS") != null);
}

test "render list markers as native PDF text" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<ul><li>alpha</li></ul><ol><li>one</li><li>two</li></ol>",
        .{},
    );
    defer result.deinit(allocator);

    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "> <2022>") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "> <0031>") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "> <0032>") != null);
}

test "embed JPEG data URLs as PDF image objects" {
    const allocator = std.testing.allocator;
    const jpeg_bytes = [_]u8{
        0xFF, 0xD8,
        0xFF, 0xC0,
        0x00, 0x0B,
        0x08, 0x00,
        0x02, 0x00,
        0x03, 0x03,
        0x01, 0x11,
        0x00,
    };
    const encoded_len = std.base64.standard.Encoder.calcSize(jpeg_bytes.len);
    const encoded = try allocator.alloc(u8, encoded_len);
    defer allocator.free(encoded);
    _ = std.base64.standard.Encoder.encode(encoded, &jpeg_bytes);
    const source = try std.fmt.allocPrint(
        allocator,
        "<img src=\"data:image/jpeg;base64,{s}\" width=\"30\" height=\"20\">",
        .{encoded},
    );
    defer allocator.free(source);

    var result = try renderHtml(allocator, source, .{});
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/DCTDecode") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Im1 ") != null);
}

test "embed transparent PNG data URLs with a PDF soft mask" {
    const allocator = std.testing.allocator;
    const source = "<img src=\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X1y8WQAAAABJRU5ErkJggg==\" width=\"30\" height=\"20\">";
    var result = try renderHtml(allocator, source, .{});
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/FlateDecode") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/SMask") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Im1 ") != null);
}

test "render supported SVG data URLs as vector PDF forms" {
    const allocator = std.testing.allocator;
    const svg_source = "<svg viewBox='0 0 80 40'><rect x='2' y='2' width='76' height='36' rx='8' fill='#dbeafe' stroke='#2563eb' stroke-width='4'/><path d='M12 28 C28 4 50 36 68 12' fill='none' stroke='#7c3aed' stroke-width='5'/></svg>";
    const encoded_len = std.base64.standard.Encoder.calcSize(svg_source.len);
    const encoded = try allocator.alloc(u8, encoded_len);
    defer allocator.free(encoded);
    _ = std.base64.standard.Encoder.encode(encoded, svg_source);
    const html_source = try std.fmt.allocPrint(
        allocator,
        "<p>Selectable sibling</p><img src=\"data:image/svg+xml;base64,{s}\" width=\"160\" height=\"80\">",
        .{encoded},
    );
    defer allocator.free(html_source);
    var result = try renderHtml(allocator, html_source, .{ .css_profile = .web });
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Form") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/ToUnicode") != null);
}

test "render named pages with distinct PDF media boxes" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<div style='height:20px;page:Report'>REPORT</div><div style='height:20px;page:Summary'>SUMMARY</div>",
        .{
            .css_profile = .web,
            .custom_page_width_points = 150,
            .custom_page_height_points = 75,
            .page_rules = &.{
                .{ .selector = .{ .name = "Report" }, .width_points = 150, .height_points = 75 },
                .{ .selector = .{ .name = "Summary" }, .width_points = 225, .height_points = 90 },
            },
        },
    );
    defer result.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 2), result.page_count);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/MediaBox [0 0 150.000 75.000]") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/MediaBox [0 0 225.000 90.000]") != null);
}

test "render named page height as the layout fragmentainer extent" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<div style='height:20px;page:Report'>REPORT</div>" ++
            "<section style='page:Summary'>" ++
            "<div style='height:70px;break-inside:avoid'>SUMMARY ONE</div>" ++
            "<div style='height:70px;break-inside:avoid'>SUMMARY TWO</div>" ++
            "<div style='height:70px;break-inside:avoid'>SUMMARY THREE</div></section>",
        .{
            .css_profile = .web,
            .custom_page_width_points = 150,
            .custom_page_height_points = 75,
            .page_rules = &.{
                .{ .selector = .{ .name = "Report" }, .width_points = 150, .height_points = 75 },
                .{ .selector = .{ .name = "Summary" }, .width_points = 225, .height_points = 120 },
            },
        },
    );
    defer result.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 3), result.page_count);
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, result.bytes, "/MediaBox [0 0 150.000 75.000]"));
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, result.bytes, "/MediaBox [0 0 225.000 120.000]"));
}

test "render pseudo page width as the inline layout extent" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<p style='margin:0;font-size:16px;line-height:20px'>MMMMMM MMMMMM MMMMMM MMMMMM MMMMMM MMMMMM</p>",
        .{
            .css_profile = .web,
            .custom_page_width_points = 75,
            .custom_page_height_points = 30,
            .page_rules = &.{
                .{ .selector = .{ .left = true }, .width_points = 150, .height_points = 30 },
            },
        },
    );
    defer result.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 2), result.page_count);
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, result.bytes, "/MediaBox [0 0 75.000 30.000]"));
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, result.bytes, "/MediaBox [0 0 150.000 30.000]"));
}

test "render forced blank pages with blank page geometry" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<div style='height:20px'>FIRST</div><div style='height:20px;break-before:right'>THIRD</div>",
        .{
            .css_profile = .web,
            .custom_page_width_points = 75,
            .custom_page_height_points = 75,
            .page_rules = &.{
                .{ .selector = .{ .blank = true }, .width_points = 150, .height_points = 112.5 },
            },
        },
    );
    defer result.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 3), result.page_count);
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, result.bytes, "/MediaBox [0 0 75.000 75.000]"));
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, result.bytes, "/MediaBox [0 0 150.000 112.500]"));
}

test "PDF/A rejects invalid native fonts and page rules before layout" {
    const allocator = std.testing.allocator;
    const registry = font.Registry{ .fonts = &.{.{ .family = "Invalid", .postscript_name = "Invalid", .data = "" }} };
    try std.testing.expectError(error.InvalidFont, renderHtml(allocator, "<p>x</p>", .{ .conformance = .@"pdfa-3u", .font_registry = &registry }));
    try std.testing.expectError(error.PdfaInvalidPageSize, renderHtml(allocator, "<p>x</p>", .{ .conformance = .@"pdfa-3u", .custom_page_width_points = std.math.inf(f32), .custom_page_height_points = 800 }));
    try std.testing.expectError(error.PdfaInvalidPageSize, renderHtml(allocator, "<p>x</p>", .{ .conformance = .@"pdfa-3u", .page_rules = &.{.{ .height_points = 14401 }} }));
}

test "render HTML into an auto-height JPEG" {
    const allocator = std.testing.allocator;
    var result = try renderHtmlToImage(
        allocator,
        "<div style='padding:20px;background:#2563eb;color:white;border-radius:12px'><h1 style='margin:0'>Image</h1><p style='margin:8px 0 0'>Rendered to pixels.</p></div>",
        .{ .width_css = 320, .scale = 2 },
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.startsWith(u8, result.bytes, &.{ 0xFF, 0xD8, 0xFF, 0xE0 }));
    try std.testing.expectEqual(@as(usize, 640), result.width);
    try std.testing.expect(result.height > 100 and result.height < 400);
    try std.testing.expectEqualStrings("[]", result.diagnostics_json);
}

test "auto-height images ignore forced page breaks" {
    const allocator = std.testing.allocator;
    var result = try renderHtmlToImage(
        allocator,
        "<div style='height:40px'>one</div><div style='height:40px;break-before:page'>two</div>",
        .{ .width_css = 100 },
    );
    defer result.deinit(allocator);
    try std.testing.expectEqual(@as(usize, 80), result.height);
}

test "reject invalid raster options without clamping" {
    const allocator = std.testing.allocator;
    try std.testing.expectError(ImageError.InvalidImageQuality, renderHtmlToImage(allocator, "<p>x</p>", .{ .quality = 0 }));
    try std.testing.expectError(ImageError.InvalidImageQuality, renderHtmlToImage(allocator, "<p>x</p>", .{ .quality = 101 }));
    try std.testing.expectError(ImageError.InvalidImageScale, renderHtmlToImage(allocator, "<p>x</p>", .{ .scale = 8 }));
    try std.testing.expectError(ImageError.InvalidImageScale, renderHtmlToImage(allocator, "<p>x</p>", .{ .scale = std.math.nan(f32) }));
    try std.testing.expectError(ImageError.InvalidImageWidth, renderHtmlToImage(allocator, "<p>x</p>", .{ .width_css = 5000 }));
    try std.testing.expectError(ImageError.OutputImageTooLarge, renderHtmlToImage(allocator, "<div style='height:70000px'></div>", .{ .width_css = 100 }));
}

test "JPEG images inside HTML produce a raster diagnostic instead of an error" {
    const allocator = std.testing.allocator;
    const jpeg_bytes = [_]u8{ 0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x02, 0x00, 0x03, 0x03, 0x01, 0x11, 0x00 };
    var encoded: [std.base64.standard.Encoder.calcSize(jpeg_bytes.len)]u8 = undefined;
    _ = std.base64.standard.Encoder.encode(&encoded, &jpeg_bytes);
    const source = try std.fmt.allocPrint(allocator, "<img src=\"data:image/jpeg;base64,{s}\" width=\"30\" height=\"20\">", .{encoded});
    defer allocator.free(source);
    var result = try renderHtmlToImage(allocator, source, .{ .width_css = 60 });
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.diagnostics_json, "\"code\":\"IMAGE_FORMAT_NOT_RASTERIZED\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.diagnostics_json, "\"phase\":\"raster\"") != null);
}

const InlineSvgProbe = struct {
    arena_state: std.heap.ArenaAllocator,
    laid_out: layout.LayoutDocument,
    diagnostics: std.ArrayList(diagnostics.Diagnostic),

    fn init(source: []const u8, profile: CssProfile, width_css: f32) !InlineSvgProbe {
        var probe = InlineSvgProbe{
            .arena_state = std.heap.ArenaAllocator.init(std.testing.allocator),
            .laid_out = undefined,
            .diagnostics = .empty,
        };
        errdefer probe.arena_state.deinit();
        const arena = probe.arena_state.allocator();
        const spec = pagination.PageSpec{
            .width_points = width_css * geometry.css_px_to_pdf_points,
            .height_points = width_css * geometry.css_px_to_pdf_points,
        };
        probe.laid_out = try layoutSource(arena, source, .{
            .page_spec = spec,
            .paged = false,
            .font_registry = null,
            .css_profile = profile,
            .diagnostics = &probe.diagnostics,
        });
        return probe;
    }

    fn deinit(self: *InlineSvgProbe) void {
        self.arena_state.deinit();
    }

    /// Replaced fragments in document order.
    fn replaced(self: *const InlineSvgProbe, index: usize) !layout.Fragment {
        var seen: usize = 0;
        for (self.laid_out.fragments.items) |fragment| {
            if (fragment.kind != .replaced) continue;
            if (seen == index) return fragment;
            seen += 1;
        }
        return error.TestExpectedReplacedFragment;
    }

    fn hasText(self: *const InlineSvgProbe, needle: []const u8) bool {
        for (self.laid_out.fragments.items) |fragment| {
            const text = fragment.text orelse continue;
            if (std.mem.indexOf(u8, text, needle) != null) return true;
        }
        return false;
    }

    fn hasDiagnostic(self: *const InlineSvgProbe, code: []const u8) bool {
        for (self.diagnostics.items) |item| {
            if (std.mem.eql(u8, item.code, code)) return true;
        }
        return false;
    }

    fn contentSize(fragment: layout.Fragment) [2]f32 {
        const rect = fragment.image_content_rect orelse fragment.rect;
        return .{ rect.width, rect.height };
    }
};

test "inline SVG is one replaced element and its text never enters the page flow" {
    var probe = try InlineSvgProbe.init(
        "<div style='width:300px'><p>Before</p><svg width='40' height='20' viewBox='0 0 40 20'>" ++
            "<title>Hidden title</title><rect width='40' height='20' fill='#ff0000'/>" ++
            "<text x='2' y='14'>Leaked label</text></svg><p>After</p></div>",
        .web,
        400,
    );
    defer probe.deinit();

    try std.testing.expect(probe.hasText("Before") and probe.hasText("After"));
    try std.testing.expect(!probe.hasText("Leaked") and !probe.hasText("Hidden"));
    const fragment = try probe.replaced(0);
    const source = fragment.image_source.?;
    try std.testing.expect(svg.isMarkup(source));
    try std.testing.expectEqual([2]f32{ 40, 20 }, InlineSvgProbe.contentSize(fragment));

    var document = try svg.parseSource(std.testing.allocator, source);
    defer document.deinit(std.testing.allocator);
    try std.testing.expectEqual(@as(usize, 1), document.shapes.items.len);
    try std.testing.expectEqual(@as(usize, 1), document.texts.items.len);
    try std.testing.expectEqual(@as(usize, 0), probe.diagnostics.items.len);
}

test "inline SVG size follows attributes, viewBox, and author CSS" {
    var probe = try InlineSvgProbe.init(
        "<div style='width:300px'>" ++
            "<div><svg viewBox='0 0 200 100'><rect width='1' height='1'/></svg></div>" ++
            "<div><svg width='120' viewBox='0 0 200 100'><rect width='1' height='1'/></svg></div>" ++
            "<div><svg height='50' viewBox='0 0 200 100'><rect width='1' height='1'/></svg></div>" ++
            "<div><svg style='width:50%' viewBox='0 0 200 100'><rect width='1' height='1'/></svg></div>" ++
            "<div><svg width='100%' height='80' viewBox='0 0 200 100'><rect width='1' height='1'/></svg></div>" ++
            "<div><svg width='24' height='24' style='width:12px;height:12px'><rect width='1' height='1'/></svg></div>" ++
            "<div><svg viewBox='0 0 120 32' style='height:16px;width:auto'><rect width='1' height='1'/></svg></div>" ++
            "</div>",
        .web,
        400,
    );
    defer probe.deinit();

    // viewBox only: fills the container, height from the ratio.
    try std.testing.expectEqual([2]f32{ 300, 150 }, InlineSvgProbe.contentSize(try probe.replaced(0)));
    // One dimension: the other follows the viewBox ratio.
    try std.testing.expectEqual([2]f32{ 120, 60 }, InlineSvgProbe.contentSize(try probe.replaced(1)));
    try std.testing.expectEqual([2]f32{ 100, 50 }, InlineSvgProbe.contentSize(try probe.replaced(2)));
    // CSS width with the viewBox ratio.
    try std.testing.expectEqual([2]f32{ 150, 75 }, InlineSvgProbe.contentSize(try probe.replaced(3)));
    // Percentage attribute plus a fixed height, like browsers.
    try std.testing.expectEqual([2]f32{ 300, 80 }, InlineSvgProbe.contentSize(try probe.replaced(4)));
    // Author CSS overrides the presentation attributes.
    try std.testing.expectEqual([2]f32{ 12, 12 }, InlineSvgProbe.contentSize(try probe.replaced(5)));
    // A CSS height keeps the viewBox ratio instead of filling the container.
    try std.testing.expectEqual([2]f32{ 60, 16 }, InlineSvgProbe.contentSize(try probe.replaced(6)));
}

test "inline SVG paints resolve currentColor, classes, and var() through the cascade" {
    var probe = try InlineSvgProbe.init(
        "<style>.chart{--brand:#00ff00}.chart .bar{fill:var(--brand);stroke-width:2}.icon{color:#0000ff}" ++
            ".label{font-size:0.75rem;font-weight:700}</style>" ++
            "<div class='chart' style='font-family:\"Noto Sans\",sans-serif'><svg class='icon' width='20' height='10' viewBox='0 0 20 10'>" ++
            "<rect class='bar' width='5' height='10'/><rect x='5' width='5' height='10' fill='currentColor'/>" ++
            "<rect x='10' width='5' height='10' style='fill:#ff0000' fill='#000000'/>" ++
            "<text class='label' x='0' y='9'>A</text></svg></div>",
        .strict,
        200,
    );
    defer probe.deinit();

    // SVG properties are recorded for the SVG, not reported as unsupported HTML CSS.
    try std.testing.expectEqual(@as(usize, 0), probe.diagnostics.items.len);
    var document = try svg.parseSource(std.testing.allocator, (try probe.replaced(0)).image_source.?);
    defer document.deinit(std.testing.allocator);
    const shapes = document.shapes.items;
    try std.testing.expectEqual(@as(usize, 3), shapes.len);
    try std.testing.expectEqual(geometry.Color{ .red = 0, .green = 1, .blue = 0 }, shapes[0].style.fill.?);
    try std.testing.expectEqual(@as(f32, 2), shapes[0].style.stroke_width);
    try std.testing.expectEqual(geometry.Color{ .red = 0, .green = 0, .blue = 1 }, shapes[1].style.fill.?);
    // Inline style beats the presentation attribute.
    try std.testing.expectEqual(geometry.Color{ .red = 1, .green = 0, .blue = 0 }, shapes[2].style.fill.?);
    // rem units arrive as computed px.
    const text_style = document.texts.items[0].style;
    try std.testing.expectEqual(@as(f32, 12), text_style.font_size);
    try std.testing.expectEqual(svg.FontWeight.bold, text_style.font_weight);
    try std.testing.expectEqualStrings("\"Noto Sans\",sans-serif", text_style.font_family.slice());
}

test "inline SVG participates in flex and grid layout" {
    var probe = try InlineSvgProbe.init(
        "<div style='display:flex;width:300px;gap:10px'><svg width='40' height='30' viewBox='0 0 40 30'><rect width='1' height='1'/></svg>" ++
            "<div style='flex:1'>text</div></div>" ++
            "<div style='display:grid;grid-template-columns:100px 1fr;width:300px'><div>cell</div>" ++
            "<svg viewBox='0 0 10 5' style='width:100%;display:block'><rect width='1' height='1'/></svg></div>",
        .web,
        400,
    );
    defer probe.deinit();

    const flex_item = try probe.replaced(0);
    try std.testing.expectEqual([2]f32{ 40, 30 }, InlineSvgProbe.contentSize(flex_item));
    try std.testing.expectApproxEqAbs(@as(f32, 0), flex_item.rect.x, 0.01);
    const grid_item = try probe.replaced(1);
    try std.testing.expectApproxEqAbs(@as(f32, 100), grid_item.rect.x, 0.01);
    try std.testing.expectEqual([2]f32{ 200, 100 }, InlineSvgProbe.contentSize(grid_item));
}

test "unsupported and malformed inline SVG keep their box, paint nothing, and are reported" {
    var probe = try InlineSvgProbe.init(
        "<svg width='20' height='20'><foreignObject width='20' height='20'><div>Leaked html</div></foreignObject></svg>" ++
            "<svg width='30' height='10' viewBox='0 0 0 0'><rect width='1' height='1'/></svg>",
        .document,
        200,
    );
    defer probe.deinit();

    try std.testing.expect(!probe.hasText("Leaked"));
    try std.testing.expect(probe.hasDiagnostic("INLINE_SVG_UNSUPPORTED"));
    try std.testing.expect(probe.hasDiagnostic("INLINE_SVG_INVALID"));
    const unsupported = try probe.replaced(0);
    try std.testing.expectEqualStrings("", unsupported.image_source.?);
    try std.testing.expectEqual([2]f32{ 20, 20 }, InlineSvgProbe.contentSize(unsupported));
    try std.testing.expectEqualStrings("", (try probe.replaced(1)).image_source.?);

    // The omitted SVG neither fails the PDF nor paints a placeholder.
    const allocator = std.testing.allocator;
    var result = try renderHtml(allocator, "<svg width='20' height='20'><foreignObject/></svg><p>ok</p>", .{});
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.diagnostics_json, "INLINE_SVG_UNSUPPORTED") != null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Form") == null);
}

test "inline SVG renders as a native PDF form and as raster pixels" {
    const allocator = std.testing.allocator;
    const source = "<div style='margin:0'><svg width='20' height='10' viewBox='0 0 20 10'><rect width='10' height='10' fill='#ff0000'/>" ++
        "<rect x='10' width='10' height='10' fill='#0000ff'/></svg></div>";
    var pdf_result = try renderHtml(allocator, source, .{});
    defer pdf_result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, pdf_result.bytes, "/Subtype /Form") != null);

    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var collector: std.ArrayList(diagnostics.Diagnostic) = .empty;
    const spec = pagination.PageSpec{ .width_points = 20 * geometry.css_px_to_pdf_points, .height_points = 20 * geometry.css_px_to_pdf_points };
    const laid_out = try layoutSource(arena, "<body style='margin:0'>" ++ source ++ "</body>", .{
        .page_spec = spec,
        .paged = false,
        .font_registry = null,
        .css_profile = .web,
        .diagnostics = &collector,
    });
    const pages = try pagination.paginateAutoHeight(arena, &laid_out, spec);
    const display = try display_list.build(arena, &pages);
    const pixmap = try raster.renderPage(arena, &display, 0, .{ .scale = 1, .font_registry = null, .shaping_mode = .harfbuzz, .diagnostics = &collector });
    try std.testing.expectEqual(@as(usize, 0), collector.items.len);
    const left = pixmap.pixels[(5 * pixmap.width + 5) * 4 ..][0..4];
    const right = pixmap.pixels[(5 * pixmap.width + 15) * 4 ..][0..4];
    try std.testing.expectEqualSlices(u8, &.{ 255, 0, 0, 255 }, left);
    try std.testing.expectEqualSlices(u8, &.{ 0, 0, 255, 255 }, right);
}

test "CSS on SVG descendants never trips HTML profile checks" {
    const allocator = std.testing.allocator;
    var result = try renderHtml(
        allocator,
        "<style>.spin{transform:rotate(45deg);position:absolute}</style><svg width='10' height='10' viewBox='0 0 10 10'><g class='spin'><rect width='5' height='5'/></g></svg>",
        .{},
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.startsWith(u8, result.bytes, "%PDF-1.7"));
}

test "external image and background URLs are omitted with diagnostics instead of failing" {
    const allocator = std.testing.allocator;
    const source = "<img src='https://example.com/logo.png' width='10' height='10'>" ++
        "<div style='height:10px;background:url(https://example.com/bg.png) #eee'>x</div>" ++
        "<p style='background-image:url(\"https://example.com/bg.png\")'>again</p>";
    var pdf_result = try renderHtml(allocator, source, .{ .css_profile = .web });
    defer pdf_result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, pdf_result.diagnostics_json, "logo.png") != null);
    // One diagnostic per distinct background URL.
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, pdf_result.diagnostics_json, "bg.png"));
    try std.testing.expect(std.mem.indexOf(u8, pdf_result.bytes, "/Subtype /Image") == null);

    var image = try renderHtmlToImage(allocator, source, .{ .width_css = 60 });
    defer image.deinit(allocator);
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, image.diagnostics_json, "RESOURCE_OMITTED"));
}
