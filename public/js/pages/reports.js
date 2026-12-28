import { html, mount, $, $$, get, post, qs, state, isAdmin, can, dataTable, money, num, shortDay, today, toast, busy, exportMenu, icon, dateTime, statusPill } from '../lib.js';
import { barChart, COLORS } from '../charts.js';

const PRESETS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['last7', 'Last 7 days'], ['last30', 'Last 30 days'], ['custom', 'Custom range']];

export async function render(view, query) {
  const f = { preset: query.from ? 'custom' : 'today', from: query.from || today(), to: query.to || today(), branch_id: isAdmin() ? query.branch_id || 'all' : state.user.branch_id };
  const params = () => (f.preset === 'custom' ? { from: f.from, to: f.to, branch_id: f.branch_id } : { preset: f.preset, branch_id: f.branch_id });
  const exp = exportMenu('report', params);
  mount(view, html`<div class="page-head"><div><h1>Daily reports</h1><div class="sub">Opening and closing stock, movements and sales for any period. A report is also generated automatically at the end of each business day.</div></div>
    <div class="row no-print">${exp.tpl}<button class="btn" id="print">${icon('print')} Print</button>${isAdmin() ? html`<button class="btn" id="gen">Generate today's report now</button>` : ''}</div></div>
    <div class="card no-print" style="margin-bottom:18px"><div class="toolbar" style="margin:0">
      <div class="chips" id="presets">${PRESETS.map(([k, l]) => html`<button class="chip ${f.preset === k ? 'on' : ''}" data-p="${k}">${l}</button>`)}</div>
      <span id="custom" class="row ${f.preset === 'custom' ? '' : 'hidden'}"><input type="date" id="from" value="${f.from}" max="${today()}"><span class="muted">to</span><input type="date" id="to" value="${f.to}" max="${today()}"></span>
      ${isAdmin() ? html`<select id="branch" style="margin-left:auto"><option value="all">All branches (compare)</option>${state.branches.map((b) => html`<option value="${b.id}" ${String(b.id) === String(f.branch_id) ? 'selected' : ''}>${b.name}</option>`)}</select>` : ''}</div></div>
    <div id="rep"><div class="loading"><span class="spin"></span></div></div>
    <div class="card no-print" style="margin-top:18px"><div class="card-head"><h3>Automatically generated daily reports</h3><span class="small muted">stored at end of day</span></div><div id="snaps"></div></div>`);
  exp.bind(view);

  async function load() {
    if (f.preset === 'custom' && f.from > f.to) { mount($('#rep'), html`<div class="alert">The start date must not be after the end date.</div>`); return; }
    let r;
    try { r = await get(`/api/reports?${qs(params())}`); } catch (e) { mount($('#rep'), html`<div class="alert">${e.message}</div>`); return; }
    const t = r.totals;
    const card = (l, v, cls = '', note = '') => html`<div class="card kpi ${cls}"><div class="lbl">${l}</div><div class="val">${v}</div>${note ? html`<div class="note">${note}</div>` : ''}</div>`;
    const range = r.from === r.to ? shortDay(r.from) : `${shortDay(r.from)} – ${shortDay(r.to)}`;
    mount($('#rep'), html`<div class="print-only" style="margin-bottom:12px"><h2>Stock report: ${r.scope}</h2><div>${r.from} to ${r.to} · generated ${new Date().toLocaleString('en-IN')}</div></div>
      <div class="muted" style="margin-bottom:12px">${r.scope} · ${range}</div>
      <div class="grid kpis">
        ${card('Opening stock', num(t.opening))}${card('Stock received', num(t.received), 'ok', `purchase value ${money(t.purchase_value)}`)}${card('Stock sold', num(t.sold), '', `sales value ${money(t.sales_value)}`)}
        ${card('Transferred in', num(t.transfer_in))}${card('Transferred out', num(t.transfer_out))}${card('Damaged / missing', num(t.damaged), 'bad')}
        ${card('Returned', num(t.returned))}${card('Closing stock', num(t.closing), 'dark', r.in_transit ? `${num(r.in_transit)} more units in transit` : '')}
        ${card('Total sales value', money(t.sales_value), 'ok')}${card('Total purchase value', money(t.purchase_value))}
        ${card('Low-stock products', num(r.low_stock.length), 'warn')}${card('Out-of-stock products', num(r.out_of_stock.length), 'bad')}</div>
      ${t.other_out || t.corrections ? html`<div class="small muted" style="margin:-8px 0 16px">Also included in the closing figure: ${num(t.other_out)} units removed (display/sample/other) and ${t.corrections > 0 ? '+' : ''}${num(t.corrections)} units from manual corrections.</div>` : ''}
      <div class="card" style="margin-bottom:18px"><div class="card-head"><h3>${r.branches.length > 1 ? 'Branch comparison' : 'Branch summary'}</h3></div><div id="cmp"></div></div>
      ${r.branches.length > 1 ? html`<div class="card" style="margin-bottom:18px"><div class="card-head"><h3>Received vs sold by branch</h3></div><div id="cmpchart"></div></div>` : ''}
      ${r.daily.length > 1 ? html`<div class="card" style="margin-bottom:18px"><div class="card-head"><h3>Day by day</h3></div><div id="daily"></div></div>` : ''}
      <div class="grid g2"><div class="card"><div class="card-head"><h3>Low-stock products</h3></div><div id="low"></div></div><div class="card"><div class="card-head"><h3>Out-of-stock products</h3></div><div id="out"></div></div></div>`);
    const rows = [...r.branches.map((b) => ({ ...b })), ...(r.branches.length > 1 ? [{ ...t, branch_name: 'All branches', low_stock: r.low_stock.length, out_of_stock: r.out_of_stock.length, total: true }] : [])];
    dataTable($('#cmp'), { rows, pageSize: 10, columns: [
      { key: 'branch_name', label: 'Branch', render: (b) => (b.total ? html`<b>${b.branch_name}</b>` : b.branch_name) },
      ...[['opening', 'Opening'], ['received', 'Received'], ['sold', 'Sold'], ['transfer_in', 'Transfer in'], ['transfer_out', 'Transfer out'], ['damaged', 'Damaged'], ['returned', 'Returned']].map(([k, l]) => ({ key: k, label: l, align: 'right', render: (b) => num(b[k]) })),
      { key: 'closing', label: 'Closing', align: 'right', render: (b) => html`<b>${num(b.closing)}</b>` },
      { key: 'sales_value', label: 'Sales value', align: 'right', render: (b) => money(b.sales_value) }, { key: 'purchase_value', label: 'Purchases', align: 'right', render: (b) => money(b.purchase_value) },
      { key: 'low_stock', label: 'Low', align: 'right' }, { key: 'out_of_stock', label: 'Out', align: 'right' }] });
    if ($('#cmpchart')) barChart($('#cmpchart'), { labels: r.branches.map((b) => b.branch_name), series: [{ name: 'Received', values: r.branches.map((b) => b.received), color: COLORS[1] }, { name: 'Sold', values: r.branches.map((b) => b.sold), color: COLORS[0] }, { name: 'Damaged', values: r.branches.map((b) => b.damaged), color: COLORS[3] }] });
    if ($('#daily')) dataTable($('#daily'), { rows: r.daily, pageSize: 10, sort: 'day', dir: 'desc', columns: [
      { key: 'day', label: 'Date', render: (d) => shortDay(d.day) }, ...[['received', 'Received'], ['sold', 'Sold'], ['transfer_in', 'Transfer in'], ['transfer_out', 'Transfer out'], ['damaged', 'Damaged'], ['returned', 'Returned']].map(([k, l]) => ({ key: k, label: l, align: 'right' })),
      { key: 'sales_value', label: 'Sales value', align: 'right', render: (d) => money(d.sales_value) }] });
    const stockCols = [{ key: 'product_name', label: 'Product', render: (s) => html`<b>${s.product_name}</b><br><span class="small muted">${s.variant_name} · ${s.sku}</span>` }, ...(r.branches.length > 1 ? [{ key: 'branch_name', label: 'Branch' }] : []),
      { key: 'qty', label: 'Qty', align: 'right', render: (s) => html`${s.qty} <span class="muted small">/ ${s.min_stock}</span>` }];
    dataTable($('#low'), { rows: r.low_stock, pageSize: 8, columns: stockCols, empty: 'No low-stock products.' });
    dataTable($('#out'), { rows: r.out_of_stock, pageSize: 8, columns: stockCols, empty: 'No out-of-stock products.' });
  }

  async function loadSnaps() {
    const s = await get(`/api/reports/snapshots?${qs({ branch_id: f.branch_id })}`);
    mount($('#snaps'), s.length ? html`<div class="row">${s.slice(0, 21).map((x) => html`<button class="chip" data-day="${x.report_day}" title="Generated ${dateTime(x.generated_at)}">${shortDay(x.report_day)}</button>`)}</div>` : html`<div class="empty">No stored reports yet. They are created automatically after ${'the daily cut-off time'}.</div>`);
    $$('[data-day]', view).forEach((b) => { b.onclick = () => { f.preset = 'custom'; f.from = f.to = b.dataset.day; $('#from').value = $('#to').value = f.from; sync(); load(); window.scrollTo({ top: 0, behavior: 'smooth' }); }; });
  }
  const sync = () => { $$('#presets .chip').forEach((c) => c.classList.toggle('on', c.dataset.p === f.preset)); $('#custom').classList.toggle('hidden', f.preset !== 'custom'); };
  $$('#presets .chip').forEach((c) => { c.onclick = () => { f.preset = c.dataset.p; sync(); load(); }; });
  $('#from').onchange = (e) => { f.from = e.target.value; if (f.from) load(); };
  $('#to').onchange = (e) => { f.to = e.target.value; if (f.to) load(); };
  if ($('#branch')) $('#branch').onchange = (e) => { f.branch_id = e.target.value; load(); loadSnaps(); };
  $('#print').onclick = () => window.print();
  if ($('#gen')) $('#gen').onclick = (e) => busy(e.currentTarget, async () => { const r = await post('/api/reports/generate', {}); toast(`Report stored for ${r.day}`, 'success'); loadSnaps(); });
  await Promise.all([load(), loadSnaps()]);
  return { refresh: load };
}
