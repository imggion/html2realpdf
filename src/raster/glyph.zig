//! TrueType `glyf` outline decoding for raster text.
//!
//! Outlines stay in font units and are cached per face and glyph for one
//! render; each draw maps them through the run's size and position. No
//! hinting is applied, matching high-density browser text rendering.

const std = @import("std");
const font = @import("../font.zig");
const geometry = @import("../geometry.zig");
const path = @import("path.zig");

pub const Op = union(enum) {
    move: geometry.Point,
    line: geometry.Point,
    quad: struct { control: geometry.Point, end: geometry.Point },
    close,
};

const max_component_depth = 8;
const max_points = 65_535;

pub const Cache = struct {
    allocator: std.mem.Allocator,
    outlines: std.AutoHashMapUnmanaged(u64, []const Op) = .empty,
    tables: std.AutoHashMapUnmanaged(usize, font.GlyphOutlineTables) = .empty,

    pub fn init(allocator: std.mem.Allocator) Cache {
        return .{ .allocator = allocator };
    }

    /// Returns the cached outline. Malformed glyph records draw nothing
    /// instead of failing the render, mirroring how viewers skip bad glyphs.
    pub fn outline(self: *Cache, resolved: font.ResolvedFont, glyph_id: u16) ![]const Op {
        const key = (@as(u64, @intCast(resolved.id)) << 16) | glyph_id;
        if (self.outlines.get(key)) |cached| return cached;
        const tables = try self.tablesFor(resolved);
        var ops: std.ArrayList(Op) = .empty;
        errdefer ops.deinit(self.allocator);
        appendGlyph(self.allocator, &ops, tables, glyph_id, .identity, 0) catch |err| switch (err) {
            error.OutOfMemory => return err,
            else => ops.clearRetainingCapacity(),
        };
        const owned = try ops.toOwnedSlice(self.allocator);
        try self.outlines.put(self.allocator, key, owned);
        return owned;
    }

    fn tablesFor(self: *Cache, resolved: font.ResolvedFont) !?font.GlyphOutlineTables {
        if (self.tables.get(resolved.id)) |tables| return tables;
        const tables = font.GlyphOutlineTables.init(resolved.data) catch return null;
        try self.tables.put(self.allocator, resolved.id, tables);
        return tables;
    }
};

/// Appends `ops` to `builder` with font units mapped by `transform`.
pub fn appendOutline(builder: *path.Builder, ops: []const Op, transform: geometry.AffineTransform) !void {
    for (ops) |op| switch (op) {
        .move => |point| try builder.moveTo(transform.applyPoint(point)),
        .line => |point| try builder.lineTo(transform.applyPoint(point)),
        .quad => |curve| try builder.quadTo(transform.applyPoint(curve.control), transform.applyPoint(curve.end)),
        .close => builder.close(),
    };
}

const ComponentTransform = struct {
    a: f32 = 1,
    b: f32 = 0,
    c: f32 = 0,
    d: f32 = 1,
    e: f32 = 0,
    f: f32 = 0,

    const identity: ComponentTransform = .{};

    fn apply(self: ComponentTransform, x: f32, y: f32) geometry.Point {
        return .{ .x = self.a * x + self.c * y + self.e, .y = self.b * x + self.d * y + self.f };
    }

    fn then(self: ComponentTransform, outer: ComponentTransform) ComponentTransform {
        return .{
            .a = outer.a * self.a + outer.c * self.b,
            .b = outer.b * self.a + outer.d * self.b,
            .c = outer.a * self.c + outer.c * self.d,
            .d = outer.b * self.c + outer.d * self.d,
            .e = outer.a * self.e + outer.c * self.f + outer.e,
            .f = outer.b * self.e + outer.d * self.f + outer.f,
        };
    }
};

