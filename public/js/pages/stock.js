import { html, mount, $, $$, get, post, qs, state, isAdmin, can, uid, toast, modal, variantPicker, busy, dataTable, money, num, dateTime, TYPE_LABEL, formData, esc } from '../lib.js';

const branchSelect = (id = 'f-branch') => html`<div class="field"><label>Branch</label><select name="branch_id" id="${id}" required>
  <option value="">Select branch…</option>${state.branches.map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select></div>`;

// ------------------------------------------------------------------ Stock in
export async function stockInForm(host, { branchId, onDone }) {
  const suppliers = await get('/api/suppliers');
  let picked = null; let requestId = uid();
  mount(host, html`<form id="si" novalidate>
    ${isAdmin() && !branchId ? branchSelect('si-branch') : ''}
    <div id="si-pick"></div>
    <div class="form-grid">
      <div class="field"><label>Received quantity</label><input type="number" name="qty" min="1" step="1" required></div>
      <div class="field"><label>Purchase price (per unit)</label><input type="number" name="purchase_price" min="0" step="0.01" required></div>
      <div class="field"><label>Supplier</label><select name="supplier_id" id="si-sup"><option value="">Select supplier…</option>${suppliers.map((s) => html`<option value="${s.id}">${s.name}</option>`)}<option value="new">+ New supplier…</option></select></div>
      <div class="field"><label>Invoice / reference number</label><input type="text" name="reference" maxlength="60" required></div>
      <div class="full hidden" id="si-new" style="grid-column:1/-1"><div class="form-grid">
        <div class="field"><label>New supplier name</label><input type="text" name="supplier_name" maxlength="120"></div>
        <div class="field"><label>Contact person</label><input type="text" name="supplier_contact" maxlength="120"></div>
        <div class="field"><label>Phone</label><input type="text" name="supplier_phone" maxlength="40"></div>
        <div class="field"><label>Email</label><input type="email" name="supplier_email" maxlength="120"></div></div></div>
      <div class="field full"><label>Note (optional)</label><input type="text" name="note" maxlength="500"></div>
    </div>
    <div id="si-err"></div>
    <button class="btn primary" type="submit">Save stock in</button></form>`);
  const f = $('#si', host);
  const bsel = $('#si-branch', host);
  const bid = () => (bsel ? bsel.value : branchId);
  const picker = variantPicker($('#si-pick', host), { branchId: bid, onPick: (r) => { picked = r; if (r) f.purchase_price.value = r.purchase_price; if (r) { const sup = suppliers.find((s) => s.name === r.supplier_name); if (sup && !f.supplier_id.value) f.supplier_id.value = sup.id; } } });
  if (bsel) bsel.onchange = () => { picker.setBranchChanged(); picked = null; };
  $('#si-sup', host).onchange = (e) => $('#si-new', host).classList.toggle('hidden', e.target.value !== 'new');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = formData(f);
    const err = $('#si-err', host); err.innerHTML = '';
    if (!bid()) return mount(err, html`<div class="alert">Select a branch.</div>`);
    if (!picked) return mount(err, html`<div class="alert">Choose a product from the list.</div>`);
    const body = { request_id: requestId, branch_id: bid(), variant_id: picked.variant_id, qty: Number(d.qty), purchase_price: Number(d.purchase_price), reference: d.reference, note: d.note };
    if (d.supplier_id === 'new') Object.assign(body, { supplier_name: d.supplier_name, supplier_contact: d.supplier_contact, supplier_phone: d.supplier_phone, supplier_email: d.supplier_email });
    else if (d.supplier_id) body.supplier_id = Number(d.supplier_id);
    await busy($('button[type=submit]', f), async () => {
      try {
        const r = await post('/api/stock/in', body);
        toast(`Stock received. ${r.sku} is now ${r.new_qty}.`, 'success');
        requestId = uid(); onDone?.();
      } catch (ex) { mount(err, html`<div class="alert">${ex.message}</div>`); }
    });
  };
}
export function openStockIn({ branchId, onDone } = {}) {
  const m = modal({ title: 'Record stock received', body: html`<div id="m-form"></div>` });
  stockInForm($('#m-form', m.el), { branchId, onDone: () => { m.close(); onDone?.(); } });
}

