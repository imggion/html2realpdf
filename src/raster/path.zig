//! Flattened path construction and stroking for the raster backend.
//!
//! Curves are flattened while they are recorded, in the builder's output
//! space, so the rasterizer only ever sees straight edges. Strokes are
//! expanded into consistently oriented polygons whose nonzero union is the
//! stroked area; this keeps one coverage rasterizer for fills and strokes.

const std = @import("std");
const geometry = @import("../geometry.zig");
const box = @import("../box.zig");

pub const Point = geometry.Point;
pub const AffineTransform = geometry.AffineTransform;

/// Maximum distance, in output units, between a curve and its flattening.
pub const default_tolerance: f32 = 0.2;

/// Same quarter-ellipse control factor as the PDF rounded-rectangle paths.
pub const kappa: f32 = 0.55228475;

const max_curve_segments: usize = 256;

pub const Contour = struct {
    start: usize,
    len: usize,
    closed: bool,
};

pub const Bounds = struct {
    min_x: f32 = std.math.inf(f32),
    min_y: f32 = std.math.inf(f32),
    max_x: f32 = -std.math.inf(f32),
    max_y: f32 = -std.math.inf(f32),

    pub fn include(self: *Bounds, point: Point) void {
        self.min_x = @min(self.min_x, point.x);
        self.min_y = @min(self.min_y, point.y);
        self.max_x = @max(self.max_x, point.x);
        self.max_y = @max(self.max_y, point.y);
    }

    pub fn isEmpty(self: Bounds) bool {
        return !(self.max_x >= self.min_x and self.max_y >= self.min_y);
    }
};

