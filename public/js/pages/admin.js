import { html, mount, $, $$, get, post, put, qs, state, isAdmin, dataTable, money, num, dateTime, modal, toast, busy, formData, debounce, exportMenu, statusPill } from '../lib.js';

// ================================================================ Branch management
export async function renderBranches(view) {
  mount(view, html`<div class="page-head"><div><h1>Branch management</h1><div class="sub">Your five units at a glance.</div></div><button class="btn primary" id="add">+ Add branch</button></div><div id="bl" class="grid g3"></div>`);
  async function load() {
    const bs = await get('/api/branches');
    state.branches = bs.filter((b) => b.active).map((b) => ({ id: b.id, name: b.name, code: b.code }));
    mount($('#bl'), html`${bs.map((b) => html`<div class="card" style="${b.active ? '' : 'opacity:.6'}"><div class="card-head"><div><h3>${b.name}</h3><span class="small muted mono">${b.code}</span></div><span class="pill ${b.active ? 'ok' : 'bad'}">${b.active ? 'Active' : 'Inactive'}</span></div>
      <div class="muted" style="min-height:40px">${b.address || 'No address'}<br>${b.phone || ''}</div>
      <div class="stat-row" style="margin:14px 0"><div><b>${num(b.total_qty)}</b><span class="small muted">units</span></div><div><b>${money(b.stock_value)}</b><span class="small muted">at cost</span></div><div><b>${b.user_count}</b><span class="small muted">users</span></div></div>
      <div class="row"><a class="btn sm" href="#/inventory?branch_id=${b.id}">Inventory</a><a class="btn sm" href="#/dashboard?branch_id=${b.id}">Dashboard</a><button class="btn sm" data-edit="${b.id}">Edit</button></div></div>`)}`);
    $$('[data-edit]').forEach((x) => { x.onclick = () => form(bs.find((b) => b.id === Number(x.dataset.edit))); });
  }
  function form(b) {
    const m = modal({ title: b ? `Edit ${b.name}` : 'New branch', body: html`<form novalidate><div class="form-grid"><div class="field"><label>Name</label><input name="name" required value="${b?.name || ''}"></div><div class="field"><label>Code</label><input name="code" required value="${b?.code || ''}" maxlength="20"></div>
      <div class="field full"><label>Address</label><input name="address" value="${b?.address || ''}"></div><div class="field"><label>Phone</label><input name="phone" value="${b?.phone || ''}"></div>
      <div class="field"><label>Status</label><select name="active"><option value="1" ${b?.active !== 0 ? 'selected' : ''}>Active</option><option value="0" ${b?.active === 0 ? 'selected' : ''}>Inactive</option></select></div></div>
      <div id="err"></div><button class="btn primary" type="submit">Save</button></form>` });
    $('form', m.el).onsubmit = async (e) => {
      e.preventDefault();
      await busy($('button', m.el), async () => {
        try { const d = formData(e.target); d.active = d.active === '1'; if (b) await put(`/api/branches/${b.id}`, d); else await post('/api/branches', d); toast('Branch saved', 'success'); m.close(); load(); }
        catch (ex) { mount($('#err', m.el), html`<div class="alert">${ex.message}</div>`); }
      });
    };
  }
  $('#add').onclick = () => form(null);
  await load();
  return { refresh: load };
}

// ================================================================ Users
const PERM_LABEL = { '*': 'Everything', 'stock.in': 'Record stock in', 'stock.out': 'Record sales / stock out', 'stock.adjust': 'Adjust stock (damage, returns, corrections)', 'transfer.request': 'Request transfers',
  'transfer.manage': 'Approve, dispatch and receive transfers', 'reports.view': 'View branch reports', 'inventory.threshold': 'Change low-stock thresholds' };

