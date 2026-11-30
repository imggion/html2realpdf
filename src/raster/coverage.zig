//! Analytic area-coverage scan conversion for flattened paths.
//!
//! Each edge deposits its signed area into an accumulation buffer, the same
//! technique used by font rasterizers. A row prefix sum then yields exact
//! antialiased coverage for straight edges. Absolute accumulated winding
//! gives nonzero filling, and its triangle-wave fold gives even-odd filling,
//! so one pass serves glyphs, CSS shapes, stroke polygons, and SVG rules.
//! Rasterization happens per pixel window, letting callers bound memory to a
//! band of rows instead of a full-page mask.

const std = @import("std");
const path = @import("path.zig");

pub const FillRule = enum { nonzero, evenodd };

/// Integer pixel window. `x`/`y` are device pixel offsets.
pub const Window = struct {
    x: i32,
    y: i32,
    width: usize,
    height: usize,
};

/// Accumulates every contour of `builder` (device-space points, implicitly
/// closed) into `accumulation`, which holds `window.height` rows of
/// `window.width + 2` cells and must be zeroed by the caller.
pub fn accumulate(accumulation: []f32, window: Window, builder: *const path.Builder) void {
    const origin_x: f32 = @floatFromInt(window.x);
    const origin_y: f32 = @floatFromInt(window.y);
    const top: f32 = 0;
    const bottom: f32 = @floatFromInt(window.height);
    for (builder.contours.items) |contour| {
        const points = builder.contourPoints(contour);
        if (points.len < 2) continue;
        for (points, 0..) |start, index| {
            const end = points[(index + 1) % points.len];
            const ay = start.y - origin_y;
            const by = end.y - origin_y;
            if ((ay <= top and by <= top) or (ay >= bottom and by >= bottom)) continue;
            addLine(accumulation, window.width, window.height, start.x - origin_x, ay, end.x - origin_x, by);
        }
    }
}

/// Converts accumulated rows into coverage in `[0, 1]`.
pub fn resolve(accumulation: []const f32, window: Window, rule: FillRule, coverage: []f32) void {
    const stride = window.width + 2;
    for (0..window.height) |row| {
        var sum: f32 = 0;
        const source = accumulation[row * stride ..][0..window.width];
        const target = coverage[row * window.width ..][0..window.width];
        for (source, target) |cell, *output| {
            sum += cell;
            const value = @abs(sum);
            // Comparisons instead of @min: WebAssembly lowers float min/max
            // to compiler-rt calls to preserve NaN semantics.
            output.* = switch (rule) {
                .nonzero => if (value < 1) value else 1,
                .evenodd => blk: {
                    const folded = value - 2 * @floor(value / 2);
                    break :blk if (folded > 1) 2 - folded else folded;
                },
            };
        }
    }
}

