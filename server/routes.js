import { get } from './db.js';
import { config } from './config.js';
import * as auth from './auth.js';
import { HttpError, v, can, isAdmin, scopeBranch, resolveBranch, logActivity, CATEGORIES, localDay, addDays, nowISO } from './services/common.js';
import * as inv from './services/inventory.js';
import * as tr from './services/transfers.js';
import * as rep from './services/reports.js';
import * as stats from './services/stats.js';
import * as prod from './services/products.js';
import * as adm from './services/admin.js';
import { render, CONTENT_TYPES } from './services/export.js';

const routes = [];
/** opts: { public, admin, perm } */
const route = (method, pattern, opts, handler) => {
  if (typeof opts === 'function') { handler = opts; opts = {}; }
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
  routes.push({ method, re, keys, opts, handler });
};
const id = (p, k = 'id') => v.int(p[k], k);
const requireAdmin = { admin: true };
const needs = (perm) => ({ perm });
const idem = (user, b, fn) => inv.withIdempotency(user, b.request_id, fn);

export function matchRoute(method, pathname) {
  let pathMatched = false;
  for (const r of routes) {
    const m = r.re.exec(pathname);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== method) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    return { route: r, params };
  }
  return { route: null, pathMatched };
}

export function guard(user, opts) {
  if (opts.public) return;
  if (!user) throw new HttpError(401, 'Please sign in');
  if (opts.admin && !isAdmin(user)) throw new HttpError(403, 'Administrator access required');
  if (opts.perm && !can(user, opts.perm)) throw new HttpError(403, 'You do not have permission to do this');
}

// ---- auth ------------------------------------------------------------------------------------------
route('POST', '/api/auth/login', { public: true }, async ({ body, ip }) => {
  const r = await auth.login(v.str(body.email, 'email', { max: 254 }), v.str(body.password, 'password', { max: 200 }), ip, body.portal, body.unit_id);
  return { user: r.user, __cookie: { token: r.token, expires: r.expires } };
});
route('POST', '/api/auth/logout', { public: true }, async ({ user, token }) => { await auth.logout(token, user); return { ok: true, __cookie: { token: '', expires: new Date(0) } }; });
route('GET', '/api/auth/me', async ({ user }) => ({ user, settings: await adm.getSettings(), categories: CATEGORIES }));
route('POST', '/api/auth/password', async ({ user, body }) => {
  const row = await get('SELECT password_hash FROM users WHERE id=?', user.id);
  if (!auth.verifyPassword(String(body.current ?? ''), row.password_hash)) throw new HttpError(400, 'Current password is incorrect');
  auth.validatePassword(body.next);
  await adm.changeOwnPassword(user, body.next);
  return { ok: true };
});

route('GET', '/api/public/unit/:id', { public: true }, async ({ params }) => {
  const b = await get('SELECT id, name, code FROM branches WHERE id=? AND active=1', Number(params.id));
  if (!b) throw new HttpError(404, 'Unit not found');
  return b;
});
route('GET', '/api/public/units', { public: true }, () => adm.branchLookup());

// ---- reference data -------------------------------------------------------------------------------
route('GET', '/api/branches', ({ user }) => adm.listBranches(user));
// names only: needed to choose a transfer source/destination
route('GET', '/api/branches/lookup', () => adm.branchLookup());
route('POST', '/api/branches', requireAdmin, ({ user, body }) => adm.saveBranch(user, body));
route('PUT', '/api/branches/:id', requireAdmin, ({ user, body, params }) => adm.saveBranch(user, body, id(params)));
route('GET', '/api/suppliers', () => prod.listSuppliers());
route('POST', '/api/suppliers', requireAdmin, ({ user, body }) => prod.saveSupplier(user, body));
route('PUT', '/api/suppliers/:id', requireAdmin, ({ user, body, params }) => prod.saveSupplier(user, body, id(params)));

