/**
 * Browser snapshot boundary that converts live or inert HTML into deterministic,
 * self-contained renderer input.
 *
 * @packageDocumentation
 */

import { CanvasToSvgError, InvalidSourceError, ResourceLoadError, UnsupportedCssError, UnsupportedEnvironmentError } from "./errors.js";
import type { CanvasFallbackPolicy, CanvasToSvg, CssProfile, Diagnostic, FallbackPolicy, HtmlSource, LayoutContext, MediaType, ResourceResolver, UnsupportedCssPolicy, ViewportOptions } from "./types.js";
import type { NormalizedPage } from "./page.js";

/** Internal snapshot policy derived from public per-render options. */
export interface SnapshotOptions {
  baseUrl?: string | URL;
  resourcePolicy: "error" | "omit";
  resourceResolver?: ResourceResolver;
  strict?: boolean;
  cssProfile?: CssProfile;
  mediaType?: MediaType;
  layoutContext?: LayoutContext;
  viewport?: ViewportOptions;
  unsupportedCss?: UnsupportedCssPolicy;
  fallback?: FallbackPolicy;
  canvasToSvg?: CanvasToSvg;
  canvasFallback?: CanvasFallbackPolicy;
  includeShadowDom?: boolean;
  enableLinks?: boolean;
  /**
   * Prepares the snapshot for raster output: the root loses its outer
   * margin so the image starts at its border box, and JPEG resources become
   * PNG because the native raster backend decodes PNG only.
   */
  imageTarget?: boolean;
}

/** Self-contained HTML plus browser-derived paged-media state and diagnostics. */
export interface SnapshotResult {
  /** Sanitized HTML with browser state and resources materialized. */
  html: string;
  /** Non-fatal decisions made while producing the snapshot. */
  diagnostics: Diagnostic[];
  /** Default `@page` geometry, when resolved from the source. */
  page?: NormalizedPage;
  /** Default margin-box templates captured before native pagination. */
  pageMarginBoxes?: readonly SnapshotPageMarginBox[];
  /** Named and pseudo-page rules retained for page-aware native selection. */
  pageRules?: readonly SnapshotPageRule[];
}

/** Maps a cloned canvas back to the original canvas used by export adapters. */
interface CanvasMaterialization {
  source: HTMLCanvasElement;
  target: HTMLCanvasElement;
}

/** Browser-resolved `@page` selector, geometry, precedence, and margin content. */
export interface SnapshotPageRule {
  name?: string;
  first?: boolean;
  left?: boolean;
  right?: boolean;
  blank?: boolean;
  widthPoints?: number;
  heightPoints?: number;
  marginTopPoints?: number;
  marginRightPoints?: number;
  marginBottomPoints?: number;
  marginLeftPoints?: number;
  sizeImportant?: boolean;
  marginTopImportant?: boolean;
  marginRightImportant?: boolean;
  marginBottomImportant?: boolean;
  marginLeftImportant?: boolean;
  marginBoxes?: readonly SnapshotPageMarginBox[];
}

/** Stable ABI names for supported CSS paged-media margin slots. */
export type SnapshotPageMarginBoxName =
  | "top_left_corner" | "top_left" | "top_center" | "top_right" | "top_right_corner"
  | "right_top" | "right_middle" | "right_bottom"
  | "bottom_right_corner" | "bottom_right" | "bottom_center" | "bottom_left" | "bottom_left_corner"
  | "left_bottom" | "left_middle" | "left_top";

/** Generated margin-box text and the supported style subset sent to WASM. */
export interface SnapshotPageMarginBox {
  name: SnapshotPageMarginBoxName;
  content: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: "normal" | "bold";
  fontStyle: "normal" | "italic";
  color: string;
  textAlign?: "start" | "end" | "left" | "center" | "right" | "justify";
}

const SUPPORTED_COMPUTED_PROPERTIES = [
  "display",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "opacity",
  "transform",
  "transform-origin",
  "float",
  "clear",
  "flex-direction",
  "flex-wrap",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "order",
  "row-gap",
  "column-gap",
  "justify-content",
  "align-items",
  "align-self",
  "align-content",
  "justify-items",
  "justify-self",
  "grid-template-columns",
  "grid-template-rows",
  "grid-template-areas",
  "grid-auto-columns",
  "grid-auto-rows",
  "grid-auto-flow",
  "grid-column-start",
  "grid-column-end",
  "grid-row-start",
  "grid-row-end",
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "aspect-ratio",
  "object-fit",
  "object-position",
  "box-sizing",
  "box-decoration-break",
  "list-style-type",
  "list-style-position",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-collapse",
  "border-spacing",
  "caption-side",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "background-color",
  "background-image",
  "background-position",
  "background-size",
  "background-repeat",
  "box-shadow",
  "color",
  "direction",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-indent",
  "text-align",
  "text-transform",
  "word-break",
  "overflow-wrap",
  "overflow",
  "text-overflow",
  "text-shadow",
  "vertical-align",
  "text-decoration-line",
  "text-decoration-style",
  "text-decoration-color",
  "text-decoration-thickness",
  "white-space",
  "break-before",
  "break-after",
  "break-inside",
  "page",
] as const;

const SVG_COMPUTED_PROPERTIES = [
  "clip-path",
  "clip-rule",
  "dominant-baseline",
  "filter",
  "fill",
  "fill-opacity",
  "fill-rule",
  "marker-end",
  "marker-mid",
  "marker-start",
  "mask-image",
  "mix-blend-mode",
  "paint-order",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-width",
  "stop-color",
  "stop-opacity",
  "text-anchor",
  "vector-effect",
  "visibility",
] as const;

/** Properties the native cascade inherits without requiring a child declaration. */
const INHERITED_SNAPSHOT_ELISION = new Set<string>([
  "color",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "text-transform",
  "white-space",
  "word-break",
  "word-spacing",
  "overflow-wrap",
  "border-spacing",
]);

/** Browser initial values that map exactly to an unmodified native Style. */
const NATIVE_INITIAL_COMPUTED_VALUES: Readonly<Record<string, readonly string[]>> = {
  "align-content": ["normal", "stretch"],
  "align-items": ["normal", "stretch"],
  "align-self": ["auto"],
  "aspect-ratio": ["auto"],
  "background-image": ["none"],
  "background-position": ["0% 0%"],
  "background-repeat": ["repeat"],
  "background-size": ["auto"],
  "border-bottom-left-radius": ["0px"],
  "border-bottom-right-radius": ["0px"],
  "border-bottom-style": ["none"],
  "border-bottom-width": ["0px"],
  "border-collapse": ["separate"],
  "border-spacing": ["0px"],
  "border-left-style": ["none"],
  "border-left-width": ["0px"],
  "border-right-style": ["none"],
  "border-right-width": ["0px"],
  "border-top-left-radius": ["0px"],
  "border-top-right-radius": ["0px"],
  "border-top-style": ["none"],
  "border-top-width": ["0px"],
  "box-decoration-break": ["slice"],
  "box-shadow": ["none"],
  "box-sizing": ["content-box"],
  "clear": ["none"],
  "column-gap": ["normal"],
  "flex-basis": ["auto"],
  "flex-direction": ["row"],
  "flex-grow": ["0"],
  "flex-shrink": ["1"],
  "flex-wrap": ["nowrap"],
  "float": ["none"],
  "grid-auto-columns": ["auto"],
  "grid-auto-flow": ["row"],
  "grid-auto-rows": ["auto"],
  "grid-column-end": ["auto"],
  "grid-column-start": ["auto"],
  "grid-row-end": ["auto"],
  "grid-row-start": ["auto"],
  "grid-template-areas": ["none"],
  "grid-template-columns": ["none"],
  "grid-template-rows": ["none"],
  "justify-content": ["normal"],
  "justify-self": ["auto"],
  "margin-bottom": ["0px"],
  "margin-left": ["0px"],
  "margin-right": ["0px"],
  "margin-top": ["0px"],
  "object-fit": ["fill"],
  "object-position": ["50% 50%"],
  "opacity": ["1"],
  "order": ["0"],
  "overflow": ["visible"],
  "padding-bottom": ["0px"],
  "padding-left": ["0px"],
  "padding-right": ["0px"],
  "padding-top": ["0px"],
  "position": ["static"],
  "row-gap": ["normal"],
  "text-overflow": ["clip"],
  "text-shadow": ["none"],
  "transform": ["none"],
  "vertical-align": ["baseline"],
  "z-index": ["auto"],
};

// Pagination properties deliberately remain explicit, including `auto`.
// Browser-resolved pseudo selectors such as :last-child can override an
// authored forced break that the renderer's selector subset cannot replay.
const SVG_SERIALIZED_STYLE_PROPERTIES = new Set<string>([
  ...SVG_COMPUTED_PROPERTIES,
  "display", "opacity", "transform", "transform-origin", "color", "direction",
  "font-family", "font-size", "font-style", "font-weight", "letter-spacing", "word-spacing",
]);

const SUPPORTED_DISPLAY = new Set([
  "none",
  "block",
  "list-item",
  "inline",
  "inline-block",
  "flex",
  "inline-flex",
  "grid",
  "inline-grid",
  "table",
  "table-row-group",
  "table-header-group",
  "table-footer-group",
  "table-row",
  "table-cell",
  "table-caption",
  "table-column",
  "table-column-group",
]);

const ACTIVE_ELEMENTS = "script,iframe,object,embed";
const PDF_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:", "ftp:"]);
const PDF_LINK_HOST_PROTOCOLS = new Set(["http:", "https:", "ftp:"]);
const AUTHORED_PAGE_MIRROR = "--html2realpdf-authored-page";
const AUTHORED_FLOW_DIMENSION_MIRRORS = {
  width: "--html2realpdf-authored-width",
  height: "--html2realpdf-authored-height",
  "min-width": "--html2realpdf-authored-min-width",
  "max-width": "--html2realpdf-authored-max-width",
  "min-height": "--html2realpdf-authored-min-height",
  "max-height": "--html2realpdf-authored-max-height",
} as const;
type FlowDimensionProperty = keyof typeof AUTHORED_FLOW_DIMENSION_MIRRORS;
const AUTHORED_AUTO_MARGIN_MIRRORS = {
  "margin-top": "--html2realpdf-authored-margin-top",
  "margin-right": "--html2realpdf-authored-margin-right",
  "margin-bottom": "--html2realpdf-authored-margin-bottom",
  "margin-left": "--html2realpdf-authored-margin-left",
} as const;
type AutoMarginProperty = keyof typeof AUTHORED_AUTO_MARGIN_MIRRORS;
const AUTHORED_FLOW_MIRRORS = {
  ...AUTHORED_FLOW_DIMENSION_MIRRORS,
  ...AUTHORED_AUTO_MARGIN_MIRRORS,
} as const;
const VECTOR_SVG_ELEMENTS = new Set([
  "svg", "g", "defs", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "linearGradient", "radialGradient", "stop", "clipPath", "title", "desc",
]);
const VECTOR_SVG_UNSUPPORTED_PROPERTIES = [
  "filter",
  "mix-blend-mode",
  "mask",
  "mask-image",
  "marker-start",
  "marker-mid",
  "marker-end",
  "vector-effect",
  "paint-order",
] as const;
const SUPPORTED_CSS_PROPERTIES = new Set<string>([
  ...SUPPORTED_COMPUTED_PROPERTIES,
  "margin", "padding", "border", "border-top", "border-right", "border-bottom", "border-left", "border-radius",
  "border-width", "border-style", "border-color", "background", "font", "page-break-before", "page-break-after",
  "page-break-inside", "list-style", "flex", "flex-flow", "gap", "inset", "inset-block", "inset-inline",
  "inset-block-start", "inset-block-end", "inset-inline-start", "inset-inline-end", "orphans", "widows",
  "grid", "grid-template", "grid-column", "grid-row", "grid-area",
  "place-content", "place-items", "place-self",
]);
const NO_OP_SERIALIZED_FONT_LONGHANDS: Readonly<Record<string, readonly string[]>> = {
  "font-feature-settings": ["normal"],
  "font-kerning": ["auto"],
  "font-optical-sizing": ["auto"],
  "font-size-adjust": ["none"],
  "font-variant-alternates": ["normal"],
  "font-variant-caps": ["normal"],
  "font-variant-east-asian": ["normal"],
  "font-variant-emoji": ["normal"],
  "font-variant-ligatures": ["normal"],
  "font-variant-numeric": ["normal"],
  "font-variant-position": ["normal"],
  "font-variation-settings": ["normal"],
  "font-width": ["normal"],
};

/**
 * Selects the inert-string or live-element snapshot path.
 *
 * @remarks
 * A requested viewport or print media environment isolates even mounted
 * elements so media queries can be evaluated without mutating the source page.
 */
export async function snapshotSource(source: HtmlSource, options: SnapshotOptions): Promise<SnapshotResult> {
  if (typeof window === "undefined" || typeof Element === "undefined") throw new UnsupportedEnvironmentError();
  if (typeof source === "string") return snapshotHtmlString(source, options);

  const element = isRefLike(source) ? source.current : source;
  if (!element) throw new InvalidSourceError("The supplied ref is null; render after the element has mounted");
  if (!(element instanceof Element)) throw new InvalidSourceError("Expected an HTML string, Element, or ref-like object");
  if (options.viewport !== undefined || options.mediaType === "print") return snapshotElementInEnvironment(element, options);

  const { clone, diagnostics, page, pageMarginBoxes, pageRules } = await snapshotElement(element, options);
  return { html: clone.outerHTML, diagnostics, ...(page ? { page } : {}), ...(pageMarginBoxes ? { pageMarginBoxes } : {}), ...(pageRules ? { pageRules } : {}) };
}

