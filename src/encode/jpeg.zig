//! Baseline sequential JFIF/JPEG encoder.
//!
//! Uses the ITU-T T.81 Annex K quantization and Huffman tables, libjpeg's
//! quality scaling (the convention behind `canvas.toBlob(..., q)`), a float
//! AAN forward DCT, and YCbCr with 4:2:0 or 4:4:4 chroma sampling. All math
//! is plain IEEE f32 without fused operations, so output bytes are identical
//! across native and WebAssembly builds.

const std = @import("std");

pub const ChromaSubsampling = enum { @"4:2:0", @"4:4:4" };

pub const Options = struct {
    /// libjpeg-style quality from 1 (smallest) to 100 (all-one tables).
    quality: u8 = 80,
    subsampling: ChromaSubsampling = .@"4:2:0",
    /// JFIF pixel density written into APP0; 96 dpi means CSS pixel scale 1.
    density_dpi: u16 = 96,
};

pub const Error = error{ InvalidJpegQuality, InvalidJpegDimensions };

/// Largest dimension representable in a baseline SOF0 header.
pub const max_dimension = 65_535;

/// Annex K.1 luminance quantization table in natural (row-major) order.
pub const base_luminance = [64]u8{
    16, 11, 10, 16, 24,  40,  51,  61,
    12, 12, 14, 19, 26,  58,  60,  55,
    14, 13, 16, 24, 40,  57,  69,  56,
    14, 17, 22, 29, 51,  87,  80,  62,
    18, 22, 37, 56, 68,  109, 103, 77,
    24, 35, 55, 64, 81,  104, 113, 92,
    49, 64, 78, 87, 103, 121, 120, 101,
    72, 92, 95, 98, 112, 100, 103, 99,
};

/// Annex K.2 chrominance quantization table in natural order.
pub const base_chrominance = [64]u8{
    17, 18, 24, 47, 99, 99, 99, 99,
    18, 21, 26, 66, 99, 99, 99, 99,
    24, 26, 56, 99, 99, 99, 99, 99,
    47, 66, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
};

/// Natural-order index of each zigzag position.
pub const zigzag = [64]u8{
    0,  1,  8,  16, 9,  2,  3,  10,
    17, 24, 32, 25, 18, 11, 4,  5,
    12, 19, 26, 33, 40, 48, 41, 34,
    27, 20, 13, 6,  7,  14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36,
    29, 22, 15, 23, 30, 37, 44, 51,
    58, 59, 52, 45, 38, 31, 39, 46,
    53, 60, 61, 54, 47, 55, 62, 63,
};

const dc_luminance_bits = [16]u8{ 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0 };
const dc_luminance_values = [_]u8{ 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 };
const dc_chrominance_bits = [16]u8{ 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0 };
const dc_chrominance_values = [_]u8{ 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 };
const ac_luminance_bits = [16]u8{ 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d };
const ac_luminance_values = [_]u8{
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
    0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
    0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
    0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
    0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
};
const ac_chrominance_bits = [16]u8{ 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77 };
const ac_chrominance_values = [_]u8{
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
    0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
    0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
    0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
    0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
    0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
    0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
    0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
};

comptime {
    std.debug.assert(sum(dc_luminance_bits) == dc_luminance_values.len);
    std.debug.assert(sum(dc_chrominance_bits) == dc_chrominance_values.len);
    std.debug.assert(sum(ac_luminance_bits) == ac_luminance_values.len);
    std.debug.assert(sum(ac_chrominance_bits) == ac_chrominance_values.len);
}

fn sum(bits: [16]u8) usize {
    var total: usize = 0;
    for (bits) |count| total += count;
    return total;
}

/// AAN scale factors folded into the quantizer divisors.
const aan_scale = [8]f32{ 1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.541196100, 0.275899379 };

