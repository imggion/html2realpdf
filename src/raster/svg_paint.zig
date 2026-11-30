//! Rasterizes validated SVG documents from `svg.zig`.
//!
//! The SVG subset is lowered once by `svg.zig` and painted here with the same
//! fill, stroke, gradient, clip, and glyph primitives as CSS commands. Layout
//! decisions (viewBox fitting, text anchors, baselines, gradient geometry)
//! mirror the PDF Form XObject writer so both outputs agree.

const std = @import("std");
const geometry = @import("../geometry.zig");
const font = @import("../font.zig");
const box = @import("../box.zig");
const svg = @import("../svg.zig");
const raster = @import("../raster.zig");
const path = @import("path.zig");

const AffineTransform = geometry.AffineTransform;

const Run = struct {
    text: []const u8,
    resolved: font.ResolvedFont,
    shaped: font.ShapedRun,
    width: f32,
};

const TextLayout = struct {
    first_run: usize,
    run_count: usize,
    width: f32,
};

/// A parsed SVG document plus shaped text, owned by the render arena.
pub const Prepared = struct {
    document: svg.Document,
    runs: std.ArrayList(Run),
    texts: []TextLayout,
};

pub fn isSvgSource(source: []const u8) bool {
    return svg.isDataUrl(source);
}

pub fn prepare(
    allocator: std.mem.Allocator,
    source: []const u8,
    registry: ?*const font.Registry,
    shaping_mode: font.ShapingMode,
) !*Prepared {
    const prepared = try allocator.create(Prepared);
    prepared.* = .{
        .document = try svg.parseDataUrl(allocator, source),
        .runs = .empty,
        .texts = &.{},
    };
    const texts = try allocator.alloc(TextLayout, prepared.document.texts.items.len);
    for (prepared.document.texts.items, texts) |text_item, *layout| {
        const first_run = prepared.runs.items.len;
        try shapeText(allocator, prepared, text_item, registry, shaping_mode);
        var width: f32 = 0;
        for (prepared.runs.items[first_run..]) |run| width += run.width;
        layout.* = .{ .first_run = first_run, .run_count = prepared.runs.items.len - first_run, .width = width };
    }
    prepared.texts = texts;
    return prepared;
}

/// Splits SVG text into per-face runs, like the PDF writer, so registered
/// fallback fonts render the same glyphs in both outputs.
fn shapeText(
    allocator: std.mem.Allocator,
    prepared: *Prepared,
    text_item: svg.Text,
    registry: ?*const font.Registry,
    shaping_mode: font.ShapingMode,
) !void {
    const text = prepared.document.textSlice(text_item);
    const weight: box.FontWeight = @enumFromInt(@intFromEnum(text_item.style.font_weight));
    const style: box.FontStyle = if (text_item.style.font_style == .italic) .italic else .normal;
    const direction: font.Direction = if (text_item.style.direction == .rtl) .rtl else .ltr;
    const family = text_item.style.font_family.slice();
    if (direction == .rtl) {
        try appendRun(allocator, prepared, text_item, text, font.resolve(registry, family, weight, style), direction, shaping_mode);
        return;
    }

    var iterator = font.Utf8Iterator{ .bytes = text };
    var run_start: usize = 0;
    var run_font: ?font.ResolvedFont = null;
    while (true) {
        const codepoint_start = iterator.index;
        const codepoint = try iterator.next() orelse break;
        const resolved = font.resolveForCodepoint(registry, family, weight, style, codepoint) orelse
            font.resolve(registry, family, weight, style);
        if (run_font) |current| {
            if (current.id != resolved.id) {
                try appendRun(allocator, prepared, text_item, text[run_start..codepoint_start], current, direction, shaping_mode);
                run_start = codepoint_start;
                run_font = resolved;
            }
        } else run_font = resolved;
    }
    if (run_font) |resolved| try appendRun(allocator, prepared, text_item, text[run_start..], resolved, direction, shaping_mode);
}

fn appendRun(
    allocator: std.mem.Allocator,
    prepared: *Prepared,
    text_item: svg.Text,
    text: []const u8,
    resolved: font.ResolvedFont,
    direction: font.Direction,
    shaping_mode: font.ShapingMode,
) !void {
    if (text.len == 0) return;
    const shaped = try font.shapeWithMode(allocator, resolved, text, direction, shaping_mode);
    try prepared.runs.append(allocator, .{
        .text = text,
        .resolved = resolved,
        .shaped = shaped,
        .width = font.shapedWidthCssPx(
            shaped,
            text,
            resolved.metrics().units_per_em,
            text_item.style.font_size,
            text_item.style.letter_spacing,
            text_item.style.word_spacing,
        ),
    });
}

