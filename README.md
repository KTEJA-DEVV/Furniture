# LuxeHome Inventory

Multi-branch furniture inventory and management system: 5 branch accounts plus one super admin, a transaction-based stock ledger, inter-branch transfers, daily reports with CSV / Excel / PDF export, notifications and an audit trail.

It runs on Node.js 22.13+ using `node:http`. Locally it needs no npm packages (built-in `node:sqlite`); the only dependency, `pg`, is used when `DATABASE_URL` points at PostgreSQL. The front end is a vanilla-JS single-page app with hand-built SVG charts. It is a deliberate substitute for the React/Tailwind/Express/PostgreSQL stack in the original brief (see *Differences from the brief*).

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
| `TRUST_PROXY` | false | Set `true` behind a reverse proxy so login throttling uses the real client IP |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | unset | First start on an empty database: creates the 5 units and this admin |
| `SESSION_HOURS` | 12 | Session lifetime |

## Production deployment

The app runs in two modes, chosen automatically:
- **PostgreSQL** when `DATABASE_URL` (or `POSTGRES_URL`) is set. Use this on Vercel or any host without a persistent disk.
- **SQLite** otherwise (local development, tests, single-server hosts with a disk).

### Option V: Vercel + PostgreSQL
1. Create a PostgreSQL database (Vercel → Storage → Neon, or any Postgres 14+). Use the **pooled** connection string.
2. In the Vercel project (root directory = repo root, framework preset "Other") set these environment variables, then redeploy:

| Variable | Value |
|---|---|
| `DATABASE_URL` | the pooled Postgres URL (Neon's integration sets it for you) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first owner login; on first request the app creates the tables, Unit 1 to 5 and this admin |
| `CRON_SECRET` | any long random string; Vercel Cron sends it to `/api/cron/daily` |
| `BUSINESS_TZ` | e.g. `Asia/Kolkata` |

3. Open `https://<project>.vercel.app/admin`, sign in, and create each unit's login in **User Management**. Units sign in at `/unit/1` to `/unit/5`. After that, remove `ADMIN_PASSWORD`.

`vercel.json` routes `/api/*`, `/healthz` and `/uploads/*` to the serverless function (`api/index.js`) and the clean URLs to the app page. The daily report runs from Vercel Cron at 15:30 UTC (21:00 IST); change the schedule in `vercel.json` for another timezone. On Vercel, secure cookies and proxy-aware IPs are on by default, images are stored in the database, and database backups are your Postgres provider's job (enable them there).
To load the demo data into Postgres (this **erases everything**): `DATABASE_URL=... CONFIRM_RESET=yes npm run seed` (needs `npm install` for the `pg` driver).

### Option A: Render (included blueprint)
1. Push this repo to GitHub (done) and in Render choose **New → Blueprint**, selecting the repo. It reads `render.yaml` and builds the `Dockerfile`.
2. When prompted, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (8+ characters, letters and numbers). On first start the app creates **Unit 1 to Unit 5** and that one admin. After that you can delete `ADMIN_PASSWORD` from the environment.
3. The blueprint attaches a 1 GB disk at `/data` (database, daily backups, uploaded images). Persistent disks need a paid instance type.
4. Open `https://<your-service>.onrender.com/admin`, sign in, then create each unit's login in **User Management** (Unit 1 manager and so on). Units sign in at `/unit/1` … `/unit/5`.

### Option B: any Docker host (Fly.io, Railway, a VPS)
```bash
docker build -t luxehome .
docker run -d -p 3000:3000 -v luxehome-data:/data \
  -e ADMIN_EMAIL=you@company.com -e ADMIN_PASSWORD='StrongPass123' \
  -e BUSINESS_TZ=Asia/Kolkata luxehome
```
Put it behind HTTPS (the platform's TLS, Caddy or nginx). The image defaults to `COOKIE_SECURE=true` and `TRUST_PROXY=true`, which is right behind a TLS proxy. If you expose the container directly on plain HTTP, set both to `false`. Health check: `GET /healthz`.

### Option C: plain Node on a server
```bash
node server/seed.js --bootstrap you@company.com 'StrongPass123'   # 5 units + one admin, no demo data
NODE_ENV=production COOKIE_SECURE=true TRUST_PROXY=true PORT=3000 npm start
```
Keep it alive with systemd or pm2.

### Production checklist
- Run exactly **one** instance (the scheduler and SQLite write lock assume a single process). Do not enable autoscaling.
- Back up the `/data` volume. The app also writes a database snapshot to `BACKUP_DIR` after `REPORT_TIME` every day and keeps the last `BACKUP_KEEP`.
- Do **not** run `npm run seed` in production: it wipes the database and loads demo accounts with known passwords.
- Set `BUSINESS_TZ` so each business day, and the end-of-day report, follow your local time.
- Scaling beyond one server or needing Vercel-style hosting means moving from SQLite to PostgreSQL, which is a code change (the data layer is synchronous `node:sqlite`).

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
