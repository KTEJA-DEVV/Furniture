import { html, mount, $, $$, get, post, put, del, qs, state, isAdmin, productArt, statusPill, money, modal, toast, busy, confirmBox, debounce, dataTable, formData, dateOnly, raw } from '../lib.js';

export async function render(view, query) {
  const f = { q: query.q || '', category: '' };
  mount(view, html`<div class="page-head"><div><h1>${isAdmin() ? 'All products' : 'Product catalogue'}</h1><div class="sub">${isAdmin() ? 'One catalogue for every branch. Each variant has its own SKU and its own stock per branch.' : `Stock figures shown for ${state.user.branch_name}.`}</div></div>
    ${isAdmin() ? html`<button class="btn primary" id="add">+ Add product</button>` : ''}</div>
    <div class="toolbar"><input type="search" id="q" placeholder="Search name, SKU, brand, category, colour…" value="${f.q}"><select id="cat"><option value="">All categories</option>${state.categories.map((c) => html`<option>${c}</option>`)}</select></div>
    <div id="grid" class="grid cards"></div>`);
  let products = [];
  async function load() {
    products = await get(`/api/products?${qs(f)}`);
    mount($('#grid'), products.length ? html`${products.map((p) => html`<div class="card prod-card" data-id="${p.id}"><div class="img">${productArt(p.category, p.image_url)}</div><div class="bd">
      <b>${p.name}</b><div class="small muted">${p.brand || '—'} · ${p.category}</div>
      <div class="row" style="justify-content:space-between;margin-top:10px"><span class="small">${p.variants.length} variant${p.variants.length === 1 ? '' : 's'}</span><span><b>${p.total_qty}</b> <span class="small muted">in stock</span></span></div>
      <div class="small muted" style="margin-top:4px">${p.variants.length ? `From ${money(Math.min(...p.variants.map((v) => v.selling_price)))}` : ''}</div></div></div>`)}` : html`<div class="empty" style="grid-column:1/-1">No products match.</div>`);
    $$('.prod-card').forEach((c) => { c.onclick = () => detail(Number(c.dataset.id)); });
  }
  $('#q').oninput = debounce((e) => { f.q = e.target.value; load(); });
  $('#cat').onchange = (e) => { f.category = e.target.value; load(); };
  if ($('#add')) $('#add').onclick = () => productForm(null, load);

  async function detail(id) {
    const m = modal({ title: 'Product', size: 'lg', body: html`<div class="loading"><span class="spin"></span></div>` });
    const draw = async () => {
      const p = await get(`/api/products/${id}`);
      mount(m.body, html`<div class="row" style="align-items:flex-start;gap:20px;margin-bottom:18px"><div class="thumb" style="width:150px;height:130px;border-radius:14px">${productArt(p.category, p.image_url)}</div>
        <div style="flex:1;min-width:220px"><h2>${p.name}</h2><div class="muted">${p.brand || '—'} · ${p.category}</div><p>${p.description || ''}</p>
          <div class="small muted">Supplier: ${p.supplier_name || '–'} · Added ${dateOnly(p.created_at)} · Updated ${dateOnly(p.updated_at)}</div></div>
        ${isAdmin() ? html`<div class="row"><button class="btn" id="edit">Edit</button><button class="btn" id="addv">+ Variant</button><button class="btn danger" id="arch">Archive</button></div>` : ''}</div>
      <div id="vt"></div>`);
      dataTable($('#vt', m.el), { rows: p.variants, pageSize: 20, columns: [
        { key: 'sku', label: 'SKU', render: (v) => html`<span class="mono">${v.sku}</span>` }, { key: 'variant_name', label: 'Variant' },
        { key: 'size', label: 'Size' }, { key: 'color', label: 'Color' }, { key: 'material', label: 'Material' },
        { key: 'purchase_price', label: 'Cost', align: 'right', render: (v) => money(v.purchase_price) }, { key: 'selling_price', label: 'Price', align: 'right', render: (v) => money(v.selling_price) },
        { key: 'qty', label: isAdmin() ? 'Total stock' : 'My stock', align: 'right', render: (v) => html`<b>${v.qty}</b>` },
        ...(isAdmin() ? [{ key: 'branches', label: 'By branch', sort: false, render: (v) => html`<span class="row" style="gap:4px">${v.branches.map((b) => html`<span class="pill ${b.qty === 0 ? 'out' : b.qty <= b.min_stock ? 'low' : 'in'}" title="${b.branch_name}">${b.branch_name.replace('Unit ', 'U')}: ${b.qty}</span>`)}</span>` },
          { key: 'e', label: '', sort: false, render: (v) => html`<button class="btn sm" data-ev="${v.id}">Edit</button>` }] : []),
      ] });
      if (isAdmin()) {
        $('#edit', m.el).onclick = () => productForm(p, async () => { await draw(); load(); });
        $('#addv', m.el).onclick = () => variantForm(p.id, null, async () => { await draw(); load(); });
        $$('[data-ev]', m.el).forEach((b) => { b.onclick = () => variantForm(p.id, p.variants.find((v) => v.id === Number(b.dataset.ev)), async () => { await draw(); load(); }); });
        $('#arch', m.el).onclick = async () => {
          if (await confirmBox(`Archive “${p.name}”? It disappears from lists, but all stock history is kept.`, { danger: true, okLabel: 'Archive' })) {
            await del(`/api/products/${p.id}`); toast('Product archived', 'success'); m.close(); load();
          }
        };
      }
    };
    await draw();
  }
  await load();
  return { refresh: load };
}

