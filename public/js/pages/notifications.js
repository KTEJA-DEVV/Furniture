import { html, mount, $, $$, get, post, ago, isAdmin } from '../lib.js';

const KIND = {
  low_stock: ['warn', '!'], out_of_stock: ['neg', '×'], stock_received: ['pos', '+'], transfer_request: ['neu', '⇄'], transfer_approved: ['pos', '✓'], transfer_rejected: ['neg', '×'],
  transfer_dispatched: ['neu', '→'], transfer_received: ['pos', '✓'], pending_receipt: ['warn', '…'], unusual_adjustment: ['neg', '!'], daily_report: ['neu', '≡'],
};

export async function render(view) {
  mount(view, html`<div class="page-head"><div><h1>Notifications</h1><div class="sub">${isAdmin() ? 'Alerts from all branches.' : 'Alerts for your branch.'}</div></div>
    <div class="row"><button class="chip" id="unread-only">Unread only</button><button class="btn" id="all-read">Mark all as read</button></div></div>
    <div class="card" style="padding:0"><div id="list"></div></div>`);
  let unreadOnly = false;
  async function load() {
    const r = await get(`/api/notifications${unreadOnly ? '?unread=1' : ''}`);
    mount($('#list'), r.items.length ? html`${r.items.map((n) => {
      const [cls, sym] = KIND[n.type] || ['neu', 'i'];
      return html`<div class="notif ${n.is_read ? '' : 'unread'}" data-id="${n.id}" data-link="${n.link || ''}"><span class="ico ${cls === 'warn' ? 'neg' : cls}" style="${cls === 'warn' ? 'background:var(--warn-bg);color:var(--warn)' : ''}">${sym}</span>
        <div style="flex:1"><b>${n.title}</b>${n.body ? html`<div class="muted">${n.body}</div>` : ''}<div class="small muted">${isAdmin() && n.branch_name ? `${n.branch_name} · ` : ''}${ago(n.created_at)}</div></div>${n.is_read ? '' : html`<span class="pill info">New</span>`}</div>`;
    })}` : html`<div class="empty">You are all caught up.</div>`);
    $$('.notif', view).forEach((el) => {
      el.onclick = async () => {
        await post('/api/notifications/read', { ids: [Number(el.dataset.id)] });
        window.dispatchEvent(new Event('notifications-changed'));
        if (el.dataset.link) location.hash = el.dataset.link; else load();
      };
    });
  }
  $('#all-read').onclick = async () => { await post('/api/notifications/read', { all: true }); window.dispatchEvent(new Event('notifications-changed')); load(); };
  $('#unread-only').onclick = (e) => { unreadOnly = !unreadOnly; e.currentTarget.classList.toggle('on', unreadOnly); load(); };
  await load();
  return { refresh: load };
}
