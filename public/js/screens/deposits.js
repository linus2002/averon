// Time deposits: products and rates, open a deposit (term, amount, source and payout account,
// live estimate, PIN), list, details with progress to maturity, and early withdrawal.
import { route, api, go, topbar, sheet, dialog, authorize, toast } from '../app.js';
import { $, $$, icon, esc, peso, emptyState } from '../kit.js';
import { newKey } from '../api.js';

const rate = bps => `${(bps / 100).toFixed(2)}%`;
const day = t => new Date(t).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
const term = m => `${m} month${m > 1 ? 's' : ''}`;
const parseMoney = s => {
  const v = String(s ?? '').replace(/[,\s₱]/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) return null;
  const [w, f = ''] = v.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
};
const STATUS = { active: ['tag-lime', 'Running'], matured: ['tag-pos', 'Paid out'], broken: ['tag-neu', 'Closed early'] };

export function depositCard(d) {
  const st = STATUS[d.status];
  return `<div class="m-card" role="button" tabindex="0" data-go="/deposits/${esc(d.id)}" style="cursor:pointer" aria-label="${esc(d.name)}">
    <div class="row gap-10"><span class="tile amber">${icon('i-lock')}</span><div style="min-width:0"><div style="font-size:13px;font-weight:500">${esc(term(d.termMonths))} · ${rate(d.rateBps)} a year</div><div class="faint" style="font-size:11px">${d.status === 'active' ? `Matures ${day(d.maturesAt)} · ${d.daysLeft} day${d.daysLeft === 1 ? '' : 's'} left` : `${st[1]} ${day(d.closedAt)}`}</div></div>
      <span class="tag ${st[0]} ml-auto">${st[1]}</span></div>
    <div class="num" style="font-size:22px;font-weight:500;margin-top:12px">${peso(d.principalMinor)} <span class="faint" style="font-size:12px;font-weight:400">${d.status === 'active' ? `+${peso(d.expected.netMinor)} at maturity` : d.paid ? `+${peso(d.paid.netMinor)} interest` : 'no interest'}</span></div>
    ${d.status === 'active' ? `<div class="progress striped" style="margin-top:10px" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${esc(d.progressPct)}" aria-label="Time to maturity"><i style="width:${esc(d.progressPct)}%"></i></div>` : ''}
  </div>`;
}

// ----- list -----------------------------------------------------------------------------------
route('/deposits', {
  title: 'Time deposits', refreshable: true,
  async render() {
    const { products: p, deposits } = await api.get('/api/deposits');
    const active = deposits.filter(d => d.status === 'active'), past = deposits.filter(d => d.status !== 'active');
    const best = Math.max(...p.terms.map(t => t.rateBps));
    return `${topbar('Time deposits', { right: `<button class="ib" aria-label="Open a time deposit" data-go="/deposits/new">${icon('i-plus')}</button>` })}
      <div class="alert lime">${icon('i-trend-up')}<div><div class="alert-title">Earn up to ${rate(best)} a year</div>Lock money for a fixed term and earn more than regular savings (${rate(p.savingsRateBps)}). Interest is paid at maturity.</div></div>
      <div class="m-sec"><h4>Rates</h4></div>
      <div class="grid grid-2" style="gap:8px">${p.terms.map(t => `<button class="mini" data-go="/deposits/new?months=${esc(t.months)}" style="color:inherit;cursor:pointer;text-align:left"><span class="sq">${icon('i-calendar')}</span><div><div class="lb">${term(t.months)}</div><div class="v num">${rate(t.rateBps)}</div></div></button>`).join('')}</div>
      <div class="m-sec"><h4>Running</h4></div>
      ${active.length ? `<div class="stack gap-8">${active.map(depositCard).join('')}</div>` : emptyState({ il: 'ml-empty-portfolio', title: 'No time deposits yet', text: `Start with ${peso(p.minMinor, 0)} and pick a term from 1 to 12 months.`, action: '<button class="btn btn-lime btn-sm" data-go="/deposits/new">Open a time deposit</button>' })}
      ${past.length ? `<div class="m-sec"><h4>Closed</h4></div><div class="stack gap-8">${past.map(depositCard).join('')}</div>` : ''}
      ${active.length ? `<button class="btn btn-lime btn-block btn-lg" style="margin-top:14px" data-go="/deposits/new">${icon('i-plus-circle', 'ic ic-sm')}Open a time deposit</button>` : ''}`;
  }
});

// ----- open a deposit ---------------------------------------------------------------------------
route('/deposits/new', {
  title: 'Open a time deposit',
  async render(ctx) {
    const [{ products: p }, accounts] = await Promise.all([api.get('/api/deposits'), api.get('/api/accounts')]);
    const usable = accounts.filter(a => a.type !== 'goal' && a.status === 'active');
    // No active main or savings account to take the money from (frozen, restricted...) (audit M27).
    if (!usable.length) return `${topbar('Open a time deposit')}${emptyState({ il: 'ml-empty-portfolio', title: 'No account to use', text: 'You need an active main or savings account to open a time deposit. Contact support if an account is frozen or restricted.', action: '<button class="btn btn-dark btn-sm" data-go="/accounts">My accounts</button>' })}`;
    const months = p.terms.some(t => t.months === +ctx.query.months) ? +ctx.query.months : p.terms[p.terms.length - 1].months;
    const opt = (sel) => usable.map(a => `<option value="${esc(a.id)}"${a.id === sel ? ' selected' : ''}>${esc(a.nickname)} · ${peso(a.availableMinor)}</option>`).join('');
    return `${topbar('Open a time deposit')}
      <form id="tdForm" class="stack gap-12" novalidate>
        <div class="field"><span class="field-label" id="termLbl">Term</span><div class="grid grid-2" id="term" role="radiogroup" aria-labelledby="termLbl" style="gap:8px">${p.terms.map(t => `<button type="button" role="radio" aria-checked="${t.months === months}" class="chip${t.months === months ? ' is-selected' : ''}" style="justify-content:center" data-m="${esc(t.months)}">${esc(term(t.months))} · ${rate(t.rateBps)}</button>`).join('')}</div></div>
        <label class="field" data-f="amount"><span class="field-label">Amount</span><div class="input-wrap">${icon('i-wallet')}<input class="input has-suffix num" name="amount" inputmode="decimal" placeholder="0.00" autocomplete="off" autofocus><span class="suffix"><span class="tag tag-neu no-dot">PHP</span></span></div><span class="field-help">From ${peso(p.minMinor, 0)} to ${peso(p.maxMinor, 0)}</span></label>
        <label class="field"><span class="field-label">Take the money from</span><select class="input" name="source">${opt(usable[0]?.id)}</select></label>
        <label class="field"><span class="field-label">Pay out at maturity to</span><select class="input" name="payout">${opt(usable[0]?.id)}</select><span class="field-help">Principal and interest go here automatically</span></label>
        <div class="group-list" id="est" aria-live="polite"></div>
        <div class="alert info">${icon('i-info')}<div>The money is locked until maturity. You can close it early, but then you get your principal back without interest.</div></div>
        <button class="btn btn-lime btn-block btn-lg" data-submit>Review</button>
      </form>`;
  },
  async mount(ctx) {
    const f = $('#tdForm', ctx.el); if (!f) return;
    const { products: p } = await api.get('/api/deposits');
    let months = +$('#term .is-selected', f).dataset.m;
    const help = $('[data-f="amount"] .field-help', f), helpOrig = help.textContent;
    const err = msg => { $('[data-f="amount"]', f).classList.toggle('is-error', !!msg); help.textContent = msg || helpOrig; };
    let seq = 0;
    const estimate = async () => {
      const amt = parseMoney(f.elements.amount.value);
      const box = $('#est', f);
      if (!amt || amt < p.minMinor) { box.innerHTML = `<div class="setting"><span class="tile lime">${icon('i-trend-up')}</span><div style="flex:1"><div class="t">Your estimate</div><div class="s">Enter at least ${peso(p.minMinor, 0)} to see what you earn</div></div></div>`; return; }
      const n = ++seq;
      try {
        const e = await api.post('/api/deposits/estimate', { amount: (amt / 100).toFixed(2), months });
        if (n !== seq) return;
        box.innerHTML = `<div class="setting"><span class="tile lime">${icon('i-trend-up')}</span><div style="flex:1"><div class="t">Interest for ${e.days} days</div><div class="s">${rate(e.rateBps)} a year</div></div><span class="amt num">${peso(e.grossMinor)}</span></div>
          <div class="setting"><span class="tile amber">${icon('i-receipt')}</span><div style="flex:1"><div class="t">Withholding tax</div><div class="s">${(p.taxBps / 100).toFixed(0)}% final tax</div></div><span class="amt neg num">-${peso(e.taxMinor)}</span></div>
          <div class="setting"><span class="tile soft-green green">${icon('i-check')}</span><div style="flex:1"><div class="t">You get on ${day(e.maturesAt)}</div><div class="s">Principal plus net interest</div></div><span class="amt pos num">${peso(e.totalAtMaturityMinor)}</span></div>`;
      } catch (x) { if (n === seq) box.innerHTML = ''; }
    };
    $('#term', f).onclick = e => { const b = e.target.closest('[data-m]'); if (!b) return; months = +b.dataset.m; $$('#term button', f).forEach(x => { x.classList.toggle('is-selected', x === b); x.setAttribute('aria-checked', x === b); }); estimate(); };
    let t; f.elements.amount.addEventListener('input', () => { err(''); clearTimeout(t); t = setTimeout(estimate, 250); });
    estimate();
    const submitBtn = $('[data-submit]', f);
    f.onsubmit = async e => {
      e.preventDefault();
      if (submitBtn.disabled) return;
      const amt = parseMoney(f.elements.amount.value);
      if (!amt || amt < p.minMinor) return err(`Enter at least ${peso(p.minMinor, 0)}.`);
      if (amt > p.maxMinor) return err(`The maximum is ${peso(p.maxMinor, 0)}.`);
      let accounts, est;
      submitBtn.disabled = true; submitBtn.innerHTML = '<span class="spinner" style="width:16px;height:16px"></span>Checking';
      try {
        [accounts, est] = await Promise.all([api.get('/api/accounts'), api.post('/api/deposits/estimate', { amount: (amt / 100).toFixed(2), months })]);
      } catch (x) { toast(x.code === 'offline' ? 'You are offline. Reconnect and try again.' : x.message, 'neg'); return; }
      finally { if (submitBtn.isConnected) { submitBtn.disabled = false; submitBtn.textContent = 'Review'; } }
      const src = accounts.find(a => a.id === f.elements.source.value && a.status === 'active');
      const pay = accounts.find(a => a.id === f.elements.payout.value && a.status === 'active');
      if (!src || !pay) return toast('That account is no longer available. Choose another one.', 'neg');
      if (src.availableMinor < amt) return err(`Not enough balance in ${src.nickname}. Available ${peso(src.availableMinor)}.`);
      const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Open this time deposit?</div>
        <div class="group-list">
          <div class="setting"><div style="flex:1" class="t">Amount</div><span class="num">${peso(amt)}</span></div>
          <div class="setting"><div style="flex:1" class="t">Term and rate</div><span>${term(months)} · ${rate(est.rateBps)}</span></div>
          <div class="setting"><div style="flex:1" class="t">Matures</div><span>${day(est.maturesAt)}</span></div>
          <div class="setting"><div style="flex:1" class="t">Interest after tax</div><span class="amt pos num">+${peso(est.netMinor)}</span></div>
          <div class="setting"><div style="flex:1" class="t">Paid out to</div><span>${esc(pay?.nickname || '')}</span></div>
        </div>
        <button class="btn btn-lime btn-block btn-lg" style="margin-top:14px" id="tdGo">Confirm with PIN</button>`);
      const key = newKey('td');
      $('#tdGo', s.el).onclick = async () => {
        try {
          const d = await authorize({ title: `Lock ${peso(amt)}`, subtitle: `${term(months)} at ${rate(est.rateBps)} · enter your PIN`, processing: 'Opening your time deposit' },
            auth => api.post('/api/deposits', { sourceAccountId: src.id, payoutAccountId: pay.id, amount: (amt / 100).toFixed(2), months, ...auth }, { idem: key }));
          if (!d) return;
          toast('Time deposit opened', 'pos');
          go('/deposits/' + d.id, { replace: true });
        } catch (x) { toast(x.message, 'neg'); }
      };
    };
  }
});

