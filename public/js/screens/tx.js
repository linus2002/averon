// Shared transaction result (success / pending / failed) and receipt / detail screens.
import { route, api, S, go, goRoot, topbar, toast, dialog } from '../app.js';
import { $, icon, esc, peso, amtText, il, tparts, txSigned, TYPE_LABEL, copy } from '../kit.js';

/** Call after any money movement: showResult(tx, { title, doneTo, extraHtml, headline?, text?, tag? }).
 *  headline / text / tag ([class, label]) replace the status wording whatever the status (e.g. an
 *  over-the-counter cash-in code that is not paid yet). */
export function showResult(tx, opts = {}) {
  S.flow.result = { tx, ...opts };
  go('/result', { replace: true });
}

const STATE = {
  completed: ['ml-success', 'Successful', 'tag-pos'], failed: ['ml-error', 'Failed', 'tag-neg'], cancelled: ['ml-error', 'Cancelled', 'tag-neg'],
  pending: ['ml-loading', 'Pending', 'tag-warn'], processing: ['ml-loading', 'Processing', 'tag-warn'], authorized: ['ml-loading', 'Processing', 'tag-warn'],
  reversed: ['ml-success', 'Reversed', 'tag-info'], refunded: ['ml-success', 'Refunded', 'tag-info']
};
const heading = t => ({
  completed: t.direction === 'credit' ? 'Money added' : 'Payment successful',
  failed: 'Payment failed', cancelled: 'Payment cancelled',
  pending: t.riskDecision === 'review' ? 'Under review' : 'Payment pending',
  processing: 'On its way', authorized: 'On its way'
}[t.status] || 'Transaction');
const explain = t => ({
  failed: t.failureReason || 'The payment did not go through. Any held funds were released back to your account.',
  pending: t.riskDecision === 'review' ? 'For your protection our team is checking this payment. The amount is on hold and will be released if it is not approved.' : 'We are waiting for confirmation. Funds are on hold.',
  processing: t.rail === 'pesonet' ? 'PESONet transfers are credited in batches on banking days. We will notify you once it lands.' : 'The receiving bank is confirming. We will notify you when it is done.'
}[t.status] || '');

route('/result', {
  cls: 'no-nav',
  render() {
    const r = S.flow.result;
    if (!r) { go('/home', { replace: true }); return ''; }
    const t = r.tx, st = r.tag ? ['ml-success', r.tag[1], r.tag[0]] : STATE[t.status] || STATE.processing;
    const signed = txSigned(t);
    // The headline is the amount the customer chose (as on the review); a fee is its own row (audit L6).
    const big = t.direction === 'debit' ? t.amountMinor : Math.abs(signed);
    const text = r.text ?? explain(t);
    return `<div class="stack" style="align-items:center;text-align:center;margin-top:24px">
        ${il(st[0], 'width:210px;height:158px')}
        <span class="tag ${st[2]}" style="margin-top:6px">${st[1]}</span>
        <div style="font-size:19px;font-weight:500;margin-top:12px">${esc(r.headline || (r.title && t.status === 'completed' ? r.title : heading(t)))}</div>
        <div class="num" style="font-size:34px;font-weight:500;letter-spacing:-.02em;margin-top:6px">${peso(big)}</div>
        <div class="faint" style="font-size:12px;margin-top:2px">${t.direction === 'credit' ? 'from' : 'to'} ${esc(t.counterpartyName || '')}${t.counterpartyDetail ? ` · ${esc(t.counterpartyDetail)}` : ''}</div>
        ${text ? `<p class="muted" style="font-size:12.5px;margin-top:12px;max-width:280px">${esc(text)}</p>` : ''}
      </div>
      ${r.extraHtml || ''}
      <div class="list" style="margin-top:18px">
        <div class="sum-row"><span class="tile">${icon('i-receipt')}</span><div class="txn-main"><div class="txn-name">Reference</div><div class="txn-meta num">${esc(t.reference)}</div></div><button class="ib ib-sm ib-plain" aria-label="Copy reference" id="copyRef">${icon('i-copy')}</button></div>
        ${t.feeMinor && t.type !== 'interest' ? `<div class="sum-row"><span class="tile amber">${icon('i-dollar')}</span><div class="txn-main"><div class="txn-name">Fee</div></div><span class="amt neg num">-${amtText(t.feeMinor, false)}</span></div>
        <div class="sum-row"><span class="tile violet">${icon('i-wallet')}</span><div class="txn-main"><div class="txn-name">${t.direction === 'debit' ? 'Total deducted' : 'You receive'}</div></div><span class="amt num">${peso(Math.abs(signed))}</span></div>` : ''}
      </div>
      <div class="grid grid-2" style="gap:10px;margin-top:16px"><button class="btn btn-dark btn-lg" data-go="/tx/${esc(t.id)}">Receipt</button><button class="btn btn-green btn-lg" id="done">Done</button></div>`;
  },
  mount(ctx) {
    const r = S.flow.result; if (!r) return;
    $('#copyRef', ctx.el).onclick = () => copy(r.tx.reference, 'Reference copied');
    $('#done', ctx.el).onclick = () => { S.flow.result = null; goRoot(r.doneTo || '/home'); };
  }
});

