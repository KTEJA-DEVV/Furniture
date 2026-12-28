import { html, mount, $, $$, state, get, post, qs, toast, icon, esc, debounce, anyModalOpen, isAdmin, thumb, statusPill, busy } from './lib.js';

const PAGES = {
  dashboard: () => import('./pages/dashboard.js'),
  inventory: () => import('./pages/inventory.js'),
  products: () => import('./pages/products.js'),
  'stock-in': () => import('./pages/stock.js').then((m) => ({ render: m.renderStockIn })),
  'stock-out': () => import('./pages/stock.js').then((m) => ({ render: m.renderStockOut })),
  transfers: () => import('./pages/transfers.js'),
  reports: () => import('./pages/reports.js'),
  analytics: () => import('./pages/analytics.js'),
  notifications: () => import('./pages/notifications.js'),
  branches: () => import('./pages/admin.js').then((m) => ({ render: m.renderBranches })),
  users: () => import('./pages/admin.js').then((m) => ({ render: m.renderUsers })),
  activity: () => import('./pages/admin.js').then((m) => ({ render: m.renderActivity })),
  settings: () => import('./pages/admin.js').then((m) => ({ render: m.renderSettings })),
  profile: () => import('./pages/admin.js').then((m) => ({ render: m.renderProfile })),
};

const NAV_ADMIN = [['dashboard', 'Dashboard', 'dashboard'], ['products', 'All Products', 'tag'], ['inventory', 'Inventory', 'box'], ['branches', 'Branch Management', 'store'],
  ['transfers', 'Stock Transfers', 'swap'], ['reports', 'Daily Reports', 'report'], ['analytics', 'Analytics', 'chart'], ['notifications', 'Notifications', 'bell'],
  ['users', 'User Management', 'users'], ['activity', 'Activity Logs', 'log'], ['settings', 'Settings', 'gear']];
const NAV_BRANCH = [['dashboard', 'Dashboard', 'dashboard'], ['inventory', 'My Inventory', 'box'], ['products', 'Products', 'tag'], ['stock-in', 'Stock In', 'in'],
  ['stock-out', 'Stock Out', 'out'], ['transfers', 'Transfer Requests', 'swap'], ['reports', 'Daily Reports', 'report'], ['notifications', 'Notifications', 'bell'], ['profile', 'My Profile', 'user']];

const root = $('#app');
let current = null; // { refresh }
let unread = 0;

state.onUnauthorized = () => { state.user = null; showLogin(); };

// ---------------------------------------------------------------- login
function showLogin(message) {
  document.body.classList.remove('nav-open');
  const demo = ['localhost', '127.0.0.1'].includes(location.hostname);
  mount(root, html`<div class="login-wrap">
    <div class="login-art"><div class="brand"><div class="brand-mark">L</div><div><div class="brand-name">LuxeHome</div><div class="brand-sub">Inventory Suite</div></div></div>
      <div><h1>Every piece, in the right showroom.</h1><p>One view of stock, transfers and sales across all five units, with a clear audit trail behind every change.</p></div>
      <div class="small muted">Mattresses · Sofas · Beds · Wardrobes · Dining · Office</div></div>
    <div class="login-form"><form class="box" id="login">
      <h2 style="font-size:28px">Welcome back</h2><p class="muted" style="margin:6px 0 24px">Sign in to manage your inventory.</p>
      ${message ? html`<div class="alert">${message}</div>` : ''}
      <div class="field"><label>Email</label><input type="email" name="email" required autocomplete="username" autofocus></div>
      <div class="field"><label>Password</label><input type="password" name="password" required autocomplete="current-password"></div>
      <div id="login-err"></div>
      <button class="btn primary" style="width:100%;padding:12px" type="submit">Sign in</button>
      ${demo ? html`<div class="demo">Demo accounts (local only):<br>
        <button type="button" data-fill="owner@luxehome.test|Admin@12345">Owner / Admin</button> ·
        ${[1, 2, 3, 4, 5].map((n) => html`<button type="button" data-fill="unit${n}@luxehome.test|Branch@12345">Unit ${n}</button> `)}</div>` : ''}
    </form></div></div>`);
  $$('[data-fill]').forEach((b) => { b.onclick = () => { const [e, p] = b.dataset.fill.split('|'); $('[name=email]').value = e; $('[name=password]').value = p; }; });
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target; const btn = $('button[type=submit]', f);
    btn.disabled = true;
    try {
      await post('/api/auth/login', { email: f.email.value, password: f.password.value });
      await boot();
    } catch (err) { mount($('#login-err'), html`<div class="alert">${err.message}</div>`); btn.disabled = false; }
  };
}