/// Paints `prepared` into the replaced element's fitted rectangle. The
/// caller has already pushed the element's content clips.
pub fn paint(
    painter: *raster.Painter,
    prepared: *const Prepared,
    fitted: geometry.Rect,
    transform: AffineTransform,
    opacity: f32,
) !void {
    const document = &prepared.document;
    const unit = document.formTransform(fitted.width, fitted.height);
    // The form transform targets a Y-up unit square; map it back to CSS.
    const css_from_unit = AffineTransform{ .a = fitted.width, .d = -fitted.height, .e = fitted.x, .f = fitted.y + fitted.height };
    const device_from_user = transform.multiply(css_from_unit.multiply(unit));

    const clip_start = painter.clip_len;
    defer painter.clip_len = clip_start;
    try painter.pushRoundedClip(fitted, .{}, transform, false);

    var cursors_buffer: [64]geometry.Point = @splat(.{});
    for (document.items.items) |item| switch (item) {
        .shape => |shape_index| try paintShape(painter, document, document.shapes.items[shape_index], device_from_user, opacity),
        .text => |text_index| try paintText(painter, prepared, text_index, device_from_user, opacity, &cursors_buffer),
    };
}

fn paintShape(
    painter: *raster.Painter,
    document: *const svg.Document,
    shape: svg.Shape,
    device_from_user: AffineTransform,
    opacity: f32,
) !void {
    const style = shape.style;
    const has_fill = style.fill != null or style.fill_server != null;
    const has_stroke = style.stroke != null and style.stroke_width > 0;
    if (!has_fill and !has_stroke) return;
    const ops = document.ops.items[shape.first_op..][0..shape.op_count];
    const bounds = shapeBounds(ops);
    const device_from_shape = device_from_user.multiply(shape.transform);

    const clip_start = painter.clip_len;
    defer painter.clip_len = clip_start;
    try pushClipChain(painter, document, shape.clips, device_from_user, shape.transform, bounds);

    if (style.fill_server) |reference| {
        if (document.gradientFor(reference)) |gradient| {
            if (path.invert(device_from_shape)) |inverse| {
                painter.shape.reset(device_from_shape);
                try appendOps(&painter.shape, ops);
                try painter.fillShape(&painter.shape, rule(style.fill_rule), gradientPaint(gradient, bounds, inverse), opacity * style.opacity * style.fill_opacity);
            }
        }
    } else if (style.fill) |fill| {
        painter.shape.reset(device_from_shape);
        try appendOps(&painter.shape, ops);
        try painter.fillShape(&painter.shape, rule(style.fill_rule), .{ .solid = raster.premultiply(fill) }, opacity * style.opacity * style.fill_opacity);
    }

    if (style.stroke) |stroke| if (style.stroke_width > 0) {
        painter.stroke_source.reset(.identity);
        painter.stroke_source.tolerance = path.default_tolerance / path.transformScale(device_from_shape);
        try appendOps(&painter.stroke_source, ops);
        try painter.strokeSource(device_from_shape, .{
            .width = style.stroke_width,
            .join = switch (style.line_join) {
                .miter => .miter,
                .round => .round,
                .bevel => .bevel,
            },
            .cap = switch (style.line_cap) {
                .butt => .butt,
                .round => .round,
                .square => .square,
            },
            .miter_limit = style.miter_limit,
            .dash = style.dash_values[0..style.dash_len],
            .dash_offset = style.dash_offset,
        }, .{ .solid = raster.premultiply(stroke) }, opacity * style.opacity * style.stroke_opacity);
    };
}

