// Shared helpers: safe templating, API client, formatting, table, modal, toasts, pickers.

// ---- safe HTML templating: every interpolated value is escaped unless wrapped with raw() ----
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s));
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const val = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(val).join('') : v == null || v === false ? '' : esc(v));
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < vals.length ? val(vals[i]) : ''); });
  return new Raw(out);
}
export const mount = (el, tpl) => { el.innerHTML = tpl instanceof Raw ? tpl.s : esc(tpl); return el; };
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---- global state ----
export const state = { navigate: (h) => { location.href = h; }, replaceLink: () => {}, user: null, settings: { currency_symbol: '₹', company_name: 'LuxeHome' }, categories: [], branches: [], onUnauthorized: () => {} };
/** Internal navigation. Accepts '#/page?x=1' (page-relative); app.js maps it to /admin/... or /unit/:id/... */
export const go = (h) => state.navigate(h);
export const replaceLink = (h) => state.replaceLink(h);
export const isAdmin = () => state.user?.role === 'admin';
export const can = (p) => state.user && (state.user.permissions.includes('*') || state.user.permissions.includes(p));

// ---- API ----
export async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/auth/login')) state.onUnauthorized();
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status; err.details = data?.details;
    throw err;
  }
  return data;
}
export const get = (u) => api('GET', u);
export const post = (u, b = {}) => api('POST', u, b);
export const put = (u, b = {}) => api('PUT', u, b);
export const del = (u) => api('DELETE', u);
export const qs = (o) => Object.entries(o).filter(([, v]) => v !== '' && v != null && v !== 'all').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
export const download = (url) => { const a = document.createElement('a'); a.href = url; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); };
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---- formatting ----
export const num = (n) => new Intl.NumberFormat('en-IN').format(Math.round(Number(n) || 0));
export const money = (n) => `${state.settings.currency_symbol}${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0))}`;
export const moneyShort = (n) => {
  const x = Number(n) || 0; const s = state.settings.currency_symbol;
  if (x >= 1e7) return `${s}${(x / 1e7).toFixed(2)} Cr`; if (x >= 1e5) return `${s}${(x / 1e5).toFixed(2)} L`; if (x >= 1e3) return `${s}${(x / 1e3).toFixed(1)}K`; return `${s}${Math.round(x)}`;
};
export const dateTime = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
export const dateOnly = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
export const shortDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
export function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export const today = () => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export const STATUS_LABEL = { in: 'In stock', low: 'Low stock', out: 'Out of stock', pending: 'Pending', approved: 'Approved', dispatched: 'Dispatched', received: 'Received', rejected: 'Rejected', cancelled: 'Cancelled' };
export const statusPill = (s) => html`<span class="pill ${s}">${STATUS_LABEL[s] || s}</span>`;
export const TYPE_LABEL = { STOCK_IN: 'Stock in', SALE: 'Sale', REMOVAL: 'Removal', DAMAGED: 'Damaged', MISSING: 'Missing', RETURN: 'Returned', CORRECTION: 'Correction', TRANSFER_OUT: 'Transfer out', TRANSFER_IN: 'Transfer in' };

// ---- icons ----
const ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
  store: '<path d="M4 9l1-5h14l1 5"/><path d="M4 9a2.5 2.5 0 005 0 2.5 2.5 0 006 0 2.5 2.5 0 005 0"/><path d="M5 12v8h14v-8"/>',
  swap: '<path d="M7 7h13l-4-4"/><path d="M17 17H4l4 4"/>',
  report: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>',
  chart: '<path d="M4 20V4"/><path d="M4 20h16"/><path d="M8 16v-5M12 16V8M16 16v-8"/>',
  bell: '<path d="M6 8a6 6 0 0112 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 21h4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 3-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.5a3.5 3.5 0 010 7M18 14c2.2.6 3.5 2.6 3.5 6"/>',
  log: '<path d="M12 8v5l3 2"/><circle cx="12" cy="12" r="9"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 00-.1-1.2l2-1.5-2-3.4-2.4 1a7 7 0 00-2-1.2L14 3h-4l-.5 2.7a7 7 0 00-2 1.2l-2.4-1-2 3.4 2 1.5a7 7 0 000 2.4l-2 1.5 2 3.4 2.4-1a7 7 0 002 1.2L10 21h4l.5-2.7a7 7 0 002-1.2l2.4 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z"/>',
  in: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 21h16"/>',
  out: '<path d="M12 15V3"/><path d="M7 8l5-5 5 5"/><path d="M4 21h16"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  download: '<path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  logout: '<path d="M9 4H5v16h4"/><path d="M16 8l4 4-4 4"/><path d="M20 12H9"/>',
};
export const icon = (name) => raw(`<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`);

