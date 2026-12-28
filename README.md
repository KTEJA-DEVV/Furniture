# LuxeHome Inventory

Multi-branch furniture inventory and management system: 5 branch accounts plus one super admin, a transaction-based stock ledger, inter-branch transfers, daily reports with CSV / Excel / PDF export, notifications and an audit trail.

**This build has zero npm dependencies.** It runs on Node.js 22.5+ (developed on 24) using the built-in `node:sqlite` database and `node:http`. The front end is a vanilla-JS single-page app with hand-built SVG charts. It is a deliberate substitute for the React/Tailwind/Express/PostgreSQL stack in the original brief (see *Differences from the brief*).

## Quick start

```bash
cd furniture-inventory
npm run seed      # creates data/inventory.db with 30 days of demo history
npm start         # http://localhost:3000
npm test          # 30 tests: stock rules, transfers, reports, RBAC, separate logins, exports
```

## URLs and logins

| URL | Who | What |
|---|---|---|
| `/` | anyone | Portal chooser (Owner, Unit 1-5) |
| `/admin`, `/admin/<page>` | owner only | Admin portal: all units, unit filter, low-stock alerts, daily movement reports |
| `/unit/<id>`, `/unit/<id>/<page>` | that unit only | Unit portal: own stock, receive, sell, adjust, transfer |

Each portal has its own sign-in page, and the server checks the portal on login: an admin cannot sign in at a unit page, a unit user cannot sign in at `/admin`, and a unit user can only sign in at their own `/unit/<id>`. Opening a URL that does not match your identity redirects you to your own home. The URL is only navigation: every API call is authorised from the server-side session, so changing a URL or an `?branch_id=` parameter never exposes another unit (it returns 403, and tests cover this).

Unit managers can **request** stock from another unit or **send** stock to another unit. A sent transfer starts approved (the sender authorised it), stock leaves the sender on dispatch and enters the receiver when the receiver confirms.

Demo logins (created by `npm run seed`):

| Role | Email | Password |
|---|---|---|
| Super admin | owner@luxehome.test | Admin@12345 |
| Branch managers (Unit 1-5) | unit1@luxehome.test … unit5@luxehome.test | Branch@12345 |
| Branch staff (Unit 1, 2) | staff1@luxehome.test, staff2@luxehome.test | Staff@12345 |

Staff can record stock in/out and request transfers; managers can also adjust stock and approve/dispatch/receive transfers.

## Configuration (environment variables or `.env`, see `.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `DB_PATH` | data/inventory.db | SQLite file |
| `BACKUP_DIR` / `BACKUP_KEEP` | data/backups / 14 | Daily backup location and retention |
| `UPLOAD_DIR` | data/uploads | Product images |
| `BUSINESS_TZ` | system zone | Defines the "business day" used by reports |
| `REPORT_TIME` | 21:00 | Local time after which the daily report and backup are generated |
| `COOKIE_SECURE` | false | Set `true` behind HTTPS |
| `SESSION_HOURS` | 12 | Session lifetime |

## Production setup

```bash
node server/seed.js --bootstrap you@company.com 'StrongPass123'   # 5 branches + one admin, no demo data
NODE_ENV=production COOKIE_SECURE=true PORT=3000 npm start
```
Run behind a TLS-terminating reverse proxy (nginx, Caddy) and keep it alive with systemd or a container. Back up `data/` (the app also writes a consistent snapshot daily to `BACKUP_DIR`). Run a single app instance: the scheduler and SQLite write lock assume one process.
Create branch users in **User Management**.

## How the main rules are enforced

- **One write path for stock.** All quantity changes go through `applyStock()` (`server/services/inventory.js`): one DB transaction validates, updates `branch_inventory` and appends a row to `inventory_transactions` with previous/new quantity, user and branch. Writes use `BEGIN IMMEDIATE`, so concurrent requests are serialised.
- **No negative stock.** Checked in code, in the `UPDATE ... WHERE qty + delta >= 0` guard, and by a `CHECK (qty >= 0)` constraint.
- **History is permanent.** Triggers reject `UPDATE`/`DELETE` on `inventory_transactions` and `activity_logs`. "Deleting" a product archives it.
- **Duplicates.** Stock forms send a `request_id` (retries return the original result). Invoice numbers are unique per branch for sales; a stock-in reference is unique per branch and product.
- **Transfers** (`server/services/transfers.js`): pending → approved → dispatched → received (or rejected / cancelled). Stock leaves the source on *dispatch* and enters the destination on *receive*; in transit it is counted nowhere and shown separately. Each transition is a compare-and-set, so it cannot run twice. Source branch (or admin) approves/dispatches; destination branch (or admin) receives.
- **Reports** reconcile: `closing = opening + received + returned + transfer in + corrections − sold − other removals − transfer out − damaged/missing`. A test verifies this.
- **Access control.** Separate admin/unit logins, session cookie (`HttpOnly`, `SameSite=Strict`, token stored hashed), scrypt password hashing, login throttling, role permissions on every route, branch scoping enforced on the server (a branch user asking for another branch gets 403/404), JSON-only mutations, cross-origin mutation block, CSP and security headers.
- **Notifications:** low/out of stock (when crossing the threshold), stock received, transfer request/approval/rejection/dispatch/receipt, pending receipts (daily reminder), and unusual adjustments (≥10 units, or ≥3 units and ≥30% of stock) to the admin.

Definitions used on the dashboard: *Stock in* = purchases + returns + transfers in; *Stock out* = sales + removals + damaged/missing + transfers out; *Available stock* = on hand minus units reserved by approved, not yet dispatched transfers; *Inventory value* = quantity × latest purchase price.

## Layout

```
server/        index.js (HTTP), routes.js, auth.js, db.js (schema), scheduler.js, seed.js
server/services/  inventory, transfers, reports, stats, products, admin, export (CSV/XLSX/PDF)
public/        index.html, css/app.css, js/ (app shell, lib, charts, pages/)
test/          *.test.js (node:test) and ui/build.mjs (static browser smoke harness)
```
Tables: users, roles, branches, products, product_variants, branch_inventory, inventory_transactions, stock_transfers, stock_transfer_items, suppliers, sales, sale_items, notifications, activity_logs, plus sessions, transfer_events, daily_reports, idempotency_keys, settings.

## Differences from the brief

Built without network access to npm, so the stack differs from the suggested one:

| Brief | This build |
|---|---|
| React + TypeScript + Tailwind + Recharts | Vanilla ES modules, hand-written CSS in the specified palette, SVG charts |
| Express | `node:http` with a small router |
| PostgreSQL | SQLite (`node:sqlite`), same normalised schema. Porting means replacing `server/db.js` and adjusting SQL dialect details (`INSERT OR IGNORE`, `strftime`-free date logic, `VACUUM INTO`) |
| Cloud image storage | Local disk (`saveImage` in `services/products.js` is the one function to swap for S3 etc.) |
| PDF/Excel libraries | Small built-in writers: PDF is a monospaced table layout, XLSX is a plain styled workbook |

## Known limits

- Tables sort and paginate in the browser over the loaded result set; fine for thousands of rows, not for hundreds of thousands.
- No email/SMS delivery; notifications are in-app (pages refresh every 30 s).
- Transfers are received in full (no partial receipt).
- Password reset is admin-driven (User Management).
- The UI was verified by rendering every page in a headless browser against real API data (`node test/ui/build.mjs`, then open `test/ui/out/index.html`); interactive form submission was covered by API tests, not browser automation.
