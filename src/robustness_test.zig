//! Deterministic parser fuzz, resource exhaustion, and large-document gates.

const std = @import("std");
const css = @import("css.zig");
const dom = @import("dom.zig");
const html = @import("html.zig");
const render = @import("render.zig");

test "robustness: deterministic malformed HTML and CSS mutation corpus never crashes" {
    const alphabet = "<>/{ }[]():;!@#%&*+-_=\\\"'abcdefghijklmnopqrstuvwxyz0123456789\n\t";
    var state: u64 = 0x6a09e667f3bcc909;
    for (0..512) |case_index| {
        var bytes: [256]u8 = undefined;
        const length = 1 + case_index % bytes.len;
        for (bytes[0..length]) |*byte| {
            state = state *% 6364136223846793005 +% 1442695040888963407;
            byte.* = alphabet[@intCast(state % alphabet.len)];
        }
        var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
        defer arena_state.deinit();
        const allocator = arena_state.allocator();
        var tokens = html.Tokenizer.tokenizeHtml(allocator, bytes[0..length]) catch continue;
        var document = dom.Parser.parse(allocator, bytes[0..length], tokens.items) catch continue;
        _ = css.styleArrayFromDocument(allocator, &document) catch continue;
        var stylesheet = css.parseStylesheet(allocator, bytes[0..length]) catch continue;
        stylesheet.deinit(allocator);
        document.deinit(allocator);
        tokens.deinit(allocator);
    }
}

test "robustness: renderer reports allocation exhaustion instead of trapping" {
    var storage: [1024]u8 = undefined;
    var fixed = std.heap.FixedBufferAllocator.init(&storage);
    try std.testing.expectError(
        error.OutOfMemory,
        render.renderHtml(
            fixed.allocator(),
            "<main><section style='display:grid;grid-template-columns:repeat(4,1fr)'>" ++
                "<article>allocation exhaustion must be an ordinary error</article></section></main>",
            .{ .css_profile = .web },
        ),
    );
}

test "robustness: large multi-page document remains native and completes" {
    var source = std.Io.Writer.Allocating.init(std.testing.allocator);
    defer source.deinit();
    try source.writer.writeAll("<main style='font-family:Noto Sans'>");
    for (0..400) |index| {
        try source.writer.print(
            "<section style='height:38px;break-inside:avoid;border-bottom:1px solid #94a3b8'>Row {d}: selectable content</section>",
            .{index},
        );
    }
    try source.writer.writeAll("</main>");

    var result = try render.renderHtml(
        std.testing.allocator,
        source.written(),
        .{
            .custom_page_width_points = 300,
            .custom_page_height_points = 400,
            .margins_points = .{ .top = 20, .right = 20, .bottom = 20, .left = 20 },
            .css_profile = .web,
        },
    );
    defer result.deinit(std.testing.allocator);

    try std.testing.expect(result.page_count >= 30);
    try std.testing.expect(std.mem.startsWith(u8, result.bytes, "%PDF-1.7"));
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/Subtype /Image") == null);
    try std.testing.expect(std.mem.indexOf(u8, result.bytes, "/ToUnicode") != null);
}

test "robustness: excessive nesting and CSS expansion return controlled errors" {
    try std.testing.expectError(error.DocumentTooDeep, render.renderHtml(
        std.testing.allocator,
        "<div>" ** 250 ++ "x" ++ "</div>" ** 250,
        .{ .css_profile = .web },
    ));

    var source = std.Io.Writer.Allocating.init(std.testing.allocator);
    defer source.deinit();
    try source.writer.writeAll("<div style='--x0:1px;");
    for (1..19) |index| {
        try source.writer.print("--x{d}:var(--x{d}) var(--x{d});", .{ index, index - 1, index - 1 });
    }
    try source.writer.writeAll("width:var(--x18)'>x</div>");
    try std.testing.expectError(error.CssExpansionLimitExceeded, render.renderHtml(
        std.testing.allocator,
        source.written(),
        .{ .css_profile = .web },
    ));
}