// ---- illustration placeholder per category (used when a product has no uploaded image) ----
const ART = {
  'Mattresses': '<rect x="14" y="44" width="92" height="20" rx="6" fill="#fff"/><rect x="14" y="62" width="92" height="8" rx="3" fill="#B89A62"/><path d="M24 52h72" stroke="#e4dcc6" stroke-width="2" stroke-dasharray="3 5"/>',
  'Sofas': '<rect x="20" y="34" width="80" height="26" rx="9" fill="#fff"/><rect x="12" y="46" width="18" height="26" rx="7" fill="#B89A62"/><rect x="90" y="46" width="18" height="26" rx="7" fill="#B89A62"/><rect x="26" y="52" width="68" height="18" rx="5" fill="#f4eedf"/>',
  'Sofa Sets': '<rect x="8" y="38" width="64" height="22" rx="8" fill="#fff"/><rect x="4" y="48" width="14" height="22" rx="6" fill="#B89A62"/><rect x="62" y="48" width="14" height="22" rx="6" fill="#B89A62"/><rect x="84" y="46" width="30" height="24" rx="8" fill="#fff"/><rect x="84" y="56" width="30" height="14" rx="5" fill="#B89A62"/>',
  'Beds': '<rect x="14" y="30" width="10" height="42" rx="3" fill="#B89A62"/><rect x="14" y="52" width="92" height="14" rx="4" fill="#fff"/><rect x="26" y="42" width="30" height="12" rx="5" fill="#f4eedf"/><rect x="96" y="60" width="10" height="12" rx="3" fill="#B89A62"/>',
  'Wardrobes': '<rect x="30" y="16" width="60" height="58" rx="4" fill="#fff"/><path d="M60 16v58" stroke="#B89A62" stroke-width="2"/><circle cx="55" cy="46" r="2.2" fill="#B89A62"/><circle cx="65" cy="46" r="2.2" fill="#B89A62"/>',
  'Dining Tables': '<rect x="18" y="34" width="84" height="8" rx="3" fill="#fff"/><rect x="26" y="42" width="6" height="28" fill="#B89A62"/><rect x="88" y="42" width="6" height="28" fill="#B89A62"/><rect x="10" y="48" width="12" height="16" rx="3" fill="#f4eedf"/><rect x="98" y="48" width="12" height="16" rx="3" fill="#f4eedf"/>',
  'Office Furniture': '<rect x="16" y="36" width="88" height="7" rx="2" fill="#fff"/><rect x="22" y="43" width="6" height="28" fill="#B89A62"/><rect x="92" y="43" width="6" height="28" fill="#B89A62"/><rect x="68" y="43" width="20" height="20" rx="2" fill="#f4eedf"/>',
  'Recliners': '<path d="M30 28h26a8 8 0 018 8v18H30z" fill="#fff"/><rect x="26" y="52" width="52" height="14" rx="6" fill="#B89A62"/><rect x="74" y="58" width="26" height="8" rx="4" fill="#f4eedf"/>',
  'Chairs': '<rect x="40" y="22" width="40" height="30" rx="8" fill="#fff"/><rect x="36" y="50" width="48" height="10" rx="4" fill="#B89A62"/><rect x="42" y="60" width="5" height="14" fill="#B89A62"/><rect x="73" y="60" width="5" height="14" fill="#B89A62"/>',
  'Accessories & Decor': '<path d="M60 14v44" stroke="#B89A62" stroke-width="3"/><path d="M42 30a18 18 0 0136 0z" fill="#fff"/><ellipse cx="60" cy="64" rx="18" ry="5" fill="#B89A62"/>',
};
export function productArt(category, image) {
  if (image) return raw(`<img src="${esc(image)}" alt="" loading="lazy">`);
  return raw(`<svg viewBox="0 0 120 90" preserveAspectRatio="xMidYMid slice"><rect width="120" height="90" fill="#efe7d3"/><circle cx="96" cy="20" r="26" fill="#f7f1e2"/>${ART[category] || ART['Chairs']}</svg>`);
}
export const thumb = (category, image) => html`<span class="thumb">${productArt(category, image)}</span>`;