/** Clones an element and its selector context into an off-screen media environment. */
async function snapshotElementInEnvironment(element: Element, options: SnapshotOptions): Promise<SnapshotResult> {
  const viewport = options.viewport ?? { width: window.innerWidth || 1280, height: window.innerHeight || 720 };
  const iframe = createSnapshotFrame(viewport);
  const csp = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:";
  iframe.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body></body></html>`;
  document.body.append(iframe);

  try {
    await waitForSnapshotFrame(iframe);
    const targetDocument = iframe.contentDocument;
    if (!targetDocument) throw new InvalidSourceError("The isolated element snapshot document is unavailable");
    copySafeAttributes(element.ownerDocument.documentElement, targetDocument.documentElement);
    if (element.ownerDocument.body) copySafeAttributes(element.ownerDocument.body, targetDocument.body);
    const base = targetDocument.createElement("base");
    base.href = options.baseUrl?.toString() ?? element.ownerDocument.baseURI;
    targetDocument.head.append(base);
    const stylesheet = targetDocument.createElement("style");
    stylesheet.textContent = serializeAccessibleStylesheets(element.ownerDocument);
    targetDocument.head.append(stylesheet);

    const canvasOrigins = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();
    const target = cloneEnvironmentNode(element, targetDocument, canvasOrigins) as Element;
    let mounted: Element = target;
    for (let ancestor = element.parentElement; ancestor && ancestor.localName !== "body" && ancestor.localName !== "html"; ancestor = ancestor.parentElement) {
      const wrapper = targetDocument.importNode(ancestor.cloneNode(false), false) as Element;
      removeEventHandlers(wrapper);
      wrapper.append(mounted);
      mounted = wrapper;
    }
    targetDocument.body.append(mounted);
    freezeDynamicStyles(targetDocument);
    await waitForStyleResolution(targetDocument.defaultView);
    forceRequestedMedia(targetDocument, options.mediaType ?? "screen", viewport);
    forceShadowMediaRules(target, options.mediaType ?? "screen", viewport);
    const snapshot = await snapshotElement(target, options, canvasOrigins);
    return {
      html: snapshot.clone.outerHTML,
      diagnostics: snapshot.diagnostics,
      ...(snapshot.page ? { page: snapshot.page } : {}),
      ...(snapshot.pageMarginBoxes ? { pageMarginBoxes: snapshot.pageMarginBoxes } : {}),
      ...(snapshot.pageRules ? { pageRules: snapshot.pageRules } : {}),
    };
  } finally {
    iframe.remove();
  }
}

function createSnapshotFrame(viewport: ViewportOptions): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  const viewportWidth = Math.max(viewport.width, 1);
  const viewportHeight = Math.max(viewport.height, 1);
  iframe.width = String(viewportWidth);
  iframe.height = String(viewportHeight);
  iframe.style.cssText = `position:fixed;left:-100000px;top:0;width:${viewportWidth}px;height:${viewportHeight}px;min-width:${viewportWidth}px;max-width:${viewportWidth}px;min-height:${viewportHeight}px;max-height:${viewportHeight}px;border:0;visibility:hidden`;
  return iframe;
}

function waitForSnapshotFrame(iframe: HTMLIFrameElement): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    iframe.addEventListener("load", () => resolve(), { once: true });
    iframe.addEventListener("error", () => reject(new InvalidSourceError("Could not create the inert HTML snapshot document")), { once: true });
  });
}

function waitForStyleResolution(view: Window | null): Promise<void> {
  if (!view) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    view.requestAnimationFrame(finish);
    window.setTimeout(finish, 50);
  });
}

type CascadedPageValue = { value: string; important: boolean };
type PageCascade = Partial<Record<"size" | "margin-top" | "margin-right" | "margin-bottom" | "margin-left", CascadedPageValue>>;
type MarginBoxProperty = "content" | "font-family" | "font-size" | "font-weight" | "font-style" | "color" | "text-align";
type MarginBoxCascade = Partial<Record<MarginBoxProperty, CascadedPageValue>>;

interface PageStyleResult {
  page?: NormalizedPage;
  marginBoxes: SnapshotPageMarginBox[];
  rules: SnapshotPageRule[];
}

interface ParsedPageSelector {
  name?: string;
  first?: boolean;
  left?: boolean;
  right?: boolean;
  blank?: boolean;
}

interface RawPageRule {
  selector: ParsedPageSelector;
  cascade: PageCascade;
  marginCascades: Map<SnapshotPageMarginBoxName, MarginBoxCascade>;
}

const CSS_PAGE_RULE = 6;
const CSS_STYLE_RULE = 1;
const CSS_MEDIA_RULE = 4;
const CSS_SUPPORTS_RULE = 12;
const DEFAULT_PAGE_SIZE_POINTS = [595.2756, 841.8898] as const;
const CSS_PAGE_SIZES_POINTS: Record<string, readonly [number, number]> = {
  a3: [841.8898, 1190.5512],
  a4: DEFAULT_PAGE_SIZE_POINTS,
  a5: [419.5276, 595.2756],
  letter: [612, 792],
  legal: [612, 1008],
  ledger: [1224, 792],
  tabloid: [792, 1224],
};
const PAGE_MARGIN_BOX_NAMES = new Map<string, SnapshotPageMarginBoxName>([
  ["top-left-corner", "top_left_corner"], ["top-left", "top_left"], ["top-center", "top_center"],
  ["top-right", "top_right"], ["top-right-corner", "top_right_corner"], ["right-top", "right_top"],
  ["right-middle", "right_middle"], ["right-bottom", "right_bottom"],
  ["bottom-right-corner", "bottom_right_corner"], ["bottom-right", "bottom_right"],
  ["bottom-center", "bottom_center"], ["bottom-left", "bottom_left"],
  ["bottom-left-corner", "bottom_left_corner"], ["left-bottom", "left_bottom"],
  ["left-middle", "left_middle"], ["left-top", "left_top"],
]);

/**
 * Resolves default, named, and pseudo `@page` rules while retaining CSS
 * importance for the native page-selector cascade.
 */
function readDefaultPageStyle(document: Document, options: SnapshotOptions, diagnostics: Diagnostic[]): PageStyleResult {
  const cascade: PageCascade = {};
  const marginCascades = new Map<SnapshotPageMarginBoxName, MarginBoxCascade>();
  const rawRules: RawPageRule[] = [];
  let found = false;
  const view = document.defaultView ?? window;
  const stylesheets = [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])];
  for (const stylesheet of stylesheets) {
    try {
      found = collectDefaultPageRules(stylesheet.cssRules, view, document, cascade, marginCascades, rawRules, options, diagnostics) || found;
    } catch (error) {
      if (error instanceof UnsupportedCssError) throw error;
      // Cross-origin stylesheets cannot expose cssRules. Their normal computed
      // declarations remain usable, but paged-media metadata is unavailable.
    }
  }
  for (const style of document.querySelectorAll("style")) {
    collectAuthoredDiscardedPageRules(style.textContent ?? "", document, view, rawRules, options, diagnostics);
    if (marginCascades.size === 0) {
      collectAuthoredPageMarginRules(style.textContent ?? "", document, view, marginCascades, options, diagnostics);
    }
  }
  const marginBoxes = materializePageMarginBoxes(marginCascades, options, diagnostics);
  const rules = materializePageRules(rawRules, cascade, options, diagnostics);
  if (!found) return { marginBoxes, rules };

  const size = parseCssPageSize(cascade.size?.value ?? "auto");
  if (!size) {
    reportUnsupportedPageValue("size", cascade.size?.value ?? "", options, diagnostics);
    return { marginBoxes, rules };
  }
  const margins = ["margin-top", "margin-right", "margin-bottom", "margin-left"].map((property) => {
    const raw = cascade[property as keyof PageCascade]?.value ?? "0";
    const value = parseCssPageLength(raw, true);
    if (value === null) reportUnsupportedPageValue(property, raw, options, diagnostics);
    return value ?? 0;
  }) as [number, number, number, number];
  if (margins[0] + margins[2] >= size[1] || margins[1] + margins[3] >= size[0]) {
    reportUnsupportedPageValue("margin", "page margins leave no content area", options, diagnostics);
    return { marginBoxes, rules };
  }
  return {
    page: {
      widthPoints: size[0],
      heightPoints: size[1],
      marginTopPoints: margins[0],
      marginRightPoints: margins[1],
      marginBottomPoints: margins[2],
      marginLeftPoints: margins[3],
    },
    marginBoxes,
    rules,
  };
}

function collectDefaultPageRules(
  rules: CSSRuleList,
  view: Window,
  document: Document,
  cascade: PageCascade,
  marginCascades: Map<SnapshotPageMarginBoxName, MarginBoxCascade>,
  rawRules: RawPageRule[],
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): boolean {
  let found = false;
  for (const rule of [...rules]) {
    if (rule.type === CSS_PAGE_RULE && "style" in rule) {
      const pageRule = rule as CSSPageRule;
      const selector = pageRule.selectorText.trim();
      if (selector) {
        const parsedSelector = parsePageSelector(selector);
        if (!parsedSelector) {
          reportUnsupportedPageValue("@page selector", selector, options, diagnostics);
          continue;
        }
        const ruleCascade: PageCascade = {};
        const ruleMarginCascades = new Map<SnapshotPageMarginBoxName, MarginBoxCascade>();
        const pageStyle = pageRule.style as unknown as CSSStyleDeclaration;
        cascadePageDeclaration(ruleCascade, pageStyle, "size");
        cascadePageDeclaration(ruleCascade, pageStyle, "margin-top");
        cascadePageDeclaration(ruleCascade, pageStyle, "margin-right");
        cascadePageDeclaration(ruleCascade, pageStyle, "margin-bottom");
        cascadePageDeclaration(ruleCascade, pageStyle, "margin-left");
        collectPageMarginRules(pageRule.cssText, document, ruleMarginCascades, options, diagnostics);
        rawRules.push({ selector: parsedSelector, cascade: ruleCascade, marginCascades: ruleMarginCascades });
        continue;
      }
      found = true;
      const pageStyle = pageRule.style as unknown as CSSStyleDeclaration;
      cascadePageDeclaration(cascade, pageStyle, "size");
      cascadePageDeclaration(cascade, pageStyle, "margin-top");
      cascadePageDeclaration(cascade, pageStyle, "margin-right");
      cascadePageDeclaration(cascade, pageStyle, "margin-bottom");
      cascadePageDeclaration(cascade, pageStyle, "margin-left");
      collectPageMarginRules(pageRule.cssText, document, marginCascades, options, diagnostics);
      continue;
    }
    if (!("cssRules" in rule) || !(rule as CSSGroupingRule).cssRules) continue;
    if (rule.type === CSS_MEDIA_RULE && "conditionText" in rule && !view.matchMedia(String(rule.conditionText)).matches) continue;
    if (rule.type === CSS_SUPPORTS_RULE && "conditionText" in rule && !CSS.supports(String(rule.conditionText))) continue;
    found = collectDefaultPageRules((rule as CSSGroupingRule).cssRules, view, document, cascade, marginCascades, rawRules, options, diagnostics) || found;
  }
  return found;
}

function parsePageSelector(value: string): ParsedPageSelector | null {
  const selector = value.trim();
  if (!selector || selector.includes(",") || /\s/.test(selector)) return null;
  const firstColon = selector.indexOf(":");
  const rawName = firstColon < 0 ? selector : selector.slice(0, firstColon);
  if (rawName && (!/^[-_A-Za-z\u0080-\uFFFF][-_A-Za-z0-9\u0080-\uFFFF]*$/.test(rawName) || /^(?:auto|initial|inherit|unset|revert|revert-layer|default)$/i.test(rawName))) return null;
  const result: ParsedPageSelector = {};
  if (rawName) result.name = rawName;
  const pseudos = firstColon < 0 ? "" : selector.slice(firstColon);
  if (!pseudos && !rawName) return null;
  let cursor = 0;
  while (cursor < pseudos.length) {
    const match = pseudos.slice(cursor).match(/^:([A-Za-z-]+)/);
    if (!match) return null;
    const pseudo = match[1]!.toLowerCase();
    if (pseudo === "first") {
      if (result.first) return null;
      result.first = true;
    } else if (pseudo === "left") {
      if (result.left || result.right) return null;
      result.left = true;
    } else if (pseudo === "right") {
      if (result.right || result.left) return null;
      result.right = true;
    } else if (pseudo === "blank") {
      if (result.blank) return null;
      result.blank = true;
    } else return null;
    cursor += match[0].length;
  }
  return result;
}

function materializePageRules(
  rawRules: readonly RawPageRule[],
  defaultCascade: PageCascade,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): SnapshotPageRule[] {
  const result: SnapshotPageRule[] = [];
  for (const raw of rawRules) {
    const rule: SnapshotPageRule = { ...raw.selector };
    const size = raw.cascade.size;
    if (size && beatsDefaultPageDeclaration(size, defaultCascade.size)) {
      const parsed = parseCssPageSize(size.value);
      if (!parsed) {
        reportUnsupportedPageValue("size", size.value, options, diagnostics);
      } else {
        rule.widthPoints = parsed[0];
        rule.heightPoints = parsed[1];
        if (size.important) rule.sizeImportant = true;
      }
    }
    for (const [property, output, importantOutput] of [
      ["margin-top", "marginTopPoints", "marginTopImportant"],
      ["margin-right", "marginRightPoints", "marginRightImportant"],
      ["margin-bottom", "marginBottomPoints", "marginBottomImportant"],
      ["margin-left", "marginLeftPoints", "marginLeftImportant"],
    ] as const) {
      const declaration = raw.cascade[property];
      if (!declaration || !beatsDefaultPageDeclaration(declaration, defaultCascade[property])) continue;
      const parsed = parseCssPageLength(declaration.value, true);
      if (parsed === null) {
        reportUnsupportedPageValue(property, declaration.value, options, diagnostics);
        continue;
      }
      rule[output] = parsed;
      if (declaration.important) rule[importantOutput] = true;
    }
    const marginBoxes = materializePageMarginBoxes(raw.marginCascades, options, diagnostics);
    if (marginBoxes.length > 0) rule.marginBoxes = marginBoxes;
    result.push(rule);
  }
  return result;
}

function beatsDefaultPageDeclaration(candidate: CascadedPageValue, defaultValue: CascadedPageValue | undefined): boolean {
  return !defaultValue?.important || candidate.important;
}

function cascadePageDeclaration(cascade: PageCascade, style: CSSStyleDeclaration, property: keyof PageCascade): void {
  const value = style.getPropertyValue(property).trim();
  if (!value) return;
  const important = style.getPropertyPriority(property) === "important";
  const previous = cascade[property];
  if (previous?.important && !important) return;
  cascade[property] = { value, important };
}

function collectPageMarginRules(
  cssText: string,
  document: Document,
  cascades: Map<SnapshotPageMarginBoxName, MarginBoxCascade>,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): void {
  const outerOpen = cssText.indexOf("{");
  if (outerOpen < 0) return;
  const outerClose = matchingCssBrace(cssText, outerOpen);
  if (outerClose < 0) return;
  const body = cssText.slice(outerOpen + 1, outerClose);
  let cursor = 0;
  while (cursor < body.length) {
    const at = nextCssAtRule(body, cursor);
    if (at < 0) break;
    const match = body.slice(at + 1).match(/^([\w-]+)/);
    if (!match) {
      cursor = at + 1;
      continue;
    }
    const rawName = match[1]!.toLowerCase();
    let open = at + 1 + match[0].length;
    while (/\s/.test(body[open] ?? "")) open += 1;
    if (body[open] !== "{") {
      cursor = open + 1;
      continue;
    }
    const close = matchingCssBrace(body, open);
    if (close < 0) break;
    const name = PAGE_MARGIN_BOX_NAMES.get(rawName);
    if (!name) {
      reportUnsupportedPageValue("@page margin box", `@${rawName}`, options, diagnostics);
      cursor = close + 1;
      continue;
    }
    const style = document.createElement("div").style;
    style.cssText = body.slice(open + 1, close);
    const cascade = cascades.get(name) ?? {};
    for (const property of ["content", "font-family", "font-size", "font-weight", "font-style", "color", "text-align"] as const) {
      cascadeMarginDeclaration(cascade, style, property);
    }
    cascades.set(name, cascade);
    cursor = close + 1;
  }
}

function collectAuthoredPageMarginRules(
  cssText: string,
  document: Document,
  view: Window,
  cascades: Map<SnapshotPageMarginBoxName, MarginBoxCascade>,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): void {
  let cursor = 0;
  while (cursor < cssText.length) {
    const at = nextCssAtRule(cssText, cursor);
    if (at < 0) break;
    const nameMatch = cssText.slice(at + 1).match(/^([\w-]+)/);
    if (!nameMatch) {
      cursor = at + 1;
      continue;
    }
    let open = at + 1 + nameMatch[0].length;
    while (open < cssText.length && cssText[open] !== "{" && cssText[open] !== ";") open += 1;
    if (cssText[open] !== "{") {
      cursor = open + 1;
      continue;
    }
    const close = matchingCssBrace(cssText, open);
    if (close < 0) break;
    const atRuleName = nameMatch[1]!.toLowerCase();
    const prelude = cssText.slice(at + 1 + nameMatch[0].length, open).trim();
    const nested = cssText.slice(open + 1, close);
    if (atRuleName === "page") {
      if (!prelude) {
        collectPageMarginRules(`@page {${nested}}`, document, cascades, options, diagnostics);
      }
    } else if (atRuleName === "media") {
      const viewport = options.viewport ?? { width: 1280, height: 720 };
      if (matchesRequestedMedia(prelude, options.mediaType ?? "screen", viewport, view)) {
        collectAuthoredPageMarginRules(nested, document, view, cascades, options, diagnostics);
      }
    } else if (atRuleName === "supports") {
      if (CSS.supports(prelude)) collectAuthoredPageMarginRules(nested, document, view, cascades, options, diagnostics);
    } else if (atRuleName === "layer") {
      collectAuthoredPageMarginRules(nested, document, view, cascades, options, diagnostics);
    }
    // Unknown grouping conditions stay opaque: applying a raw @page from an
    // inactive container/scope would be worse than omission.
    cursor = close + 1;
  }
}

/// Some engines discard selectors they do not implement (notably `:blank`)
/// from CSSOM entirely. Recover only those discarded rules from same-document
/// authored styles; selectors exposed by CSSOM keep their canonical ordering
/// and are not duplicated here.
function collectAuthoredDiscardedPageRules(
  cssText: string,
  document: Document,
  view: Window,
  rawRules: RawPageRule[],
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): void {
  let cursor = 0;
  while (cursor < cssText.length) {
    const at = nextCssAtRule(cssText, cursor);
    if (at < 0) break;
    const nameMatch = cssText.slice(at + 1).match(/^([\w-]+)/);
    if (!nameMatch) {
      cursor = at + 1;
      continue;
    }
    let open = at + 1 + nameMatch[0].length;
    while (open < cssText.length && cssText[open] !== "{" && cssText[open] !== ";") open += 1;
    if (cssText[open] !== "{") {
      cursor = open + 1;
      continue;
    }
    const close = matchingCssBrace(cssText, open);
    if (close < 0) break;
    const atRuleName = nameMatch[1]!.toLowerCase();
    const prelude = cssText.slice(at + 1 + nameMatch[0].length, open).trim();
    const nested = cssText.slice(open + 1, close);
    if (atRuleName === "page" && prelude) {
      const marginCascades = new Map<SnapshotPageMarginBoxName, MarginBoxCascade>();
      collectPageMarginRules(`@page {${nested}}`, document, marginCascades, options, diagnostics);
      const recoversDiscardedGeometry = /:blank\b/i.test(prelude);
      if (recoversDiscardedGeometry || marginCascades.size > 0) {
        const selector = parsePageSelector(prelude);
        if (!selector) {
          reportUnsupportedPageValue("@page selector", prelude, options, diagnostics);
        } else {
          const cascade = recoversDiscardedGeometry ? parseAuthoredPageCascade(document, nested) : {};
          rawRules.push({ selector, cascade, marginCascades });
        }
      }
    } else if (atRuleName === "media") {
      const viewport = options.viewport ?? { width: 1280, height: 720 };
      if (matchesRequestedMedia(prelude, options.mediaType ?? "screen", viewport, view)) {
        collectAuthoredDiscardedPageRules(nested, document, view, rawRules, options, diagnostics);
      }
    } else if (atRuleName === "supports") {
      if (CSS.supports(prelude)) collectAuthoredDiscardedPageRules(nested, document, view, rawRules, options, diagnostics);
    } else if (atRuleName === "layer") {
      collectAuthoredDiscardedPageRules(nested, document, view, rawRules, options, diagnostics);
    }
    cursor = close + 1;
  }
}

function parseAuthoredPageCascade(document: Document, body: string): PageCascade {
  const styleElement = document.createElement("style");
  styleElement.textContent = `@page {${body}}`;
  (document.head ?? document.documentElement).append(styleElement);
  try {
    const rule = [...(styleElement.sheet?.cssRules ?? [])].find((candidate) => candidate.type === CSS_PAGE_RULE && "style" in candidate) as CSSPageRule | undefined;
    const cascade: PageCascade = {};
    if (!rule) return cascade;
    const style = rule.style as unknown as CSSStyleDeclaration;
    cascadePageDeclaration(cascade, style, "size");
    cascadePageDeclaration(cascade, style, "margin-top");
    cascadePageDeclaration(cascade, style, "margin-right");
    cascadePageDeclaration(cascade, style, "margin-bottom");
    cascadePageDeclaration(cascade, style, "margin-left");
    return cascade;
  } finally {
    styleElement.remove();
  }
}

function cascadeMarginDeclaration(cascade: MarginBoxCascade, style: CSSStyleDeclaration, property: MarginBoxProperty): void {
  const value = style.getPropertyValue(property).trim();
  if (!value) return;
  const important = style.getPropertyPriority(property) === "important";
  const previous = cascade[property];
  if (previous?.important && !important) return;
  cascade[property] = { value, important };
}

function materializePageMarginBoxes(
  cascades: Map<SnapshotPageMarginBoxName, MarginBoxCascade>,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): SnapshotPageMarginBox[] {
  const result: SnapshotPageMarginBox[] = [];
  for (const [name, cascade] of cascades) {
    const rawContent = cascade.content?.value ?? "normal";
    const content = parsePageMarginContent(rawContent);
    if (content === null) {
      reportUnsupportedPageValue(`@${name.replaceAll("_", "-")} content`, rawContent, options, diagnostics);
      continue;
    }
    if (!content) continue;
    const rawSize = cascade["font-size"]?.value ?? "12px";
    const fontSizePoints = parseCssPageLength(rawSize, false);
    if (fontSizePoints === null) {
      reportUnsupportedPageValue(`@${name.replaceAll("_", "-")} font-size`, rawSize, options, diagnostics);
      continue;
    }
    const rawWeight = (cascade["font-weight"]?.value ?? "normal").toLowerCase();
    const numericWeight = Number.parseInt(rawWeight, 10);
    const fontWeight: "normal" | "bold" = rawWeight === "bold" || rawWeight === "bolder" || (Number.isFinite(numericWeight) && numericWeight >= 600)
      ? "bold"
      : "normal";
    const rawStyle = (cascade["font-style"]?.value ?? "normal").toLowerCase();
    const fontStyle: "normal" | "italic" = rawStyle === "italic" || rawStyle.startsWith("oblique") ? "italic" : "normal";
    const rawAlign = (cascade["text-align"]?.value ?? "").toLowerCase();
    const textAlign = ["start", "end", "left", "center", "right", "justify"].includes(rawAlign)
      ? rawAlign as SnapshotPageMarginBox["textAlign"]
      : undefined;
    result.push({
      name,
      content,
      fontFamily: cascade["font-family"]?.value ?? "Noto Sans",
      fontSize: fontSizePoints / 0.75,
      fontWeight,
      fontStyle,
      color: cascade.color?.value ?? "black",
      ...(textAlign ? { textAlign } : {}),
    });
  }
  return result;
}

function parsePageMarginContent(raw: string): string | null {
  const input = raw.trim();
  if (!input || input === "normal" || input === "none") return "";
  let output = "";
  let cursor = 0;
  while (cursor < input.length) {
    while (/\s/.test(input[cursor] ?? "")) cursor += 1;
    if (cursor >= input.length) break;
    const character = input[cursor]!;
    if (character === '"' || character === "'") {
      const parsed = parseCssStringToken(input, cursor);
      if (!parsed) return null;
      output += parsed.value;
      cursor = parsed.end;
      continue;
    }
    const counter = input.slice(cursor).match(/^counter\(\s*(page|pages)\s*(?:,\s*([\w-]+)\s*)?\)/i);
    if (!counter) return null;
    if (counter[2] && counter[2].toLowerCase() !== "decimal") return null;
    output += counter[1]!.toLowerCase() === "pages" ? "{{pages}}" : "{{page}}";
    cursor += counter[0].length;
  }
  return output;
}

function parseCssStringToken(input: string, start: number): { value: string; end: number } | null {
  const quote = input[start]!;
  let value = "";
  let cursor = start + 1;
  while (cursor < input.length) {
    const character = input[cursor]!;
    if (character === quote) return { value, end: cursor + 1 };
    if (character !== "\\") {
      value += character;
      cursor += 1;
      continue;
    }
    cursor += 1;
    if (cursor >= input.length) return null;
    if (input[cursor] === "\n" || input[cursor] === "\f") {
      cursor += 1;
      continue;
    }
    if (input[cursor] === "\r") {
      cursor += input[cursor + 1] === "\n" ? 2 : 1;
      continue;
    }
    const hex = input.slice(cursor).match(/^[0-9a-fA-F]{1,6}/)?.[0];
    if (hex) {
      const codepoint = Number.parseInt(hex, 16);
      value += String.fromCodePoint(codepoint === 0 || codepoint > 0x10FFFF ? 0xFFFD : codepoint);
      cursor += hex.length;
      if (/\s/.test(input[cursor] ?? "")) cursor += 1;
      continue;
    }
    value += input[cursor]!;
    cursor += 1;
  }
  return null;
}

function nextCssAtRule(input: string, start: number): number {
  let quote = "";
  let comment = false;
  for (let index = start; index < input.length; index += 1) {
    const character = input[index]!;
    if (comment) {
      if (character === "*" && input[index + 1] === "/") {
        comment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "/" && input[index + 1] === "*") {
      comment = true;
      index += 1;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "@") return index;
  }
  return -1;
}

function matchingCssBrace(input: string, open: number): number {
  let depth = 0;
  let quote = "";
  let comment = false;
  for (let index = open; index < input.length; index += 1) {
    const character = input[index]!;
    if (comment) {
      if (character === "*" && input[index + 1] === "/") {
        comment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "/" && input[index + 1] === "*") {
      comment = true;
      index += 1;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "{") depth += 1;
    if (character === "}" && --depth === 0) return index;
  }
  return -1;
}

function parseCssPageSize(raw: string): [number, number] | null {
  const tokens = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let orientation: "auto" | "portrait" | "landscape" = "auto";
  const dimensions: string[] = [];
  for (const token of tokens) {
    if (token === "portrait" || token === "landscape") {
      orientation = token;
      continue;
    }
    if (token !== "auto") dimensions.push(token);
  }
  let size: [number, number];
  if (dimensions.length === 0) {
    size = [...DEFAULT_PAGE_SIZE_POINTS];
  } else if (dimensions.length === 1 && CSS_PAGE_SIZES_POINTS[dimensions[0]!]) {
    size = [...CSS_PAGE_SIZES_POINTS[dimensions[0]!]!];
  } else if (dimensions.length === 1) {
    const edge = parseCssPageLength(dimensions[0]!, false);
    if (edge === null || edge <= 0) return null;
    size = [edge, edge];
  } else if (dimensions.length === 2) {
    const width = parseCssPageLength(dimensions[0]!, false);
    const height = parseCssPageLength(dimensions[1]!, false);
    if (width === null || height === null || width <= 0 || height <= 0) return null;
    size = [width, height];
  } else {
    return null;
  }
  if (orientation === "landscape" && size[0] < size[1]) [size[0], size[1]] = [size[1], size[0]];
  if (orientation === "portrait" && size[0] > size[1]) [size[0], size[1]] = [size[1], size[0]];
  return size;
}

function parseCssPageLength(raw: string, allowNegative: boolean): number | null {
  const value = raw.trim().toLowerCase();
  if (value === "auto" || value === "0") return 0;
  const match = value.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(px|pt|pc|in|cm|mm|q)$/);
  if (!match) return null;
  const number = Number.parseFloat(match[1]!);
  if (!Number.isFinite(number) || (!allowNegative && number <= 0)) return null;
  const scale = {
    px: 0.75,
    pt: 1,
    pc: 12,
    in: 72,
    cm: 72 / 2.54,
    mm: 72 / 25.4,
    q: 72 / 101.6,
  }[match[2]!]!;
  return number * scale;
}

function reportUnsupportedPageValue(property: string, value: string, options: SnapshotOptions, diagnostics: Diagnostic[]): void {
  const policy = options.unsupportedCss ?? (options.strict || options.cssProfile === "strict" ? "error" : "warn");
  if (policy === "error") throw new UnsupportedCssError(`${property}:${value} is outside the supported paged-media profile`);
  if (policy === "ignore") return;
  if (diagnostics.some((diagnostic) => diagnostic.code === "UNSUPPORTED_PAGED_MEDIA" && diagnostic.property === property)) return;
  diagnostics.push({
    code: "UNSUPPORTED_PAGED_MEDIA",
    severity: "warning",
    message: `Unsupported paged-media value was ignored: ${property}: ${value}`,
    property,
    phase: "fragmentation",
  });
}

function freezeDynamicStyles(document: Document): void {
  const style = document.createElement("style");
  style.dataset.html2realpdfFreeze = "";
  style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
  document.documentElement.append(style);
}

function copySafeAttributes(source: Element, target: Element): void {
  for (const attribute of [...target.attributes]) target.removeAttribute(attribute.name);
  for (const attribute of source.attributes) {
    if (!attribute.name.toLowerCase().startsWith("on")) target.setAttribute(attribute.name, attribute.value);
  }
}

function serializeAccessibleStylesheets(source: Document): string {
  const output: string[] = [];
  const sheets = [...source.styleSheets, ...(source.adoptedStyleSheets ?? [])];
  for (const sheet of sheets) {
    try {
      output.push([...sheet.cssRules].map((rule) => rule.cssText).join("\n"));
    } catch {
      // Cross-origin stylesheets cannot expose CSSOM. Callers that need a
      // deterministic alternate environment should provide those resources
      // through an HTML-string snapshot and resourceResolver.
    }
  }
  return output.join("\n");
}

/**
 * Mirrors the authored `page` property before computed styles erase whether a
 * named page was explicitly selected. The returned cleanup restores inline CSS.
 */
function installAuthoredPageMirror(document: Document): () => void {
  const view = document.defaultView ?? window;
  const rules: string[] = [`*{${AUTHORED_PAGE_MIRROR}:auto}`];
  for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
    try {
      collectAuthoredPageMirrorRules(sheet.cssRules, view, rules);
    } catch {
      // Cross-origin rules have the same authored-value limitation as the
      // existing computed-style snapshot boundary.
    }
  }
  const styleElement = document.createElement("style");
  styleElement.dataset.html2realpdfPageMirror = "";
  styleElement.textContent = rules.join("\n");
  (document.head ?? document.documentElement).append(styleElement);

  const restorations: Array<{ style: CSSStyleDeclaration; value: string; priority: string }> = [];
  for (const element of document.querySelectorAll("[style]")) {
    if (!("style" in element)) continue;
    const style = (element as HTMLElement | SVGElement).style;
    const page = style.getPropertyValue("page").trim();
    if (!page) continue;
    restorations.push({
      style,
      value: style.getPropertyValue(AUTHORED_PAGE_MIRROR),
      priority: style.getPropertyPriority(AUTHORED_PAGE_MIRROR),
    });
    style.setProperty(AUTHORED_PAGE_MIRROR, page, style.getPropertyPriority("page"));
  }

  return () => {
    for (const restoration of restorations) {
      if (restoration.value) restoration.style.setProperty(AUTHORED_PAGE_MIRROR, restoration.value, restoration.priority);
      else restoration.style.removeProperty(AUTHORED_PAGE_MIRROR);
    }
    styleElement.remove();
  };
}

function collectAuthoredPageMirrorRules(rules: CSSRuleList, view: Window, output: string[]): void {
  for (const rule of [...rules]) {
    if (rule.type === CSS_STYLE_RULE && "style" in rule && "selectorText" in rule) {
      const styleRule = rule as CSSStyleRule;
      const page = styleRule.style.getPropertyValue("page").trim();
      if (!page || styleRule.selectorText.includes("::")) continue;
      const important = styleRule.style.getPropertyPriority("page") === "important" ? "!important" : "";
      output.push(`${styleRule.selectorText}{${AUTHORED_PAGE_MIRROR}:${page}${important}}`);
      continue;
    }
    if (!("cssRules" in rule) || !(rule as CSSGroupingRule).cssRules) continue;
    if (rule.type === CSS_MEDIA_RULE && "conditionText" in rule && !view.matchMedia(String(rule.conditionText)).matches) continue;
    if (rule.type === CSS_SUPPORTS_RULE && "conditionText" in rule && !CSS.supports(String(rule.conditionText))) continue;
    collectAuthoredPageMirrorRules((rule as CSSGroupingRule).cssRules, view, output);
  }
}

/**
 * Preserves normal-flow dimensions and auto margins before browser used values
 * erase the authored page-relative intent.
 */
function installAuthoredFlowMirrors(document: Document): () => void {
  const view = document.defaultView ?? window;
  const reset = Object.values(AUTHORED_FLOW_MIRRORS)
    .map((property) => `${property}:initial`)
    .join(";");
  const rules: string[] = [`*{${reset}}`];
  for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
    try {
      collectAuthoredFlowMirrorRules(sheet.cssRules, view, rules);
    } catch {
      // Cross-origin declarations fall back to their computed dimensions.
    }
  }
  const styleElement = document.createElement("style");
  styleElement.dataset.html2realpdfFlowDimensionMirror = "";
  styleElement.textContent = rules.join("\n");
  (document.head ?? document.documentElement).append(styleElement);

  const restorations: Array<{ style: CSSStyleDeclaration; property: string; value: string; priority: string }> = [];
  for (const element of document.querySelectorAll("[style]")) {
    if (!("style" in element)) continue;
    const style = (element as HTMLElement | SVGElement).style;
    for (const [property, mirror] of Object.entries(AUTHORED_FLOW_MIRRORS)) {
      const value = style.getPropertyValue(property).trim();
      if (!value) continue;
      restorations.push({
        style,
        property: mirror,
        value: style.getPropertyValue(mirror),
        priority: style.getPropertyPriority(mirror),
      });
      style.setProperty(mirror, value, style.getPropertyPriority(property));
    }
  }

  return () => {
    for (const restoration of restorations) {
      if (restoration.value) restoration.style.setProperty(restoration.property, restoration.value, restoration.priority);
      else restoration.style.removeProperty(restoration.property);
    }
    styleElement.remove();
  };
}

function collectAuthoredFlowMirrorRules(rules: CSSRuleList, view: Window, output: string[]): void {
  for (const rule of [...rules]) {
    if (rule.type === CSS_STYLE_RULE && "style" in rule && "selectorText" in rule) {
      const styleRule = rule as CSSStyleRule;
      if (styleRule.selectorText.includes("::")) continue;
      const declarations: string[] = [];
      for (const [property, mirror] of Object.entries(AUTHORED_FLOW_MIRRORS)) {
        const value = styleRule.style.getPropertyValue(property).trim();
        if (!value) continue;
        const important = styleRule.style.getPropertyPriority(property) === "important" ? "!important" : "";
        declarations.push(`${mirror}:${value}${important}`);
      }
      if (declarations.length > 0) output.push(`${styleRule.selectorText}{${declarations.join(";")}}`);
      continue;
    }
    if (!("cssRules" in rule) || !(rule as CSSGroupingRule).cssRules) continue;
    if (rule.type === CSS_MEDIA_RULE && "conditionText" in rule && !view.matchMedia(String(rule.conditionText)).matches) continue;
    if (rule.type === CSS_SUPPORTS_RULE && "conditionText" in rule && !CSS.supports(String(rule.conditionText))) continue;
    collectAuthoredFlowMirrorRules((rule as CSSGroupingRule).cssRules, view, output);
  }
}

function cloneEnvironmentNode(
  source: Node,
  targetDocument: Document,
  canvasOrigins: WeakMap<HTMLCanvasElement, HTMLCanvasElement>,
): Node {
  if (source.nodeType === Node.TEXT_NODE) return targetDocument.createTextNode(source.textContent ?? "");
  if (source.nodeType !== Node.ELEMENT_NODE) return targetDocument.createDocumentFragment();
  const original = source as Element;
  const clone = targetDocument.importNode(original.cloneNode(false), false) as Element;
  removeEventHandlers(clone);

  for (const child of original.childNodes) clone.append(cloneEnvironmentNode(child, targetDocument, canvasOrigins));
  if (original.shadowRoot && "attachShadow" in clone) {
    const shadow = (clone as HTMLElement).attachShadow({ mode: "open" });
    for (const child of original.shadowRoot.childNodes) shadow.append(cloneEnvironmentNode(child, targetDocument, canvasOrigins));
  }
  synchronizeEnvironmentState(original, clone);
  if (original.localName === "canvas" && clone.localName === "canvas") {
    canvasOrigins.set(clone as HTMLCanvasElement, original as HTMLCanvasElement);
  }
  return clone;
}

function synchronizeEnvironmentState(original: Element, clone: Element): void {
  if (original.localName === "input") {
    (clone as HTMLInputElement).value = (original as HTMLInputElement).value;
    (clone as HTMLInputElement).checked = (original as HTMLInputElement).checked;
  } else if (original.localName === "textarea") {
    (clone as HTMLTextAreaElement).value = (original as HTMLTextAreaElement).value;
  } else if (original.localName === "select") {
    (clone as HTMLSelectElement).selectedIndex = (original as HTMLSelectElement).selectedIndex;
  } else if (original.localName === "details") {
    (clone as HTMLDetailsElement).open = (original as HTMLDetailsElement).open;
  } else if (original.localName === "canvas") {
    const sourceCanvas = original as HTMLCanvasElement;
    const targetCanvas = clone as HTMLCanvasElement;
    targetCanvas.width = sourceCanvas.width;
    targetCanvas.height = sourceCanvas.height;
    targetCanvas.getContext("2d")?.drawImage(sourceCanvas, 0, 0);
  } else if (original.localName === "img" && (original as HTMLImageElement).currentSrc) {
    (clone as HTMLImageElement).src = (original as HTMLImageElement).currentSrc;
  }
}

/**
 * Clones one mounted subtree without mutating it, then materializes browser-only
 * state and resources in stable document order.
 */
async function snapshotElement(
  element: Element,
  options: SnapshotOptions,
  canvasOrigins?: WeakMap<HTMLCanvasElement, HTMLCanvasElement>,
): Promise<{
  clone: Element;
  diagnostics: Diagnostic[];
  page?: NormalizedPage;
  pageMarginBoxes?: readonly SnapshotPageMarginBox[];
  pageRules?: readonly SnapshotPageRule[];
}> {
  const diagnostics: Diagnostic[] = [];
  const removePageMirror = installAuthoredPageMirror(element.ownerDocument);
  const removeFlowMirrors = installAuthoredFlowMirrors(element.ownerDocument);
  try {
    inspectAuthoredCss(element, options, diagnostics);
    const computedStyles = new SnapshotStyleCache();
    const counters = CounterState.forSnapshotRoot(element, options.includeShadowDom === true, computedStyles);
    const canvases: CanvasMaterialization[] = [];
    let clone = cloneSnapshotElement(element, options, diagnostics, true, counters, computedStyles, canvases, canvasOrigins);

    clone = await materializeCanvases(clone, canvases, options, diagnostics);

    for (const active of clone.matches(ACTIVE_ELEMENTS) ? [clone] : clone.querySelectorAll(ACTIVE_ELEMENTS)) {
      active.remove();
    }
    sanitizePdfLinks(clone, options.enableLinks, options.baseUrl ?? element.ownerDocument.baseURI);

    const materializedInlineSvgs = await materializeInlineSvgs(clone, options, diagnostics);
    await materializeBackgroundImages(clone, options, diagnostics);
    await materializeImages(clone, options, diagnostics, materializedInlineSvgs);
    if (options.imageTarget) await prepareImageTarget(clone, options, diagnostics);
    const pageStyle = readDefaultPageStyle(element.ownerDocument, options, diagnostics);
    return {
      clone,
      diagnostics,
      ...(pageStyle.page ? { page: pageStyle.page } : {}),
      ...(pageStyle.marginBoxes.length > 0 ? { pageMarginBoxes: pageStyle.marginBoxes } : {}),
      ...(pageStyle.rules.length > 0 ? { pageRules: pageStyle.rules } : {}),
    };
  } finally {
    removeFlowMirrors();
    removePageMirror();
  }
}

/**
 * Evaluates HTML strings in a CSP-restricted inert document where external
 * stylesheets are available only through the explicit resource resolver.
 */
async function snapshotHtmlString(source: string, options: SnapshotOptions): Promise<SnapshotResult> {
  const template = document.createElement("template");
  template.innerHTML = source;
  const diagnostics: Diagnostic[] = [];
  for (const input of template.content.querySelectorAll("input")) {
    const text = input.type === "checkbox" || input.type === "radio"
      ? input.checked ? "☑" : "☐"
      : input.type === "password" ? "•".repeat(input.value.length) : input.value;
    replaceFormControl(input, text);
  }
  for (const textarea of template.content.querySelectorAll("textarea")) replaceFormControl(textarea, textarea.value, true);
  for (const select of template.content.querySelectorAll("select")) {
    replaceFormControl(select, [...select.selectedOptions].map((option) => option.text).join(", "));
  }
  for (const active of template.content.querySelectorAll(ACTIVE_ELEMENTS)) active.remove();
  for (const refresh of template.content.querySelectorAll('meta[http-equiv="refresh" i]')) refresh.remove();
  for (const element of template.content.querySelectorAll("*")) removeEventHandlers(element);
  sanitizePdfLinks(template.content, options.enableLinks, options.baseUrl ?? document.baseURI);
  await materializeExternalStylesheets(template.content, options, diagnostics);

  const viewport = options.viewport ?? { width: 1280, height: 720 };
  const iframe = createSnapshotFrame(viewport);
  const csp = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:";
  iframe.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body>${template.innerHTML}</body></html>`;
  document.body.append(iframe);

  try {
    await waitForSnapshotFrame(iframe);
    const body = iframe.contentDocument?.body;
    if (!body) throw new InvalidSourceError("The inert HTML snapshot document has no body");
    freezeDynamicStyles(body.ownerDocument);
    await waitForStyleResolution(body.ownerDocument.defaultView);
    forceRequestedMedia(body.ownerDocument, options.mediaType ?? "screen", viewport);
    const snapshot = await snapshotElement(body, options);
    return {
      html: snapshot.clone.innerHTML,
      diagnostics: [...diagnostics, ...snapshot.diagnostics],
      ...(snapshot.page ? { page: snapshot.page } : {}),
      ...(snapshot.pageMarginBoxes ? { pageMarginBoxes: snapshot.pageMarginBoxes } : {}),
      ...(snapshot.pageRules ? { pageRules: snapshot.pageRules } : {}),
    };
  } finally {
    iframe.remove();
  }
}

