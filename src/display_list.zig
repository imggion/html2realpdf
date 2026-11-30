//! Backend-neutral painting commands produced from paged layout fragments.

const std = @import("std");
const box = @import("box.zig");
const geometry = @import("geometry.zig");
const layout = @import("layout.zig");
const pagination = @import("pagination.zig");
pub const paint = struct {
    pub const types = @import("paint/types.zig");
    pub const stacking = @import("paint/stacking.zig");
    pub const backgrounds = @import("paint/backgrounds.zig");
    pub const borders = @import("paint/borders.zig");
    pub const effects = @import("paint/effects.zig");
};

pub const TextRun = paint.types.TextRun;
pub const FillRect = paint.types.FillRect;
pub const FillRoundedRect = paint.types.FillRoundedRect;
pub const StrokeRoundedRect = paint.types.StrokeRoundedRect;
pub const StrokeRoundedBorder = paint.types.StrokeRoundedBorder;
pub const StrokeLine = paint.types.StrokeLine;
pub const LinkAnnotation = paint.types.LinkAnnotation;
pub const Image = paint.types.Image;
pub const GradientStop = paint.types.GradientStop;
pub const GradientStops = paint.types.GradientStops;
pub const LinearGradient = paint.types.LinearGradient;
pub const RadialGradient = paint.types.RadialGradient;
pub const ConicGradient = paint.types.ConicGradient;
pub const BoxShadow = paint.types.BoxShadow;
pub const Command = paint.types.Command;
pub const PageCommand = paint.types.PageCommand;
pub const DisplayList = paint.types.DisplayList;
pub const isEmbeddedImageSource = paint.backgrounds.isEmbeddedImageSource;
pub const firstExternalBackground = paint.backgrounds.firstExternalSource;

pub fn build(allocator: std.mem.Allocator, document: *const pagination.PagedDocument) !DisplayList {
    var commands = try std.ArrayList(PageCommand).initCapacity(allocator, document.fragments.items.len * 2);
    errdefer commands.deinit(allocator);
    const ordered = try paint.stacking.orderedFragments(allocator, document.fragments.items);
    defer allocator.free(ordered);

    for (ordered) |fragment_index| {
        const paged = &document.fragments.items[fragment_index];
        const fragment = paged.fragment;
        const command_start = commands.items.len;
        try paint.effects.appendOuterBoxShadows(allocator, &commands, paged.page_index, fragment);
        try paint.backgrounds.append(allocator, &commands, paged.page_index, fragment);
        try paint.effects.appendInsetBoxShadows(allocator, &commands, paged.page_index, fragment);
        try paint.borders.append(allocator, &commands, paged.page_index, fragment);

        if (fragment.kind == .text) {
            try paint.effects.appendTextShadows(allocator, &commands, paged.page_index, fragment);
            try commands.append(allocator, .{
                .page_index = paged.page_index,
                .command = .{ .text = .{
                    .position = .{ .x = fragment.rect.x, .y = fragment.rect.y },
                    .width = fragment.rect.width,
                    .text = fragment.text orelse "",
                    .shaped = fragment.shaped,
                    .leading_space = fragment.leading_space,
                    .line_id = fragment.line_id,
                    .font_size = fragment.font_size,
                    .font_family = fragment.font_family,
                    .letter_spacing = fragment.letter_spacing,
                    .word_spacing = fragment.word_spacing,
                    .font_weight = fragment.font_weight,
                    .font_style = fragment.font_style,
                    .color = fragment.color,
                } },
            });
            try paint.effects.appendTextDecoration(allocator, &commands, paged.page_index, fragment);
        } else if (fragment.kind == .replaced) {
            // An empty source is an omitted resource (for example an
            // unsupported inline SVG): it keeps its layout box and paints nothing.
            if (fragment.image_source) |source| painted: {
                if (source.len == 0) break :painted;
                const content_rect = fragment.image_content_rect orelse fragment.rect;
                const content_radii = replacedContentRadii(fragment, content_rect);
                try commands.append(allocator, .{
                    .page_index = paged.page_index,
                    .command = .{ .image = .{
                        .rect = content_rect,
                        .source = source,
                        .intrinsic_width = fragment.intrinsic_width,
                        .intrinsic_height = fragment.intrinsic_height,
                        .object_fit = fragment.object_fit,
                        .object_position = fragment.object_position,
                        .paint_clip = if (content_radii.hasRadius()) content_rect else null,
                        .paint_clip_radii = content_radii,
                    } },
                });
            } else if (edgeIsZero(fragment.border)) {
                const placeholder = geometry.Color{ .red = 0.6, .green = 0.6, .blue = 0.6 };
                try paint.borders.appendRectOutline(allocator, &commands, paged.page_index, fragment.rect, 1, placeholder);
            }
        }

        if (fragment.link_url) |url| {
            if (isSafeAbsolutePdfLink(url)) {
                const annotation_rect: ?geometry.Rect = if (fragment.clip_rect) |clip| fragment.rect.intersection(clip) else fragment.rect;
                if (annotation_rect) |rect| try commands.append(allocator, .{
                    .page_index = paged.page_index,
                    .command = .{ .link = .{ .rect = rect, .url = url } },
                });
            }
        }
        for (commands.items[command_start..]) |*command| {
            command.clip_rect = fragment.clip_rect;
            command.clip_radii = fragment.clip_radii;
            command.clip_transform = fragment.clip_transform;
            command.clip_paths = fragment.clip_paths;
            command.opacity = if (fragment.opacity_groups.len > 0) 1 else fragment.opacity;
            command.opacity_groups = fragment.opacity_groups;
            command.transform = fragment.transform;
        }
    }

    return .{
        .commands = commands,
        .page_count = document.page_count,
        .page_spec = document.page_spec,
        .page_specs = document.page_specs.items,
    };
}

