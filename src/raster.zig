//! Display-list rasterizer producing premultiplied RGBA8 page images.
//!
//! This is the second consumer of the backend-neutral display list beside
//! `pdf.zig`. Every command is converted to device-space geometry, scan
//! converted with analytic area coverage in bounded row bands, multiplied by
//! the active clip stack, and composited source-over into the current layer.
//! Element opacity paths use isolated offscreen layers, matching the PDF
//! transparency groups. Link annotations have no pixels and are skipped.

const std = @import("std");
const geometry = @import("geometry.zig");
const box = @import("box.zig");
const display_list = @import("display_list.zig");
const font = @import("font.zig");
const image = @import("image.zig");
const diagnostics = @import("diagnostics.zig");

pub const path = @import("raster/path.zig");
pub const coverage = @import("raster/coverage.zig");
pub const glyph = @import("raster/glyph.zig");
pub const svg_paint = @import("raster/svg_paint.zig");

const Point = geometry.Point;
const AffineTransform = geometry.AffineTransform;

/// Rows rasterized per band; bounds scratch memory to `(width + 2) * 64`.
const band_rows: usize = 64;
const max_clip_depth: usize = 16;
const min_coverage: f32 = 1.0 / 1024.0;

pub const Error = error{InvalidRasterScale};

/// Largest raster output, matching the PNG input decoding cap.
pub const max_output_pixels: usize = image.max_png_pixels;

pub const Options = struct {
    /// Device pixels per CSS pixel.
    scale: f32 = 1,
    font_registry: ?*const font.Registry = null,
    shaping_mode: font.ShapingMode = .harfbuzz,
    /// Receives warnings for content that cannot be rasterized; entries
    /// borrow the render allocator and must not outlive it.
    diagnostics: ?*std.ArrayList(diagnostics.Diagnostic) = null,
};

/// Premultiplied RGBA8 page pixels.
pub const Pixmap = struct {
    width: usize,
    height: usize,
    pixels: []u8,

    pub fn deinit(self: *Pixmap, allocator: std.mem.Allocator) void {
        allocator.free(self.pixels);
        self.* = undefined;
    }
};

/// Device-pixel dimensions of one page at `scale`.
pub fn pageSize(list: *const display_list.DisplayList, page_index: usize, scale: f32) struct { width: usize, height: usize } {
    const spec = list.pageSpec(page_index);
    return .{
        .width = @intFromFloat(@max(@round(spec.width_points / geometry.css_px_to_pdf_points * scale), 1)),
        .height = @intFromFloat(@max(@round(spec.height_points / geometry.css_px_to_pdf_points * scale), 1)),
    };
}

/// Rasterizes one page. The pixmap and every temporary use `allocator`,
/// which is expected to be the render arena.
pub fn renderPage(
    allocator: std.mem.Allocator,
    list: *const display_list.DisplayList,
    page_index: usize,
    options: Options,
) !Pixmap {
    if (!std.math.isFinite(options.scale) or options.scale <= 0) return Error.InvalidRasterScale;
    const size = pageSize(list, page_index, options.scale);
    const spec = list.pageSpec(page_index);
    var painter = try Painter.init(allocator, size.width, size.height, options);
    defer painter.deinit();
    painter.device = .{
        .a = options.scale,
        .d = options.scale,
        .e = spec.margins_points.left / geometry.css_px_to_pdf_points * options.scale,
        .f = spec.margins_points.top / geometry.css_px_to_pdf_points * options.scale,
    };
    try painter.paintCommands(list, page_index);
    return .{ .width = size.width, .height = size.height, .pixels = painter.layers.items[0].pixels };
}

/// Composites premultiplied pixels over an opaque background into RGB8.
pub fn flattenToRgb(allocator: std.mem.Allocator, pixmap: Pixmap, background: geometry.Color) ![]u8 {
    const output = try allocator.alloc(u8, pixmap.width * pixmap.height * 3);
    const bg = [3]u32{ toByte(background.red), toByte(background.green), toByte(background.blue) };
    for (0..pixmap.width * pixmap.height) |index| {
        const source = pixmap.pixels[index * 4 ..][0..4];
        const remaining: u32 = 255 - @as(u32, source[3]);
        inline for (0..3) |channel| {
            const value = @as(u32, source[channel]) * 255 + bg[channel] * remaining;
            output[index * 3 + channel] = @intCast(@min((value + 127) / 255, 255));
        }
    }
    return output;
}

/// Rounds a `[0, 1]` channel to a byte. Uses comparisons rather than
/// `std.math.clamp`, whose float min/max become compiler-rt calls in WASM.
inline fn toByte(value: f32) u8 {
    const scaled = value * 255 + 0.5;
    if (!(scaled > 0)) return 0;
    if (scaled >= 255) return 255;
    return @intFromFloat(scaled);
}

inline fn clampUnit(value: f32) f32 {
    if (!(value > 0)) return 0;
    return if (value < 1) value else 1;
}

/// Premultiplied RGBA in `[0, 1]`.
pub const Rgba = [4]f32;

pub fn premultiply(color: geometry.Color) Rgba {
    const alpha = std.math.clamp(color.alpha, 0, 1);
    return .{
        std.math.clamp(color.red, 0, 1) * alpha,
        std.math.clamp(color.green, 0, 1) * alpha,
        std.math.clamp(color.blue, 0, 1) * alpha,
        alpha,
    };
}

/// Half-open integer pixel rectangle.
pub const PixelRect = struct {
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,

    pub fn fromBounds(bounds: path.Bounds) PixelRect {
        if (bounds.isEmpty()) return .{ .x0 = 0, .y0 = 0, .x1 = 0, .y1 = 0 };
        return .{
            .x0 = clampCoordinate(@floor(bounds.min_x)),
            .y0 = clampCoordinate(@floor(bounds.min_y)),
            .x1 = clampCoordinate(@ceil(bounds.max_x)),
            .y1 = clampCoordinate(@ceil(bounds.max_y)),
        };
    }

    pub fn intersect(self: PixelRect, other: PixelRect) PixelRect {
        return .{
            .x0 = @max(self.x0, other.x0),
            .y0 = @max(self.y0, other.y0),
            .x1 = @min(self.x1, other.x1),
            .y1 = @min(self.y1, other.y1),
        };
    }

    pub fn expand(self: PixelRect, amount: i32) PixelRect {
        return .{ .x0 = self.x0 -| amount, .y0 = self.y0 -| amount, .x1 = self.x1 +| amount, .y1 = self.y1 +| amount };
    }

    pub fn unite(self: PixelRect, other: PixelRect) PixelRect {
        if (other.isEmpty()) return self;
        if (self.isEmpty()) return other;
        return .{
            .x0 = @min(self.x0, other.x0),
            .y0 = @min(self.y0, other.y0),
            .x1 = @max(self.x1, other.x1),
            .y1 = @max(self.y1, other.y1),
        };
    }

    pub fn isEmpty(self: PixelRect) bool {
        return self.x1 <= self.x0 or self.y1 <= self.y0;
    }

    fn width(self: PixelRect) usize {
        return @intCast(self.x1 - self.x0);
    }

    fn height(self: PixelRect) usize {
        return @intCast(self.y1 - self.y0);
    }
};

fn clampCoordinate(value: f32) i32 {
    if (!std.math.isFinite(value)) return if (value > 0) 1 << 28 else -(1 << 28);
    return @intFromFloat(std.math.clamp(value, -(1 << 28), 1 << 28));
}

/// Device-space rectangle with fractional edges for analytic clipping.
const DeviceRect = struct {
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,

    fn coverageX(self: DeviceRect, pixel: i32) f32 {
        return spanCoverage(@floatFromInt(pixel), self.x0, self.x1);
    }

    fn coverageY(self: DeviceRect, pixel: i32) f32 {
        return spanCoverage(@floatFromInt(pixel), self.y0, self.y1);
    }

    inline fn spanCoverage(start: f32, low: f32, high: f32) f32 {
        const end = start + 1;
        const right = if (end < high) end else high;
        const left = if (start > low) start else low;
        return clampUnit(right - left);
    }
};

const ClipShape = struct {
    kind: enum { rect, path },
    rect: DeviceRect = .{ .x0 = 0, .y0 = 0, .x1 = 0, .y1 = 0 },
    /// Index into `Painter.clip_paths` for path clips.
    builder_index: usize = 0,
    rule: coverage.FillRule = .nonzero,
    invert: bool = false,
    bounds: PixelRect,
};

/// Sampling sources for one composite operation.
pub const Paint = union(enum) {
    solid: Rgba,
    linear: LinearShader,
    radial: RadialShader,
    conic: ConicShader,
    image: ImageShader,

    fn sample(self: *const Paint, x: f32, y: f32) Rgba {
        return switch (self.*) {
            .solid => |color| color,
            .linear => |*shader| shader.sample(x, y),
            .radial => |*shader| shader.sample(x, y),
            .conic => |*shader| shader.sample(x, y),
            .image => |*shader| shader.sample(x, y),
        };
    }
};

pub const max_stops = 16;