/** Replaces external stylesheet links with resolver-provided inline CSS. */
async function materializeExternalStylesheets(
  root: ParentNode,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): Promise<void> {
  for (const link of root.querySelectorAll('link[rel~="stylesheet" i][href]')) {
    const source = link.getAttribute("href") ?? "";
    try {
      const url = new URL(source, options.baseUrl ?? document.baseURI);
      const resolved = await options.resourceResolver?.({ kind: "stylesheet", url });
      if (resolved === null || resolved === undefined) throw new Error("No stylesheet resource was returned by resourceResolver");
      const css = resolved instanceof Blob ? await resolved.text() : resolved;
      const style = link.ownerDocument.createElement("style");
      style.dataset.html2realpdfResolvedFrom = url.href;
      style.textContent = css;
      link.replaceWith(style);
    } catch (error) {
      if (options.resourcePolicy === "error") throw new ResourceLoadError(source, { cause: error });
      link.remove();
      diagnostics.push({
        code: "RESOURCE_OMITTED",
        severity: "warning",
        message: `Stylesheet resource was omitted: ${source}`,
        phase: "snapshot",
      });
    }
  }
}

/** Recursively clones DOM state, pseudo-content, counters, and open Shadow DOM. */
function cloneSnapshotElement(
  original: Element,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
  isSnapshotRoot: boolean,
  counters: CounterState,
  computedStyles: SnapshotStyleCache,
  canvases: CanvasMaterialization[],
  canvasOrigins?: WeakMap<HTMLCanvasElement, HTMLCanvasElement>,
  inheritedStyle?: CSSStyleDeclaration,
): Element {
  const leaveCounterScope = counters.enter(original);
  const target = original.cloneNode(false) as Element;
  try {
    const computed = computedStyles.forElement(original);
    materializeComputedStyle(original, target, options, diagnostics, isSnapshotRoot, computed, true, inheritedStyle);
    materializePseudoElement(original, target, "::before", options, diagnostics, counters, computedStyles);

    const childRoot = options.includeShadowDom && original.shadowRoot ? original.shadowRoot : original;
    for (const child of childRoot.childNodes) appendSnapshotNode(target, child, options, diagnostics, counters, computedStyles, canvases, canvasOrigins, computed);

    materializePseudoElement(original, target, "::after", options, diagnostics, counters, computedStyles);
    const materialized = materializeLiveState(original, target);
    if (original.localName === "canvas" && materialized.localName === "canvas") {
      canvases.push({
        source: canvasOrigins?.get(original as HTMLCanvasElement) ?? original as HTMLCanvasElement,
        target: materialized as HTMLCanvasElement,
      });
    }
    removeEventHandlers(materialized);
    if (childRoot !== original) materialized.setAttribute("data-html2realpdf-shadow-host", "open");
    return materialized;
  } finally {
    leaveCounterScope();
  }
}

