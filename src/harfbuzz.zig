//! Minimal HarfBuzz bridge for native and freestanding WebAssembly shaping.
//!
//! HarfBuzz is compiled with its tiny profile and custom allocator symbols.
//! The bridge deliberately exposes only positioned glyphs and UTF-8 clusters;
//! font ownership and PDF mapping remain in the Zig renderer.

const std = @import("std");
const builtin = @import("builtin");

pub const Direction = enum {
    ltr,
    rtl,
};

pub const Glyph = struct {
    glyph_id: u16,
    x_advance: i32,
    y_advance: i32 = 0,
    x_offset: i32 = 0,
    y_offset: i32 = 0,
    cluster_start: u32,
    cluster_end: u32,
    maps_cluster: bool = true,
};

pub const Run = struct {
    glyphs: []const Glyph,
    direction: Direction = .ltr,
};

const Blob = opaque {};
const Face = opaque {};
const Font = opaque {};
const Buffer = opaque {};

const GlyphInfo = extern struct {
    codepoint: u32,
    mask: u32,
    cluster: u32,
    var1: u32,
    var2: u32,
};

const GlyphPosition = extern struct {
    x_advance: i32,
    y_advance: i32,
    x_offset: i32,
    y_offset: i32,
    variation: u32,
};

extern fn hb_blob_create([*]const u8, c_uint, c_uint, ?*anyopaque, ?*const anyopaque) ?*Blob;
extern fn hb_blob_destroy(*Blob) void;
extern fn hb_face_create(*Blob, c_uint) ?*Face;
extern fn hb_face_destroy(*Face) void;
extern fn hb_font_create(*Face) ?*Font;
extern fn hb_font_destroy(*Font) void;
extern fn hb_ot_font_set_funcs(*Font) void;
extern fn hb_font_set_scale(*Font, c_int, c_int) void;
extern fn hb_buffer_create() ?*Buffer;
extern fn hb_buffer_destroy(*Buffer) void;
extern fn hb_buffer_set_cluster_level(*Buffer, c_uint) void;
extern fn hb_buffer_set_direction(*Buffer, c_uint) void;
extern fn hb_buffer_add_utf8(*Buffer, [*]const u8, c_int, c_uint, c_int) void;
extern fn hb_buffer_guess_segment_properties(*Buffer) void;
extern fn hb_shape(*Font, *Buffer, ?*const anyopaque, c_uint) void;
extern fn hb_buffer_get_glyph_infos(*Buffer, *c_uint) ?[*]const GlyphInfo;
extern fn hb_buffer_get_glyph_positions(*Buffer, *c_uint) ?[*]const GlyphPosition;

const hb_memory_mode_readonly = 1;
const hb_cluster_level_monotone_characters = 1;
const hb_direction_ltr = 4;
const hb_direction_rtl = 5;

/// HarfBuzz objects for the fonts shaped during one render.
///
/// Creating an `hb_face_t` parses and sanitizes the font's GSUB/GPOS tables
/// and builds lookup accelerators, and shape plans are cached on the face.
/// Recreating them for every text run made shaping dominate render time, so
/// renders open a scope with `beginRenderScope` and reuse one face/font per
/// font byte slice until `endRenderScope`. Faces borrow the font bytes
/// (read-only blob), which every caller keeps alive for the whole render.
/// Outside a scope, `shape` keeps the original create-and-destroy behavior.
pub const FontCache = struct {
    const capacity = 32;

    const Entry = struct {
        data_ptr: [*]const u8,
        data_len: usize,
        units_per_em: u16,
        objects: FontObjects,
    };

    entries: [capacity]Entry = undefined,
    len: usize = 0,
    previous: ?*FontCache = null,

    fn lookup(self: *FontCache, font_data: []const u8, units_per_em: u16) ?*Font {
        for (self.entries[0..self.len]) |entry| {
            if (entry.data_ptr == font_data.ptr and entry.data_len == font_data.len and entry.units_per_em == units_per_em) return entry.objects.font;
        }
        return null;
    }

    fn insert(self: *FontCache, font_data: []const u8, units_per_em: u16, objects: FontObjects) bool {
        if (self.len == capacity) return false;
        self.entries[self.len] = .{
            .data_ptr = font_data.ptr,
            .data_len = font_data.len,
            .units_per_em = units_per_em,
            .objects = objects,
        };
        self.len += 1;
        return true;
    }

    fn deinit(self: *FontCache) void {
        for (self.entries[0..self.len]) |entry| entry.objects.destroy();
        self.len = 0;
    }
};