/// Scales an Annex K table exactly like libjpeg `jpeg_quality_scaling` plus
/// `jpeg_add_quant_table` with baseline clamping to 1...255.
pub fn scaledTable(base: [64]u8, quality: u8) [64]u8 {
    const q: u32 = std.math.clamp(quality, 1, 100);
    const scale: u32 = if (q < 50) 5000 / q else 200 - 2 * q;
    var table: [64]u8 = undefined;
    for (base, &table) |value, *output| {
        const scaled = (@as(u32, value) * scale + 50) / 100;
        output.* = @intCast(std.math.clamp(scaled, 1, 255));
    }
    return table;
}

const HuffmanTable = struct {
    codes: [256]u16 = @splat(0),
    sizes: [256]u8 = @splat(0),

    fn build(bits: [16]u8, values: []const u8) HuffmanTable {
        var table = HuffmanTable{};
        var code: u16 = 0;
        var index: usize = 0;
        for (bits, 1..) |count, length| {
            for (0..count) |_| {
                table.codes[values[index]] = code;
                table.sizes[values[index]] = @intCast(length);
                code += 1;
                index += 1;
            }
            code <<= 1;
        }
        return table;
    }
};

const BitWriter = struct {
    output: *std.ArrayList(u8),
    allocator: std.mem.Allocator,
    buffer: u32 = 0,
    count: u5 = 0,

    fn write(self: *BitWriter, value: u32, length: u8) !void {
        var remaining = length;
        while (remaining > 0) {
            remaining -= 1;
            const bit: u32 = (value >> @intCast(remaining)) & 1;
            self.buffer = (self.buffer << 1) | bit;
            self.count += 1;
            if (self.count == 8) {
                const byte: u8 = @intCast(self.buffer & 0xFF);
                try self.output.append(self.allocator, byte);
                if (byte == 0xFF) try self.output.append(self.allocator, 0x00);
                self.buffer = 0;
                self.count = 0;
            }
        }
    }

    /// Pads the final byte with one-bits as required before a marker.
    fn flush(self: *BitWriter) !void {
        while (self.count != 0) try self.write(1, 1);
    }
};

const Tables = struct {
    luminance: [64]u8,
    chrominance: [64]u8,
    luminance_divisors: [64]f32,
    chrominance_divisors: [64]f32,
    dc_luminance: HuffmanTable,
    ac_luminance: HuffmanTable,
    dc_chrominance: HuffmanTable,
    ac_chrominance: HuffmanTable,

    fn init(quality: u8) Tables {
        const luminance = scaledTable(base_luminance, quality);
        const chrominance = scaledTable(base_chrominance, quality);
        var tables = Tables{
            .luminance = luminance,
            .chrominance = chrominance,
            .luminance_divisors = undefined,
            .chrominance_divisors = undefined,
            .dc_luminance = HuffmanTable.build(dc_luminance_bits, &dc_luminance_values),
            .ac_luminance = HuffmanTable.build(ac_luminance_bits, &ac_luminance_values),
            .dc_chrominance = HuffmanTable.build(dc_chrominance_bits, &dc_chrominance_values),
            .ac_chrominance = HuffmanTable.build(ac_chrominance_bits, &ac_chrominance_values),
        };
        for (0..8) |row| for (0..8) |column| {
            const index = row * 8 + column;
            const factor = aan_scale[row] * aan_scale[column] * 8;
            tables.luminance_divisors[index] = 1 / (@as(f32, @floatFromInt(luminance[index])) * factor);
            tables.chrominance_divisors[index] = 1 / (@as(f32, @floatFromInt(chrominance[index])) * factor);
        };
        return tables;
    }
};