function appendSnapshotNode(
  parent: Element,
  source: Node,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
  counters: CounterState,
  computedStyles: SnapshotStyleCache,
  canvases: CanvasMaterialization[],
  canvasOrigins?: WeakMap<HTMLCanvasElement, HTMLCanvasElement>,
  inheritedStyle?: CSSStyleDeclaration,
): void {
  if (source.nodeType === Node.TEXT_NODE) {
    parent.append(parent.ownerDocument.createTextNode(source.textContent ?? ""));
    return;
  }
  if (source.nodeType !== Node.ELEMENT_NODE) return;

  const element = source as Element;
  if (options.includeShadowDom && element.localName === "slot") {
    const slot = element as HTMLSlotElement;
    const assigned = slot.assignedNodes({ flatten: true });
    const nodes = assigned.length > 0 ? assigned : [...slot.childNodes];
    for (const node of nodes) appendSnapshotNode(parent, node, options, diagnostics, counters, computedStyles, canvases, canvasOrigins, inheritedStyle);
    return;
  }
  parent.append(cloneSnapshotElement(element, options, diagnostics, false, counters, computedStyles, canvases, canvasOrigins, inheritedStyle));
}

function forceRequestedMedia(document: Document, mediaType: MediaType, viewport: ViewportOptions): void {
  const view = document.defaultView ?? window;
  for (const stylesheet of document.styleSheets) {
    try {
      forceMediaRules(stylesheet.cssRules, mediaType, viewport, view);
    } catch {
      // CSP prevents remote stylesheets in inert snapshots. If a browser still
      // exposes a cross-origin sheet, computed styles remain available for the
      // declarations the browser was allowed to load.
    }
  }
}

function forceShadowMediaRules(root: Element, mediaType: MediaType, viewport: ViewportOptions): void {
  const visit = (element: Element): void => {
    const shadow = element.shadowRoot;
    if (shadow) {
      const view = shadow.ownerDocument.defaultView ?? window;
      for (const style of shadow.querySelectorAll("style")) {
        if (style.sheet) forceMediaRules(style.sheet.cssRules, mediaType, viewport, view);
      }
      for (const sheet of shadow.adoptedStyleSheets ?? []) forceMediaRules(sheet.cssRules, mediaType, viewport, view);
      for (const child of shadow.children) visit(child);
    }
    for (const child of element.children) visit(child);
  };
  visit(root);
}

function forceMediaRules(rules: CSSRuleList, mediaType: MediaType, viewport: ViewportOptions, view: Window): void {
  // CSSRuleList is live. Firefox can skip a following @media rule when the
  // current MediaList is mutated during iteration, so walk a stable snapshot.
  for (const rule of [...rules]) {
    if ("media" in rule && "conditionText" in rule) {
      const mediaRule = rule as CSSMediaRule;
      const matches = matchesRequestedMedia(String(mediaRule.conditionText), mediaType, viewport, view);
      mediaRule.media.mediaText = matches ? "all" : "not all";
      if (matches) forceMediaRules(mediaRule.cssRules, mediaType, viewport, view);
      continue;
    }
    if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules) {
      forceMediaRules((rule as CSSGroupingRule).cssRules, mediaType, viewport, view);
    }
  }
}

function matchesRequestedMedia(queryList: string, mediaType: MediaType, viewport: ViewportOptions, view: Window): boolean {
  return splitMediaQueries(queryList).some((query) => matchesSingleMediaQuery(query, mediaType, viewport, view));
}

function splitMediaQueries(input: string): string[] {
  const queries: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < input.length; index += 1) {
    if (input[index] === "(") depth += 1;
    else if (input[index] === ")") depth = Math.max(depth - 1, 0);
    else if (input[index] === "," && depth === 0) {
      queries.push(input.slice(start, index));
      start = index + 1;
    }
  }
  queries.push(input.slice(start));
  return queries;
}

function matchesSingleMediaQuery(input: string, mediaType: MediaType, viewport: ViewportOptions, view: Window): boolean {
  let query = input.trim().toLowerCase();
  if (!query) return false;
  let negate = false;
  if (query.startsWith("not ")) {
    negate = true;
    query = query.slice(4).trim();
  } else if (query.startsWith("only ")) {
    query = query.slice(5).trim();
  }

  const typeMatch = query.match(/^(all|screen|print)\b/);
  if (!typeMatch) return matchesViewportMediaFeatures(input, viewport) ?? view.matchMedia(input).matches;
  const requestedTypeMatches = typeMatch[1] === "all" || typeMatch[1] === mediaType;
  let remainder = query.slice(typeMatch[0].length).trim();
  if (remainder.startsWith("and ")) remainder = remainder.slice(4).trim();
  const featureMatches = !remainder || (matchesViewportMediaFeatures(remainder, viewport) ?? view.matchMedia(remainder).matches);
  const matches = requestedTypeMatches && featureMatches;
  return negate ? !matches : matches;
}

function matchesViewportMediaFeatures(input: string, viewport: ViewportOptions): boolean | null {
  const conditions = input.toLowerCase().split(/\s+and\s+/).map((condition) => condition.trim()).filter(Boolean);
  if (conditions.length === 0) return true;
  for (const condition of conditions) {
    const dimension = condition.match(/^\((min|max)-(width|height)\s*:\s*([+-]?(?:\d+\.?\d*|\.\d+))(px|em|rem)\)$/);
    if (dimension) {
      const factor = dimension[4] === "px" ? 1 : 16;
      const expected = Number.parseFloat(dimension[3] ?? "0") * factor;
      const actual = dimension[2] === "width" ? viewport.width : viewport.height;
      if (dimension[1] === "min" ? actual < expected : actual > expected) return false;
      continue;
    }
    const orientation = condition.match(/^\(orientation\s*:\s*(portrait|landscape)\)$/);
    if (orientation) {
      const actual = viewport.width > viewport.height ? "landscape" : "portrait";
      if (actual !== orientation[1]) return false;
      continue;
    }
    return null;
  }
  return true;
}

