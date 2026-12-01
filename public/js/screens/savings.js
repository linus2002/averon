// Savings (overview, goals, add / withdraw, auto-save, interest breakdown) and spending
// insights (month bars, category donut, merchants) with monthly budgets.
import { route, api, go, topbar, sheet, dialog, authorize, toast } from '../app.js';
import { $, $$, icon, esc, peso, balHtml, amtText, compact, txRow, keypad, monthBars, donut, COLOR_VAR, emptyState } from '../kit.js';
import { newKey } from '../api.js';
import { showResult } from './tx.js';
import { depositCard } from './deposits.js';

// ----- helpers ----------------------------------------------------------------------------
const parseMoney = s => {
  const v = String(s ?? '').replace(/[,\s₱]/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) return null;
  const [w, f = ''] = v.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
};
const decStr = minor => (minor / 100).toFixed(2);
const rate = bps => `${(bps / 100).toFixed(2)}% a year`;
const ymdToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtDay = s => new Date(s + 'T00:00:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
const fmtShort = s => new Date(s + 'T00:00:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
const monthName = (y, m, opts = { month: 'long' }) => new Date(y, m, 1).toLocaleString('en-US', opts);
const GOAL_ICONS = [['i-target', 'Target'], ['i-gift', 'Gift'], ['i-home', 'Home'], ['i-globe', 'Travel'], ['i-card', 'Gadget'], ['i-wallet', 'Wallet'], ['i-shield', 'Emergency'], ['i-phone', 'Phone']];
const FREQ = { weekly: 'every week', monthly: 'every month' };

/** Shows an error under a kit field (label.field.is-error + .field-help); msg '' clears it. */
function fieldMsg(fieldEl, msg) {
  if (!fieldEl) return;
  const help = $('.field-help', fieldEl);
  if (help && help.dataset.orig === undefined) help.dataset.orig = help.textContent;
  fieldEl.classList.toggle('is-error', !!msg);
  if (help) { help.textContent = msg || help.dataset.orig; help.hidden = !help.textContent; }
}

function goalCard(g, { link = true } = {}) {
  // "Reached" follows the money against the current target (a raised target un-reaches it, L17).
  const done = g.savedMinor >= g.targetMinor;
  return `<div class="m-card"${link ? ` role="button" tabindex="0" data-go="/savings/${esc(g.id)}" aria-label="${esc(g.name)}, ${esc(g.progressPct)}% saved" style="cursor:pointer"` : ''}>
    <div class="row gap-10"><span class="tile lime">${icon(g.icon || 'i-target')}</span><div style="min-width:0"><div style="font-size:13px;font-weight:500">${esc(g.name)}</div><div class="faint" style="font-size:11px">Savings goal${g.targetDate ? ` · ${fmtShort(g.targetDate)}` : ''}</div></div>
      <span class="tag ${done ? 'tag-pos' : 'tag-lime'} ml-auto">${done ? 'Reached' : g.progressPct + '%'}</span></div>
    <div class="num" style="font-size:22px;font-weight:500;margin-top:12px">${peso(g.savedMinor)} <span class="faint" style="font-size:13px;font-weight:400">of ${peso(g.targetMinor, 0)}</span></div>
    <div class="progress striped" style="margin-top:10px" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${esc(g.progressPct)}" aria-label="${esc(g.name)} saved"><i style="width:${esc(g.progressPct)}%"></i></div>
  </div>`;
}

function etaText(g) {
  const left = g.targetMinor - g.savedMinor;
  if (left <= 0) return 'You reached your target. Nice work.';
  if (g.targetDate) {
    const days = Math.ceil((new Date(g.targetDate + 'T00:00:00') - Date.now()) / 864e5);
    if (days < 0) return `The target date passed. ${peso(left)} to go.`;
    const months = Math.max(1, days / 30.44);
    return `${days} ${days === 1 ? 'day' : 'days'} left. Save about ${peso(Math.ceil(left / months / 100) * 100, 0)} a month to reach it by ${fmtDay(g.targetDate)}.`;
  }
  if (g.auto) {
    const n = Math.ceil(left / g.auto.amountMinor);
    const when = new Date(Date.now() + n * (g.auto.frequency === 'weekly' ? 7 : 30.44) * 864e5);
    return `At ${peso(g.auto.amountMinor, 0)} ${FREQ[g.auto.frequency] || ''}, you reach it around ${when.toLocaleDateString('en-PH', { month: 'short', year: 'numeric' })}.`;
  }
  return `${peso(left)} to go. Turn on auto-save to get there steadily.`;
}

// ----- /savings ------------------------------------------------------------------------------
route('/savings', {
  title: 'Savings', refreshable: true,
  async render() {
    const [s, td] = await Promise.all([api.get('/api/savings'), api.get('/api/deposits').catch(() => null)]);
    const sa = s.savingsAccount;
    const tds = td ? td.deposits.filter(d => d.status === 'active') : [];
    // Only claim a rate when the time-deposit products actually loaded (audit L31).
    const best = td?.products?.terms?.length ? Math.max(...td.products.terms.map(t => t.rateBps)) : 0;
    const locked = tds.reduce((sum, d) => sum + d.principalMinor, 0) || s.lockedMinor || 0;
    return `${topbar('Savings', { right: `<button class="ib" aria-label="New goal" data-go="/savings/new">${icon('i-plus')}</button>` })}
      <div class="m-card">
        <div class="row"><span class="card-label">Total saved</span><span class="tag tag-lime ml-auto">${rate(s.rateBps)}</span></div>
        <div class="bal num" style="margin-top:6px">${balHtml(s.totalMinor)}</div>
        <div class="delta up" style="margin-top:8px">${icon('i-trend-up')}+${peso(s.interest.netMinor)} <span class="muted">interest earned after tax</span></div>
        ${locked ? `<div class="faint num" style="font-size:11px;margin-top:6px">Savings account and goals. Plus ${peso(locked)} locked in time deposits at their own rates.</div>` : ''}
      </div>
      <div class="m-sec"><h4>Interest earned</h4>${sa ? `<button data-go="/savings/interest/${esc(sa.id)}">Daily details</button>` : ''}</div>
      <div class="group-list">
        <div class="setting"><span class="tile lime">${icon('i-trend-up')}</span><div style="flex:1"><div class="t">Gross interest</div><div class="s">${rate(s.rateBps)}, credited daily</div></div><span class="amt num">${peso(s.interest.grossMinor)}</span></div>
        <div class="setting"><span class="tile amber">${icon('i-receipt')}</span><div style="flex:1"><div class="t">Withholding tax</div><div class="s">${(s.taxBps / 100).toFixed(0)}% final tax on interest</div></div><span class="amt neg num">-${peso(s.interest.taxMinor)}</span></div>
        <div class="setting"><span class="tile soft-green green">${icon('i-check')}</span><div style="flex:1"><div class="t">Net interest</div><div class="s">Added to your balances</div></div><span class="amt pos num">+${peso(s.interest.netMinor)}</span></div>
      </div>
      ${sa ? `<div class="m-sec"><h4>Savings account</h4></div>
      <div class="txn" role="button" tabindex="0" data-go="/accounts/${esc(sa.id)}"><span class="tile lime">${icon('i-wallet')}</span><div class="txn-main"><div class="txn-name">${esc(sa.nickname)}</div><div class="txn-meta num">•••• ${esc(String(sa.number).slice(-4))}<i></i>${rate(sa.interestRateBps)}</div></div><div class="txn-end"><div class="amt num">${peso(sa.currentMinor)}</div><div class="txn-meta">Balance</div></div></div>` : ''}
      <div class="m-sec"><h4>Time deposits</h4><button data-go="/deposits">${tds.length ? 'See all' : 'Rates'}</button></div>
      ${tds.length ? `<div class="stack gap-8">${tds.map(depositCard).join('')}</div>` : `<button class="setting" data-go="/deposits/new" style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile amber">${icon('i-lock')}</span><div style="flex:1"><div class="t">Open a time deposit</div><div class="s">${best ? `Earn up to ${(best / 100).toFixed(2)}% a year for 1 to 12 months` : 'Higher interest for a fixed term'}</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`}
      <div class="m-sec"><h4>Goals</h4>${s.goals.length ? '<button data-go="/savings/new">New goal</button>' : ''}</div>
      ${s.goals.length ? `<div class="stack gap-8">${s.goals.map(g => goalCard(g)).join('')}</div>
        <button class="btn btn-lime btn-block btn-lg" style="margin-top:14px" data-go="/savings/new">${icon('i-plus-circle', 'ic ic-sm')}New goal</button>`
        : emptyState({ il: 'ml-empty-portfolio', title: 'No goals yet', text: 'Set a target and watch your money grow with daily interest.', action: '<button class="btn btn-lime btn-sm" data-go="/savings/new">Create a goal</button>' })}`;
  }
});

// ----- goal form (new + edit) -------------------------------------------------------------------
function goalFormHtml(g = null) {
  const edit = !!g;
  return `<form id="goalForm" class="stack gap-12" novalidate>
    <label class="field" data-f="name"><span class="field-label">Goal name</span><div class="input-wrap">${icon('i-edit')}<input class="input" name="name" maxlength="40" placeholder="New laptop" autocomplete="off" value="${esc(g?.name || '')}"></div><span class="field-help" hidden></span></label>
    <label class="field" data-f="target"><span class="field-label">Target amount</span><div class="input-wrap">${icon('i-target')}<input class="input has-suffix num" name="target" inputmode="decimal" placeholder="0.00" autocomplete="off" value="${g ? decStr(g.targetMinor) : ''}"><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div><span class="field-help">At least ₱100</span></label>
    <label class="field" data-f="date"><span class="field-label">Target date (optional)</span><div class="input-wrap">${icon('i-calendar')}<input class="input" type="date" name="targetDate" min="${ymdToday()}" value="${esc(g?.targetDate || '')}"></div><span class="field-help">We suggest how much to save each month</span></label>
    ${edit ? '' : `<div class="field"><span class="field-label" id="iconLbl">Icon</span><div class="row gap-6 wrap" role="radiogroup" aria-labelledby="iconLbl">${GOAL_ICONS.map(([ic, name], i) => `<button type="button" class="chip${i === 0 ? ' is-selected' : ''}" data-icon="${ic}" role="radio" aria-checked="${i === 0}" aria-label="${name}">${icon(ic, 'ic ic-sm')}</button>`).join('')}</div></div>`}
    <button class="btn btn-lime btn-block btn-lg" style="margin-top:8px" data-submit>${edit ? 'Save changes' : 'Create goal'}</button>
  </form>`;
}
function bindGoalForm(el, { goal = null, submit }) {
  const f = $('#goalForm', el);
  let ic = 'i-target';
  $$('[data-icon]', f).forEach(b => b.onclick = () => {
    ic = b.dataset.icon;
    $$('[data-icon]', f).forEach(x => { x.classList.toggle('is-selected', x === b); x.setAttribute('aria-checked', x === b); });
  });
  const F = k => $(`[data-f="${k}"]`, f);
  $$('input', f).forEach(i => i.addEventListener('input', () => fieldMsg(i.closest('.field'), '')));
  f.onsubmit = async e => {
    e.preventDefault();
    const name = f.elements.name.value.trim(), target = parseMoney(f.elements.target.value), date = f.elements.targetDate.value;
    let bad = false;
    if (!name) { fieldMsg(F('name'), 'Give your goal a name.'); bad = true; }
    if (!target || target < 10000) { fieldMsg(F('target'), 'Set a target of at least ₱100.'); bad = true; }
    if (date && date < ymdToday() && date !== goal?.targetDate) { fieldMsg(F('date'), 'Choose a date from today onward.'); bad = true; }
    if (bad) return;
    const btn = $('[data-submit]', f), label = btn.textContent;
    btn.disabled = true; btn.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>Saving';
    try { await submit({ name, target: decStr(target), targetDate: date, icon: ic }); }
    catch (err) {
      btn.disabled = false; btn.textContent = label;
      const map = { name: 'name', target: 'target', date: 'date' };
      if (map[err.code]) fieldMsg(F(map[err.code]), err.message); else toast(err.message, 'neg');
    }
  };
}

route('/savings/new', {
  title: 'New goal',
  render: () => `${topbar('New goal')}
    <div class="stack" style="align-items:center;text-align:center;margin:4px 0 18px"><span class="tile lime" style="width:52px;height:52px;border-radius:50%">${icon('i-target', 'ic ic-lg')}</span><div class="faint" style="font-size:12px;margin-top:10px;max-width:260px">Each goal gets its own account that earns daily interest.</div></div>
    ${goalFormHtml()}`,
  mount(ctx) {
    bindGoalForm(ctx.el, {
      submit: async v => {
        const g = await api.post('/api/savings/goals', { name: v.name, target: v.target, targetDate: v.targetDate || null, icon: v.icon });
        toast('Goal created', 'pos');
        go(`/savings/${g.id}`, { replace: true });
      }
    });
  }
});

// ----- /savings/interest/:accountId ---------------------------------------------------------------
route('/savings/interest/:accountId', {
  title: 'Interest',
  async render(ctx) {
    const id = encodeURIComponent(ctx.params.accountId);
    const [acc, recs] = await Promise.all([api.get(`/api/accounts/${id}`), api.get(`/api/accounts/${id}/interest`)]);
    const sum = k => recs.reduce((s, r) => s + r[k], 0);
    const gross = sum('grossMinor'), tax = sum('taxMinor'), net = sum('netMinor');
    return `${topbar('Interest')}
      <div class="m-card">
        <div class="row"><span class="card-label">Net interest · ${esc(acc.nickname)}</span><span class="tag tag-lime ml-auto">${rate(acc.interestRateBps)}</span></div>
        <div class="bal num" style="margin-top:6px">${balHtml(net)}</div>
        <div class="faint" style="font-size:11px;margin-top:6px">${recs.length ? `Last ${recs.length} ${recs.length === 1 ? 'day' : 'days'} · after 20% withholding tax` : 'Credited daily, after 20% withholding tax'}</div>
      </div>
      <div class="grid grid-2" style="gap:8px;margin-top:8px">
        <div class="mini"><span class="sq">${icon('i-trend-up')}</span><div><div class="lb">Gross interest</div><div class="v num">${peso(gross)}</div></div></div>
        <div class="mini"><span class="sq">${icon('i-receipt')}</span><div><div class="lb">Tax withheld</div><div class="v num">${peso(tax)}</div></div></div>
      </div>
      <div class="m-sec"><h4>Daily interest</h4></div>
      ${recs.length ? `<div class="list">${recs.map(r => `<div class="txn" style="cursor:default"><span class="tile lime">${icon('i-trend-up')}</span><div class="txn-main"><div class="txn-name">${fmtDay(r.periodDate)}</div><div class="txn-meta num">Balance ${peso(r.balanceMinor)}<i></i>${(r.rateBps / 100).toFixed(2)}%</div></div><div class="txn-end"><div class="amt ${r.netMinor > 0 ? 'pos' : ''} num">${amtText(r.netMinor)}</div><div class="txn-meta num">Gross ${peso(r.grossMinor)} · tax ${peso(r.taxMinor)}</div></div></div>`).join('')}</div>`
        : emptyState({ il: 'ml-no-activity', title: 'No interest yet', text: 'Interest is calculated every day on your end-of-day balance and credited the same day.' })}`;
  }
});

// ----- /savings/:id goal detail ----------------------------------------------------------------
route('/savings/:id', {
  title: 'Savings goal', refreshable: true,
  async render(ctx) {
    const g = await api.get(`/api/savings/goals/${encodeURIComponent(ctx.params.id)}`);
    ctx.goal = g;
    const reached = g.savedMinor >= g.targetMinor;
    return `${topbar(g.name, { right: `<button class="ib" aria-label="Edit goal" data-go="/savings/${esc(g.id)}/edit">${icon('i-edit')}</button>` })}
      ${goalCard(g, { link: false })}
      ${reached ? `<div class="alert pos" style="margin-top:10px">${icon('i-check-circle')}<div><div class="alert-title">Goal reached</div>Keep saving or move the money to your main account.</div></div>`
        : `<p class="muted" style="font-size:12.5px;margin:10px 2px 0">${esc(etaText(g))}</p>`}
      <div class="actions" style="margin-top:12px">
        <button class="action" data-go="/savings/${esc(g.id)}/add"><span class="ab">${icon('i-plus')}</span>Add money</button>
        <button class="action" data-go="/savings/${esc(g.id)}/withdraw"><span class="ab">${icon('i-cash-out')}</span>Withdraw</button>
        <button class="action" data-auto><span class="ab">${icon('i-calendar')}</span>Auto-save</button>
      </div>
      <div class="grid grid-2" style="gap:8px;margin-top:8px">
        <button class="mini" style="cursor:pointer;color:inherit;text-align:left" data-go="/savings/interest/${esc(g.accountId)}"><span class="sq">${icon('i-trend-up')}</span><div><div class="lb">Interest earned</div><div class="v num">${peso(g.interestEarnedMinor)}</div></div></button>
        <div class="mini"><span class="sq">${icon('i-pie')}</span><div><div class="lb">Interest rate</div><div class="v num">${(g.rateBps / 100).toFixed(2)}%</div></div></div>
      </div>
      <div class="m-sec"><h4>Auto-save</h4></div>
      <button type="button" class="setting" data-auto style="width:100%;text-align:left;color:inherit;cursor:pointer"><span class="tile ${g.auto ? 'soft-green green' : ''}">${icon('i-refresh')}</span><div style="flex:1"><div class="t">${g.auto ? `${peso(g.auto.amountMinor)} ${FREQ[g.auto.frequency] || ''}` : 'Off'}</div><div class="s">${g.auto ? `Next on ${new Date(g.auto.nextRunAt).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })} from your main account` : 'Move money here every week or month'}</div></div><span class="tag ${g.auto ? 'tag-pos' : 'tag-neu'}">${g.auto ? 'On' : 'Off'}</span></button>
      <div class="m-sec"><h4>Activity</h4></div>
      ${g.activity?.length ? `<div class="list">${g.activity.map(txRow).join('')}</div>`
        : emptyState({ il: 'ml-no-activity', title: 'No activity yet', text: 'Money you add and interest you earn will show up here.', action: `<button class="btn btn-dark btn-sm" data-go="/savings/${esc(g.id)}/add">Add money</button>` })}
      <button type="button" class="btn btn-danger btn-block" style="margin-top:18px" data-close-goal>Close goal</button>`;
  },
  mount(ctx) {
    const g = ctx.goal;
    $$('[data-auto]', ctx.el).forEach(b => b.onclick = () => autoSaveSheet(g, ctx));
    $('[data-close-goal]', ctx.el).onclick = async () => {
      const ok = await dialog({ icon: 'i-delete', title: 'Close this goal?', text: g.savedMinor > 0 ? `${peso(g.savedMinor)} goes back to your main account and auto-save stops. This cannot be undone.` : 'The goal and its account will be closed. This cannot be undone.', confirm: 'Close goal', confirmCls: 'btn-danger' });
      if (!ok) return;
      try {
        const r = await authorize({ title: 'Close goal', subtitle: 'Confirm with your 6-digit banking PIN', processing: 'Closing your goal' }, auth => api.post(`/api/savings/goals/${g.id}/close`, auth));
        if (!r) return;
        toast(g.savedMinor > 0 ? `Goal closed. ${peso(g.savedMinor)} moved to your main account.` : 'Goal closed', 'pos');
        go('/savings', { replace: true });
      } catch (e) { toast(e.message, 'neg'); }
    };
  }
});

function autoSaveSheet(g, ctx) {
  let freq = g.auto?.frequency === 'weekly' ? 'weekly' : 'monthly';
  const s = sheet(`<div style="font-size:16px;font-weight:500">Auto-save</div>
    <div class="faint" style="font-size:12px;margin-top:4px">We move money from your main account to ${esc(g.name)} automatically.</div>
    <form data-form class="stack gap-12" style="margin-top:16px" novalidate>
      <label class="switch"><input type="checkbox" name="enabled"${g.auto ? ' checked' : ''}><span class="track"></span>Save automatically</label>
      <div class="stack gap-12" data-fields${g.auto ? '' : ' hidden'}>
        <label class="field" data-f="amount"><span class="field-label">Amount each time</span><div class="input-wrap">${icon('i-wallet')}<input class="input has-suffix num" name="amount" inputmode="decimal" placeholder="0.00" autocomplete="off" value="${g.auto ? decStr(g.auto.amountMinor) : ''}"><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div><span class="field-help">At least ₱100. Skipped if your balance is too low.</span></label>
        <div class="field"><span class="field-label" id="autoFreq">How often</span><div class="segmented" role="group" aria-labelledby="autoFreq"><button type="button" data-fq="weekly" class="${freq === 'weekly' ? 'is-active' : ''}" aria-pressed="${freq === 'weekly'}">Weekly</button><button type="button" data-fq="monthly" class="${freq === 'monthly' ? 'is-active' : ''}" aria-pressed="${freq === 'monthly'}">Monthly</button></div></div>
      </div>
      <button class="btn btn-green btn-block btn-lg" data-save>Save</button>
      <button type="button" class="btn btn-ghost btn-block" data-cancel>Cancel</button>
    </form>`);
  const f = $('[data-form]', s.el), fields = $('[data-fields]', s.el), af = $('[data-f="amount"]', s.el);
  f.elements.enabled.onchange = () => { fields.hidden = !f.elements.enabled.checked; };
  f.elements.amount.oninput = () => fieldMsg(af, '');
  $$('[data-fq]', s.el).forEach(b => b.onclick = () => { freq = b.dataset.fq; $$('[data-fq]', s.el).forEach(x => { x.classList.toggle('is-active', x === b); x.setAttribute('aria-pressed', x === b); }); });
  $('[data-cancel]', s.el).onclick = () => s.close();
  f.onsubmit = async e => {
    e.preventDefault();
    const enabled = f.elements.enabled.checked;
    const m = parseMoney(f.elements.amount.value);
    if (enabled && (!m || m < 10000)) { fieldMsg(af, 'Auto-save at least ₱100 each time.'); return; }
    if (!enabled && !g.auto) { s.close(); return; }
    const btn = $('[data-save]', s.el); btn.disabled = true;
    try {
      // Turning auto-save on (or changing it) moves money later without asking again: PIN first.
      // Turning it off needs no PIN.
      if (enabled) {
        const r = await authorize({ title: 'Turn on auto-save', subtitle: `${peso(m)} ${FREQ[freq]} · enter your PIN`, processing: 'Saving auto-save' },
          auth => api.post(`/api/savings/goals/${g.id}/auto`, { enabled: true, amount: decStr(m), frequency: freq, ...auth }));
        if (!r) { btn.disabled = false; return; }
      } else await api.post(`/api/savings/goals/${g.id}/auto`, { enabled: false });
      s.close();
      toast(enabled ? `Auto-save on: ${peso(m)} ${FREQ[freq]}` : 'Auto-save turned off', 'pos');
      ctx.refresh();
    } catch (err) { btn.disabled = false; if (err.code === 'amount' && af.isConnected) fieldMsg(af, err.message); else toast(err.message, 'neg'); }
  };
}

// ----- /savings/:id/edit -----------------------------------------------------------------------
route('/savings/:id/edit', {
  title: 'Edit goal',
  async render(ctx) {
    ctx.goal = await api.get(`/api/savings/goals/${encodeURIComponent(ctx.params.id)}`);
    return `${topbar('Edit goal')}${goalFormHtml(ctx.goal)}`;
  },
  mount(ctx) {
    const g = ctx.goal;
    bindGoalForm(ctx.el, {
      goal: g,
      submit: async v => {
        // The date is sent only when changed: an overdue goal can still be renamed or retargeted (audit M17).
        const body = { name: v.name, target: v.target };
        if ((v.targetDate || null) !== (g.targetDate || null)) body.targetDate = v.targetDate || '';
        await api.patch(`/api/savings/goals/${g.id}`, body);
        toast('Goal updated', 'pos');
        go(`/savings/${g.id}`, { replace: true });
      }
    });
  }
});

// ----- /savings/:id/add and /savings/:id/withdraw (kit amount entry) ------------------------------
function amountScreen(kind) {
  const add = kind === 'add';
  route(`/savings/:id/${kind}`, {
    title: add ? 'Add money' : 'Withdraw',
    async render(ctx) {
      const [g, accounts] = await Promise.all([api.get(`/api/savings/goals/${encodeURIComponent(ctx.params.id)}`), api.get('/api/accounts')]);
      const main = accounts.find(a => a.primary) || accounts.find(a => a.type === 'checking');
      ctx.goal = g; ctx.main = main;
      ctx.max = add ? (main?.availableMinor || 0) : g.savedMinor;
      if (!add && g.savedMinor <= 0) return `${topbar('Withdraw')}<div style="margin-top:30px">${emptyState({ il: 'ml-empty-portfolio', title: 'Nothing to withdraw yet', text: `${g.name} has no money in it.`, action: `<button class="btn btn-dark btn-sm" data-go="/savings/${esc(g.id)}/add">Add money</button>` })}</div>`;
      const left = Math.max(0, g.targetMinor - g.savedMinor);
      const quick = add
        ? [[50000, '₱500'], [100000, '₱1,000'], [500000, '₱5,000'], ...(left > 0 && left <= ctx.max && ![50000, 100000, 500000].includes(left) ? [[left, `Rest ${peso(left)}`]] : [])]
        : [[50000, '₱500'], [100000, '₱1,000'], [g.savedMinor, `All ${peso(g.savedMinor)}`]].filter(q => q[0] <= g.savedMinor);
      ctx.quick = quick;
      return `${topbar(add ? 'Add money' : 'Withdraw')}
        <div class="stack" style="align-items:center;text-align:center">
          <span class="tile lime">${icon(g.icon || 'i-target')}</span>
          <div class="faint" style="font-size:12px;margin-top:8px">${add ? `To ${esc(g.name)} · from ${esc(main?.nickname || 'main account')}` : `From ${esc(g.name)} · to ${esc(main?.nickname || 'main account')}`}</div>
        </div>
        <div class="amount-input num" aria-live="polite" aria-label="Amount"><span class="cur">₱</span><span id="amtVal">0</span><span class="caret"></span></div>
        <div class="field" id="amtField" style="align-items:center"><span class="field-help num">${add ? `Available ${peso(ctx.max)}` : `Saved ${peso(ctx.max)}`}</span></div>
        <div class="quick-amts" style="margin-top:12px">${quick.map((q, i) => `<button type="button" class="chip" data-q="${i}">${esc(q[1])}</button>`).join('')}</div>
        <div class="keypad" id="amtPad" style="margin-top:14px"></div>
        <button type="button" class="btn btn-green btn-block btn-lg" id="amtGo" style="margin-top:14px" disabled>${add ? 'Add money' : 'Withdraw'}</button>`;
    },
    mount(ctx) {
      const g = ctx.goal; if (!g || !$('#amtPad', ctx.el)) return;
      let raw = '', key = null;
      const val = $('#amtVal', ctx.el), btn = $('#amtGo', ctx.el), fld = $('#amtField', ctx.el);
      const minor = () => { if (!raw) return 0; const [w, f = ''] = raw.split('.'); return Number(w || 0) * 100 + Number((f + '00').slice(0, 2)); };
      const paint = () => {
        const [w, f] = raw.split('.');
        val.textContent = (raw ? Number(w || 0).toLocaleString('en-PH') : '0') + (f !== undefined ? '.' + f : '');
        const m = minor();
        const over = m > ctx.max;
        fieldMsg(fld, over ? (add ? 'More than your available balance.' : 'More than you have saved in this goal.') : '');
        btn.disabled = !m || over;
        btn.textContent = m ? `${add ? 'Add' : 'Withdraw'} ${peso(m)}` : add ? 'Add money' : 'Withdraw';
      };
      keypad($('#amtPad', ctx.el), k => {
        if (k === 'del') raw = raw.slice(0, -1);
        else if (k === '.') { if (!raw.includes('.')) raw = (raw || '0') + '.'; }
        else if (/^\d$/.test(k)) {
          const [w, f] = raw.split('.');
          if (f !== undefined) { if (f.length < 2) raw += k; }
          else if (raw === '0') raw = k;
          else if ((w || '').length < 9) raw += k;
        }
        paint();
      }, { bio: false, dot: true });
      $$('[data-q]', ctx.el).forEach(b => b.onclick = () => { const m = ctx.quick[+b.dataset.q][0]; raw = m % 100 ? decStr(m) : String(m / 100); paint(); });
      btn.onclick = async () => {
        const m = minor(); if (!m || m > ctx.max) return;
        const amount = decStr(m);
        if (!key || key.amount !== amount) key = { amount, k: newKey(add ? 'dep' : 'wd') }; // reused on retry of the same amount
        const label = btn.textContent;
        const busy = on => { btn.disabled = on; btn.innerHTML = on ? '<span class="spinner" style="width:14px;height:14px"></span>Processing' : esc(label); };
        try {
          let tx;
          if (add) { busy(true); tx = await api.post(`/api/savings/goals/${g.id}/deposit`, { amount }, { idem: key.k }); }
          else {
            tx = await authorize({ title: 'Withdraw from goal', subtitle: `Move ${peso(m)} to your main account`, processing: 'Moving your money' },
              auth => api.post(`/api/savings/goals/${g.id}/withdraw`, { amount, ...auth }, { idem: key.k }));
            if (!tx) return;
          }
          showResult(tx, { title: add ? `Added to ${g.name}` : 'Money moved to your main account', doneTo: `/savings/${g.id}` });
        } catch (e) { busy(false); fieldMsg(fld, e.message); toast(e.message, 'neg'); }
      };
      paint();
    }
  });
}
amountScreen('add');
amountScreen('withdraw');

// ----- /insights ------------------------------------------------------------------------------
route('/insights', {
  title: 'Insights',
  async render(ctx) {
    const now = new Date();
    let y = parseInt(ctx.query.y, 10), m = parseInt(ctx.query.m, 10);
    if (!(y > 2000 && m >= 0 && m <= 11)) { y = now.getFullYear(); m = now.getMonth(); }
    if (y > now.getFullYear() || (y === now.getFullYear() && m > now.getMonth())) { y = now.getFullYear(); m = now.getMonth(); }
    const [sp, months] = await Promise.all([api.get(`/api/analytics/spending?year=${y}&month=${m}`), api.get('/api/analytics/monthly?months=6')]);
    ctx.sel = { y, m }; ctx.months = months; ctx.sp = sp;
    const isNow = y === now.getFullYear() && m === now.getMonth();
    const prev = m === 0 ? [y - 1, 11] : [y, m - 1];
    const label = monthName(y, m) + (y !== now.getFullYear() ? ` ${y}` : '');
    const prevLabel = monthName(prev[0], prev[1]);
    const ch = sp.changePct;
    const delta = ch === null ? `<span class="delta"><span class="muted">No spending in ${prevLabel} to compare</span></span>`
      : `<span class="delta ${ch > 0 ? 'down' : 'up'}">${icon(ch > 0 ? 'i-trend-up' : 'i-trend-down')}${ch > 0 ? '+' : ''}${ch}% <span class="muted">vs ${prevLabel}</span></span>`;
    const cats = sp.categories;
    const legend = cats.length > 5 ? [...cats.slice(0, 4), { name: 'Others', color: '', amountMinor: cats.slice(4).reduce((s, c) => s + c.amountMinor, 0), pct: cats.slice(4).reduce((s, c) => s + c.pct, 0) }] : cats;
    ctx.legend = legend;
    return `${topbar('Insights', { right: `<button class="ib" aria-label="Budgets" data-go="/budgets">${icon('i-pie')}</button>` })}
      <div class="row" style="margin-bottom:10px">
        <button class="ib ib-sm" aria-label="Previous month" data-month="${prev[0]}-${prev[1]}">${icon('i-arrow-left')}</button>
        <span style="flex:1;text-align:center;font-size:14px;font-weight:500">${esc(monthName(y, m, { month: 'long', year: 'numeric' }))}</span>
        <button class="ib ib-sm" aria-label="Next month" data-month="${m === 11 ? y + 1 : y}-${m === 11 ? 0 : m + 1}"${isNow ? ' style="visibility:hidden" tabindex="-1" aria-hidden="true"' : ''}>${icon('i-arrow-right')}</button>
      </div>
      <div class="m-card">
        <div class="row"><span class="card-label">Spent in ${esc(label)}</span><span class="faint ml-auto num" style="font-size:12px">Income ${peso(sp.incomeMinor)}</span></div>
        <div class="bal num" style="margin-top:6px">${balHtml(sp.totalMinor)}</div>
        <div style="margin-top:8px">${delta}</div>
        <div class="sbars" id="bars" style="margin-top:16px"></div>
      </div>
      <button type="button" class="setting" data-go="/budgets" style="width:100%;margin-top:8px;text-align:left;color:inherit;cursor:pointer"><span class="tile amber">${icon('i-pie')}</span><div style="flex:1"><div class="t">Budgets</div><div class="s">Set monthly limits per category</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>
      ${sp.totalMinor ? `
      <div class="m-card" style="margin-top:8px"><div class="row"><span style="font-size:14px;font-weight:500">By category</span><span class="faint ml-auto num" style="font-size:12px">${compact(sp.totalMinor)}</span></div>
        <div class="row gap-16" style="margin-top:14px"><svg viewBox="0 0 140 140" id="donut" role="img" aria-label="Spending by category" style="width:130px;height:130px;transform:rotate(-90deg);flex:none"></svg>
          <div class="legend" style="flex:1;min-width:0">${legend.map(c => `<div class="row gap-8"><i style="background:${COLOR_VAR[c.color] ?? COLOR_VAR['']}"></i><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.name)}</span><span class="ml-auto num faint">${c.pct}%</span></div>`).join('')}</div></div></div>
      <div class="m-sec"><h4>Categories</h4></div>
      <div class="list">${cats.map(c => {
        const bp = c.budgetMinor ? Math.round(c.amountMinor / c.budgetMinor * 100) : null;
        return `<div class="txn" style="cursor:default;align-items:flex-start"><span class="tile ${esc(c.color)}">${icon(c.icon)}</span><div class="txn-main"><div class="txn-name">${esc(c.name)}</div><div class="txn-meta">${c.count} ${c.count === 1 ? 'payment' : 'payments'}<i></i>${c.pct}% of spending</div>
          ${bp !== null ? `<div class="progress${bp >= 100 ? ' red' : ''}" style="margin-top:8px" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, bp)}" aria-label="${esc(c.name)} budget used"><i style="width:${Math.min(100, bp)}%"></i></div><div class="txn-meta" style="margin-top:4px">${bp >= 100 ? `${peso(c.amountMinor - c.budgetMinor)} over` : `${peso(c.budgetMinor - c.amountMinor)} left`} of ${peso(c.budgetMinor, 0)} budget</div>` : ''}</div>
          <div class="txn-end"><div class="amt num">${peso(c.amountMinor)}</div>${bp !== null && bp >= 80 ? `<span class="tag ${bp >= 100 ? 'tag-neg' : 'tag-warn'}" style="margin-top:4px">${bp}%</span>` : ''}</div></div>`;
      }).join('')}</div>
      ${sp.topMerchants.length ? `<div class="m-sec"><h4>Top merchants</h4></div>
      <div class="list">${sp.topMerchants.map(t => `<div class="txn" style="cursor:default"><span class="tile">${icon('i-cart')}</span><div class="txn-main"><div class="txn-name">${esc(t.name || 'Unknown')}</div><div class="txn-meta">${t.count} ${t.count === 1 ? 'payment' : 'payments'}</div></div><div class="txn-end"><div class="amt num">${peso(t.amountMinor)}</div></div></div>`).join('')}</div>` : ''}`
      : `<div style="margin-top:24px">${emptyState({ il: 'ml-no-activity', title: `No spending in ${label}`, text: 'Card payments, bills and transfers will show up here by category.', action: isNow ? '' : `<button class="btn btn-dark btn-sm" data-go="/insights">Back to this month</button>` })}</div>`}`;
  },
  mount(ctx) {
    const { y, m } = ctx.sel;
    const max = Math.max(1, ...ctx.months.map(x => x.spentMinor));
    const active = ctx.months.findIndex(x => x.year === y && x.month === m);
    monthBars($('#bars', ctx.el), ctx.months.map(x => [x.label, Math.round(x.spentMinor / max * 100)]), (_, i) => {
      const t = ctx.months[i];
      if (t.year !== y || t.month !== m) go(`/insights?y=${t.year}&m=${t.month}`, { replace: true });
    }, active);
    $$('.sbar', ctx.el).forEach((b, i) => b.setAttribute('aria-label', `${ctx.months[i].label}: spent ${peso(ctx.months[i].spentMinor)}`));
    const svg = $('#donut', ctx.el);
    if (svg) donut(svg, ctx.legend.map(c => [c.name, c.amountMinor, COLOR_VAR[c.color] ?? COLOR_VAR['']]));
    $$('[data-month]', ctx.el).forEach(b => b.onclick = () => { const [yy, mm] = b.dataset.month.split('-'); go(`/insights?y=${yy}&m=${mm}`, { replace: true }); });
  }
});

// ----- /budgets -------------------------------------------------------------------------------
route('/budgets', {
  title: 'Budgets',
  async render(ctx) {
    const [b, sp] = await Promise.all([api.get('/api/budgets'), api.get('/api/analytics/spending')]);
    const cats = b.categories.filter(c => c.code !== 'savings');
    ctx.data = { budgets: b.budgets, cats, spent: Object.fromEntries(sp.categories.map(c => [c.code, c.amountMinor])) };
    const free = cats.filter(c => !b.budgets.some(x => x.category === c.code));
    ctx.free = free;
    const month = monthName(sp.year, sp.month);
    const lim = b.budgets.reduce((s, x) => s + x.limitMinor, 0), used = b.budgets.reduce((s, x) => s + x.usedMinor, 0);
    const tp = lim ? Math.round(used / lim * 100) : 0;
    return `${topbar('Budgets', { right: free.length ? `<button class="ib" aria-label="Add a budget" data-add>${icon('i-plus')}</button>` : '' })}
      ${b.budgets.length ? `
      <div class="m-card">
        <div class="card-label">${used > lim ? `Over budget in ${esc(month)}` : `Left to spend in ${esc(month)}`}</div>
        <div class="bal num" style="margin-top:6px">${balHtml(Math.abs(lim - used))}</div>
        <div class="progress${tp >= 100 ? ' red' : ''}" style="margin-top:12px" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, tp)}" aria-label="Monthly budget used"><i style="width:${Math.min(100, tp)}%"></i></div>
        <div class="row faint num" style="font-size:11px;margin-top:8px"><span>${peso(used)} spent</span><span class="ml-auto">of ${peso(lim, 0)}</span></div>
      </div>
      <div class="m-sec"><h4>Monthly budgets</h4></div>
      <div class="stack gap-8">${b.budgets.map(x => `<div class="m-card" role="button" tabindex="0" data-edit="${esc(x.category)}" aria-label="Edit ${esc(x.name)} budget" style="cursor:pointer">
        <div class="row gap-10"><span class="tile ${esc(x.color)}">${icon(x.icon)}</span><div style="min-width:0"><div style="font-size:13px;font-weight:500">${esc(x.name)}</div><div class="faint num" style="font-size:11px">${x.usedMinor > x.limitMinor ? `${peso(x.usedMinor - x.limitMinor)} over ${peso(x.limitMinor, 0)}` : `${peso(x.limitMinor - x.usedMinor)} left of ${peso(x.limitMinor, 0)}`}</div></div>
          <span class="tag ${x.pct >= 100 ? 'tag-neg' : x.pct >= 80 ? 'tag-warn' : 'tag-neu'} ml-auto">${x.pct}%</span></div>
        <div class="progress${x.pct >= 100 ? ' red' : ''}" style="margin-top:12px" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, x.pct)}" aria-label="${esc(x.name)} budget used"><i style="width:${Math.min(100, x.pct)}%"></i></div>
      </div>`).join('')}</div>
      ${free.length ? '<button class="btn btn-lime btn-block btn-lg" style="margin-top:14px" data-add>Add a budget</button>' : ''}`
      : `<div style="margin-top:30px">${emptyState({ il: 'ml-empty-portfolio', title: 'No budgets yet', text: 'Set a monthly limit for a category and we track your spending against it.', action: '<button class="btn btn-lime btn-sm" data-add>Add a budget</button>' })}</div>`}`;
  },
  mount(ctx) {
    $$('[data-add]', ctx.el).forEach(b => b.onclick = () => budgetSheet(ctx, null));
    $$('[data-edit]', ctx.el).forEach(el => {
      const open = () => budgetSheet(ctx, ctx.data.budgets.find(x => x.category === el.dataset.edit));
      el.onclick = open;
      el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
    });
  }
});

function budgetSheet(ctx, budget) {
  const { cats, spent } = ctx.data;
  const options = budget ? cats.filter(c => c.code === budget.category) : ctx.free;
  if (!options.length) return;
  const helpFor = code => `Spent this month ${peso(spent[code] || 0)}`;
  const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">${budget ? `Edit ${esc(budget.name)} budget` : 'New budget'}</div>
    <form data-form class="stack gap-12" novalidate>
      <label class="field"><span class="field-label">Category</span><select class="input" name="category"${budget ? ' disabled' : ''}>${options.map(c => `<option value="${esc(c.code)}">${esc(c.name)}</option>`).join('')}</select></label>
      <label class="field" data-f="limit"><span class="field-label">Monthly limit</span><div class="input-wrap">${icon('i-wallet')}<input class="input has-suffix num" name="limit" inputmode="decimal" placeholder="0.00" autocomplete="off" value="${budget ? decStr(budget.limitMinor) : ''}"><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div><span class="field-help" data-help>${helpFor(options[0].code)}</span></label>
      <button class="btn btn-green btn-block btn-lg" data-save>Save budget</button>
      ${budget ? '<button type="button" class="btn btn-danger btn-block" data-remove>Remove budget</button>' : ''}
      <button type="button" class="btn btn-ghost btn-block" data-cancel>Cancel</button>
    </form>`);
  const f = $('[data-form]', s.el), lf = $('[data-f="limit"]', s.el), help = $('[data-help]', s.el);
  f.elements.category.onchange = () => { help.dataset.orig = helpFor(f.elements.category.value); fieldMsg(lf, ''); };
  f.elements.limit.oninput = () => fieldMsg(lf, '');
  $('[data-cancel]', s.el).onclick = () => s.close();
  const put = (code, limit) => api.put(`/api/budgets/${encodeURIComponent(code)}`, { limit });
  f.onsubmit = async e => {
    e.preventDefault();
    const m = parseMoney(f.elements.limit.value);
    if (!m || m < 10000) { fieldMsg(lf, 'Budgets start at ₱100.'); return; }
    const code = budget ? budget.category : f.elements.category.value;
    const btn = $('[data-save]', s.el); btn.disabled = true;
    try { await put(code, decStr(m)); s.close(); toast('Budget saved', 'pos'); ctx.refresh(); }
    catch (err) { btn.disabled = false; if (err.code === 'limit') fieldMsg(lf, err.message); else toast(err.message, 'neg'); }
  };
  const rm = $('[data-remove]', s.el);
  if (rm) rm.onclick = async () => {
    if (!await dialog({ icon: 'i-delete', title: `Remove ${budget.name} budget?`, text: 'We will stop tracking this category against a limit. Your transactions are not affected.', confirm: 'Remove', confirmCls: 'btn-danger' })) return;
    try { await put(budget.category, 0); toast('Budget removed', 'pos'); ctx.refresh(); }
    catch (err) { toast(err.message, 'neg'); }
  };
}
