// Notification inbox (kind tabs, unread state, mark all read), notification detail and
// notification preferences (channels and alert types; security alerts always on).
import { route, api, S, topbar, toast } from '../app.js';
import { $, $$, icon, esc, meta, emptyState, skRows } from '../kit.js';

const KINDS = [['', 'All'], ['transaction', 'Payments'], ['security', 'Security'], ['reminder', 'Reminders'], ['system', 'Updates']];
const KIND_UI = {
  transaction: ['i-wallet', 'lime', 'Payment', 'tag-lime'], security: ['i-shield', 'soft-red red', 'Security', 'tag-neg'],
  reminder: ['i-calendar', 'amber', 'Reminder', 'tag-warn'], system: ['i-info', 'blue', 'Update', 'tag-info']
};
const ui = k => KIND_UI[k] || KIND_UI.system;
const cache = () => (S.cache.notifs ??= {});
const remember = items => { const c = cache(); items.forEach(n => { c[n.id] = n; }); };
const setUnread = n => { if (S.me) S.me.unread = n; };

function rowHtml(n) {
  const [ic, tile] = ui(n.kind);
  return `<div class="txn" role="button" tabindex="0" data-go="/notifications/${esc(n.id)}" aria-label="${esc((n.read ? '' : 'Unread. ') + n.title)}">
    <span class="tile ${tile}">${icon(ic)}</span>
    <div class="txn-main"><div class="txn-name" style="${n.read ? 'font-weight:400;color:var(--text-2)' : ''}">${esc(n.title)}</div>
      <div class="faint" style="font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(n.body)}</div>
      <div class="txn-meta num" style="margin-top:2px">${meta(n.createdAt)}</div></div>
    ${n.read ? '' : '<span class="tag tag-lime">New</span>'}
  </div>`;
}
/** unread and "Mark all read" are for the selected tab (audit M20). */
function listHtml(items, unread, kind = '') {
  const label = KINDS.find(k => k[0] === kind)?.[1];
  const head = `<div class="m-sec"><h4>${unread ? `${unread} unread` : 'All read'}${kind && label ? ` · ${esc(label)}` : ''}</h4>${unread ? `<button id="readAll">Mark ${kind ? 'these' : 'all'} read</button>` : ''}</div>`;
  if (!items.length) return head + `<div style="margin-top:16px">${emptyState({ il: 'ml-no-alerts', title: 'All caught up', text: 'You have no notifications here. We will let you know when something happens.' })}</div>`;
  return head + `<div class="list">${items.map(rowHtml).join('')}</div>`;
}

route('/notifications', {
  title: 'Notifications', refreshable: true,
  async render(ctx) {
    const kind = S.flow.notifKind || '';
    const r = await api.get('/api/notifications' + (kind ? '?kind=' + kind : ''));
    remember(r.items); setUnread(r.unreadAll ?? r.unread);
    ctx.unread = r.unread;
    return `${topbar('Notifications', { right: `<button class="ib" aria-label="Notification settings" data-go="/notifications/settings">${icon('i-settings')}</button>` })}
      <div class="hscroll"><div class="segmented inline" id="kindTabs" role="tablist">${KINDS.map(([v, l]) => `<button role="tab" aria-selected="${kind === v}" class="${kind === v ? 'is-active' : ''}" data-kind="${v}">${l}</button>`).join('')}</div></div>
      <div id="notifList" aria-live="polite">${listHtml(r.items, r.unread, kind)}</div>`;
  },
  mount(ctx) {
    const host = $('#notifList', ctx.el);
    let seq = 0;
    const load = async () => {
      const my = ++seq, kind = S.flow.notifKind || '';
      host.innerHTML = `<div class="list" style="margin-top:18px">${skRows(4)}</div>`;
      try {
        const r = await api.get('/api/notifications' + (kind ? '?kind=' + kind : ''));
        if (my !== seq) return;
        remember(r.items); setUnread(r.unreadAll ?? r.unread);
        host.innerHTML = listHtml(r.items, r.unread, kind);
      } catch (e) {
        if (my !== seq) return;
        host.innerHTML = `<div style="margin-top:24px">${emptyState({ il: 'ml-error', title: "Couldn't load notifications", text: e.message, action: '<button class="btn btn-dark btn-sm" id="nRetry">Try again</button>' })}</div>`;
      }
    };
    $('#kindTabs', ctx.el).onclick = e => {
      const b = e.target.closest('[data-kind]'); if (!b || b.classList.contains('is-active')) return;
      $$('[data-kind]', ctx.el).forEach(x => { x.classList.toggle('is-active', x === b); x.setAttribute('aria-selected', x === b); });
      S.flow.notifKind = b.dataset.kind; load();
    };
    host.addEventListener('click', async e => {
      if (e.target.closest('#nRetry')) return load();
      const b = e.target.closest('#readAll'); if (!b) return;
      b.disabled = true;
      const kind = S.flow.notifKind || '';
      try { const r = await api.post('/api/notifications/read-all', kind ? { kind } : {}); Object.values(cache()).forEach(n => { if (!kind || n.kind === kind) n.read = true; }); setUnread(r.unreadAll ?? 0); toast(kind ? 'Marked as read' : 'All notifications marked as read', 'pos'); load(); }
      catch (err) { b.disabled = false; toast(err.message, 'neg'); }
    });
  }
});