/// Gradient stops converted to premultiplied colors so transparent stops
/// interpolate like CSS gradients instead of darkening toward black.
pub const Stops = struct {
    offsets: [max_stops]f32 = @splat(0),
    colors: [max_stops]Rgba = @splat(.{ 0, 0, 0, 0 }),
    len: usize = 0,

    pub fn append(self: *Stops, offset: f32, color: geometry.Color) void {
        if (self.len == max_stops) return;
        self.offsets[self.len] = offset;
        self.colors[self.len] = premultiply(color);
        self.len += 1;
    }

    fn at(self: *const Stops, raw: f32) Rgba {
        if (self.len == 0) return .{ 0, 0, 0, 0 };
        const t = clampUnit(raw);
        if (t <= self.offsets[0]) return self.colors[0];
        for (1..self.len) |index| {
            if (t > self.offsets[index]) continue;
            const span = self.offsets[index] - self.offsets[index - 1];
            const progress = if (span <= 0.00001) 1 else (t - self.offsets[index - 1]) / span;
            const from = self.colors[index - 1];
            const to = self.colors[index];
            return .{
                from[0] + (to[0] - from[0]) * progress,
                from[1] + (to[1] - from[1]) * progress,
                from[2] + (to[2] - from[2]) * progress,
                from[3] + (to[3] - from[3]) * progress,
            };
        }
        return self.colors[self.len - 1];
    }
};

/// Entries in a precomputed gradient ramp; fine enough that adjacent
/// entries differ by less than one 8-bit step for typical CSS gradients.
const ramp_size = 1024;

/// Samples `stops` into a lookup ramp so per-pixel shading avoids the stop
/// search and interpolation.
fn buildRamp(ramp: []Rgba, stops: *const Stops) void {
    for (ramp, 0..) |*entry, index| {
        entry.* = stops.at(@as(f32, @floatFromInt(index)) / @as(f32, @floatFromInt(ramp.len - 1)));
    }
}

inline fn rampAt(ramp: []const Rgba, t: f32) Rgba {
    const position = clampUnit(t) * @as(f32, @floatFromInt(ramp.len - 1)) + 0.5;
    return ramp[@intFromFloat(position)];
}

pub fn stopsFromDisplayList(source: display_list.GradientStops) Stops {
    var stops = Stops{};
    for (source.slice()) |stop| stops.append(stop.offset, stop.color);
    return stops;
}

/// `inverse` maps device pixel centers back into gradient space.
pub const LinearShader = struct {
    inverse: AffineTransform,
    start: Point,
    end: Point,
    stops: Stops,
    opacity: f32 = 1,
    ramp: []const Rgba = &.{},

    fn sample(self: *const LinearShader, x: f32, y: f32) Rgba {
        const point = self.inverse.applyPoint(.{ .x = x, .y = y });
        const dx = self.end.x - self.start.x;
        const dy = self.end.y - self.start.y;
        const length_squared = dx * dx + dy * dy;
        const t = if (length_squared <= 1e-12) 0 else ((point.x - self.start.x) * dx + (point.y - self.start.y) * dy) / length_squared;
        return scaleRgba(self.color(t), self.opacity);
    }

    fn color(self: *const LinearShader, t: f32) Rgba {
        return if (self.ramp.len > 0) rampAt(self.ramp, t) else self.stops.at(t);
    }
};

pub const RadialShader = struct {
    inverse: AffineTransform,
    center: Point,
    radius_x: f32,
    radius_y: f32,
    stops: Stops,
    opacity: f32 = 1,
    ramp: []const Rgba = &.{},

    fn sample(self: *const RadialShader, x: f32, y: f32) Rgba {
        const point = self.inverse.applyPoint(.{ .x = x, .y = y });
        // Paint construction guarantees radii of at least 0.001.
        const nx = (point.x - self.center.x) / self.radius_x;
        const ny = (point.y - self.center.y) / self.radius_y;
        const t = @sqrt(nx * nx + ny * ny);
        return scaleRgba(if (self.ramp.len > 0) rampAt(self.ramp, t) else self.stops.at(t), self.opacity);
    }
};

pub const ConicShader = struct {
    inverse: AffineTransform,
    center: Point,
    start_angle: f32,
    stops: Stops,
    ramp: []const Rgba = &.{},

    fn sample(self: *const ConicShader, x: f32, y: f32) Rgba {
        const point = self.inverse.applyPoint(.{ .x = x, .y = y });
        // CSS conic angles start at 12 o'clock and run clockwise.
        const angle = std.math.atan2(point.x - self.center.x, -(point.y - self.center.y)) - self.start_angle;
        const turn = 2 * std.math.pi;
        const normalized = angle - turn * @floor(angle / turn);
        const t = normalized / turn;
        return if (self.ramp.len > 0) rampAt(self.ramp, t) else self.stops.at(t);
    }
};

/// Premultiplied RGBA8 image with optional integer pre-downscaling.
pub const DecodedImage = struct {
    width: usize,
    height: usize,
    pixels: []const u8,
};

pub const ImageShader = struct {
    image: DecodedImage,
    /// Maps device pixel centers into continuous image pixel coordinates.
    inverse: AffineTransform,

    fn sample(self: *const ImageShader, x: f32, y: f32) Rgba {
        const point = self.inverse.applyPoint(.{ .x = x, .y = y });
        const max_x: f32 = @floatFromInt(self.image.width - 1);
        const max_y: f32 = @floatFromInt(self.image.height - 1);
        const raw_u = point.x - 0.5;
        const raw_v = point.y - 0.5;
        const u = if (!(raw_u > 0)) 0 else if (raw_u < max_x) raw_u else max_x;
        const v = if (!(raw_v > 0)) 0 else if (raw_v < max_y) raw_v else max_y;
        const x0: usize = @intFromFloat(@floor(u));
        const y0: usize = @intFromFloat(@floor(v));
        const x1 = @min(x0 + 1, self.image.width - 1);
        const y1 = @min(y0 + 1, self.image.height - 1);
        const fx = u - @as(f32, @floatFromInt(x0));
        const fy = v - @as(f32, @floatFromInt(y0));
        var result: Rgba = undefined;
        inline for (0..4) |index| {
            const top = lerp(self.channel(x0, y0, index), self.channel(x1, y0, index), fx);
            const bottom = lerp(self.channel(x0, y1, index), self.channel(x1, y1, index), fx);
            result[index] = lerp(top, bottom, fy) / 255;
        }
        return result;
    }

    fn channel(self: *const ImageShader, x: usize, y: usize, comptime index: usize) f32 {
        return @floatFromInt(self.image.pixels[(y * self.image.width + x) * 4 + index]);
    }
};

fn lerp(a: f32, b: f32, t: f32) f32 {
    return a + (b - a) * t;
}

fn scaleRgba(color: Rgba, factor: f32) Rgba {
    return .{ color[0] * factor, color[1] * factor, color[2] * factor, color[3] * factor };
}

const Layer = struct {
    pixels: []u8,
    dirty: PixelRect = .{ .x0 = 0, .y0 = 0, .x1 = 0, .y1 = 0 },
};

const ImageKey = struct { pointer: usize, length: usize, downscale: u32 };

const ImageEntry = union(enum) {
    decoded: DecodedImage,
    svg: *svg_paint.Prepared,
    unsupported,
};