fn appendGlyph(
    allocator: std.mem.Allocator,
    ops: *std.ArrayList(Op),
    maybe_tables: ?font.GlyphOutlineTables,
    glyph_id: u16,
    transform: ComponentTransform,
    depth: usize,
) !void {
    const tables = maybe_tables orelse return;
    if (depth > max_component_depth) return error.InvalidFont;
    const data = try tables.glyphData(glyph_id);
    if (data.len == 0) return;
    if (data.len < 10) return error.InvalidFont;
    const contour_count = readI16(data, 0) orelse return error.InvalidFont;
    if (contour_count >= 0) return appendSimpleGlyph(allocator, ops, data, @intCast(contour_count), transform);

    var offset: usize = 10;
    while (true) {
        const flags = readU16(data, offset) orelse return error.InvalidFont;
        const component = readU16(data, offset + 2) orelse return error.InvalidFont;
        offset += 4;
        var dx: f32 = 0;
        var dy: f32 = 0;
        if ((flags & 0x0001) != 0) {
            const first = readI16(data, offset) orelse return error.InvalidFont;
            const second = readI16(data, offset + 2) orelse return error.InvalidFont;
            if ((flags & 0x0002) != 0) {
                dx = @floatFromInt(first);
                dy = @floatFromInt(second);
            }
            offset += 4;
        } else {
            if (offset + 2 > data.len) return error.InvalidFont;
            if ((flags & 0x0002) != 0) {
                dx = @floatFromInt(@as(i8, @bitCast(data[offset])));
                dy = @floatFromInt(@as(i8, @bitCast(data[offset + 1])));
            }
            offset += 2;
        }
        var local = ComponentTransform{ .e = dx, .f = dy };
        if ((flags & 0x0008) != 0) {
            const scale = f2dot14(data, offset) orelse return error.InvalidFont;
            local.a = scale;
            local.d = scale;
            offset += 2;
        } else if ((flags & 0x0040) != 0) {
            local.a = f2dot14(data, offset) orelse return error.InvalidFont;
            local.d = f2dot14(data, offset + 2) orelse return error.InvalidFont;
            offset += 4;
        } else if ((flags & 0x0080) != 0) {
            local.a = f2dot14(data, offset) orelse return error.InvalidFont;
            local.b = f2dot14(data, offset + 2) orelse return error.InvalidFont;
            local.c = f2dot14(data, offset + 4) orelse return error.InvalidFont;
            local.d = f2dot14(data, offset + 6) orelse return error.InvalidFont;
            offset += 8;
        }
        try appendGlyph(allocator, ops, tables, component, local.then(transform), depth + 1);
        if ((flags & 0x0020) == 0) break;
    }
}

fn appendSimpleGlyph(
    allocator: std.mem.Allocator,
    ops: *std.ArrayList(Op),
    data: []const u8,
    contour_count: usize,
    transform: ComponentTransform,
) !void {
    if (contour_count == 0) return;
    var offset: usize = 10;
    const end_points_offset = offset;
    offset += contour_count * 2;
    const last_end = readU16(data, offset - 2) orelse return error.InvalidFont;
    const point_count = @as(usize, last_end) + 1;
    if (point_count > max_points) return error.InvalidFont;
    const instruction_length = readU16(data, offset) orelse return error.InvalidFont;
    offset += 2 + @as(usize, instruction_length);

    const flags = try allocator.alloc(u8, point_count);
    defer allocator.free(flags);
    const points = try allocator.alloc(geometry.Point, point_count);
    defer allocator.free(points);

    var index: usize = 0;
    while (index < point_count) {
        if (offset >= data.len) return error.InvalidFont;
        const flag = data[offset];
        offset += 1;
        flags[index] = flag;
        index += 1;
        if ((flag & 0x08) != 0) {
            if (offset >= data.len) return error.InvalidFont;
            var repeat = data[offset];
            offset += 1;
            while (repeat > 0 and index < point_count) : (repeat -= 1) {
                flags[index] = flag;
                index += 1;
            }
        }
    }

    var x: i32 = 0;
    for (flags, points) |flag, *point| {
        if ((flag & 0x02) != 0) {
            if (offset >= data.len) return error.InvalidFont;
            const delta: i32 = data[offset];
            offset += 1;
            x += if ((flag & 0x10) != 0) delta else -delta;
        } else if ((flag & 0x10) == 0) {
            x += readI16(data, offset) orelse return error.InvalidFont;
            offset += 2;
        }
        point.x = @floatFromInt(x);
    }
    var y: i32 = 0;
    for (flags, points) |flag, *point| {
        if ((flag & 0x04) != 0) {
            if (offset >= data.len) return error.InvalidFont;
            const delta: i32 = data[offset];
            offset += 1;
            y += if ((flag & 0x20) != 0) delta else -delta;
        } else if ((flag & 0x20) == 0) {
            y += readI16(data, offset) orelse return error.InvalidFont;
            offset += 2;
        }
        point.y = @floatFromInt(y);
    }
    for (points) |*point| point.* = transform.apply(point.x, point.y);

    var contour_start: usize = 0;
    for (0..contour_count) |contour| {
        const end_value = readU16(data, end_points_offset + contour * 2) orelse return error.InvalidFont;
        const contour_end = @as(usize, end_value) + 1;
        if (contour_end <= contour_start or contour_end > point_count) return error.InvalidFont;
        try appendContour(allocator, ops, points[contour_start..contour_end], flags[contour_start..contour_end]);
        contour_start = contour_end;
    }
}