const FontObjects = struct {
    blob: *Blob,
    face: *Face,
    font: *Font,

    fn create(font_data: []const u8, units_per_em: u16) error{OutOfMemory}!FontObjects {
        const blob = hb_blob_create(font_data.ptr, @intCast(font_data.len), hb_memory_mode_readonly, null, null) orelse return error.OutOfMemory;
        errdefer hb_blob_destroy(blob);
        const face = hb_face_create(blob, 0) orelse return error.OutOfMemory;
        errdefer hb_face_destroy(face);
        const font = hb_font_create(face) orelse return error.OutOfMemory;
        hb_ot_font_set_funcs(font);
        hb_font_set_scale(font, units_per_em, units_per_em);
        return .{ .blob = blob, .face = face, .font = font };
    }

    fn destroy(self: FontObjects) void {
        hb_font_destroy(self.font);
        hb_face_destroy(self.face);
        hb_blob_destroy(self.blob);
    }
};

threadlocal var active_cache: ?*FontCache = null;

/// Starts reusing HarfBuzz faces on this thread until `endRenderScope`.
pub fn beginRenderScope(cache: *FontCache) void {
    cache.* = .{ .previous = active_cache };
    active_cache = cache;
}

/// Destroys the scope's faces and restores the enclosing scope, if any.
pub fn endRenderScope(cache: *FontCache) void {
    cache.deinit();
    active_cache = cache.previous;
}

pub fn shape(
    allocator: std.mem.Allocator,
    font_data: []const u8,
    units_per_em: u16,
    text: []const u8,
    direction: Direction,
) std.mem.Allocator.Error!Run {
    if (text.len == 0) return .{ .glyphs = &.{}, .direction = direction };

    var uncached: ?FontObjects = null;
    defer if (uncached) |objects| objects.destroy();
    const hb_font = font: {
        if (active_cache) |cache| {
            if (cache.lookup(font_data, units_per_em)) |cached| break :font cached;
            const objects = try FontObjects.create(font_data, units_per_em);
            if (cache.insert(font_data, units_per_em, objects)) break :font objects.font;
            uncached = objects;
            break :font objects.font;
        }
        uncached = try FontObjects.create(font_data, units_per_em);
        break :font uncached.?.font;
    };

    const buffer = hb_buffer_create() orelse return error.OutOfMemory;
    defer hb_buffer_destroy(buffer);
    hb_buffer_set_cluster_level(buffer, hb_cluster_level_monotone_characters);
    hb_buffer_set_direction(buffer, switch (direction) {
        .ltr => hb_direction_ltr,
        .rtl => hb_direction_rtl,
    });
    hb_buffer_add_utf8(buffer, text.ptr, @intCast(text.len), 0, @intCast(text.len));
    hb_buffer_guess_segment_properties(buffer);
    hb_shape(hb_font, buffer, null, 0);

    var info_count: c_uint = 0;
    var position_count: c_uint = 0;
    const infos = hb_buffer_get_glyph_infos(buffer, &info_count) orelse return error.OutOfMemory;
    const positions = hb_buffer_get_glyph_positions(buffer, &position_count) orelse return error.OutOfMemory;
    const glyph_count = @min(info_count, position_count);
    const glyphs = try allocator.alloc(Glyph, glyph_count);
    errdefer allocator.free(glyphs);
    try mapClusters(allocator, infos[0..glyph_count], positions[0..glyph_count], @intCast(text.len), glyphs);
    return .{ .glyphs = glyphs, .direction = direction };
}