/// Records flattened contours. Input points pass through `transform` first,
/// so callers describe geometry in CSS or user units and receive output-space
/// polylines (device pixels for fills, user units before stroking).
pub const Builder = struct {
    allocator: std.mem.Allocator,
    points: std.ArrayList(Point) = .empty,
    contours: std.ArrayList(Contour) = .empty,
    transform: AffineTransform = .identity,
    tolerance: f32 = default_tolerance,
    bounds: Bounds = .{},
    current: Point = .{},
    contour_open: bool = false,

    pub fn init(allocator: std.mem.Allocator, transform: AffineTransform, tolerance: f32) Builder {
        return .{ .allocator = allocator, .transform = transform, .tolerance = @max(tolerance, 0.001) };
    }

    pub fn deinit(self: *Builder) void {
        self.points.deinit(self.allocator);
        self.contours.deinit(self.allocator);
    }

    pub fn reset(self: *Builder, transform: AffineTransform) void {
        self.points.clearRetainingCapacity();
        self.contours.clearRetainingCapacity();
        self.transform = transform;
        self.bounds = .{};
        self.contour_open = false;
    }

    pub fn moveTo(self: *Builder, point: Point) !void {
        self.finishContour(false);
        const mapped = self.transform.applyPoint(point);
        try self.contours.append(self.allocator, .{ .start = self.points.items.len, .len = 0, .closed = false });
        self.contour_open = true;
        try self.appendMapped(mapped);
    }

    pub fn lineTo(self: *Builder, point: Point) !void {
        if (!self.contour_open) return self.moveTo(point);
        try self.appendMapped(self.transform.applyPoint(point));
    }

    pub fn quadTo(self: *Builder, control: Point, end: Point) !void {
        if (!self.contour_open) return self.moveTo(end);
        const p0 = self.current;
        const p1 = self.transform.applyPoint(control);
        const p2 = self.transform.applyPoint(end);
        const ddx = p0.x - 2 * p1.x + p2.x;
        const ddy = p0.y - 2 * p1.y + p2.y;
        const segments = curveSegments(@sqrt(ddx * ddx + ddy * ddy) / (4 * self.tolerance));
        for (1..segments + 1) |index| {
            const t = @as(f32, @floatFromInt(index)) / @as(f32, @floatFromInt(segments));
            const u = 1 - t;
            try self.appendMapped(.{
                .x = u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
                .y = u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
            });
        }
    }

    pub fn cubicTo(self: *Builder, control1: Point, control2: Point, end: Point) !void {
        if (!self.contour_open) return self.moveTo(end);
        const p0 = self.current;
        const p1 = self.transform.applyPoint(control1);
        const p2 = self.transform.applyPoint(control2);
        const p3 = self.transform.applyPoint(end);
        const first_x = p0.x - 2 * p1.x + p2.x;
        const first_y = p0.y - 2 * p1.y + p2.y;
        const second_x = p1.x - 2 * p2.x + p3.x;
        const second_y = p1.y - 2 * p2.y + p3.y;
        const dd = @max(@sqrt(first_x * first_x + first_y * first_y), @sqrt(second_x * second_x + second_y * second_y));
        const segments = curveSegments(3 * dd / (4 * self.tolerance));
        for (1..segments + 1) |index| {
            const t = @as(f32, @floatFromInt(index)) / @as(f32, @floatFromInt(segments));
            const u = 1 - t;
            const a = u * u * u;
            const b = 3 * u * u * t;
            const c = 3 * u * t * t;
            const d = t * t * t;
            try self.appendMapped(.{
                .x = a * p0.x + b * p1.x + c * p2.x + d * p3.x,
                .y = a * p0.y + b * p1.y + c * p2.y + d * p3.y,
            });
        }
    }

    pub fn close(self: *Builder) void {
        self.finishContour(true);
    }

    pub fn rect(self: *Builder, value: geometry.Rect) !void {
        try self.moveTo(.{ .x = value.x, .y = value.y });
        try self.lineTo(.{ .x = value.x + value.width, .y = value.y });
        try self.lineTo(.{ .x = value.x + value.width, .y = value.y + value.height });
        try self.lineTo(.{ .x = value.x, .y = value.y + value.height });
        self.close();
    }

    /// Adds a clockwise (in CSS coordinates) rounded rectangle with
    /// independent elliptical radii. Radii are normalized to fit the box.
    pub fn roundedRect(self: *Builder, value: geometry.Rect, raw_radii: box.ResolvedBorderRadii) !void {
        if (!raw_radii.hasRadius()) return self.rect(value);
        const radii = raw_radii.normalized(@max(value.width, 0), @max(value.height, 0));
        const right = value.x + value.width;
        const bottom = value.y + value.height;
        const tl = radii.top_left;
        const tr = radii.top_right;
        const br = radii.bottom_right;
        const bl = radii.bottom_left;
        try self.moveTo(.{ .x = value.x + tl.x, .y = value.y });
        try self.lineTo(.{ .x = right - tr.x, .y = value.y });
        if (tr.x > 0 and tr.y > 0) try self.cubicTo(
            .{ .x = right - tr.x + tr.x * kappa, .y = value.y },
            .{ .x = right, .y = value.y + tr.y - tr.y * kappa },
            .{ .x = right, .y = value.y + tr.y },
        ) else try self.lineTo(.{ .x = right, .y = value.y + tr.y });
        try self.lineTo(.{ .x = right, .y = bottom - br.y });
        if (br.x > 0 and br.y > 0) try self.cubicTo(
            .{ .x = right, .y = bottom - br.y + br.y * kappa },
            .{ .x = right - br.x + br.x * kappa, .y = bottom },
            .{ .x = right - br.x, .y = bottom },
        ) else try self.lineTo(.{ .x = right - br.x, .y = bottom });
        try self.lineTo(.{ .x = value.x + bl.x, .y = bottom });
        if (bl.x > 0 and bl.y > 0) try self.cubicTo(
            .{ .x = value.x + bl.x - bl.x * kappa, .y = bottom },
            .{ .x = value.x, .y = bottom - bl.y + bl.y * kappa },
            .{ .x = value.x, .y = bottom - bl.y },
        ) else try self.lineTo(.{ .x = value.x, .y = bottom - bl.y });
        try self.lineTo(.{ .x = value.x, .y = value.y + tl.y });
        if (tl.x > 0 and tl.y > 0) try self.cubicTo(
            .{ .x = value.x, .y = value.y + tl.y - tl.y * kappa },
            .{ .x = value.x + tl.x - tl.x * kappa, .y = value.y },
            .{ .x = value.x + tl.x, .y = value.y },
        ) else try self.lineTo(.{ .x = value.x + tl.x, .y = value.y });
        self.close();
    }

    pub fn ellipse(self: *Builder, center: Point, radius_x: f32, radius_y: f32) !void {
        const rx = @max(radius_x, 0);
        const ry = @max(radius_y, 0);
        try self.moveTo(.{ .x = center.x + rx, .y = center.y });
        try self.cubicTo(.{ .x = center.x + rx, .y = center.y + ry * kappa }, .{ .x = center.x + rx * kappa, .y = center.y + ry }, .{ .x = center.x, .y = center.y + ry });
        try self.cubicTo(.{ .x = center.x - rx * kappa, .y = center.y + ry }, .{ .x = center.x - rx, .y = center.y + ry * kappa }, .{ .x = center.x - rx, .y = center.y });
        try self.cubicTo(.{ .x = center.x - rx, .y = center.y - ry * kappa }, .{ .x = center.x - rx * kappa, .y = center.y - ry }, .{ .x = center.x, .y = center.y - ry });
        try self.cubicTo(.{ .x = center.x + rx * kappa, .y = center.y - ry }, .{ .x = center.x + rx, .y = center.y - ry * kappa }, .{ .x = center.x + rx, .y = center.y });
        self.close();
    }

    /// Adds a polygon (input space, mapped by `transform`) with consistent
    /// orientation, so overlapping stroke pieces accumulate instead of
    /// cancelling under the nonzero rule.
    pub fn polygonPositive(self: *Builder, points: []const Point) !void {
        if (points.len < 3) return;
        var area: f32 = 0;
        for (points, 0..) |point, index| {
            const next = points[(index + 1) % points.len];
            area += point.x * next.y - next.x * point.y;
        }
        if (@abs(area) < 1e-9) return;
        self.finishContour(false);
        try self.contours.append(self.allocator, .{ .start = self.points.items.len, .len = 0, .closed = false });
        self.contour_open = true;
        if (area > 0) {
            for (points) |point| try self.appendMapped(self.transform.applyPoint(point));
        } else {
            var index = points.len;
            while (index > 0) {
                index -= 1;
                try self.appendMapped(self.transform.applyPoint(points[index]));
            }
        }
        self.finishContour(true);
    }

    pub fn contourPoints(self: *const Builder, contour: Contour) []const Point {
        return self.points.items[contour.start..][0..contour.len];
    }

    fn appendMapped(self: *Builder, point: Point) !void {
        const contour = &self.contours.items[self.contours.items.len - 1];
        try self.points.append(self.allocator, point);
        contour.len += 1;
        self.current = point;
        self.bounds.include(point);
    }

    fn finishContour(self: *Builder, closed: bool) void {
        if (!self.contour_open) return;
        self.contour_open = false;
        const contour = &self.contours.items[self.contours.items.len - 1];
        contour.closed = closed;
        if (contour.len == 0) {
            _ = self.contours.pop();
        } else if (closed) {
            self.current = self.points.items[contour.start];
        }
    }
};