// ---- products ----------------------------------------------------------------------------------------
route('GET', '/api/products', ({ user, query }) => prod.listProducts(isAdmin(user) ? null : user.branch_id, query));
route('GET', '/api/products/:id', ({ user, params }) => prod.getProduct(isAdmin(user) ? null : user.branch_id, id(params)));
route('POST', '/api/products', requireAdmin, ({ user, body }) => prod.createProduct(user, body));
route('PUT', '/api/products/:id', requireAdmin, ({ user, body, params }) => prod.updateProduct(user, id(params), body));
route('DELETE', '/api/products/:id', requireAdmin, ({ user, params }) => prod.archiveProduct(user, id(params)));
route('POST', '/api/products/:id/variants', requireAdmin, ({ user, body, params }) => prod.addVariant(user, id(params), body));
route('PUT', '/api/variants/:id', requireAdmin, ({ user, body, params }) => prod.updateVariant(user, id(params), body));
route('DELETE', '/api/variants/:id', requireAdmin, ({ user, params }) => prod.archiveVariant(user, id(params)));
route('POST', '/api/upload', requireAdmin, ({ user, body }) => prod.saveImage(user, body.data));

// ---- inventory -----------------------------------------------------------------------------------------
const invFilters = (user, q) => ({
  branch_id: scopeBranch(user, q.branch_id), q: q.q?.slice(0, 100), category: q.category, status: q.status, sort: q.sort, dir: q.dir,
  recent: q.recent ? v.int(q.recent, 'recent', { min: 1, max: 365 }) : null, product_id: q.product_id, variant_id: q.variant_id,
});
route('GET', '/api/inventory', ({ user, query }) => inv.listInventory(user, invFilters(user, query)));
route('GET', '/api/search', ({ user, query }) => stats.globalSearch(user, query.q, scopeBranch(user, query.branch_id)));
route('PUT', '/api/inventory/threshold', needs('inventory.threshold'), ({ user, body }) => inv.updateThreshold(user, body));
route('GET', '/api/transactions', ({ user, query }) => inv.listTransactions(user, {
  branch_id: scopeBranch(user, query.branch_id), type: query.type, q: query.q?.slice(0, 100), from: query.from, to: query.to, variant_id: query.variant_id, limit: query.limit }));

route('POST', '/api/stock/in', needs('stock.in'), ({ user, body }) => idem(user, body, () => inv.stockIn(user, body)));
route('POST', '/api/stock/out', needs('stock.out'), ({ user, body }) => idem(user, body, () => inv.stockOut(user, body)));
route('POST', '/api/stock/adjust', needs('stock.adjust'), ({ user, body }) => idem(user, body, () => inv.adjustStock(user, body)));

// ---- transfers -------------------------------------------------------------------------------------------
route('GET', '/api/transfers', ({ user, query }) => tr.listTransfers(user, { status: query.status, branch_id: query.branch_id ? Number(query.branch_id) : null }));
route('GET', '/api/transfers/:id', ({ user, params }) => tr.getTransfer(user, id(params)));
route('POST', '/api/transfers', ({ user, body }) => idem(user, body, () => tr.createTransfer(user, body)));
route('POST', '/api/transfers/:id/approve', ({ user, params }) => tr.approveTransfer(user, id(params)));
route('POST', '/api/transfers/:id/reject', ({ user, params, body }) => tr.rejectTransfer(user, id(params), body.reason));
route('POST', '/api/transfers/:id/dispatch', ({ user, params }) => tr.dispatchTransfer(user, id(params)));
route('POST', '/api/transfers/:id/receive', ({ user, params }) => tr.receiveTransfer(user, id(params)));
route('POST', '/api/transfers/:id/cancel', ({ user, params }) => tr.cancelTransfer(user, id(params)));

// ---- dashboard, analytics, reports -----------------------------------------------------------------------------
route('GET', '/api/dashboard', ({ user, query }) => stats.dashboard(scopeBranch(user, query.branch_id)));
route('GET', '/api/analytics', requireAdmin, async ({ query }) => {
  const r = rep.resolveRange({ preset: query.preset || 'last30', from: query.from, to: query.to });
  return stats.analytics(r);
});

