import { html, mount, $, $$, get, qs, state, isAdmin, num, money, moneyShort, statusPill, shortDay, ago, TYPE_LABEL, can } from '../lib.js';
import { barChart, lineChart, donut, hbars, COLORS } from '../charts.js';
import { openStockIn, openStockOut } from './stock.js';

export async function render(view, query) {
  let branch = isAdmin() ? query.branch_id || 'all' : String(state.user.branch_id);
  mount(view, html`<div class="page-head"><div><h1>${isAdmin() ? 'Business overview' : state.user.branch_name}</h1><div class="sub" id="dash-sub"></div></div>
    <div class="row">${isAdmin() ? html`<select id="branch-sel" aria-label="Branch">
        <option value="all">All units</option>${state.branches.map((b) => html`<option value="${b.id}" ${String(b.id) === branch ? 'selected' : ''}>${b.name}</option>`)}</select>` : ''}
      ${can('stock.in') ? html`<button class="btn" id="b-in">+ Stock in</button>` : ''}${can('stock.out') ? html`<button class="btn primary" id="b-out">Record sale</button>` : ''}</div></div>
    <div id="dash"><div class="loading"><span class="spin"></span></div></div>`);
  const sel = $('#branch-sel');
  if (sel) sel.onchange = () => { branch = sel.value; history.replaceState(null, '', `#/dashboard${branch === 'all' ? '' : `?branch_id=${branch}`}`); load(); };
  if ($('#b-in')) $('#b-in').onclick = () => openStockIn({ branchId: isAdmin() ? null : state.user.branch_id, onDone: load });
  if ($('#b-out')) $('#b-out').onclick = () => openStockOut({ branchId: isAdmin() ? null : state.user.branch_id, onDone: load });

  async function load() {
    const d = await get(`/api/dashboard?${qs({ branch_id: branch })}`);
    const k = d.kpis;
    const scopeName = branch === 'all' ? 'all units' : state.branches.find((b) => String(b.id) === String(branch))?.name;
    $('#dash-sub').textContent = `Live figures for ${scopeName}. Updated ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
    const card = (label, value, note = '', cls = '') => html`<div class="card kpi ${cls}"><div class="lbl">${label}</div><div class="val">${value}</div><div class="note">${note}</div></div>`;
    mount($('#dash'), html`
      <div class="grid kpis">
        ${card('Total products', num(k.total_products), `${num(k.total_variants)} variants`)}
        ${card('Total stock quantity', num(k.total_qty), k.in_transit ? `+ ${num(k.in_transit)} in transit (not counted)` : 'units on hand')}
        ${card('Inventory value', moneyShort(k.inventory_value), `at cost · retail ${moneyShort(k.retail_value)}`, 'dark')}
        ${card('Available stock', num(k.available_stock), k.reserved ? `${num(k.reserved)} reserved for approved transfers` : 'not reserved', 'ok')}
        ${card('Low stock items', num(k.low_stock), 'at or below minimum', 'warn')}
        ${card('Out of stock', num(k.out_of_stock), 'need restocking', 'bad')}
        ${card('Units / branches', num(k.branches), isAdmin() ? 'active' : state.user.branch_name)}
        ${card("Today's stock in", num(k.today_in), 'purchases, returns, transfers in', 'ok')}
        ${card("Today's stock out", num(k.today_out), 'sales, removals, damage, transfers out')}
      </div>
      <div class="grid g2" style="margin-bottom:18px">
        ${isAdmin() && branch === 'all' ? html`<div class="card"><div class="card-head"><h3>Branch-wise inventory</h3><span class="small muted">units on hand</span></div><div id="c-branch"></div></div>
          <div class="card"><div class="card-head"><h3>Inventory value by branch</h3><span class="small muted">at cost</span></div><div id="c-value"></div></div>` : ''}
        <div class="card"><div class="card-head"><h3>Daily stock in vs out</h3><span class="small muted">last 14 days</span></div><div id="c-daily"></div></div>
        <div class="card"><div class="card-head"><h3>Category-wise stock</h3></div><div id="c-cat"></div></div>
      </div>
      <div class="grid g2" style="margin-bottom:18px">
        <div class="card"><div class="card-head"><h3>Top 10 products by stock</h3></div><div id="c-top"></div></div>
        <div class="card"><div class="card-head"><h3>Low-stock overview</h3><a href="#/inventory?status=low">View all</a></div><div id="c-low"></div></div>
      </div>
      <div class="card"><div class="card-head"><h3>Recent stock activity</h3><a href="#/${isAdmin() ? 'activity' : 'inventory'}">View all</a></div><div id="c-recent" class="activity"></div></div>`);
    if (d.byBranch.length) {
      barChart($('#c-branch'), { labels: d.byBranch.map((b) => b.name), series: [{ name: 'Units', values: d.byBranch.map((b) => b.qty), color: COLORS[1] }] });
      barChart($('#c-value'), { labels: d.byBranch.map((b) => b.name), series: [{ name: 'Value', values: d.byBranch.map((b) => b.value), color: COLORS[0] }], fmt: money });
    }
    lineChart($('#c-daily'), { labels: d.daily.map((x) => shortDay(x.day)), series: [{ name: 'Stock in', values: d.daily.map((x) => x.stock_in), color: '#3f7d5a' }, { name: 'Stock out', values: d.daily.map((x) => x.stock_out), color: '#B89A62' }] });
    donut($('#c-cat'), { items: d.byCategory.map((c) => ({ label: c.name, value: c.qty })), center: 'units' });
    hbars($('#c-top'), { items: d.top.map((t) => ({ label: t.name, value: t.qty })) });
    mount($('#c-low'), d.lowList.length ? html`<div class="table-wrap"><table><tbody>${d.lowList.map((r) => html`<tr><td><b>${r.product_name}</b><br><span class="small muted">${r.variant_name} · ${r.sku}${isAdmin() ? ` · ${r.branch_name}` : ''}</span></td>
      <td class="right nowrap"><b>${r.qty}</b> <span class="muted small">/ min ${r.min_stock}</span></td><td>${statusPill(r.qty === 0 ? 'out' : 'low')}</td></tr>`)}</tbody></table></div>` : html`<div class="empty">All products are above their minimum stock.</div>`);
    mount($('#c-recent'), d.recent.length ? html`${d.recent.map((r) => {
      const pos = r.qty_change > 0;
      return html`<div class="a"><span class="ico ${pos ? 'pos' : 'neg'}">${pos ? '+' : '−'}${Math.abs(r.qty_change)}</span><div style="flex:1"><b>${TYPE_LABEL[r.type]}</b> · ${r.product_name} <span class="muted">(${r.variant_name})</span>
        <div class="small muted">${isAdmin() ? `${r.branch_name} · ` : ''}${r.user_name || 'System'} · stock now ${r.new_qty}</div></div><span class="small muted nowrap">${ago(r.created_at)}</span></div>`;
    })}` : html`<div class="empty">No activity yet.</div>`);
  }
  await load();
  return { refresh: load };
}
