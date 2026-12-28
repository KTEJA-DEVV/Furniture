import { html, mount, $, $$, get, put, qs, state, isAdmin, can, dataTable, thumb, productArt, statusPill, money, num, dateTime, debounce, modal, toast, busy, exportMenu, formData } from '../lib.js';
import { openStockIn, openStockOut, openAdjust, txTable } from './stock.js';

export async function render(view, query) {
  const f = { q: query.q || '', branch_id: isAdmin() ? query.branch_id || 'all' : state.user.branch_id, category: query.category || '', status: query.status || '', recent: '' };
  let view_ = isAdmin() && f.branch_id === 'all' ? 'consolidated' : 'rows';
  const exp = exportMenu('inventory', () => ({ ...f }));
  mount(view, html`<div class="page-head"><div><h1>${isAdmin() ? 'Inventory' : 'My inventory'}</h1><div class="sub" id="inv-sub"></div></div>
    <div class="row no-print">${can('stock.in') || isAdmin() ? html`<button class="btn" id="a-in">+ Stock in</button>` : ''}${can('stock.out') || isAdmin() ? html`<button class="btn" id="a-out">Stock out</button>` : ''}
      ${can('stock.adjust') ? html`<button class="btn" id="a-adj">Adjust</button>` : ''}${exp.tpl}</div></div>
    <div class="card"><div class="toolbar no-print"><input type="search" id="q" placeholder="Search name, SKU, category, brand, branch…" value="${f.q}">
      ${isAdmin() ? html`<select id="branch"><option value="all">All branches</option>${state.branches.map((b) => html`<option value="${b.id}" ${String(b.id) === String(f.branch_id) ? 'selected' : ''}>${b.name}</option>`)}</select>` : ''}
      <select id="cat"><option value="">All categories</option>${state.categories.map((c) => html`<option ${c === f.category ? 'selected' : ''}>${c}</option>`)}</select>
      ${isAdmin() ? html`<select id="mode"><option value="consolidated">Consolidated view</option><option value="rows">Branch rows</option></select>` : ''}</div>
      <div class="chips no-print" style="margin-bottom:16px" id="chips">${[['', 'All'], ['in', 'In stock'], ['low', 'Low stock'], ['out', 'Out of stock'], ['recent', 'Recently updated']].map(([k, l]) => html`<button class="chip ${(f.status || (f.recent ? 'recent' : '')) === k ? 'on' : ''}" data-s="${k}">${l}</button>`)}</div>
      <div id="tbl"></div></div>`);
  exp.bind(view);
  let rows = [];

  const load = async () => {
    const params = { q: f.q, branch_id: f.branch_id, category: f.category, status: f.status, recent: f.recent };
    rows = await get(`/api/inventory?${qs(params)}`);
    draw();
  };
  function draw() {
    const scope = f.branch_id === 'all' ? 'all branches' : state.branches.find((b) => String(b.id) === String(f.branch_id))?.name;
    const units = rows.reduce((a, r) => a + r.qty, 0);
    $('#inv-sub').textContent = `${num(new Set(rows.map((r) => r.variant_id)).size)} variants · ${num(units)} units · ${money(rows.reduce((a, r) => a + r.value, 0))} at cost · ${scope}`;
    if (isAdmin() && view_ === 'consolidated' && f.branch_id === 'all') return drawConsolidated();
    dataTable($('#tbl'), { rows, pageSize: 12, empty: 'No inventory matches these filters.', onRow: showItem, columns: [
      { key: 'product_name', label: 'Product', render: (r) => html`<div class="prod">${thumb(r.category, r.image_url)}<div><b>${r.product_name}</b><span class="small muted">${r.variant_name}${r.color ? ` · ${r.color}` : ''}</span></div></div>` },
      { key: 'sku', label: 'SKU', render: (r) => html`<span class="mono">${r.sku}</span>` },
      { key: 'category', label: 'Category' }, { key: 'brand', label: 'Brand' },
      ...(isAdmin() ? [{ key: 'branch_name', label: 'Branch' }] : []),
      { key: 'qty', label: 'Qty', align: 'right', render: (r) => html`<b>${r.qty}</b><span class="muted small"> / min ${r.min_stock}</span>` },
      { key: 'status', label: 'Status', render: (r) => statusPill(r.status) },
      { key: 'value', label: 'Value', align: 'right', render: (r) => money(r.value) },
      { key: 'updated_at', label: 'Updated', render: (r) => html`<span class="small muted nowrap">${dateTime(r.updated_at)}</span>` },
    ] });
  }
  function drawConsolidated() {
    const by = new Map();
    for (const r of rows) {
      if (!by.has(r.variant_id)) by.set(r.variant_id, { ...r, total: 0, value: 0, cells: {}, low: 0, out: 0 });
      const g = by.get(r.variant_id);
      g.total += r.qty; g.value += r.value; g.cells[r.branch_id] = r; if (r.status === 'low') g.low++; if (r.status === 'out') g.out++;
    }
    const data = [...by.values()];
    const cell = (g, b) => { const c = g.cells[b.id]; return c ? html`<span class="pill ${c.status}" style="min-width:34px;justify-content:center">${c.qty}</span>` : html`<span class="muted">–</span>`; };
    dataTable($('#tbl'), { rows: data, pageSize: 12, empty: 'No inventory matches these filters.', onRow: (g) => { f.branch_id = 'all'; showItem(g); }, columns: [
      { key: 'product_name', label: 'Product', render: (r) => html`<div class="prod">${thumb(r.category, r.image_url)}<div><b>${r.product_name}</b><span class="small muted">${r.variant_name}</span></div></div>` },
      { key: 'sku', label: 'SKU', render: (r) => html`<span class="mono">${r.sku}</span>` },
      { key: 'category', label: 'Category' },
      ...state.branches.map((b) => ({ key: `b${b.id}`, label: b.name.replace('Unit ', 'U'), align: 'right', value: (g) => g.cells[b.id]?.qty ?? -1, render: (g) => cell(g, b) })),
      { key: 'total', label: 'Total', align: 'right', render: (g) => html`<b>${g.total}</b>` },
      { key: 'value', label: 'Value', align: 'right', render: (g) => money(g.value) },
    ] });
  }

  async function showItem(r) {
    const m = modal({ title: `${r.product_name} · ${r.variant_name}`, size: 'lg', body: html`<div class="loading"><span class="spin"></span></div>` });
    const bid = f.branch_id !== 'all' ? f.branch_id : (r.branch_id && view_ === 'rows' ? r.branch_id : '');
    const [stock, tx] = await Promise.all([get(`/api/inventory?${qs({ variant_id: r.variant_id, branch_id: bid })}`), get(`/api/transactions?${qs({ variant_id: r.variant_id, branch_id: bid, limit: 100 })}`)]);
    const info = stock[0] || r;
    mount(m.body, html`<div class="row" style="align-items:flex-start;gap:20px;margin-bottom:16px"><div class="thumb" style="width:110px;height:110px">${productArt(info.category, info.image_url)}</div>
      <dl class="kv" style="flex:1"><dt>SKU</dt><dd class="mono">${info.sku}</dd><dt>Category / brand</dt><dd>${info.category}${info.brand ? ` · ${info.brand}` : ''}</dd><dt>Size</dt><dd>${info.size || '–'}</dd>
        <dt>Color / material</dt><dd>${info.color || '–'} · ${info.material || '–'}</dd><dt>Price</dt><dd>Cost ${money(info.purchase_price)} · Sell ${money(info.selling_price)}</dd><dt>Supplier</dt><dd>${info.supplier_name || '–'}</dd></dl></div>
      <h3 style="margin-bottom:8px">Stock by branch</h3><div id="st"></div>
      <h3 style="margin:18px 0 8px">Transaction history</h3><div id="th"></div>`);
    dataTable($('#st', m.el), { rows: stock, pageSize: 10, columns: [
      { key: 'branch_name', label: 'Branch' }, { key: 'qty', label: 'Qty', align: 'right', render: (x) => html`<b>${x.qty}</b>` },
      { key: 'min_stock', label: 'Minimum', align: 'right' }, { key: 'status', label: 'Status', render: (x) => statusPill(x.status) },
      { key: 'act', label: '', sort: false, render: (x) => html`${can('inventory.threshold') || isAdmin() ? html`<button class="btn sm" data-th="${x.branch_id}" data-min="${x.min_stock}">Set minimum</button>` : ''}
        ${can('stock.adjust') || isAdmin() ? html`<button class="btn sm" data-adj="${x.branch_id}">Adjust</button>` : ''}` }] });
    txTable($('#th', m.el), tx, { showBranch: isAdmin() && !bid, pageSize: 6 });
    $$('[data-th]', m.el).forEach((b) => { b.onclick = () => setMin(b.dataset.th, r, Number(b.dataset.min), m); });
    $$('[data-adj]', m.el).forEach((b) => { b.onclick = () => { m.close(); openAdjust({ branchId: isAdmin() ? Number(b.dataset.adj) : state.user.branch_id, preset: { ...info, variant_id: info.variant_id }, onDone: load }); }; });
  }
  function setMin(branchId, r, current, parent) {
    const m = modal({ title: 'Minimum stock threshold', size: 'sm', body: html`<form><div class="field"><label>Alert when stock is at or below</label><input type="number" name="min" min="0" value="${current}" required></div><button class="btn primary" type="submit">Save</button></form>` });
    $('form', m.el).onsubmit = async (e) => {
      e.preventDefault();
      await busy($('button', m.el), async () => { await put('/api/inventory/threshold', { branch_id: Number(branchId), variant_id: r.variant_id, min_stock: Number(formData(e.target).min) }); toast('Threshold updated', 'success'); m.close(); parent.close(); load(); });
    };
  }

  const reload = debounce(load, 250);
  $('#q').oninput = (e) => { f.q = e.target.value; reload(); };
  $('#cat').onchange = (e) => { f.category = e.target.value; load(); };
  if ($('#branch')) $('#branch').onchange = (e) => { f.branch_id = e.target.value; view_ = f.branch_id === 'all' ? $('#mode').value : 'rows'; load(); };
  if ($('#mode')) $('#mode').onchange = (e) => { view_ = e.target.value; draw(); };
  $$('#chips .chip').forEach((c) => { c.onclick = () => {
    const s = c.dataset.s; f.status = s === 'recent' ? '' : s; f.recent = s === 'recent' ? 7 : '';
    $$('#chips .chip').forEach((x) => x.classList.toggle('on', x === c)); load();
  }; });
  const bid = () => (isAdmin() ? (f.branch_id !== 'all' ? Number(f.branch_id) : null) : state.user.branch_id);
  if ($('#a-in')) $('#a-in').onclick = () => openStockIn({ branchId: bid(), onDone: load });
  if ($('#a-out')) $('#a-out').onclick = () => openStockOut({ branchId: bid(), onDone: load });
  if ($('#a-adj')) $('#a-adj').onclick = () => openAdjust({ branchId: bid(), onDone: load });
  await load();
  return { refresh: load };
}
