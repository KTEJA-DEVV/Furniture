import { html, mount, $, $$, get, post, qs, toast, icon, debounce, anyModalOpen, isAdmin, thumb, statusPill, state } from './lib.js';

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
const NAV_UNIT = [['dashboard', 'Dashboard', 'dashboard'], ['inventory', 'My Inventory', 'box'], ['products', 'Products', 'tag'], ['stock-in', 'Stock In', 'in'],
  ['stock-out', 'Stock Out', 'out'], ['transfers', 'Transfers', 'swap'], ['reports', 'Daily Reports', 'report'], ['notifications', 'Notifications', 'bell'], ['profile', 'My Profile', 'user']];

const root = $('#app');
let current = null; // { refresh }

// ---------------------------------------------------------------- URL handling
// Real paths:  /admin/<page>   and   /unit/<id>/<page>.  (window.__testPath lets the offline UI harness run from file://)
const here = () => window.__testPath ?? `${location.pathname}${location.search}`;
const setHere = (url, replace) => {
  if (window.__testPath !== undefined) { window.__testPath = url; return; }
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
};
const base = () => (isAdmin() ? '/admin' : `/unit/${state.user.branch_id}`);
const toUrl = (h) => (h.startsWith('#/') ? `${base()}/${h.slice(2)}` : h);

function parseHere() {
  const [path, query = ''] = here().split('?');
  const m = path.match(/^\/(admin|unit\/(\d+))(?:\/([a-z-]+))?\/?$/);
  return { portal: m?.[1] === 'admin' ? 'admin' : m ? 'unit' : null, unitId: m?.[2] ? Number(m[2]) : null, page: m?.[3] || '', query: Object.fromEntries(new URLSearchParams(query)) };
}

state.navigate = (h) => { setHere(toUrl(h), false); route(); };
state.replaceLink = (h) => setHere(toUrl(h), true);
state.onUnauthorized = () => { state.user = null; showLogin(); };

function fixLinks(scope = document) { $$('a[href^="#/"]', scope).forEach((a) => { a.setAttribute('href', toUrl(a.getAttribute('href'))); }); }
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
  const href = a.getAttribute('href');
  if (state.user && (href.startsWith('#/') || href.startsWith(base() + '/') || href === base())) { e.preventDefault(); state.navigate(href); }
});
window.addEventListener('popstate', () => { if (state.user) route(); });

// ---------------------------------------------------------------- login screens (one per portal)
async function showLogin(message) {
  document.body.classList.remove('nav-open');
  const { portal, unitId } = parseHere();
  if (!portal) return showChooser();
  let unit = null;
  if (portal === 'unit') {
    let down = false;
    unit = await get(`/api/public/unit/${unitId}`).catch((e) => { down = e.status === undefined; return null; });
    if (down) return showServerDown();
    if (!unit) return showChooser('That unit does not exist.');
  }
  const demo = ['localhost', '127.0.0.1'].includes(location.hostname);
  const demoUser = portal === 'admin' ? ['owner@luxehome.test', 'Admin@12345'] : [`unit${unitId}@luxehome.test`, 'Branch@12345'];
  mount(root, html`<div class="login-wrap">
    <div class="login-art"><div class="brand"><div class="brand-mark">L</div><div><div class="brand-name">LuxeHome</div><div class="brand-sub">Inventory Suite</div></div></div>
      <div><h1>${portal === 'admin' ? 'The whole business, one clear view.' : `${unit.name}: your stock, your showroom.`}</h1><p>${portal === 'admin' ? 'Stock across all five units, alerts and daily movement reports, with a full audit trail.' : 'Receive stock, record sales and move pieces between units. Everything you change is logged.'}</p></div>
      <div class="small muted">Mattresses · Sofas · Beds · Wardrobes · Dining · Office</div></div>
    <div class="login-form"><form class="box" id="login">
      <div class="pill ${portal === 'admin' ? 'info' : 'ok'}" style="margin-bottom:14px">${portal === 'admin' ? 'Owner / Admin portal' : `${unit.name} portal`}</div>
      <h2 style="font-size:28px">${portal === 'admin' ? 'Admin sign in' : `Sign in to ${unit.name}`}</h2><p class="muted" style="margin:6px 0 24px">${portal === 'admin' ? 'Owner accounts only.' : 'Use the account assigned to this unit.'}</p>
      ${message ? html`<div class="alert">${message}</div>` : ''}
      <div class="field"><label>Email</label><input type="email" name="email" required autocomplete="username" autofocus></div>
      <div class="field"><label>Password</label><input type="password" name="password" required autocomplete="current-password"></div>
      <div id="login-err"></div>
      <button class="btn primary" style="width:100%;padding:12px" type="submit">Sign in</button>
      <div class="demo"><a href="/">← All portals</a>${demo ? html`<br><br>Demo (local only): <button type="button" id="fill">fill ${portal === 'admin' ? 'owner' : unit.name} credentials</button>` : ''}</div>
    </form></div></div>`);
  if ($('#fill')) $('#fill').onclick = () => { $('[name=email]').value = demoUser[0]; $('[name=password]').value = demoUser[1]; };
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target; const btn = $('button[type=submit]', f);
    btn.disabled = true;
    try {
      await post('/api/auth/login', { email: f.email.value, password: f.password.value, portal, unit_id: unitId ?? undefined });
      await boot();
    } catch (err) { mount($('#login-err'), html`<div class="alert">${err.status === undefined ? 'Cannot reach the server. Make sure it is running (npm start) and that you opened this page from it.' : err.message}</div>`); btn.disabled = false; }
  };
}