fn paintText(
    painter: *raster.Painter,
    prepared: *const Prepared,
    text_index: usize,
    device_from_user: AffineTransform,
    opacity: f32,
    cursors: []geometry.Point,
) !void {
    const document = &prepared.document;
    const text_item = document.texts.items[text_index];
    const layout = prepared.texts[text_index];
    if (layout.run_count == 0) return;
    const cursor = &cursors[@min(text_item.group_id, cursors.len - 1)];
    const logical_x = (text_item.x orelse cursor.x) + text_item.dx;
    const logical_y = (text_item.y orelse cursor.y) + text_item.dy;
    defer cursor.* = .{ .x = logical_x + layout.width, .y = logical_y };

    const anchor_offset: f32 = switch (text_item.style.text_anchor) {
        .middle => -layout.width / 2,
        .start => if (text_item.style.direction == .rtl) -layout.width else 0,
        .end => if (text_item.style.direction == .rtl) 0 else -layout.width,
    };
    const first_run = prepared.runs.items[layout.first_run];
    const metrics = first_run.resolved.metrics();
    const baseline_adjustment: f32 = switch (text_item.style.dominant_baseline) {
        .alphabetic => 0,
        .middle, .central => text_item.style.font_size * (metrics.ascentRatio() - 0.5),
        .hanging => text_item.style.font_size * metrics.ascentRatio() * 0.8,
    };
    const bounds = geometry.Rect{
        .x = logical_x + anchor_offset,
        .y = logical_y - text_item.style.font_size * metrics.ascentRatio(),
        .width = layout.width,
        .height = text_item.style.font_size,
    };
    const fill = text_item.style.fill orelse geometry.Color.black;
    const device_from_text = device_from_user.multiply(text_item.transform);

    const clip_start = painter.clip_len;
    defer painter.clip_len = clip_start;
    try pushClipChain(painter, document, text_item.clips, device_from_user, text_item.transform, bounds);

    painter.shape.reset(device_from_text);
    var x = logical_x + anchor_offset;
    const baseline = logical_y + baseline_adjustment;
    for (prepared.runs.items[layout.first_run..][0..layout.run_count]) |run| {
        const run_metrics = run.resolved.metrics();
        const units = text_item.style.font_size / @as(f32, @floatFromInt(run_metrics.units_per_em));
        var cursor_x: f32 = 0;
        var cursor_y: f32 = 0;
        for (run.shaped.glyphs) |glyph| {
            const glyph_x = x + cursor_x + @as(f32, @floatFromInt(glyph.x_offset)) * units;
            const glyph_y = baseline - cursor_y - @as(f32, @floatFromInt(glyph.y_offset)) * units;
            try painter.appendGlyph(run.resolved, glyph.glyph_id, glyph_x, glyph_y, units);
            cursor_x += @as(f32, @floatFromInt(glyph.x_advance)) * units;
            cursor_y += @as(f32, @floatFromInt(glyph.y_advance)) * units;
            if (glyph.maps_cluster) {
                cursor_x += text_item.style.letter_spacing;
                const start: usize = glyph.cluster_start;
                const end: usize = glyph.cluster_end;
                if (end == start + 1 and end <= run.text.len and run.text[start] == ' ') cursor_x += text_item.style.word_spacing;
            }
        }
        x += run.width;
    }
    try painter.fillShape(&painter.shape, .nonzero, .{ .solid = raster.premultiply(fill) }, opacity * text_item.style.opacity * text_item.style.fill_opacity);
}

/// Pushes each referenced clip path as the union of its shapes, mapped like
/// the PDF writer: item transform, optional object bounding box, shape.
fn pushClipChain(
    painter: *raster.Painter,
    document: *const svg.Document,
    chain: svg.ClipChain,
    device_from_user: AffineTransform,
    item_transform: AffineTransform,
    target_bounds: geometry.Rect,
) !void {
    for (chain.slice()) |reference| {
        const clip = document.clipFor(reference) orelse continue;
        const reserved = painter.nextClipBuilder(.identity) orelse return;
        var evenodd = false;
        for (document.shapes.items[clip.first_shape..][0..clip.shape_count]) |clip_shape| {
            var transform = device_from_user.multiply(item_transform);
            if (clip.object_bounding_box) transform = transform.multiply(.{
                .a = target_bounds.width,
                .d = target_bounds.height,
                .e = target_bounds.x,
                .f = target_bounds.y,
            });
            reserved.builder.transform = transform.multiply(clip_shape.transform);
            try appendOps(reserved.builder, document.ops.items[clip_shape.first_op..][0..clip_shape.op_count]);
            evenodd = evenodd or clip_shape.style.fill_rule == .evenodd;
        }
        painter.pushPathClip(reserved.index, if (evenodd) .evenodd else .nonzero, false);
    }
}

fn appendOps(builder: *path.Builder, ops: []const svg.PathOp) !void {
    for (ops) |op| switch (op) {
        .move_to => |point| try builder.moveTo(point),
        .line_to => |point| try builder.lineTo(point),
        .cubic_to => |curve| try builder.cubicTo(curve.control1, curve.control2, curve.end),
        .close => builder.close(),
    };
}

