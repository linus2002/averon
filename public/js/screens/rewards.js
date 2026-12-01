// Rewards: points balance and cash value, how to earn, redeem points as cashback, history.
import { route, api, S, topbar, toast, sheet } from '../app.js';
import { $, icon, esc, peso, emptyState, meta } from '../kit.js';
import { newKey } from '../api.js';

const KIND = { earn: ['i-plus', 'lime', ''], bonus: ['i-gift', 'lime', ''], clawback: ['i-refresh', 'red soft-red', ''], redeem: ['i-gift', 'amber', ''] };

route('/rewards', {
  title: 'Rewards',
  async render() {
    const r = await api.get('/api/rewards');
    const canRedeem = r.points >= r.minRedeem;
    return `${topbar('Rewards')}
      <div class="m-card">
        <div class="row"><span class="card-label">Your points</span><span class="tag tag-lime ml-auto">${r.earnedThisMonth ? `+${r.earnedThisMonth} this month` : 'Earn as you pay'}</span></div>
        <div class="bal num" style="margin-top:6px">${r.points.toLocaleString('en-PH')}<span class="dec"> pts</span></div>
        <div class="faint" style="font-size:12px;margin-top:4px">Worth ${peso(r.valueMinor)} as cashback</div>
        <button class="btn btn-lime btn-block" style="margin-top:14px" id="redeem"${canRedeem ? '' : ' disabled'}>${canRedeem ? 'Get cashback' : `Redeem from ${r.minRedeem} points`}</button>
      </div>
      <div class="m-sec"><h4>How to earn</h4></div>
      <div class="group-list">
        <div class="setting"><span class="tile lime">${icon('i-trend-up')}</span><div style="flex:1"><div class="t">${r.pointsPer100} point for every ₱100</div><div class="s">On card, QR, bill and load payments</div></div></div>
        <div class="setting"><span class="tile amber">${icon('i-gift')}</span><div style="flex:1"><div class="t">${r.minRedeem} points = ${peso(r.minRedeem * r.pointValueMinor)}</div><div class="s">Cashback goes straight to your account</div></div></div>
        <div class="setting"><span class="tile blue">${icon('i-info')}</span><div style="flex:1"><div class="t">Returned purchases</div><div class="s">Points from a reversed or refunded payment are removed</div></div></div>
      </div>
      ${r.cashbackTotalMinor ? `<div class="faint" style="font-size:12px;margin-top:10px;text-align:center">You have received ${peso(r.cashbackTotalMinor)} cashback so far.</div>` : ''}
      <div class="m-sec"><h4>History</h4></div>
      ${r.history.length ? `<div class="list">${r.history.map(h => { const k = KIND[h.kind] || KIND.earn; const to = h.sourceTransactionId || h.cashbackTransactionId; return `<div class="txn"${to ? ` role="button" tabindex="0" data-go="/tx/${esc(to)}"` : ' style="cursor:default"'}><span class="tile ${k[1]}">${icon(k[0])}</span><div class="txn-main"><div class="txn-name">${esc(h.description)}</div><div class="txn-meta">${meta(h.createdAt)}</div></div><div class="txn-end"><div class="amt ${h.points > 0 ? 'pos' : 'neg'} num">${h.points > 0 ? '+' : ''}${h.points} pts</div></div></div>`; }).join('')}</div>`
        : emptyState({ il: 'ml-no-activity', title: 'No points yet', text: 'Pay with your card, QR, bills or load to start earning.' })}`;
  },
  mount(ctx) {
    const b = $('#redeem', ctx.el); if (!b) return;
    b.onclick = async () => {
      const [r, accounts] = await Promise.all([api.get('/api/rewards'), api.get('/api/accounts')]);
      const usable = accounts.filter(a => a.type !== 'goal' && a.status === 'active');
      const max = r.points;
      const s = sheet(`<div style="font-size:16px;font-weight:500">Get cashback</div><div class="faint" style="font-size:12px;margin:4px 0 12px">You have ${max.toLocaleString('en-PH')} points. ${r.minRedeem} points = ${peso(r.minRedeem * r.pointValueMinor)}.</div>
        <label class="field"><span class="field-label">Points to use</span><input class="input num" id="pts" type="number" inputmode="numeric" min="${esc(r.minRedeem)}" max="${max}" step="1" value="${max}"></label>
        <div class="num" style="font-size:26px;font-weight:500;text-align:center;margin-top:12px" id="cash">${peso(max * r.pointValueMinor)}</div>
        <label class="field" style="margin-top:8px"><span class="field-label">Send cashback to</span><select class="input" id="to">${usable.map(a => `<option value="${esc(a.id)}">${esc(a.nickname)}</option>`).join('')}</select></label>
        <button class="btn btn-lime btn-block btn-lg" style="margin-top:14px" id="go">Redeem</button>`);
      const pts = $('#pts', s.el), cash = $('#cash', s.el);
      pts.oninput = () => { const v = Math.floor(+pts.value || 0); cash.textContent = peso(Math.max(0, v) * r.pointValueMinor); };
      const key = newKey('rw');
      $('#go', s.el).onclick = async () => {
        const v = Math.floor(+pts.value || 0);
        if (v < r.minRedeem) return toast(`Use at least ${r.minRedeem} points.`, 'neg');
        if (v > max) return toast(`You have ${max} points.`, 'neg');
        try {
          const out = await api.post('/api/rewards/redeem', { points: v, accountId: $('#to', s.el).value }, { idem: key });
          s.close(); S.cache.dash = null;
          toast(`${peso(out.cashbackMinor)} cashback added`, 'pos'); ctx.refresh();
        } catch (e) { toast(e.message, 'neg'); }
      };
    };
  }
});
