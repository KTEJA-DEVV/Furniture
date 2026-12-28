import { html, raw, esc, mount, num } from './lib.js';

export const COLORS = ['#202322', '#B89A62', '#7C8B7A', '#A66A55', '#5E7186', '#D8C7A3', '#7A5C6E', '#4E7F7B', '#C9A24B', '#9A9890'];

const niceMax = (m) => {
  if (m <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(m)); const f = m / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
};
const compact = (n) => (n >= 1e7 ? `${(n / 1e7).toFixed(1)}Cr` : n >= 1e5 ? `${(n / 1e5).toFixed(1)}L` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(Math.round(n)));

/** Grouped vertical bars. series: [{name, values, color}] */
export function barChart(el, { labels, series, height = 260, fmt = num, axisFmt = compact }) {
  const W = 640; const H = height; const L = 48; const R = 12; const T = 12; const B = 34;
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
  const iw = W - L - R; const ih = H - T - B; const gw = iw / labels.length;
  const bw = Math.min(34, (gw * 0.7) / series.length);
  const grid = [0, 1, 2, 3, 4].map((i) => { const y = T + ih - (ih * i) / 4; return `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="#ece9e0"/><text x="${L - 8}" y="${y + 4}" text-anchor="end">${axisFmt((max * i) / 4)}</text>`; }).join('');
  const bars = labels.map((lb, i) => {
    const gx = L + gw * i + (gw - bw * series.length) / 2;
    const rects = series.map((s, j) => {
      const h = (s.values[i] / max) * ih;
      return `<rect class="bar-rect" x="${gx + j * bw}" y="${T + ih - h}" width="${bw - 3}" height="${Math.max(h, 0)}" rx="4" fill="${s.color}"><title>${esc(lb)} · ${esc(s.name)}: ${esc(fmt(s.values[i]))}</title></rect>`;
    }).join('');
    const short = labels.length > 8 && lb.length > 7 ? `${lb.slice(0, 6)}…` : lb;
    return `${rects}<text x="${L + gw * i + gw / 2}" y="${H - 12}" text-anchor="middle">${esc(short)}</text>`;
  }).join('');
  mount(el, html`<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img">${raw(grid + bars)}</svg>${series.length > 1 ? html`<div class="legend">${series.map((s) => html`<span><i style="background:${s.color}"></i>${s.name}</span>`)}</div>` : ''}</div>`);
}

/** Line/area chart. series: [{name, values, color}] */
export function lineChart(el, { labels, series, height = 260, fmt = num, axisFmt = compact }) {
  const W = 640; const H = height; const L = 48; const R = 14; const T = 12; const B = 34;
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
  const iw = W - L - R; const ih = H - T - B;
  const x = (i) => L + (labels.length === 1 ? iw / 2 : (iw * i) / (labels.length - 1));
  const y = (v) => T + ih - (v / max) * ih;
  const grid = [0, 1, 2, 3, 4].map((i) => { const yy = T + ih - (ih * i) / 4; return `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#ece9e0"/><text x="${L - 8}" y="${yy + 4}" text-anchor="end">${axisFmt((max * i) / 4)}</text>`; }).join('');
  const step = Math.ceil(labels.length / 8);
  const xl = labels.map((lb, i) => (i % step === 0 ? `<text x="${x(i)}" y="${H - 12}" text-anchor="middle">${esc(lb)}</text>` : '')).join('');
  const paths = series.map((s, si) => {
    const pts = s.values.map((v, i) => `${x(i)},${y(v)}`);
    const area = `M${x(0)},${T + ih} L${pts.join(' L')} L${x(labels.length - 1)},${T + ih} Z`;
    const dots = s.values.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="3.5" fill="#fff" stroke="${s.color}" stroke-width="2"><title>${esc(labels[i])} · ${esc(s.name)}: ${esc(fmt(v))}</title></circle>`).join('');
    return `<defs><linearGradient id="g${si}${labels.length}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".22"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient></defs>
      <path d="${area}" fill="url(#g${si}${labels.length})"/><path d="M${pts.join(' L')}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
  }).join('');
  mount(el, html`<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img">${raw(grid + xl + paths)}</svg><div class="legend">${series.map((s) => html`<span><i style="background:${s.color}"></i>${s.name}</span>`)}</div></div>`);
}

/** Donut. items: [{label, value}] */
export function donut(el, { items, fmt = num, center = '' }) {
  const total = items.reduce((a, b) => a + b.value, 0);
  const R = 70; const C = 2 * Math.PI * R;
  let off = 0;
  const segs = total ? items.map((it, i) => {
    const len = (it.value / total) * C;
    const s = `<circle cx="100" cy="100" r="${R}" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="26" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 100 100)"><title>${esc(it.label)}: ${esc(fmt(it.value))} (${((it.value / total) * 100).toFixed(1)}%)</title></circle>`;
    off += len; return s;
  }).join('') : `<circle cx="100" cy="100" r="${R}" fill="none" stroke="#ece9e0" stroke-width="26"/>`;
  mount(el, html`<div class="donut-wrap"><svg viewBox="0 0 200 200">${raw(segs)}<text x="100" y="96" text-anchor="middle" style="font-size:22px;font-family:Georgia,serif;fill:#202322;font-weight:600">${fmt(total)}</text><text x="100" y="116" text-anchor="middle">${center}</text></svg>
    <div class="donut-legend">${items.map((it, i) => html`<div class="li"><span class="sw" style="background:${COLORS[i % COLORS.length]}"></span>${it.label}<b>${total ? `${((it.value / total) * 100).toFixed(0)}%` : '0%'}</b></div>`)}</div></div>`);
}

/** Horizontal progress bars. items: [{label, value, sub?}] */
export function hbars(el, { items, fmt = num, color }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  mount(el, html`<div class="hbar">${items.map((i) => html`<div class="r"><span title="${i.label}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${i.label}</span><div class="tr"><div class="fl" style="width:${(i.value / max) * 100}%;${color ? `background:${color}` : ''}"></div></div><b>${fmt(i.value)}</b></div>`)}</div>`);
}