/// Raster state for one page: layers, clip stack, scratch bands, and caches.
pub const Painter = struct {
    allocator: std.mem.Allocator,
    width: usize,
    height: usize,
    options: Options,
    device: AffineTransform = .identity,
    layers: std.ArrayList(Layer) = .empty,
    layer_pool: std.ArrayList([]u8) = .empty,
    clips: [max_clip_depth]ClipShape = undefined,
    clip_len: usize = 0,
    clip_paths: [max_clip_depth]path.Builder,
    accumulation: []f32,
    band_coverage: []f32,
    clip_accumulation: []f32,
    clip_coverage: []f32,
    shape: path.Builder,
    stroke_source: path.Builder,
    glyphs: glyph.Cache,
    images: std.AutoHashMapUnmanaged(ImageKey, ImageEntry) = .empty,
    metrics: std.AutoHashMapUnmanaged(usize, font.Metrics) = .empty,
    reported: std.AutoHashMapUnmanaged(ImageKey, void) = .empty,
    ramp: []Rgba,

    fn init(allocator: std.mem.Allocator, width: usize, height: usize, options: Options) !Painter {
        const scratch_width = width + 2;
        var painter = Painter{
            .allocator = allocator,
            .width = width,
            .height = height,
            .options = options,
            .clip_paths = undefined,
            .accumulation = try allocator.alloc(f32, scratch_width * band_rows),
            .band_coverage = try allocator.alloc(f32, width * band_rows),
            .clip_accumulation = try allocator.alloc(f32, scratch_width * band_rows),
            .clip_coverage = try allocator.alloc(f32, width * band_rows),
            .shape = path.Builder.init(allocator, .identity, path.default_tolerance),
            .stroke_source = path.Builder.init(allocator, .identity, path.default_tolerance),
            .glyphs = glyph.Cache.init(allocator),
            .ramp = try allocator.alloc(Rgba, ramp_size),
        };
        for (&painter.clip_paths) |*builder| builder.* = path.Builder.init(allocator, .identity, path.default_tolerance);
        const pixel_count = std.math.mul(usize, width, height) catch return error.OutOfMemory;
        const base = try allocator.alloc(u8, std.math.mul(usize, pixel_count, 4) catch return error.OutOfMemory);
        @memset(base, 0);
        try painter.layers.append(allocator, .{ .pixels = base });
        return painter;
    }

    fn deinit(self: *Painter) void {
        // Pixels of the base layer are returned to the caller; every other
        // allocation is render-arena owned and released with it.
        self.layers.deinit(self.allocator);
        self.layer_pool.deinit(self.allocator);
        self.shape.deinit();
        self.stroke_source.deinit();
        for (&self.clip_paths) |*builder| builder.deinit();
    }

    fn canvasRect(self: *const Painter) PixelRect {
        return .{ .x0 = 0, .y0 = 0, .x1 = @intCast(self.width), .y1 = @intCast(self.height) };
    }

    fn paintCommands(self: *Painter, list: *const display_list.DisplayList, page_index: usize) !void {
        try self.paintRange(list, page_index, 0, list.commands.items.len, 0);
    }

    /// Paints commands in `[start, end)` at opacity-group `depth`, opening an
    /// isolated layer for every contiguous run that shares a deeper group.
    fn paintRange(self: *Painter, list: *const display_list.DisplayList, page_index: usize, start: usize, end: usize, depth: usize) anyerror!void {
        var index = start;
        while (index < end) {
            const command = list.commands.items[index];
            if (command.page_index != page_index) {
                index += 1;
                continue;
            }
            if (command.opacity_groups.len > depth) {
                var last = index;
                while (last + 1 < end) {
                    const candidate = list.commands.items[last + 1];
                    if (candidate.page_index != page_index or !sharesGroupPrefix(candidate.opacity_groups.*, command.opacity_groups.*, depth + 1)) break;
                    last += 1;
                }
                try self.pushLayer();
                try self.paintRange(list, page_index, index, last + 1, depth + 1);
                self.popLayer(command.opacity_groups.values[depth]);
                index = last + 1;
                continue;
            }
            try self.paintCommand(command);
            index += 1;
        }
    }

    fn pushLayer(self: *Painter) !void {
        const pixels = self.layer_pool.pop() orelse blk: {
            const buffer = try self.allocator.alloc(u8, self.width * self.height * 4);
            @memset(buffer, 0);
            break :blk buffer;
        };
        try self.layers.append(self.allocator, .{ .pixels = pixels });
    }

    /// Composites the top layer with `opacity`, clears what it touched so the
    /// buffer can be pooled without a full-canvas reset, and pops it.
    fn popLayer(self: *Painter, raw_opacity: f32) void {
        const layer = self.layers.pop().?;
        const target = &self.layers.items[self.layers.items.len - 1];
        const opacity = std.math.clamp(raw_opacity, 0, 1);
        const region = layer.dirty.intersect(self.canvasRect());
        if (!region.isEmpty()) {
            var y = region.y0;
            while (y < region.y1) : (y += 1) {
                var x = region.x0;
                while (x < region.x1) : (x += 1) {
                    const offset = (@as(usize, @intCast(y)) * self.width + @as(usize, @intCast(x))) * 4;
                    const source = layer.pixels[offset..][0..4];
                    if (source[3] == 0 and source[0] == 0 and source[1] == 0 and source[2] == 0) continue;
                    var color: Rgba = undefined;
                    inline for (0..4) |channel| color[channel] = @as(f32, @floatFromInt(source[channel])) / 255;
                    blendPixel(target.pixels[offset..][0..4], color, opacity);
                    @memset(source, 0);
                }
            }
            target.dirty = target.dirty.unite(region);
        }
        self.layer_pool.append(self.allocator, layer.pixels) catch {};
    }

    fn paintCommand(self: *Painter, page_command: display_list.PageCommand) !void {
        self.clip_len = 0;
        try self.applyCommandClips(page_command);
        const transform = self.device.multiply(page_command.transform);
        const opacity = std.math.clamp(page_command.opacity, 0, 1);

        switch (page_command.command) {
            .fill_rect => |fill| {
                self.shape.reset(transform);
                try self.shape.rect(fill.rect);
                try self.fillShape(&self.shape, .nonzero, .{ .solid = premultiply(fill.color) }, opacity);
            },
            .fill_rounded_rect => |fill| {
                self.shape.reset(transform);
                try self.shape.roundedRect(fill.rect, commandRadii(fill.radii, fill.radius));
                try self.fillShape(&self.shape, .nonzero, .{ .solid = premultiply(fill.color) }, opacity);
            },
            .stroke_rounded_rect => |stroke| try self.paintUniformRoundedBorder(stroke, transform, opacity),
            .stroke_rounded_border => |stroke| try self.paintRoundedBorder(stroke, transform, opacity),
            .stroke_line => |line| try self.paintLine(line, transform, opacity),
            .text => |run| try self.paintText(run, transform, opacity),
            .link => {},
            .image => |command| try self.paintImage(command, transform, opacity),
            .linear_gradient => |gradient| {
                const inverse = path.invert(transform) orelse return;
                self.shape.reset(transform);
                try self.shape.roundedRect(gradient.paint_rect, gradient.paint_radii);
                try self.fillShape(&self.shape, .nonzero, .{ .linear = .{
                    .inverse = inverse,
                    .start = gradient.start,
                    .end = gradient.end,
                    .stops = stopsFromDisplayList(gradient.stops),
                } }, opacity);
            },
            .radial_gradient => |gradient| {
                const inverse = path.invert(transform) orelse return;
                self.shape.reset(transform);
                try self.shape.roundedRect(gradient.paint_rect, gradient.paint_radii);
                try self.fillShape(&self.shape, .nonzero, .{ .radial = .{
                    .inverse = inverse,
                    .center = gradient.center,
                    .radius_x = @max(gradient.radius_x, 0.001),
                    .radius_y = @max(gradient.radius_y, 0.001),
                    .stops = stopsFromDisplayList(gradient.stops),
                } }, opacity);
            },
            .conic_gradient => |gradient| {
                const inverse = path.invert(transform) orelse return;
                self.shape.reset(transform);
                try self.shape.roundedRect(gradient.paint_rect, gradient.paint_radii);
                try self.fillShape(&self.shape, .nonzero, .{ .conic = .{
                    .inverse = inverse,
                    .center = gradient.center,
                    .start_angle = gradient.start_angle,
                    .stops = stopsFromDisplayList(gradient.stops),
                } }, opacity);
            },
            .box_shadow => |shadow| try self.paintBoxShadow(shadow, transform, opacity),
        }
    }

    // ------------------------------------------------------------------
    // Clipping
    // ------------------------------------------------------------------

    fn applyCommandClips(self: *Painter, page_command: display_list.PageCommand) !void {
        if (page_command.clip_paths.items.len > 0) {
            for (page_command.clip_paths.slice()) |clip| {
                try self.pushRoundedClip(clip.rect, clip.radii orelse .{}, self.device.multiply(clip.transform), false);
            }
            return;
        }
        if (page_command.clip_rect) |clip| {
            try self.pushRoundedClip(clip, page_command.clip_radii orelse .{}, self.device.multiply(page_command.clip_transform), false);
        }
    }

    /// Pushes a rectangle or rounded rectangle clip in CSS space. Axis-aligned
    /// unrounded clips stay analytic; others are flattened once per command.
    pub fn pushRoundedClip(self: *Painter, rect: geometry.Rect, radii: box.ResolvedBorderRadii, transform: AffineTransform, invert: bool) !void {
        if (self.clip_len == max_clip_depth) return;
        if (!radii.hasRadius() and transform.b == 0 and transform.c == 0 and !invert) {
            const corner_a = transform.applyPoint(.{ .x = rect.x, .y = rect.y });
            const corner_b = transform.applyPoint(.{ .x = rect.x + rect.width, .y = rect.y + rect.height });
            const device_rect = DeviceRect{
                .x0 = @min(corner_a.x, corner_b.x),
                .y0 = @min(corner_a.y, corner_b.y),
                .x1 = @max(corner_a.x, corner_b.x),
                .y1 = @max(corner_a.y, corner_b.y),
            };
            self.clips[self.clip_len] = .{
                .kind = .rect,
                .rect = device_rect,
                .bounds = PixelRect.fromBounds(.{ .min_x = device_rect.x0, .min_y = device_rect.y0, .max_x = device_rect.x1, .max_y = device_rect.y1 }),
            };
            self.clip_len += 1;
            return;
        }
        const builder = &self.clip_paths[self.clip_len];
        builder.reset(transform);
        try builder.roundedRect(rect, radii);
        self.pushPathClip(self.clip_len, .nonzero, invert);
    }

    /// Pushes the path already recorded in `clip_paths[builder_index]`.
    pub fn pushPathClip(self: *Painter, builder_index: usize, rule: coverage.FillRule, invert: bool) void {
        if (self.clip_len == max_clip_depth) return;
        const builder = &self.clip_paths[builder_index];
        self.clips[self.clip_len] = .{
            .kind = .path,
            .builder_index = builder_index,
            .rule = rule,
            .invert = invert,
            .bounds = if (invert) self.canvasRect() else PixelRect.fromBounds(builder.bounds),
        };
        self.clip_len += 1;
    }

    /// Reserves the next clip builder, reset to `transform`, for callers that
    /// record arbitrary clip geometry before `pushPathClip`.
    pub fn nextClipBuilder(self: *Painter, transform: AffineTransform) ?struct { index: usize, builder: *path.Builder } {
        if (self.clip_len == max_clip_depth) return null;
        const builder = &self.clip_paths[self.clip_len];
        builder.reset(transform);
        return .{ .index = self.clip_len, .builder = builder };
    }

    pub fn popClip(self: *Painter) void {
        if (self.clip_len > 0) self.clip_len -= 1;
    }

    fn clipBounds(self: *const Painter) PixelRect {
        var bounds = self.canvasRect();
        for (self.clips[0..self.clip_len]) |clip| bounds = bounds.intersect(clip.bounds);
        return bounds;
    }

    fn applyClips(self: *Painter, window: coverage.Window, values: []f32) void {
        for (self.clips[0..self.clip_len]) |clip| switch (clip.kind) {
            .rect => {
                for (0..window.height) |row| {
                    const factor_y = clip.rect.coverageY(window.y + @as(i32, @intCast(row)));
                    const line = values[row * window.width ..][0..window.width];
                    if (factor_y <= 0) {
                        @memset(line, 0);
                        continue;
                    }
                    for (line, 0..) |*value, column| {
                        if (value.* == 0) continue;
                        value.* *= factor_y * clip.rect.coverageX(window.x + @as(i32, @intCast(column)));
                    }
                }
            },
            .path => {
                const count = (window.width + 2) * window.height;
                @memset(self.clip_accumulation[0..count], 0);
                coverage.accumulate(self.clip_accumulation[0..count], window, &self.clip_paths[clip.builder_index]);
                coverage.resolve(self.clip_accumulation[0..count], window, clip.rule, self.clip_coverage[0 .. window.width * window.height]);
                for (values[0 .. window.width * window.height], self.clip_coverage[0 .. window.width * window.height]) |*value, clip_value| {
                    value.* *= if (clip.invert) 1 - clip_value else clip_value;
                }
            },
        };
    }

    // ------------------------------------------------------------------
    // Compositing
    // ------------------------------------------------------------------

    /// Fills the device-space contours of `shape` with `paint`.
    pub fn fillShape(self: *Painter, shape: *const path.Builder, rule: coverage.FillRule, source_paint: Paint, alpha: f32) !void {
        if (shape.contours.items.len == 0 or alpha <= 0) return;
        const region = PixelRect.fromBounds(shape.bounds).intersect(self.clipBounds());
        if (region.isEmpty()) return;
        var paint = source_paint;
        switch (paint) {
            .linear => |*shader| {
                buildRamp(self.ramp, &shader.stops);
                shader.ramp = self.ramp;
            },
            .radial => |*shader| {
                buildRamp(self.ramp, &shader.stops);
                shader.ramp = self.ramp;
            },
            .conic => |*shader| {
                buildRamp(self.ramp, &shader.stops);
                shader.ramp = self.ramp;
            },
            .solid, .image => {},
        }
        var band_y = region.y0;
        while (band_y < region.y1) {
            const rows: usize = @min(band_rows, @as(usize, @intCast(region.y1 - band_y)));
            const window = coverage.Window{ .x = region.x0, .y = band_y, .width = region.width(), .height = rows };
            const count = (window.width + 2) * rows;
            @memset(self.accumulation[0..count], 0);
            coverage.accumulate(self.accumulation[0..count], window, shape);
            const values = self.band_coverage[0 .. window.width * rows];
            coverage.resolve(self.accumulation[0..count], window, rule, values);
            self.applyClips(window, values);
            self.blendWindow(window, values, &paint, alpha);
            band_y += @intCast(rows);
        }
    }

    /// Composites a precomputed coverage `mask` covering `mask_rect`.
    fn fillMask(self: *Painter, mask: []const f32, mask_rect: PixelRect, paint: Paint, alpha: f32) void {
        const region = mask_rect.intersect(self.clipBounds());
        if (region.isEmpty() or alpha <= 0) return;
        const mask_width = mask_rect.width();
        var band_y = region.y0;
        while (band_y < region.y1) {
            const rows: usize = @min(band_rows, @as(usize, @intCast(region.y1 - band_y)));
            const window = coverage.Window{ .x = region.x0, .y = band_y, .width = region.width(), .height = rows };
            const values = self.band_coverage[0 .. window.width * rows];
            for (0..rows) |row| {
                const mask_row: usize = @intCast(band_y + @as(i32, @intCast(row)) - mask_rect.y0);
                const mask_column: usize = @intCast(region.x0 - mask_rect.x0);
                @memcpy(values[row * window.width ..][0..window.width], mask[mask_row * mask_width + mask_column ..][0..window.width]);
            }
            self.applyClips(window, values);
            self.blendWindow(window, values, &paint, alpha);
            band_y += @intCast(rows);
        }
    }

    fn blendWindow(self: *Painter, window: coverage.Window, values: []const f32, paint: *const Paint, alpha: f32) void {
        const layer = &self.layers.items[self.layers.items.len - 1];
        var touched = false;
        const solid: ?Rgba = switch (paint.*) {
            .solid => |color| color,
            else => null,
        };
        if (solid) |color| if (color[3] <= 0) return;
        const opaque_bytes: ?[4]u8 = if (solid) |color|
            if (color[3] >= 1) .{ toByte(color[0]), toByte(color[1]), toByte(color[2]), 255 } else null
        else
            null;

        for (0..window.height) |row| {
            const y: usize = @intCast(window.y + @as(i32, @intCast(row)));
            const line = values[row * window.width ..][0..window.width];
            const pixel_row = layer.pixels[(y * self.width + @as(usize, @intCast(window.x))) * 4 ..];
            for (line, 0..) |value, column| {
                const raw_amount = value * alpha;
                if (raw_amount < min_coverage) continue;
                const amount = if (raw_amount < 1) raw_amount else 1;
                const target = pixel_row[column * 4 ..][0..4];
                touched = true;
                if (opaque_bytes) |bytes| if (amount >= 0.999) {
                    target.* = bytes;
                    continue;
                };
                const color = solid orelse paint.sample(
                    @as(f32, @floatFromInt(window.x + @as(i32, @intCast(column)))) + 0.5,
                    @as(f32, @floatFromInt(y)) + 0.5,
                );
                if (amount >= 0.999 and color[3] >= 0.999) {
                    // Opaque shader samples replace the destination outright.
                    target.* = .{ toByte(color[0]), toByte(color[1]), toByte(color[2]), 255 };
                    continue;
                }
                blendPixel(target, color, amount);
            }
        }
        if (touched) layer.dirty = layer.dirty.unite(.{
            .x0 = window.x,
            .y0 = window.y,
            .x1 = window.x + @as(i32, @intCast(window.width)),
            .y1 = window.y + @as(i32, @intCast(window.height)),
        });
    }

    // ------------------------------------------------------------------
    // Borders and lines
    // ------------------------------------------------------------------

    fn paintUniformRoundedBorder(self: *Painter, stroke: display_list.StrokeRoundedRect, transform: AffineTransform, opacity: f32) !void {
        const width = @max(stroke.width, 0);
        if (width <= 0 or stroke.style == .none) return;
        const radii = commandRadii(stroke.radii, stroke.radius).normalized(stroke.rect.width, stroke.rect.height);
        const paint = Paint{ .solid = premultiply(stroke.color) };
        if (stroke.style == .solid) {
            self.shape.reset(transform);
            try self.shape.roundedRect(stroke.rect, radii);
            const inner = insetRect(stroke.rect, .{ .top = width, .right = width, .bottom = width, .left = width });
            if (inner.width > 0 and inner.height > 0) {
                try self.shape.roundedRect(inner, radii.inset(.{ .top = width, .right = width, .bottom = width, .left = width }));
            }
            return self.fillShape(&self.shape, .evenodd, paint, opacity);
        }
        const half = width / 2;
        const center = insetRect(stroke.rect, .{ .top = half, .right = half, .bottom = half, .left = half });
        self.stroke_source.reset(.identity);
        self.stroke_source.tolerance = path.default_tolerance / path.transformScale(transform);
        try self.stroke_source.roundedRect(center, radii.inset(.{ .top = half, .right = half, .bottom = half, .left = half }));
        try self.strokeSource(transform, cssDashStyle(stroke.style, width), paint, opacity);
    }

    fn paintRoundedBorder(self: *Painter, stroke: display_list.StrokeRoundedBorder, transform: AffineTransform, opacity: f32) !void {
        const rect = stroke.rect;
        const border = stroke.border;
        const radii = stroke.radii.normalized(rect.width, rect.height);
        const inner = insetRect(rect, border);
        const sides = [_]struct { side: BorderSideName, width: f32, color: geometry.Color, style: box.BorderStyle }{
            .{ .side = .top, .width = border.top, .color = stroke.paint.top_color, .style = stroke.paint.top_style },
            .{ .side = .right, .width = border.right, .color = stroke.paint.right_color, .style = stroke.paint.right_style },
            .{ .side = .bottom, .width = border.bottom, .color = stroke.paint.bottom_color, .style = stroke.paint.bottom_style },
            .{ .side = .left, .width = border.left, .color = stroke.paint.left_color, .style = stroke.paint.left_style },
        };
        for (sides) |side| {
            if (side.width <= 0 or side.style == .none) continue;
            const paint = Paint{ .solid = premultiply(side.color) };
            if (side.style != .solid) {
                try self.paintDashedSide(side.side, rect, border, side.style, paint, transform, opacity);
                continue;
            }
            // The ring between the outer and inner curves, restricted to the
            // side's wedge between the corner diagonals.
            const reserved = self.nextClipBuilder(transform) orelse return;
            try appendSideWedge(reserved.builder, side.side, rect, border);
            self.pushPathClip(reserved.index, .nonzero, false);
            defer self.popClip();
            self.shape.reset(transform);
            try self.shape.roundedRect(rect, radii);
            if (inner.width > 0 and inner.height > 0) try self.shape.roundedRect(inner, radii.inset(border));
            try self.fillShape(&self.shape, .evenodd, paint, opacity);
        }
    }

    fn paintLine(self: *Painter, line: display_list.StrokeLine, transform: AffineTransform, opacity: f32) !void {
        if (line.style == .none) return;
        const paint = Paint{ .solid = premultiply(line.color) };
        if (line.border_side) |side| {
            const name: BorderSideName = switch (side.side) {
                .top => .top,
                .right => .right,
                .bottom => .bottom,
                .left => .left,
            };
            if (line.style != .solid) return self.paintDashedSide(name, side.border_box, side.widths, line.style, paint, transform, opacity);
            self.shape.reset(transform);
            try appendSideTrapezoid(&self.shape, name, side.border_box, side.widths);
            return self.fillShape(&self.shape, .nonzero, paint, opacity);
        }
        const width = @max(line.width, 0.1);
        self.stroke_source.reset(.identity);
        self.stroke_source.tolerance = path.default_tolerance / path.transformScale(transform);
        try self.stroke_source.moveTo(line.from);
        try self.stroke_source.lineTo(line.to);
        try self.strokeSource(transform, cssDashStyle(line.style, width), paint, opacity);
    }

    /// Paints a dashed or dotted straight border side inside the border box.
    fn paintDashedSide(
        self: *Painter,
        side: BorderSideName,
        rect: geometry.Rect,
        widths: box.EdgeSizes,
        style: box.BorderStyle,
        paint: Paint,
        transform: AffineTransform,
        opacity: f32,
    ) !void {
        const thickness = switch (side) {
            .top => widths.top,
            .right => widths.right,
            .bottom => widths.bottom,
            .left => widths.left,
        };
        if (thickness <= 0) return;
        const horizontal = side == .top or side == .bottom;
        const length = if (horizontal) rect.width else rect.height;
        const center_offset = thickness / 2;
        const start: Point, const direction: Point = switch (side) {
            .top => .{ .{ .x = rect.x, .y = rect.y + center_offset }, .{ .x = 1, .y = 0 } },
            .bottom => .{ .{ .x = rect.x, .y = rect.y + rect.height - center_offset }, .{ .x = 1, .y = 0 } },
            .left => .{ .{ .x = rect.x + center_offset, .y = rect.y }, .{ .x = 0, .y = 1 } },
            .right => .{ .{ .x = rect.x + rect.width - center_offset, .y = rect.y }, .{ .x = 0, .y = 1 } },
        };
        self.shape.reset(transform);
        if (style == .dotted) {
            // Round dots whose diameter is the border width, spread evenly.
            const count = @max(@round(length / (2 * thickness)), 1);
            const spacing = length / count;
            var index: f32 = 0;
            while (index < count) : (index += 1) {
                const distance = (index + 0.5) * spacing;
                try path.addCircle(&self.shape, .{ .x = start.x + direction.x * distance, .y = start.y + direction.y * distance }, thickness / 2, path.transformScale(transform));
            }
        } else {
            // Dashes three widths long; gaps stretch so both ends get a dash.
            const dash = @min(thickness * 3, length);
            const count = @max(@round((length + dash) / (2 * dash)), 1);
            const gap = if (count > 1) (length - count * dash) / (count - 1) else 0;
            var index: f32 = 0;
            while (index < count) : (index += 1) {
                const from = index * (dash + gap);
                const dash_rect: geometry.Rect = if (horizontal)
                    .{ .x = start.x + from, .y = start.y - center_offset, .width = dash, .height = thickness }
                else
                    .{ .x = start.x - center_offset, .y = start.y + from, .width = thickness, .height = dash };
                try self.shape.rect(dash_rect);
            }
        }
        try self.fillShape(&self.shape, .nonzero, paint, opacity);
    }

    /// Strokes `stroke_source` (user space) and fills it in device space.
    pub fn strokeSource(self: *Painter, transform: AffineTransform, style: path.StrokeStyle, paint: Paint, alpha: f32) !void {
        self.shape.reset(transform);
        try path.stroke(self.allocator, &self.stroke_source, style, &self.shape, path.transformScale(transform));
        try self.fillShape(&self.shape, .nonzero, paint, alpha);
    }

    // ------------------------------------------------------------------
    // Text
    // ------------------------------------------------------------------

    fn metricsFor(self: *Painter, resolved: font.ResolvedFont) !?font.Metrics {
        if (self.metrics.get(resolved.id)) |metrics| return metrics;
        const metrics = font.Metrics.parse(resolved.data) catch return null;
        try self.metrics.put(self.allocator, resolved.id, metrics);
        return metrics;
    }

    fn paintText(self: *Painter, run: display_list.TextRun, transform: AffineTransform, opacity: f32) !void {
        if (run.color.alpha <= 0) return;
        const resolved = font.resolve(self.options.font_registry, run.font_family, run.font_weight, run.font_style);
        const metrics = (try self.metricsFor(resolved)) orelse return;
        const units = run.font_size / @as(f32, @floatFromInt(metrics.units_per_em));
        const baseline = run.position.y + run.font_size * metrics.ascentRatio();
        var cursor_x = run.position.x;
        var cursor_y: f32 = 0;

        self.shape.reset(transform);
        if (run.leading_space) {
            cursor_x += @as(f32, @floatFromInt(metrics.advanceWidth(metrics.glyphId(' ')))) * units + run.letter_spacing + run.word_spacing;
        }

        if (run.shaped) |shaped| {
            for (shaped.glyphs) |shaped_glyph| {
                const glyph_x = cursor_x + @as(f32, @floatFromInt(shaped_glyph.x_offset)) * units;
                const glyph_y = baseline - cursor_y - @as(f32, @floatFromInt(shaped_glyph.y_offset)) * units;
                try self.appendGlyph(resolved, shaped_glyph.glyph_id, glyph_x, glyph_y, units);
                cursor_x += @as(f32, @floatFromInt(shaped_glyph.x_advance)) * units;
                cursor_y += @as(f32, @floatFromInt(shaped_glyph.y_advance)) * units;
                if (shaped_glyph.maps_cluster) cursor_x += run.letter_spacing;
                const start: usize = shaped_glyph.cluster_start;
                const end: usize = shaped_glyph.cluster_end;
                if (end == start + 1 and end <= run.text.len and run.text[start] == ' ') cursor_x += run.word_spacing;
            }
        } else {
            var iterator = font.Utf8Iterator{ .bytes = run.text };
            while (iterator.next() catch null) |codepoint| {
                const glyph_id = metrics.glyphId(codepoint);
                try self.appendGlyph(resolved, glyph_id, cursor_x, baseline, units);
                cursor_x += @as(f32, @floatFromInt(metrics.advanceWidth(glyph_id))) * units + run.letter_spacing;
                if (codepoint == ' ') cursor_x += run.word_spacing;
            }
        }
        try self.fillShape(&self.shape, .nonzero, .{ .solid = premultiply(run.color) }, opacity);
    }

    /// Appends one glyph outline to `shape`; font units map to CSS pixels
    /// with the Y axis flipped at the baseline.
    pub fn appendGlyph(self: *Painter, resolved: font.ResolvedFont, glyph_id: u16, x: f32, baseline: f32, units: f32) !void {
        const ops = try self.glyphs.outline(resolved, glyph_id);
        if (ops.len == 0) return;
        try glyph.appendOutline(&self.shape, ops, .{ .a = units, .d = -units, .e = x, .f = baseline });
    }

    // ------------------------------------------------------------------
    // Images
    // ------------------------------------------------------------------

    fn paintImage(self: *Painter, command: display_list.Image, transform: AffineTransform, opacity: f32) !void {
        const fitted = fittedImageRect(command);
        if (fitted.width <= 0 or fitted.height <= 0) return;
        const entry = try self.imageEntry(command.source, 1);

        // Clip to the replaced element's content box and rounded content edge.
        const clip_start = self.clip_len;
        defer self.clip_len = clip_start;
        try self.pushRoundedClip(command.rect, .{}, transform, false);
        if (command.paint_clip) |paint_clip| try self.pushRoundedClip(paint_clip, command.paint_clip_radii, transform, false);

        switch (entry) {
            .unsupported => return,
            .svg => |prepared| try svg_paint.paint(self, prepared, fitted, transform, opacity),
            .decoded => |decoded| {
                // Pre-reduce large downscales with a box filter so bilinear
                // sampling does not alias (e.g. 4000px photos in 200px boxes).
                const device_bounds = transform.bounds(fitted);
                const reduction = @min(
                    @as(f32, @floatFromInt(decoded.width)) / @max(device_bounds.width, 1),
                    @as(f32, @floatFromInt(decoded.height)) / @max(device_bounds.height, 1),
                );
                const factor: u32 = if (reduction >= 2) @intFromFloat(@min(@floor(reduction), 64)) else 1;
                const source = if (factor > 1) (try self.imageEntry(command.source, factor)).decoded else decoded;
                const placement = AffineTransform{
                    .a = fitted.width / @as(f32, @floatFromInt(source.width)),
                    .d = fitted.height / @as(f32, @floatFromInt(source.height)),
                    .e = fitted.x,
                    .f = fitted.y,
                };
                const inverse = path.invert(transform.multiply(placement)) orelse return;
                self.shape.reset(transform);
                try self.shape.rect(fitted);
                try self.fillShape(&self.shape, .nonzero, .{ .image = .{ .image = source, .inverse = inverse } }, opacity);
            },
        }
    }

    fn imageEntry(self: *Painter, source: []const u8, downscale: u32) !ImageEntry {
        const key = ImageKey{ .pointer = @intFromPtr(source.ptr), .length = source.len, .downscale = downscale };
        if (self.images.get(key)) |entry| return entry;
        const entry: ImageEntry = if (downscale > 1) blk: {
            const full = (try self.imageEntry(source, 1)).decoded;
            break :blk .{ .decoded = try boxDownscale(self.allocator, full, downscale) };
        } else try self.decodeImage(source);
        try self.images.put(self.allocator, key, entry);
        return entry;
    }

    fn decodeImage(self: *Painter, source: []const u8) !ImageEntry {
        if (std.mem.startsWith(u8, source, "data:image/png;base64,")) {
            var rgba = image.decodePngRgbaDataUrl(self.allocator, source) catch |err| switch (err) {
                error.OutOfMemory => return err,
                else => {
                    try self.report(source, "IMAGE_DECODE_FAILED", "A PNG image could not be decoded and was left blank in the raster output", @errorName(err));
                    return .unsupported;
                },
            };
            for (0..rgba.width * rgba.height) |index| {
                const pixel = rgba.pixels[index * 4 ..][0..4];
                const alpha: u32 = pixel[3];
                inline for (0..3) |channel| pixel[channel] = @intCast((@as(u32, pixel[channel]) * alpha + 127) / 255);
            }
            return .{ .decoded = .{ .width = rgba.width, .height = rgba.height, .pixels = rgba.pixels } };
        }
        if (svg_paint.isSvgSource(source)) {
            const prepared = svg_paint.prepare(self.allocator, source, self.options.font_registry, self.options.shaping_mode) catch |err| switch (err) {
                error.OutOfMemory => return err,
                else => {
                    try self.report(source, "SVG_NOT_RASTERIZED", "An SVG image could not be rasterized and was left blank", @errorName(err));
                    return .unsupported;
                },
            };
            return .{ .svg = prepared };
        }
        if (std.mem.startsWith(u8, source, "data:image/jpeg") or std.mem.startsWith(u8, source, "data:image/jpg")) {
            // TODO: add a baseline JPEG decoder. Browser snapshots convert
            // JPEG resources to PNG before they reach the raster backend.
            try self.report(source, "IMAGE_FORMAT_NOT_RASTERIZED", "JPEG input images are not decoded by the raster backend and were left blank", "image/jpeg");
            return .unsupported;
        }
        try self.report(source, "IMAGE_FORMAT_NOT_RASTERIZED", "This image format is not decoded by the raster backend and was left blank", null);
        return .unsupported;
    }

    /// Records one structured warning per distinct resource.
    pub fn report(self: *Painter, source: []const u8, code: []const u8, message: []const u8, fallback: ?[]const u8) !void {
        const list = self.options.diagnostics orelse return;
        const gop = try self.reported.getOrPut(self.allocator, .{ .pointer = @intFromPtr(source.ptr), .length = source.len, .downscale = 0 });
        if (gop.found_existing) return;
        try list.append(self.allocator, .{
            .code = code,
            .severity = .warning,
            .message = message,
            .phase = .raster,
            .fallback = fallback,
        });
    }

    // ------------------------------------------------------------------
    // Shadows
    // ------------------------------------------------------------------

    fn paintBoxShadow(self: *Painter, shadow: display_list.BoxShadow, transform: AffineTransform, opacity: f32) !void {
        if (shadow.color.alpha <= 0) return;
        const scale = path.transformScale(transform);
        const sigma = @max(shadow.blur, 0) / 2 * scale;
        const extent: i32 = @intFromFloat(@ceil(sigma * 3) + 1);
        const element_radii = shadow.radii.normalized(shadow.rect.width, shadow.rect.height);
        const paint = Paint{ .solid = premultiply(shadow.color) };

        self.shape.reset(transform);
        var region: PixelRect = undefined;
        if (shadow.inset) {
            const inner = geometry.Rect{
                .x = shadow.rect.x + shadow.offset_x + shadow.spread,
                .y = shadow.rect.y + shadow.offset_y + shadow.spread,
                .width = @max(shadow.rect.width - shadow.spread * 2, 0),
                .height = @max(shadow.rect.height - shadow.spread * 2, 0),
            };
            if (inner.width > 0 and inner.height > 0) try self.shape.roundedRect(inner, offsetRadii(element_radii, -shadow.spread));
            region = PixelRect.fromBounds(boundsOf(transform, shadow.rect)).expand(extent);
        } else {
            const outer = geometry.Rect{
                .x = shadow.rect.x + shadow.offset_x - shadow.spread,
                .y = shadow.rect.y + shadow.offset_y - shadow.spread,
                .width = @max(shadow.rect.width + shadow.spread * 2, 0),
                .height = @max(shadow.rect.height + shadow.spread * 2, 0),
            };
            if (outer.width <= 0 or outer.height <= 0) return;
            try self.shape.roundedRect(outer, offsetRadii(element_radii, shadow.spread));
            region = PixelRect.fromBounds(self.shape.bounds).expand(extent);
        }
        // Keep the blur source local to what can reach the canvas.
        region = region.intersect(self.canvasRect().expand(extent * 2));
        if (region.isEmpty()) return;

        const window = coverage.Window{ .x = region.x0, .y = region.y0, .width = region.width(), .height = region.height() };
        const mask = try self.allocator.alloc(f32, window.width * window.height);
        defer self.allocator.free(mask);
        const accumulation = try self.allocator.alloc(f32, (window.width + 2) * window.height);
        defer self.allocator.free(accumulation);
        @memset(accumulation, 0);
        coverage.accumulate(accumulation, window, &self.shape);
        coverage.resolve(accumulation, window, .nonzero, mask);
        if (shadow.inset) for (mask) |*value| {
            value.* = 1 - value.*;
        };
        if (sigma > 0.05) try blurMask(self.allocator, mask, window.width, window.height, sigma);

        // Outer shadows never paint under the element; inset ones stay inside.
        const clip_start = self.clip_len;
        defer self.clip_len = clip_start;
        const reserved = self.nextClipBuilder(transform) orelse return;
        try reserved.builder.roundedRect(shadow.rect, element_radii);
        self.pushPathClip(reserved.index, .nonzero, !shadow.inset);
        self.fillMask(mask, region, paint, opacity);
    }
};