/// Fills `glyphs` from HarfBuzz output. A glyph's cluster ends at the next
/// larger cluster value in the run (or the text end), and only the first
/// glyph of each cluster maps it. Runs can hold a whole paragraph during
/// intrinsic measurement, so this stays O(n log n) instead of comparing every
/// glyph pair.
fn mapClusters(
    allocator: std.mem.Allocator,
    infos: []const GlyphInfo,
    positions: []const GlyphPosition,
    text_len: u32,
    glyphs: []Glyph,
) std.mem.Allocator.Error!void {
    const sorted = try allocator.alloc(u32, infos.len);
    defer allocator.free(sorted);
    for (infos, sorted) |info, *cluster| cluster.* = info.cluster;
    std.mem.sort(u32, sorted, {}, std.sort.asc(u32));

    var seen = try std.DynamicBitSetUnmanaged.initEmpty(allocator, @as(usize, text_len) + 1);
    defer seen.deinit(allocator);

    for (glyphs, infos, positions) |*glyph, info, position| {
        const cluster_start = @min(info.cluster, text_len);
        const next_index = std.sort.upperBound(u32, sorted, cluster_start, orderU32);
        const cluster_end = if (next_index < sorted.len) @min(sorted[next_index], text_len) else text_len;
        const maps_cluster = !seen.isSet(cluster_start);
        if (info.cluster <= text_len) seen.set(info.cluster);
        glyph.* = .{
            .glyph_id = if (info.codepoint <= std.math.maxInt(u16)) @intCast(info.codepoint) else 0,
            .x_advance = position.x_advance,
            .y_advance = position.y_advance,
            .x_offset = position.x_offset,
            .y_offset = position.y_offset,
            .cluster_start = cluster_start,
            .cluster_end = @max(cluster_end, cluster_start),
            .maps_cluster = maps_cluster,
        };
    }
}

fn orderU32(key: u32, item: u32) std.math.Order {
    return std.math.order(key, item);
}

pub fn detectDirection(text: []const u8) Direction {
    var view = std.unicode.Utf8View.init(text) catch return .ltr;
    var iterator = view.iterator();
    while (iterator.nextCodepoint()) |codepoint| {
        if ((codepoint >= 0x0590 and codepoint <= 0x08FF) or
            (codepoint >= 0xFB1D and codepoint <= 0xFDFF) or
            (codepoint >= 0xFE70 and codepoint <= 0xFEFF)) return .rtl;
        if ((codepoint >= 'A' and codepoint <= 'Z') or
            (codepoint >= 'a' and codepoint <= 'z')) return .ltr;
    }
    return .ltr;
}

const Header = extern struct {
    units: usize,
    requested: usize,
};
const AllocationUnit = u128;

fn backingAllocator() std.mem.Allocator {
    return if (builtin.target.cpu.arch == .wasm32) std.heap.wasm_allocator else std.heap.page_allocator;
}

fn headerFromData(ptr: *anyopaque) *Header {
    return @ptrFromInt(@intFromPtr(ptr) - @sizeOf(AllocationUnit));
}

pub export fn html2realpdf_hb_malloc(size: usize) ?*anyopaque {
    const payload_units = (size + @sizeOf(AllocationUnit) - 1) / @sizeOf(AllocationUnit);
    const units = payload_units + 1;
    const storage = backingAllocator().alloc(AllocationUnit, units) catch return null;
    const header: *Header = @ptrCast(&storage[0]);
    header.* = .{ .units = units, .requested = size };
    return @ptrFromInt(@intFromPtr(storage.ptr) + @sizeOf(AllocationUnit));
}

pub export fn html2realpdf_hb_calloc(count: usize, size: usize) ?*anyopaque {
    const total = std.math.mul(usize, count, size) catch return null;
    const result = html2realpdf_hb_malloc(total) orelse return null;
    const bytes: [*]u8 = @ptrCast(result);
    @memset(bytes[0..total], 0);
    return result;
}

pub export fn html2realpdf_hb_free(optional_ptr: ?*anyopaque) void {
    const ptr = optional_ptr orelse return;
    const header = headerFromData(ptr);
    const storage: [*]AllocationUnit = @ptrCast(@alignCast(header));
    backingAllocator().free(storage[0..header.units]);
}

pub export fn html2realpdf_hb_realloc(optional_ptr: ?*anyopaque, size: usize) ?*anyopaque {
    const ptr = optional_ptr orelse return html2realpdf_hb_malloc(size);
    if (size == 0) {
        html2realpdf_hb_free(ptr);
        return null;
    }
    const old_size = headerFromData(ptr).requested;
    const replacement = html2realpdf_hb_malloc(size) orelse return null;
    const old_bytes: [*]const u8 = @ptrCast(ptr);
    const new_bytes: [*]u8 = @ptrCast(replacement);
    @memcpy(new_bytes[0..@min(old_size, size)], old_bytes[0..@min(old_size, size)]);
    html2realpdf_hb_free(ptr);
    return replacement;
}

