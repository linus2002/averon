// Accounts: list, account details (balances, holds, status, nickname, closure request) and
// monthly statements with CSV / printable (PDF) download.
import { route, api, topbar, sheet, dialog, authorize, toast } from '../app.js';
import { $, icon, esc, peso, balHtml, amtText, tparts, emptyState, copy } from '../kit.js';
import { apiBase, isNative } from '../server.js';

const TYPE = { checking: ['Checking', 'tag-info', 'i-bank', 'blue'], savings: ['Savings', 'tag-lime', 'i-target', 'lime'], goal: ['Goal', 'tag-lime', 'i-target', 'lime'] };
const STATUS = { active: ['Active', 'tag-pos'], frozen: ['Frozen', 'tag-neg'], restricted: ['Restricted', 'tag-warn'], closing: ['Closing', 'tag-warn'], closed: ['Closed', 'tag-neu'] };
const typeOf = a => TYPE[a.type] || TYPE.checking;
const masked = n => '•••• ' + String(n || '').slice(-4);
const spaced = n => String(n || '').replace(/^(\d{4})(\d{4})(\d+)$/, '$1 $2 $3');
const longDate = t => new Date(t).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
const kv = (label, value) => `<div class="row" style="justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid var(--line);font-size:12.5px"><span class="faint">${label}</span><span style="text-align:right">${value}</span></div>`;
const kvLast = (label, value) => `<div class="row" style="justify-content:space-between;gap:12px;padding:11px 0;font-size:12.5px"><span class="faint">${label}</span><span style="text-align:right">${value}</span></div>`;
const navRow = (to, ic, tile, t, s) => `<button class="setting" data-go="${to}" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile ${tile}">${icon(ic)}</span><div style="flex:1;min-width:0"><div class="t">${t}</div>${s ? `<div class="s">${s}</div>` : ''}</div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`;

// ----- list -------------------------------------------------------------------------------------
route('/accounts', {
  title: 'Accounts', refreshable: true,
  async render() {
    const accounts = await api.get('/api/accounts');
    if (!accounts.length) return `${topbar('Accounts')}${emptyState({ il: 'ml-no-activity', title: 'No accounts yet', text: 'Your accounts will show here once they are open.' })}`;
    const cur = accounts.reduce((s, a) => s + a.currentMinor, 0);
    const avail = accounts.reduce((s, a) => s + a.availableMinor, 0);
    const held = accounts.reduce((s, a) => s + a.heldMinor, 0);
    return `${topbar('Accounts', { right: `<button class="ib" aria-label="Transaction limits" data-go="/limits">${icon('i-sliders')}</button>` })}
      <div class="m-card">
        <div class="card-label">Total balance across ${accounts.length} account${accounts.length > 1 ? 's' : ''}</div>
        <div class="bal num" style="margin-top:6px">${balHtml(cur)}</div>
        <div class="faint num" style="font-size:11px;margin-top:6px">Available ${peso(avail)}${held ? ` · ${peso(held)} on hold` : ''} · includes goals and time deposits</div>
      </div>
      <div class="m-sec"><h4>Your accounts</h4></div>
      <div class="list">${accounts.map(a => {
        const [tl, tc, ic, tile] = typeOf(a);
        const st = STATUS[a.status] || STATUS.active;
        return `<div class="m-card" role="button" tabindex="0" data-go="/accounts/${esc(a.id)}" style="cursor:pointer;padding:14px">
          <div class="row gap-10"><span class="tile ${tile}">${icon(ic)}</span>
            <div style="flex:1;min-width:0"><div class="row gap-6"><span class="txn-name">${esc(a.nickname)}</span>${a.primary ? '<span class="tag tag-neu no-dot">Main</span>' : ''}</div>
              <div class="txn-meta num" style="margin-top:2px">${masked(a.number)}<i></i>${tl}</div></div>
            ${a.status !== 'active' ? `<span class="tag ${st[1]}">${st[0]}</span>` : `<span class="tag ${tc}">${tl}</span>`}
          </div>
          <div class="row" style="margin-top:12px;align-items:flex-end">
            <div><div class="card-label">Available</div><div class="num" style="font-size:19px;font-weight:500;letter-spacing:-.01em">${peso(a.availableMinor)}</div></div>
            ${a.heldMinor ? `<div class="ml-auto" style="text-align:right"><div class="card-label">On hold</div><div class="num" style="font-size:13px;color:var(--amber-500)">${peso(a.heldMinor)}</div></div>` : `${icon('i-chev-right', 'ic ic-sm faint ml-auto')}`}
          </div>
        </div>`;
      }).join('')}</div>
      <div class="m-sec"><h4>More</h4></div>
      <div class="group-list">
        ${navRow('/activity', 'i-chart', '', 'All transactions', 'Search and filter your history')}
        ${navRow('/limits', 'i-sliders', '', 'Transaction limits', 'Daily limits per channel')}
      </div>`;
  }
});