// ------------------------------------------------------------------ Stock out
export const OUT_REASONS = { sale: 'Sale to customer', showroom_display: 'Showroom display', sample_gift: 'Sample / gift', other: 'Other removal' };

export function stockOutForm(host, { branchId, onDone }) {
  let requestId = uid();
  const lines = []; // { picker, picked }
  mount(host, html`<form id="so" novalidate>
    ${isAdmin() && !branchId ? branchSelect('so-branch') : ''}
    <div class="form-grid">
      <div class="field"><label>Reason</label><select name="reason" id="so-reason">${Object.entries(OUT_REASONS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></div>
      <div class="field"><label id="so-inv-l">Invoice number</label><input type="text" name="invoice_no" maxlength="60"></div>
      <div class="field" id="so-cust"><label>Customer (optional)</label><input type="text" name="customer_name" maxlength="120"></div>
      <div class="field hidden" id="so-note"><label>Note</label><input type="text" name="note" maxlength="500"></div>
    </div>
    <div id="so-lines"></div>
    <button type="button" class="btn sm" id="so-add">+ Add another product</button>
    <div class="row" style="justify-content:space-between;margin:16px 0"><span class="muted">Total sale value</span><b id="so-total" style="font-family:var(--serif);font-size:20px">${money(0)}</b></div>
    <div id="so-err"></div><button class="btn primary" type="submit">Deduct stock</button></form>`);
  const f = $('#so', host); const bsel = $('#so-branch', host);
  const bid = () => (bsel ? bsel.value : branchId);
  const total = () => { const t = lines.reduce((a, l) => a + (Number(l.qty.value) || 0) * (Number(l.price.value) || 0), 0); $('#so-total', host).textContent = money(t); };
  function addLine() {
    const row = document.createElement('div');
    row.className = 'card'; row.style.cssText = 'padding:14px;margin-bottom:10px;background:#fcfbf8';
    row.innerHTML = '<div class="pk"></div><div class="form-grid"><div class="field" style="margin:0"><label>Quantity</label><input type="number" min="1" step="1" class="q" required></div><div class="field" style="margin:0"><label>Unit price</label><input type="number" min="0" step="0.01" class="p" required></div></div><div style="text-align:right;margin-top:6px"><button type="button" class="btn sm danger rm">Remove</button></div>';
    $('#so-lines', host).appendChild(row);
    const line = { row, qty: $('.q', row), price: $('.p', row), picked: null };
    line.picker = variantPicker($('.pk', row), { branchId: bid, label: `Product ${lines.length + 1}`, onPick: (r) => { line.picked = r; if (r) line.price.value = r.selling_price; total(); } });
    line.qty.oninput = total; line.price.oninput = total;
    $('.rm', row).onclick = () => { if (lines.length > 1) { lines.splice(lines.indexOf(line), 1); row.remove(); total(); } };
    lines.push(line);
  }
  addLine();
  $('#so-add', host).onclick = addLine;
  if (bsel) bsel.onchange = () => { lines.forEach((l) => { l.picker.setBranchChanged(); l.picked = null; }); };
  const syncReason = () => {
    const sale = $('#so-reason', host).value === 'sale';
    $('#so-cust', host).classList.toggle('hidden', !sale); $('#so-note', host).classList.toggle('hidden', sale);
    $('#so-inv-l', host).textContent = sale ? 'Invoice number' : 'Reference (optional)';
  };
  $('#so-reason', host).onchange = syncReason; syncReason();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = formData(f); const err = $('#so-err', host); err.innerHTML = '';
    if (!bid()) return mount(err, html`<div class="alert">Select a branch.</div>`);
    if (lines.some((l) => !l.picked)) return mount(err, html`<div class="alert">Choose a product for every line.</div>`);
    const body = { request_id: requestId, branch_id: bid(), reason: d.reason, invoice_no: d.invoice_no, customer_name: d.customer_name, note: d.note,
      items: lines.map((l) => ({ variant_id: l.picked.variant_id, qty: Number(l.qty.value), unit_price: Number(l.price.value) })) };
    await busy($('button[type=submit]', f), async () => {
      try {
        const r = await post('/api/stock/out', body);
        toast(r.sale_id ? `Sale recorded: ${money(r.total)}` : 'Stock removed', 'success');
        requestId = uid(); onDone?.();
      } catch (ex) { mount(err, html`<div class="alert">${ex.message}</div>`); }
    });
  };
}
export function openStockOut({ branchId, onDone } = {}) {
  const m = modal({ title: 'Record stock out', size: 'lg', body: html`<div id="m-form"></div>` });
  stockOutForm($('#m-form', m.el), { branchId, onDone: () => { m.close(); onDone?.(); } });
}