fn curveSegments(raw: f32) usize {
    if (!std.math.isFinite(raw) or raw <= 0) return 1;
    const count = @ceil(@sqrt(raw));
    if (count >= @as(f32, @floatFromInt(max_curve_segments))) return max_curve_segments;
    return @max(@as(usize, @intFromFloat(count)), 1);
}

pub const LineJoin = enum { miter, round, bevel };
pub const LineCap = enum { butt, round, square };

pub const StrokeStyle = struct {
    width: f32,
    join: LineJoin = .miter,
    cap: LineCap = .butt,
    miter_limit: f32 = 4,
    dash: []const f32 = &.{},
    /// Multiplies every dash entry, letting CSS patterns scale with width.
    dash_scale: f32 = 1,
    dash_offset: f32 = 0,
};

/// Expands the contours of `source` (already in stroke/user space) into
/// positively oriented polygons appended to `output`, whose transform maps
/// user space into device space. `device_scale` sizes round joins and caps.
pub fn stroke(
    allocator: std.mem.Allocator,
    source: *const Builder,
    style: StrokeStyle,
    output: *Builder,
    device_scale: f32,
) !void {
    if (!(style.width > 0) or !std.math.isFinite(style.width)) return;
    var pieces: std.ArrayList(Point) = .empty;
    defer pieces.deinit(allocator);

    for (source.contours.items) |contour| {
        const points = source.contourPoints(contour);
        pieces.clearRetainingCapacity();
        for (points) |point| {
            if (pieces.items.len > 0 and pointsNear(pieces.items[pieces.items.len - 1], point)) continue;
            try pieces.append(allocator, point);
        }
        var closed = contour.closed;
        if (closed and pieces.items.len > 1 and pointsNear(pieces.items[0], pieces.items[pieces.items.len - 1])) _ = pieces.pop();
        if (closed and pieces.items.len < 3) closed = false;

        if (dashIsActive(style.dash, style.dash_scale)) {
            try strokeDashed(allocator, pieces.items, closed, style, output, device_scale);
        } else {
            try strokePolyline(pieces.items, closed, style, output, device_scale);
        }
    }
}