fn addLine(accumulation: []f32, width: usize, height: usize, x0: f32, y0: f32, x1: f32, y1: f32) void {
    if (y0 == y1 or !std.math.isFinite(x0) or !std.math.isFinite(x1) or !std.math.isFinite(y0) or !std.math.isFinite(y1)) return;
    const direction: f32 = if (y0 < y1) 1 else -1;
    var top_x = if (y0 < y1) x0 else x1;
    var top_y = if (y0 < y1) y0 else y1;
    var bottom_x = if (y0 < y1) x1 else x0;
    var bottom_y = if (y0 < y1) y1 else y0;
    const limit: f32 = @floatFromInt(height);
    const dxdy = (bottom_x - top_x) / (bottom_y - top_y);
    if (top_y < 0) {
        top_x += (0 - top_y) * dxdy;
        top_y = 0;
    }
    if (bottom_y > limit) {
        bottom_x -= (bottom_y - limit) * dxdy;
        bottom_y = limit;
    }
    if (bottom_y <= top_y) return;

    // Split where the edge leaves the window horizontally. Pieces left of the
    // window collapse onto x = 0 (everything to their right is covered);
    // pieces right of it cannot change visible prefix sums and are dropped.
    const right: f32 = @floatFromInt(width);
    var cuts: [4]f32 = .{ 0, 1, 1, 1 };
    var cut_count: usize = 1;
    if (bottom_x != top_x) {
        inline for (.{ @as(f32, 0), right }) |edge| {
            const t = (edge - top_x) / (bottom_x - top_x);
            if (t > 0 and t < 1) {
                cuts[cut_count] = t;
                cut_count += 1;
            }
        }
    }
    cuts[cut_count] = 1;
    cut_count += 1;
    std.mem.sort(f32, cuts[0..cut_count], {}, std.sort.asc(f32));

    for (cuts[0 .. cut_count - 1], cuts[1..cut_count]) |from, to| {
        if (to <= from) continue;
        const piece_top_y = top_y + (bottom_y - top_y) * from;
        const piece_bottom_y = top_y + (bottom_y - top_y) * to;
        const piece_top_x = top_x + (bottom_x - top_x) * from;
        const piece_bottom_x = top_x + (bottom_x - top_x) * to;
        const middle = (piece_top_x + piece_bottom_x) / 2;
        if (middle >= right) continue;
        if (middle <= 0) {
            drawLine(accumulation, width, 0, piece_top_y, 0, piece_bottom_y, direction);
        } else {
            drawLine(
                accumulation,
                width,
                std.math.clamp(piece_top_x, 0, right),
                piece_top_y,
                std.math.clamp(piece_bottom_x, 0, right),
                piece_bottom_y,
                direction,
            );
        }
    }
}

/// Deposits signed area for one downward edge whose x range is in
/// `[0, width]` and whose y range is inside the window.
fn drawLine(accumulation: []f32, width: usize, top_x: f32, top_y: f32, bottom_x: f32, bottom_y: f32, direction: f32) void {
    if (bottom_y <= top_y) return;
    const stride = width + 2;
    const dxdy = (bottom_x - top_x) / (bottom_y - top_y);
    var x = top_x;
    var row: usize = @intFromFloat(@floor(top_y));
    const row_end: usize = @intFromFloat(@ceil(bottom_y));
    while (row < row_end) : (row += 1) {
        const row_start: f32 = @floatFromInt(row);
        const row_top = if (row_start > top_y) row_start else top_y;
        const row_bottom = if (row_start + 1 < bottom_y) row_start + 1 else bottom_y;
        const dy = row_bottom - row_top;
        const next_x = x + dxdy * dy;
        const d = dy * direction;
        const line_start = row * stride;
        const left = if (x < next_x) x else next_x;
        const right_x = if (x < next_x) next_x else x;
        const left_floor = @floor(left);
        const left_index: usize = @intFromFloat(left_floor);
        const right_ceil = @ceil(right_x);
        const right_index: usize = @intFromFloat(right_ceil);
        if (right_index <= left_index + 1) {
            const middle = 0.5 * (x + next_x) - left_floor;
            accumulation[line_start + left_index] += d - d * middle;
            accumulation[line_start + left_index + 1] += d * middle;
        } else {
            const inverse = 1 / (right_x - left);
            const left_fraction = left - left_floor;
            const first_area = 0.5 * inverse * (1 - left_fraction) * (1 - left_fraction);
            const right_fraction = right_x - right_ceil + 1;
            const last_area = 0.5 * inverse * right_fraction * right_fraction;
            accumulation[line_start + left_index] += d * first_area;
            if (right_index == left_index + 2) {
                accumulation[line_start + left_index + 1] += d * (1 - first_area - last_area);
            } else {
                const second_area = inverse * (1.5 - left_fraction);
                accumulation[line_start + left_index + 1] += d * (second_area - first_area);
                var index = left_index + 2;
                while (index < right_index - 1) : (index += 1) accumulation[line_start + index] += d * inverse;
                const penultimate = second_area + @as(f32, @floatFromInt(right_index - left_index - 3)) * inverse;
                accumulation[line_start + right_index - 1] += d * (1 - penultimate - last_area);
            }
            accumulation[line_start + right_index] += d * last_area;
        }
        x = next_x;
    }
}