function isRefLike(source: Exclude<HtmlSource, string>): source is { readonly current: Element | null } {
  return !(source instanceof Element) && "current" in source;
}

interface CounterOperation {
  name: string;
  value: number;
}

interface CounterInstance {
  name: string;
  creator: CounterNode;
  value: number;
}

interface CounterNode {
  parent: CounterNode | null;
  previousSibling: CounterNode | null;
  counters: CounterInstance[];
}

/** Reuses stable computed declarations across counter and clone traversals. */
class SnapshotStyleCache {
  readonly #elements = new Map<Element, CSSStyleDeclaration>();
  readonly #pseudos = new Map<Element, Partial<Record<"::before" | "::after", CSSStyleDeclaration>>>();

  forElement(element: Element): CSSStyleDeclaration {
    const cached = this.#elements.get(element);
    if (cached) return cached;
    const computed = (element.ownerDocument.defaultView ?? window).getComputedStyle(element);
    this.#elements.set(element, computed);
    return computed;
  }

  forPseudo(element: Element, pseudo: "::before" | "::after"): CSSStyleDeclaration {
    const cached = this.#pseudos.get(element)?.[pseudo];
    if (cached) return cached;
    const computed = (element.ownerDocument.defaultView ?? window).getComputedStyle(element, pseudo);
    const pseudos = this.#pseudos.get(element) ?? {};
    pseudos[pseudo] = computed;
    this.#pseudos.set(element, pseudos);
    return computed;
  }
}

/**
 * Models CSS counter scope over the live tree before pseudo-elements become
 * synthetic text nodes in the flat renderer input.
 */
class CounterState {
  readonly #elements = new Map<Element, CounterNode>();
  readonly #pseudos = new Map<Element, Partial<Record<"::before" | "::after", CounterNode>>>();
  #active: readonly CounterInstance[] = [];
  #lastNode: CounterNode | null = null;

  static forSnapshotRoot(root: Element, includeShadowDom: boolean, computedStyles: SnapshotStyleCache): CounterState {
    const state = new CounterState(computedStyles);
    const treeRoot = root.ownerDocument.documentElement;
    if (treeRoot?.contains(root)) state.buildElement(treeRoot, null, null, includeShadowDom, false);
    else state.buildElement(root, null, null, includeShadowDom, false);
    return state;
  }

  private constructor(private readonly computedStyles: SnapshotStyleCache) {}

  enter(element: Element): () => void {
    const previous = this.#active;
    this.#active = this.#elements.get(element)?.counters ?? [];
    return () => {
      this.#active = previous;
    };
  }

  enterPseudo(element: Element, pseudo: "::before" | "::after"): () => void {
    const previous = this.#active;
    this.#active = this.#pseudos.get(element)?.[pseudo]?.counters ?? previous;
    return () => {
      this.#active = previous;
    };
  }

  current(name: string): number {
    return findInnermostCounter(this.#active, name)?.value ?? 0;
  }

  values(name: string): readonly number[] {
    const values = this.#active.filter((counter) => counter.name === name).map((counter) => counter.value);
    return values.length ? values : [0];
  }

  private buildElement(
    element: Element,
    parent: CounterNode | null,
    previousSibling: CounterNode | null,
    includeShadowDom: boolean,
    suppressed: boolean,
  ): CounterNode {
    const node = this.createNode(parent, previousSibling);
    this.#elements.set(element, node);
    const computed = this.computedStyles.forElement(element);
    const hidden = suppressed || computed.getPropertyValue("display") === "none";
    if (!hidden) applyCounterProperties(node, computed);
    this.#lastNode = node;

    let childSibling: CounterNode | null = null;
    const before = this.buildPseudo(element, "::before", node, childSibling, hidden);
    if (before) childSibling = before;
    for (const child of counterChildren(element, includeShadowDom)) {
      childSibling = this.buildElement(child, node, childSibling, includeShadowDom, hidden);
    }
    this.buildPseudo(element, "::after", node, childSibling, hidden);
    return node;
  }

  private buildPseudo(
    element: Element,
    pseudo: "::before" | "::after",
    parent: CounterNode,
    previousSibling: CounterNode | null,
    suppressed: boolean,
  ): CounterNode | null {
    if (suppressed || isReplacedOrControl(element)) return null;
    const computed = this.computedStyles.forPseudo(element, pseudo);
    const content = computed.getPropertyValue("content").trim();
    if (!content || content === "none" || content === "normal" || computed.getPropertyValue("display") === "none") return null;
    const node = this.createNode(parent, previousSibling);
    applyCounterProperties(node, computed);
    const pseudos = this.#pseudos.get(element) ?? {};
    pseudos[pseudo] = node;
    this.#pseudos.set(element, pseudos);
    this.#lastNode = node;
    return node;
  }

  private createNode(parent: CounterNode | null, previousSibling: CounterNode | null): CounterNode {
    const counters = parent ? cloneCounters(parent.counters) : [];
    if (previousSibling) {
      for (const counter of previousSibling.counters) {
        if (!counters.some((candidate) => candidate.name === counter.name)) counters.push({ ...counter });
      }
    }
    if (this.#lastNode) {
      for (const source of this.#lastNode.counters) {
        const target = counters.find((candidate) => candidate.name === source.name && candidate.creator === source.creator);
        if (target) target.value = source.value;
      }
    }
    return { parent, previousSibling, counters };
  }
}

function counterChildren(element: Element, includeShadowDom: boolean): Element[] {
  if (includeShadowDom && element.localName === "slot") {
    const assigned = (element as HTMLSlotElement).assignedElements({ flatten: true });
    return assigned.length ? assigned : [...element.children];
  }
  if (includeShadowDom && element.shadowRoot) return [...element.shadowRoot.children];
  return [...element.children];
}

function cloneCounters(counters: readonly CounterInstance[]): CounterInstance[] {
  return counters.map((counter) => ({ ...counter }));
}

function findInnermostCounter(counters: readonly CounterInstance[], name: string): CounterInstance | undefined {
  for (let index = counters.length - 1; index >= 0; index -= 1) {
    if (counters[index]?.name === name) return counters[index];
  }
  return undefined;
}

function applyCounterProperties(node: CounterNode, computed: CSSStyleDeclaration): void {
  const resets = parseCounterOperations(computed.getPropertyValue("counter-reset"), 0);
  for (let index = 0; index < resets.length; index += 1) {
    const operation = resets[index];
    if (!operation || resets.slice(index + 1).some((candidate) => candidate.name === operation.name)) continue;
    instantiateCounter(node, operation.name, operation.value);
  }
  for (const operation of parseCounterOperations(computed.getPropertyValue("counter-increment"), 1)) {
    const counter = findInnermostCounter(node.counters, operation.name) ?? instantiateCounter(node, operation.name, 0);
    counter.value += operation.value;
  }
  for (const operation of parseCounterOperations(computed.getPropertyValue("counter-set"), 0)) {
    const counter = findInnermostCounter(node.counters, operation.name) ?? instantiateCounter(node, operation.name, 0);
    counter.value = operation.value;
  }
}

function instantiateCounter(node: CounterNode, name: string, value: number): CounterInstance {
  const innermost = findInnermostCounter(node.counters, name);
  if (innermost && (innermost.creator === node || innermost.creator.parent === node.parent)) {
    node.counters.splice(node.counters.indexOf(innermost), 1);
  }
  const counter = { name, creator: node, value };
  node.counters.push(counter);
  return counter;
}

function parseCounterOperations(value: string, defaultValue: number): CounterOperation[] {
  const normalized = value.trim();
  if (!normalized || normalized === "none") return [];
  const tokens = normalized.split(/\s+/);
  const operations: CounterOperation[] = [];
  for (let index = 0; index < tokens.length;) {
    const name = tokens[index++];
    if (!name || name.startsWith("reversed(") || name === "none") return [];
    let counterValue = defaultValue;
    const explicitValue = tokens[index];
    if (explicitValue && /^[+-]?\d+$/.test(explicitValue)) {
      counterValue = Number.parseInt(explicitValue, 10);
      index += 1;
    }
    operations.push({ name, value: counterValue });
  }
  return operations;
}

/**
 * Freezes the supported computed-style subset while retaining authored values
 * needed later for paged and positioned layout decisions.
 */
function materializeComputedStyle(
  original: Element,
  target: Element,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
  isSnapshotRoot: boolean,
  computedStyle?: CSSStyleDeclaration,
  preserveAuthoredInsets = false,
  inheritedStyle?: CSSStyleDeclaration,
): void {
  const view = original.ownerDocument.defaultView ?? window;
  const computed = computedStyle ?? view.getComputedStyle(original);
  const display = normalizeComputedDisplay(original, computed.getPropertyValue("display"));
  const position = computed.getPropertyValue("position");
  const floatValue = computed.getPropertyValue("float");

  if (!SUPPORTED_DISPLAY.has(display) || (["flex", "inline-flex", "grid", "inline-grid"].includes(display) && !usesWebLayout(options))) {
    throw new UnsupportedCssError(`display:${display} is outside the document/report layout profile`);
  }
  if (position !== "static" && !usesWebLayout(options)) {
    throw new UnsupportedCssError(`position:${position} is outside the document/report layout profile`);
  }
  if (floatValue !== "none" && !usesWebLayout(options)) {
    throw new UnsupportedCssError(`float:${floatValue} is outside the document/report layout profile`);
  }
  const transformValue = computed.getPropertyValue("transform");
  if (transformValue && transformValue !== "none" && !usesWebLayout(options)) {
    reportUnsupportedCss("transform", options, diagnostics);
  } else if (transformValue.startsWith("matrix3d(")) {
    reportUnsupportedCss("transform", options, diagnostics);
  }

  if (!isSvgElement(original)) {
    const unsupportedComputed = [
      ["filter", computed.getPropertyValue("filter"), "none", false],
      // PDF output paints source-over; a dropped blend mode must be reported
      // rather than silently painting a multiply/overlay layer opaquely.
      ["mix-blend-mode", computed.getPropertyValue("mix-blend-mode"), "normal", false],
      ["background-image", computed.getPropertyValue("background-image"), "none", true],
      ["box-shadow", computed.getPropertyValue("box-shadow"), "none", true],
      ["text-shadow", computed.getPropertyValue("text-shadow"), "none", true],
    ] as const;
    for (const [property, value, initial, webSupported] of unsupportedComputed) {
      if (value && value !== initial && (!webSupported || !usesWebLayout(options)) && !/^0px(?: 0px){0,3}$/.test(value)) {
        reportUnsupportedCss(property, options, diagnostics);
      }
    }
  }

  const declarations: string[] = [];
  let authoredInsets: ReturnType<typeof authoredInsetOverrides> = undefined;
  if (preserveAuthoredInsets && position !== "static") {
    authoredInsets = authoredInsetOverrides(original, computed, view);
  }

  let properties: readonly string[] = SUPPORTED_COMPUTED_PROPERTIES;
  if (isSvgElement(original)) {
    properties = [...SUPPORTED_COMPUTED_PROPERTIES, ...SVG_COMPUTED_PROPERTIES];
  }

  // Pseudo-elements share their host's geometry, so only real elements can
  // freeze the parent tracks a subgrid spans.
  const isPseudo = target.hasAttribute("data-html2realpdf-pseudo");
  const subgridOverrides = isPseudo ? new Map<string, string>() : resolveSubgridOverrides(original, computed, view, options, diagnostics);

  for (const property of properties) {
    let value = computed.getPropertyValue(property);
    let authoredFlowDimension = "";

    if (subgridOverrides.has(property)) {
      declarations.push(`${property}:${subgridOverrides.get(property)!}`);
      continue;
    }

    if (property === "display") {
      value = display;
    } else if (property === "page") {
      const nativePage = value.trim();
      const mirroredPage = computed.getPropertyValue(AUTHORED_PAGE_MIRROR).trim();
      if (nativePage && nativePage !== "auto") {
        value = nativePage;
      } else if (mirroredPage) {
        value = mirroredPage;
      } else {
        value = nativePage;
      }
    } else {
      let authoredAutoMargin = "";
      if (isFlowDimension(property)) {
        authoredFlowDimension = computed.getPropertyValue(AUTHORED_FLOW_DIMENSION_MIRRORS[property]).trim();
      }
      if (isAutoMargin(property)) {
        authoredAutoMargin = computed.getPropertyValue(AUTHORED_AUTO_MARGIN_MIRRORS[property]).trim();
      }

      if (options.layoutContext === "page" && authoredAutoMargin === "auto") {
        value = "auto";
      } else if (authoredFlowDimension.endsWith("%")) {
        value = authoredFlowDimension;
      } else if (authoredInsets && property in authoredInsets) {
        value = authoredInsets[property as keyof typeof authoredInsets]!;
      }
    }

    if (isFlowDimension(property)) {
      if (authoredFlowDimension === "auto" || !shouldMaterializeFlowDimension(original, property, isSnapshotRoot, options.layoutContext)) continue;
    }
    // A fully transparent background has no paint effect. Omitting it keeps
    // the display list compact while semi-transparent colors retain real PDF
    // alpha through ExtGState.
    if (property === "background-color" && isFullyTransparentColor(value)) continue;
    if (!isFlowDimension(property) && isRedundantComputedValue(original, property, value, inheritedStyle)) continue;
    if (value) declarations.push(`${property}:${value}`);
  }
  target.setAttribute("style", declarations.join(";"));
}

/**
 * The native Grid formatter has no subgrid. A subgrid uses its parent's
 * tracks, so the snapshot freezes the parent tracks it spans as explicit
 * lengths. Columns keep the browser's used sizes; rows keep them as minimums
 * so native text that measures slightly taller can still grow. A subgrid
 * whose tracks cannot be identified is reported and falls back to `none`.
 */
function resolveSubgridOverrides(
  original: Element,
  computed: CSSStyleDeclaration,
  view: Window,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): Map<string, string> {
  const overrides = new Map<string, string>();
  for (const axis of ["columns", "rows"] as const) {
    const property = axis === "columns" ? "grid-template-columns" : "grid-template-rows";
    if (!/^subgrid\b/i.test(computed.getPropertyValue(property).trim())) continue;

    const resolved = subgridTracks(original, computed, view, axis);
    if (!resolved) {
      reportUnsupportedCss(`${property}:subgrid`, options, diagnostics);
      overrides.set(property, "none");
      continue;
    }
    overrides.set(property, resolved.tracks);
    if (resolved.gap !== null) overrides.set(axis === "columns" ? "column-gap" : "row-gap", resolved.gap);
  }
  return overrides;
}

function subgridTracks(
  original: Element,
  computed: CSSStyleDeclaration,
  view: Window,
  axis: "columns" | "rows",
): { tracks: string; gap: string | null } | null {
  const parent = original.parentElement;
  if (!parent) return null;
  const parentStyle = view.getComputedStyle(parent);
  if (!/grid$/.test(parentStyle.getPropertyValue("display"))) return null;
  if (axis === "columns" && parentStyle.getPropertyValue("direction") === "rtl") return null;

  // Grid containers report their used track sizes; line names are skipped.
  const rawTracks = parentStyle.getPropertyValue(axis === "columns" ? "grid-template-columns" : "grid-template-rows");
  const sizes: number[] = [];
  for (const token of rawTracks.replace(/\[[^\]]*\]/g, " ").trim().split(/\s+/).filter(Boolean)) {
    const match = token.match(/^(\d+(?:\.\d+)?(?:e[+-]?\d+)?)px$/i);
    if (!match) return null;
    sizes.push(Number.parseFloat(match[1]!));
  }
  if (sizes.length === 0) return null;

  const gapProperty = axis === "columns" ? "column-gap" : "row-gap";
  const parentGap = Number.parseFloat(parentStyle.getPropertyValue(gapProperty)) || 0;
  const start = axis === "columns" ? "left" : "top";
  const end = axis === "columns" ? "right" : "bottom";
  const parentRect = parent.getBoundingClientRect();
  const rect = original.getBoundingClientRect();
  const pixels = (style: CSSStyleDeclaration, property: string) => Number.parseFloat(style.getPropertyValue(property)) || 0;
  const contentStart = parentRect[start] + pixels(parentStyle, `border-${start}-width`) + pixels(parentStyle, `padding-${start}`);
  const startEdges = pixels(computed, `margin-${start}`) + pixels(computed, `border-${start}-width`) + pixels(computed, `padding-${start}`);
  const endEdges = pixels(computed, `margin-${end}`) + pixels(computed, `border-${end}-width`) + pixels(computed, `padding-${end}`);
  const areaStart = rect[start] - pixels(computed, `margin-${start}`);
  const areaEnd = rect[end] + pixels(computed, `margin-${end}`);

