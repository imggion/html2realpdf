//! Inline `<svg>` subtrees in HTML-string sources.
//!
//! Browser snapshots replace inline SVG with validated data-URL images before
//! the core sees the document. HTML strings rendered without a browser (Node,
//! raw WASM) keep `<svg>` in the DOM instead. This module turns that subtree
//! into the source of a replaced element:
//!
//! - the cascade records, per SVG element, the final value of every SVG
//!   property that author rules or inline styles declared
//!   (`box.Style.svg_declarations`), with `var()` already resolved;
//! - `serialize` writes markup whose `style` attributes carry those values,
//!   and `svg.zig` validates and lowers it exactly like a data URL.
//!
//! The subtree never produces HTML boxes, so SVG text cannot leak into the
//! page flow even when the SVG itself is unsupported.

const std = @import("std");
const dom = @import("dom.zig");
const box = @import("box.zig");
const svg = @import("svg.zig");

pub const Error = error{SvgTooComplex} || std.mem.Allocator.Error;

/// Where a DOM node sits relative to an inline `<svg>` subtree.
pub const Placement = enum {
    none,
    /// The outer `<svg>`: an HTML replaced element and the SVG document root.
    root,
    /// Any node inside the outer `<svg>`.
    descendant,

    pub fn inSvg(self: Placement) bool {
        return self != .none;
    }
};

pub fn placementFor(document: *const dom.Document, node_id: dom.NodeId, parent: Placement) Placement {
    if (parent.inSvg()) return .descendant;
    return switch (document.nodes.items[node_id].kind) {
        .element => |element| if (element.tag == .svg) .root else .none,
        else => .none,
    };
}

/// Properties copied verbatim (after `var()` substitution) into the
/// serialized `style` attribute. Unsupported ones are kept on purpose:
/// `svg.zig` rejects them, so the render policy sees the real reason instead
/// of a silently simplified drawing.
const verbatim_properties = [_][]const u8{
    "fill",              "fill-opacity",      "fill-rule",
    "stroke",            "stroke-width",      "stroke-linecap",
    "stroke-linejoin",   "stroke-miterlimit", "stroke-dasharray",
    "stroke-dashoffset", "stroke-opacity",    "stop-color",
    "stop-opacity",      "text-anchor",       "dominant-baseline",
    "clip-path",         "clip-rule",         "opacity",
    "transform",         "transform-origin",  "display",
    "visibility",        "filter",            "mask",
    "mask-image",        "marker-start",      "marker-mid",
    "marker-end",        "paint-order",       "mix-blend-mode",
    "vector-effect",     "direction",
};

/// On the outer `<svg>` these act on the HTML box (opacity, transforms,
/// effects), which layout and paint already handle; repeating them inside the
/// SVG document would apply them twice.
const root_box_properties = [_][]const u8{
    "opacity", "transform", "transform-origin", "display",   "visibility",
    "filter",  "mask",      "mask-image",       "clip-path", "mix-blend-mode",
};

/// Properties whose computed HTML value is serialized instead of the
/// declared text, so units such as `rem`, `em`, and keywords arrive in the
/// px/number form `svg.zig` parses.
const computed_properties = [_][]const u8{
    "color",      "font-family",    "font-size",    "font-weight",
    "font-style", "letter-spacing", "word-spacing", "font",
};

/// True when the cascade should record `name` for an element in an SVG
/// subtree instead of reporting it as unsupported HTML CSS.
pub fn isSvgProperty(name: []const u8) bool {
    return inList(&verbatim_properties, name) or inList(&computed_properties, name) or
        std.ascii.eqlIgnoreCase(name, "marker");
}