async function reportFor(user, query) {
  if (!can(user, 'reports.view')) throw new HttpError(403, 'You do not have permission to view reports');
  const range = rep.resolveRange(query);
  return { ...(await rep.buildReport({ ...range, branchId: scopeBranch(user, query.branch_id) })), preset: range.preset };
}
route('GET', '/api/reports', ({ user, query }) => reportFor(user, query));
route('GET', '/api/reports/snapshots', ({ user, query }) => rep.listSnapshots(scopeBranch(user, query.branch_id)));
route('GET', '/api/reports/snapshots/:day', async ({ user, params, query }) => {
  const day = v.day(params.day, 'day');
  const bid = scopeBranch(user, query.branch_id) ?? 0;
  const row = await get('SELECT data, generated_at FROM daily_reports WHERE report_day=? AND branch_id=?', day, bid);
  if (!row) throw new HttpError(404, 'No stored report for that day');
  return { ...JSON.parse(row.data), stored_at: row.generated_at };
});
route('POST', '/api/reports/generate', requireAdmin, async ({ user, body }) => rep.generateDailyReports(body.day ? v.day(body.day, 'day') : localDay(), user));

// ---- exports ---------------------------------------------------------------------------------------------------------
const num = (x) => Math.round(x * 100) / 100;
function reportSheets(r) {
  const cols = ['Branch', 'Opening', 'Received', 'Sold', 'Transfer In', 'Transfer Out', 'Damaged/Missing', 'Returned', 'Other Out', 'Corrections', 'Closing', 'Sales Value', 'Purchase Value', 'Low Stock', 'Out of Stock'];
  const line = (name, x) => [name, x.opening, x.received, x.sold, x.transfer_in, x.transfer_out, x.damaged, x.returned, x.other_out, x.corrections, x.closing, num(x.sales_value), num(x.purchase_value), x.low_stock ?? '', x.out_of_stock ?? ''];
  const t = { ...r.totals, low_stock: r.low_stock.length, out_of_stock: r.out_of_stock.length };
  return [
    { name: 'Summary', title: `Stock summary (${r.scope})`, columns: cols, rows: [...r.branches.map((b) => line(b.branch_name, b)), line('TOTAL', t)] },
    { name: 'Daily Movement', title: 'Daily movement', columns: ['Date', 'Received', 'Sold', 'Transfer In', 'Transfer Out', 'Damaged/Missing', 'Returned', 'Sales Value'],
      rows: r.daily.map((d) => [d.day, d.received, d.sold, d.transfer_in, d.transfer_out, d.damaged, d.returned, d.sales_value]) },
    { name: 'Low Stock', title: 'Low-stock products', columns: ['Branch', 'Product', 'SKU', 'Variant', 'Qty', 'Minimum'],
      rows: r.low_stock.map((s) => [s.branch_name, s.product_name, s.sku, s.variant_name, s.qty, s.min_stock]) },
    { name: 'Out of Stock', title: 'Out-of-stock products', columns: ['Branch', 'Product', 'SKU', 'Variant', 'Qty', 'Minimum'],
      rows: r.out_of_stock.map((s) => [s.branch_name, s.product_name, s.sku, s.variant_name, s.qty, s.min_stock]) },
  ];
}