  // Track lines from the parent's content edge; content-distribution offsets
  // other than `normal`/`start` make the match fail and fall back.
  const trackStarts: number[] = [];
  let cursor = contentStart;
  for (const size of sizes) {
    trackStarts.push(cursor);
    cursor += size + parentGap;
  }
  const tolerance = 1;
  const first = trackStarts.findIndex((line) => Math.abs(line - areaStart) <= tolerance);
  if (first < 0) return null;
  let last = -1;
  for (let index = first; index < sizes.length; index += 1) {
    if (Math.abs(trackStarts[index]! + sizes[index]! - areaEnd) <= tolerance) last = index;
  }
  if (last < 0) return null;

  // The subgrid's own margin, border, and padding shrink its edge tracks.
  const spanned = sizes.slice(first, last + 1);
  spanned[0] = Math.max(spanned[0]! - startEdges, 0);
  spanned[spanned.length - 1] = Math.max(spanned[spanned.length - 1]! - endEdges, 0);
  const tracks = spanned
    .map((size) => (axis === "columns" ? `${size}px` : `minmax(${size}px, auto)`))
    .join(" ");
  const ownGap = computed.getPropertyValue(gapProperty).trim();
  return { tracks, gap: ownGap === "normal" ? `${parentGap}px` : null };
}

type InsetProperty = "top" | "right" | "bottom" | "left";