/// A replaced element's content is clipped to its content-edge curve: the
/// border radii reduced by border and padding widths (CSS Backgrounds 3
/// §5.3). Returns no radius when the element is not rounded so square images
/// keep their plain rectangular clip.
fn replacedContentRadii(fragment: layout.Fragment, content_rect: geometry.Rect) box.ResolvedBorderRadii {
    var radii = fragment.border_radii.resolve(fragment.rect.width, fragment.rect.height);
    if (!radii.hasRadius() and fragment.border_radius > 0) {
        radii = box.ResolvedBorderRadii.uniform(fragment.border_radius).normalized(fragment.rect.width, fragment.rect.height);
    }
    if (!radii.hasRadius()) return .{};
    const insets = box.EdgeSizes{
        .top = @max(content_rect.y - fragment.rect.y, 0),
        .right = @max((fragment.rect.x + fragment.rect.width) - (content_rect.x + content_rect.width), 0),
        .bottom = @max(fragment.rect.bottom() - content_rect.bottom(), 0),
        .left = @max(content_rect.x - fragment.rect.x, 0),
    };
    return radii.inset(insets).normalized(content_rect.width, content_rect.height);
}

fn edgeIsZero(edge: @import("box.zig").EdgeSizes) bool {
    return edge.top == 0 and edge.right == 0 and edge.bottom == 0 and edge.left == 0;
}

/// Rejects relative, unresolved, and viewer-active URLs before they become commands.
fn isSafeAbsolutePdfLink(url: []const u8) bool {
    if (!hasValidUriBytes(url)) return false;
    const parsed = std.Uri.parse(url) catch return false;
    const hierarchical = std.ascii.eqlIgnoreCase(parsed.scheme, "http") or
        std.ascii.eqlIgnoreCase(parsed.scheme, "https") or
        std.ascii.eqlIgnoreCase(parsed.scheme, "ftp");
    if (hierarchical) return hasValidHierarchicalHost(parsed);

    if (std.ascii.eqlIgnoreCase(parsed.scheme, "mailto")) {
        return !parsed.path.isEmpty() or parsed.query != null;
    }
    return std.ascii.eqlIgnoreCase(parsed.scheme, "tel") and !parsed.path.isEmpty();
}

fn hasValidUriBytes(url: []const u8) bool {
    var index: usize = 0;
    while (index < url.len) : (index += 1) {
        const byte = url[index];
        if (std.ascii.isAlphanumeric(byte) or std.mem.indexOfScalar(u8, "-._~:/?#[]@!$&'()*+,;=", byte) != null) continue;
        if (byte != '%' or index + 2 >= url.len or !std.ascii.isHex(url[index + 1]) or !std.ascii.isHex(url[index + 2])) return false;
        index += 2;
    }
    return true;
}

fn hasValidHierarchicalHost(parsed: std.Uri) bool {
    const component = parsed.host orelse return false;
    const host = switch (component) {
        .raw, .percent_encoded => |value| value,
    };
    if (host.len >= 2 and host[0] == '[' and host[host.len - 1] == ']') {
        _ = std.Io.net.IpAddress.parseIp6(host[1 .. host.len - 1], 0) catch return false;
        return true;
    }
    if (isNumericHost(host)) {
        _ = std.Io.net.IpAddress.parseIp4(host, 0) catch return false;
        return true;
    }
    std.Io.net.HostName.validate(host) catch return false;
    return true;
}

