// Home dashboard (kit reference screen 1) and Averon AI assistant (kit reference screen 8).
import { route, api, S, sheet, go, topbar, loadMe } from '../app.js';
import { $, $$, icon, esc, balHtml, peso, compact, txRow, il, emptyState, initials } from '../kit.js';

const hideKey = 'lux.hideBal';
const hidden = () => { try { return localStorage.getItem(hideKey) === '1'; } catch { return false; } };
/** "This month" change as a share of the balance at the start of the month. Hidden when that
 *  balance was about zero (a new account: any percentage would be absurd); one decimal, and
 *  "<0.1%" for tiny non-zero changes (audit M12). */
export function monthPct(totalMinor, netMinor) {
  const start = totalMinor - netMinor;
  if (start < 10_000 || !netMinor) return netMinor ? '' : '0.0%';
  const p = netMinor / start * 100;
  return Math.abs(p) < 0.1 ? `${p > 0 ? '+' : '-'}<0.1%` : `${p > 0 ? '+' : ''}${p.toFixed(1)}%`;
}

route('/home', {
  nav: 0, refreshable: true,
  loading: () => `<div class="m-top"><div class="sk" style="width:42px;height:42px;border-radius:50%"></div><div class="stack gap-6"><div class="sk" style="width:110px;height:12px"></div><div class="sk" style="width:70px;height:9px"></div></div></div><div class="sk" style="height:200px;border-radius:26px"></div><div class="grid grid-2" style="gap:8px;margin-top:8px"><div class="sk" style="height:64px;border-radius:18px"></div><div class="sk" style="height:64px;border-radius:18px"></div></div>`,
  async render() {
    // The profile may not be loaded yet (refresh while offline, fast deep link): load it (audit L13).
    const [d] = await Promise.all([api.get('/api/dashboard'), S.me?.id ? null : loadMe()]);
    S.cache.dash = d;
    const me = S.me || {};
    const sel = S.flow.homeAccount && d.accounts.find(a => a.id === S.flow.homeAccount);
    const bal = sel ? sel.availableMinor : d.totalMinor;
    const net = d.incomeMonthMinor - d.spentMonthMinor;
    const pct = monthPct(d.totalMinor, net);
    const h = hidden();
    return `
      <div class="m-top">
        <span class="avatar">${esc(initials(`${me.firstName || ''} ${me.lastName || ''}`))}<span class="online"></span></span>
        <div><div class="hello">Hello, ${esc(me.firstName || 'there')}!</div><div class="sub">Welcome back</div></div>
        <div class="row gap-8 ml-auto"><button class="ib" aria-label="Search transactions" data-go="/activity?search=1">${icon('i-search')}</button><button class="ib${d.unread ? ' has-dot' : ''}" aria-label="Notifications${d.unread ? `, ${esc(d.unread)} unread` : ''}" data-go="/notifications">${icon('i-bell')}</button></div>
      </div>
      <div class="m-group">
        <div class="m-card">
          <div class="row"><button class="card-label row gap-4" id="acctSwitch" style="border:0;background:none;padding:0;cursor:pointer" aria-label="Switch account">${esc(sel ? sel.nickname : 'Total balance')}${icon('i-chev-down', 'ic ic-sm')}</button>
            <div class="row ml-auto"><button class="ib ib-sm ib-plain" id="eye" aria-label="${h ? 'Show' : 'Hide'} balance">${icon(h ? 'i-eye-off' : 'i-eye')}</button><button class="ib ib-sm ib-plain" aria-label="Open accounts" data-go="${sel ? '/accounts/' + sel.id : '/accounts'}">${icon('i-arrow-up-right')}</button></div></div>
          <div class="bal num${h ? ' is-masked' : ''}" style="margin-top:6px" data-mask>${balHtml(bal)}</div>
          ${sel ? `<div class="faint num${h ? ' is-masked' : ''}" style="font-size:11px;margin-top:4px" data-mask>Current ${peso(sel.currentMinor)}${sel.heldMinor ? ` · ${peso(sel.heldMinor)} on hold` : ''}</div>`
            : `<div class="delta ${net >= 0 ? 'up' : 'down'}${h ? ' is-masked' : ''}" style="margin-top:8px" data-mask>${icon(net >= 0 ? 'i-trend-up' : 'i-trend-down')}${net >= 0 ? '+' : '-'}${peso(Math.abs(net), 0)} <span class="muted">${pct ? `(${esc(pct)}) ` : ''}this month</span></div>`}
        </div>
        <div class="actions">
          <button class="action" data-go="/qr/me"><span class="ab">${icon('i-receive')}</span>Receive</button>
          <button class="action" data-go="/send"><span class="ab">${icon('i-send')}</span>Send</button>
          <button class="action" id="more"><span class="ab">${icon('i-more-sq')}</span>More</button>
        </div>
      </div>
      <div class="grid grid-2" style="gap:8px;margin-top:8px">
        <button class="mini" style="cursor:pointer;color:inherit;text-align:left" data-go="/insights"><span class="sq">${icon('i-wallet')}</span><div><div class="lb">Spent this month</div><div class="v num${h ? ' is-masked' : ''}" data-mask>${compact(d.spentMonthMinor)}</div></div></button>
        <button class="mini" style="cursor:pointer;color:inherit;text-align:left" data-go="/savings"><span class="sq">${icon('i-target')}</span><div><div class="lb">Savings</div><div class="v num${h ? ' is-masked' : ''}" data-mask>${compact(d.savingsMinor)}</div></div></button>
      </div>
      <button class="insight" style="margin-top:8px" data-go="/assistant"><span class="orb">${icon('i-sparkle')}</span><div><div class="t">AI insight</div><div class="s">${d.topCategory ? `${esc(d.topCategory.name)} is ${d.topCategory.pct}% of your spending` : 'Evaluate your spending patterns'}</div></div>${icon('i-arrow-up-right', 'ic ml-auto')}</button>
      <div class="m-sheet"><div class="handle"></div>
        <div class="m-sec" style="margin-top:4px"><h4>Recent activity</h4><button data-go="/activity">See all</button></div>
        ${d.interestMonthMinor > 0 ? `<button class="setting" data-go="/savings" style="width:100%;text-align:left;color:inherit;cursor:pointer;margin-bottom:8px"><span class="tile lime">${icon('i-trend-up')}</span><div style="flex:1"><div class="t">Interest this month</div><div class="s">Credited daily to your savings</div></div><span class="amt pos num${h ? ' is-masked' : ''}" data-mask>+${peso(d.interestMonthMinor)}</span></button>` : ''}
        ${d.recent.length ? `<div class="list">${d.recent.map(txRow).join('')}</div>` : emptyState({ il: 'ml-no-activity', title: 'No transactions yet', text: 'Add money to start using your account.', action: '<button class="btn btn-lime btn-sm" data-go="/cash-in">Add money</button>' })}
      </div>`;
  },
  mount(ctx) {
    $('#eye', ctx.el).onclick = () => {
      const now = !hidden();
      try { localStorage.setItem(hideKey, now ? '1' : '0'); } catch {}
      $$('[data-mask]', ctx.el).forEach(x => x.classList.toggle('is-masked', now));
      $('#eye', ctx.el).innerHTML = icon(now ? 'i-eye-off' : 'i-eye');
      $('#eye', ctx.el).setAttribute('aria-label', (now ? 'Show' : 'Hide') + ' balance');
    };
    $('#acctSwitch', ctx.el).onclick = () => {
      const d = S.cache.dash;
      const s = sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">Show balance for</div><div class="list">
        <button class="setting" data-a="" style="text-align:left;color:inherit;cursor:pointer"><span class="tile lime">${icon('i-wallet')}</span><div style="flex:1"><div class="t">All accounts</div><div class="s num">${peso(d.totalMinor)}</div></div>${!S.flow.homeAccount ? icon('i-check', 'ic ic-sm') : ''}</button>
        ${d.accounts.map(a => `<button class="setting" data-a="${esc(a.id)}" style="text-align:left;color:inherit;cursor:pointer"><span class="tile ${a.type === 'checking' ? 'blue' : 'lime'}">${icon(a.type === 'checking' ? 'i-bank' : 'i-target')}</span><div style="flex:1"><div class="t">${esc(a.nickname)}</div><div class="s num">${peso(a.availableMinor)} available</div></div>${S.flow.homeAccount === a.id ? icon('i-check', 'ic ic-sm') : ''}</button>`).join('')}</div>`);
      s.el.onclick = e => { const b = e.target.closest('[data-a]'); if (!b) return; S.flow.homeAccount = b.dataset.a || null; s.close(); ctx.refresh(); };
    };
    $('#more', ctx.el).onclick = () => {
      const items = [['/load', 'i-phone', 'violet', 'Buy load', 'Regular load and data promos'], ['/bills', 'i-receipt', 'violet', 'Pay bills', 'Utilities, telco, government'], ['/requests', 'i-receive', 'green soft-green', 'Request & split', 'Ask for money or split a bill'], ['/rewards', 'i-gift', 'lime', 'Rewards', 'Points and cashback'], ['/deposits', 'i-lock', 'amber', 'Time deposits', 'Higher interest for a fixed term'], ['/qr/scan', 'i-scan', 'cyan', 'Scan to pay', 'QR Ph merchants and people'], ['/cash-in', 'i-cash-in', 'green soft-green', 'Cash in', 'Linked bank, over the counter'], ['/cash-out', 'i-cash-out', 'red soft-red', 'Cash out', 'Bank, e-wallet or cash pickup'], ['/savings', 'i-target', 'lime', 'Savings goals', 'Goals, interest, auto-save'], ['/accounts', 'i-bank', 'blue', 'Accounts', 'Details, statements, limits'], ['/insights', 'i-pie', 'amber', 'Insights', 'Spending and budgets']];
      sheet(`<div style="font-size:16px;font-weight:500;margin-bottom:12px">More services</div><div class="list">${items.map(i => `<button class="setting" data-go="${i[0]}" style="text-align:left;color:inherit;cursor:pointer"><span class="tile ${i[2]}">${icon(i[1])}</span><div style="flex:1"><div class="t">${i[3]}</div><div class="s">${i[4]}</div></div>${icon('i-chev-right', 'ic ic-sm faint')}</button>`).join('')}</div><button class="btn btn-ghost btn-block" style="margin-top:10px" data-close>Cancel</button>`);
    };
  }
});

// ----- Averon AI assistant: deterministic answers computed from the customer's own data ------------
const PROMPTS = [
  ['i-pie', 'violet', 'Expense tracking', 'How much did I spend this month?'],
  ['i-target', 'blue', 'Savings & goals', 'How are my savings goals doing?'],
  ['i-wallet', 'amber', 'Budget', 'Am I on track with my monthly budget?'],
  ['i-receipt', 'cyan', 'Bills', 'What bills are coming up?']
];
async function answer(q) {
  const t = q.toLowerCase();
  if (/spend|spent|expense|food|shopping|where.*money/.test(t)) {
    const s = await api.get('/api/analytics/spending');
    if (!s.totalMinor) return "You haven't spent anything this month yet.";
    const top = s.categories.slice(0, 3).map(c => `${c.name} ${peso(c.amountMinor, 0)} (${c.pct}%)`).join(', ');
    const vs = s.changePct === null ? '' : ` That is ${Math.abs(s.changePct)}% ${s.changePct > 0 ? 'more' : 'less'} than last month.`;
    return `You spent ${peso(s.totalMinor)} so far this month.${vs} Biggest categories: ${top}.`;
  }
  if (/budget|on track/.test(t)) {
    const { budgets } = await api.get('/api/budgets');
    if (!budgets.length) return 'You have no budgets yet. Set one in Insights → Budgets and I will track it for you.';
    const over = budgets.filter(b => b.pct >= 100), near = budgets.filter(b => b.pct >= 80 && b.pct < 100);
    return `${over.length ? `Over budget: ${over.map(b => b.name).join(', ')}. ` : ''}${near.length ? `Close to the limit: ${near.map(b => `${b.name} (${b.pct}%)`).join(', ')}. ` : ''}${!over.length && !near.length ? 'All budgets are on track. ' : ''}${budgets.map(b => `${b.name}: ${peso(b.limitMinor - b.usedMinor, 0)} left`).join(', ')}.`;
  }
  if (/goal|sav/.test(t)) {
    const s = await api.get('/api/savings');
    if (!s.goals.length) return `You have ${peso(s.totalMinor)} in savings and no goals yet. Create one in Savings.`;
    return `You have ${peso(s.totalMinor)} saved, earning ${(s.rateBps / 100).toFixed(2)}% a year. ` + s.goals.map(g => `${g.name}: ${g.progressPct}% of ${peso(g.targetMinor, 0)}`).join('; ') + '.';
  }
  if (/bill|due|upcoming|schedule/.test(t)) {
    const sc = await api.get('/api/schedules');
    if (!sc.length) return 'No scheduled payments. You can schedule a bill after paying it once.';
    return sc.map(x => `${x.title}: ${peso(x.amountMinor)} on ${new Date(x.nextRunAt).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })}`).join('; ') + '.';
  }
  if (/balance|how much.*have|money/.test(t)) {
    const a = await api.get('/api/accounts');
    return a.map(x => `${x.nickname}: ${peso(x.availableMinor)} available`).join('; ') + '.';
  }
  return 'I can answer questions about your spending, budgets, savings goals, balances and upcoming bills. Try one of the cards above.';
}
route('/assistant', {
  cls: 'no-nav',
  render: () => `${topbar('Averon AI')}
    ${il('ml-ai', 'width:200px;height:150px;margin:0 auto')}
    <div style="font-size:19px;font-weight:400;line-height:1.3;margin-top:10px">I am here to simplify your banking.</div>
    <div class="faint" style="font-size:12px;margin-top:4px">Answers come from your own account data.</div>
    <div class="hscroll" style="margin-top:14px">${PROMPTS.map(p => `<button class="ai-chip" data-ask="${esc(p[3])}"><div class="h"><i style="background:var(--${p[1]}-500)">${icon(p[0], 'ic" style="width:11px;height:11px;color:' + (p[1] === 'amber' ? 'var(--ink)' : '#fff'))}</i>${p[2]}</div><p>${esc(p[3])}</p></button>`).join('')}</div>
    <div class="stack gap-8" id="chat" style="margin-top:14px;padding-bottom:70px"></div>`,
  dock: () => `<div class="bottom-dock"><form class="composer" id="composer"><input placeholder="Message Averon AI" aria-label="Message" maxlength="200"><button type="button" class="ib ib-sm ib-plain" aria-label="Voice input" id="voice">${icon('i-mic')}</button><button class="ib ib-lime" aria-label="Send">${icon('i-arrow-up-right')}</button></form></div>`,
  mount(ctx) {
    const chat = $('#chat', ctx.el);
    const ask = async q => {
      chat.insertAdjacentHTML('beforeend', `<div class="bubble me">${esc(q)}</div>`);
      // The answer goes into this question's own bubble, even when a second question is asked
      // before the first answer arrives (audit L15).
      const t = document.createElement('div'); t.className = 'bubble ai'; t.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
      chat.appendChild(t); ctx.el.scrollTop = 1e5;
      let a; try { a = await answer(q); } catch (e) { a = e.message; }
      t.textContent = a; ctx.el.scrollTop = 1e5;
    };
    $$('[data-ask]', ctx.el).forEach(b => b.onclick = () => ask(b.dataset.ask));
    $('#composer').onsubmit = e => { e.preventDefault(); const i = $('input', e.target); if (i.value.trim()) { ask(i.value.trim()); i.value = ''; } };
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    $('#voice').onclick = () => {
      if (!SR) { import('../kit.js').then(k => k.toast('Voice input is not supported in this browser.')); return; }
      const r = new SR(); r.lang = 'en-PH'; r.onresult = e => ask(e.results[0][0].transcript); r.start();
    };
  }
});