// ---------------------------------------------------------------- shell
function shell() {
  const nav = isAdmin() ? NAV_ADMIN : NAV_BRANCH;
  const u = state.user;
  mount(root, html`<div class="shell">
    <aside class="sidebar"><div class="brand"><div class="brand-mark">L</div><div><div class="brand-name">${state.settings.company_name}</div><div class="brand-sub">${isAdmin() ? 'Head office' : u.branch_name}</div></div></div>
      <nav class="nav">${nav.map(([p, label, ic]) => html`<a href="#/${p}" data-nav="${p}">${icon(ic)}<span>${label}</span>${p === 'notifications' ? html`<span class="badge-count hidden" id="nav-unread"></span>` : ''}</a>`)}</nav>
      <div class="sidebar-foot">${u.role_label}<br>${u.email}</div></aside>
    <div class="overlay" id="overlay"></div>
    <div class="main">
      <header class="topbar">
        <button class="icon-btn menu-btn" id="menu-btn" aria-label="Menu">${icon('menu')}</button>
        <div class="gsearch">${icon('search')}<input type="search" id="gsearch" placeholder="Search products, SKU, category, brand, branch, or 'low stock'…" autocomplete="off"><div class="gresults hidden" id="gresults"></div></div>
        <div class="top-actions">
          <a class="icon-btn" href="#/notifications" aria-label="Notifications">${icon('bell')}<span class="dot hidden" id="bell-dot"></span></a>
          <div class="menu"><div class="userchip" id="userchip"><div class="avatar">${u.name[0]}</div><div class="meta"><div class="nm">${u.name}</div><div class="rl">${isAdmin() ? 'All branches' : u.branch_name}</div></div></div>
            <div class="menu-list hidden" id="usermenu"><a href="#/${isAdmin() ? 'settings' : 'profile'}">${isAdmin() ? 'Settings' : 'My profile'}</a><button id="logout">Sign out</button></div></div>
        </div>
      </header>
      <main class="content" id="view"></main>
    </div></div>`);
  $('#menu-btn').onclick = () => document.body.classList.toggle('nav-open');
  $('#overlay').onclick = () => document.body.classList.remove('nav-open');
  const um = $('#usermenu');
  $('#userchip').onclick = (e) => { e.stopPropagation(); um.classList.toggle('hidden'); };
  document.addEventListener('click', () => um.classList.add('hidden'));
  $('#logout').onclick = async () => { await post('/api/auth/logout').catch(() => {}); state.user = null; showLogin(); };
  bindSearch();
}

function bindSearch() {
  const input = $('#gsearch'); const box = $('#gresults');
  const run = debounce(async () => {
    const q = input.value.trim();
    if (!q) { box.classList.add('hidden'); return; }
    const r = await get(`/api/search?${qs({ q })}`).catch(() => ({ items: [], branches: [] }));
    const seen = new Set();
    const items = r.items.filter((i) => (seen.has(`${i.variant_id}`) ? false : seen.add(`${i.variant_id}`))).slice(0, 8);
    mount(box, html`${r.branches.map((b) => html`<div class="it" data-go="#/inventory?${qs({ branch_id: b.id })}"><span class="ico neu">B</span><span><b>${b.name}</b><br><span class="small muted">Branch inventory</span></span></div>`)}
      ${items.map((i) => html`<div class="it" data-go="#/inventory?${qs({ q: i.sku })}">${thumb(i.category, i.image_url)}<span style="flex:1"><b>${i.product_name}</b> · ${i.variant_name}<br><span class="small muted mono">${i.sku} · ${i.category}${i.brand ? ` · ${i.brand}` : ''}</span></span>${isAdmin() ? '' : html`<span class="nowrap">${i.qty} ${statusPill(i.status)}</span>`}</div>`)}
      ${items.length || r.branches.length ? html`<div class="it" data-go="#/inventory?${qs({ q })}" style="justify-content:center;color:var(--gold-dark)">See all results for “${q}”</div>` : html`<div class="it muted">No results</div>`}`);
    box.classList.remove('hidden');
    $$('.it[data-go]', box).forEach((el) => { el.onclick = () => { location.hash = el.dataset.go; box.classList.add('hidden'); input.value = ''; }; });
  }, 250);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) { location.hash = `#/inventory?${qs({ q: input.value.trim() })}`; box.classList.add('hidden'); } });
  document.addEventListener('click', (e) => { if (!e.target.closest('.gsearch')) box.classList.add('hidden'); });
}

// ---------------------------------------------------------------- routing
function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = h.split('?');
  return { path: path || 'dashboard', query: Object.fromEntries(new URLSearchParams(query)) };
}

async function route() {
  if (!state.user) return;
  const { path, query } = parseHash();
  const allowed = (isAdmin() ? NAV_ADMIN : NAV_BRANCH).map((n) => n[0]);
  if (!PAGES[path] || !allowed.includes(path)) { location.hash = '#/dashboard'; return; }
  document.body.classList.remove('nav-open');
  $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === path));
  const view = $('#view');
  mount(view, html`<div class="loading"><span class="spin"></span></div>`);
  current = null;
  try {
    const mod = await PAGES[path]();
    if (parseHash().path !== path) return;
    view.innerHTML = '';
    current = (await mod.render(view, query)) || null;
    view.scrollIntoView({ block: 'start' });
  } catch (e) {
    mount(view, html`<div class="alert">Could not load this page: ${e.message}</div>`);
  }
}

async function pollNotifications() {
  if (!state.user) return;
  try {
    const r = await get('/api/notifications?unread=1');
    unread = r.unread;
    const dot = $('#bell-dot'); const nav = $('#nav-unread');
    if (dot) { dot.textContent = unread > 99 ? '99+' : unread; dot.classList.toggle('hidden', !unread); }
    if (nav) { nav.textContent = unread; nav.classList.toggle('hidden', !unread); }
  } catch { /* ignore */ }
}

// live refresh: re-pull the visible page's data every 30 seconds (skipped while a dialog is open)
setInterval(() => {
  if (!state.user || document.hidden || anyModalOpen()) return;
  pollNotifications();
  current?.refresh?.();
}, 30_000);

async function boot() {
  try {
    const me = await get('/api/auth/me');
    Object.assign(state, { user: me.user, settings: me.settings, categories: me.categories });
  } catch { showLogin(); return; }
  state.branches = await get('/api/branches/lookup').catch(() => []);
  shell();
  pollNotifications();
  if (!location.hash || location.hash === '#/') location.hash = '#/dashboard';
  route();
}

window.addEventListener('hashchange', route);
window.addEventListener('notifications-changed', pollNotifications);
boot();
