//! Stable stacking-context ordering for paged fragments.
//!
//! Layout assigns a tree-derived `paint_order` that keeps each positioned or
//! opacity context atomic while sorting negative, normal-flow, auto/zero, and
//! positive layers. Pagination replicas retain the same order key.

const std = @import("std");
const pagination = @import("../pagination.zig");

pub const supports_stacking_contexts = true;

/// Returns indices into `source` in paint order. Sorting indices keeps the
/// large fragment values in place; the index tie-break keeps the order
/// stable and identical to sorting the fragments themselves.
pub fn orderedFragments(allocator: std.mem.Allocator, source: []const pagination.PagedFragment) ![]usize {
    const order = try allocator.alloc(usize, source.len);
    for (order, 0..) |*entry, index| entry.* = index;
    std.mem.sort(usize, order, source, lessThan);
    return order;
}

fn lessThan(source: []const pagination.PagedFragment, a_index: usize, b_index: usize) bool {
    const a = &source[a_index];
    const b = &source[b_index];
    if (a.page_index != b.page_index) return a.page_index < b.page_index;
    if (a.fragment.paint_order != b.fragment.paint_order) return a.fragment.paint_order < b.fragment.paint_order;
    return a_index < b_index;
}
