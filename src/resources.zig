//! External resource references in an HTML string.
//!
//! Browser snapshots resolve images and stylesheets before the core runs.
//! Without a browser (Node, raw WASM) the caller needs to know which external
//! resources a string references so it can pass them through its resolver
//! and splice the results back. This module finds them with the same
//! tokenizer the renderer uses, so the answer never disagrees with what the
//! parser later sees, and reports UTF-8 byte ranges into the original input.
//!
//! Collected: `<img src>`, `<link rel~=stylesheet href>`, and `url(...)` in
//! `style` attributes and `<style>` blocks. Data URLs are already embedded
//! and are skipped.

const std = @import("std");
const html = @import("html.zig");
const dom = @import("dom.zig");

pub const Kind = enum { image, stylesheet, background };

pub const Reference = struct {
    kind: Kind,
    /// URL text after HTML character-reference decoding (attributes only).
    url: []const u8,
    /// Byte range of the URL text, without quotes.
    start: usize,
    end: usize,
    /// Byte range of the whole start tag for `image` and `stylesheet`, so an
    /// omitted resource can be removed like the browser snapshot removes it.
    tagStart: ?usize = null,
    tagEnd: ?usize = null,
};

/// Collects references in document order. Slices in the result borrow
/// `source` or `allocator` memory; free with an arena.
pub fn collect(allocator: std.mem.Allocator, source: []const u8) ![]Reference {
    var tokens = try html.Tokenizer.tokenizeHtml(allocator, source);
    defer {
        for (tokens.items) |token| if (token == .tag_open) allocator.free(token.tag_open.attributes);
        tokens.deinit(allocator);
    }

    var references: std.ArrayList(Reference) = .empty;
    errdefer references.deinit(allocator);
    var in_style = false;
    for (tokens.items) |token| {
        switch (token) {
            .tag_open => |tag| {
                in_style = std.ascii.eqlIgnoreCase(tag.name, "style") and !tag.self_closing;
                if (attributeOf(tag, "style")) |style| try collectCssUrls(allocator, &references, source, style, true);

                const range = tagRange(source, tag);
                if (std.ascii.eqlIgnoreCase(tag.name, "img")) {
                    if (attributeOf(tag, "src")) |value| try appendAttributeUrl(allocator, &references, source, .image, value, range);
                } else if (std.ascii.eqlIgnoreCase(tag.name, "link") and isStylesheetLink(tag)) {
                    if (attributeOf(tag, "href")) |value| try appendAttributeUrl(allocator, &references, source, .stylesheet, value, range);
                }
            },
            .text => |text| if (in_style) try collectCssUrls(allocator, &references, source, text, false),
            .tag_close => in_style = false,
            else => {},
        }
    }
    return references.toOwnedSlice(allocator);
}

/// Serializes references as the JSON array returned by the WASM ABI.
pub fn toJson(allocator: std.mem.Allocator, references: []const Reference) ![]u8 {
    var output = std.Io.Writer.Allocating.init(allocator);
    errdefer output.deinit();
    try std.json.Stringify.value(references, .{ .emit_null_optional_fields = false }, &output.writer);
    return output.toOwnedSlice();
}

fn appendAttributeUrl(
    allocator: std.mem.Allocator,
    references: *std.ArrayList(Reference),
    source: []const u8,
    kind: Kind,
    value: []const u8,
    tag: ?[2]usize,
) !void {
    const trimmed = std.mem.trim(u8, value, " \t\r\n\x0c");
    if (trimmed.len == 0 or isDataUrl(trimmed)) return;
    const start = offsetOf(source, trimmed);
    const decoded = try dom.decodeCharacterReferences(allocator, trimmed) orelse trimmed;
    try references.append(allocator, .{
        .kind = kind,
        .url = decoded,
        .start = start,
        .end = start + trimmed.len,
        .tagStart = if (tag) |range| range[0] else null,
        .tagEnd = if (tag) |range| range[1] else null,
    });
}

/// Finds `url(...)` tokens outside comments and strings. Attribute CSS is
/// HTML-decoded first for the reported URL; its range stays in the source.
fn collectCssUrls(
    allocator: std.mem.Allocator,
    references: *std.ArrayList(Reference),
    source: []const u8,
    css: []const u8,
    in_attribute: bool,
) !void {
    var index: usize = 0;
    while (index < css.len) {
        const byte = css[index];
        if (byte == '/' and index + 1 < css.len and css[index + 1] == '*') {
            const close = std.mem.indexOfPos(u8, css, index + 2, "*/") orelse return;
            index = close + 2;
            continue;
        }
        if (byte == '"' or byte == '\'') {
            const close = std.mem.indexOfScalarPos(u8, css, index + 1, byte) orelse return;
            index = close + 1;
            continue;
        }
        if (index + 4 <= css.len and std.ascii.eqlIgnoreCase(css[index .. index + 4], "url(")) {
            const is_identifier_start = index == 0 or !(std.ascii.isAlphanumeric(css[index - 1]) or css[index - 1] == '-' or css[index - 1] == '_');
            if (is_identifier_start) {
                if (try appendCssUrl(allocator, references, source, css, index + 4, in_attribute)) |next| {
                    index = next;
                    continue;
                }
            }
        }
        index += 1;
    }
}