const BorderSideName = enum { top, right, bottom, left };

fn sharesGroupPrefix(candidate: box.OpacityGroupPath, prefix: box.OpacityGroupPath, length: usize) bool {
    if (candidate.len < length or prefix.len < length) return false;
    for (0..length) |index| if (candidate.ids[index] != prefix.ids[index]) return false;
    return true;
}

/// Source-over with a premultiplied source scaled by `amount`.
inline fn blendPixel(target: *[4]u8, color: Rgba, amount: f32) void {
    const source_alpha = color[3] * amount;
    if (source_alpha <= 0 and color[0] <= 0 and color[1] <= 0 and color[2] <= 0) return;
    const keep = (1 - source_alpha) * (1.0 / 255.0);
    inline for (0..4) |channel| {
        target[channel] = toByte(color[channel] * amount + @as(f32, @floatFromInt(target[channel])) * keep);
    }
}

fn commandRadii(radii: box.ResolvedBorderRadii, legacy: f32) box.ResolvedBorderRadii {
    return if (radii.hasRadius()) radii else box.ResolvedBorderRadii.uniform(legacy);
}

fn offsetRadii(radii: box.ResolvedBorderRadii, amount: f32) box.ResolvedBorderRadii {
    var result = radii;
    inline for (.{ &result.top_left, &result.top_right, &result.bottom_right, &result.bottom_left }) |corner| {
        if (corner.x > 0 or corner.y > 0) {
            corner.x = @max(corner.x + amount, 0);
            corner.y = @max(corner.y + amount, 0);
        }
    }
    return result;
}