/// Final cascaded SVG declarations for one element, in first-seen order.
/// Later declarations replace earlier values for the same property, so the
/// serialized block holds one value per property; `svg.zig` reads the first
/// occurrence.
pub const Declarations = struct {
    entries: std.ArrayList(Entry) = .empty,
    computed_mask: u8 = 0,

    const Entry = struct { name: []const u8, value: []const u8 };

    pub fn set(self: *Declarations, allocator: std.mem.Allocator, placement: Placement, name: []const u8, value: []const u8) !void {
        if (placement == .root and inList(&root_box_properties, name)) return;
        if (computedIndex(name)) |index| {
            // The `font` shorthand declares every font longhand.
            self.computed_mask |= if (index == computed_properties.len - 1) 0b0011110 else @as(u8, 1) << @intCast(index);
            return;
        }
        if (std.ascii.eqlIgnoreCase(name, "marker")) {
            for ([_][]const u8{ "marker-start", "marker-mid", "marker-end" }) |longhand| try self.set(allocator, placement, longhand, value);
            return;
        }
        if (!inList(&verbatim_properties, name)) return;
        for (self.entries.items) |*entry| {
            if (std.ascii.eqlIgnoreCase(entry.name, name)) {
                entry.value = value;
                return;
            }
        }
        try self.entries.append(allocator, .{ .name = name, .value = value });
    }

    /// Serializes to `name:value;...`. The outer `<svg>` always carries its
    /// computed color and font, which it inherits from HTML ancestors;
    /// descendants carry them only when a rule targeted them.
    pub fn format(self: *const Declarations, allocator: std.mem.Allocator, placement: Placement, style: box.Style) ![]const u8 {
        const mask: u8 = if (placement == .root) 0xff else self.computed_mask;
        if (self.entries.items.len == 0 and mask == 0) return "";

        var output = std.Io.Writer.Allocating.init(allocator);
        errdefer output.deinit();
        const writer = &output.writer;
        if (mask & (1 << 0) != 0) try writer.print("color:{s};", .{style.color});
        if (mask & (1 << 1) != 0) try writer.print("font-family:{s};", .{style.font_family});
        if (mask & (1 << 2) != 0) try writer.print("font-size:{d}px;", .{style.font_size});
        if (mask & (1 << 3) != 0) try writer.print("font-weight:{d};", .{@intFromEnum(style.font_weight)});
        if (mask & (1 << 4) != 0) try writer.print("font-style:{s};", .{if (style.font_style == .italic) "italic" else "normal"});
        if (mask & (1 << 5) != 0) try writer.print("letter-spacing:{d}px;", .{style.letter_spacing});
        if (mask & (1 << 6) != 0) try writer.print("word-spacing:{d}px;", .{style.word_spacing});
        for (self.entries.items) |entry| try writer.print("{s}:{s};", .{ entry.name, entry.value });
        return try output.toOwnedSlice();
    }

    fn computedIndex(name: []const u8) ?usize {
        for (computed_properties, 0..) |property, index| {
            if (std.ascii.eqlIgnoreCase(property, name)) return index;
        }
        return null;
    }
};

/// Intrinsic size of an outer `<svg>`, matching the browser snapshot's
/// `setSvgIntrinsicSize`: px `width`/`height` from attributes or the inline
/// style, the `viewBox` size when both are missing, and the `viewBox` ratio
/// when only one is present.
pub const IntrinsicSize = struct {
    width: ?f32 = null,
    height: ?f32 = null,
    /// A `viewBox` without a px width: like browsers, the SVG fills its
    /// containing block unless CSS gives it a width.
    fills_container: bool = false,
};

pub fn intrinsicSize(element: dom.Element) IntrinsicSize {
    const inline_style = attributeValue(element, "style");
    var width = parsePixelLength(attributeValue(element, "width")) orelse parsePixelLength(styleProperty(inline_style, "width"));
    var height = parsePixelLength(attributeValue(element, "height")) orelse parsePixelLength(styleProperty(inline_style, "height"));
    const view_box = parseViewBox(attributeValue(element, "viewBox"));
    var result = IntrinsicSize{};
    if (view_box) |view| {
        if (width == null and height == null) {
            width = view[0];
            height = view[1];
            result.fills_container = attributeValue(element, "width") == null;
        } else if (width != null and height == null) {
            height = width.? * view[1] / view[0];
        } else if (height != null and width == null) {
            width = height.? * view[0] / view[1];
        }
    }
    result.width = width;
    result.height = height;
    return result;
}

/// Writes the subtree rooted at `root` as standalone SVG markup.
///
/// Element and attribute names keep their source spelling (`viewBox`,
/// `linearGradient`). Each element's `style` attribute is replaced by its
/// cascaded SVG declarations; `<style>` and `<script>` children are dropped
/// because the HTML cascade already applied their rules. The result is
/// bounded by `svg.max_markup_bytes`.
pub fn serialize(
    allocator: std.mem.Allocator,
    document: *const dom.Document,
    styles: []const box.Style,
    root: dom.NodeId,
) Error![]u8 {
    var output = std.Io.Writer.Allocating.init(allocator);
    errdefer output.deinit();
    writeNode(&output, document, styles, root, true) catch |err| switch (err) {
        error.WriteFailed => return error.OutOfMemory,
        else => |other| return other,
    };
    return output.toOwnedSlice();
}