export fn strlen(value: [*]const u8) usize {
    var length: usize = 0;
    while (value[length] != 0) length += 1;
    return length;
}

export fn strcmp(left: [*]const u8, right: [*]const u8) c_int {
    var index: usize = 0;
    while (left[index] != 0 and left[index] == right[index]) index += 1;
    return @as(c_int, left[index]) - @as(c_int, right[index]);
}

export fn strncmp(left: [*]const u8, right: [*]const u8, length: usize) c_int {
    var index: usize = 0;
    while (index < length and left[index] != 0 and left[index] == right[index]) index += 1;
    if (index == length) return 0;
    return @as(c_int, left[index]) - @as(c_int, right[index]);
}

export fn strchr(value: [*]const u8, needle: c_int) ?[*]const u8 {
    const byte: u8 = @truncate(@as(c_uint, @bitCast(needle)));
    var index: usize = 0;
    while (true) : (index += 1) {
        if (value[index] == byte) return value + index;
        if (value[index] == 0) return null;
    }
}

export fn strstr(haystack: [*]const u8, needle: [*]const u8) ?[*]const u8 {
    const needle_length = strlen(needle);
    if (needle_length == 0) return haystack;
    var index: usize = 0;
    while (haystack[index] != 0) : (index += 1) {
        if (strncmp(haystack + index, needle, needle_length) == 0) return haystack + index;
    }
    return null;
}

export fn strncpy(destination: [*]u8, source: [*]const u8, length: usize) [*]u8 {
    var index: usize = 0;
    while (index < length and source[index] != 0) : (index += 1) destination[index] = source[index];
    while (index < length) : (index += 1) destination[index] = 0;
    return destination;
}

export fn wcslen(value: [*]const u32) usize {
    var length: usize = 0;
    while (value[length] != 0) length += 1;
    return length;
}

test "cluster mapping matches the pairwise definition for ligature and RTL runs" {
    const allocator = std.testing.allocator;
    // Ligature (two glyphs share cluster 0), a mark on cluster 3, and an
    // RTL-ordered run whose clusters decrease through the buffer.
    const runs = [_][]const u32{
        &.{ 0, 0, 3, 3, 5, 9 },
        &.{ 9, 7, 7, 4, 2, 0 },
        &.{ 0, 2, 2, 2, 6, 6 },
        &.{11},
    };
    for (runs) |clusters| {
        const text_len: u32 = 10;
        var infos: [8]GlyphInfo = undefined;
        var positions: [8]GlyphPosition = undefined;
        for (clusters, 0..) |cluster, index| {
            infos[index] = .{ .codepoint = @intCast(index + 1), .mask = 0, .cluster = cluster, .var1 = 0, .var2 = 0 };
            positions[index] = .{ .x_advance = @intCast(index * 10), .y_advance = 0, .x_offset = 0, .y_offset = 0, .variation = 0 };
        }
        const glyphs = try allocator.alloc(Glyph, clusters.len);
        defer allocator.free(glyphs);
        try mapClusters(allocator, infos[0..clusters.len], positions[0..clusters.len], text_len, glyphs);

        for (glyphs, 0..) |glyph, index| {
            const cluster_start = @min(infos[index].cluster, text_len);
            var cluster_end: u32 = text_len;
            for (infos[0..clusters.len]) |candidate| {
                if (candidate.cluster > cluster_start) cluster_end = @min(cluster_end, candidate.cluster);
            }
            var maps_cluster = true;
            for (infos[0..index]) |previous| {
                if (previous.cluster == cluster_start) maps_cluster = false;
            }
            try std.testing.expectEqual(cluster_start, glyph.cluster_start);
            try std.testing.expectEqual(@max(cluster_end, cluster_start), glyph.cluster_end);
            try std.testing.expectEqual(maps_cluster, glyph.maps_cluster);
            try std.testing.expectEqual(positions[index].x_advance, glyph.x_advance);
        }
    }
}