fn insetRect(rect: geometry.Rect, edges: box.EdgeSizes) geometry.Rect {
    return .{
        .x = rect.x + edges.left,
        .y = rect.y + edges.top,
        .width = @max(rect.width - edges.left - edges.right, 0),
        .height = @max(rect.height - edges.top - edges.bottom, 0),
    };
}

fn boundsOf(transform: AffineTransform, rect: geometry.Rect) path.Bounds {
    const mapped = transform.bounds(rect);
    return .{ .min_x = mapped.x, .min_y = mapped.y, .max_x = mapped.x + mapped.width, .max_y = mapped.y + mapped.height };
}

/// Browser-like dash geometry for centered CSS lines.
fn cssDashStyle(style: box.BorderStyle, width: f32) path.StrokeStyle {
    return switch (style) {
        .dashed => .{ .width = width, .dash = &dashed_pattern, .dash_scale = width, .cap = .butt, .join = .miter },
        .dotted => .{ .width = width, .dash = &dotted_pattern, .dash_scale = width, .cap = .round, .join = .round },
        else => .{ .width = width, .join = .miter },
    };
}

const dashed_pattern = [_]f32{ 3, 3 };
const dotted_pattern = [_]f32{ 0, 2 };

/// The CSS side's mitered trapezoid between the border-box edge and the
/// padding edge.
fn appendSideTrapezoid(builder: *path.Builder, side: BorderSideName, rect: geometry.Rect, widths: box.EdgeSizes) !void {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    const inner_left = rect.x + @min(widths.left, rect.width);
    const inner_right = right - @min(widths.right, rect.width);
    const inner_top = rect.y + @min(widths.top, rect.height);
    const inner_bottom = bottom - @min(widths.bottom, rect.height);
    const points: [4]Point = switch (side) {
        .top => .{ .{ .x = rect.x, .y = rect.y }, .{ .x = right, .y = rect.y }, .{ .x = inner_right, .y = inner_top }, .{ .x = inner_left, .y = inner_top } },
        .right => .{ .{ .x = right, .y = rect.y }, .{ .x = right, .y = bottom }, .{ .x = inner_right, .y = inner_bottom }, .{ .x = inner_right, .y = inner_top } },
        .bottom => .{ .{ .x = right, .y = bottom }, .{ .x = rect.x, .y = bottom }, .{ .x = inner_left, .y = inner_bottom }, .{ .x = inner_right, .y = inner_bottom } },
        .left => .{ .{ .x = rect.x, .y = bottom }, .{ .x = rect.x, .y = rect.y }, .{ .x = inner_left, .y = inner_top }, .{ .x = inner_left, .y = inner_bottom } },
    };
    try builder.moveTo(points[0]);
    for (points[1..]) |point| try builder.lineTo(point);
    builder.close();
}

