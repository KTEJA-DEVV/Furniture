import { html, mount, $, $$, get, post, qs, state, isAdmin, can, uid, dataTable, statusPill, modal, toast, busy, confirmBox, dateTime, variantPicker, formData } from '../lib.js';

export async function render(view, query) {
  let status = '';
  mount(view, html`<div class="page-head"><div><h1>${isAdmin() ? 'Stock transfers' : 'Transfer requests'}</h1><div class="sub">Request, approve, dispatch and receive stock between units. Stock only moves when it is dispatched and again when it is received.</div></div>
    <div class="row">${!isAdmin() && can('transfer.manage') ? html`<button class="btn" id="send">Send stock to another unit</button>` : ''}${can('transfer.request') ? html`<button class="btn primary" id="new">+ ${isAdmin() ? 'New transfer' : 'Request stock'}</button>` : ''}</div></div>
    <div class="card"><div class="chips" style="margin-bottom:16px" id="chips">${[['', 'All'], ['pending', 'Pending'], ['approved', 'Approved'], ['dispatched', 'Dispatched'], ['received', 'Received'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']].map(([k, l]) => html`<button class="chip ${k === '' ? 'on' : ''}" data-s="${k}">${l}</button>`)}</div>
    <div id="tbl"></div></div>`);

  async function load() {
    const rows = await get(`/api/transfers?${qs({ status })}`);
    dataTable($('#tbl'), { rows, pageSize: 10, sort: 'id', dir: 'desc', empty: 'No transfers yet.', onRow: (r) => detail(r.id), columns: [
      { key: 'ref', label: 'Reference', render: (r) => html`<b class="mono">${r.ref}</b>` }, { key: 'id', label: 'Requested', value: (r) => r.id, render: (r) => html`<span class="nowrap">${dateTime(r.created_at)}</span>` },
      { key: 'from_name', label: 'From', render: (r) => html`${r.from_name} <span class="muted">→</span> <b>${r.to_name}</b>` },
      { key: 'total_qty', label: 'Items', align: 'right', render: (r) => html`${r.total_qty} unit${r.total_qty === 1 ? '' : 's'} <span class="muted small">(${r.line_count} line${r.line_count === 1 ? '' : 's'})</span>` },
      { key: 'status', label: 'Status', render: (r) => statusPill(r.status) }, { key: 'requested_by_name', label: 'Requested by' },
    ] });
  }
  $$('#chips .chip').forEach((c) => { c.onclick = () => { status = c.dataset.s; $$('#chips .chip').forEach((x) => x.classList.toggle('on', x === c)); load(); }; });
  if ($('#new')) $('#new').onclick = () => newRequest(load);
  if ($('#send')) $('#send').onclick = () => newRequest(load, 'send');
  await load();
  if (query.id) detail(Number(query.id));

  async function detail(id) {
    const m = modal({ title: 'Transfer', size: 'lg', body: html`<div class="loading"><span class="spin"></span></div>` });
    const draw = async () => {
      let t;
      try { t = await get(`/api/transfers/${id}`); } catch (e) { mount(m.body, html`<div class="alert">${e.message}</div>`); return; }
      const u = state.user;
      const mgr = isAdmin() || can('transfer.manage');
      const atSource = isAdmin() || (mgr && u.branch_id === t.from_branch_id);
      const atDest = isAdmin() || (mgr && u.branch_id === t.to_branch_id);
      const canCancel = isAdmin() || u.branch_id === t.to_branch_id;
      const acts = [];
      if (t.status === 'pending' && atSource) acts.push(['approve', 'Approve', 'primary'], ['reject', 'Reject', 'danger']);
      if (t.status === 'approved' && atSource) acts.push(['dispatch', 'Dispatch (deduct from source)', 'primary']);
      if (t.status === 'dispatched' && atDest) acts.push(['receive', 'Confirm receipt (add to destination)', 'gold']);
      if (['pending', 'approved'].includes(t.status) && canCancel) acts.push(['cancel', 'Cancel request', 'danger']);
      mount(m.body, html`<div class="row" style="justify-content:space-between"><div><h2 class="mono">${t.ref}</h2><div class="muted">${t.from_name} → <b>${t.to_name}</b></div></div>${statusPill(t.status)}</div>
        ${t.note ? html`<p style="margin:14px 0 0"><span class="muted">Note:</span> ${t.note}</p>` : ''}${t.reject_reason ? html`<div class="alert" style="margin-top:12px">Rejected: ${t.reject_reason}</div>` : ''}
        ${t.status === 'dispatched' ? html`<div class="alert info" style="margin-top:12px">Stock is in transit: it has left ${t.from_name} and is not counted at ${t.to_name} until receipt is confirmed.</div>` : ''}
        <h3 style="margin:18px 0 8px">Items</h3><div id="it"></div>
        <h3 style="margin:18px 0 10px">History</h3><div class="timeline">${t.events.map((e) => html`<div class="t"><b>${e.status[0].toUpperCase() + e.status.slice(1)}</b> <span class="muted small">· ${e.user_name} · ${dateTime(e.created_at)}</span>${e.note ? html`<div class="small muted">${e.note}</div>` : ''}</div>`)}</div>
        ${acts.length ? html`<div class="row" style="margin-top:12px;justify-content:flex-end">${acts.map(([a, l, c]) => html`<button class="btn ${c}" data-a="${a}">${l}</button>`)}</div>` : ''}`);
      dataTable($('#it', m.el), { rows: t.items, pageSize: 20, columns: [
        { key: 'product_name', label: 'Product', render: (i) => html`<b>${i.product_name}</b><br><span class="small muted">${i.variant_name}</span>` }, { key: 'sku', label: 'SKU', render: (i) => html`<span class="mono">${i.sku}</span>` },
        { key: 'qty', label: 'Quantity', align: 'right', render: (i) => html`<b>${i.qty}</b>` },
        ...(isAdmin() || u.branch_id === t.from_branch_id ? [{ key: 'source_qty', label: `At ${t.from_name}`, align: 'right', render: (i) => html`<span class="${i.source_qty < i.qty && ['pending', 'approved'].includes(t.status) ? 'qty-neg' : ''}">${i.source_qty ?? 0}</span>` }] : []),
        ...(isAdmin() || u.branch_id === t.to_branch_id ? [{ key: 'dest_qty', label: `At ${t.to_name}`, align: 'right', render: (i) => i.dest_qty ?? 0 }] : []),
      ] });
      $$('[data-a]', m.el).forEach((b) => { b.onclick = () => act(t, b.dataset.a, b, draw); });
    };
    await draw();
  }

  async function act(t, action, btn, redraw) {
    let body = {};
    if (action === 'reject') {
      const reason = await askReason();
      if (!reason) return; body = { reason };
    } else if (action === 'cancel') {
      if (!(await confirmBox('Cancel this transfer request?', { danger: true, okLabel: 'Cancel request' }))) return;
    } else if (action === 'dispatch') {
      if (!(await confirmBox(`Dispatch now? ${t.from_name}'s stock is reduced immediately and counted as in transit.`, { okLabel: 'Dispatch' }))) return;
    } else if (action === 'receive') {
      if (!(await confirmBox(`Confirm all items arrived at ${t.to_name}? Stock will be added to its inventory.`, { okLabel: 'Confirm receipt' }))) return;
    }
    await busy(btn, async () => {
      await post(`/api/transfers/${t.id}/${action}`, body);
      toast(`Transfer ${action}${action.endsWith('e') ? 'd' : 'ed'}`, 'success');
      await redraw(); load(); window.dispatchEvent(new Event('notifications-changed'));
    });
  }
}