const RAIL = { lux: 'Averon transfer', own: 'Own accounts', instapay: 'InstaPay', pesonet: 'PESONet', qrph: 'QR Ph', biller: 'Bills payment', card: 'Debit card', otc: 'Over the counter', internal: 'Interest' };
function receiptText(t) {
  const [time, date] = tparts(t.createdAt);
  return [`${S.config.brandName} transaction receipt`, `${heading(t)} · ${STATE[t.status]?.[1] || t.status}`, `Amount: ${peso(t.amountMinor)}`, t.feeMinor ? `Fee: ${peso(t.feeMinor)}` : null,
    `${t.direction === 'credit' ? 'From' : 'To'}: ${t.counterpartyName || ''} ${t.counterpartyDetail || ''}`.trim(), `Channel: ${RAIL[t.rail] || t.rail}`, `Reference: ${t.reference}`, t.externalRef ? `Network ref: ${t.externalRef}` : null, `Date: ${date} ${time}`,
    S.config.sandbox ? 'Sandbox receipt, not a real transaction.' : null].filter(Boolean).join('\n');
}

route('/tx/:id', {
  title: 'Transaction details', refreshable: true,
  async render(ctx) {
    const t = await api.get('/api/transactions/' + ctx.params.id);
    ctx.tx = t;
    const st = STATE[t.status] || STATE.processing;
    const signed = txSigned(t);
    const noMove = ['failed', 'cancelled'].includes(t.status);   // nothing left the account (audit L8)
    const [time, date] = tparts(t.createdAt);
    const rows = [
      ['Status', `<span class="tag ${st[2]}">${st[1]}</span>`],
      ['Type', esc(TYPE_LABEL[t.type] || t.type)], ['Channel', esc(RAIL[t.rail] || t.rail || '')],
      [t.direction === 'credit' ? 'From' : 'To', `${esc(t.counterpartyName || '')}${t.counterpartyDetail ? `<div class="faint" style="font-size:11px">${esc(t.counterpartyDetail)}</div>` : ''}`],
      t.metadata?.bankName ? ['Bank', esc(t.metadata.bankName)] : null,
      t.source ? ['From account', `${esc(t.source.nickname)} <span class="faint">${esc(t.source.number)}</span>`] : null,
      t.dest?.nickname ? ['To account', `${esc(t.dest.nickname)} <span class="faint">${esc(t.dest.number)}</span>`] : null,
      ['Amount', peso(t.amountMinor)],
      t.feeMinor ? [t.type === 'interest' ? 'Withholding tax' : 'Fee', peso(t.feeMinor)] : null,
      t.direction === 'debit' ? ['Total', `<b style="font-weight:500">${peso(t.amountMinor + t.feeMinor)}</b>`] : null,
      t.bill ? ['Biller reference', esc(t.bill.reference)] : null, t.bill?.confirmation_code ? ['Biller confirmation', esc(t.bill.confirmation_code)] : null,
      t.metadata?.payCode ? ['Payment code', `<span class="num">${esc(t.metadata.payCode)}</span>`] : null,
      t.metadata?.claimCode ? ['Claim code', `<span class="num">${esc(t.metadata.claimCode)}</span>`] : null,
      t.purpose ? ['Purpose', esc(t.purpose)] : null, t.note ? ['Note', esc(t.note)] : null,
      ['Reference', `<span class="num">${esc(t.reference)}</span>`], t.externalRef ? ['Network reference', `<span class="num">${esc(t.externalRef)}</span>`] : null,
      ['Date', `<span class="num">${time} · ${date}</span>`], t.failureReason ? ['Reason', esc(t.failureReason)] : null
    ].filter(Boolean);
    return `${topbar('Transaction details', { right: `<button class="ib" aria-label="Share receipt" id="share">${icon('i-send')}</button>` })}
      <div class="m-card dot-grid" style="text-align:center;padding:22px 16px">
        <span class="tile ${noMove ? '' : signed > 0 ? 'soft-green green' : 'soft-red red'}" style="width:52px;height:52px;border-radius:50%;margin:0 auto">${icon(noMove ? 'i-x' : signed > 0 ? 'i-arrow-down-left' : 'i-arrow-up-right', 'ic ic-lg')}</span>
        <div class="num" style="font-size:30px;font-weight:500;letter-spacing:-.02em;margin-top:12px${noMove ? ';text-decoration:line-through;color:var(--text-3)' : ''}">${noMove ? '' : signed > 0 ? '+' : '-'}${peso(Math.abs(signed))}</div>
        <div class="faint" style="font-size:12px;margin-top:2px">${esc(heading(t))}</div>
      </div>
      <div class="m-card" style="margin-top:10px;padding:4px 16px">
        <div class="kv">${rows.map(r => `<div class="row" style="justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid var(--line);font-size:12.5px"><span class="faint">${r[0]}</span><span style="text-align:right">${r[1]}</span></div>`).join('')}</div>
      </div>
      ${t.events?.length ? `<div class="m-sec"><h4>Timeline</h4></div><div class="m-card" style="padding:12px 16px">${t.events.map(e => `<div class="row gap-10" style="padding:6px 0;font-size:12px"><span class="tile ${e.status === 'failed' ? 'red' : e.status === 'completed' ? 'green' : 'amber'}" style="width:26px;height:26px;border-radius:50%">${icon(e.status === 'failed' ? 'i-x' : 'i-check', 'ic ic-sm')}</span><span style="flex:1">${esc(STATE[e.status]?.[1] || e.status.charAt(0).toUpperCase() + e.status.slice(1))}${e.note === 'held_for_review' ? ' · security review' : e.note === 'awaiting_settlement' ? ' · awaiting bank' : ''}</span><span class="faint num">${tparts(e.createdAt)[0]}</span></div>`).join('')}</div>` : ''}
      <div class="stack gap-8" style="margin-top:14px">
        ${t.cancellable ? '<button class="btn btn-danger btn-block" id="cancelTx">Cancel this payment</button>' : ''}
        ${S.config.sandbox && t.type === 'cash_in' && t.rail === 'otc' && t.status === 'pending' ? '<button class="btn btn-dark btn-block" id="otcConfirm">Sandbox: simulate payment at the counter</button>' : ''}
        <button class="btn btn-dark btn-block" id="shareBtn">${icon('i-send', 'ic ic-sm')}Share receipt</button>
        <button class="btn btn-ghost btn-block" data-go="/support/new?tx=${esc(t.id)}">Report a problem with this transaction</button>
      </div>`;
  },
  mount(ctx) {
    const t = ctx.tx;
    const share = async () => {
      const text = receiptText(t);
      try { if (navigator.share) { await navigator.share({ title: 'Transaction receipt', text }); return; } } catch (e) { if (e.name === 'AbortError') return; }
      copy(text, 'Receipt copied to clipboard');
    };
    $('#share', ctx.el).onclick = share; $('#shareBtn', ctx.el).onclick = share;
    const c = $('#cancelTx', ctx.el);
    if (c) c.onclick = async () => {
      if (!await dialog({ title: 'Cancel this payment?', text: 'The held amount goes back to your available balance right away.', confirm: 'Cancel payment', cancel: 'Keep it' })) return;
      try { await api.post(`/api/transactions/${t.id}/cancel`); toast('Payment cancelled. Funds released.', 'pos'); ctx.refresh(); } catch (e) { toast(e.message, 'neg'); }
    };
    const o = $('#otcConfirm', ctx.el);
    if (o) o.onclick = async () => { try { await api.post(`/api/sandbox/otc-confirm/${t.id}`); toast('Cash in received', 'pos'); ctx.refresh(); } catch (e) { toast(e.message, 'neg'); } };
  }
});