route('/notifications/settings', {
  title: 'Notification settings',
  async render() {
    const p = await api.get('/api/notifications/prefs');
    const row = (key, ic, tile, t, s, { locked = false } = {}) => `<div class="setting"><span class="tile ${tile}">${icon(ic)}</span><div style="flex:1;min-width:0"><div class="t" id="lbl-${key}">${t}</div><div class="s">${s}</div></div><label class="switch lime"><input type="checkbox" data-pref="${key}" aria-labelledby="lbl-${key}"${p[key] || locked ? ' checked' : ''}${locked ? ' disabled' : ''}><span class="track"></span></label></div>`;
    return `${topbar('Notification settings')}
      <div class="m-sec" style="margin-top:4px"><h4>How we reach you</h4></div>
      <div class="group-list">
        ${row('push', 'i-bell', '', 'Push notifications', 'Alerts on this device')}
        ${row('email', 'i-mail', '', 'Email', 'Copies to your email address')}
        ${row('sms', 'i-phone', '', 'SMS', 'Text messages for payments and security')}
      </div>
      <div class="m-sec"><h4>What to tell you about</h4></div>
      <div class="group-list">
        ${row('transaction_alerts', 'i-wallet', 'lime', 'Payments', 'Money in and out, declined payments')}
        ${row('security_alerts', 'i-shield', 'soft-red red', 'Security alerts', 'Always on to protect your account', { locked: true })}
        ${row('reminders', 'i-calendar', 'amber', 'Reminders', 'Bills due and scheduled payments')}
        ${row('announcements', 'i-info', 'blue', 'Updates', 'Account and service announcements')}
        ${row('marketing', 'i-gift', 'violet', 'Offers and promotions', 'Deals from Averon and partners')}
      </div>
      <p class="field-help" style="margin:10px 4px 0">Security alerts, such as new sign-ins and password changes, are always sent by push and email and can't be turned off.</p>`;
  },
  mount(ctx) {
    $$('[data-pref]', ctx.el).forEach(inp => inp.addEventListener('change', async () => {
      const key = inp.dataset.pref, val = inp.checked;
      inp.disabled = true;
      try {
        const p = await api.put('/api/notifications/prefs', { [key]: val });
        inp.checked = !!p[key];
        toast('Saved', 'pos');
      } catch (e) { inp.checked = !val; toast(e.message, 'neg'); }
      finally { inp.disabled = false; }
    }));
  }
});

/** Where a reminder leads: by its data (schedule kind, request), or by its wording for older ones (audit L28). */
function reminderLink(n) {
  const d = n.data || {};
  if (d.link && /^\/requests(\?tab=(pay|sent|splits))?$/.test(d.link)) return [d.link, 'i-receive', 'Open Request & split'];
  if (d.requestId) return ['/requests', 'i-receive', 'Open Request & split'];
  if (d.scheduleKind === 'transfer') return ['/send/scheduled', 'i-send', 'Scheduled transfers'];
  if (d.scheduleKind === 'goal_deposit') return [d.goalId ? '/savings/' + d.goalId : '/savings', 'i-target', 'Open savings goal'];
  if (d.scheduleKind === 'bill') return ['/bills/scheduled', 'i-receipt', 'Scheduled bills'];
  const t = `${n.title} ${n.body}`.toLowerCase();
  if (/request/.test(t)) return ['/requests', 'i-receive', 'Open Request & split'];
  if (/transfer/.test(t)) return ['/send/scheduled', 'i-send', 'Scheduled transfers'];
  if (/auto-save|goal/.test(t)) return ['/savings', 'i-target', 'Open savings'];
  return ['/bills', 'i-receipt', 'Go to bills'];
}
route('/notifications/:id', {
  title: 'Notification',
  async render(ctx) {
    let n = cache()[ctx.params.id];
    if (!n) { const r = await api.get('/api/notifications'); remember(r.items); n = cache()[ctx.params.id]; }
    if (!n) return `${topbar('Notification')}<div style="margin-top:24px">${emptyState({ il: 'ml-no-results', title: 'Notification not found', text: 'It may be older than your last 200 notifications.', action: '<button class="btn btn-dark btn-sm" data-go="/notifications">All notifications</button>' })}</div>`;
    if (!n.read) {
      try { await api.post(`/api/notifications/${encodeURIComponent(n.id)}/read`); n.read = true; if (S.me?.unread) S.me.unread--; } catch { /* reading still works if marking fails */ }
    }
    const [ic, tile, label, tag] = ui(n.kind);
    const txId = n.data?.transactionId;
    return `${topbar('Notification')}
      <div class="m-card" style="text-align:center;padding:22px 16px">
        <span class="tile ${tile}" style="width:52px;height:52px;border-radius:50%;margin:0 auto">${icon(ic, 'ic ic-lg')}</span>
        <div style="font-size:17px;font-weight:500;margin-top:14px">${esc(n.title)}</div>
        <div class="row gap-8" style="justify-content:center;margin-top:8px"><span class="tag ${tag}">${label}</span><span class="txn-meta num">${meta(n.createdAt)}</span></div>
        <p class="muted" style="font-size:13px;margin-top:14px;text-align:left">${esc(n.body)}</p>
      </div>
      <div class="stack gap-8" style="margin-top:14px">
        ${txId ? `<button class="btn btn-dark btn-block" data-go="/tx/${esc(txId)}">${icon('i-receipt', 'ic ic-sm')}View transaction</button>` : ''}
        ${n.kind === 'security' ? `<button class="btn btn-dark btn-block" data-go="/security">${icon('i-shield', 'ic ic-sm')}Review security settings</button><button class="btn btn-ghost btn-block" data-go="/support/new?category=unauthorized">This wasn't me</button>` : ''}
        ${n.kind === 'reminder' ? (() => { const [to, ic, label] = reminderLink(n); return `<button class="btn btn-dark btn-block" data-go="${esc(to)}">${icon(ic, 'ic ic-sm')}${esc(label)}</button>`; })() : ''}
      </div>`;
  }
});