fn isNumericHost(host: []const u8) bool {
    for (host) |byte| switch (byte) {
        '0'...'9' => {},
        '.' => {},
        else => return false,
    };
    return true;
}

test "accept only safe absolute PDF links" {
    const accepted = [_][]const u8{
        "https://example.com/report",
        "HTTP://example.com/report",
        "ftp://files.example.com/report.pdf",
        "https://[2001:db8::1]/report",
        "mailto:owner@example.com",
        "mailto:?subject=Report",
        "tel:+390612345678",
    };
    for (accepted) |url| try std.testing.expect(isSafeAbsolutePdfLink(url));

    const rejected = [_][]const u8{
        "/reports/weekly",
        "reports/weekly",
        "//example.com/report",
        "https:relative",
        "https:///missing-host",
        "http://[]",
        "http://example.com%2fevil.test",
        "http://999.999.999.999",
        "http://4294967296",
        "http://999.999.999",
        "http://256.1",
        "https://example.com/has a space",
        "https://example.com/%not-hex",
        "https://example.com/路径",
        "mailto:",
        "tel:",
        "javascript:alert(1)",
        "data:text/html,unsafe",
        "file:///etc/passwd",
        "not a url",
    };
    for (rejected) |url| try std.testing.expect(!isSafeAbsolutePdfLink(url));
}

test "build text and border commands" {
    const allocator = std.testing.allocator;
    var fragments = try std.ArrayList(pagination.PagedFragment).initCapacity(allocator, 1);
    defer fragments.deinit(allocator);
    try fragments.append(allocator, .{
        .page_index = 0,
        .fragment = .{
            .kind = .text,
            .source_box = 0,
            .rect = .{ .width = 20, .height = 18 },
            .text = "Hello",
            .border = .{ .bottom = 1 },
        },
    });
    const paged = pagination.PagedDocument{
        .fragments = fragments,
        .page_count = 1,
        .page_spec = pagination.PageSpec.standard(.a4, .portrait, .{}),
    };
    _ = layout;
    var list = try build(allocator, &paged);
    defer list.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 2), list.commands.items.len);
    try std.testing.expect(list.commands.items[1].command == .text);
}

test "build rounded fill and uniform rounded border commands" {
    const allocator = std.testing.allocator;
    var fragments = try std.ArrayList(pagination.PagedFragment).initCapacity(allocator, 1);
    defer fragments.deinit(allocator);
    try fragments.append(allocator, .{
        .page_index = 0,
        .fragment = .{
            .kind = .box,
            .source_box = 0,
            .rect = .{ .width = 120, .height = 60 },
            .background = .{ .red = 0.9, .green = 0.95, .blue = 1 },
            .border = .{ .top = 1, .right = 1, .bottom = 1, .left = 1 },
            .border_paint = .{
                .top_style = .solid,
                .right_style = .solid,
                .bottom_style = .solid,
                .left_style = .solid,
            },
            .border_radius = 12,
        },
    });
    const paged = pagination.PagedDocument{
        .fragments = fragments,
        .page_count = 1,
        .page_spec = pagination.PageSpec.standard(.a4, .portrait, .{}),
    };
    var list = try build(allocator, &paged);
    defer list.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 2), list.commands.items.len);
    try std.testing.expect(list.commands.items[0].command == .fill_rounded_rect);
    try std.testing.expect(list.commands.items[1].command == .stroke_rounded_rect);
}

test "build per-corner elliptical paint and rounded clip commands" {
    const allocator = std.testing.allocator;
    var fragments = try std.ArrayList(pagination.PagedFragment).initCapacity(allocator, 1);
    defer fragments.deinit(allocator);
    try fragments.append(allocator, .{
        .page_index = 0,
        .fragment = .{
            .kind = .box,
            .source_box = 0,
            .rect = .{ .width = 200, .height = 100 },
            .background = .{ .red = 0.2, .green = 0.4, .blue = 0.8 },
            .border_radii = .{
                .top_left = .{ .x = .{ .percent = 0.1 }, .y = .{ .percent = 0.2 } },
                .top_right = .{ .x = .{ .px = 30 }, .y = .{ .px = 12 } },
            },
            .clip_rect = .{ .width = 180, .height = 80 },
            .clip_radii = .{ .top_left = .{ .x = 15, .y = 8 } },
        },
    });
    const paged = pagination.PagedDocument{
        .fragments = fragments,
        .page_count = 1,
        .page_spec = pagination.PageSpec.standard(.a4, .portrait, .{}),
    };
    var list = try build(allocator, &paged);
    defer list.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 1), list.commands.items.len);
    const page_command = list.commands.items[0];
    try std.testing.expect(page_command.command == .fill_rounded_rect);
    try std.testing.expectApproxEqAbs(@as(f32, 20), page_command.command.fill_rounded_rect.radii.top_left.x, 0.001);
    try std.testing.expectApproxEqAbs(@as(f32, 20), page_command.command.fill_rounded_rect.radii.top_left.y, 0.001);
    try std.testing.expectApproxEqAbs(@as(f32, 30), page_command.command.fill_rounded_rect.radii.top_right.x, 0.001);
    try std.testing.expect(page_command.clip_radii != null);
    try std.testing.expectEqual(box.ResolvedCornerRadius{ .x = 15, .y = 8 }, page_command.clip_radii.?.top_left);
}