// ---- toast / modal / confirm ----
export function toast(msg, type = 'info') {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, type === 'error' ? 6000 : 3200);
}
export const anyModalOpen = () => !!$('.modal-back');

/** Opens a modal. body is html; returns { el, close }. */
export function modal({ title, body, size = '', footer = null, onClose }) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${size}" role="dialog" aria-modal="true"><div class="modal-head"><h2>${esc(title)}</h2><button class="x" aria-label="Close">&times;</button></div><div class="modal-body"></div>${footer ? '<div class="modal-foot"></div>' : ''}</div>`;
  const content = $('.modal-body', back);
  mount(content, body);
  if (footer) mount($('.modal-foot', back), footer);
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  $('.x', back).onclick = close;
  document.body.appendChild(back);
  return { el: back, body: content, close };
}
export function confirmBox(message, { okLabel = 'Confirm', danger = false, title = 'Please confirm' } = {}) {
  return new Promise((resolve) => {
    const m = modal({ title, size: 'sm', body: html`<p style="margin:0">${message}</p>`, footer: html`<button class="btn" data-no>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-yes>${okLabel}</button>`, onClose: () => resolve(false) });
    $('[data-no]', m.el).onclick = () => m.close();
    $('[data-yes]', m.el).onclick = () => { resolve(true); m.el.remove(); };
  });
}
export const formData = (form) => Object.fromEntries(new FormData(form).entries());
/** Runs async work with a disabled button + error toast. */
export async function busy(btn, fn) {
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; }
  try { return await fn(); } catch (e) { toast(e.message, 'error'); return undefined; } finally { if (btn) { btn.disabled = false; btn.innerHTML = label; } }
}