/// Converts one quadratic TrueType contour, synthesizing the implied
/// on-curve midpoints between consecutive off-curve points.
fn appendContour(allocator: std.mem.Allocator, ops: *std.ArrayList(Op), points: []const geometry.Point, flags: []const u8) !void {
    const count = points.len;
    if (count == 0) return;
    const on = struct {
        fn at(values: []const u8, index: usize) bool {
            return (values[index] & 0x01) != 0;
        }
    }.at;

    // Start on an on-curve point when one exists at either end; otherwise
    // start at the implied midpoint and traverse every stored point.
    var first_index: usize = 0;
    var traverse_count: usize = count - 1;
    var start: geometry.Point = undefined;
    if (on(flags, 0)) {
        start = points[0];
        first_index = 1;
    } else if (on(flags, count - 1)) {
        start = points[count - 1];
    } else {
        start = midpoint(points[count - 1], points[0]);
        traverse_count = count;
    }
    try ops.append(allocator, .{ .move = start });

    var pending_control: ?geometry.Point = null;
    for (0..traverse_count) |step| {
        const index = (first_index + step) % count;
        const point = points[index];
        if (on(flags, index)) {
            if (pending_control) |control| {
                try ops.append(allocator, .{ .quad = .{ .control = control, .end = point } });
                pending_control = null;
            } else {
                try ops.append(allocator, .{ .line = point });
            }
        } else if (pending_control) |control| {
            try ops.append(allocator, .{ .quad = .{ .control = control, .end = midpoint(control, point) } });
            pending_control = point;
        } else {
            pending_control = point;
        }
    }
    if (pending_control) |control| {
        try ops.append(allocator, .{ .quad = .{ .control = control, .end = start } });
    }
    try ops.append(allocator, .close);
}

fn midpoint(a: geometry.Point, b: geometry.Point) geometry.Point {
    return .{ .x = (a.x + b.x) / 2, .y = (a.y + b.y) / 2 };
}

fn readU16(bytes: []const u8, offset: usize) ?u16 {
    if (offset + 2 > bytes.len) return null;
    return (@as(u16, bytes[offset]) << 8) | bytes[offset + 1];
}

fn readI16(bytes: []const u8, offset: usize) ?i16 {
    return @bitCast(readU16(bytes, offset) orelse return null);
}

fn f2dot14(bytes: []const u8, offset: usize) ?f32 {
    const raw = readI16(bytes, offset) orelse return null;
    return @as(f32, @floatFromInt(raw)) / 16384.0;
}

test "decode built-in Noto glyph outlines into closed contours" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    var cache = Cache.init(arena_state.allocator());
    const resolved = font.resolve(null, "Noto Sans", .normal, .normal);
    const metrics = resolved.metrics();
    const outline_o = try cache.outline(resolved, metrics.glyphId('o'));
    var closes: usize = 0;
    for (outline_o) |op| if (op == .close) {
        closes += 1;
    };
    try std.testing.expectEqual(@as(usize, 2), closes);
    const space = try cache.outline(resolved, metrics.glyphId(' '));
    try std.testing.expectEqual(@as(usize, 0), space.len);
    // Cached lookups return the same slice.
    try std.testing.expectEqual(outline_o.ptr, (try cache.outline(resolved, metrics.glyphId('o'))).ptr);
}