fn dashIsActive(dash: []const f32, scale: f32) bool {
    if (dash.len == 0 or !(scale > 0)) return false;
    var total: f32 = 0;
    for (dash) |value| {
        if (!(value >= 0) or !std.math.isFinite(value)) return false;
        total += value * scale;
    }
    return total > 0.001;
}

fn strokeDashed(
    allocator: std.mem.Allocator,
    points: []const Point,
    closed: bool,
    style: StrokeStyle,
    output: *Builder,
    device_scale: f32,
) !void {
    if (points.len == 0) return;
    var dash_values: [32]f32 = undefined;
    var dash_len: usize = 0;
    // An odd-length dash array repeats once (SVG/PDF semantics).
    const repeats: usize = if (style.dash.len % 2 == 1) 2 else 1;
    for (0..repeats) |_| for (style.dash) |value| {
        if (dash_len == dash_values.len) break;
        dash_values[dash_len] = value * style.dash_scale;
        dash_len += 1;
    };
    var period: f32 = 0;
    for (dash_values[0..dash_len]) |value| period += value;

    var dash_index: usize = 0;
    var remaining = dash_values[0];
    var offset = @mod(style.dash_offset, period);
    while (offset > 0) {
        if (offset < remaining) {
            remaining -= offset;
            break;
        }
        offset -= remaining;
        dash_index = (dash_index + 1) % dash_len;
        remaining = dash_values[dash_index];
    }

    var current: std.ArrayList(Point) = .empty;
    defer current.deinit(allocator);
    var on = dash_index % 2 == 0;
    if (on) try current.append(allocator, points[0]);

    const segment_count = if (closed) points.len else points.len - 1;
    var guard: usize = 0;
    for (0..segment_count) |index| {
        const start = points[index];
        const end = points[(index + 1) % points.len];
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const length = @sqrt(dx * dx + dy * dy);
        var travelled: f32 = 0;
        while (length - travelled > remaining) {
            guard += 1;
            if (guard > 1_000_000) return;
            travelled += remaining;
            const t = travelled / length;
            const split = Point{ .x = start.x + dx * t, .y = start.y + dy * t };
            if (on) {
                try current.append(allocator, split);
                try strokePolyline(current.items, false, style, output, device_scale);
                current.clearRetainingCapacity();
            } else {
                try current.append(allocator, split);
            }
            on = !on;
            dash_index = (dash_index + 1) % dash_len;
            remaining = dash_values[dash_index];
        }
        remaining -= length - travelled;
        if (on) try current.append(allocator, end);
    }
    if (on and current.items.len > 0) try strokePolyline(current.items, false, style, output, device_scale);
}

fn strokePolyline(
    points: []const Point,
    closed: bool,
    style: StrokeStyle,
    output: *Builder,
    device_scale: f32,
) !void {
    if (points.len == 0) return;
    const half = style.width / 2;

    if (points.len == 1 or (points.len == 2 and pointsNear(points[0], points[1]))) {
        switch (style.cap) {
            .butt => {},
            .round => try addCircle(output, points[0], half, device_scale),
            .square => try output.polygonPositive(&.{
                .{ .x = points[0].x - half, .y = points[0].y - half },
                .{ .x = points[0].x + half, .y = points[0].y - half },
                .{ .x = points[0].x + half, .y = points[0].y + half },
                .{ .x = points[0].x - half, .y = points[0].y + half },
            }),
        }
        return;
    }

    const segment_count = if (closed) points.len else points.len - 1;
    for (0..segment_count) |index| {
        const start = points[index];
        const end = points[(index + 1) % points.len];
        const normal = unitNormal(start, end) orelse continue;
        try output.polygonPositive(&.{
            .{ .x = start.x + normal.x * half, .y = start.y + normal.y * half },
            .{ .x = end.x + normal.x * half, .y = end.y + normal.y * half },
            .{ .x = end.x - normal.x * half, .y = end.y - normal.y * half },
            .{ .x = start.x - normal.x * half, .y = start.y - normal.y * half },
        });
    }

    const join_start: usize = if (closed) 0 else 1;
    const join_end: usize = if (closed) points.len else points.len - 1;
    var index = join_start;
    while (index < join_end) : (index += 1) {
        const previous = points[(index + points.len - 1) % points.len];
        const vertex = points[index];
        const next = points[(index + 1) % points.len];
        try addJoin(output, previous, vertex, next, style, device_scale);
    }

    if (!closed) {
        try addCap(output, points[1], points[0], style, device_scale);
        try addCap(output, points[points.len - 2], points[points.len - 1], style, device_scale);
    }
}