export async function renderUsers(view) {
  mount(view, html`<div class="page-head"><div><h1>User management</h1><div class="sub">Each branch account can only see and change its own branch.</div></div><button class="btn primary" id="add">+ Add user</button></div>
    <div class="card" style="margin-bottom:18px"><div id="ut"></div></div><div class="card"><div class="card-head"><h3>Role permissions</h3></div><div id="rm"></div></div>`);
  let data;
  async function load() {
    data = await get('/api/users');
    dataTable($('#ut'), { rows: data.users, pageSize: 10, columns: [
      { key: 'name', label: 'Name', render: (u) => html`<b>${u.name}</b><br><span class="small muted">${u.email}</span>` }, { key: 'role_label', label: 'Role' },
      { key: 'branch_name', label: 'Branch', render: (u) => u.branch_name || 'All branches' }, { key: 'active', label: 'Status', render: (u) => html`<span class="pill ${u.active ? 'ok' : 'bad'}">${u.active ? 'Active' : 'Disabled'}</span>` },
      { key: 'last_login_at', label: 'Last sign-in', render: (u) => (u.last_login_at ? dateTime(u.last_login_at) : 'Never') }, { key: 'e', label: '', sort: false, render: (u) => html`<button class="btn sm" data-u="${u.id}">Edit</button>` }] });
    $$('[data-u]').forEach((b) => { b.onclick = () => form(data.users.find((u) => u.id === Number(b.dataset.u))); });
    const perms = [...new Set(data.roles.flatMap((r) => r.permissions.filter((p) => p !== '*')))];
    mount($('#rm'), html`<div class="table-wrap"><table class="matrix"><thead><tr><th>Permission</th>${data.roles.map((r) => html`<th>${r.label}</th>`)}</tr></thead><tbody>
      ${perms.map((p) => html`<tr><td>${PERM_LABEL[p] || p}</td>${data.roles.map((r) => html`<td>${r.permissions.includes('*') || r.permissions.includes(p) ? '✓' : '–'}</td>`)}</tr>`)}</tbody></table></div>`);
  }
  function form(u) {
    const m = modal({ title: u ? `Edit ${u.name}` : 'New user', body: html`<form novalidate><div class="form-grid"><div class="field"><label>Full name</label><input name="name" required value="${u?.name || ''}"></div><div class="field"><label>Email</label><input type="email" name="email" required value="${u?.email || ''}"></div>
      <div class="field"><label>Role</label><select name="role_id" id="role">${data.roles.map((r) => html`<option value="${r.id}" ${u?.role_id === r.id ? 'selected' : ''}>${r.label}</option>`)}</select></div>
      <div class="field" id="bf"><label>Branch</label><select name="branch_id">${state.branches.map((b) => html`<option value="${b.id}" ${u?.branch_id === b.id ? 'selected' : ''}>${b.name}</option>`)}</select></div>
      <div class="field"><label>${u ? 'New password (leave blank to keep)' : 'Password'}</label><input type="password" name="password" autocomplete="new-password" ${u ? '' : 'required'}><span class="hint">8+ characters with letters and numbers.</span></div>
      <div class="field"><label>Status</label><select name="active"><option value="1" ${u?.active !== 0 ? 'selected' : ''}>Active</option><option value="0" ${u?.active === 0 ? 'selected' : ''}>Disabled</option></select></div></div>
      <div id="err"></div><button class="btn primary" type="submit">Save user</button></form>` });
    const syncRole = () => { $('#bf', m.el).classList.toggle('hidden', $('#role', m.el).value === '1'); };
    $('#role', m.el).onchange = syncRole; syncRole();
    $('form', m.el).onsubmit = async (e) => {
      e.preventDefault();
      await busy($('button', m.el), async () => {
        try {
          const d = formData(e.target); d.role_id = Number(d.role_id); d.active = d.active === '1'; if (d.role_id === 1) delete d.branch_id; if (!d.password) delete d.password;
          if (u) await put(`/api/users/${u.id}`, d); else await post('/api/users', d);
          toast('User saved', 'success'); m.close(); load();
        } catch (ex) { mount($('#err', m.el), html`<div class="alert">${ex.message}</div>`); }
      });
    };
  }
  $('#add').onclick = () => form(null);
  await load();
  return { refresh: load };
}

