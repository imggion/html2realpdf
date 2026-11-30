# File Tree

```text
.
├── AGENTS.md
├── README.md
├── LICENSE.md                   project and consolidated third-party licenses
├── Makefile
├── build.zig
├── build.zig.zon
├── .github/
│   ├── scripts/                 release-tag validation and tests
│   └── workflows/               test-only CI plus manual npm artifact/publish steps
├── assets/                       third-party source support directories
├── bindings/js/
│   ├── package.json
│   ├── README.md
│   ├── scripts/                 build/clean helpers
│   ├── skills/html2realpdf/     skill shipped in the npm tarball
│   ├── src/                     typed API, Worker, snapshot, preview, compatibility, Node entry
│   └── test/                    Node package, Node entry, and WASM ABI tests (fixtures/)
├── skills/html2realpdf/         repository copy of the model-facing package skill
├── scripts/fetch_fonts.sh       pinned, checksum-verified Noto fetch
├── src/
│   ├── assets/fonts/            Latin, Arabic, and Hebrew Noto Sans TTF faces
│   ├── html.zig                 tokenizer
│   ├── dom.zig                  flat tolerant DOM
│   ├── css.zig                  parser, selectors, cascade
│   ├── css/                     syntax, selectors, values, computed, cascade, support inventory
│   ├── box.zig                  styles and flat Box Tree
│   ├── geometry.zig             points, rectangles, colors, units
│   ├── font.zig                 TTF metrics, registry, subsetting
│   ├── bidi.zig                 SheenBidi UAX #9 bridge
│   ├── line_break.zig           libunibreak UAX #14 bridge
│   ├── unicode_case.zig         Unicode 17 full and language-sensitive case mapping
│   ├── unicode_case_data.zig    generated pinned Unicode case/property tables
│   ├── harfbuzz.zig/.cc         native/WASM shaping bridge and amalgamation wrapper
│   ├── harfbuzz_test.zig        linked OpenType shaping gate
│   ├── layout.zig               block/inline/table layout
│   ├── layout/                  formatting contexts, intrinsic sizing, fragmentation boundary
│   │   ├── page_geometry.zig    page boxes, selector cascade, and named-page sequences
│   ├── pagination.zig           page geometry and fragmentation
│   ├── paged_media.zig          @page margin-box counters and text commands
│   ├── display_list.zig         paint command boundary
│   ├── paint/                   command types, backgrounds, borders, effects, stacking boundary
│   ├── image.zig                JPEG/PNG and Flate helpers, RGBA PNG decoding for raster
│   ├── raster.zig               display-list rasterizer (clips, layers, paints, text, images)
│   ├── raster/                  path/stroke flattening, area coverage, glyf outlines, SVG paint
│   ├── encode/jpeg.zig          baseline JFIF encoder with libjpeg quality scaling
│   ├── svg.zig                  validated SVG shape/path vector lowering
│   ├── inline_svg.zig           inline <svg> in HTML strings: cascade capture, sizing, serialization
│   ├── resources.zig            external resource references with byte ranges (Node resolver input)
│   ├── pdf.zig                  PDF 1.7 writer and associated files
│   ├── pdfa.zig                 PDF/A-3u policy, XMP and pinned ICC profile
│   ├── pdfa_integration.zig     native linked archival fixture
│   ├── render.zig               pipeline orchestration
│   ├── wpt_subset_test.zig      pinned renderer-native WPT adaptations
│   ├── robustness_test.zig      fuzz, OOM, and large-document gates
│   ├── wasm.zig                 ABI v3 (PDF and image result handles)
│   ├── root.zig                 public Zig exports
│   └── main.zig                 native executable
└── tests/
    ├── pdfa/                    veraPDF gate, extraction/visual QA and benchmark
    ├── benchmark/               shared benchmark helpers and 30-page stress report
    ├── baselines/               versioned PDFs, Poppler PNGs, metrics, digest verifier
    ├── render_pdf_fixture.mjs    Poppler/visual QA fixture generator
    ├── react/                    real React-ref integration app and Vite toolchain
    ├── wpt/                      upstream revision and selected-case provenance
    └── web/                      browser harness, complex fixtures, snapshots, Playwright E2E
```

Generated `zig-out/`, `.zig-cache/`, `bindings/js/dist/`, `node_modules/`, and
`tmp/` content must not be edited directly.