test "rounded replaced images clip to their content-edge curve" {
    const allocator = std.testing.allocator;
    var fragments = try std.ArrayList(pagination.PagedFragment).initCapacity(allocator, 2);
    defer fragments.deinit(allocator);
    const corner = box.CornerRadius{ .x = .{ .px = 33554428 }, .y = .{ .px = 33554428 } };
    try fragments.append(allocator, .{
        .page_index = 0,
        .fragment = .{
            .kind = .replaced,
            .source_box = 0,
            .rect = .{ .x = 10, .y = 10, .width = 64, .height = 48 },
            .border = .{ .top = 2, .right = 2, .bottom = 2, .left = 2 },
            // Tailwind v4 `rounded-full` clamps to the parser limit.
            .border_radii = .{ .top_left = corner, .top_right = corner, .bottom_right = corner, .bottom_left = corner },
            .image_source = "data:image/png;base64,AA==",
            .image_content_rect = .{ .x = 12, .y = 12, .width = 60, .height = 44 },
        },
    });
    try fragments.append(allocator, .{ .page_index = 0, .fragment = .{
        .kind = .replaced,
        .source_box = 1,
        .rect = .{ .x = 100, .y = 10, .width = 40, .height = 40 },
        .image_source = "data:image/png;base64,AA==",
    } });
    const paged = pagination.PagedDocument{
        .fragments = fragments,
        .page_count = 1,
        .page_spec = pagination.PageSpec.standard(.a4, .portrait, .{}),
    };
    var list = try build(allocator, &paged);
    defer list.deinit(allocator);

    var images: [2]paint.types.Image = undefined;
    var count: usize = 0;
    for (list.commands.items) |command| {
        if (command.command != .image) continue;
        images[count] = command.command.image;
        count += 1;
    }
    try std.testing.expectEqual(@as(usize, 2), count);

    // The border-box pill (radius 24) shrinks by the 2px border to radius 22.
    const rounded = images[0];
    try std.testing.expectEqual(geometry.Rect{ .x = 12, .y = 12, .width = 60, .height = 44 }, rounded.paint_clip.?);
    try std.testing.expectApproxEqAbs(@as(f32, 22), rounded.paint_clip_radii.top_left.x, 0.001);
    try std.testing.expectApproxEqAbs(@as(f32, 22), rounded.paint_clip_radii.bottom_right.y, 0.001);

    // Square images keep the plain rectangular clip.
    try std.testing.expect(images[1].paint_clip == null);
}

test "build asymmetric partial rounded border commands" {
    const allocator = std.testing.allocator;
    var fragments = try std.ArrayList(pagination.PagedFragment).initCapacity(allocator, 1);
    defer fragments.deinit(allocator);
    try fragments.append(allocator, .{
        .page_index = 0,
        .fragment = .{
            .kind = .box,
            .source_box = 0,
            .rect = .{ .width = 120, .height = 60 },
            .border = .{ .top = 3, .right = 1, .left = 2 },
            .border_paint = .{
                .top_color = .{ .red = 1, .green = 0, .blue = 0 },
                .right_color = .{ .red = 0, .green = 1, .blue = 0 },
                .bottom_style = .none,
                .left_color = .{ .red = 0, .green = 0, .blue = 1 },
            },
            .border_radii = .{
                .top_left = .{ .x = .{ .px = 18 }, .y = .{ .px = 9 } },
                .top_right = .{ .x = .{ .px = 12 }, .y = .{ .px = 6 } },
                .bottom_right = .{ .x = .{ .px = 16 }, .y = .{ .px = 8 } },
                .bottom_left = .{ .x = .{ .px = 10 }, .y = .{ .px = 5 } },
            },
        },
    });
    const paged = pagination.PagedDocument{
        .fragments = fragments,
        .page_count = 1,
        .page_spec = pagination.PageSpec.standard(.a4, .portrait, .{}),
    };
    var list = try build(allocator, &paged);
    defer list.deinit(allocator);

    try std.testing.expectEqual(@as(usize, 1), list.commands.items.len);
    try std.testing.expect(list.commands.items[0].command == .stroke_rounded_border);
    try std.testing.expectEqual(@as(f32, 3), list.commands.items[0].command.stroke_rounded_border.border.top);
    try std.testing.expectEqual(@import("box.zig").BorderStyle.none, list.commands.items[0].command.stroke_rounded_border.paint.bottom_style);
}