/// Parses the argument starting after `url(` and returns the index after `)`.
fn appendCssUrl(
    allocator: std.mem.Allocator,
    references: *std.ArrayList(Reference),
    source: []const u8,
    css: []const u8,
    argument_start: usize,
    in_attribute: bool,
) !?usize {
    var start = argument_start;
    while (start < css.len and isCssWhitespace(css[start])) start += 1;
    if (start >= css.len) return null;

    var end: usize = undefined;
    var after: usize = undefined;
    if (css[start] == '"' or css[start] == '\'') {
        const quote = css[start];
        start += 1;
        end = std.mem.indexOfScalarPos(u8, css, start, quote) orelse return null;
        after = std.mem.indexOfScalarPos(u8, css, end + 1, ')') orelse return null;
    } else {
        after = std.mem.indexOfScalarPos(u8, css, start, ')') orelse return null;
        end = after;
        while (end > start and isCssWhitespace(css[end - 1])) end -= 1;
    }

    const url = css[start..end];
    if (url.len > 0 and !isDataUrl(url)) {
        const decoded = if (in_attribute) try dom.decodeCharacterReferences(allocator, url) orelse url else url;
        const offset = offsetOf(source, url);
        try references.append(allocator, .{ .kind = .background, .url = decoded, .start = offset, .end = offset + url.len });
    }
    return after + 1;
}

/// Start-tag byte range: from `<` before the name to the closing `>` after the
/// last attribute slice (attribute bytes are slices of `source`).
fn tagRange(source: []const u8, tag: html.TagOpen) ?[2]usize {
    const name_start = offsetOf(source, tag.name);
    if (name_start == 0 or source[name_start - 1] != '<') return null;
    var cursor = name_start + tag.name.len;
    for (tag.attributes) |attribute| {
        cursor = @max(cursor, offsetOf(source, attribute.name) + attribute.name.len);
        if (attribute.value) |value| cursor = @max(cursor, offsetOf(source, value) + value.len);
    }
    const close = std.mem.indexOfScalarPos(u8, source, cursor, '>') orelse return null;
    return .{ name_start - 1, close + 1 };
}

fn isStylesheetLink(tag: html.TagOpen) bool {
    const rel = attributeOf(tag, "rel") orelse return false;
    var tokens = std.mem.tokenizeAny(u8, rel, " \t\r\n\x0c");
    while (tokens.next()) |token| {
        if (std.ascii.eqlIgnoreCase(token, "stylesheet")) return true;
    }
    return false;
}

fn attributeOf(tag: html.TagOpen, name: []const u8) ?[]const u8 {
    for (tag.attributes) |attribute| {
        if (std.ascii.eqlIgnoreCase(attribute.name, name)) return attribute.value;
    }
    return null;
}

fn offsetOf(source: []const u8, slice: []const u8) usize {
    return @intFromPtr(slice.ptr) - @intFromPtr(source.ptr);
}

fn isDataUrl(url: []const u8) bool {
    return url.len >= 5 and std.ascii.eqlIgnoreCase(url[0..5], "data:");
}

fn isCssWhitespace(byte: u8) bool {
    return byte == ' ' or byte == '\t' or byte == '\n' or byte == '\r' or byte == 0x0c;
}

test "collect image, stylesheet, and CSS url references with source ranges" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const source =
        "<link rel='preload stylesheet' href=\"/a.css?x=1&amp;y=2\">" ++
        "<style>/* url(skip.png) */ .a{background:url( \"b.png\" )} .c{content:'url(no)'} .d{background-image:url(data:image/png;base64,AA==)}</style>" ++
        "<img alt='x' src=' https://cdn.example/logo.png ' width=10>" ++
        "<img src='data:image/png;base64,AA=='><div style='background:URL(c.svg)'></div>";
    const references = try collect(arena, source);
    try std.testing.expectEqual(@as(usize, 4), references.len);

    try std.testing.expectEqual(Kind.stylesheet, references[0].kind);
    try std.testing.expectEqualStrings("/a.css?x=1&y=2", references[0].url);
    try std.testing.expectEqualStrings("/a.css?x=1&amp;y=2", source[references[0].start..references[0].end]);
    try std.testing.expectEqualStrings(
        "<link rel='preload stylesheet' href=\"/a.css?x=1&amp;y=2\">",
        source[references[0].tagStart.?..references[0].tagEnd.?],
    );

    try std.testing.expectEqual(Kind.background, references[1].kind);
    try std.testing.expectEqualStrings("b.png", source[references[1].start..references[1].end]);

    try std.testing.expectEqual(Kind.image, references[2].kind);
    try std.testing.expectEqualStrings("https://cdn.example/logo.png", references[2].url);
    try std.testing.expectEqualStrings(
        "<img alt='x' src=' https://cdn.example/logo.png ' width=10>",
        source[references[2].tagStart.?..references[2].tagEnd.?],
    );

    try std.testing.expectEqual(Kind.background, references[3].kind);
    try std.testing.expectEqualStrings("c.svg", references[3].url);

    const json = try toJson(arena, references);
    try std.testing.expect(std.mem.indexOf(u8, json, "\"kind\":\"stylesheet\"") != null);
}