fn coverageFor(builder: *const path.Builder, window: Window, rule: FillRule) ![]f32 {
    const allocator = std.testing.allocator;
    const accumulation = try allocator.alloc(f32, (window.width + 2) * window.height);
    defer allocator.free(accumulation);
    @memset(accumulation, 0);
    accumulate(accumulation, window, builder);
    const coverage = try allocator.alloc(f32, window.width * window.height);
    resolve(accumulation, window, rule, coverage);
    return coverage;
}

test "axis-aligned rectangle coverage is exact including fractional edges" {
    var builder = path.Builder.init(std.testing.allocator, .identity, 0.2);
    defer builder.deinit();
    try builder.rect(.{ .x = 1.5, .y = 1, .width = 2, .height = 2 });
    const window = Window{ .x = 0, .y = 0, .width = 5, .height = 4 };
    const coverage = try coverageFor(&builder, window, .nonzero);
    defer std.testing.allocator.free(coverage);
    try std.testing.expectApproxEqAbs(@as(f32, 0), coverage[0], 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 0.5), coverage[1 * 5 + 1], 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 1), coverage[1 * 5 + 2], 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 0.5), coverage[1 * 5 + 3], 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 0), coverage[3 * 5 + 2], 0.0001);
}

test "even-odd fill opens holes while nonzero fills nested same-direction contours" {
    var builder = path.Builder.init(std.testing.allocator, .identity, 0.2);
    defer builder.deinit();
    try builder.rect(.{ .x = 0, .y = 0, .width = 6, .height = 6 });
    try builder.rect(.{ .x = 2, .y = 2, .width = 2, .height = 2 });
    const window = Window{ .x = 0, .y = 0, .width = 6, .height = 6 };
    const evenodd = try coverageFor(&builder, window, .evenodd);
    defer std.testing.allocator.free(evenodd);
    const nonzero = try coverageFor(&builder, window, .nonzero);
    defer std.testing.allocator.free(nonzero);
    try std.testing.expectApproxEqAbs(@as(f32, 0), evenodd[3 * 6 + 3], 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 1), nonzero[3 * 6 + 3], 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 1), evenodd[0], 0.0001);
}

test "edges outside the window are clipped without leaking coverage" {
    var builder = path.Builder.init(std.testing.allocator, .identity, 0.2);
    defer builder.deinit();
    try builder.moveTo(.{ .x = -10, .y = -5 });
    try builder.lineTo(.{ .x = 20, .y = -5 });
    try builder.lineTo(.{ .x = 20, .y = 9 });
    try builder.lineTo(.{ .x = -10, .y = 9 });
    builder.close();
    const window = Window{ .x = 2, .y = 2, .width = 4, .height = 4 };
    const coverage = try coverageFor(&builder, window, .nonzero);
    defer std.testing.allocator.free(coverage);
    for (coverage) |value| try std.testing.expectApproxEqAbs(@as(f32, 1), value, 0.0001);
}

test "diagonal edge yields half coverage on the diagonal" {
    var builder = path.Builder.init(std.testing.allocator, .identity, 0.2);
    defer builder.deinit();
    try builder.moveTo(.{ .x = 0, .y = 0 });
    try builder.lineTo(.{ .x = 4, .y = 4 });
    try builder.lineTo(.{ .x = 0, .y = 4 });
    builder.close();
    const window = Window{ .x = 0, .y = 0, .width = 4, .height = 4 };
    const coverage = try coverageFor(&builder, window, .nonzero);
    defer std.testing.allocator.free(coverage);
    try std.testing.expectApproxEqAbs(@as(f32, 0.5), coverage[0], 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 1), coverage[1 * 4 + 0], 0.0001);
    try std.testing.expectApproxEqAbs(@as(f32, 0), coverage[0 * 4 + 1], 0.0001);
}