route('GET', '/api/export/:kind', async ({ user, params, query }) => {
  const format = v.oneOf(query.format, 'format', ['csv', 'xlsx', 'pdf']);
  const stamp = localDay();
  let sheets; let title; let subtitle; let base;
  switch (params.kind) {
    case 'report': {
      const r = await reportFor(user, query);
      sheets = reportSheets(r); title = 'Daily Stock Report'; subtitle = `${r.scope} | ${r.from} to ${r.to} | generated ${nowISO()}`; base = `stock-report-${r.from}_${r.to}`;
      break;
    }
    case 'inventory': {
      const rows = await inv.listInventory(user, invFilters(user, query));
      sheets = [{ name: 'Inventory', title: 'Inventory', columns: ['Branch', 'Product', 'Category', 'Brand', 'SKU', 'Variant', 'Size', 'Color', 'Material', 'Qty', 'Min Stock', 'Status', 'Purchase Price', 'Selling Price', 'Stock Value', 'Updated'],
        rows: rows.map((r) => [r.branch_name, r.product_name, r.category, r.brand, r.sku, r.variant_name, r.size, r.color, r.material, r.qty, r.min_stock, r.status, r.purchase_price, r.selling_price, num(r.value), r.updated_at]) }];
      title = 'Inventory'; subtitle = `Exported ${stamp}`; base = `inventory-${stamp}`;
      break;
    }
    case 'transactions': {
      const rows = await inv.listTransactions(user, { branch_id: scopeBranch(user, query.branch_id), type: query.type, q: query.q, from: query.from, to: query.to, limit: 5000 });
      sheets = [{ name: 'Transactions', title: 'Inventory transactions', columns: ['ID', 'Date', 'Branch', 'Type', 'SKU', 'Product', 'Change', 'Previous', 'New', 'Unit Price', 'Reference', 'Reason', 'User'],
        rows: rows.map((r) => [r.id, r.created_at, r.branch_name, r.type, r.sku, r.product_name, r.qty_change, r.prev_qty, r.new_qty, r.unit_price, r.reference, r.reason, r.user_name]) }];
      title = 'Inventory Transactions'; subtitle = `Exported ${stamp}`; base = `transactions-${stamp}`;
      break;
    }
    case 'activity': {
      if (!isAdmin(user)) throw new HttpError(403, 'Administrator access required');
      const rows = await adm.listActivity({ branch_id: query.branch_id ? Number(query.branch_id) : null, limit: 5000 });
      sheets = [{ name: 'Activity Log', title: 'Activity log', columns: ['ID', 'Time', 'User', 'Role', 'Branch', 'Action', 'Entity', 'Previous Qty', 'New Qty'],
        rows: rows.map((r) => [r.id, r.created_at, r.user_name, r.role, r.branch_name, r.action, r.entity_id, r.prev_qty, r.new_qty]) }];
      title = 'Activity Log'; subtitle = `Exported ${stamp}`; base = `activity-${stamp}`;
      break;
    }
    default: throw new HttpError(404, 'Unknown export');
  }
  await logActivity(user, 'export.downloaded', { entity: params.kind, details: { format } });
  return { __raw: { body: render(format, sheets, { title, subtitle }), type: CONTENT_TYPES[format], filename: `${base}.${format}` } };
});

// ---- notifications / activity ---------------------------------------------------------------------------------------------
route('GET', '/api/notifications', ({ user, query }) => adm.listNotifications(user, { unread: query.unread === '1' }));
route('POST', '/api/notifications/read', async ({ user, body }) => ({ updated: await adm.markRead(user, body.all ? 'all' : body.ids) }));
route('GET', '/api/activity', requireAdmin, ({ query }) => adm.listActivity({ ...query, branch_id: query.branch_id ? Number(query.branch_id) : null }));
route('GET', '/api/activity/mine', ({ user }) => adm.myActivity(user));

// ---- users / settings / backups -------------------------------------------------------------------------------------------
route('GET', '/api/users', requireAdmin, async () => ({ users: await adm.listUsers(), roles: await auth.listRoles() }));
route('POST', '/api/users', requireAdmin, ({ user, body }) => adm.createUser(user, body));
route('PUT', '/api/users/:id', requireAdmin, ({ user, body, params }) => adm.updateUser(user, id(params), body));
route('GET', '/api/settings', requireAdmin, async () => ({ settings: await adm.getSettings(), backups: await adm.listBackups(), report_time: config.reportTime, timezone: config.tz }));
route('PUT', '/api/settings', requireAdmin, ({ user, body }) => adm.saveSettings(user, body));
route('POST', '/api/backups', requireAdmin, ({ user }) => adm.createBackup(user));

export { addDays };
