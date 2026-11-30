const std = @import("std");
const harfbuzz = @import("harfbuzz.zig");

test "HarfBuzz shapes OpenType ligatures into positioned UTF-8 clusters" {
    const allocator = std.testing.allocator;
    const text = "office";
    const shaped = try harfbuzz.shape(
        allocator,
        @embedFile("assets/fonts/NotoSans-Regular.ttf"),
        1000,
        text,
        .ltr,
    );
    defer allocator.free(shaped.glyphs);

    try std.testing.expect(shaped.glyphs.len < text.len);
    var found_ligature_cluster = false;
    for (shaped.glyphs) |glyph| {
        try std.testing.expect(glyph.cluster_end <= text.len);
        if (glyph.cluster_end - glyph.cluster_start > 1) found_ligature_cluster = true;
    }
    try std.testing.expect(found_ligature_cluster);
}

test "HarfBuzz shapes built-in Arabic and Hebrew fallbacks right-to-left" {
    const allocator = std.testing.allocator;
    const samples = .{
        .{ @embedFile("assets/fonts/NotoSansArabic-Regular.ttf"), "مرحبا" },
        .{ @embedFile("assets/fonts/NotoSansHebrew-Regular.ttf"), "שלום" },
    };
    inline for (samples) |sample| {
        const shaped = try harfbuzz.shape(allocator, sample[0], 1000, sample[1], .rtl);
        defer allocator.free(shaped.glyphs);
        try std.testing.expect(shaped.glyphs.len > 0);
        for (shaped.glyphs) |glyph| try std.testing.expect(glyph.glyph_id != 0);
        try std.testing.expect(shaped.glyphs[0].cluster_start > shaped.glyphs[shaped.glyphs.len - 1].cluster_start);
    }
}

test "render-scoped face cache shapes exactly like fresh faces" {
    const allocator = std.testing.allocator;
    const latin = @embedFile("assets/fonts/NotoSans-Regular.ttf");
    const arabic = @embedFile("assets/fonts/NotoSansArabic-Regular.ttf");
    const samples = .{
        .{ latin, "office affinity AVATAR", harfbuzz.Direction.ltr },
        .{ arabic, "مرحبا بالعالم", harfbuzz.Direction.rtl },
    };

    // Without a scope every call creates and destroys its own face.
    var fresh: [2]harfbuzz.Run = undefined;
    inline for (samples, 0..) |sample, index| {
        fresh[index] = try harfbuzz.shape(allocator, sample[0], 1000, sample[1], sample[2]);
    }
    defer for (fresh) |run| allocator.free(run.glyphs);

    var cache: harfbuzz.FontCache = .{};
    harfbuzz.beginRenderScope(&cache);
    defer harfbuzz.endRenderScope(&cache);
    for (0..3) |_| {
        inline for (samples, 0..) |sample, index| {
            const cached = try harfbuzz.shape(allocator, sample[0], 1000, sample[1], sample[2]);
            defer allocator.free(cached.glyphs);
            try std.testing.expectEqualSlices(harfbuzz.Glyph, fresh[index].glyphs, cached.glyphs);
        }
    }
    try std.testing.expectEqual(@as(usize, 2), cache.len);
}
