//! Shared flat fragment and layout option types.

const std = @import("std");
const box = @import("../box.zig");
const font = @import("../font.zig");
const page_geometry = @import("page_geometry.zig");
const geometry = @import("../geometry.zig");

pub const FragmentId = usize;

/// Physical insets from the current page area's inline edges. Auto-width
/// initial-containing-block descendants retain these so each page fragment can
/// resolve its border box against that page's own inline size.
pub const FragmentainerInlineInsets = struct {
    left: f32 = 0,
    right: f32 = 0,
};

pub const FragmentKind = enum {
    box,
    text,
    replaced,
};

pub const BorderPaint = struct {
    top_style: box.BorderStyle = .solid,
    right_style: box.BorderStyle = .solid,
    bottom_style: box.BorderStyle = .solid,
    left_style: box.BorderStyle = .solid,
    top_color: geometry.Color = geometry.Color.black,
    right_color: geometry.Color = geometry.Color.black,
    bottom_color: geometry.Color = geometry.Color.black,
    left_color: geometry.Color = geometry.Color.black,
};

pub const ClipPath = struct {
    owner_box: box.BoxId = 0,
    rect: geometry.Rect = .{},
    radii: ?box.ResolvedBorderRadii = null,
    transform: geometry.AffineTransform = .identity,
};

/// Ancestor clip paths of a fragment, outermost first.
///
/// Fragments are copied through layout, pagination, and the display list,
/// so the paths are immutable storage shared by those copies instead of an
/// inline array in every fragment and command. Every change builds a new
/// stack in the caller's allocator (`LayoutDocument`/`PagedDocument` side
/// storage); unclipped fragments keep the empty stack and allocate nothing.
pub const ClipPathStack = struct {
    /// Deeper ancestors are dropped, as with the former fixed array.
    pub const capacity = 8;

    items: []const ClipPath = &.{},

    pub fn slice(self: ClipPathStack) []const ClipPath {
        return self.items;
    }

    pub fn appended(self: ClipPathStack, allocator: std.mem.Allocator, path: ClipPath) !ClipPathStack {
        if (self.items.len >= capacity) return self;
        const items = try allocator.alloc(ClipPath, self.items.len + 1);
        @memcpy(items[0..self.items.len], self.items);
        items[self.items.len] = path;
        return .{ .items = items };
    }

    pub fn shifted(self: ClipPathStack, allocator: std.mem.Allocator, dx: f32, dy: f32) !ClipPathStack {
        if (self.items.len == 0) return self;
        const items = try allocator.dupe(ClipPath, self.items);
        for (items) |*path| {
            path.rect.x += dx;
            path.rect.y += dy;
        }
        return .{ .items = items };
    }
};