// ----- detail -----------------------------------------------------------------------------------
route('/accounts/:id', {
  title: 'Account details', refreshable: true,
  async render(ctx) {
    const a = await api.get('/api/accounts/' + encodeURIComponent(ctx.params.id));
    ctx.acc = a;
    const [tl, , ic, tile] = typeOf(a);
    const st = STATUS[a.status] || STATUS.active;
    const interest = a.type === 'savings' || a.type === 'goal';
    const statusAlert = {
      frozen: ['neg', 'i-lock', 'This account is frozen', 'Outgoing and incoming payments are blocked. Contact support to unfreeze it.'],
      restricted: ['warn', 'i-alert', 'Outgoing payments are restricted', 'You can still receive money. Contact support for details.'],
      closing: ['warn', 'i-alert', 'This account is being closed', 'Our team is processing your closure request.'],
      closed: ['neg', 'i-x', 'This account is closed', 'It can no longer send or receive money.']
    }[a.status];
    // Goals and time deposits are closed from their own screens (the account closure request
    // refuses them), so this screen points there instead (audit M11).
    const canClose = a.status === 'active' && !a.closureRequested && a.type !== 'goal';
    const closeElsewhere = a.type === 'goal' && a.status !== 'closed'
      ? (a.timeDepositId ? ['/deposits/' + a.timeDepositId, 'Close it from Time deposits: open the deposit and choose Close early.', 'Open time deposit']
        : ['/savings' + (a.goalId ? '/' + a.goalId : ''), 'Close it from Savings: open the goal and choose Close goal. The money goes back to your main account.', 'Open goal'])
      : null;
    return `${topbar('Account details', { right: `<button class="ib" aria-label="Edit nickname" id="editNick">${icon('i-edit')}</button>` })}
      <div class="m-card">
        <div class="row gap-10"><span class="tile ${tile}">${icon(ic)}</span><div style="min-width:0;flex:1"><div style="font-size:14px;font-weight:500" id="nickText">${esc(a.nickname)}</div><div class="faint num" style="font-size:11px">${tl}${a.primary ? ' · Main account' : ''} · ${masked(a.number)}</div></div><span class="tag ${st[1]}">${st[0]}</span></div>
        <div class="card-label" style="margin-top:16px">Available balance</div>
        <div class="bal num" style="margin-top:4px">${balHtml(a.availableMinor)}</div>
        <div class="grid grid-2" style="gap:8px;margin-top:14px">
          <div class="mini" style="padding:10px 12px"><div><div class="lb">Current balance</div><div class="num" style="font-size:14px;font-weight:500">${peso(a.currentMinor)}</div></div></div>
          <div class="mini" style="padding:10px 12px"><div><div class="lb">On hold</div><div class="num" style="font-size:14px;font-weight:500${a.heldMinor ? ';color:var(--amber-500)' : ''}">${peso(a.heldMinor)}</div></div></div>
        </div>
        ${a.heldMinor ? `<p class="faint" style="font-size:11.5px;margin-top:10px">Available is your current balance minus ${peso(a.heldMinor)} held for pending payments. Held money is released or sent once those payments finish.</p>` : ''}
      </div>
      ${statusAlert ? `<div class="alert ${statusAlert[0]}" style="margin-top:10px">${icon(statusAlert[1])}<div><div class="alert-title">${statusAlert[2]}</div>${esc(a.statusMessage || statusAlert[3])}</div></div>` : ''}
      ${a.closureRequested && a.status !== 'closing' ? `<div class="alert warn" style="margin-top:10px">${icon('i-alert')}<div><div class="alert-title">Closure requested</div>Our team will contact you to finish closing this account.</div></div>` : ''}
      <div class="m-card" style="margin-top:10px;padding:4px 16px">
        ${kv('Account number', `<span class="row gap-6"><span class="num">${esc(spaced(a.number))}</span><button class="ib ib-xs ib-plain" id="copyNo" aria-label="Copy account number">${icon('i-copy')}</button></span>`)}
        ${kv('Account type', `${tl}${a.primary ? ' · main' : ''}`)}
        ${kv('Currency', esc(a.currency || 'PHP'))}
        ${interest ? kv('Interest rate', `<span class="num">${(a.interestRateBps / 100).toFixed(2)}% a year</span><div class="faint" style="font-size:11px">20% final tax on interest</div>`) : ''}
        ${kvLast('Opened', `<span class="num">${longDate(a.openedAt)}</span>`)}
      </div>
      <div class="m-sec"><h4>Manage</h4></div>
      <div class="group-list">
        ${navRow('/activity?account=' + a.id, 'i-chart', '', 'Transactions', 'History for this account')}
        ${navRow(`/accounts/${a.id}/statements`, 'i-receipt', '', 'Statements', 'Monthly statements, CSV and PDF')}
        ${interest ? navRow('/savings/interest/' + a.id, 'i-trend-up', 'lime', 'Interest breakdown', 'Daily interest and tax withheld') : ''}
        ${navRow('/limits', 'i-sliders', '', 'Transaction limits', 'Daily limits per channel')}
      </div>
      ${canClose ? '<button class="btn btn-danger btn-block" id="closeAcc" style="margin-top:18px">Close this account</button>' : ''}
      ${closeElsewhere ? `<div class="alert info" style="margin-top:18px">${icon('i-info')}<div style="flex:1">${esc(closeElsewhere[1])}</div><button class="btn btn-dark btn-xs" data-go="${esc(closeElsewhere[0])}">${esc(closeElsewhere[2])}</button></div>` : ''}`;
  },
  mount(ctx) {
    const a = ctx.acc;
    $('#copyNo', ctx.el).onclick = () => copy(a.number, 'Account number copied');
    $('#editNick', ctx.el).onclick = () => {
      const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Rename account</div>
        <form id="nickForm" class="stack gap-12" novalidate>
          <label class="field" id="nickField"><span class="field-label">Nickname</span><input class="input" name="nickname" maxlength="30" value="${esc(a.nickname)}" autocomplete="off" required><span class="field-help">Up to 30 characters. Only you see this name.</span></label>
          <button class="btn btn-green btn-block">Save nickname</button>
          <button type="button" class="btn btn-ghost btn-block" id="nickCancel">Cancel</button>
        </form>`);
      const f = $('#nickForm', s.el), inp = f.nickname, fld = $('#nickField', s.el), help = $('.field-help', fld);
      setTimeout(() => inp.focus(), 300);
      $('#nickCancel', s.el).onclick = () => s.close();
      f.onsubmit = async e => {
        e.preventDefault();
        const n = inp.value.trim();
        if (!n) { fld.classList.add('is-error'); help.textContent = 'Enter a nickname.'; return; }
        const btn = $('button.btn-green', f); btn.disabled = true;
        try { await api.patch('/api/accounts/' + a.id, { nickname: n }); s.close(); toast('Nickname updated', 'pos'); ctx.refresh(); }
        catch (err) { btn.disabled = false; fld.classList.add('is-error'); help.textContent = err.message; }
      };
    };
    const c = $('#closeAcc', ctx.el);
    if (c) c.onclick = async () => {
      if (!await dialog({ icon: 'i-alert', title: 'Close this account?', text: `Before we can close ${a.nickname}: pending payments must finish, and ${a.primary ? 'your other accounts must be empty. ' : ''}any remaining balance is sent to an account you choose with our team. You can't undo a closure once it's done.`, confirm: 'Continue', confirmCls: 'btn-danger' })) return;
      const reasons = ['I no longer need it', 'I opened another account', 'Fees or features', 'Moving to another bank', 'Other'];
      const s = sheet(`<div style="font-size:16px;font-weight:500">Why are you closing it?</div><div class="faint" style="font-size:12px;margin:4px 0 14px">This helps us improve. It is optional.</div>
        <div class="stack gap-12" id="reasons">${reasons.map((r, i) => `<label class="radio"><input type="radio" name="reason" value="${esc(r)}"${i === 0 ? ' checked' : ''}>${esc(r)}</label>`).join('')}</div>
        <button class="btn btn-danger btn-block" id="reqClose" style="margin-top:18px">Request closure</button>
        <button class="btn btn-ghost btn-block" id="reqCancel">Cancel</button>`);
      $('#reqCancel', s.el).onclick = () => s.close();
      $('#reqClose', s.el).onclick = async () => {
        const reason = $('input[name="reason"]:checked', s.el)?.value || '';
        try {
          const r = await authorize({ title: 'Confirm closure request', subtitle: 'Enter your 6-digit banking PIN', processing: 'Sending your request' },
            auth => api.post(`/api/accounts/${a.id}/close-request`, { reason, ...auth }));
          if (!r) return;
          toast(`Closure requested. Reference ${r.reference}`, 'pos');
          ctx.refresh();
        } catch (e) { toast(e.message, 'neg'); }
      };
    };
  }
});

// ----- statements -------------------------------------------------------------------------------
route('/accounts/:id/statements', {
  title: 'Statements',
  async render(ctx) {
    const id = encodeURIComponent(ctx.params.id);
    const [a, months] = await Promise.all([api.get('/api/accounts/' + id), api.get(`/api/accounts/${id}/statements`)]);
    const head = `${topbar('Statements')}<div class="faint" style="font-size:12px;text-align:center;margin-top:-8px">${esc(a.nickname)} · <span class="num">${masked(a.number)}</span></div>`;
    if (!months.length) return head + `<div style="margin-top:24px">${emptyState({ il: 'ml-no-activity', title: 'No statements yet', text: 'Your first statement appears at the start of the month after you open the account.' })}</div>`;
    return `${head}
      <div class="m-sec"><h4>Monthly statements</h4></div>
      <div class="group-list">${months.map(m => `<button class="setting" data-go="/accounts/${esc(a.id)}/statements/${esc(m.year)}/${esc(m.month)}" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile">${icon('i-receipt')}</span><div style="flex:1"><div class="t">${esc(m.label)}</div><div class="s">${m.current ? 'Current month · so far' : 'Full month'}</div></div>${m.current ? '<span class="tag tag-warn">In progress</span>' : ''}${icon('i-chev-right', 'ic ic-sm faint')}</button>`).join('')}</div>
      <p class="faint" style="font-size:11px;margin-top:12px;text-align:center">Statements cover the last 12 months.</p>`;
  }
});

route('/accounts/:id/statements/:y/:m', {
  title: 'Statement',
  async render(ctx) {
    const { id, y, m } = ctx.params;
    const st = await api.get(`/api/accounts/${encodeURIComponent(id)}/statements/${+y}/${+m}`);
    ctx.st = st;
    const label = new Date(+y, +m, 1).toLocaleDateString('en-PH', { month: 'long', year: 'numeric' });
    const sum = (lb, v, cls = '') => `<div class="mini" style="padding:10px 12px"><div><div class="lb">${lb}</div><div class="num ${cls}" style="font-size:14px;font-weight:500">${v}</div></div></div>`;
    const items = st.items.slice().reverse();
    return `${topbar(label)}
      <div class="m-card">
        <div class="row"><span class="card-label">${esc(st.account.nickname)} · <span class="num">${masked(st.account.number)}</span></span></div>
        <div class="card-label" style="margin-top:12px">Closing balance</div>
        <div class="bal num" style="margin-top:4px">${balHtml(st.closingMinor)}</div>
        <div class="grid grid-2" style="gap:8px;margin-top:14px">
          ${sum('Opening balance', peso(st.openingMinor))}
          ${sum('Transactions', String(st.items.length))}
          ${sum('Money in', `<span style="color:var(--green-400)">+${peso(st.creditsMinor)}</span>`)}
          ${sum('Money out', `<span style="color:var(--red-400)">-${peso(st.debitsMinor)}</span>`)}
        </div>
      </div>
      <div class="grid grid-2" style="gap:8px;margin-top:10px">
        <button class="btn btn-dark" id="dlCsv">${icon('i-download', 'ic ic-sm')}CSV</button>
        <button class="btn btn-dark" id="dlPdf">${icon('i-download', 'ic ic-sm')}PDF</button>
      </div>
      <p class="faint" style="font-size:11px;margin-top:8px;text-align:center">PDF opens a printable statement. Choose Save as PDF in the print dialog.</p>
      <div class="m-sec"><h4>Transactions</h4></div>
      ${items.length ? `<div class="list">${items.map(i => {
        const [t, d] = tparts(i.date);
        const pos = i.amountMinor > 0;
        const desc = String(i.description || '').replace(/^./, c => c.toUpperCase());
        return `<div class="txn" style="cursor:default"><span class="tile ${pos ? 'soft-green green' : 'soft-red red'}">${icon(pos ? 'i-arrow-down-left' : 'i-arrow-up-right')}</span><div class="txn-main"><div class="txn-name">${esc(desc)}</div><div class="txn-meta num">${t}<i></i>${d}${i.reference ? `<i></i>${esc(i.reference)}` : ''}</div></div><div class="txn-end"><div class="amt ${pos ? 'pos' : 'neg'} num">${amtText(i.amountMinor)}</div><div class="txn-meta num">Bal ${peso(i.balanceMinor)}</div></div></div>`;
      }).join('')}</div>` : emptyState({ il: 'ml-no-activity', title: 'No transactions this month', text: 'Your balance did not change during this period.' })}`;
  },
  mount(ctx) {
    const { id, y, m } = ctx.params;
    const dl = async (format, btn) => {
      // Open the tab synchronously (inside the click) so popup blockers allow it, then point it at the one-time URL.
      // In the Android app the one-time URL is on the bank's server and opens in the phone's browser.
      const native = isNative();
      const w = format === 'html' && !native ? window.open('', '_blank') : null;
      btn.disabled = true;
      try {
        const { url: path } = await api.post(`/api/accounts/${encodeURIComponent(id)}/statements/${+y}/${+m}/download`, { format });
        const url = apiBase() + path;
        if (native) window.open(url, '_blank');
        else if (format === 'html') { if (w) w.location.href = url; else window.open(url, '_blank'); }
        else { const a = document.createElement('a'); a.href = url; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); }
        toast(format === 'csv' ? 'Statement downloaded' : 'Statement opened', 'pos');
      } catch (e) { if (w) w.close(); toast(e.message, 'neg'); }
      finally { btn.disabled = false; }
    };
    $('#dlCsv', ctx.el).onclick = e => dl('csv', e.currentTarget);
    $('#dlPdf', ctx.el).onclick = e => dl('html', e.currentTarget);
  }
});

