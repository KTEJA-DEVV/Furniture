import { get, all, run, insert, tx } from '../db.js';
import { HttpError, v, nowISO, localDay, logActivity, notify, can, isAdmin, branchName } from './common.js';
import { applyStock } from './inventory.js';

/*
 * Transfer lifecycle (stock is never counted twice):
 *   pending -> approved -> dispatched -> received       (rejected / cancelled are terminal)
 * - Nothing moves on request or approval (approved quantities are only "reserved" for reporting).
 * - dispatch: stock leaves the source branch (TRANSFER_OUT). While dispatched it is "in transit" and is
 *   counted in no branch.
 * - receive: stock is added to the destination branch (TRANSFER_IN).
 * Each transition is a compare-and-set on the status, so it can only happen once.
 */

const loadTransfer = async (id) => {
  const t = await get(
    `SELECT t.*, f.name AS from_name, d.name AS to_name, ru.name AS requested_by_name, au.name AS approved_by_name,
            du.name AS dispatched_by_name, vu.name AS received_by_name
       FROM stock_transfers t JOIN branches f ON f.id=t.from_branch_id JOIN branches d ON d.id=t.to_branch_id
       LEFT JOIN users ru ON ru.id=t.requested_by LEFT JOIN users au ON au.id=t.approved_by
       LEFT JOIN users du ON du.id=t.dispatched_by LEFT JOIN users vu ON vu.id=t.received_by WHERE t.id=?`, id);
  if (!t) throw new HttpError(404, 'Transfer not found');
  return t;
};

function assertVisible(user, t) {
  if (!isAdmin(user) && user.branch_id !== t.from_branch_id && user.branch_id !== t.to_branch_id) {
    throw new HttpError(404, 'Transfer not found'); // do not reveal other branches' transfers
  }
}

export async function listTransfers(user, f = {}) {
  const where = ['1=1'];
  const args = [];
  if (!isAdmin(user)) { where.push('(t.from_branch_id=? OR t.to_branch_id=?)'); args.push(user.branch_id, user.branch_id); }
  else if (f.branch_id) { where.push('(t.from_branch_id=? OR t.to_branch_id=?)'); args.push(f.branch_id, f.branch_id); }
  if (f.status) { where.push('t.status=?'); args.push(f.status); }
  return await all(
    `SELECT t.*, f.name AS from_name, d.name AS to_name, ru.name AS requested_by_name,
            (SELECT SUM(qty) FROM stock_transfer_items WHERE transfer_id=t.id) AS total_qty,
            (SELECT COUNT(*) FROM stock_transfer_items WHERE transfer_id=t.id) AS line_count
       FROM stock_transfers t JOIN branches f ON f.id=t.from_branch_id JOIN branches d ON d.id=t.to_branch_id
       LEFT JOIN users ru ON ru.id=t.requested_by WHERE ${where.join(' AND ')} ORDER BY t.id DESC LIMIT 1000`, ...args);
}

export async function getTransfer(user, id) {
  const t = await loadTransfer(id);
  assertVisible(user, t);
  t.items = await all(
    `SELECT i.variant_id, i.qty, v.sku, v.variant_name, p.name AS product_name, p.category,
            (SELECT qty FROM branch_inventory WHERE variant_id=i.variant_id AND branch_id=?) AS source_qty,
            (SELECT qty FROM branch_inventory WHERE variant_id=i.variant_id AND branch_id=?) AS dest_qty
       FROM stock_transfer_items i JOIN product_variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id
      WHERE i.transfer_id=?`, t.from_branch_id, t.to_branch_id, id);
  // a branch only sees its own side's stock level
  if (!isAdmin(user)) for (const it of t.items) { if (user.branch_id === t.from_branch_id) it.dest_qty = null; else it.source_qty = null; }
  t.events = await all('SELECT status, user_name, note, created_at FROM transfer_events WHERE transfer_id=? ORDER BY id', id);
  return t;
}

const event = async (id, status, user, note, at) =>
  await run('INSERT INTO transfer_events (transfer_id, status, user_id, user_name, note, created_at) VALUES (?,?,?,?,?,?)',
    id, status, user?.id ?? null, user?.name ?? 'System', note ?? null, nowISO(at));