/// A side's wedge bounded by the corner diagonals (outer corner through
/// padding corner), extended outward for antialiasing and inward to the box
/// center lines so rounded inner corners are fully covered.
fn appendSideWedge(builder: *path.Builder, side: BorderSideName, rect: geometry.Rect, widths: box.EdgeSizes) !void {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    const center = Point{ .x = rect.x + rect.width / 2, .y = rect.y + rect.height / 2 };
    const corners = [4]struct { outer: Point, direction: Point }{
        .{ .outer = .{ .x = rect.x, .y = rect.y }, .direction = diagonal(widths.left, widths.top) },
        .{ .outer = .{ .x = right, .y = rect.y }, .direction = diagonal(-widths.right, widths.top) },
        .{ .outer = .{ .x = right, .y = bottom }, .direction = diagonal(-widths.right, -widths.bottom) },
        .{ .outer = .{ .x = rect.x, .y = bottom }, .direction = diagonal(widths.left, -widths.bottom) },
    };
    const first_index: usize, const second_index: usize = switch (side) {
        .top => .{ 0, 1 },
        .right => .{ 1, 2 },
        .bottom => .{ 2, 3 },
        .left => .{ 3, 0 },
    };
    var points: [4]Point = undefined;
    for ([_]usize{ first_index, second_index }, 0..) |corner_index, slot| {
        const corner = corners[corner_index];
        const reach_x = if (@abs(corner.direction.x) > 1e-6) @abs((center.x - corner.outer.x) / corner.direction.x) else std.math.inf(f32);
        const reach_y = if (@abs(corner.direction.y) > 1e-6) @abs((center.y - corner.outer.y) / corner.direction.y) else std.math.inf(f32);
        const reach = @min(reach_x, reach_y);
        const outside = Point{ .x = corner.outer.x - corner.direction.x * 8, .y = corner.outer.y - corner.direction.y * 8 };
        const inside = Point{ .x = corner.outer.x + corner.direction.x * reach, .y = corner.outer.y + corner.direction.y * reach };
        if (slot == 0) {
            points[0] = outside;
            points[3] = inside;
        } else {
            points[1] = outside;
            points[2] = inside;
        }
    }
    try builder.polygonPositive(&points);
}

