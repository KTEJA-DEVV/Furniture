import { html, mount, $, $$, get, qs, dataTable, money, moneyShort, num, shortDay, today } from '../lib.js';
import { barChart, lineChart, donut, hbars, COLORS } from '../charts.js';

export async function render(view) {
  const f = { preset: 'last30', from: '', to: '' };
  mount(view, html`<div class="page-head"><div><h1>Analytics</h1><div class="sub">Sales performance, margins and slow-moving stock across all units.</div></div>
    <div class="chips" id="presets">${[['last7', 'Last 7 days'], ['last30', 'Last 30 days'], ['custom', 'Custom']].map(([k, l]) => html`<button class="chip ${f.preset === k ? 'on' : ''}" data-p="${k}">${l}</button>`)}</div></div>
    <div class="row hidden" id="custom" style="margin-bottom:14px"><input type="date" id="from" max="${today()}" style="width:auto"><span class="muted">to</span><input type="date" id="to" max="${today()}" style="width:auto"></div>
    <div id="an"><div class="loading"><span class="spin"></span></div></div>`);

  async function load() {
    const p = f.preset === 'custom' ? { from: f.from, to: f.to } : { preset: f.preset };
    if (f.preset === 'custom' && (!f.from || !f.to)) return;
    let a;
    try { a = await get(`/api/analytics?${qs(p)}`); } catch (e) { mount($('#an'), html`<div class="alert">${e.message}</div>`); return; }
    const t = a.totals; const mp = t.revenue ? (t.margin / t.revenue) * 100 : 0;
    const card = (l, v, n = '', cls = '') => html`<div class="card kpi ${cls}"><div class="lbl">${l}</div><div class="val">${v}</div><div class="note">${n}</div></div>`;
    mount($('#an'), html`<div class="grid kpis">${card('Revenue', moneyShort(t.revenue), `${num(t.orders)} invoices`, 'dark')}${card('Units sold', num(t.units))}${card('Gross margin', moneyShort(t.margin), `${mp.toFixed(1)}% of revenue`, 'ok')}
        ${card('Average invoice', money(t.orders ? t.revenue / t.orders : 0))}</div>
      <div class="grid g2" style="margin-bottom:18px"><div class="card"><div class="card-head"><h3>Revenue trend</h3><span class="small muted">per day, all branches</span></div><div id="trend"></div></div>
        <div class="card"><div class="card-head"><h3>Revenue by branch</h3></div><div id="bb"></div></div></div>
      <div class="grid g2" style="margin-bottom:18px"><div class="card"><div class="card-head"><h3>Revenue by category</h3></div><div id="cat"></div></div>
        <div class="card"><div class="card-head"><h3>Best sellers</h3><span class="small muted">units</span></div><div id="top"></div></div></div>
      <div class="card" style="margin-bottom:18px"><div class="card-head"><h3>Branch performance</h3></div><div id="perf"></div></div>
      <div class="card"><div class="card-head"><h3>Slow movers</h3><span class="small muted">in stock, no sales in this period</span></div><div id="slow"></div></div>`);
    const days = [...new Set(a.trend.map((x) => x.day))].sort();
    const sum = new Map(); for (const x of a.trend) sum.set(x.day, (sum.get(x.day) || 0) + x.revenue);
    lineChart($('#trend'), { labels: days.map(shortDay), series: [{ name: 'Revenue', values: days.map((d) => sum.get(d) || 0), color: COLORS[1] }], fmt: money });
    barChart($('#bb'), { labels: a.byBranch.map((b) => b.name), series: [{ name: 'Revenue', values: a.byBranch.map((b) => b.revenue), color: COLORS[0] }, { name: 'Margin', values: a.byBranch.map((b) => b.margin), color: COLORS[1] }], fmt: money });
    donut($('#cat'), { items: a.byCategory.map((c) => ({ label: c.name, value: c.revenue })), fmt: moneyShort, center: 'revenue' });
    hbars($('#top'), { items: a.topProducts.map((p) => ({ label: p.name, value: p.units })) });
    dataTable($('#perf'), { rows: a.byBranch, pageSize: 10, columns: [{ key: 'name', label: 'Branch' }, { key: 'orders', label: 'Invoices', align: 'right' }, { key: 'units', label: 'Units sold', align: 'right' },
      { key: 'revenue', label: 'Revenue', align: 'right', render: (b) => money(b.revenue) }, { key: 'margin', label: 'Margin', align: 'right', render: (b) => money(b.margin) },
      { key: 'stock_qty', label: 'Stock on hand', align: 'right', render: (b) => num(b.stock_qty) }, { key: 'stock_value', label: 'Stock value', align: 'right', render: (b) => money(b.stock_value) }] });
    dataTable($('#slow'), { rows: a.slow, pageSize: 8, empty: 'Every product with stock has sold in this period.', columns: [{ key: 'name', label: 'Product', render: (s) => html`<b>${s.name}</b><br><span class="small muted">${s.variant_name} · ${s.sku}</span>` },
      { key: 'qty', label: 'Units in stock', align: 'right' }, { key: 'value', label: 'Capital tied up', align: 'right', render: (s) => money(s.value) }] });
  }
  $$('#presets .chip').forEach((c) => { c.onclick = () => { f.preset = c.dataset.p; $$('#presets .chip').forEach((x) => x.classList.toggle('on', x === c)); $('#custom').classList.toggle('hidden', f.preset !== 'custom'); load(); }; });
  $('#from').onchange = (e) => { f.from = e.target.value; load(); }; $('#to').onchange = (e) => { f.to = e.target.value; load(); };
  await load();
  return { refresh: load };
}