export async function createTransfer(user, b, at = new Date()) {
  if (!can(user, 'transfer.request')) throw new HttpError(403, 'You are not allowed to request transfers');
  // mode "request": the requesting (destination) unit asks another unit for stock.
  // mode "send":    the sending (source) unit offers stock to another unit; its own manager authorises it, so it starts approved.
  const send = b.mode === 'send';
  if (send && !isAdmin(user) && !can(user, 'transfer.manage')) throw new HttpError(403, 'Only managers can send stock to another unit');
  let from; let to;
  if (send) {
    from = isAdmin(user) ? v.int(b.from_branch_id, 'Source branch') : user.branch_id;
    to = v.int(b.to_branch_id, 'Destination branch');
    if (!isAdmin(user) && b.from_branch_id != null && Number(b.from_branch_id) !== user.branch_id) throw new HttpError(403, 'You can only send stock from your own unit');
  } else {
    to = isAdmin(user) ? v.int(b.to_branch_id, 'Destination branch') : user.branch_id;
    if (!isAdmin(user) && b.to_branch_id != null && Number(b.to_branch_id) !== user.branch_id) {
      throw new HttpError(403, 'You can only request stock for your own branch');
    }
    from = v.int(b.from_branch_id, 'Source branch');
  }
  if (from === to) throw new HttpError(400, 'Source and destination branch must differ');
  const items = v.arr(b.items, 'items', { max: 50 }).map((it, i) => ({
    variantId: v.int(it.variant_id, `Item ${i + 1} product`), qty: v.int(it.qty, `Item ${i + 1} quantity`, { max: 100000 }),
  }));
  if (new Set(items.map((i) => i.variantId)).size !== items.length) throw new HttpError(400, 'Each product may appear only once');
  const note = v.str(b.note, 'Note', { required: false, max: 500 });
  return await tx(async () => {
    for (const id of [from, to]) {
      const br = await get('SELECT active FROM branches WHERE id=?', id);
      if (!br) throw new HttpError(404, 'Branch not found');
      if (!br.active) throw new HttpError(409, 'Branch is inactive');
    }
    for (const it of items) {
      if (!await get('SELECT 1 x FROM product_variants WHERE id=? AND archived=0', it.variantId)) throw new HttpError(404, 'Product variant not found');
    }
    const id = (await insert(
      `INSERT INTO stock_transfers (ref, from_branch_id, to_branch_id, status, note, requested_by, created_at, updated_at)
       VALUES (?,?,?,'pending',?,?,?,?)`, `TMP-${globalThis.crypto.randomUUID()}`, from, to, note, user.id, nowISO(at), nowISO(at)));
    const ref = `TR-${localDay(at).replace(/-/g, '')}-${String(id).padStart(4, '0')}`;
    await run('UPDATE stock_transfers SET ref=? WHERE id=?', ref, id);
    for (const it of items) await run('INSERT INTO stock_transfer_items (transfer_id, variant_id, qty) VALUES (?,?,?)', id, it.variantId, it.qty);
    await event(id, 'pending', user, note, at);
    await logActivity(user, send ? 'transfer.send_created' : 'transfer.requested', { entity: 'transfer', entityId: ref, branchId: send ? from : to, at, details: { from: await branchName(from), to: await branchName(to), lines: items.length } });
    if (send) {
      await run(`UPDATE stock_transfers SET status='approved', approved_by=?, approved_at=?, updated_at=? WHERE id=?`, user.id, nowISO(at), nowISO(at), id);
      await event(id, 'approved', user, 'Sender authorised the transfer', at);
      await logActivity(user, 'transfer.approved', { entity: 'transfer', entityId: ref, branchId: from, at, details: { auto: 'sender-initiated' } });
      await notify({ type: 'transfer_approved', title: `Incoming transfer ${ref}`, body: `${await branchName(from)} will send you stock`, link: `#/transfers?id=${id}`, branchId: to, at });
    } else {
      await notify({ type: 'transfer_request', title: `Transfer request ${ref}`, body: `${await branchName(to)} requests stock from ${await branchName(from)}`,
        link: `#/transfers?id=${id}`, branchId: from, at });
    }
    return { id, ref };
  });
}

/** Who may act on a transfer at its current step. */
function authorize(user, t, action) {
  if (isAdmin(user) || action === 'cancel') return; // cancel rules are checked in cancelTransfer
  if (!can(user, 'transfer.manage')) throw new HttpError(403, 'Only branch managers can manage transfers');
  const owner = { approve: t.from_branch_id, reject: t.from_branch_id, dispatch: t.from_branch_id, receive: t.to_branch_id }[action];
  if (user.branch_id !== owner) {
    throw new HttpError(403, action === 'receive' ? 'Only the receiving branch can confirm receipt' : 'Only the source branch can do this');
  }
}