// ------------------------------------------------------------------ Adjustments
export function adjustForm(host, { branchId, onDone, preset }) {
  let requestId = uid(); let picked = null;
  mount(host, html`<form id="adj" novalidate>
    ${isAdmin() && !branchId ? branchSelect('adj-branch') : ''}
    <div class="field"><label>Adjustment type</label><select name="kind" id="adj-kind"><option value="damaged">Damaged products</option><option value="missing">Missing products</option>
      <option value="returned">Returned products (add back)</option><option value="correction">Manual stock correction</option></select></div>
    <div id="adj-pick"></div>
    <div class="form-grid"><div class="field" id="adj-q"><label>Quantity</label><input type="number" name="qty" min="1" step="1"></div>
      <div class="field hidden" id="adj-n"><label>Corrected quantity (new total)</label><input type="number" name="new_qty" min="0" step="1"></div>
      <div class="field"><label>Reference (optional)</label><input type="text" name="reference" maxlength="60"></div>
      <div class="field full"><label>Reason</label><textarea name="reason" maxlength="500" required placeholder="What happened? This is recorded in the audit log."></textarea></div></div>
    <div id="adj-err"></div><button class="btn primary" type="submit">Record adjustment</button></form>`);
  const f = $('#adj', host); const bsel = $('#adj-branch', host);
  const bid = () => (bsel ? bsel.value : branchId);
  const picker = variantPicker($('#adj-pick', host), { branchId: bid, onPick: (r) => { picked = r; } });
  if (preset) { picked = preset; $('input', $('#adj-pick', host)).value = `${preset.sku} — ${preset.product_name} (${preset.variant_name})`; }
  if (bsel) bsel.onchange = () => { picker.setBranchChanged(); picked = null; };
  $('#adj-kind', host).onchange = (e) => { const c = e.target.value === 'correction'; $('#adj-q', host).classList.toggle('hidden', c); $('#adj-n', host).classList.toggle('hidden', !c); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = formData(f); const err = $('#adj-err', host); err.innerHTML = '';
    if (!bid()) return mount(err, html`<div class="alert">Select a branch.</div>`);
    if (!picked) return mount(err, html`<div class="alert">Choose a product.</div>`);
    const body = { request_id: requestId, branch_id: bid(), variant_id: picked.variant_id, kind: d.kind, reason: d.reason, reference: d.reference };
    if (d.kind === 'correction') body.new_qty = d.new_qty === '' ? null : Number(d.new_qty); else body.qty = Number(d.qty);
    await busy($('button[type=submit]', f), async () => {
      try {
        const r = await post('/api/stock/adjust', body);
        toast(`Adjustment saved. ${r.sku}: ${r.prev_qty} → ${r.new_qty}`, 'success');
        requestId = uid(); onDone?.();
      } catch (ex) { mount(err, html`<div class="alert">${ex.message}</div>`); }
    });
  };
}
export function openAdjust({ branchId, onDone, preset } = {}) {
  const m = modal({ title: 'Stock adjustment', body: html`<div id="m-form"></div>` });
  adjustForm($('#m-form', m.el), { branchId, onDone: () => { m.close(); onDone?.(); }, preset });
}

