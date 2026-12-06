'use client';

import { useState } from 'react';
import { useFinance } from '@/lib/context';
import { formatMoney, fromCents, parseMoney, sumMoney, toCents, todayIso } from '@/lib/money';
import { accountKind, dayLabel } from '@/lib/design';
import { closedSessions, dayAfter, ledgerBalanceBefore, reopenable } from '@/lib/reconciliation';
import { Sheet } from '@/components/ui/modal';
import { useAction, useToast } from '@/components/ui/bits';

const signed = (type: string, amount: number) => (type === 'income' ? amount : -amount);
/** A typed statement balance: digits with optional sign, thousands commas and decimals. */
const STATEMENT_RE = /^[+-]?(\d[\d,]*)?(\.\d*)?$/;

/**
 * The design's Reconcile screen. New in the redesign; it reuses client/'s
 * existing motion (cards, buttons, inputs, modal) and adds none of its own.
 */
export function ReconcilePage() {
  const { state, startReconciliation, closeReconciliation, discardReconciliation, reopenReconciliation } = useFinance();
  const say = useToast();
  const { run, busy } = useAction();
  const accounts = state.accounts.filter((a) => ['cash', 'liab'].includes(accountKind(a.type)));
  const today = todayIso();
  const [picked, setPicked] = useState('');
  // Empty until the user picks a date: then the suggestion below applies.
  const [fromPick, setFrom] = useState('');
  const [to, setTo] = useState(today);
  const [stmt, setStmt] = useState('');
  const [confirm, setConfirm] = useState<null | 'close' | 'discard'>(null);
  const [reopenId, setReopenId] = useState<string | null>(null);

  // Each account can have its own open session (REC-08). The page works on
  // one account at a time: the one picked, else the first with an open
  // session, else the first account.
  const openSessions = state.reconciliations.filter((r) => r.status === 'open');
  const acct = accounts.some((a) => a.id === picked) ? picked : (openSessions[0]?.accountId ?? accounts[0]?.id ?? '');
  const pick = (id: string) => { setPicked(id); setStmt(''); setFrom(''); };
  const firstFree = accounts.find((a) => !openSessions.some((r) => r.accountId === a.id));
  // A period can be reconciled once, so suggest starting this month or the
  // day after the last closed period, whichever is later.
  const lastEnd = closedSessions(state.reconciliations, acct)[0]?.periodEnd;
  const monthStart = `${today.slice(0, 8)}01`;
  const from = fromPick || (lastEnd && dayAfter(lastEnd) > monthStart ? dayAfter(lastEnd) : monthStart);

  const open = openSessions.find((r) => r.accountId === acct);
  const openAcct = open ? state.accounts.find((a) => a.id === open.accountId) : undefined;
  const cur = openAcct?.currency ?? 'PHP';

  const view = (() => {
    if (!open) return null;
    const end = open.periodEnd ?? today;
    const per = state.transactions.filter((t) => t.accountId === open.accountId && !t.isAdjustment && t.date.slice(0, 10) >= open.periodStart && t.date.slice(0, 10) <= end);
    // The opening is read from the ledger now, as the server's close() reads
    // it again, so a row logged for an earlier day since the session opened
    // shows here before the close books anything.
    const opening = openAcct ? ledgerBalanceBefore(openAcct.balance, state.transactions, openAcct.id, open.periodStart) : open.openingBalance;
    // Every row in the period counts, back-dated rows and adjustments too, as
    // the server's close() counts them: the expected balance is the ledger's
    // balance at the period end, so a close makes the ledger match the statement.
    const inPeriod = state.transactions.filter((t) => t.accountId === open.accountId && t.date.slice(0, 10) >= open.periodStart && t.date.slice(0, 10) <= end);
    const expected = sumMoney([opening, ...inPeriod.map((t) => signed(t.type, t.amount))]);
    const pend = per.filter((t) => (t.reconciliationStatus ?? 'pending') === 'pending');
    return { end, per, opening, expected, pend };
  })();

  const hasStmt = /\d/.test(stmt) && STATEMENT_RE.test(stmt.trim());
  const stmtVal = hasStmt ? parseMoney(stmt) : 0;
  const v = view && hasStmt ? fromCents(toCents(stmtVal) - toCents(view.expected)) : 0;

  const start = async () => {
    if (!acct) return say('Add a cash or card account first.');
    if (from > to) return say('The period has to end after it starts.');
    // The opening balance isn't sent: the server reads it from the ledger
    // (and refuses a period that overlaps a closed one).
    await run(() => startReconciliation({ accountId: acct, periodStart: from, periodEnd: to }), say);
    setStmt('');
  };

  const vText = !hasStmt
    ? 'Type the closing balance from your statement.'
    : v === 0
      ? `Your ledger matches the statement. Closing clears ${view?.per.length ?? 0} transactions with no adjustment.`
      : `Your statement shows ${formatMoney(Math.abs(v), cur)}${v > 0 ? ' more' : ' less'} than your ledger. Closing books a ${formatMoney(v, cur, { signed: true })} adjustment ${v > 0 ? '(money in)' : '(money out)'}.`;
  const vColor = !hasStmt ? 'var(--mute)' : v === 0 ? 'var(--acc)' : 'var(--warn)';
  const vBg = !hasStmt ? 'var(--paper2)' : v === 0 ? 'var(--soft)' : 'var(--warn-bg)';

  const past = state.reconciliations.filter((r) => r.status === 'closed');
  // Only an account's latest closed session can be reopened (a later one's
  // opening includes its adjustment), and only with no session open.
  const canReopen = new Set(
    [...new Set(past.map((r) => r.accountId))].map((id) => reopenable(state.reconciliations, id)?.id).filter(Boolean),
  );
  const reopening = reopenId ? past.find((r) => r.id === reopenId) : undefined;
  const reopeningAcct = reopening ? state.accounts.find((a) => a.id === reopening.accountId) : undefined;

  return (
    <div className="col animate-fade-in" style={{ gap: 20 }}>
      {openSessions.length > 0 && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="lbl">Open sessions</span>
          {openSessions.map((r) => {
            const a = state.accounts.find((x) => x.id === r.accountId);
            const on = r.accountId === acct;
            return (
              <button key={r.id} className={on ? 'btn sm' : 'btn ghost sm'} aria-pressed={on} onClick={() => pick(r.accountId)}>
                {a?.name ?? 'Deleted account'}
              </button>
            );
          })}
        </div>
      )}

      {!open && (
        <section className="card col" style={{ gap: 14 }}>
          <div className="col" style={{ gap: 2 }}>
            <h2 className="h" style={{ fontSize: 18 }}>Start a reconciliation</h2>
            <p className="hint">Compare one account with its statement for a period. The opening balance is your ledger&apos;s balance the day before the period starts. Each account can have one open session, and each day can be reconciled once.</p>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end' }}>
            <div className="fld"><label htmlFor="rc-acct">Account</label>
              <select id="rc-acct" className="in" value={acct} onChange={(e) => pick(e.target.value)}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{openSessions.some((r) => r.accountId === a.id) ? ' (open session)' : ''}</option>)}
              </select>
            </div>
            <div className="fld"><label htmlFor="rc-from">From</label><input id="rc-from" className="in" type="date" value={from} max={todayIso()} onChange={(e) => setFrom(e.target.value)} /></div>
            <div className="fld"><label htmlFor="rc-to">To</label><input id="rc-to" className="in" type="date" value={to} max={todayIso()} onChange={(e) => setTo(e.target.value)} /></div>
            <button className="btn" onClick={start} disabled={busy}>Start session</button>
          </div>
        </section>
      )}

      {open && view && (
        <section className="card col" style={{ gap: 18, border: '1.5px solid var(--ink)' }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div className="col">
              <span className="stamp st-transfer" style={{ alignSelf: 'flex-start' }}>Open session</span>
              <h2 className="h" style={{ fontSize: 22, marginTop: 8 }}>{openAcct?.name ?? 'Deleted account'}</h2>
              <span className="mono mute">{dayLabel(open.periodStart, true)} – {dayLabel(view.end, true)}</span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              {firstFree && <button className="btn ghost sm" onClick={() => pick(firstFree.id)}>Start another</button>}
              <button className="btn ghost sm" onClick={() => setConfirm('discard')} disabled={busy}>Discard session</button>
            </div>
          </div>
          <div className="g3">
            <div className="col" style={{ gap: 2, padding: 14, background: 'var(--paper2)', borderRadius: 12 }}>
              <span className="lbl">Opening balance</span>
              <span className="mono" style={{ fontSize: 20, fontWeight: 600 }}>{formatMoney(view.opening, cur)}</span>
              <span className="hint">Your ledger before {dayLabel(open.periodStart, true)}</span>
            </div>
            <div className="col" style={{ gap: 2, padding: 14, background: 'var(--paper2)', borderRadius: 12 }}>
              <span className="lbl">Ledger says</span>
              <span className="mono" style={{ fontSize: 20, fontWeight: 600 }}>{formatMoney(view.expected, cur)}</span>
              <span className="hint">Opening plus this period&apos;s entries</span>
            </div>
            <div className="fld" style={{ padding: 14, background: 'var(--paper2)', borderRadius: 12 }}>
              <label htmlFor="rc-stmt">Statement says</label>
              <input id="rc-stmt" className="in mono" inputMode="decimal" placeholder="Type the closing balance" value={stmt} onChange={(e) => setStmt(e.target.value)} style={{ fontSize: 18 }} />
            </div>
          </div>
          <div className="row" style={{ gap: 18, flexWrap: 'wrap', padding: 16, borderRadius: 12, background: vBg }}>
            <span className="stamp" style={{ fontSize: 16, padding: '8px 12px', transform: 'rotate(-6deg)', color: vColor }}>{!hasStmt ? 'Waiting' : v === 0 ? 'Balanced' : 'Off by'}</span>
            <div className="grow col" style={{ minWidth: 220 }}>
              <span className="mono" style={{ fontSize: 20, fontWeight: 600, color: vColor }}>{hasStmt ? (v === 0 ? 'No difference' : formatMoney(v, cur, { signed: true })) : '—'}</span>
              <span style={{ fontSize: 14 }}>{vText}</span>
            </div>
            <button className="btn" onClick={() => setConfirm('close')} disabled={!hasStmt || busy}>Close session</button>
          </div>
          <div className="col" style={{ gap: 4 }}>
            <p className="lbl">Still pending in this period ({view.pend.length})</p>
            {view.pend.length === 0 && <p className="mute" style={{ padding: '8px 0' }}>Nothing pending. Everything in the period will be marked cleared.</p>}
            {view.pend.map((t) => (
              <div key={t.id} className="lrow">
                <span className="mono mute" style={{ width: 56 }}>{dayLabel(t.date)}</span>
                <span className="grow" style={{ fontWeight: 600 }}>{t.description}</span>
                <span className="stamp st-pending">Pending</span>
                <span className="mono" style={{ width: 120, textAlign: 'right' }}>{formatMoney(signed(t.type, t.amount), cur, { signed: true })}</span>
              </div>
            ))}
            <p className="hint" style={{ marginTop: 6 }}>Missing something from the statement? Log it with the bar at the top first, then close.</p>
          </div>
        </section>
      )}

      <section className="card col" style={{ gap: 8 }}>
        <h2 className="h" style={{ fontSize: 18 }}>Past sessions</h2>
        <div className="scroll">
          <table className="ledger" style={{ minWidth: 760 }}>
            <thead><tr><th>Account</th><th>Period</th><th className="r">Opening</th><th className="r">Expected</th><th className="r">Actual</th><th className="r">Variance</th><th>Closed</th><th /></tr></thead>
            <tbody>
              {past.map((r) => {
                const a = state.accounts.find((x) => x.id === r.accountId);
                const c = a?.currency ?? 'PHP';
                const variance = r.variance ?? 0;
                return (
                  <tr key={r.id}>
                    <td style={{ fontWeight: 600 }}>{a?.name ?? 'Deleted'}</td>
                    <td className="mono mute">{dayLabel(r.periodStart)} – {r.periodEnd ? dayLabel(r.periodEnd, true) : ''}</td>
                    <td className="num">{formatMoney(r.openingBalance, c)}</td>
                    <td className="num">{formatMoney(r.expectedBalance, c)}</td>
                    <td className="num">{formatMoney(r.actualBalance, c)}</td>
                    <td className={`num ${variance === 0 ? 'pos' : 'loss'}`}>{variance === 0 ? '0.00' : formatMoney(variance, c, { signed: true })}</td>
                    <td><span className={`stamp ${variance === 0 ? 'st-cleared' : 'st-adjusted'}`}>{variance === 0 ? 'Balanced' : 'Adjusted'}{r.closedAt ? ` ${dayLabel(r.closedAt.slice(0, 10))}` : ''}</span></td>
                    <td>{canReopen.has(r.id) && <button className="btn link sm" onClick={() => setReopenId(r.id)} disabled={busy}>Reopen</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <Sheet
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        id="cf-title"
        role="alertdialog"
        closable={false}
        maxWidth={440}
        title={confirm === 'discard' ? 'Discard this session?' : 'Close the reconciliation?'}
        description={
          confirm === 'discard'
            ? 'Nothing is cleared or adjusted.'
            : v === 0
              ? `Marks ${view?.per.length ?? 0} transactions in the period as cleared. No adjustment is needed. Entries in the period are then locked until you reopen it.`
              : `Books a ${formatMoney(v, cur, { signed: true })} adjustment ${v > 0 ? 'into ' : 'out of '}${openAcct?.name ?? 'the account'} and marks ${view?.per.length ?? 0} transactions as cleared. Entries in the period are then locked until you reopen it.`
        }
        footer={
          <>
            <button className="btn ghost" onClick={() => setConfirm(null)}>Cancel</button>
            <button
              className={confirm === 'discard' ? 'btn danger' : 'btn'}
              disabled={busy}
              onClick={async () => {
                if (!open) return;
                const which = confirm;
                setConfirm(null);
                if (which === 'discard') await run(() => discardReconciliation(open.id), say, 'Session discarded');
                else {
                  const ok = await run(() => closeReconciliation(open.id, stmtVal), say, v === 0 ? 'Balanced and closed' : `Closed with a ${formatMoney(v, cur, { signed: true })} adjustment`);
                  if (ok) setStmt('');
                }
              }}
            >
              {confirm === 'discard' ? 'Discard' : 'Close session'}
            </button>
          </>
        }
      />

      <Sheet
        open={reopening !== undefined}
        onClose={() => setReopenId(null)}
        id="ro-title"
        role="alertdialog"
        closable={false}
        maxWidth={440}
        title="Reopen this reconciliation?"
        description={
          reopening
            ? `${reopening.variance ? `Its ${formatMoney(reopening.variance, reopeningAcct?.currency ?? 'PHP', { signed: true })} adjustment is deleted and ` : ''}`
              + `the entries from ${dayLabel(reopening.periodStart, true)} to ${reopening.periodEnd ? dayLabel(reopening.periodEnd, true) : 'today'} go back to pending, `
              + 'so you can change them and close it again.'
            : ''
        }
        footer={
          <>
            <button className="btn ghost" onClick={() => setReopenId(null)}>Cancel</button>
            <button
              className="btn"
              disabled={busy}
              onClick={async () => {
                const id = reopenId;
                setReopenId(null);
                if (!id || !reopening) return;
                if (await run(() => reopenReconciliation(id), say, 'Reconciliation reopened')) pick(reopening.accountId);
              }}
            >
              Reopen
            </button>
          </>
        }
      />
    </div>
  );
}