async function step(user, id, action, { from, to, noteArg, work }, at = new Date()) {
  return await tx(async () => {
    const t = await loadTransfer(id);
    assertVisible(user, t);
    authorize(user, t, action);
    if (!from.includes(t.status)) throw new HttpError(409, `Cannot ${action} a transfer that is ${t.status}`);
    const res = await run(`UPDATE stock_transfers SET status=?, updated_at=? WHERE id=? AND status=?`, to, nowISO(at), id, t.status);
    if (res.changes !== 1) throw new HttpError(409, 'Transfer was already updated');
    await work?.(t);
    await event(id, to, user, noteArg, at);
    await logActivity(user, `transfer.${to}`, { entity: 'transfer', entityId: t.ref, branchId: t.from_branch_id, at, details: { note: noteArg } });
    return { id, ref: t.ref, status: to };
  });
}

export const approveTransfer = async (user, id, at) => await step(user, id, 'approve', {
  from: ['pending'], to: 'approved',
  work: async (t) => {
    await run('UPDATE stock_transfers SET approved_by=?, approved_at=? WHERE id=?', user.id, nowISO(at), t.id);
    await notify({ type: 'transfer_approved', title: `Transfer ${t.ref} approved`, body: `${t.from_name ?? await branchName(t.from_branch_id)} will dispatch stock to ${await branchName(t.to_branch_id)}`,
      link: `#/transfers?id=${t.id}`, branchId: t.to_branch_id, at });
  },
}, at);

export async function rejectTransfer(user, id, reason, at = new Date()) {
  const note = v.str(reason, 'Rejection reason', { max: 500, min: 3 });
  return await step(user, id, 'reject', {
    from: ['pending'], to: 'rejected', noteArg: note,
    work: async (t) => {
      await run('UPDATE stock_transfers SET reject_reason=? WHERE id=?', note, t.id);
      await notify({ type: 'transfer_rejected', title: `Transfer ${t.ref} rejected`, body: note, link: `#/transfers?id=${t.id}`, branchId: t.to_branch_id, at });
    },
  }, at);
}

export const dispatchTransfer = async (user, id, at = new Date()) => await step(user, id, 'dispatch', {
  from: ['approved'], to: 'dispatched',
  work: async (t) => {
    const items = await all('SELECT variant_id, qty FROM stock_transfer_items WHERE transfer_id=?', t.id);
    for (const it of items) {
      // throws (and rolls back the whole dispatch) if the source lacks stock
      await applyStock({ variantId: it.variant_id, branchId: t.from_branch_id, delta: -it.qty, type: 'TRANSFER_OUT', user, reference: t.ref, transferId: t.id, at });
    }
    await run('UPDATE stock_transfers SET dispatched_by=?, dispatched_at=? WHERE id=?', user.id, nowISO(at), t.id);
    await notify({ type: 'transfer_dispatched', title: `Transfer ${t.ref} dispatched`, body: `Stock from ${await branchName(t.from_branch_id)} is on the way. Confirm receipt when it arrives.`,
      link: `#/transfers?id=${t.id}`, branchId: t.to_branch_id, at });
  },
}, at);

export const receiveTransfer = async (user, id, at = new Date()) => await step(user, id, 'receive', {
  from: ['dispatched'], to: 'received',
  work: async (t) => {
    const items = await all('SELECT variant_id, qty FROM stock_transfer_items WHERE transfer_id=?', t.id);
    for (const it of items) {
      await applyStock({ variantId: it.variant_id, branchId: t.to_branch_id, delta: it.qty, type: 'TRANSFER_IN', user, reference: t.ref, transferId: t.id, at });
    }
    await run('UPDATE stock_transfers SET received_by=?, received_at=? WHERE id=?', user.id, nowISO(at), t.id);
    await notify({ type: 'transfer_received', title: `Transfer ${t.ref} received`, body: `${await branchName(t.to_branch_id)} confirmed receipt`, link: `#/transfers?id=${t.id}`,
      branchId: t.from_branch_id, at });
  },
}, at);

export async function cancelTransfer(user, id, at = new Date()) {
  return await tx(async () => {
    const t = await loadTransfer(id);
    assertVisible(user, t);
    // Either side may cancel before dispatch: the receiving unit (needs transfer.request) or the sending unit's manager (needs transfer.manage).
    const receiver = user.branch_id === t.to_branch_id && can(user, 'transfer.request');
    const sender = user.branch_id === t.from_branch_id && can(user, 'transfer.manage');
    if (!isAdmin(user) && !receiver && !sender) throw new HttpError(403, 'Only the sending manager, the receiving unit or the admin can cancel');
    return await step(user, id, 'cancel', { from: ['pending', 'approved'], to: 'cancelled' }, at);
  });
}

/** Dispatched transfers that have not been received yet (stock in transit). */
export const pendingReceipts = async () => await all(
  `SELECT t.id, t.ref, t.to_branch_id, t.dispatched_at, d.name AS to_name FROM stock_transfers t JOIN branches d ON d.id=t.to_branch_id WHERE t.status='dispatched'`);