// ------------------------------------------------------------------ Transaction table (shared)
export function txTable(host, rows, { showBranch = isAdmin(), pageSize = 8 } = {}) {
  dataTable(host, { pageSize, rows, empty: 'No transactions yet.', sort: 'id', dir: 'desc', columns: [
    { key: 'id', label: 'Date', value: (r) => r.id, render: (r) => html`<span class="nowrap">${dateTime(r.created_at)}</span>` },
    ...(showBranch ? [{ key: 'branch_name', label: 'Branch' }] : []),
    { key: 'type', label: 'Type', render: (r) => TYPE_LABEL[r.type] },
    { key: 'product_name', label: 'Product', render: (r) => html`<b>${r.product_name}</b><br><span class="small muted mono">${r.sku}</span>` },
    { key: 'qty_change', label: 'Change', align: 'right', render: (r) => html`<span class="${r.qty_change > 0 ? 'qty-pos' : 'qty-neg'}">${r.qty_change > 0 ? '+' : ''}${r.qty_change}</span>` },
    { key: 'new_qty', label: 'Stock', align: 'right', render: (r) => html`${r.prev_qty} → <b>${r.new_qty}</b>` },
    { key: 'reference', label: 'Reference', render: (r) => r.reference || r.reason || '' },
    { key: 'user_name', label: 'By' },
  ] });
}

// ------------------------------------------------------------------ Pages (branch sidebar)
export async function renderStockIn(view) {
  mount(view, html`<div class="page-head"><div><h1>Stock in</h1><div class="sub">Record furniture received from suppliers. Every entry creates an inventory transaction.</div></div></div>
    <div class="grid split"><div class="card"><div class="card-head"><h3>New stock entry</h3></div><div id="form"></div></div>
    <div class="card"><div class="card-head"><h3>Recent entries</h3></div><div id="recent"></div></div></div>`);
  const loadRecent = async () => txTable($('#recent'), await get(`/api/transactions?${qs({ type: 'STOCK_IN', limit: 60 })}`), { pageSize: 6 });
  await stockInForm($('#form'), { branchId: state.user.branch_id, onDone: loadRecent });
  await loadRecent();
  return { refresh: loadRecent };
}

export async function renderStockOut(view) {
  const manager = can('stock.adjust');
  mount(view, html`<div class="page-head"><div><h1>Stock out</h1><div class="sub">Record sales and removals. Stock is deducted immediately and can never go below zero.</div></div></div>
    <div class="grid split"><div class="card"><div class="chips" style="margin-bottom:16px"><button class="chip on" data-t="out">Sale / removal</button>${manager ? html`<button class="chip" data-t="adj">Damaged, missing, returns &amp; corrections</button>` : ''}</div><div id="form"></div></div>
    <div class="card"><div class="card-head"><h3>Recent activity</h3></div><div id="recent"></div></div></div>`);
  const loadRecent = async () => {
    const rows = await get(`/api/transactions?${qs({ limit: 200 })}`);
    txTable($('#recent'), rows.filter((r) => !['STOCK_IN', 'TRANSFER_IN', 'TRANSFER_OUT'].includes(r.type)), { pageSize: 6 });
  };
  const show = (t) => {
    $$('.chip', view).forEach((c) => c.classList.toggle('on', c.dataset.t === t));
    if (t === 'out') stockOutForm($('#form'), { branchId: state.user.branch_id, onDone: loadRecent });
    else adjustForm($('#form'), { branchId: state.user.branch_id, onDone: loadRecent });
  };
  $$('.chip', view).forEach((c) => { c.onclick = () => show(c.dataset.t); });
  show('out');
  await loadRecent();
  return { refresh: loadRecent };
}