function authoredInsetOverrides(
  element: Element,
  computed: CSSStyleDeclaration,
  view: Window,
): Partial<Record<InsetProperty, string>> | undefined {
  const authored = new Set<InsetProperty>();
  if ("style" in element) collectInsetDeclarations((element as HTMLElement | SVGElement).style, authored);

  const stylesheets = [...element.ownerDocument.styleSheets, ...(element.ownerDocument.adoptedStyleSheets ?? [])];
  for (const stylesheet of stylesheets) {
    try {
      collectMatchedInsetRules(element, stylesheet.cssRules, view, authored);
    } catch {
      // Cross-origin sheets do not expose their rules. The computed fallback
      // remains available, but authored-side recovery cannot inspect them.
    }
  }

  const result: Partial<Record<"top" | "right" | "bottom" | "left", string>> = {};
  if (authored.has("top") || authored.has("bottom")) {
    result.top = authored.has("top") ? computed.getPropertyValue("top") : "auto";
    result.bottom = authored.has("bottom") ? computed.getPropertyValue("bottom") : "auto";
  }
  if (authored.has("left") || authored.has("right")) {
    result.left = authored.has("left") ? computed.getPropertyValue("left") : "auto";
    result.right = authored.has("right") ? computed.getPropertyValue("right") : "auto";
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function collectMatchedInsetRules(
  element: Element,
  rules: CSSRuleList,
  view: Window,
  authored: Set<InsetProperty>,
): void {
  for (const rule of [...rules]) {
    if (rule.type === CSS_STYLE_RULE && "selectorText" in rule && "style" in rule) {
      try {
        if (element.matches(String(rule.selectorText))) {
          collectInsetDeclarations((rule as CSSStyleRule).style, authored);
        }
      } catch {
        // A selector unsupported by Element.matches cannot contribute to the
        // browser's matched rule set for this snapshot element.
      }
      continue;
    }
    if (!("cssRules" in rule) || !(rule as CSSGroupingRule).cssRules) continue;
    if (rule.type === CSS_MEDIA_RULE && "conditionText" in rule && !view.matchMedia(String(rule.conditionText)).matches) continue;
    if (rule.type === CSS_SUPPORTS_RULE && "conditionText" in rule && !CSS.supports(String(rule.conditionText))) continue;
    collectMatchedInsetRules(element, (rule as CSSGroupingRule).cssRules, view, authored);
  }
}

function collectInsetDeclarations(style: CSSStyleDeclaration, authored: Set<InsetProperty>): void {
  for (const property of ["top", "right", "bottom", "left"] as const) {
    if (style.getPropertyValue(property).trim()) authored.add(property);
  }
}

function materializePseudoElement(
  original: Element,
  target: Element,
  pseudo: "::before" | "::after",
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
  counters: CounterState,
  computedStyles: SnapshotStyleCache,
): void {
  if (isReplacedOrControl(original)) return;
  const computed = computedStyles.forPseudo(original, pseudo);
  const rawContent = computed.getPropertyValue("content").trim();
  if (!rawContent || rawContent === "none" || rawContent === "normal") return;
  const leaveCounterScope = counters.enterPseudo(original, pseudo);
  try {
    const content = resolveGeneratedContent(rawContent, original, counters);
    if (content === null) {
      reportUnsupportedCss(`content:${rawContent}`, options, diagnostics);
      return;
    }

    const synthetic = target.ownerDocument.createElement("span");
    synthetic.dataset.html2realpdfPseudo = pseudo.slice(2);
    synthetic.textContent = content;
    materializeComputedStyle(original, synthetic, options, diagnostics, false, computed, false, computedStyles.forElement(original));
    target.append(synthetic);
  } finally {
    leaveCounterScope();
  }
}

function resolveGeneratedContent(value: string, original: Element, counters: CounterState): string | null {
  let output = "";
  let index = 0;
  while (index < value.length) {
    while (/\s/.test(value[index] ?? "")) index += 1;
    if (index >= value.length) break;
    const quote = value[index];
    if (quote === '"' || quote === "'") {
      const parsed = consumeCssString(value, index, quote);
      if (!parsed) return null;
      output += parsed.value;
      index = parsed.next;
      continue;
    }
    if (value.startsWith("attr(", index)) {
      const parsed = consumeCssFunction(value, index, "attr");
      if (!parsed) return null;
      const name = parsed.value.trim().split(/\s+/)[0];
      if (!name) return null;
      output += original.getAttribute(name) ?? "";
      index = parsed.next;
      continue;
    }
    if (value.startsWith("counter(", index) || value.startsWith("counters(", index)) {
      const plural = value.startsWith("counters(", index);
      const parsed = consumeCssFunction(value, index, plural ? "counters" : "counter");
      if (!parsed) return null;
      const formatted = resolveCounterFunction(parsed.value, plural, counters);
      if (formatted === null) return null;
      output += formatted;
      index = parsed.next;
      continue;
    }
    if (value.startsWith("open-quote", index) || value.startsWith("close-quote", index)) {
      output += value.startsWith("open-quote", index) ? "\u201c" : "\u201d";
      index += value.startsWith("open-quote", index) ? 10 : 11;
      continue;
    }
    if (value.startsWith("no-open-quote", index)) {
      index += 13;
      continue;
    }
    if (value.startsWith("no-close-quote", index)) {
      index += 14;
      continue;
    }
    return null;
  }
  return output;
}

function consumeCssFunction(source: string, start: number, name: string): { value: string; next: number } | null {
  const prefix = `${name}(`;
  if (!source.startsWith(prefix, start)) return null;
  const valueStart = start + prefix.length;
  let depth = 1;
  let index = valueStart;
  while (index < source.length) {
    const character = source[index];
    if (character === '"' || character === "'") {
      const parsed = consumeCssString(source, index, character);
      if (!parsed) return null;
      index = parsed.next;
      continue;
    }
    if (character === "\\") {
      index = Math.min(index + 2, source.length);
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return { value: source.slice(valueStart, index), next: index + 1 };
    }
    index += 1;
  }
  return null;
}

function resolveCounterFunction(value: string, plural: boolean, counters: CounterState): string | null {
  const argumentsList = splitCssFunctionArguments(value);
  const name = argumentsList[0]?.trim();
  if (!name) return null;
  const separator = plural ? parseCssStringArgument(argumentsList[1] ?? "") : "";
  if (plural && separator === null) return null;
  const styleIndex = plural ? 2 : 1;
  const style = argumentsList[styleIndex]?.trim() || "decimal";
  const values = plural ? counters.values(name) : [counters.current(name)];
  const formatted = values.map((counterValue) => formatCounterValue(counterValue, style));
  if (formatted.some((counterValue) => counterValue === null)) return null;
  return formatted.join(separator ?? "");
}

function splitCssFunctionArguments(value: string): string[] {
  const argumentsList: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < value.length) {
    const character = value[index];
    if (character === '"' || character === "'") {
      const parsed = consumeCssString(value, index, character);
      if (!parsed) return [];
      index = parsed.next;
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(depth - 1, 0);
    else if (character === "," && depth === 0) {
      argumentsList.push(value.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  argumentsList.push(value.slice(start));
  return argumentsList;
}

function parseCssStringArgument(value: string): string | null {
  const normalized = value.trim();
  const quote = normalized[0];
  if (quote !== '"' && quote !== "'") return null;
  const parsed = consumeCssString(normalized, 0, quote);
  return parsed && normalized.slice(parsed.next).trim() === "" ? parsed.value : null;
}

function formatCounterValue(value: number, style: string): string | null {
  switch (style.toLowerCase()) {
    case "decimal":
      return String(value);
    case "decimal-leading-zero": {
      const sign = value < 0 ? "-" : "";
      return `${sign}${String(Math.abs(value)).padStart(2, "0")}`;
    }
    case "lower-alpha":
    case "lower-latin":
      return formatAlphabeticCounter(value, false);
    case "upper-alpha":
    case "upper-latin":
      return formatAlphabeticCounter(value, true);
    case "lower-roman":
      return formatRomanCounter(value, false);
    case "upper-roman":
      return formatRomanCounter(value, true);
    default:
      return null;
  }
}

function formatAlphabeticCounter(value: number, uppercase: boolean): string {
  if (value <= 0) return String(value);
  let output = "";
  let remaining = value;
  while (remaining > 0) {
    remaining -= 1;
    output = String.fromCharCode((uppercase ? 65 : 97) + remaining % 26) + output;
    remaining = Math.floor(remaining / 26);
  }
  return output;
}

function formatRomanCounter(value: number, uppercase: boolean): string {
  if (value <= 0 || value >= 4000) return String(value);
  const symbols: readonly [number, string][] = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"],
    [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let output = "";
  let remaining = value;
  for (const [amount, symbol] of symbols) {
    while (remaining >= amount) {
      output += symbol;
      remaining -= amount;
    }
  }
  return uppercase ? output : output.toLowerCase();
}

function consumeCssString(source: string, start: number, quote: string): { value: string; next: number } | null {
  let value = "";
  let index = start + 1;
  while (index < source.length) {
    const character = source[index];
    if (character === quote) return { value, next: index + 1 };
    if (character !== "\\") {
      value += character;
      index += 1;
      continue;
    }
    index += 1;
    const hex = source.slice(index).match(/^[0-9a-fA-F]{1,6}/)?.[0];
    if (hex) {
      value += String.fromCodePoint(Number.parseInt(hex, 16));
      index += hex.length;
      if (/\s/.test(source[index] ?? "")) index += 1;
    } else if (index < source.length) {
      value += source[index];
      index += 1;
    }
  }
  return null;
}

function isFlowDimension(property: string): property is FlowDimensionProperty {
  return property in AUTHORED_FLOW_DIMENSION_MIRRORS;
}

function isAutoMargin(property: string): property is AutoMarginProperty {
  return property in AUTHORED_AUTO_MARGIN_MIRRORS;
}

function shouldMaterializeFlowDimension(
  original: Element,
  property: string,
  isSnapshotRoot: boolean,
  layoutContext: LayoutContext | undefined,
): boolean {
  if (property === "width" && isSnapshotRoot && layoutContext !== "page") return true;
  if (isReplacedOrControl(original)) return true;
  return hasAuthoredProperty(original, property);
}

function isReplacedOrControl(original: Element): boolean {
  return isSvgElement(original) || new Set([
    "img", "canvas", "input", "textarea", "select", "button", "progress", "meter",
  ]).has(original.localName);
}

function hasAuthoredProperty(element: Element, property: string): boolean {
  const inlineStyle = (element as HTMLElement).style;
  if (inlineStyle?.getPropertyValue(property)) return true;

  const root = element.getRootNode();
  if (root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && "host" in root) {
    const shadowRoot = root as ShadowRoot;
    for (const style of shadowRoot.querySelectorAll("style")) {
      try {
        if (style.sheet && rulesAuthorProperty(style.sheet.cssRules, element, property)) return true;
      } catch {
        // A malformed shadow stylesheet does not invalidate the snapshot.
      }
    }
    for (const sheet of shadowRoot.adoptedStyleSheets ?? []) {
      try {
        if (rulesAuthorProperty(sheet.cssRules, element, property)) return true;
      } catch {
        // Keep inspecting other authored sources.
      }
    }
  }

  for (const sheet of element.ownerDocument.styleSheets) {
    try {
      if (rulesAuthorProperty(sheet.cssRules, element, property)) return true;
    } catch {
      // Cross-origin stylesheets cannot expose cssRules. The computed snapshot
      // remains usable; only an authored fixed flow dimension may be omitted.
    }
  }
  return false;
}

function rulesAuthorProperty(rules: CSSRuleList, element: Element, property: string): boolean {
  for (const rule of rules) {
    if ("selectorText" in rule && "style" in rule) {
      const styleRule = rule as CSSStyleRule;
      try {
        if (styleRule.style.getPropertyValue(property) && element.matches(styleRule.selectorText)) return true;
      } catch {
        // Ignore selectors that Element.matches cannot evaluate in this context.
      }
      continue;
    }
    if ("cssRules" in rule && rule.cssRules) {
      const nestedRules = (rule as CSSGroupingRule).cssRules;
      const condition = "conditionText" in rule ? String(rule.conditionText) : "";
      const view = element.ownerDocument.defaultView ?? window;
      if (condition && !view.matchMedia(condition).matches) continue;
      if (rulesAuthorProperty(nestedRules, element, property)) return true;
    }
  }
  return false;
}

function normalizeComputedDisplay(original: Element, display: string): string {
  switch (display) {
    case "flow-root":
      return original.localName === "button" ? "inline-block" : "block";
    default:
      return display;
  }
}

function isFullyTransparentColor(value: string): boolean {
  const normalized = value.replace(/\s+/g, "").toLowerCase();
  return normalized === "transparent" || /^rgba\([^,]+,[^,]+,[^,]+,0(?:\.0+)?\)$/.test(normalized);
}

function isRedundantComputedValue(
  element: Element,
  property: string,
  value: string,
  inheritedStyle?: CSSStyleDeclaration,
): boolean {
  const normalized = value.trim();
  if (!normalized) return true;
  if (hasNativeUserAgentDefault(element, property)) return false;
  if (inheritedStyle && INHERITED_SNAPSHOT_ELISION.has(property)) {
    if (normalized === inheritedStyle.getPropertyValue(property).trim()) return true;
  }
  return NATIVE_INITIAL_COMPUTED_VALUES[property]?.includes(normalized) === true;
}

/** Keeps browser resets that override the renderer's intentional HTML defaults. */
function hasNativeUserAgentDefault(element: Element, property: string): boolean {
  const tag = element.localName;
  if ((property === "margin-top" || property === "margin-bottom") && /^(?:h[1-6]|p|ul|ol)$/.test(tag)) return true;
  if (property === "font-size" && /^h[1-6]$/.test(tag)) return true;
  if (property === "font-weight" && tag === "strong") return true;
  if (property === "font-style" && tag === "em") return true;
  if (property === "color" && tag === "a") return true;
  return property === "padding-left" && (tag === "ul" || tag === "ol");
}

/** Preserves supported inline SVG as vector resources or applies scoped fallback. */
async function materializeInlineSvgs(
  root: ParentNode,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): Promise<ReadonlySet<HTMLImageElement>> {
  const replacements = new Set<HTMLImageElement>();
  const svgs = [...root.querySelectorAll("svg")];
  if (root.nodeType === Node.ELEMENT_NODE && isSvgElement(root as Element) && (root as Element).localName === "svg") {
    svgs.unshift(root as SVGSVGElement);
  }
  for (const svg of svgs) {
    if (!svg.isConnected && !svg.parentNode && svg !== root) continue;
    try {
      if (!svg.hasAttribute("xmlns")) svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      if (options.fallback !== "rasterize-subtree") omitOuterSvgBoxEffects(svg, options, diagnostics);
      const unsupportedReason = vectorSvgUnsupportedReason(svg);
      const source = serializeVectorSvg(svg);
      const replacement = svg.ownerDocument.createElement("img");
      for (const attribute of svg.attributes) {
        if (attribute.name === "style") {
          replacement.setAttribute("style", stripStyleProperties(attribute.value, SVG_COMPUTED_PROPERTIES));
        } else if (attribute.name !== "xmlns") {
          replacement.setAttribute(attribute.name, attribute.value);
        }
      }
      setSvgIntrinsicSize(svg, replacement);
      if (unsupportedReason === null) {
        replacement.src = await blobToDataUrl(new Blob([source], { type: "image/svg+xml" }));
      } else {
        if (options.fallback === "error") {
          throw new UnsupportedCssError(`Inline SVG requires subtree rasterization: ${unsupportedReason}`);
        }
        replacement.src = await rasterizeBlobToPng(new Blob([source], { type: "image/svg+xml" }), SVG_RASTER_SCALE);
        diagnostics.push({
          code: "CSS_SUBTREE_RASTERIZED",
          severity: "warning",
          message: `Inline SVG was rasterized because native vector paint does not support ${unsupportedReason}`,
          nodePath: snapshotNodePath(svg, root),
          phase: "paint",
          fallback: "rasterized-subtree",
        });
      }
      replacement.alt = svg.getAttribute("aria-label") ?? "";
      svg.replaceWith(replacement);
      replacements.add(replacement);
    } catch (error) {
      if (error instanceof UnsupportedCssError) throw error;
      if (options.resourcePolicy === "error") throw new ResourceLoadError("inline SVG", { cause: error });
      svg.remove();
      diagnostics.push({
        code: "RESOURCE_OMITTED",
        severity: "warning",
        message: "Inline SVG resource was omitted",
      });
    }
  }
  return replacements;
}

/**
 * CSS `filter` and `mix-blend-mode` on the outer `<svg>` box are box effects,
 * like on any HTML element. Without an explicit rasterization opt-in they are
 * reported through the unsupported-CSS policy and omitted, so a decorative
 * drop-shadow keeps the SVG vector instead of failing the whole document.
 */
function omitOuterSvgBoxEffects(svg: SVGSVGElement, options: SnapshotOptions, diagnostics: Diagnostic[]): void {
  for (const property of ["filter", "mix-blend-mode"] as const) {
    const value = svg.style.getPropertyValue(property);
    if (!value || !svgUnsupportedPropertyIsActive(property, value)) continue;
    reportUnsupportedCss(property, options, diagnostics);
    // Edit the attribute text: CSSOM removal re-serializes the declaration
    // block and folds `marker-*` longhands into an unsupported `marker`.
    svg.setAttribute("style", stripStyleProperties(svg.getAttribute("style") ?? "", [property]));
  }
}

function serializeVectorSvg(source: SVGSVGElement): string {
  const svg = source.cloneNode(true) as SVGSVGElement;
  for (const element of [svg, ...svg.querySelectorAll<SVGElement>("*")]) {
    const style = element.getAttribute("style");
    if (!style) continue;
    const declarations = style.split(";").filter((declaration) => {
      const colon = declaration.indexOf(":");
      return colon >= 0 && SVG_SERIALIZED_STYLE_PROPERTIES.has(declaration.slice(0, colon).trim().toLowerCase());
    });
    if (declarations.length > 0) element.setAttribute("style", declarations.join(";"));
    else element.removeAttribute("style");
  }
  return new XMLSerializer().serializeToString(svg).replace(
    /url\(\s*(?:&quot;|&apos;)(#[A-Za-z_][\w:.-]*)(?:&quot;|&apos;)\s*\)/gi,
    "url($1)",
  );
}

function stripStyleProperties(style: string, properties: readonly string[]): string {
  const omitted = new Set(properties);
  return style.split(";").filter((declaration) => {
    const colon = declaration.indexOf(":");
    return colon < 0 || !omitted.has(declaration.slice(0, colon).trim().toLowerCase());
  }).join(";");
}

/** Returns the first feature that prevents SVG-native PDF emission. */
function vectorSvgUnsupportedReason(svg: SVGSVGElement): string | null {
  const elements = [svg, ...svg.querySelectorAll("*")];
  for (const element of elements) {
    if (!isSvgElement(element) || !VECTOR_SVG_ELEMENTS.has(element.localName)) return `<${element.localName}>`;
    if (element !== svg && element.localName === "svg") return "nested <svg> viewport";
    if (element.localName === "title" || element.localName === "desc") continue;
    if (element.localName === "linearGradient" || element.localName === "radialGradient") {
      if (element.hasAttribute("href") || element.hasAttribute("xlink:href")) return "gradient href inheritance";
      const spread = element.getAttribute("spreadMethod") ?? "pad";
      if (spread !== "pad") return `gradient spreadMethod=${spread}`;
      if (element.querySelectorAll(":scope > stop").length > 16) return "more than 16 gradient stops";
    }
    if (element.localName === "text" || element.localName === "tspan") {
      if (element.hasAttribute("textLength") || element.hasAttribute("lengthAdjust")) return "SVG textLength";
      if (element.hasAttribute("rotate")) return "per-glyph SVG rotation";
      for (const property of ["x", "y", "dx", "dy"]) {
        const value = element.getAttribute(property)?.trim() ?? "";
        if (value && /[\s,]/.test(value)) return `SVG ${property} coordinate list`;
      }
    }
    const style = (element as SVGElement).style;
    for (const property of VECTOR_SVG_UNSUPPORTED_PROPERTIES) {
      const authored = element.getAttribute(property);
      const computed = style.getPropertyValue(property);
      if ((authored && svgUnsupportedPropertyIsActive(property, authored)) || (computed && svgUnsupportedPropertyIsActive(property, computed))) return property;
    }
    const clipPath = style.getPropertyValue("clip-path") || element.getAttribute("clip-path") || "";
    if (clipPath && clipPath !== "none" && !isLocalSvgUrlReference(clipPath)) return "external clip-path";
    for (const property of ["fill", "stroke"] as const) {
      const paint = style.getPropertyValue(property) || element.getAttribute(property) || "";
      if (/url\s*\(/i.test(paint)) {
        if (!isLocalSvgUrlReference(paint)) return `external ${property} paint server`;
        if (property === "stroke") return "gradient stroke";
        if (element.localName === "text" || element.localName === "tspan") return "gradient SVG text";
      }
    }
    for (const property of ["opacity", "fill-opacity", "stroke-opacity"] as const) {
      const raw = style.getPropertyValue(property) || element.getAttribute(property) || "1";
      const value = Number.parseFloat(raw);
      if (!Number.isFinite(value) || value < 0 || value > 1) return property;
      if (property === "opacity" && element.localName === "g" && value < 0.9999) return "group opacity";
    }
    const transform = style.getPropertyValue("transform");
    if (transform.startsWith("matrix3d(")) return "3D transform";
    const transformOrigin = style.getPropertyValue("transform-origin");
    if (element !== svg && transform && transform !== "none" && transformOrigin && !isZeroSvgTransformOrigin(transformOrigin)) return "transform-origin";
  }
  return null;
}

function isLocalSvgUrlReference(raw: string): boolean {
  return /^url\(\s*(?:["']\s*)?#[A-Za-z_][\w:.-]*(?:\s*["'])?\s*\)$/i.test(raw.trim());
}

function svgUnsupportedPropertyIsActive(property: string, raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (!value || value === "none" || value === "auto") return false;
  if ((property === "mix-blend-mode" || property === "paint-order") && value === "normal") return false;
  return true;
}

function svgPaintIsTranslucent(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (!value || value === "none") return false;
  if (value === "transparent") return true;
  const hex = value.match(/^#(?:[0-9a-f]{4}|[0-9a-f]{8})$/i);
  if (hex) return value.length === 5 ? value[4] !== "f" : value.slice(7, 9) !== "ff";
  const commaAlpha = value.match(/^rgba\([^)]*,\s*([+-]?(?:\d+\.?\d*|\.\d+)%?)\s*\)$/);
  if (commaAlpha) return cssAlphaValue(commaAlpha[1]!) < 0.9999;
  const slashAlpha = value.match(/\/\s*([+-]?(?:\d+\.?\d*|\.\d+)%?)\s*\)$/);
  return slashAlpha ? cssAlphaValue(slashAlpha[1]!) < 0.9999 : false;
}

function cssAlphaValue(raw: string): number {
  const value = Number.parseFloat(raw);
  return raw.endsWith("%") ? value / 100 : value;
}

function isZeroSvgTransformOrigin(raw: string): boolean {
  const tokens = raw.trim().split(/\s+/);
  return tokens.length >= 2 && tokens.every((token) => /^0(?:px)?$/i.test(token));
}

function setSvgIntrinsicSize(svg: SVGSVGElement, replacement: HTMLImageElement): void {
  const viewBox = parseSvgViewBox(svg.getAttribute("viewBox"));
  let width = parseSvgPixelLength(svg.getAttribute("width")) ?? parseSvgPixelLength(svg.style.width);
  let height = parseSvgPixelLength(svg.getAttribute("height")) ?? parseSvgPixelLength(svg.style.height);
  if (viewBox && width === null && height === null) {
    width = viewBox.width;
    height = viewBox.height;
  } else if (viewBox && width !== null && height === null && viewBox.width > 0) {
    height = width * viewBox.height / viewBox.width;
  } else if (viewBox && height !== null && width === null && viewBox.height > 0) {
    width = height * viewBox.width / viewBox.height;
  }
  if (width !== null && width > 0) replacement.dataset.html2realpdfIntrinsicWidth = String(width);
  if (height !== null && height > 0) replacement.dataset.html2realpdfIntrinsicHeight = String(height);
}

function parseSvgViewBox(raw: string | null): { width: number; height: number } | null {
  if (!raw) return null;
  const values = raw.trim().split(/[\s,]+/).map(Number);
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value)) || values[2]! <= 0 || values[3]! <= 0) return null;
  return { width: values[2]!, height: values[3]! };
}

function parseSvgPixelLength(raw: string | null): number | null {
  if (!raw) return null;
  const match = raw.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i);
  if (!match) return null;
  const value = Number.parseFloat(match[1]!);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function snapshotNodePath(element: Element, root: ParentNode): string {
  const parts: string[] = [];
  let current: Element | null = element;
  while (current) {
    if (current.id) {
      parts.unshift(`#${CSS.escape(current.id)}`);
      break;
    }
    let part = current.localName;
    const classes = [...current.classList].slice(0, 2);
    if (classes.length > 0) part += classes.map((name) => `.${CSS.escape(name)}`).join("");
    if (current.parentElement) {
      const siblings = [...current.parentElement.children].filter((candidate) => candidate.localName === current!.localName);
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
    }
    parts.unshift(part);
    if (current === root || current.parentNode === root) break;
    current = current.parentElement;
  }
  return parts.join(" > ");
}

/**
 * Replaces cloned canvases with PNG or adapter-provided SVG while invoking
 * adapters against the corresponding original live canvas.
 */
async function materializeCanvases(
  root: Element,
  canvases: readonly CanvasMaterialization[],
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): Promise<Element> {
  let materializedRoot = root;
  for (const { source, target } of canvases) {
    const nodePath = snapshotNodePath(target, root);
    let replacement: HTMLImageElement;
    if (!options.canvasToSvg) {
      replacement = canvasImageReplacement(target, source, canvasToPng(source));
    } else {
      let vectorSource;
      try {
        vectorSource = await options.canvasToSvg({
          canvas: source,
          nodePath,
          cssWidth: source.clientWidth,
          cssHeight: source.clientHeight,
          bitmapWidth: source.width,
          bitmapHeight: source.height,
        });
      } catch (error) {
        throw new CanvasToSvgError("Canvas-to-SVG callback failed", nodePath, { cause: error });
      }

      if (vectorSource === null) {
        if ((options.canvasFallback ?? "error") !== "rasterize") {
          throw new CanvasToSvgError("Canvas-to-SVG callback returned null", nodePath);
        }
        replacement = rasterizedCanvasReplacement(target, source, nodePath, "the callback returned null", diagnostics);
      } else {
        let normalized: { dataUrl: string; unsupportedReason: string | null };
        try {
          normalized = await normalizeCanvasSvgSource(vectorSource);
        } catch (error) {
          throw new CanvasToSvgError("Canvas-to-SVG callback returned invalid SVG", nodePath, { cause: error });
        }
        if (normalized.unsupportedReason !== null) {
          if (options.fallback !== "rasterize-subtree") {
            throw new UnsupportedCssError(`Canvas SVG requires subtree rasterization: ${normalized.unsupportedReason} (${nodePath})`);
          }
          replacement = rasterizedCanvasReplacement(target, source, nodePath, normalized.unsupportedReason, diagnostics);
        } else {
          replacement = canvasImageReplacement(target, source, normalized.dataUrl);
        }
      }
    }

    if (target === materializedRoot) materializedRoot = replacement;
    else target.replaceWith(replacement);
  }
  return materializedRoot;
}

async function normalizeCanvasSvgSource(source: string | Blob | SVGSVGElement): Promise<{
  dataUrl: string;
  unsupportedReason: string | null;
}> {
  let xml: string;
  if (typeof source === "string") {
    xml = source;
  } else if (source instanceof Blob) {
    if (source.type.split(";", 1)[0]?.trim().toLowerCase() !== "image/svg+xml") {
      throw new Error("Canvas SVG Blob must use image/svg+xml");
    }
    xml = await source.text();
  } else if (source instanceof Element && isSvgElement(source) && source.localName === "svg") {
    xml = new XMLSerializer().serializeToString(source);
  } else {
    throw new Error("Canvas SVG result must be SVG markup, an image/svg+xml Blob, or SVGSVGElement");
  }

  const parsed = new DOMParser().parseFromString(xml, "image/svg+xml");
  if (parsed.querySelector("parsererror") || !isSvgElement(parsed.documentElement) || parsed.documentElement.localName !== "svg") {
    throw new Error("Canvas SVG result is not a complete SVG document");
  }
  const svg = parsed.documentElement as unknown as SVGSVGElement;
  if (!svg.hasAttribute("xmlns")) svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const normalized = new XMLSerializer().serializeToString(svg);
  return {
    dataUrl: await blobToDataUrl(new Blob([normalized], { type: "image/svg+xml" })),
    unsupportedReason: vectorSvgUnsupportedReason(svg),
  };
}

function canvasImageReplacement(target: HTMLCanvasElement, source: HTMLCanvasElement, dataUrl: string): HTMLImageElement {
  const replacement = target.ownerDocument.createElement("img");
  for (const attribute of target.attributes) replacement.setAttribute(attribute.name, attribute.value);
  replacement.src = dataUrl;
  replacement.alt = target.getAttribute("aria-label") ?? "";
  replacement.dataset.html2realpdfIntrinsicWidth = String(Math.max(source.width, 1));
  replacement.dataset.html2realpdfIntrinsicHeight = String(Math.max(source.height, 1));
  return replacement;
}

function rasterizedCanvasReplacement(
  target: HTMLCanvasElement,
  source: HTMLCanvasElement,
  nodePath: string,
  reason: string,
  diagnostics: Diagnostic[],
): HTMLImageElement {
  diagnostics.push({
    code: "CANVAS_SUBTREE_RASTERIZED",
    severity: "warning",
    message: `Canvas was rasterized because ${reason}`,
    nodePath,
    phase: "snapshot",
    fallback: "rasterized-subtree",
  });
  return canvasImageReplacement(target, source, canvasToPng(source));
}

function materializeLiveState(original: Element, target: Element): Element {
  if (original.localName === "input" && target.localName === "input") {
    const input = original as HTMLInputElement;
    const text = input.type === "checkbox" || input.type === "radio"
      ? input.checked ? "☑" : "☐"
      : input.type === "password" ? "•".repeat(input.value.length) : input.value;
    return replaceFormControl(target, text);
  } else if (original.localName === "textarea" && target.localName === "textarea") {
    return replaceFormControl(target, (original as HTMLTextAreaElement).value, true);
  } else if (original.localName === "select" && target.localName === "select") {
    return replaceFormControl(target, [...(original as HTMLSelectElement).selectedOptions].map((option) => option.text).join(", "));
  } else if (original.localName === "button" && target.localName === "button") {
    return replaceFormControl(target, (original as HTMLElement).innerText);
  } else if (original.localName === "progress" && target.localName === "progress") {
    return replaceFormControl(target, `${Math.round((original as HTMLProgressElement).position * 100)}%`);
  } else if (original.localName === "meter" && target.localName === "meter") {
    return replaceFormControl(target, String((original as HTMLMeterElement).value));
  } else if (original.localName === "details" && target.localName === "details" && !(original as HTMLDetailsElement).open) {
    for (const child of [...target.children]) {
      if (child.localName !== "summary") child.remove();
    }
  } else if (original.localName === "img" && target.localName === "img") {
    const source = original as HTMLImageElement;
    const image = target as HTMLImageElement;
    if (source.currentSrc) image.src = source.currentSrc;
    if (source.naturalWidth > 0 && source.naturalHeight > 0) {
      image.dataset.html2realpdfIntrinsicWidth = String(source.naturalWidth);
      image.dataset.html2realpdfIntrinsicHeight = String(source.naturalHeight);
    }
  }
  return target;
}

function replaceFormControl(target: Element, text: string, preserveWhitespace = false): HTMLElement {
  const replacement = target.ownerDocument.createElement("span");
  for (const attribute of target.attributes) replacement.setAttribute(attribute.name, attribute.value);
  if (!replacement.style.display) replacement.style.display = "inline-block";
  if (preserveWhitespace) replacement.style.whiteSpace = "pre-wrap";
  replacement.textContent = text;
  target.replaceWith(replacement);
  return replacement;
}

/** Resolves image elements into self-contained JPEG, PNG, or validated SVG data. */
async function materializeImages(
  root: ParentNode,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
  alreadyMaterialized: ReadonlySet<HTMLImageElement> = new Set(),
): Promise<void> {
  const images = [...root.querySelectorAll("img")];
  if (root.nodeType === Node.ELEMENT_NODE && (root as Element).localName === "img") images.unshift(root as HTMLImageElement);
  for (const image of images) {
    if (alreadyMaterialized.has(image as HTMLImageElement)) continue;
    const source = (image as HTMLImageElement).currentSrc || image.getAttribute("src") || "";
    if (!source) continue;
    if (/^data:image\/svg\+xml;/i.test(source)) {
      try {
        const response = await fetch(source);
        await materializeSvgImageBlob(image as HTMLImageElement, await response.blob(), options, diagnostics, root);
      } catch (error) {
        if (error instanceof UnsupportedCssError) throw error;
        if (options.resourcePolicy === "error") throw new ResourceLoadError(source, { cause: error });
        image.remove();
        diagnostics.push({
          code: "RESOURCE_OMITTED",
          severity: "warning",
          message: "SVG image resource was omitted",
          phase: "snapshot",
        });
      }
      continue;
    }
    if (/^data:image\/(?:jpeg|jpg|png);/i.test(source)) continue;

    try {
      const url = new URL(source, options.baseUrl ?? image.ownerDocument.baseURI);
      const resolved = await options.resourceResolver?.({ kind: "image", url });
      if (resolved === null) throw new Error("Image resource was declined by resourceResolver");
      if (typeof resolved === "string" && /^data:image\/(?:jpeg|jpg|png);/i.test(resolved)) {
        (image as HTMLImageElement).src = resolved;
        continue;
      }
      const blob = resolved instanceof Blob ? resolved : await fetchImageBlob(
        typeof resolved === "string" ? new URL(resolved, url) : url,
      );
      if (blob.type === "image/svg+xml") {
        await materializeSvgImageBlob(image as HTMLImageElement, blob, options, diagnostics, root);
        continue;
      }
      (image as HTMLImageElement).src = blob.type === "image/jpeg" ? await blobToDataUrl(blob) : await rasterizeBlobToPng(blob);
    } catch (error) {
      if (error instanceof UnsupportedCssError) throw error;
      if (options.resourcePolicy === "error") throw new ResourceLoadError(source, { cause: error });
      image.remove();
      diagnostics.push({
        code: "RESOURCE_OMITTED",
        severity: "warning",
        message: `Image resource was omitted: ${source}`,
      });
    }
  }
}

async function materializeSvgImageBlob(
  image: HTMLImageElement,
  blob: Blob,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
  snapshotRoot: ParentNode,
): Promise<void> {
  image.src = await materializeSvgResourceBlob(blob, options, diagnostics, image, snapshotRoot, "SVG image");
}

async function materializeSvgResourceBlob(
  blob: Blob,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
  target: Element,
  snapshotRoot: ParentNode,
  label: string,
): Promise<string> {
  const source = await blob.text();
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  if (parsed.querySelector("parsererror") || !isSvgElement(parsed.documentElement) || parsed.documentElement.localName !== "svg") {
    throw new Error("Invalid SVG image resource");
  }
  const svg = parsed.documentElement as unknown as SVGSVGElement;
  if (!svg.hasAttribute("xmlns")) svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const normalized = new XMLSerializer().serializeToString(svg);
  const normalizedBlob = new Blob([normalized], { type: "image/svg+xml" });
  const unsupportedReason = vectorSvgUnsupportedReason(svg);
  if (unsupportedReason === null) {
    return blobToDataUrl(normalizedBlob);
  }
  if (options.fallback === "error") {
    throw new UnsupportedCssError(`${label} requires subtree rasterization: ${unsupportedReason}`);
  }
  diagnostics.push({
    code: "CSS_SUBTREE_RASTERIZED",
    severity: "warning",
    message: `${label} was rasterized because native vector paint does not support ${unsupportedReason}`,
    nodePath: snapshotNodePath(target, snapshotRoot),
    phase: "paint",
    fallback: "rasterized-subtree",
  });
  return rasterizeBlobToPng(normalizedBlob);
}

/**
 * Adapts a materialized snapshot for raster output. JPEG images and
 * backgrounds are re-encoded losslessly as PNG through a canvas so the
 * native raster backend, which decodes PNG only, can paint them.
 */
async function prepareImageTarget(root: Element, options: SnapshotOptions, diagnostics: Diagnostic[]): Promise<void> {
  if (root instanceof HTMLElement || root instanceof SVGElement) root.style.setProperty("margin", "0px");
  const jpeg = /^data:image\/(?:jpeg|jpg);/i;
  const toPng = async (source: string): Promise<string> => rasterizeBlobToPng(await (await fetch(source)).blob());

  const images = [...root.querySelectorAll("img")];
  if (root.localName === "img") images.unshift(root as HTMLImageElement);
  for (const image of images) {
    const source = image.getAttribute("src") ?? "";
    if (!jpeg.test(source)) continue;
    try {
      image.setAttribute("src", await toPng(source));
    } catch (error) {
      if (options.resourcePolicy === "error") throw new ResourceLoadError("JPEG image", { cause: error });
      image.remove();
      diagnostics.push({ code: "RESOURCE_OMITTED", severity: "warning", message: "JPEG image could not be converted for raster output", phase: "snapshot" });
    }
  }

  const styled: Element[] = [...root.querySelectorAll<HTMLElement>("[style]")];
  if (root.hasAttribute("style")) styled.unshift(root);
  for (const element of styled) {
    const style = (element as HTMLElement).style;
    const backgroundImage = style?.getPropertyValue("background-image");
    if (!backgroundImage || !/data:image\/(?:jpeg|jpg);/i.test(backgroundImage)) continue;
    let converted = backgroundImage;
    for (const match of backgroundImage.matchAll(/url\(\s*"?(data:image\/(?:jpeg|jpg);[^")]*)"?\s*\)/gi)) {
      try {
        converted = converted.replace(match[1]!, await toPng(match[1]!));
      } catch (error) {
        if (options.resourcePolicy === "error") throw new ResourceLoadError("JPEG background", { cause: error });
        converted = converted.replace(match[0], "none");
      }
    }
    style.setProperty("background-image", converted);
  }
}

/** Resolves each authored background URL without disturbing native gradients. */
async function materializeBackgroundImages(
  root: ParentNode,
  options: SnapshotOptions,
  diagnostics: Diagnostic[],
): Promise<void> {
  const elements: Element[] = [...root.querySelectorAll<HTMLElement>("[style]")];
  if (root.nodeType === Node.ELEMENT_NODE && (root as Element).hasAttribute("style")) elements.unshift(root as Element);
  for (const element of elements) {
    const backgroundImage = (element as HTMLElement).style.getPropertyValue("background-image");
    if (!backgroundImage || backgroundImage === "none") continue;
    let materialized = backgroundImage;
    const matches = [...backgroundImage.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi)];
    for (const match of matches) {
      const source = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (!source || /^data:image\/(?:jpeg|jpg|png);/i.test(source)) continue;
      try {
        const url = new URL(source, options.baseUrl ?? element.ownerDocument.baseURI);
        // Embedded SVG follows the image path: bypass resolution, retain validation below.
        const resolved = /^data:image\/svg\+xml;/i.test(source)
          ? source
          : await options.resourceResolver?.({ kind: "image", url });
        if (resolved === null) throw new Error("Image resource was declined by resourceResolver");
        let dataUrl: string;
        if (typeof resolved === "string" && /^data:image\/(?:jpeg|jpg|png);/i.test(resolved)) {
          dataUrl = resolved;
        } else {
          const blob = resolved instanceof Blob ? resolved : await fetchImageBlob(
            typeof resolved === "string" ? new URL(resolved, url) : url,
          );
          dataUrl = blob.type === "image/svg+xml"
            ? await materializeSvgResourceBlob(blob, options, diagnostics, element, root, "Background SVG")
            : blob.type === "image/jpeg" ? await blobToDataUrl(blob) : await rasterizeBlobToPng(blob);
        }
        materialized = materialized.replace(match[0], `url("${dataUrl}")`);
      } catch (error) {
        if (error instanceof UnsupportedCssError) throw error;
        if (options.resourcePolicy === "error") throw new ResourceLoadError(source, { cause: error });
        materialized = materialized.replace(match[0], "none");
        diagnostics.push({
          code: "RESOURCE_OMITTED",
          severity: "warning",
          message: `Background image resource was omitted: ${source}`,
          phase: "snapshot",
        });
      }
    }
    (element as HTMLElement).style.setProperty("background-image", materialized);
  }
}

async function fetchImageBlob(url: URL): Promise<Blob> {
  const response = await fetch(url, { mode: "cors" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

/** Applies the selected unsupported-CSS policy to authored declarations. */
function inspectAuthoredCss(root: ParentNode, options: SnapshotOptions, diagnostics: Diagnostic[]): void {
  const elements = [...root.querySelectorAll("[style],style")];
  if (root instanceof Element && (root.hasAttribute("style") || root.localName === "style")) elements.unshift(root);
  for (const element of elements) {
    const css = element.localName === "style" ? stripPageRuleBlocks(element.textContent ?? "") : element.getAttribute("style") ?? "";
    for (const match of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;}]+)/g)) {
      const property = match[1]?.toLowerCase();
      const value = (match[2]?.trim().toLowerCase() ?? "").replace(/\s*!important\s*$/, "");
      if (!property || property.startsWith("--")) continue;
      // WebKit may serialize the supported `font` shorthand as these no-op
      // longhands when HTML is moved into the isolated print environment.
      if (NO_OP_SERIALIZED_FONT_LONGHANDS[property]?.includes(value)) continue;
      validateAuthoredLayout(property, value, options);
      if (property === "background" && !usesWebLayout(options) && /(?:url|(?:repeating-)?(?:linear|radial|conic)-gradient)\s*\(/.test(value)) {
        reportUnsupportedCss("background-image", options, diagnostics);
      }
      if (SUPPORTED_CSS_PROPERTIES.has(property)) continue;
      reportUnsupportedCss(property, options, diagnostics);
    }
  }
}

function stripPageRuleBlocks(css: string): string {
  const lower = css.toLowerCase();
  let output = "";
  let cursor = 0;
  while (cursor < css.length) {
    const start = lower.indexOf("@page", cursor);
    if (start < 0) return output + css.slice(cursor);
    const boundary = lower[start + 5];
    if (boundary && /[\w-]/.test(boundary)) {
      output += css.slice(cursor, start + 5);
      cursor = start + 5;
      continue;
    }
    const open = css.indexOf("{", start + 5);
    if (open < 0) return output + css.slice(cursor, start);
    output += css.slice(cursor, start);
    let depth = 1;
    let quote = "";
    let index = open + 1;
    while (index < css.length && depth > 0) {
      const character = css[index]!;
      if (quote) {
        if (character === "\\") index += 1;
        else if (character === quote) quote = "";
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === "/" && css[index + 1] === "*") {
        const commentEnd = css.indexOf("*/", index + 2);
        index = commentEnd < 0 ? css.length : commentEnd + 1;
      } else if (character === "{") {
        depth += 1;
      } else if (character === "}") {
        depth -= 1;
      }
      index += 1;
    }
    cursor = index;
  }
  return output;
}

function validateAuthoredLayout(property: string, value: string, options: SnapshotOptions): void {
  if (property === "display" && (!SUPPORTED_DISPLAY.has(value) || (["flex", "inline-flex", "grid", "inline-grid"].includes(value) && !usesWebLayout(options)))) {
    throw new UnsupportedCssError(`display:${value} is outside the document/report layout profile`);
  }
  if (property === "position" && value !== "static" && !usesWebLayout(options)) {
    throw new UnsupportedCssError(`position:${value} is outside the document/report layout profile`);
  }
  if (property === "float" && value !== "none" && !usesWebLayout(options)) {
    throw new UnsupportedCssError(`float:${value} is outside the document/report layout profile`);
  }
}

function usesWebLayout(options: SnapshotOptions): boolean {
  return options.cssProfile === "web" || options.cssProfile === "strict";
}

function reportUnsupportedCss(property: string, options: SnapshotOptions, diagnostics: Diagnostic[]): void {
  const policy = options.unsupportedCss ?? (options.strict || options.cssProfile === "strict" ? "error" : "warn");
  if (policy === "error") throw new UnsupportedCssError(`${property} is outside the ${options.cssProfile ?? "document"} CSS profile`);
  if (policy === "ignore") return;
  if (diagnostics.some((diagnostic) => diagnostic.code === "UNSUPPORTED_CSS_PROPERTY" && diagnostic.message.includes(property))) return;
  diagnostics.push({
    code: "UNSUPPORTED_CSS_PROPERTY",
    severity: "warning",
    message: `Unsupported CSS property was omitted: ${property}`,
    property,
    phase: "snapshot",
  });
}

function canvasToPng(source: HTMLCanvasElement): string {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(source.width, 1);
  canvas.height = Math.max(source.height, 1);
  const context = canvas.getContext("2d");
  if (!context) throw new ResourceLoadError("canvas");
  context.drawImage(source, 0, 0);
  return canvas.toDataURL("image/png");
}

/**
 * Device pixels per CSS pixel for rasterized SVG fallbacks. Layout keeps the
 * SVG's CSS size, so the extra pixels only sharpen the printed image.
 */
const SVG_RASTER_SCALE = 2;

async function rasterizeBlobToPng(blob: Blob, scale = 1): Promise<string> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(Math.round(image.naturalWidth * scale), 1);
    canvas.height = Math.max(Math.round(image.naturalHeight * scale), 1);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas 2D context is unavailable");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)), { once: true });
    reader.addEventListener("error", () => reject(reader.error), { once: true });
    reader.readAsDataURL(blob);
  });
}

function removeEventHandlers(element: Element): void {
  for (const attribute of [...element.attributes]) {
    if (attribute.name.toLowerCase().startsWith("on")) element.removeAttribute(attribute.name);
  }
}

/** Keeps only URI schemes that PDF viewers can open without active or local content. */
function sanitizePdfLinks(root: ParentNode, enableLinks: boolean | undefined, baseUrl: string | URL): void {
  const rootElement = typeof (root as Element).matches === "function" ? root as Element : null;
  const anchors = rootElement?.matches("a[href]")
    ? [rootElement, ...root.querySelectorAll("a[href]")]
    : [...root.querySelectorAll("a[href]")];
  for (const anchor of anchors) {
    const href = anchor.getAttribute("href");
    const safeUrl = enableLinks === false || href === null ? null : safePdfLink(href, baseUrl);
    if (safeUrl === null) anchor.removeAttribute("href");
    else anchor.setAttribute("href", safeUrl);
  }
}

function safePdfLink(href: string, baseUrl: string | URL): string | null {
  try {
    const resolved = new URL(href, baseUrl);
    if (!PDF_LINK_PROTOCOLS.has(resolved.protocol)) return null;
    if (PDF_LINK_HOST_PROTOCOLS.has(resolved.protocol) && !isValidPdfLinkHost(resolved.hostname)) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

function isValidPdfLinkHost(hostname: string): boolean {
  if (hostname.startsWith("[") && hostname.endsWith("]")) return true;
  const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (host.length === 0 || host.length > 255) return false;
  return host.split(".").every((label) =>
    label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
  );
}

function isSvgElement(element: Element): boolean {
  return element.namespaceURI === "http://www.w3.org/2000/svg";
}