/// Encodes tightly packed RGB8 pixels. The returned bytes are owned by
/// `allocator`.
pub fn encodeRgb(allocator: std.mem.Allocator, rgb: []const u8, width: usize, height: usize, options: Options) ![]u8 {
    if (options.quality < 1 or options.quality > 100) return Error.InvalidJpegQuality;
    if (width == 0 or height == 0 or width > max_dimension or height > max_dimension) return Error.InvalidJpegDimensions;
    if (rgb.len != width * height * 3) return Error.InvalidJpegDimensions;

    const tables = Tables.init(options.quality);
    var output: std.ArrayList(u8) = .empty;
    errdefer output.deinit(allocator);
    try output.ensureTotalCapacity(allocator, @max(width * height / 4, 1024));
    try writeHeaders(allocator, &output, &tables, width, height, options);

    var writer = BitWriter{ .output = &output, .allocator = allocator };
    var previous_dc = [3]i32{ 0, 0, 0 };
    const mcu_size: usize = if (options.subsampling == .@"4:2:0") 16 else 8;
    var luma: [64]f32 = undefined;
    var cb_block: [64]f32 = undefined;
    var cr_block: [64]f32 = undefined;

    var mcu_y: usize = 0;
    while (mcu_y < height) : (mcu_y += mcu_size) {
        var mcu_x: usize = 0;
        while (mcu_x < width) : (mcu_x += mcu_size) {
            if (options.subsampling == .@"4:4:4") {
                loadBlocks(rgb, width, height, mcu_x, mcu_y, &luma, &cb_block, &cr_block);
                try encodeBlock(&writer, &luma, &tables.luminance_divisors, &previous_dc[0], &tables.dc_luminance, &tables.ac_luminance);
                try encodeBlock(&writer, &cb_block, &tables.chrominance_divisors, &previous_dc[1], &tables.dc_chrominance, &tables.ac_chrominance);
                try encodeBlock(&writer, &cr_block, &tables.chrominance_divisors, &previous_dc[2], &tables.dc_chrominance, &tables.ac_chrominance);
                continue;
            }
            // Four luma blocks in raster order, then 2x2-averaged chroma.
            var cb_sum: [64]f32 = @splat(0);
            var cr_sum: [64]f32 = @splat(0);
            for ([_][2]usize{ .{ 0, 0 }, .{ 8, 0 }, .{ 0, 8 }, .{ 8, 8 } }) |offset| {
                loadBlocks(rgb, width, height, mcu_x + offset[0], mcu_y + offset[1], &luma, &cb_block, &cr_block);
                try encodeBlock(&writer, &luma, &tables.luminance_divisors, &previous_dc[0], &tables.dc_luminance, &tables.ac_luminance);
                for (0..8) |row| for (0..8) |column| {
                    const target = (offset[1] / 2 + row / 2) * 8 + offset[0] / 2 + column / 2;
                    cb_sum[target] += cb_block[row * 8 + column];
                    cr_sum[target] += cr_block[row * 8 + column];
                };
            }
            for (&cb_sum, &cr_sum) |*cb, *cr| {
                cb.* *= 0.25;
                cr.* *= 0.25;
            }
            try encodeBlock(&writer, &cb_sum, &tables.chrominance_divisors, &previous_dc[1], &tables.dc_chrominance, &tables.ac_chrominance);
            try encodeBlock(&writer, &cr_sum, &tables.chrominance_divisors, &previous_dc[2], &tables.dc_chrominance, &tables.ac_chrominance);
        }
    }
    try writer.flush();
    try output.appendSlice(allocator, &.{ 0xFF, 0xD9 });
    return output.toOwnedSlice(allocator);
}

