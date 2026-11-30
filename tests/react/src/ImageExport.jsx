import { forwardRef, useEffect, useRef, useState } from "react";
import { formatBytes, measure } from "../../benchmark/benchmark.js";

const sparkline = [38, 42, 40, 47, 52, 49, 58, 63, 61, 70, 76, 84];

function sparklinePath(width, height, padding) {
  const min = Math.min(...sparkline);
  const max = Math.max(...sparkline);
  return sparkline.map((value, index) => {
    const x = padding + (index * (width - padding * 2)) / (sparkline.length - 1);
    const y = height - padding - ((value - min) / (max - min)) * (height - padding * 2);
    return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
}

/** A standalone KPI card with a gradient-filled SVG sparkline. */
export const KpiSparklineCard = forwardRef(function KpiSparklineCard(_, ref) {
  const line = sparklinePath(240, 72, 4);
  return (
    <article ref={ref} className="gallery-card kpi-spark-card">
      <p className="gallery-eyebrow">Monthly recurring revenue</p>
      <div className="kpi-spark-value">
        <strong>€154k</strong>
        <span className="kpi-delta">+12.4%</span>
      </div>
      <svg viewBox="0 0 240 72" width="240" height="72" aria-label="Revenue sparkline">
        <defs>
          <linearGradient id="gallery-spark-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2563eb" stopOpacity="0.35" />
            <stop offset="1" stopColor="#2563eb" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${line} L236 68 L4 68 Z`} fill="url(#gallery-spark-fill)" />
        <path d={line} fill="none" stroke="#2563eb" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <p className="gallery-note">Trailing twelve months · updated daily</p>
    </article>
  );
});

const channels = [
  { label: "Organic", value: 36, color: "#2563eb" },
  { label: "Paid social", value: 24, color: "#7c3aed" },
  { label: "Email", value: 22, color: "#16a34a" },
  { label: "Partners", value: 18, color: "#f59e0b" },
];

/** A standalone donut chart drawn with dashed SVG circle strokes. */
export const DonutChartCard = forwardRef(function DonutChartCard(_, ref) {
  const radius = 46;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <article ref={ref} className="gallery-card donut-card">
      <p className="gallery-eyebrow">Revenue by channel</p>
      <div className="donut-layout">
        <svg viewBox="0 0 120 120" width="132" height="132" aria-label="Channel share donut chart">
          <circle cx="60" cy="60" r={radius} fill="none" stroke="#e2e8f0" strokeWidth="16" />
          {channels.map((channel) => {
            const length = (channel.value / 100) * circumference;
            const segment = (
              <circle
                key={channel.label}
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke={channel.color}
                strokeWidth="16"
                strokeDasharray={`${length.toFixed(2)} ${(circumference - length).toFixed(2)}`}
                strokeDashoffset={(-offset).toFixed(2)}
                transform="rotate(-90 60 60)"
              />
            );
            offset += length;
            return segment;
          })}
          <text x="60" y="58" textAnchor="middle" fontSize="18" fontWeight="700" fill="#0f172a">€1.34M</text>
          <text x="60" y="76" textAnchor="middle" fontSize="10" fill="#64748b">total</text>
        </svg>
        <ul className="donut-legend">
          {channels.map((channel) => (
            <li key={channel.label}>
              <span className="legend-swatch" style={{ background: channel.color }} />
              {channel.label}
              <strong>{channel.value}%</strong>
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
});

const quarters = [
  { label: "Q1", value: 182 },
  { label: "Q2", value: 236 },
  { label: "Q3", value: 214 },
  { label: "Q4", value: 288 },
];

/** A standalone bar chart with axis labels and rounded bars. */
export const BarChartCard = forwardRef(function BarChartCard(_, ref) {
  const max = 300;
  return (
    <article ref={ref} className="gallery-card bar-card">
      <p className="gallery-eyebrow">Orders per quarter</p>
      <svg viewBox="0 0 280 150" width="280" height="150" aria-label="Orders per quarter bar chart">
        {[0, 100, 200, 300].map((tick) => {
          const y = 120 - (tick / max) * 104;
          return (
            <g key={tick}>
              <line x1="34" y1={y} x2="272" y2={y} stroke="#e2e8f0" strokeWidth="1" />
              <text x="28" y={y + 4} textAnchor="end" fontSize="10" fill="#64748b">{tick}</text>
            </g>
          );
        })}
        {quarters.map((quarter, index) => {
          const height = (quarter.value / max) * 104;
          const x = 50 + index * 56;
          return (
            <g key={quarter.label}>
              <rect x={x} y={120 - height} width="34" height={height} rx="6" fill={index === quarters.length - 1 ? "#16a34a" : "#2563eb"} />
              <text x={x + 17} y="138" textAnchor="middle" fontSize="11" fill="#334155">{quarter.label}</text>
              <text x={x + 17} y={114 - height} textAnchor="middle" fontSize="10" fontWeight="700" fill="#0f172a">{quarter.value}</text>
            </g>
          );
        })}
      </svg>
    </article>
  );
});

/**
 * Image export controls for whole report pages and individual components.
 *
 * `targets` maps option values to `{ label, ref, options? }`; the gallery
 * targets are owned by this panel so they are always mounted.
 */
export function ImageExportPanel({ targets, getRenderer, canvasToSvg, disabled }) {
  const kpiCardRef = useRef(null);
  const donutRef = useRef(null);
  const barRef = useRef(null);
  const imageRef = useRef(null);
  const [target, setTarget] = useState("report");
  const [quality, setQuality] = useState(0.8);
  const [scale, setScale] = useState(2);
  const [chroma, setChroma] = useState("auto");
  const [width, setWidth] = useState("");
  const [background, setBackground] = useState("#ffffff");
  const [rendering, setRendering] = useState(false);
  const [status, setStatus] = useState("Choose a page or component, set the quality, then render it to JPEG.");
  const [result, setResult] = useState(null);

  useEffect(() => () => imageRef.current?.dispose(), []);

  const allTargets = {
    ...targets,
    "gallery-kpi": { label: "Component · KPI card with sparkline (SVG)", ref: kpiCardRef },
    "gallery-donut": { label: "Component · Donut chart (SVG)", ref: donutRef },
    "gallery-bars": { label: "Component · Bar chart (SVG)", ref: barRef },
  };

  function clearResult(message) {
    imageRef.current?.dispose();
    imageRef.current = null;
    setResult(null);
    if (message) setStatus(message);
  }

  async function renderImage() {
    const selected = allTargets[target];
    if (!selected?.ref.current) {
      setStatus("The selected target is not mounted.");
      return;
    }
    setRendering(true);
    clearResult("Snapshotting the selected element and rasterizing it…");
    try {
      const renderer = await getRenderer();
      const options = {
        quality,
        scale,
        background,
        canvasToSvg,
        canvasFallback: "error",
        ...(chroma === "auto" ? {} : { chromaSubsampling: chroma }),
        ...(width === "" ? {} : { width: Number(width) }),
        ...selected.options,
      };
      const timed = await measure(() => renderer.renderImage(selected.ref, options));
      const image = timed.value;
      imageRef.current = image;
      const size = image.toUint8Array().length;
      setResult({
        url: image.createObjectURL(),
        width: image.width,
        height: image.height,
        size,
        durationMs: timed.durationMs,
        diagnostics: image.diagnostics,
        filename: `${target}-q${Math.round(quality * 100)}@${scale}x.jpg`,
      });
      setStatus(`Rendered ${selected.label} at ${Math.round(quality * 100)}% quality.`);
    } catch (error) {
      setStatus(`Image render failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setRendering(false);
    }
  }

  function downloadImage() {
    if (!imageRef.current || !result) return;
    imageRef.current.download(result.filename);
    setStatus(`Downloaded ${result.filename}.`);
  }

  const busy = disabled || rendering;
  const changeOption = (setter) => (event) => {
    setter(event.target.value);
    if (result) clearResult("Image options changed. Render again to apply them.");
  };

  return (
    <section className="image-panel" aria-labelledby="image-export-title">
      <div>
        <p className="app-kicker">Image export</p>
        <h2 id="image-export-title">Render a page or a single component to JPEG</h2>
        <p className="benchmark-note">
          The same snapshot and layout as the PDF feed a native rasterizer and JPEG encoder in WebAssembly.
          Quality follows the <code>canvas.toBlob</code> and Lightroom scale: 0.8 means 80%.
        </p>
      </div>

      <div className="image-controls">
        <label className="wide-control">Target
          <select id="image-target" value={target} onChange={changeOption(setTarget)} disabled={busy}>
            {Object.entries(allTargets).map(([value, entry]) => <option key={value} value={value}>{entry.label}</option>)}
          </select>
        </label>
        <label className="quality-control">
          <span>Quality <output htmlFor="image-quality" id="image-quality-value">{Math.round(quality * 100)}%</output></span>
          <input
            id="image-quality"
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={quality}
            onChange={(event) => {
              setQuality(Number(event.target.value));
              if (result) clearResult("Image options changed. Render again to apply them.");
            }}
            disabled={busy}
          />
        </label>
        <label>Scale
          <select id="image-scale" value={scale} onChange={(event) => { setScale(Number(event.target.value)); if (result) clearResult("Image options changed. Render again to apply them."); }} disabled={busy}>
            <option value="1">1× (CSS pixels)</option>
            <option value="2">2× (retina)</option>
            <option value="3">3×</option>
          </select>
        </label>
        <label>Chroma subsampling
          <select id="image-chroma" value={chroma} onChange={changeOption(setChroma)} disabled={busy}>
            <option value="auto">Auto (4:4:4 at ≥ 90%)</option>
            <option value="4:2:0">4:2:0 (smaller)</option>
            <option value="4:4:4">4:4:4 (sharper text)</option>
          </select>
        </label>
        <label>Width (CSS px)
          <input id="image-width" type="number" min="1" max="4096" step="1" placeholder="Auto (element width)" value={width} onChange={changeOption(setWidth)} disabled={busy} />
        </label>
        <label>Background
          <input id="image-background" type="color" value={background} onChange={changeOption(setBackground)} disabled={busy} />
        </label>
        <div className="actions">
          <button id="image-render" className="primary" type="button" onClick={renderImage} disabled={busy}>{rendering ? "Rendering…" : "Render image"}</button>
          <button id="image-download" type="button" onClick={downloadImage} disabled={busy || !result}>Download JPEG</button>
        </div>
        <p className="status" aria-live="polite" id="image-status">{status}</p>
      </div>

      {result ? (
        <figure className="image-result" id="react-image-result" data-width={result.width} data-height={result.height} data-bytes={result.size}>
          <figcaption>
            {result.width}×{result.height} px · {formatBytes(result.size)} · {result.durationMs.toFixed(1)} ms
            {result.diagnostics.length > 0 ? ` · ${result.diagnostics.length} diagnostic(s)` : ""}
          </figcaption>
          <img src={result.url} alt="Rendered JPEG output" width={result.width / scale} />
          {result.diagnostics.length > 0 ? (
            <ul className="image-diagnostics">
              {result.diagnostics.map((diagnostic, index) => <li key={index}><code>{diagnostic.code}</code> {diagnostic.message}</li>)}
            </ul>
          ) : null}
        </figure>
      ) : null}

      <div className="component-gallery" aria-label="Standalone components">
        <KpiSparklineCard ref={kpiCardRef} />
        <DonutChartCard ref={donutRef} />
        <BarChartCard ref={barRef} />
      </div>
    </section>
  );
}