// ---------------------------------------------------------------- product form (create / edit)
async function productForm(p, done) {
  const suppliers = await get('/api/suppliers');
  const m = modal({ title: p ? 'Edit product' : 'New product', size: 'lg', body: html`<form id="pf" novalidate>
    <div class="form-grid">
      <div class="field"><label>Product name</label><input type="text" name="name" required maxlength="150" value="${p?.name || ''}"></div>
      <div class="field"><label>Category</label><select name="category" required>${state.categories.map((c) => html`<option ${p?.category === c ? 'selected' : ''}>${c}</option>`)}</select></div>
      <div class="field"><label>Brand</label><input type="text" name="brand" maxlength="80" value="${p?.brand || ''}"></div>
      <div class="field"><label>Supplier</label><select name="supplier_id"><option value="">None</option>${suppliers.map((s) => html`<option value="${s.id}" ${p?.supplier_id === s.id ? 'selected' : ''}>${s.name}</option>`)}</select></div>
      <div class="field full"><label>Description</label><textarea name="description" maxlength="2000">${p?.description || ''}</textarea></div>
      <div class="field full"><label>Image (PNG, JPEG or WebP, max 3 MB)</label><input type="file" id="img" accept="image/png,image/jpeg,image/webp"><input type="hidden" name="image_url" value="${p?.image_url || ''}"><span class="hint" id="img-state">${p?.image_url ? 'Current image kept unless you choose a new file.' : 'No image: a category illustration is shown.'}</span></div>
    </div>
    ${p ? '' : html`<h3 style="margin:8px 0 10px">Variants</h3><p class="muted small" style="margin-top:0">Each variant gets its own SKU and separately tracked stock in every branch.</p><div id="vars"></div><button type="button" class="btn sm" id="addrow">+ Add variant</button>`}
    <div id="pf-err" style="margin-top:12px"></div></form>`, footer: html`<button class="btn" id="cancel">Cancel</button><button class="btn primary" id="save">${p ? 'Save changes' : 'Create product'}</button>` });
  const f = $('#pf', m.el);
  $('#cancel', m.el).onclick = m.close;
  $('#img', m.el).onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const st = $('#img-state', m.el); st.textContent = 'Uploading…';
    try {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file); });
      const r = await post('/api/upload', { data });
      f.image_url.value = r.url; st.textContent = `Uploaded ${file.name}`;
    } catch (ex) { st.textContent = ex.message; e.target.value = ''; }
  };
  const rows = [];
  function addRow() {
    const d = document.createElement('div'); d.className = 'vrow';
    const fld = (l, n, t = 'text', ex = '') => `<div><label>${l}</label><input type="${t}" data-n="${n}" ${ex}></div>`;
    d.innerHTML = fld('SKU', 'sku', 'text', 'maxlength="40"') + fld('Variant (e.g. Queen)', 'variant_name', 'text', 'maxlength="80"') + fld('Size', 'size') + fld('Color', 'color') + fld('Material', 'material') +
      fld('Cost', 'purchase_price', 'number', 'min="0" step="0.01"') + fld('Price', 'selling_price', 'number', 'min="0" step="0.01"') + fld('Min stock', 'min_stock', 'number', 'min="0" step="1" value="5"') + '<button type="button" class="btn sm danger">✕</button>';
    $('#vars', m.el).appendChild(d); rows.push(d);
    $('button', d).onclick = () => { if (rows.length > 1) { rows.splice(rows.indexOf(d), 1); d.remove(); } };
  }
  if (!p) { $('#addrow', m.el).onclick = addRow; addRow(); }
  $('#save', m.el).onclick = async () => {
    const d = formData(f);
    const body = { ...d, supplier_id: d.supplier_id ? Number(d.supplier_id) : null, image_url: d.image_url || null };
    if (!p) body.variants = rows.map((r) => Object.fromEntries($$('input', r).map((i) => [i.dataset.n, i.value])));
    await busy($('#save', m.el), async () => {
      try {
        if (p) await put(`/api/products/${p.id}`, body); else await post('/api/products', body);
        toast(p ? 'Product updated' : 'Product created', 'success'); m.close(); done?.();
      } catch (ex) { mount($('#pf-err', m.el), html`<div class="alert">${ex.message}</div>`); }
    });
  };
}

function variantForm(productId, v, done) {
  const m = modal({ title: v ? `Edit variant ${v.sku}` : 'New variant', body: html`<form novalidate><div class="form-grid">
    <div class="field"><label>SKU</label><input name="sku" required value="${v?.sku || ''}" maxlength="40"></div><div class="field"><label>Variant name</label><input name="variant_name" required value="${v?.variant_name || ''}"></div>
    <div class="field"><label>Size / dimensions</label><input name="size" value="${v?.size || ''}"></div><div class="field"><label>Color</label><input name="color" value="${v?.color || ''}"></div>
    <div class="field"><label>Material</label><input name="material" value="${v?.material || ''}"></div><div class="field"><label>Default minimum stock</label><input type="number" name="min_stock" min="0" value="${v?.min_stock ?? 5}"></div>
    <div class="field"><label>Purchase price</label><input type="number" name="purchase_price" min="0" step="0.01" required value="${v?.purchase_price ?? ''}"></div><div class="field"><label>Selling price</label><input type="number" name="selling_price" min="0" step="0.01" required value="${v?.selling_price ?? ''}"></div></div>
    <div id="vf-err"></div><button class="btn primary" type="submit">${v ? 'Save variant' : 'Add variant'}</button></form>` });
  $('form', m.el).onsubmit = async (e) => {
    e.preventDefault();
    await busy($('button[type=submit]', m.el), async () => {
      try {
        const body = formData(e.target);
        if (v) await put(`/api/variants/${v.id}`, body); else await post(`/api/products/${productId}/variants`, body);
        toast('Variant saved', 'success'); m.close(); done?.();
      } catch (ex) { mount($('#vf-err', m.el), html`<div class="alert">${ex.message}</div>`); }
    });
  };
}