test "robustness: raster output limits and malformed inputs stay controlled" {
    const allocator = std.testing.allocator;
    try std.testing.expectError(error.OutputImageTooLarge, render.renderHtmlToImage(
        allocator,
        "<div style='height:20000px'></div>",
        .{ .width_css = 1000, .scale = 1 },
    ));
    try std.testing.expectError(error.InvalidImageScale, render.renderHtmlToImage(allocator, "<p>x</p>", .{ .scale = 0.25 }));
    try std.testing.expectError(error.InvalidImageWidth, render.renderHtmlToImage(allocator, "<p>x</p>", .{ .width_css = 0 }));

    var storage: [1024]u8 = undefined;
    var fixed = std.heap.FixedBufferAllocator.init(&storage);
    try std.testing.expectError(error.OutOfMemory, render.renderHtmlToImage(fixed.allocator(), "<p>pixels</p>", .{}));

    // Malformed PNG and SVG resources degrade to diagnostics, never traps.
    var result = try render.renderHtmlToImage(
        allocator,
        "<img src='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAE=' width='20' height='20'>" ++
            "<img src='data:image/svg+xml;base64,PHN2Zz48Zm9v' width='20' height='20'>",
        .{ .width_css = 60 },
    );
    defer result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, result.diagnostics_json, "\"phase\":\"raster\"") != null);

    // Mutated markup must still rasterize or fail with an ordinary error.
    var state: u64 = 0xbb67ae8584caa73b;
    const alphabet = "<>/=\"' abcdivspnstyle:;#0123456789%-{}()";
    for (0..64) |_| {
        var bytes: [160]u8 = undefined;
        for (&bytes) |*byte| {
            state = state *% 6364136223846793005 +% 1442695040888963407;
            byte.* = alphabet[@intCast((state >> 33) % alphabet.len)];
        }
        var mutated = render.renderHtmlToImage(allocator, &bytes, .{ .width_css = 120 }) catch continue;
        mutated.deinit(allocator);
    }
}

test "robustness: inline SVG in HTML strings degrades to diagnostics" {
    const allocator = std.testing.allocator;

    // Malformed, unsupported, and oversized inline SVG are omitted with a
    // diagnostic; their text never reaches the page and the render completes.
    const cases = [_]struct { source: []const u8, code: []const u8 }{
        .{ .source = "<svg width='10' height='10'><path d='M 0 0 L x 4'/></svg><p>after</p>", .code = "INLINE_SVG_INVALID" },
        .{ .source = "<svg viewBox='0 0 -1 4'><rect width='1' height='1'/></svg>", .code = "INLINE_SVG_INVALID" },
        .{ .source = "<svg width='10' height='10'><use href='#a'/><text>leak</text></svg>", .code = "INLINE_SVG_UNSUPPORTED" },
        .{ .source = "<svg width='10' height='10'><rect width='1' height='1' style='filter:blur(2px)'/></svg>", .code = "INLINE_SVG_UNSUPPORTED" },
        .{ .source = "<svg width='10' height='10'><svg><rect width='1' height='1'/></svg></svg>", .code = "INLINE_SVG_UNSUPPORTED" },
        .{ .source = "<svg width='10' height='10'><image href='https://example.com/a.png' width='5' height='5'/></svg>", .code = "INLINE_SVG_UNSUPPORTED" },
    };
    for (cases) |case| {
        var pdf = try render.renderHtml(allocator, case.source, .{ .css_profile = .web });
        defer pdf.deinit(allocator);
        try std.testing.expect(std.mem.indexOf(u8, pdf.diagnostics_json, case.code) != null);
        try std.testing.expect(std.mem.indexOf(u8, pdf.bytes, "leak") == null);

        var image = try render.renderHtmlToImage(allocator, case.source, .{ .width_css = 40 });
        defer image.deinit(allocator);
        try std.testing.expect(std.mem.indexOf(u8, image.diagnostics_json, case.code) != null);
    }

    // More than the SVG shape budget: controlled, not a trap.
    var huge = std.Io.Writer.Allocating.init(allocator);
    defer huge.deinit();
    try huge.writer.writeAll("<svg viewBox='0 0 10 10'>");
    for (0..5000) |_| try huge.writer.writeAll("<rect width='1' height='1'/>");
    try huge.writer.writeAll("</svg>");
    var huge_result = try render.renderHtml(allocator, huge.written(), .{ .css_profile = .web });
    defer huge_result.deinit(allocator);
    try std.testing.expect(std.mem.indexOf(u8, huge_result.diagnostics_json, "INLINE_SVG_INVALID") != null);

    // Nesting past the DOM limit inside an SVG is the ordinary depth error.
    try std.testing.expectError(error.DocumentTooDeep, render.renderHtml(allocator, "<svg>" ++ "<g>" ** 80 ++ "</svg>", .{}));

    // Mutated SVG markup must still render or fail with an ordinary error.
    var state: u64 = 0x3c6ef372fe94f82b;
    const alphabet = "<>/=\"' svgrectpathdtx0123456789.,MLZ#ff-";
    for (0..64) |_| {
        var bytes: [180]u8 = undefined;
        @memcpy(bytes[0..5], "<svg ");
        for (bytes[5..]) |*byte| {
            state = state *% 6364136223846793005 +% 1442695040888963407;
            byte.* = alphabet[@intCast((state >> 33) % alphabet.len)];
        }
        var mutated = render.renderHtml(allocator, &bytes, .{ .css_profile = .web }) catch continue;
        mutated.deinit(allocator);
    }
}