fn diagonal(x: f32, y: f32) Point {
    const length = @sqrt(x * x + y * y);
    if (length < 1e-6) return .{ .x = if (x < 0) -std.math.sqrt1_2 else std.math.sqrt1_2, .y = if (y < 0) -std.math.sqrt1_2 else std.math.sqrt1_2 };
    return .{ .x = x / length, .y = y / length };
}

/// Mirrors the PDF backend's `object-fit` / `object-position` placement.
pub fn fittedImageRect(command: display_list.Image) geometry.Rect {
    const intrinsic_width = command.intrinsic_width orelse return command.rect;
    const intrinsic_height = command.intrinsic_height orelse return command.rect;
    if (intrinsic_width <= 0 or intrinsic_height <= 0 or command.object_fit == .fill) return command.rect;

    const contain_scale = @min(command.rect.width / intrinsic_width, command.rect.height / intrinsic_height);
    const cover_scale = @max(command.rect.width / intrinsic_width, command.rect.height / intrinsic_height);
    const used_scale: f32 = switch (command.object_fit) {
        .fill => unreachable,
        .contain => contain_scale,
        .cover => cover_scale,
        .none => 1,
        .scaleDown => @min(contain_scale, 1),
    };
    const width = intrinsic_width * used_scale;
    const height = intrinsic_height * used_scale;
    const remaining_x = command.rect.width - width;
    const remaining_y = command.rect.height - height;
    const offset_x = command.object_position.x.resolve(remaining_x) orelse remaining_x * 0.5;
    const offset_y = command.object_position.y.resolve(remaining_y) orelse remaining_y * 0.5;
    return .{ .x = command.rect.x + offset_x, .y = command.rect.y + offset_y, .width = width, .height = height };
}

fn boxDownscale(allocator: std.mem.Allocator, source: DecodedImage, factor: u32) !DecodedImage {
    const width = @max(source.width / factor, 1);
    const height = @max(source.height / factor, 1);
    const pixels = try allocator.alloc(u8, width * height * 4);
    for (0..height) |y| for (0..width) |x| {
        var sums: [4]u32 = @splat(0);
        var count: u32 = 0;
        const y_end = @min((y + 1) * factor, source.height);
        const x_end = @min((x + 1) * factor, source.width);
        for (y * factor..y_end) |sy| for (x * factor..x_end) |sx| {
            const pixel = source.pixels[(sy * source.width + sx) * 4 ..][0..4];
            inline for (0..4) |channel| sums[channel] += pixel[channel];
            count += 1;
        };
        inline for (0..4) |channel| pixels[(y * width + x) * 4 + channel] = @intCast((sums[channel] + count / 2) / @max(count, 1));
    };
    return .{ .width = width, .height = height, .pixels = pixels };
}

/// Blurs large radii at reduced resolution (the result is smooth, so
/// bilinear upsampling is visually exact) to keep big shadows cheap.
fn blurMask(allocator: std.mem.Allocator, mask: []f32, width: usize, height: usize, sigma: f32) !void {
    const factor: usize = if (sigma >= 24) 4 else if (sigma >= 8) 2 else 1;
    if (factor == 1 or width < factor * 4 or height < factor * 4) return gaussianBlur(allocator, mask, width, height, sigma);

    const small_width = (width + factor - 1) / factor;
    const small_height = (height + factor - 1) / factor;
    const small = try allocator.alloc(f32, small_width * small_height);
    defer allocator.free(small);
    @memset(small, 0);
    for (0..height) |y| for (0..width) |x| {
        small[(y / factor) * small_width + x / factor] += mask[y * width + x];
    };
    const inverse_area = 1 / @as(f32, @floatFromInt(factor * factor));
    for (small) |*value| value.* *= inverse_area;
    try gaussianBlur(allocator, small, small_width, small_height, sigma / @as(f32, @floatFromInt(factor)));

    const scale = 1 / @as(f32, @floatFromInt(factor));
    const max_x: f32 = @floatFromInt(small_width - 1);
    const max_y: f32 = @floatFromInt(small_height - 1);
    for (0..height) |y| {
        const raw_v = (@as(f32, @floatFromInt(y)) + 0.5) * scale - 0.5;
        const v = if (!(raw_v > 0)) 0 else if (raw_v < max_y) raw_v else max_y;
        const y0: usize = @intFromFloat(v);
        const y1 = if (y0 + 1 < small_height) y0 + 1 else y0;
        const fy = v - @as(f32, @floatFromInt(y0));
        for (0..width) |x| {
            const raw_u = (@as(f32, @floatFromInt(x)) + 0.5) * scale - 0.5;
            const u = if (!(raw_u > 0)) 0 else if (raw_u < max_x) raw_u else max_x;
            const x0: usize = @intFromFloat(u);
            const x1 = if (x0 + 1 < small_width) x0 + 1 else x0;
            const fx = u - @as(f32, @floatFromInt(x0));
            const top = lerp(small[y0 * small_width + x0], small[y0 * small_width + x1], fx);
            const bottom = lerp(small[y1 * small_width + x0], small[y1 * small_width + x1], fx);
            mask[y * width + x] = lerp(top, bottom, fy);
        }
    }
}

/// Approximates a Gaussian blur of standard deviation `sigma` with three
/// successive box blurs per axis, clamping samples at the mask edges.
fn gaussianBlur(allocator: std.mem.Allocator, mask: []f32, width: usize, height: usize, sigma: f32) !void {
    const passes = 3;
    const ideal = @sqrt(12 * sigma * sigma / passes + 1);
    var lower: i32 = @intFromFloat(@floor(ideal));
    if (@mod(lower, 2) == 0) lower -= 1;
    const upper = lower + 2;
    const lower_f: f32 = @floatFromInt(lower);
    const split: i32 = @intFromFloat(@round((12 * sigma * sigma - passes * lower_f * lower_f - 4 * passes * lower_f - 3 * passes) / (-4 * lower_f - 4)));
    const scratch = try allocator.alloc(f32, @max(width, height));
    defer allocator.free(scratch);
    for (0..passes) |pass| {
        const size = if (@as(i32, @intCast(pass)) < split) lower else upper;
        const radius: usize = @intCast(@max(@divTrunc(size - 1, 2), 0));
        if (radius == 0) continue;
        for (0..height) |row| boxBlurLine(mask[row * width ..], 1, width, radius, scratch);
        for (0..width) |column| boxBlurLine(mask[column..], width, height, radius, scratch);
    }
}