fn addJoin(output: *Builder, previous: Point, vertex: Point, next: Point, style: StrokeStyle, device_scale: f32) !void {
    const half = style.width / 2;
    const n0 = unitNormal(previous, vertex) orelse return;
    const n1 = unitNormal(vertex, next) orelse return;
    const d1 = Point{ .x = n1.y, .y = -n1.x };
    const cross = n0.x * n1.y - n0.y * n1.x;
    const dot = n0.x * n1.x + n0.y * n1.y;
    if (@abs(cross) < 1e-6 and dot > 0) return;

    switch (style.join) {
        .round => return addCircle(output, vertex, half, device_scale),
        .bevel, .miter => {},
    }
    // The outer side is the one the outgoing direction turns away from.
    const side: f32 = if (d1.x * n0.x + d1.y * n0.y > 0) -1 else 1;
    const a = Point{ .x = vertex.x + side * n0.x * half, .y = vertex.y + side * n0.y * half };
    const b = Point{ .x = vertex.x + side * n1.x * half, .y = vertex.y + side * n1.y * half };
    if (style.join == .miter) {
        const sum_x = n0.x + n1.x;
        const sum_y = n0.y + n1.y;
        const sum_length = @sqrt(sum_x * sum_x + sum_y * sum_y);
        if (sum_length > 1e-6) {
            const bisector = Point{ .x = sum_x / sum_length, .y = sum_y / sum_length };
            const cos_half = bisector.x * n0.x + bisector.y * n0.y;
            if (cos_half > 1e-4 and 1 / cos_half <= style.miter_limit) {
                const miter_length = half / cos_half;
                const miter = Point{ .x = vertex.x + side * bisector.x * miter_length, .y = vertex.y + side * bisector.y * miter_length };
                return output.polygonPositive(&.{ vertex, a, miter, b });
            }
        }
    }
    try output.polygonPositive(&.{ vertex, a, b });
}

fn addCap(output: *Builder, from: Point, end: Point, style: StrokeStyle, device_scale: f32) !void {
    const half = style.width / 2;
    switch (style.cap) {
        .butt => {},
        .round => try addCircle(output, end, half, device_scale),
        .square => {
            const normal = unitNormal(from, end) orelse return;
            const direction = Point{ .x = normal.y, .y = -normal.x };
            const far = Point{ .x = end.x + direction.x * half, .y = end.y + direction.y * half };
            try output.polygonPositive(&.{
                .{ .x = end.x + normal.x * half, .y = end.y + normal.y * half },
                .{ .x = far.x + normal.x * half, .y = far.y + normal.y * half },
                .{ .x = far.x - normal.x * half, .y = far.y - normal.y * half },
                .{ .x = end.x - normal.x * half, .y = end.y - normal.y * half },
            });
        },
    }
}

/// Adds a circle as a regular polygon fine enough for the device scale.
pub fn addCircle(output: *Builder, center: Point, radius: f32, device_scale: f32) !void {
    if (!(radius > 0)) return;
    const device_radius = radius * @max(device_scale, 0.001);
    const ratio = std.math.clamp(1 - default_tolerance / @max(device_radius, default_tolerance), -1, 1);
    const step = std.math.acos(ratio) * 2;
    const raw = if (step > 0.0001) @ceil(2 * std.math.pi / step) else 64;
    const count: usize = @intFromFloat(std.math.clamp(raw, 8, 96));
    var points: [96]Point = undefined;
    for (0..count) |index| {
        const angle = @as(f32, @floatFromInt(index)) * 2 * std.math.pi / @as(f32, @floatFromInt(count));
        points[index] = .{ .x = center.x + @cos(angle) * radius, .y = center.y + @sin(angle) * radius };
    }
    try output.polygonPositive(points[0..count]);
}