fn rule(fill_rule: svg.FillRule) raster.coverage.FillRule {
    return if (fill_rule == .evenodd) .evenodd else .nonzero;
}

fn gradientPaint(gradient: *const svg.Gradient, bounds: geometry.Rect, inverse: AffineTransform) raster.Paint {
    var stops = raster.Stops{};
    for (gradient.stops[0..gradient.stop_len]) |stop| stops.append(stop.offset, stop.color);
    if (gradient.kind == .linear) {
        return .{ .linear = .{
            .inverse = inverse,
            .start = gradient.transform.applyPoint(.{
                .x = resolveLength(gradient.x1, bounds.x, bounds.width, gradient.object_bounding_box),
                .y = resolveLength(gradient.y1, bounds.y, bounds.height, gradient.object_bounding_box),
            }),
            .end = gradient.transform.applyPoint(.{
                .x = resolveLength(gradient.x2, bounds.x, bounds.width, gradient.object_bounding_box),
                .y = resolveLength(gradient.y2, bounds.y, bounds.height, gradient.object_bounding_box),
            }),
            .stops = stops,
        } };
    }
    const radius: geometry.Point = if (gradient.object_bounding_box or gradient.radius.percent)
        .{ .x = gradient.radius.value * bounds.width, .y = gradient.radius.value * bounds.height }
    else
        .{ .x = gradient.radius.value, .y = gradient.radius.value };
    return .{ .radial = .{
        .inverse = inverse,
        .center = gradient.transform.applyPoint(.{
            .x = resolveLength(gradient.cx, bounds.x, bounds.width, gradient.object_bounding_box),
            .y = resolveLength(gradient.cy, bounds.y, bounds.height, gradient.object_bounding_box),
        }),
        .radius_x = @max(radius.x, 0.001),
        .radius_y = @max(radius.y, 0.001),
        .stops = stops,
    } };
}

fn resolveLength(length: svg.GradientLength, origin: f32, extent: f32, object_bbox: bool) f32 {
    if (object_bbox or length.percent) return origin + length.value * extent;
    return length.value;
}

fn shapeBounds(ops: []const svg.PathOp) geometry.Rect {
    var bounds = path.Bounds{};
    for (ops) |op| switch (op) {
        .move_to, .line_to => |point| bounds.include(point),
        .cubic_to => |curve| {
            bounds.include(curve.control1);
            bounds.include(curve.control2);
            bounds.include(curve.end);
        },
        .close => {},
    };
    if (bounds.isEmpty()) return .{};
    return .{ .x = bounds.min_x, .y = bounds.min_y, .width = bounds.max_x - bounds.min_x, .height = bounds.max_y - bounds.min_y };
}

test "rasterize a filled and stroked SVG data URL" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const display_list = @import("../display_list.zig");
    const svg_source = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 10'><rect x='0' y='0' width='10' height='10' fill='#ff0000'/><path d='M12 5 L20 5' stroke='#0000ff' stroke-width='2'/></svg>";
    const encoded = try arena.alloc(u8, std.base64.standard.Encoder.calcSize(svg_source.len));
    _ = std.base64.standard.Encoder.encode(encoded, svg_source);
    const source = try std.fmt.allocPrint(arena, "data:image/svg+xml;base64,{s}", .{encoded});
    var list = display_list.DisplayList{
        .commands = .empty,
        .page_count = 1,
        .page_spec = .{ .width_points = 40 * geometry.css_px_to_pdf_points, .height_points = 20 * geometry.css_px_to_pdf_points },
    };
    try list.commands.append(arena, .{ .page_index = 0, .command = .{ .image = .{
        .rect = .{ .x = 0, .y = 0, .width = 40, .height = 20 },
        .source = source,
    } } });
    const pixmap = try raster.renderPage(arena, &list, 0, .{ .shaping_mode = .identity });
    const red = pixmap.pixels[(10 * 40 + 10) * 4 ..][0..4];
    try std.testing.expectEqual([4]u8{ 255, 0, 0, 255 }, red.*);
    const blue = pixmap.pixels[(10 * 40 + 32) * 4 ..][0..4];
    try std.testing.expectEqual(@as(u8, 255), blue[2]);
    const empty = pixmap.pixels[(2 * 40 + 32) * 4 ..][0..4];
    try std.testing.expectEqual(@as(u8, 0), empty[3]);
}