/// One moving-average pass with edge clamping over `count` samples.
fn boxBlurLine(line: []f32, stride: usize, count: usize, radius: usize, scratch: []f32) void {
    for (0..count) |index| scratch[index] = line[index * stride];
    const inverse_window = 1 / @as(f32, @floatFromInt(radius * 2 + 1));
    const last = count - 1;
    // Window [-radius, radius] around index 0, clamped at the left edge.
    var sum = scratch[0] * @as(f32, @floatFromInt(radius + 1));
    for (1..radius + 1) |offset| sum += scratch[if (offset < last) offset else last];
    for (0..count) |index| {
        line[index * stride] = sum * inverse_window;
        const entering = index + radius + 1;
        const leaving = if (index >= radius) index - radius else 0;
        sum += scratch[if (entering < last) entering else last] - scratch[leaving];
    }
}

comptime {
    _ = path;
    _ = coverage;
    _ = glyph;
    _ = svg_paint;
}

test {
    _ = path;
    _ = coverage;
    _ = glyph;
    _ = svg_paint;
}

fn testList(allocator: std.mem.Allocator, commands: []const display_list.PageCommand, width_css: f32, height_css: f32) !display_list.DisplayList {
    var list = display_list.DisplayList{
        .commands = .empty,
        .page_count = 1,
        .page_spec = .{ .width_points = width_css * geometry.css_px_to_pdf_points, .height_points = height_css * geometry.css_px_to_pdf_points },
    };
    try list.commands.appendSlice(allocator, commands);
    return list;
}

fn pixelAt(pixmap: Pixmap, x: usize, y: usize) [4]u8 {
    return pixmap.pixels[(y * pixmap.width + x) * 4 ..][0..4].*;
}

test "fill rectangles and opacity at device scale" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var list = try testList(arena, &.{
        .{ .page_index = 0, .command = .{ .fill_rect = .{ .rect = .{ .x = 2, .y = 2, .width = 4, .height = 4 }, .color = .{ .red = 1, .green = 0, .blue = 0 } } } },
        .{ .page_index = 0, .opacity = 0.5, .command = .{ .fill_rect = .{ .rect = .{ .x = 6, .y = 0, .width = 2, .height = 2 }, .color = .{ .red = 0, .green = 0, .blue = 1 } } } },
    }, 10, 10);
    defer list.deinit(arena);
    const pixmap = try renderPage(arena, &list, 0, .{ .scale = 2 });
    try std.testing.expectEqual(@as(usize, 20), pixmap.width);
    try std.testing.expectEqual([4]u8{ 255, 0, 0, 255 }, pixelAt(pixmap, 5, 5));
    try std.testing.expectEqual([4]u8{ 0, 0, 0, 0 }, pixelAt(pixmap, 1, 1));
    try std.testing.expectEqual([4]u8{ 0, 0, 128, 128 }, pixelAt(pixmap, 13, 1));
}

test "clip rectangles and rounded clips restrict painting" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var list = try testList(arena, &.{
        .{
            .page_index = 0,
            .clip_rect = .{ .x = 0, .y = 0, .width = 5, .height = 10 },
            .command = .{ .fill_rect = .{ .rect = .{ .x = 0, .y = 0, .width = 10, .height = 10 }, .color = geometry.Color.black } },
        },
        .{
            .page_index = 0,
            .clip_rect = .{ .x = 10, .y = 0, .width = 10, .height = 10 },
            .clip_radii = box.ResolvedBorderRadii.uniform(5),
            .command = .{ .fill_rect = .{ .rect = .{ .x = 10, .y = 0, .width = 10, .height = 10 }, .color = geometry.Color.black } },
        },
    }, 20, 10);
    defer list.deinit(arena);
    const pixmap = try renderPage(arena, &list, 0, .{});
    try std.testing.expectEqual(@as(u8, 255), pixelAt(pixmap, 4, 5)[3]);
    try std.testing.expectEqual(@as(u8, 0), pixelAt(pixmap, 6, 5)[3]);
    try std.testing.expectEqual(@as(u8, 0), pixelAt(pixmap, 10, 0)[3]);
    try std.testing.expectEqual(@as(u8, 255), pixelAt(pixmap, 15, 5)[3]);
}

test "opacity groups composite as one isolated layer" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var group = box.OpacityGroupPath{};
    group.append(3, 0.5);
    var list = try testList(arena, &.{
        .{ .page_index = 0, .opacity_groups = &group, .command = .{ .fill_rect = .{ .rect = .{ .x = 0, .y = 0, .width = 4, .height = 4 }, .color = .{ .red = 1, .green = 0, .blue = 0 } } } },
        .{ .page_index = 0, .opacity_groups = &group, .command = .{ .fill_rect = .{ .rect = .{ .x = 0, .y = 0, .width = 4, .height = 4 }, .color = .{ .red = 0, .green = 0, .blue = 1 } } } },
    }, 4, 4);
    defer list.deinit(arena);
    const pixmap = try renderPage(arena, &list, 0, .{});
    // The overlapping red disappears inside the group; only blue at 50%.
    try std.testing.expectEqual([4]u8{ 0, 0, 128, 128 }, pixelAt(pixmap, 1, 1));
}

test "CSS border sides paint inside the border box" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const border_box = geometry.Rect{ .x = 0, .y = 0, .width = 20, .height = 10 };
    const widths = box.EdgeSizes{ .top = 4, .right = 0, .bottom = 0, .left = 0 };
    var list = try testList(arena, &.{
        .{ .page_index = 0, .command = .{ .stroke_line = .{
            .from = .{ .x = 0, .y = 0 },
            .to = .{ .x = 20, .y = 0 },
            .width = 4,
            .color = geometry.Color.black,
            .border_side = .{ .side = .top, .border_box = border_box, .widths = widths },
        } } },
    }, 20, 10);
    defer list.deinit(arena);
    const pixmap = try renderPage(arena, &list, 0, .{});
    try std.testing.expectEqual(@as(u8, 255), pixelAt(pixmap, 10, 0)[3]);
    try std.testing.expectEqual(@as(u8, 255), pixelAt(pixmap, 10, 3)[3]);
    try std.testing.expectEqual(@as(u8, 0), pixelAt(pixmap, 10, 4)[3]);
}

test "linear gradients interpolate between stops" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var stops = display_list.GradientStops{};
    stops.values[0] = .{ .offset = 0, .color = geometry.Color.black };
    stops.values[1] = .{ .offset = 1, .color = geometry.Color.white };
    stops.len = 2;
    var list = try testList(arena, &.{
        .{ .page_index = 0, .command = .{ .linear_gradient = .{
            .paint_rect = .{ .width = 100, .height = 2 },
            .start = .{ .x = 0, .y = 0 },
            .end = .{ .x = 100, .y = 0 },
            .stops = stops,
        } } },
    }, 100, 2);
    defer list.deinit(arena);
    const pixmap = try renderPage(arena, &list, 0, .{});
    const middle = pixelAt(pixmap, 50, 1);
    try std.testing.expect(middle[0] >= 126 and middle[0] <= 130);
    try std.testing.expectEqual(@as(u8, 255), middle[3]);
}

test "render text glyph outlines" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var list = try testList(arena, &.{
        .{ .page_index = 0, .command = .{ .text = .{
            .position = .{ .x = 2, .y = 2 },
            .text = "HI",
            .font_size = 20,
            .color = geometry.Color.black,
        } } },
    }, 40, 30);
    defer list.deinit(arena);
    const pixmap = try renderPage(arena, &list, 0, .{});
    var inked: usize = 0;
    for (0..pixmap.width * pixmap.height) |index| {
        if (pixmap.pixels[index * 4 + 3] > 128) inked += 1;
    }
    try std.testing.expect(inked > 40);
    // The stem of "H" starts near the left edge of the run.
    try std.testing.expect(pixelAt(pixmap, 4, 14)[3] > 200);
}

test "box shadows blur outside the element only" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var list = try testList(arena, &.{
        .{ .page_index = 0, .command = .{ .box_shadow = .{
            .rect = .{ .x = 20, .y = 20, .width = 20, .height = 20 },
            .offset_x = 0,
            .offset_y = 0,
            .blur = 8,
            .color = geometry.Color.black,
        } } },
    }, 60, 60);
    defer list.deinit(arena);
    const pixmap = try renderPage(arena, &list, 0, .{});
    try std.testing.expectEqual(@as(u8, 0), pixelAt(pixmap, 30, 30)[3]);
    const near = pixelAt(pixmap, 18, 30)[3];
    const far = pixelAt(pixmap, 10, 30)[3];
    try std.testing.expect(near > far);
    try std.testing.expect(near > 40);
    try std.testing.expectEqual(@as(u8, 0), pixelAt(pixmap, 0, 0)[3]);
}