fn unitNormal(from: Point, to: Point) ?Point {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = @sqrt(dx * dx + dy * dy);
    if (length < 1e-6) return null;
    return .{ .x = -dy / length, .y = dx / length };
}

fn pointsNear(a: Point, b: Point) bool {
    return @abs(a.x - b.x) < 1e-5 and @abs(a.y - b.y) < 1e-5;
}

/// Uniform scale factor of an affine transform, used to choose user-space
/// flattening tolerances that stay within the device tolerance.
pub fn transformScale(transform: AffineTransform) f32 {
    const determinant = @abs(transform.a * transform.d - transform.b * transform.c);
    return @max(@sqrt(determinant), 0.0001);
}

pub fn invert(transform: AffineTransform) ?AffineTransform {
    const determinant = transform.a * transform.d - transform.b * transform.c;
    if (@abs(determinant) < 1e-12 or !std.math.isFinite(determinant)) return null;
    const inverse = 1 / determinant;
    return .{
        .a = transform.d * inverse,
        .b = -transform.b * inverse,
        .c = -transform.c * inverse,
        .d = transform.a * inverse,
        .e = (transform.c * transform.f - transform.d * transform.e) * inverse,
        .f = (transform.b * transform.e - transform.a * transform.f) * inverse,
    };
}

test "rounded rectangles flatten into one closed contour within bounds" {
    var builder = Builder.init(std.testing.allocator, .identity, 0.1);
    defer builder.deinit();
    try builder.roundedRect(.{ .x = 0, .y = 0, .width = 40, .height = 20 }, box.ResolvedBorderRadii.uniform(8));
    try std.testing.expectEqual(@as(usize, 1), builder.contours.items.len);
    try std.testing.expect(builder.contours.items[0].closed);
    try std.testing.expect(builder.bounds.min_x >= -0.001 and builder.bounds.max_x <= 40.001);
    try std.testing.expect(builder.points.items.len > 12);
}

test "stroke polygons are positively oriented" {
    var line = Builder.init(std.testing.allocator, .identity, 0.1);
    defer line.deinit();
    try line.moveTo(.{ .x = 0, .y = 0 });
    try line.lineTo(.{ .x = 10, .y = 0 });
    try line.lineTo(.{ .x = 10, .y = 10 });
    var output = Builder.init(std.testing.allocator, .identity, 0.1);
    defer output.deinit();
    try stroke(std.testing.allocator, &line, .{ .width = 2, .join = .miter, .cap = .square }, &output, 1);
    try std.testing.expect(output.contours.items.len >= 4);
    for (output.contours.items) |contour| {
        const points = output.contourPoints(contour);
        var area: f32 = 0;
        for (points, 0..) |point, index| {
            const next = points[(index + 1) % points.len];
            area += point.x * next.y - next.x * point.y;
        }
        try std.testing.expect(area > 0);
    }
}

test "dashes split one line into separate stroke pieces" {
    var line = Builder.init(std.testing.allocator, .identity, 0.1);
    defer line.deinit();
    try line.moveTo(.{ .x = 0, .y = 0 });
    try line.lineTo(.{ .x = 20, .y = 0 });
    var output = Builder.init(std.testing.allocator, .identity, 0.1);
    defer output.deinit();
    try stroke(std.testing.allocator, &line, .{ .width = 2, .dash = &.{ 3, 2 } }, &output, 1);
    try std.testing.expectEqual(@as(usize, 4), output.contours.items.len);
}

test "affine inversion round-trips points" {
    const transform = AffineTransform{ .a = 2, .b = 0.5, .c = -0.25, .d = 1.5, .e = 10, .f = -4 };
    const inverse = invert(transform).?;
    const point = inverse.applyPoint(transform.applyPoint(.{ .x = 3, .y = 7 }));
    try std.testing.expectApproxEqAbs(@as(f32, 3), point.x, 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 7), point.y, 0.0001);
}