pub const Fragment = struct {
    kind: FragmentKind,
    source_box: box.BoxId,
    rect: geometry.Rect,
    clip_rect: ?geometry.Rect = null,
    clip_radii: ?box.ResolvedBorderRadii = null,
    clip_transform: geometry.AffineTransform = .identity,
    clip_paths: ClipPathStack = .{},
    line_id: ?usize = null,
    inline_container_line_id: ?usize = null,
    inline_atomic_container: ?box.BoxId = null,
    inline_atomic_root: bool = false,
    inline_baseline_offset: ?f32 = null,
    inline_margin_top: f32 = 0,
    inline_margin_bottom: f32 = 0,
    text: ?[]const u8 = null,
    shaped: ?font.ShapedRun = null,
    leading_space: bool = false,
    collapsible_space: bool = false,
    bidi_level: u8 = 0,
    font_size: f32 = 16,
    font_family: []const u8 = "Noto Sans",
    letter_spacing: f32 = 0,
    word_spacing: f32 = 0,
    vertical_align: box.VerticalAlign = .baseline,
    font_weight: box.FontWeight = .normal,
    font_style: box.FontStyle = .normal,
    color: geometry.Color = geometry.Color.black,
    text_decoration: box.TextDecoration = .none,
    text_decoration_style: box.TextDecorationStyle = .solid,
    text_decoration_color: ?geometry.Color = null,
    text_decoration_thickness: ?f32 = null,
    background: ?geometry.Color = null,
    background_image: []const u8 = "none",
    background_position: []const u8 = "0% 0%",
    background_size: []const u8 = "auto",
    background_repeat: []const u8 = "repeat",
    box_shadow: []const u8 = "none",
    text_shadow: []const u8 = "none",
    border: box.EdgeSizes = .{},
    border_paint: BorderPaint = .{},
    border_radius: f32 = 0,
    border_radii: box.BorderRadii = .{},
    box_decoration_break: box.BoxDecorationBreak = .slice,
    legacy_fragment_borders: bool = false,
    page_break_before: box.PageBreak = .auto,
    page_break_after: box.PageBreak = .auto,
    page_break_inside: box.PageBreak = .auto,
    fragmentainer_inline_insets: ?FragmentainerInlineInsets = null,
    fixed: bool = false,
    positioned_group: ?box.BoxId = null,
    z_index: ?i32 = null,
    opacity: f32 = 1,
    /// Points into the layout's per-box table (or the shared empty path).
    opacity_groups: *const box.OpacityGroupPath = &box.OpacityGroupPath.none,
    transform: geometry.AffineTransform = .identity,
    paint_order: usize = 0,
    link_url: ?[]const u8 = null,
    image_source: ?[]const u8 = null,
    image_content_rect: ?geometry.Rect = null,
    intrinsic_width: ?f32 = null,
    intrinsic_height: ?f32 = null,
    object_fit: box.ObjectFit = .fill,
    object_position: box.ObjectPosition = .{},
    table_id: ?box.BoxId = null,
    is_table_header: bool = false,
    is_table_footer: bool = false,

    pub fn appendClipPath(
        self: *@This(),
        allocator: std.mem.Allocator,
        owner_box: box.BoxId,
        rect: geometry.Rect,
        radii: ?box.ResolvedBorderRadii,
    ) !void {
        const had_paths = self.clip_paths.items.len > 0;
        self.clip_paths = try self.clip_paths.appended(allocator, .{
            .owner_box = owner_box,
            .rect = rect,
            .radii = radii,
        });
        self.clip_rect = if (self.clip_rect) |existing|
            existing.intersection(rect) orelse geometry.Rect{ .x = rect.x, .y = rect.y }
        else
            rect;
        self.clip_radii = if (had_paths) null else radii;
    }
};

pub const LayoutDocument = struct {
    fragments: std.ArrayList(Fragment),
    page_names: std.ArrayList([]const u8) = .empty,
    blank_pages: std.ArrayList(bool) = .empty,
    content_width: f32,
    content_height: f32,
    /// Owns fragment clip-path stacks and opacity-group paths. Pagination
    /// and display lists borrow it, so they must not outlive this document.
    side_storage: ?*SideStorage = null,

    pub fn deinit(self: *LayoutDocument, allocator: std.mem.Allocator) void {
        self.fragments.deinit(allocator);
        self.page_names.deinit(allocator);
        self.blank_pages.deinit(allocator);
        if (self.side_storage) |storage| storage.destroy();
    }
};

/// Arena for small values that fragment copies share by reference. Heap
/// allocated so documents can be moved while allocators point into it.
pub const SideStorage = struct {
    arena: std.heap.ArenaAllocator,

    pub fn create(parent: std.mem.Allocator) !*SideStorage {
        const storage = try parent.create(SideStorage);
        storage.* = .{ .arena = .init(parent) };
        return storage;
    }

    pub fn allocator(self: *SideStorage) std.mem.Allocator {
        return self.arena.allocator();
    }

    pub fn destroy(self: *SideStorage) void {
        const parent = self.arena.child_allocator;
        self.arena.deinit();
        parent.destroy(self);
    }
};

pub const Options = struct {
    content_width: f32,
    page_height: ?f32 = null,
    font_registry: ?*const font.Registry = null,
    shaping_mode: font.ShapingMode = .identity,
    atomic_inline_baselines: bool = false,
    web_sizing: bool = false,
    page_spec: ?page_geometry.PageSpec = null,
    page_rules: []const page_geometry.PageRule = &.{},
};

pub fn borderPaint(style: box.Style) BorderPaint {
    return .{
        .top_style = style.border_top_style,
        .right_style = style.border_right_style,
        .bottom_style = style.border_bottom_style,
        .left_style = style.border_left_style,
        .top_color = geometry.parseColor(style.border_top_color) orelse geometry.Color.black,
        .right_color = geometry.parseColor(style.border_right_color) orelse geometry.Color.black,
        .bottom_color = geometry.parseColor(style.border_bottom_color) orelse geometry.Color.black,
        .left_color = geometry.parseColor(style.border_left_color) orelse geometry.Color.black,
    };
}