fn writeNode(
    output: *std.Io.Writer.Allocating,
    document: *const dom.Document,
    styles: []const box.Style,
    node_id: dom.NodeId,
    is_root: bool,
) (Error || std.Io.Writer.Error)!void {
    const writer = &output.writer;
    const node = document.nodes.items[node_id];
    switch (node.kind) {
        .document => {},
        .text => |text| try writeEscapedText(writer, text),
        .element => |element| {
            if (std.ascii.eqlIgnoreCase(element.name, "style") or std.ascii.eqlIgnoreCase(element.name, "script")) return;

            try writer.writeByte('<');
            try writer.writeAll(if (is_root) "svg" else element.name);
            if (is_root) try writer.writeAll(" xmlns=\"http://www.w3.org/2000/svg\"");
            for (element.attributes) |attribute| {
                if (std.ascii.eqlIgnoreCase(attribute.name, "style") or std.ascii.eqlIgnoreCase(attribute.name, "xmlns")) continue;
                try writeAttribute(writer, attribute.name, attribute.value orelse "");
            }
            const declarations = if (node_id < styles.len) styles[node_id].svg_declarations else "";
            if (declarations.len > 0) try writeAttribute(writer, "style", declarations);

            if (node.first_child == null) {
                try writer.writeAll("/>");
            } else {
                try writer.writeByte('>');
                var child = node.first_child;
                while (child) |child_id| {
                    try writeNode(output, document, styles, child_id, false);
                    child = document.nodes.items[child_id].next_sibling;
                }
                try writer.print("</{s}>", .{if (is_root) "svg" else element.name});
            }
        },
    }
    if (output.writer.end > svg.max_markup_bytes) return error.SvgTooComplex;
}

/// `svg.zig` reads attribute values literally, so values are quoted with
/// whichever quote they do not contain instead of entity-escaped.
fn writeAttribute(writer: *std.Io.Writer, name: []const u8, value: []const u8) !void {
    const quote: u8 = if (std.mem.indexOfScalar(u8, value, '"') == null) '"' else '\'';
    try writer.print(" {s}={c}", .{ name, quote });
    for (value) |byte| {
        // A value holding both quote characters cannot be written literally;
        // the replacement keeps the markup well formed.
        try writer.writeByte(if (byte == quote) '`' else byte);
    }
    try writer.writeByte(quote);
}

fn writeEscapedText(writer: *std.Io.Writer, text: []const u8) !void {
    for (text) |byte| switch (byte) {
        '&' => try writer.writeAll("&amp;"),
        '<' => try writer.writeAll("&lt;"),
        '>' => try writer.writeAll("&gt;"),
        else => try writer.writeByte(byte),
    };
}

fn attributeValue(element: dom.Element, name: []const u8) ?[]const u8 {
    for (element.attributes) |attribute| {
        if (std.ascii.eqlIgnoreCase(attribute.name, name)) return attribute.value orelse "";
    }
    return null;
}

fn styleProperty(style: ?[]const u8, wanted: []const u8) ?[]const u8 {
    const raw = style orelse return null;
    var declarations = std.mem.splitScalar(u8, raw, ';');
    var found: ?[]const u8 = null;
    while (declarations.next()) |declaration| {
        const colon = std.mem.indexOfScalar(u8, declaration, ':') orelse continue;
        const name = std.mem.trim(u8, declaration[0..colon], " \t\r\n");
        if (std.ascii.eqlIgnoreCase(name, wanted)) found = std.mem.trim(u8, declaration[colon + 1 ..], " \t\r\n");
    }
    return found;
}

/// Accepts unitless numbers and `px`; percentages and other units leave the
/// dimension to CSS.
fn parsePixelLength(raw: ?[]const u8) ?f32 {
    const trimmed = std.mem.trim(u8, raw orelse return null, " \t\r\n");
    const number = if (trimmed.len > 2 and std.ascii.eqlIgnoreCase(trimmed[trimmed.len - 2 ..], "px")) trimmed[0 .. trimmed.len - 2] else trimmed;
    const value = std.fmt.parseFloat(f32, number) catch return null;
    if (!std.math.isFinite(value) or value <= 0) return null;
    return value;
}

fn parseViewBox(raw: ?[]const u8) ?[2]f32 {
    var values: [4]f32 = undefined;
    var count: usize = 0;
    var tokens = std.mem.tokenizeAny(u8, raw orelse return null, " \t\r\n,");
    while (tokens.next()) |token| {
        if (count == values.len) return null;
        values[count] = std.fmt.parseFloat(f32, token) catch return null;
        if (!std.math.isFinite(values[count])) return null;
        count += 1;
    }
    if (count != 4 or values[2] <= 0 or values[3] <= 0) return null;
    return .{ values[2], values[3] };
}

fn inList(list: []const []const u8, name: []const u8) bool {
    for (list) |item| {
        if (std.ascii.eqlIgnoreCase(item, name)) return true;
    }
    return false;
}