function askReason() {
  return new Promise((resolve) => {
    const m = modal({ title: 'Reject transfer', size: 'sm', onClose: () => resolve(null), body: html`<form><div class="field"><label>Reason</label><textarea name="reason" required minlength="3" maxlength="500"></textarea></div><button class="btn danger" type="submit">Reject request</button></form>` });
    $('form', m.el).onsubmit = (e) => { e.preventDefault(); resolve(formData(e.target).reason.trim() || null); m.el.remove(); };
  });
}

function newRequest(done, mode = 'request') {
  const send = mode === 'send';
  let requestId = uid();
  const lines = [];
  const others = state.branches;
  const m = modal({ title: send ? 'Send stock to another unit' : 'New transfer request', size: 'lg', body: html`<form novalidate>
    <div class="form-grid">
      ${send ? html`<div class="field"><label>From</label><input type="text" value="${state.user.branch_name}" disabled></div><div class="field"><label>Send to</label><select name="to_branch_id" required><option value="">Select unit…</option>${others.filter((b) => b.id !== state.user.branch_id).map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select></div>` : isAdmin() ? html`<div class="field"><label>Destination (receives stock)</label><select name="to_branch_id" required><option value="">Select…</option>${others.map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select></div>`
        : html`<div class="field"><label>Destination</label><input type="text" value="${state.user.branch_name}" disabled></div>`}
      ${send ? '' : html`<div class="field"><label>Request stock from</label><select name="from_branch_id" required><option value="">Select branch…</option>${others.filter((b) => isAdmin() || b.id !== state.user.branch_id).map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select></div>`}
    </div><div id="lines"></div><button type="button" class="btn sm" id="addl">+ Add product</button>
    <div class="field" style="margin-top:14px"><label>Note (optional)</label><input type="text" name="note" maxlength="500" placeholder="Why is this needed?"></div>
    <div id="err"></div><button class="btn primary" type="submit">Submit request</button></form>` });
  const f = $('form', m.el);
  const addLine = () => {
    const row = document.createElement('div'); row.className = 'card'; row.style.cssText = 'padding:14px;margin-bottom:10px;background:#fcfbf8';
    row.innerHTML = '<div class="pk"></div><div class="row" style="justify-content:space-between;align-items:flex-end"><div class="field" style="margin:0;width:140px"><label>Quantity</label><input type="number" class="q" min="1" step="1" required></div><button type="button" class="btn sm danger rm">Remove</button></div>';
    $('#lines', m.el).appendChild(row);
    const line = { qty: $('.q', row), picked: null };
    line.picker = variantPicker($('.pk', row), { branchId: () => (send ? state.user.branch_id : isAdmin() ? Number(f.from_branch_id.value) || null : null), label: `Product ${lines.length + 1}`, onPick: (r) => { line.picked = r; } });
    $('.rm', row).onclick = () => { if (lines.length > 1) { lines.splice(lines.indexOf(line), 1); row.remove(); } };
    lines.push(line);
  };
  addLine(); $('#addl', m.el).onclick = addLine;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = formData(f); const err = $('#err', m.el); err.innerHTML = '';
    if (lines.some((l) => !l.picked)) return mount(err, html`<div class="alert">Choose a product for every line.</div>`);
    await busy($('button[type=submit]', f), async () => {
      try {
        const r = await post('/api/transfers', { request_id: requestId, mode, from_branch_id: d.from_branch_id ? Number(d.from_branch_id) : undefined, to_branch_id: d.to_branch_id ? Number(d.to_branch_id) : undefined, note: d.note,
          items: lines.map((l) => ({ variant_id: l.picked.variant_id, qty: Number(l.qty.value) })) });
        toast(send ? `Transfer ${r.ref} created. Dispatch it when the stock leaves.` : `Request ${r.ref} submitted`, 'success'); m.close(); done?.();
      } catch (ex) { mount(err, html`<div class="alert">${ex.message}</div>`); }
    });
  };
}