// ================================================================ Activity log
const ACTIONS = ['stock', 'transfer', 'product', 'variant', 'user', 'branch', 'auth', 'report', 'export', 'settings', 'backup'];
export async function renderActivity(view) {
  const f = { branch_id: 'all', action: '', q: '' };
  const exp = exportMenu('activity', () => ({ branch_id: f.branch_id }));
  mount(view, html`<div class="page-head"><div><h1>Activity logs</h1><div class="sub">A permanent audit trail of every stock change, approval and sign-in. Entries cannot be edited or deleted.</div></div><div class="row">${exp.tpl}</div></div>
    <div class="card"><div class="toolbar"><input type="search" id="q" placeholder="Search user, SKU, reference…"><select id="branch"><option value="all">All branches</option>${state.branches.map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select>
      <select id="action"><option value="">All actions</option>${ACTIONS.map((a) => html`<option>${a}</option>`)}</select></div><div id="tbl"></div></div>`);
  exp.bind(view);
  async function load() {
    const rows = await get(`/api/activity?${qs({ ...f, limit: 1000 })}`);
    dataTable($('#tbl'), { rows, pageSize: 15, sort: 'id', dir: 'desc', empty: 'No activity matches.', columns: [
      { key: 'id', label: 'Time', render: (r) => html`<span class="nowrap">${dateTime(r.created_at)}</span>` }, { key: 'user_name', label: 'User', render: (r) => html`<b>${r.user_name}</b><br><span class="small muted">${r.role}</span>` },
      { key: 'branch_name', label: 'Branch', render: (r) => r.branch_name || '–' }, { key: 'action', label: 'Action', render: (r) => html`<span class="mono">${r.action}</span>` },
      { key: 'entity_id', label: 'Item', render: (r) => html`<span class="mono">${r.entity_id ?? ''}</span>` },
      { key: 'new_qty', label: 'Qty change', align: 'right', render: (r) => (r.prev_qty == null ? '' : html`${r.prev_qty} → <b>${r.new_qty}</b>`) },
      { key: 'details', label: 'Details', sort: false, render: (r) => html`<span class="small muted">${detail(r.details)}</span>` }] });
  }
  const detail = (s) => { try { const d = JSON.parse(s || '{}'); return Object.entries(d).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ').slice(0, 140); } catch { return ''; } };
  $('#q').oninput = debounce((e) => { f.q = e.target.value; load(); });
  $('#branch').onchange = (e) => { f.branch_id = e.target.value; load(); };
  $('#action').onchange = (e) => { f.action = e.target.value; load(); };
  await load();
  return { refresh: load };
}

// ================================================================ Settings
export async function renderSettings(view) {
  mount(view, html`<div class="page-head"><div><h1>Settings</h1><div class="sub">Company details, suppliers and database backups.</div></div></div>
    <div class="grid g2"><div class="card"><div class="card-head"><h3>Company</h3></div><div id="co"></div></div><div class="card"><div class="card-head"><h3>Backups &amp; schedule</h3></div><div id="bk"></div></div></div>
    <div class="card" style="margin-top:18px"><div class="card-head"><h3>Suppliers</h3><button class="btn sm" id="addsup">+ Add supplier</button></div><div id="sup"></div></div>`);
  async function load() {
    const s = await get('/api/settings');
    mount($('#co'), html`<form novalidate><div class="field"><label>Company name</label><input name="company_name" value="${s.settings.company_name}" required></div>
      <div class="form-grid"><div class="field"><label>Currency symbol</label><input name="currency_symbol" value="${s.settings.currency_symbol}" maxlength="4" required></div><div class="field"><label>Default minimum stock</label><input type="number" name="default_min_stock" min="0" value="${s.settings.default_min_stock}"></div></div>
      <div id="err"></div><button class="btn primary" type="submit">Save settings</button></form>`);
    $('#co form').onsubmit = async (e) => { e.preventDefault(); await busy($('#co button'), async () => { try { const r = await put('/api/settings', formData(e.target)); Object.assign(state.settings, r); toast('Settings saved', 'success'); } catch (ex) { mount($('#err'), html`<div class="alert">${ex.message}</div>`); } }); };
    mount($('#bk'), html`<p class="muted" style="margin-top:0">Daily report and database backup run automatically after <b>${s.report_time}</b> (${s.timezone}).</p>
      <button class="btn" id="mkbk">Back up database now</button><div style="margin-top:14px">${s.backups.length ? s.backups.slice(0, 6).map((b) => html`<div class="row small" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid #f0eee8"><span class="mono">${b.name}</span><span class="muted">${(b.size / 1024).toFixed(0)} KB</span></div>`) : html`<div class="muted">No backups yet.</div>`}</div>`);
    $('#mkbk').onclick = (e) => busy(e.currentTarget, async () => { const r = await post('/api/backups'); toast(`Backup created: ${r.name}`, 'success'); load(); });
    const sups = await get('/api/suppliers');
    dataTable($('#sup'), { rows: sups, pageSize: 8, columns: [{ key: 'name', label: 'Supplier', render: (x) => html`<b>${x.name}</b>` }, { key: 'contact_person', label: 'Contact' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' },
      { key: 'e', label: '', sort: false, render: (x) => html`<button class="btn sm" data-s="${x.id}">Edit</button>` }] });
    $$('[data-s]').forEach((b) => { b.onclick = () => supForm(sups.find((x) => x.id === Number(b.dataset.s)), load); });
  }
  $('#addsup').onclick = () => supForm(null, load);
  await load();
}
function supForm(s, done) {
  const m = modal({ title: s ? 'Edit supplier' : 'New supplier', body: html`<form novalidate><div class="form-grid"><div class="field full"><label>Name</label><input name="name" required value="${s?.name || ''}"></div><div class="field"><label>Contact person</label><input name="contact_person" value="${s?.contact_person || ''}"></div>
    <div class="field"><label>Phone</label><input name="phone" value="${s?.phone || ''}"></div><div class="field"><label>Email</label><input type="email" name="email" value="${s?.email || ''}"></div><div class="field"><label>Address</label><input name="address" value="${s?.address || ''}"></div></div><div id="err"></div><button class="btn primary" type="submit">Save</button></form>` });
  $('form', m.el).onsubmit = async (e) => { e.preventDefault(); await busy($('button', m.el), async () => { try { const d = formData(e.target); if (s) await put(`/api/suppliers/${s.id}`, d); else await post('/api/suppliers', d); toast('Supplier saved', 'success'); m.close(); done?.(); } catch (ex) { mount($('#err', m.el), html`<div class="alert">${ex.message}</div>`); } }); };
}

// ================================================================ Profile (branch users)
export async function renderProfile(view) {
  const u = state.user;
  mount(view, html`<div class="page-head"><div><h1>My profile</h1></div></div><div class="grid g2">
    <div class="card"><div class="card-head"><h3>Account</h3></div><dl class="kv"><dt>Name</dt><dd>${u.name}</dd><dt>Email</dt><dd>${u.email}</dd><dt>Role</dt><dd>${u.role_label}</dd><dt>Branch</dt><dd>${u.branch_name}</dd>
      <dt>Can do</dt><dd>${u.permissions.map((p) => PERM_LABEL[p] || p).join(', ')}</dd></dl></div>
    <div class="card"><div class="card-head"><h3>Change password</h3></div><form id="pw" novalidate><div class="field"><label>Current password</label><input type="password" name="current" required autocomplete="current-password"></div>
      <div class="field"><label>New password</label><input type="password" name="next" required autocomplete="new-password"><span class="hint">8+ characters with letters and numbers.</span></div><div id="err"></div><button class="btn primary" type="submit">Update password</button></form></div></div>
    <div class="card" style="margin-top:18px"><div class="card-head"><h3>My recent activity</h3></div><div id="mine"></div></div>`);
  $('#pw').onsubmit = async (e) => { e.preventDefault(); await busy($('#pw button'), async () => { try { await post('/api/auth/password', formData(e.target)); toast('Password updated', 'success'); e.target.reset(); $('#err').innerHTML = ''; } catch (ex) { mount($('#err'), html`<div class="alert">${ex.message}</div>`); } }); };
  const rows = await get('/api/activity/mine');
  dataTable($('#mine'), { rows, pageSize: 8, empty: 'No activity yet.', columns: [{ key: 'created_at', label: 'Time', render: (r) => dateTime(r.created_at) }, { key: 'action', label: 'Action', render: (r) => html`<span class="mono">${r.action}</span>` },
    { key: 'entity_id', label: 'Item' }, { key: 'new_qty', label: 'Stock', align: 'right', render: (r) => (r.prev_qty == null ? '' : html`${r.prev_qty} → ${r.new_qty}`) }] });
}