/// Loads one 8x8 block with edge replication and converts it to level-
/// shifted JFIF YCbCr.
fn loadBlocks(rgb: []const u8, width: usize, height: usize, x0: usize, y0: usize, luma: *[64]f32, cb: *[64]f32, cr: *[64]f32) void {
    for (0..8) |row| {
        const y = @min(y0 + row, height - 1);
        for (0..8) |column| {
            const x = @min(x0 + column, width - 1);
            const pixel = rgb[(y * width + x) * 3 ..][0..3];
            const r: f32 = @floatFromInt(pixel[0]);
            const g: f32 = @floatFromInt(pixel[1]);
            const b: f32 = @floatFromInt(pixel[2]);
            const index = row * 8 + column;
            luma[index] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
            cb[index] = -0.168736 * r - 0.331264 * g + 0.5 * b;
            cr[index] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
    }
}

fn encodeBlock(
    writer: *BitWriter,
    block: *[64]f32,
    divisors: *const [64]f32,
    previous_dc: *i32,
    dc_table: *const HuffmanTable,
    ac_table: *const HuffmanTable,
) !void {
    forwardDct(block);
    var coefficients: [64]i32 = undefined;
    for (zigzag, 0..) |natural, position| {
        coefficients[position] = @intFromFloat(@round(block[natural] * divisors[natural]));
    }

    const difference = coefficients[0] - previous_dc.*;
    previous_dc.* = coefficients[0];
    const dc_size = magnitudeBits(difference);
    try writer.write(dc_table.codes[dc_size], dc_table.sizes[dc_size]);
    if (dc_size > 0) try writer.write(magnitudeValue(difference, dc_size), dc_size);

    var run: u8 = 0;
    for (coefficients[1..]) |value| {
        if (value == 0) {
            run += 1;
            continue;
        }
        while (run > 15) {
            try writer.write(ac_table.codes[0xF0], ac_table.sizes[0xF0]);
            run -= 16;
        }
        const size = magnitudeBits(value);
        const symbol = (run << 4) | size;
        try writer.write(ac_table.codes[symbol], ac_table.sizes[symbol]);
        try writer.write(magnitudeValue(value, size), size);
        run = 0;
    }
    if (run > 0) try writer.write(ac_table.codes[0x00], ac_table.sizes[0x00]);
}

fn magnitudeBits(value: i32) u8 {
    var magnitude: u32 = @abs(value);
    var bits: u8 = 0;
    while (magnitude != 0) : (magnitude >>= 1) bits += 1;
    return bits;
}

fn magnitudeValue(value: i32, size: u8) u32 {
    if (value >= 0) return @intCast(value);
    const mask = (@as(u32, 1) << @intCast(size)) - 1;
    return @as(u32, @bitCast(value - 1)) & mask;
}

/// Float AAN forward DCT (libjpeg `jfdctflt`), unscaled by the AAN factors
/// that `Tables.init` folds into the quantizer divisors.
fn forwardDct(data: *[64]f32) void {
    for (0..8) |row| dctPass(data, row * 8, 1);
    for (0..8) |column| dctPass(data, column, 8);
}

fn dctPass(data: *[64]f32, start: usize, stride: usize) void {
    const d = [8]f32{
        data[start],
        data[start + stride],
        data[start + 2 * stride],
        data[start + 3 * stride],
        data[start + 4 * stride],
        data[start + 5 * stride],
        data[start + 6 * stride],
        data[start + 7 * stride],
    };
    const tmp0 = d[0] + d[7];
    const tmp7 = d[0] - d[7];
    const tmp1 = d[1] + d[6];
    const tmp6 = d[1] - d[6];
    const tmp2 = d[2] + d[5];
    const tmp5 = d[2] - d[5];
    const tmp3 = d[3] + d[4];
    const tmp4 = d[3] - d[4];

    var tmp10 = tmp0 + tmp3;
    const tmp13 = tmp0 - tmp3;
    var tmp11 = tmp1 + tmp2;
    var tmp12 = tmp1 - tmp2;
    data[start] = tmp10 + tmp11;
    data[start + 4 * stride] = tmp10 - tmp11;
    const z1 = (tmp12 + tmp13) * 0.707106781;
    data[start + 2 * stride] = tmp13 + z1;
    data[start + 6 * stride] = tmp13 - z1;

    tmp10 = tmp4 + tmp5;
    tmp11 = tmp5 + tmp6;
    tmp12 = tmp6 + tmp7;
    const z5 = (tmp10 - tmp12) * 0.382683433;
    const z2 = 0.541196100 * tmp10 + z5;
    const z4 = 1.306562965 * tmp12 + z5;
    const z3 = tmp11 * 0.707106781;
    const z11 = tmp7 + z3;
    const z13 = tmp7 - z3;
    data[start + 5 * stride] = z13 + z2;
    data[start + 3 * stride] = z13 - z2;
    data[start + stride] = z11 + z4;
    data[start + 7 * stride] = z11 - z4;
}

fn writeHeaders(allocator: std.mem.Allocator, output: *std.ArrayList(u8), tables: *const Tables, width: usize, height: usize, options: Options) !void {
    try output.appendSlice(allocator, &.{ 0xFF, 0xD8 });

    // APP0 JFIF 1.01 with dots-per-inch density.
    try output.appendSlice(allocator, &.{ 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01, 0x01, 0x01 });
    try appendU16(allocator, output, options.density_dpi);
    try appendU16(allocator, output, options.density_dpi);
    try output.appendSlice(allocator, &.{ 0x00, 0x00 });

    // DQT: both tables in zigzag order, 8-bit precision.
    try output.appendSlice(allocator, &.{ 0xFF, 0xDB, 0x00, 0x84, 0x00 });
    for (zigzag) |natural| try output.append(allocator, tables.luminance[natural]);
    try output.append(allocator, 0x01);
    for (zigzag) |natural| try output.append(allocator, tables.chrominance[natural]);

    // SOF0 baseline, three components.
    try output.appendSlice(allocator, &.{ 0xFF, 0xC0, 0x00, 0x11, 0x08 });
    try appendU16(allocator, output, @intCast(height));
    try appendU16(allocator, output, @intCast(width));
    const luma_sampling: u8 = if (options.subsampling == .@"4:2:0") 0x22 else 0x11;
    try output.appendSlice(allocator, &.{ 0x03, 0x01, luma_sampling, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01 });

    // DHT: the four Annex K tables.
    const dht_length = 2 + 4 * 17 + dc_luminance_values.len + ac_luminance_values.len + dc_chrominance_values.len + ac_chrominance_values.len;
    try output.appendSlice(allocator, &.{ 0xFF, 0xC4 });
    try appendU16(allocator, output, @intCast(dht_length));
    try appendHuffman(allocator, output, 0x00, dc_luminance_bits, &dc_luminance_values);
    try appendHuffman(allocator, output, 0x10, ac_luminance_bits, &ac_luminance_values);
    try appendHuffman(allocator, output, 0x01, dc_chrominance_bits, &dc_chrominance_values);
    try appendHuffman(allocator, output, 0x11, ac_chrominance_bits, &ac_chrominance_values);

    // SOS: one interleaved scan over all components.
    try output.appendSlice(allocator, &.{ 0xFF, 0xDA, 0x00, 0x0C, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3F, 0x00 });
}

fn appendHuffman(allocator: std.mem.Allocator, output: *std.ArrayList(u8), class_id: u8, bits: [16]u8, values: []const u8) !void {
    try output.append(allocator, class_id);
    try output.appendSlice(allocator, &bits);
    try output.appendSlice(allocator, values);
}

fn appendU16(allocator: std.mem.Allocator, output: *std.ArrayList(u8), value: u16) !void {
    try output.appendSlice(allocator, &.{ @intCast(value >> 8), @intCast(value & 0xFF) });
}

/// Returns the zigzag-ordered table with `table_id` from a JPEG DQT segment,
/// used by tests and diagnostics to verify the written quantizers.
pub fn readQuantizationTable(bytes: []const u8, table_id: u8) ?[64]u8 {
    var index: usize = 2;
    while (index + 4 <= bytes.len) {
        if (bytes[index] != 0xFF) return null;
        const marker = bytes[index + 1];
        const length = (@as(usize, bytes[index + 2]) << 8) | bytes[index + 3];
        if (marker == 0xDA) return null;
        if (marker == 0xDB) {
            var offset = index + 4;
            const end = index + 2 + length;
            while (offset + 65 <= end) : (offset += 65) {
                if (bytes[offset] & 0x0F == table_id and bytes[offset] >> 4 == 0) {
                    var table: [64]u8 = undefined;
                    @memcpy(&table, bytes[offset + 1 ..][0..64]);
                    return table;
                }
            }
        }
        index += 2 + length;
    }
    return null;
}

fn gradientImage(allocator: std.mem.Allocator, width: usize, height: usize) ![]u8 {
    const rgb = try allocator.alloc(u8, width * height * 3);
    for (0..height) |y| for (0..width) |x| {
        const pixel = rgb[(y * width + x) * 3 ..][0..3];
        pixel[0] = @intCast((x * 255) / @max(width - 1, 1));
        pixel[1] = @intCast((y * 255) / @max(height - 1, 1));
        pixel[2] = if ((x / 4 + y / 4) % 2 == 0) 40 else 220;
    };
    return rgb;
}

test "quality scaling matches libjpeg and Annex K at 50" {
    try std.testing.expectEqualSlices(u8, &base_luminance, &scaledTable(base_luminance, 50));
    const max_quality = scaledTable(base_luminance, 100);
    for (max_quality) |value| try std.testing.expectEqual(@as(u8, 1), value);
    // libjpeg: q=80 -> scale 40 -> (16 * 40 + 50) / 100 = 6.
    try std.testing.expectEqual(@as(u8, 6), scaledTable(base_luminance, 80)[0]);
    // q=1 -> scale 5000 -> clamped to 255 for baseline.
    try std.testing.expectEqual(@as(u8, 255), scaledTable(base_chrominance, 1)[63]);
}

test "encode a baseline JFIF stream with the requested tables" {
    const allocator = std.testing.allocator;
    const rgb = try gradientImage(allocator, 37, 21);
    defer allocator.free(rgb);
    const bytes = try encodeRgb(allocator, rgb, 37, 21, .{ .quality = 50 });
    defer allocator.free(bytes);
    try std.testing.expect(std.mem.startsWith(u8, bytes, &.{ 0xFF, 0xD8, 0xFF, 0xE0 }));
    try std.testing.expect(std.mem.endsWith(u8, bytes, &.{ 0xFF, 0xD9 }));
    try std.testing.expect(std.mem.indexOf(u8, bytes, "JFIF") != null);
    const table = readQuantizationTable(bytes, 0).?;
    for (zigzag, 0..) |natural, position| try std.testing.expectEqual(base_luminance[natural], table[position]);
}

test "higher quality produces monotonically larger files" {
    const allocator = std.testing.allocator;
    const rgb = try gradientImage(allocator, 64, 48);
    defer allocator.free(rgb);
    var previous: usize = 0;
    for ([_]u8{ 10, 50, 80, 100 }) |quality| {
        const bytes = try encodeRgb(allocator, rgb, 64, 48, .{ .quality = quality });
        defer allocator.free(bytes);
        try std.testing.expect(bytes.len > previous);
        previous = bytes.len;
    }
}

test "reject out-of-range quality and dimensions" {
    const allocator = std.testing.allocator;
    const rgb = [_]u8{ 0, 0, 0 };
    try std.testing.expectError(Error.InvalidJpegQuality, encodeRgb(allocator, &rgb, 1, 1, .{ .quality = 0 }));
    try std.testing.expectError(Error.InvalidJpegQuality, encodeRgb(allocator, &rgb, 1, 1, .{ .quality = 101 }));
    try std.testing.expectError(Error.InvalidJpegDimensions, encodeRgb(allocator, &rgb, 2, 1, .{}));
}

test "encoding is deterministic" {
    const allocator = std.testing.allocator;
    const rgb = try gradientImage(allocator, 33, 17);
    defer allocator.free(rgb);
    for ([_]ChromaSubsampling{ .@"4:2:0", .@"4:4:4" }) |subsampling| {
        const first = try encodeRgb(allocator, rgb, 33, 17, .{ .subsampling = subsampling });
        defer allocator.free(first);
        const second = try encodeRgb(allocator, rgb, 33, 17, .{ .subsampling = subsampling });
        defer allocator.free(second);
        try std.testing.expectEqualSlices(u8, first, second);
    }
}
