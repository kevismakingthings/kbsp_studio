// Small, dependency-free SVG charts. One series each (so no legend), 2px lines, thin bars with
// rounded data ends, hairline grid, hover tooltips, and a table view for every chart.
import React, { useMemo, useRef, useState } from 'react';

const compact = (n) => (Math.abs(n) >= 10000 ? (n / 1000).toFixed(Math.abs(n) >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'K' : Math.round(n).toLocaleString());

function niceTicks(min, max, count = 4) {
  if (min === max) { min = min - 1; max = max + 1; }
  const span = max - min;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const out = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

export function Sparkline({ values, width = 120, height = 28 }) {
  const v = values.filter((x) => x != null);
  if (v.length < 2) return null;
  const min = Math.min(...v), max = Math.max(...v);
  const x = (i) => 2 + (i / (v.length - 1)) * (width - 6);
  const y = (n) => height - 4 - ((n - min) / (max - min || 1)) * (height - 8);
  const d = v.map((n, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(n).toFixed(1)}`).join('');
  return (
    <svg className="sparkline" width={width} height={height} aria-hidden>
      <path d={d} fill="none" stroke="var(--deemph)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(v.length - 1)} cy={y(v[v.length - 1])} r="3" fill="var(--series-1)" stroke="var(--surface)" strokeWidth="1.5" />
    </svg>
  );
}

function ChartFrame({ title, table, children }) {
  const [showTable, setShowTable] = useState(false);
  return (
    <figure className="chart">
      <figcaption><span>{title}</span><button className="link" onClick={() => setShowTable((s) => !s)}>{showTable ? 'Chart' : 'Table'}</button></figcaption>
      {showTable ? (
        <table className="table compact"><thead><tr>{table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table>
      ) : children}
    </figure>
  );
}

// points: [{ x: label (date string), y: number }]
export function LineChart({ title, points, format = compact, xFormat = (x) => x, height = 200 }) {
  const ref = useRef(null);
  const [hover, setHover] = useState(null);
  const W = 640, H = height, L = 48, R = 56, T = 12, B = 26;
  const pts = points.filter((p) => p.y != null);
  const ticks = useMemo(() => (pts.length ? niceTicks(Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))) : []), [pts]);
  if (pts.length < 2) return <ChartFrame title={title} table={{ head: ['Date', 'Value'], rows: pts.map((p) => [xFormat(p.x), format(p.y)]) }}><p className="empty">Not enough data yet. It fills in as days are logged.</p></ChartFrame>;
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const x = (i) => L + (i / (pts.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join('');
  const area = `${d}L${x(pts.length - 1)},${H - B}L${x(0)},${H - B}Z`;
  const onMove = (e) => {
    const r = ref.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((px - L) / (W - L - R)) * (pts.length - 1))));
    setHover(i);
  };
  const labelIdx = [0, Math.floor((pts.length - 1) / 2), pts.length - 1];
  const lastP = pts[pts.length - 1];
  return (
    <ChartFrame title={title} table={{ head: ['Date', 'Value'], rows: pts.map((p) => [xFormat(p.x), format(p.y)]) }}>
      <div className="chart-wrap">
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="chart-svg" onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label={title}>
          {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="grid" /><text x={L - 8} y={y(t) + 4} className="axis" textAnchor="end">{format(t)}</text></g>)}
          {labelIdx.map((i) => <text key={i} x={x(i)} y={H - 6} className="axis" textAnchor={i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'}>{xFormat(pts[i].x)}</text>)}
          <path d={area} fill="var(--series-1)" opacity="0.1" />
          <path d={d} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(pts.length - 1)} cy={y(lastP.y)} r="4" fill="var(--series-1)" stroke="var(--surface)" strokeWidth="2" />
          <text x={x(pts.length - 1) + 8} y={y(lastP.y) + 4} className="end-label">{format(lastP.y)}</text>
          {hover != null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="crosshair" />
              <circle cx={x(hover)} cy={y(pts[hover].y)} r="4" fill="var(--series-1)" stroke="var(--surface)" strokeWidth="2" />
            </g>
          )}
        </svg>
        {hover != null && (
          <div className="tooltip" style={{ left: `${(x(hover) / W) * 100}%` }}><b>{format(pts[hover].y)}</b><span>{xFormat(pts[hover].x)}</span></div>
        )}
      </div>
    </ChartFrame>
  );
}

// bars: [{ label, value }] as columns
export function ColumnChart({ title, bars, format = compact, height = 200 }) {
  const [hover, setHover] = useState(null);
  const W = 640, H = height, L = 52, R = 12, T = 18, B = 26;
  const max = Math.max(0, ...bars.map((b) => b.value || 0));
  const ticks = niceTicks(0, max || 1);
  const hi = ticks[ticks.length - 1];
  const band = (W - L - R) / Math.max(1, bars.length);
  const bw = Math.min(24, band * 0.6);
  const y = (v) => T + (1 - v / hi) * (H - T - B);
  const radius = 4;
  return (
    <ChartFrame title={title} table={{ head: ['Period', 'Value'], rows: bars.map((b) => [b.label, format(b.value || 0)]) }}>
      {bars.length === 0 ? <p className="empty">Nothing yet.</p> : (
        <div className="chart-wrap">
          <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label={title} onMouseLeave={() => setHover(null)}>
            {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="grid" /><text x={L - 8} y={y(t) + 4} className="axis" textAnchor="end">{format(t)}</text></g>)}
            {bars.map((b, i) => {
              const cx0 = L + band * i + band / 2;
              const v = Math.max(0, b.value || 0);
              const top = y(v), h = H - B - top;
              const r = Math.min(radius, h / 2);
              const x0 = cx0 - bw / 2;
              const path = h <= 0 ? '' : `M${x0},${H - B}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + bw - r}Q${x0 + bw},${top} ${x0 + bw},${top + r}V${H - B}Z`;
              return (
                <g key={i} onMouseEnter={() => setHover(i)}>
                  <rect x={L + band * i} y={T} width={band} height={H - T - B} fill="transparent" />
                  {path && <path d={path} fill="var(--series-1)" opacity={hover == null || hover === i ? 1 : 0.55} />}
                  <text x={cx0} y={H - 8} className="axis" textAnchor="middle">{b.label}</text>
                  {(hover === i || (bars.length <= 6 && v > 0)) && <text x={cx0} y={top - 6} className="value-label" textAnchor="middle">{format(v)}</text>}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </ChartFrame>
  );
}

// rows: [{ label, value, note }] horizontal bars
export function BarList({ title, rows, format = compact }) {
  const max = Math.max(1, ...rows.map((r) => r.value || 0));
  return (
    <ChartFrame title={title} table={{ head: ['', 'Value', ''], rows: rows.map((r) => [r.label, format(r.value || 0), r.note || '']) }}>
      {rows.length === 0 ? <p className="empty">Nothing yet.</p> : (
        <div className="barlist">
          {rows.map((r) => (
            <div key={r.label} className="barlist-row" title={r.note || ''}>
              <span className="barlist-label">{r.label}</span>
              <span className="barlist-track"><span className="barlist-bar" style={{ width: `${((r.value || 0) / max) * 100}%` }} /></span>
              <span className="barlist-value">{format(r.value || 0)}</span>
            </div>
          ))}
        </div>
      )}
    </ChartFrame>
  );
}