test "propagate fragment clipping to every paint command" {
    const allocator = std.testing.allocator;
    var fragments = try std.ArrayList(pagination.PagedFragment).initCapacity(allocator, 1);
    defer fragments.deinit(allocator);
    try fragments.append(allocator, .{
        .page_index = 0,
        .fragment = .{
            .kind = .text,
            .source_box = 0,
            .rect = .{ .x = 5, .y = 5, .width = 80, .height = 18 },
            .clip_rect = .{ .x = 10, .y = 5, .width = 30, .height = 18 },
            .text = "clipped",
            .text_decoration = .underline,
            .link_url = "https://example.com/clipped",
        },
    });
    const paged = pagination.PagedDocument{
        .fragments = fragments,
        .page_count = 1,
        .page_spec = pagination.PageSpec.standard(.a4, .portrait, .{}),
    };
    var list = try build(allocator, &paged);
    defer list.deinit(allocator);
    try std.testing.expect(list.commands.items.len >= 3);
    for (list.commands.items) |command| try std.testing.expect(command.clip_rect != null);
    for (list.commands.items) |command| if (command.command == .link) {
        try std.testing.expectApproxEqAbs(@as(f32, 30), command.command.link.rect.width, 0.01);
        return;
    };
    return error.TestExpectedEqual;
}

test "propagate fragment transforms to every paint command" {
    const allocator = std.testing.allocator;
    var fragments = try std.ArrayList(pagination.PagedFragment).initCapacity(allocator, 1);
    defer fragments.deinit(allocator);
    const transform = geometry.AffineTransform.translation(12, 8).multiply(geometry.AffineTransform.scaling(1.5, 0.75));
    try fragments.append(allocator, .{ .page_index = 0, .fragment = .{
        .kind = .text,
        .source_box = 0,
        .rect = .{ .width = 40, .height = 18 },
        .text = "linked",
        .text_decoration = .underline,
        .link_url = "https://example.com/transform",
        .transform = transform,
    } });
    const paged = pagination.PagedDocument{
        .fragments = fragments,
        .page_count = 1,
        .page_spec = pagination.PageSpec.standard(.a4, .portrait, .{}),
    };
    var list = try build(allocator, &paged);
    defer list.deinit(allocator);
    try std.testing.expect(list.commands.items.len >= 3);
    for (list.commands.items) |command| try std.testing.expect(command.transform.approxEqual(transform, 0.001));
}

test "sort paged fragments by tree-derived stacking order" {
    const allocator = std.testing.allocator;
    var fragments = try std.ArrayList(pagination.PagedFragment).initCapacity(allocator, 3);
    defer fragments.deinit(allocator);
    try fragments.append(allocator, .{ .page_index = 0, .fragment = .{
        .kind = .box,
        .source_box = 2,
        .rect = .{ .width = 10, .height = 10 },
        .background = .{ .red = 1, .green = 0, .blue = 0 },
        .paint_order = 3,
    } });
    try fragments.append(allocator, .{ .page_index = 0, .fragment = .{
        .kind = .box,
        .source_box = 0,
        .rect = .{ .width = 10, .height = 10 },
        .background = .{ .red = 0, .green = 0, .blue = 1 },
        .paint_order = 1,
    } });
    try fragments.append(allocator, .{ .page_index = 0, .fragment = .{
        .kind = .box,
        .source_box = 1,
        .rect = .{ .width = 10, .height = 10 },
        .background = .{ .red = 0, .green = 1, .blue = 0 },
        .paint_order = 2,
    } });
    const paged = pagination.PagedDocument{
        .fragments = fragments,
        .page_count = 1,
        .page_spec = pagination.PageSpec.standard(.a4, .portrait, .{}),
    };
    var list = try build(allocator, &paged);
    defer list.deinit(allocator);
    try std.testing.expectApproxEqAbs(@as(f32, 1), list.commands.items[0].command.fill_rect.color.blue, 0.001);
    try std.testing.expectApproxEqAbs(@as(f32, 1), list.commands.items[1].command.fill_rect.color.green, 0.001);
    try std.testing.expectApproxEqAbs(@as(f32, 1), list.commands.items[2].command.fill_rect.color.red, 0.001);
}