// ----- details ----------------------------------------------------------------------------------
route('/deposits/:id', {
  title: 'Time deposit', refreshable: true,
  async render(ctx) {
    const d = await api.get('/api/deposits/' + ctx.params.id);
    const st = STATUS[d.status];
    const row = (t, v, cls = '') => `<div class="setting"><div style="flex:1" class="t">${t}</div><span class="${cls}">${v}</span></div>`;
    return `${topbar('Time deposit')}
      <div class="m-card">
        <div class="row"><span class="card-label">${esc(term(d.termMonths))} · ${rate(d.rateBps)} a year</span><span class="tag ${st[0]} ml-auto">${st[1]}</span></div>
        <div class="bal num" style="margin-top:6px">${peso(d.principalMinor)}</div>
        ${d.status === 'active' ? `<div class="faint" style="font-size:12px;margin-top:6px">${d.daysLeft} day${d.daysLeft === 1 ? '' : 's'} to go · matures ${day(d.maturesAt)}</div>
        <div class="progress striped" style="margin-top:12px" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${esc(d.progressPct)}" aria-label="Time to maturity"><i style="width:${esc(d.progressPct)}%"></i></div>` : ''}
      </div>
      <div class="m-sec"><h4>${d.status === 'matured' ? 'Paid out' : d.status === 'broken' ? 'Closed early' : 'At maturity'}</h4></div>
      <div class="group-list">
        ${d.status === 'broken' ? row('Principal returned', peso(d.principalMinor), 'num') + row('Interest', 'Forfeited', 'faint')
          : row('Gross interest', peso((d.paid || d.expected).grossMinor), 'num') + row('Withholding tax (20%)', '-' + peso((d.paid || d.expected).taxMinor), 'amt neg num') + row('Net interest', '+' + peso((d.paid || d.expected).netMinor), 'amt pos num') + row('Total', peso(d.principalMinor + (d.paid || d.expected).netMinor), 'num')}
      </div>
      <div class="m-sec"><h4>Details</h4></div>
      <div class="group-list">
        ${row('Opened', day(d.openedAt))}${row(d.status === 'active' ? 'Matures' : 'Closed', day(d.status === 'active' ? d.maturesAt : d.closedAt))}
        ${row('Paid out to', d.payoutAccount ? `${esc(d.payoutAccount.nickname)} ·· ${esc(d.payoutAccount.last4)}` : '—')}
        ${row('Deposit account', `<span class="num">•••• ${esc(String(d.accountNumber || '').slice(-4))}</span>`)}
      </div>
      <div class="row gap-8" style="margin-top:14px">${d.placementTransactionId ? `<button class="btn btn-dark btn-sm" style="flex:1" data-go="/tx/${esc(d.placementTransactionId)}">Opening receipt</button>` : ''}${d.payoutTransactionId ? `<button class="btn btn-dark btn-sm" style="flex:1" data-go="/tx/${esc(d.payoutTransactionId)}">Payout receipt</button>` : ''}</div>
      ${d.status === 'active' ? `<button class="btn btn-danger btn-block" style="margin-top:10px" id="breakTd">Close early</button>` : ''}`;
  },
  mount(ctx) {
    const b = $('#breakTd', ctx.el); if (!b) return;
    b.onclick = async () => {
      const d = await api.get('/api/deposits/' + ctx.params.id);
      if (!await dialog({ title: 'Close this time deposit early?', text: `You get ${peso(d.principalMinor)} back in ${d.payoutAccount?.nickname || 'your account'}, but you lose ${peso(d.expected.netMinor)} interest you would earn by ${day(d.maturesAt)}.`, confirm: 'Close early', cancel: 'Keep it' })) return;
      try {
        const r = await authorize({ title: 'Close time deposit', subtitle: 'Confirm with your PIN', processing: 'Returning your money' }, auth => api.post(`/api/deposits/${d.id}/break`, auth));
        if (!r) return;
        toast('Time deposit closed. Your money is back.', 'pos');
        ctx.refresh();
      } catch (x) { toast(x.message, 'neg'); }
    };
  }
});