// ---- data table: client-side sort + pagination ----
export function dataTable(container, { columns, rows, pageSize = 10, empty = 'Nothing to show yet.', onRow, sort = null, dir = 'asc' }) {
  const st = { key: sort, dir, page: 1 };
  const cmp = (a, b) => (typeof a === 'string' || typeof b === 'string' ? String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' }) : (a ?? 0) - (b ?? 0));
  function draw() {
    let data = rows;
    if (st.key) {
      const col = columns.find((c) => c.key === st.key);
      const f = col.value || ((r) => r[col.key]);
      data = [...rows].sort((a, b) => cmp(f(a), f(b)) * (st.dir === 'asc' ? 1 : -1));
    }
    const pages = Math.max(1, Math.ceil(data.length / pageSize));
    st.page = Math.min(st.page, pages);
    const slice = data.slice((st.page - 1) * pageSize, st.page * pageSize);
    const head = columns.map((c) => html`<th class="${c.sort === false ? '' : 'sortable'} ${c.align === 'right' ? 'right' : ''}" data-k="${c.key}">${c.label}<span class="arrow">${st.key === c.key ? (st.dir === 'asc' ? '▲' : '▼') : ''}</span></th>`);
    const body = slice.map((r, i) => html`<tr class="${onRow ? 'clickable' : ''}" data-i="${(st.page - 1) * pageSize + i}">${columns.map((c) => html`<td class="${c.align === 'right' ? 'right' : ''} ${c.cls || ''}">${c.render ? c.render(r) : r[c.key] ?? ''}</td>`)}</tr>`);
    const pageBtns = [];
    const lo = Math.max(1, st.page - 2); const hi = Math.min(pages, st.page + 2);
    for (let p = lo; p <= hi; p++) pageBtns.push(html`<button class="${p === st.page ? 'on' : ''}" data-p="${p}">${p}</button>`);
    mount(container, html`<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
      ${rows.length ? '' : html`<div class="empty">${empty}</div>`}
      ${rows.length > pageSize ? html`<div class="pager"><span>Showing ${(st.page - 1) * pageSize + 1}–${Math.min(st.page * pageSize, data.length)} of ${data.length}</span>
        <div class="pages"><button data-p="${st.page - 1}" ${st.page === 1 ? 'disabled' : ''}>‹</button>${pageBtns}<button data-p="${st.page + 1}" ${st.page === pages ? 'disabled' : ''}>›</button></div></div>` : (rows.length ? html`<div class="pager"><span>${rows.length} item${rows.length === 1 ? '' : 's'}</span></div>` : '')}`);
    $$('th.sortable', container).forEach((th) => { th.onclick = () => { st.dir = st.key === th.dataset.k && st.dir === 'asc' ? 'desc' : 'asc'; st.key = th.dataset.k; draw(); }; });
    $$('.pager button[data-p]', container).forEach((b) => { b.onclick = () => { st.page = Number(b.dataset.p); draw(); }; });
    if (onRow) $$('tbody tr', container).forEach((tr) => { tr.onclick = (e) => { if (!e.target.closest('button, a, input, select')) onRow(data[Number(tr.dataset.i)]); }; });
  }
  draw();
}

// ---- searchable variant picker (type-ahead against the inventory API) ----
export function variantPicker(host, { branchId = () => null, onPick, placeholder = 'Search product, SKU or category…', label = 'Product' }) {
  mount(host, html`<div class="field picker"><label>${label}</label><input type="text" autocomplete="off" placeholder="${placeholder}"><div class="list hidden"></div><span class="hint sel"></span></div>`);
  const input = $('input', host); const list = $('.list', host); const hint = $('.sel', host);
  let chosen = null;
  const load = debounce(async () => {
    const b = branchId();
    const rows = await get(`/api/inventory?${qs({ q: input.value.trim(), branch_id: b })}`).catch(() => []);
    const seen = new Set(); const uniq = [];
    for (const r of rows) { if (!seen.has(r.variant_id)) { seen.add(r.variant_id); uniq.push(r); } }
    const shown = uniq.slice(0, 12);
    mount(list, html`${shown.map((r, i) => html`<div class="opt" data-i="${i}"><span><b>${r.product_name}</b> · ${r.variant_name}<br><span class="muted small mono">${r.sku}</span></span><span class="small muted nowrap">${b ? html`Stock: <b>${r.qty}</b>` : ''}</span></div>`)}${shown.length ? '' : html`<div class="opt muted">No matching products</div>`}`);
    list.classList.remove('hidden');
    $$('.opt[data-i]', list).forEach((o) => { o.onmousedown = (e) => { e.preventDefault(); choose(shown[Number(o.dataset.i)]); }; });
  }, 200);
  function choose(r) {
    chosen = r; input.value = `${r.sku} — ${r.product_name} (${r.variant_name})`; list.classList.add('hidden');
    hint.textContent = r.qty != null && branchId() ? `Current stock at this branch: ${r.qty} (minimum ${r.min_stock})` : '';
    onPick?.(r);
  }
  input.addEventListener('input', () => { chosen = null; onPick?.(null); load(); });
  input.addEventListener('focus', load);
  input.addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 150));
  return { get: () => chosen, reset: () => { chosen = null; input.value = ''; hint.textContent = ''; }, refresh: load, setBranchChanged: () => { chosen = null; input.value = ''; hint.textContent = ''; } };
}

export function exportMenu(kind, getParams) {
  const id = `exp-${Math.random().toString(36).slice(2, 8)}`;
  const tpl = html`<div class="menu no-print" id="${id}"><button class="btn" data-toggle>${icon('download')} Export</button><div class="menu-list hidden">
    <button data-f="xlsx">Excel (.xlsx)</button><button data-f="csv">CSV (.csv)</button><button data-f="pdf">PDF (.pdf)</button></div></div>`;
  const bind = (root) => {
    const m = $(`#${id}`, root);
    if (!m) return;
    const l = $('.menu-list', m);
    $('[data-toggle]', m).onclick = (e) => { e.stopPropagation(); l.classList.toggle('hidden'); };
    $$('[data-f]', m).forEach((b) => { b.onclick = () => { l.classList.add('hidden'); download(`/api/export/${kind}?${qs({ ...getParams(), format: b.dataset.f })}`); }; });
    document.addEventListener('click', () => l.classList.add('hidden'), { once: false });
  };
  return { tpl, bind };
}