function showServerDown() {
  mount(root, html`<div class="login-form" style="min-height:100vh"><div class="box"><h2 style="font-size:26px">Cannot reach the server</h2>
    <div class="alert" style="margin-top:14px">This page is open, but the LuxeHome application server is not answering.</div>
    <p class="muted">If this is a hosted deployment, check that its API function and database are configured (see the README). Locally, start the server and open it from there:</p>
    <pre style="background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px;overflow:auto">npm run seed   # first time only\nnpm start</pre>
    <p class="muted">Then go to <b>http://localhost:3000</b> (owner: <b>/admin</b>, units: <b>/unit/1</b> to <b>/unit/5</b>).</p>
    <button class="btn" onclick="location.reload()">Try again</button></div></div>`);
}

async function showChooser(message) {
  const units = await get('/api/public/units').catch(() => null);
  if (!units) return showServerDown();
  mount(root, html`<div class="login-wrap"><div class="login-art"><div class="brand"><div class="brand-mark">L</div><div><div class="brand-name">LuxeHome</div><div class="brand-sub">Inventory Suite</div></div></div>
    <div><h1>Choose where you are signing in.</h1><p>Owners use the admin portal. Each unit has its own login and sees only its own stock.</p></div><div></div></div>
    <div class="login-form"><div class="box"><h2 style="font-size:28px">Sign in</h2>${message ? html`<div class="alert" style="margin-top:14px">${message}</div>` : ''}
      <p class="muted" style="margin:18px 0 8px">Owner</p><a class="btn primary" style="width:100%" href="/admin">Admin portal</a>
      <p class="muted" style="margin:22px 0 8px">Units</p><div class="grid" style="gap:8px">${units.map((u) => html`<a class="btn" href="/unit/${u.id}">${u.name}</a>`)}</div></div></div></div>`);
}

// ---------------------------------------------------------------- shell
function shell() {
  const nav = isAdmin() ? NAV_ADMIN : NAV_UNIT;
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
  fixLinks();
  $('#menu-btn').onclick = () => document.body.classList.toggle('nav-open');
  $('#overlay').onclick = () => document.body.classList.remove('nav-open');
  const um = $('#usermenu');
  $('#userchip').onclick = (e) => { e.stopPropagation(); um.classList.toggle('hidden'); };
  document.addEventListener('click', () => um.classList.add('hidden'));
  $('#logout').onclick = async () => {
    const home = base();
    await post('/api/auth/logout').catch(() => {});
    state.user = null; current = null;
    setHere(home, false);
    showLogin();
  };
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
    $$('.it[data-go]', box).forEach((el) => { el.onclick = () => { state.navigate(el.dataset.go); box.classList.add('hidden'); input.value = ''; }; });
  }, 250);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) { state.navigate(`#/inventory?${qs({ q: input.value.trim() })}`); box.classList.add('hidden'); } });
  document.addEventListener('click', (e) => { if (!e.target.closest('.gsearch')) box.classList.add('hidden'); });
}

// ---------------------------------------------------------------- routing
async function route() {
  if (!state.user) return;
  let { portal, unitId, page, query } = parseHere();
  // The URL must match the signed-in identity; otherwise send the user to their own home.
  const mine = isAdmin() ? portal === 'admin' : portal === 'unit' && unitId === state.user.branch_id;
  if (!mine) { setHere(`${base()}/dashboard`, true); ({ page, query } = parseHere()); }
  const allowed = (isAdmin() ? NAV_ADMIN : NAV_UNIT).map((n) => n[0]);
  if (!page) { page = 'dashboard'; setHere(`${base()}/dashboard`, true); }
  if (!PAGES[page] || !allowed.includes(page)) { setHere(`${base()}/dashboard`, true); page = 'dashboard'; }
  document.body.classList.remove('nav-open');
  $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === page));
  const view = $('#view');
  mount(view, html`<div class="loading"><span class="spin"></span></div>`);
  current = null;
  try {
    const mod = await PAGES[page]();
    if (parseHere().page !== page) return;
    view.innerHTML = '';
    current = (await mod.render(view, query)) || null;
    fixLinks(view);
    view.scrollIntoView({ block: 'start' });
  } catch (e) {
    mount(view, html`<div class="alert">Could not load this page: ${e.message}</div>`);
  }
}

async function pollNotifications() {
  if (!state.user) return;
  try {
    const r = await get('/api/notifications?unread=1');
    const dot = $('#bell-dot'); const nav = $('#nav-unread');
    if (dot) { dot.textContent = r.unread > 99 ? '99+' : r.unread; dot.classList.toggle('hidden', !r.unread); }
    if (nav) { nav.textContent = r.unread; nav.classList.toggle('hidden', !r.unread); }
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
  route();
}

window.addEventListener('notifications-changed', pollNotifications);
boot();
