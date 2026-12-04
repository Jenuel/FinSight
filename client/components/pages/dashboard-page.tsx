'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFinance } from '@/lib/context';
import { BASE_CURRENCY, formatMoney, sumMoney, todayIso } from '@/lib/money';
import { cashBase, isCashflow, netWorthBase } from '@/lib/ledger';
import { TabId, categoryName, dayLabel, lastExportLabel } from '@/lib/design';
import { Holding } from '@/lib/types';
import { WarnIcon } from '@/components/ui/bits';
import { useLedgerModals } from '@/components/ledger-modals';

/**
 * Markup follows the design's Dashboard. Motion kept from client/:
 *   root                    animate-fade-in
 *   period buttons          .cftabs (all 150ms)
 *   money-sits legend rows  hover background, transition-colors
 *   cash-flow fills         .cffill (all 500ms)
 *   Passbook rows           hover background, transition-colors (.ledger tr.click td)
 * Design motion on new elements: allocation bar (.gx), "Needs a look" rows (.todo-row, .todo-dot).
 */
export function DashboardPage({ onTabChange }: { onTabChange: (tab: TabId) => void }) {
  const { state, getNetWorthSeries, getHoldings, dataVersion } = useFinance();
  const { openTransaction } = useLedgerModals();
  const [currentTimestamp] = useState(() => Date.now());
  const [periodMode, setPeriodMode] = useState<'month' | '30d'>('month');
  const [nwStart, setNwStart] = useState<{ date: string; value: number } | null>(null);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  // The change line and the stale-price check are extras, so a failure doesn't
  // block the page, but it is shown under "Needs a look" with a retry instead
  // of silently leaving them out.
  const [nwError, setNwError] = useState<string | null>(null);
  const [holdingsError, setHoldingsError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  const stats = useMemo(() => {
    const today = todayIso();
    const isMonth = periodMode === 'month';
    const start = isMonth
      ? `${today.slice(0, 8)}01`
      : new Date(currentTimestamp - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    // Income and spending only (transfers and trades excluded), in PHP.
    let dIn = 0;
    let dOut = 0;
    const missing: { currency: string; date: string }[] = [];
    for (const t of state.transactions) {
      if (!isCashflow(t)) continue;
      if (t.amountBase === null || t.amountBase === undefined) {
        const account = state.accounts.find((a) => a.id === t.accountId);
        missing.push({ currency: account?.currency ?? BASE_CURRENCY, date: t.date.slice(0, 10) });
        continue;
      }
      const d = t.date.slice(0, 10);
      if (d < start || d > today) continue;
      if (t.type === 'income') dIn = sumMoney([dIn, t.amountBase]);
      else dOut = sumMoney([dOut, t.amountBase]);
    }
    const firstMiss = missing.slice().sort((a, b) => (a.date > b.date ? 1 : -1))[0];
    const rangeTxt = isMonth ? `${dayLabel(start)} so far` : `${dayLabel(start)} – ${dayLabel(today)}`;
    const recent = [...state.transactions]
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .slice(0, 7);
    return { dIn, dOut, net: sumMoney([dIn, -dOut]), missing, firstMiss, rangeTxt, recent };
  }, [state, currentTimestamp, periodMode]);

  const nw = netWorthBase(state.accounts);

  // Net worth at the end of last month, for the "since" line on the band.
  useEffect(() => {
    let cancelled = false;
    const now = new Date(currentTimestamp);
    const end = new Date(now.getFullYear(), now.getMonth(), 0);
    const iso = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
    getNetWorthSeries({ from: iso, to: iso, interval: 'day' })
      .then((series) => {
        if (cancelled) return;
        const point = series.points.find((p) => p.complete) ?? series.points[0];
        if (point) setNwStart({ date: point.date, value: point.netWorth });
        setNwError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setNwError(err instanceof Error ? err.message : 'Could not load it.');
      });
    return () => { cancelled = true; };
  }, [getNetWorthSeries, currentTimestamp, dataVersion, retry]);

  useEffect(() => {
    let cancelled = false;
    getHoldings()
      .then((h) => {
        if (cancelled) return;
        setHoldings(h);
        setHoldingsError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setHoldingsError(err instanceof Error ? err.message : 'Could not load them.');
      });
    return () => { cancelled = true; };
  }, [getHoldings, dataVersion, retry]);

  const nwChange = nwStart ? sumMoney([nw.netWorth, -nwStart.value]) : null;
  const nwPct = nwStart && nwStart.value !== 0 && nwChange !== null ? (nwChange / Math.abs(nwStart.value)) * 100 : null;

  // Bar widths: the larger of in/out fills the track.
  const flowMax = Math.max(stats.dIn, stats.dOut, 1);
  const inW = `${Math.round((stats.dIn / flowMax) * 100)}%`;
  const outW = `${Math.round((stats.dOut / flowMax) * 100)}%`;

  // Where your money sits: every account with a positive PHP value, in list order.
  const spread = state.accounts.filter((a) => (a.currentValueBase ?? 0) > 0);
  const spreadTotal = Math.max(nw.assets, 1);

  const todos = useMemo(() => {
    const list: { key: string; color: string; title: string; sub: string; cta: string; go: () => void }[] = [];
    const again = () => setRetry((n) => n + 1);
    if (nwError) {
      list.push({ key: 'nw-error', color: '#C2571A', title: "Couldn't load the change since last month", sub: nwError, cta: 'Retry', go: again });
    }
    if (holdingsError) {
      list.push({ key: 'holdings-error', color: '#C2571A', title: "Couldn't check investment prices", sub: holdingsError, cta: 'Retry', go: again });
    }
    const today = new Date(currentTimestamp);
    const staleCutoff = new Date(currentTimestamp - 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    for (const h of holdings) {
      if (!(h.quantity > 0) || !h.priceDate || h.priceDate >= staleCutoff) continue;
      const days = Math.round((today.getTime() - Date.parse(h.priceDate)) / 864e5);
      list.push({
        key: `px-${h.accountId}-${h.securityId}`,
        color: '#D97A1E',
        title: h.priceSource === 'trade' ? `${h.symbol} uses its last trade price` : `${h.symbol} price is ${days} days old`,
        sub: `Last price ${dayLabel(h.priceDate)}`,
        cta: 'Update',
        go: () => onTabChange('investments'),
      });
    }
    const pending = state.transactions.filter((t) => !t.isAdjustment && (t.reconciliationStatus ?? 'pending') === 'pending');
    if (pending.length > 0) {
      const byAccount = new Map<string, number>();
      for (const t of pending) byAccount.set(t.accountId, (byAccount.get(t.accountId) ?? 0) + 1);
      const topId = [...byAccount.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const top = state.accounts.find((a) => a.id === topId);
      list.push({
        key: 'pending',
        color: '#2A6699',
        title: `${pending.length} pending transaction${pending.length === 1 ? '' : 's'}`,
        sub: `Reconcile ${top?.name ?? 'an account'} to clear them`,
        cta: 'Reconcile',
        go: () => onTabChange('reconcile'),
      });
    }
    list.push({ key: 'backup', color: '#8C9A94', title: 'Back up your data', sub: lastExportLabel(), cta: 'Export', go: () => onTabChange('data') });
    return list;
  }, [state, holdings, nwError, holdingsError, currentTimestamp, onTabChange]);

  const net = stats.net;

  return (
    <div className="col animate-fade-in" style={{ gap: 20 }}>
      <section className="band ruled" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '22px 32px' }}>
        <div className="col" style={{ gap: 6 }}>
          <span className="mute" style={{ fontSize: 13 }}>Net worth in PHP</span>
          <span className="mono" style={{ fontSize: 'clamp(30px, 3.6vw, 42px)', fontWeight: 600, letterSpacing: '-.03em', lineHeight: 1.05 }}>{formatMoney(nw.netWorth)}</span>
          {nwChange !== null && nwStart && (
            <span style={{ fontSize: 13.5 }}>
              <span style={{ color: nwChange >= 0 ? '#7CE0BC' : '#F2B38A', fontWeight: 600 }}>
                {formatMoney(nwChange, BASE_CURRENCY, { signed: true })}
                {nwPct !== null && ` (${Math.abs(nwPct).toFixed(1)}%)`}
              </span>{' '}
              <span className="mute">since {dayLabel(nwStart.date)}</span>
            </span>
          )}
        </div>
        <div className="col" style={{ gap: 6 }}>
          <span className="mute" style={{ fontSize: 13 }}>Cash on hand</span>
          <span className="mono" style={{ fontSize: 26, fontWeight: 600 }}>{formatMoney(cashBase(state.accounts))}</span>
          <span className="mute" style={{ fontSize: 13 }}>Bank, wallet and cash, minus cards</span>
        </div>
        <div className="col cflow" style={{ gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <span className="mute" style={{ fontSize: 13 }}>Cash flow · <span className="mono">{stats.rangeTxt}</span></span>
            <div className="cftabs" role="group" aria-label="Period">
              <button className={periodMode === 'month' ? 'on' : ''} aria-pressed={periodMode === 'month'} onClick={() => setPeriodMode('month')}>This month</button>
              <button className={periodMode === '30d' ? 'on' : ''} aria-pressed={periodMode === '30d'} onClick={() => setPeriodMode('30d')}>30 days</button>
            </div>
          </div>
          <div className="cfbar">
            <span className="cfk">In</span>
            <span className="cftrack"><span className="cffill" style={{ width: inW, background: '#7CE0BC' }} /></span>
            <span className="mono cfv" style={{ color: '#7CE0BC' }}>{formatMoney(stats.dIn)}</span>
          </div>
          <div className="cfbar">
            <span className="cfk">Out</span>
            <span className="cftrack"><span className="cffill" style={{ width: outW, background: '#F2B38A' }} /></span>
            <span className="mono cfv">{formatMoney(stats.dOut)}</span>
          </div>
          <div className="row" style={{ justifyContent: 'space-between', gap: 10, borderTop: '1px dashed rgba(255,255,255,.18)', paddingTop: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>
              <span className="mono" style={{ color: net >= 0 ? '#7CE0BC' : '#F2B38A' }}>{net >= 0 ? '+' : '−'}{formatMoney(Math.abs(net))}</span>{' '}
              <span className="mute" style={{ fontWeight: 500 }}>{net >= 0 ? 'kept after spending' : 'more out than in'}</span>
            </span>
            <span className="mute" style={{ fontSize: 12 }}>Excludes transfers and trades</span>
          </div>
        </div>
      </section>

      {stats.missing.length > 0 && (
        <button onClick={() => onTabChange('net-worth')} className="row" style={{ textAlign: 'left', background: 'var(--warn-bg)', color: 'var(--warn)', border: 0, borderRadius: 12, padding: '12px 16px', cursor: 'pointer', font: '500 14px var(--font-sans)', width: '100%' }}>
          <WarnIcon />
          <span className="grow">
            {stats.missing.length}{stats.missing.length === 1 ? ' transaction is' : ' transactions are'} left out of your totals.{' '}
            {stats.firstMiss && `${stats.firstMiss.currency} needs a rate on or before ${dayLabel(stats.firstMiss.date, true)}.`}
          </span>
          <span style={{ fontWeight: 700, textDecoration: 'underline' }}>Add the rate</span>
        </button>
      )}

      <section className="card col" style={{ gap: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h2 className="h" style={{ fontSize: 18 }}>Where your money sits</h2>
          <span className="hint">Each account in its own currency</span>
        </div>
        <div style={{ display: 'flex', height: 18, borderRadius: 6, overflow: 'hidden', gap: 2 }}>
          {spread.map((a) => (
            <div key={a.id} className="gx" title={a.name} style={{ background: a.color, width: `${(((a.currentValueBase ?? 0) / spreadTotal) * 100).toFixed(2)}%` }} />
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '12px 20px' }}>
          {state.accounts.map((account) => {
            const ledger = account.valuationMode === 'ledger';
            const native = ledger
              ? formatMoney(account.balance, account.currency)
              : account.currentValueBase === null ? 'No FX rate yet' : formatMoney(account.currentValueBase);
            return (
              // Legend rows keep client/'s hover background (transition-colors); the
              // negative margin keeps the design's spacing.
              <div key={account.id} className="row hover:bg-[var(--paper2)] transition-colors" style={{ gap: 10, alignItems: 'flex-start', margin: '-4px -6px', padding: '4px 6px', borderRadius: 8 }}>
                <span className="dot" style={{ background: account.color, marginTop: 5 }} />
                <div className="col grow">
                  <span style={{ fontWeight: 600 }}>{account.name}</span>
                  <span className={`mono ${(account.currentValueBase ?? 0) < 0 ? 'loss' : ''}`} style={{ fontSize: 13.5 }}>{native}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="g21">
        <section className="card col" style={{ gap: 6 }}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
            <h2 className="h" style={{ fontSize: 18 }}>Passbook</h2>
            <button className="btn ghost sm" onClick={() => onTabChange('transactions')}>Open transactions</button>
          </div>
          {stats.recent.length === 0 && <p className="mute" style={{ padding: '24px 0' }}>No transactions yet. Log one with the bar above.</p>}
          <div className="scroll">
            <table className="ledger" style={{ minWidth: 520 }}>
              <thead><tr><th>Date</th><th>Particulars</th><th className="r">Out</th><th className="r">In</th></tr></thead>
              <tbody>
                {stats.recent.map((txn) => {
                  const account = state.accounts.find((acc) => acc.id === txn.accountId);
                  const amount = formatMoney(txn.amount, account?.currency, { absolute: true });
                  return (
                    <tr key={txn.id} className="click" onClick={() => openTransaction(txn)}>
                      <td className="mono mute" style={{ whiteSpace: 'nowrap' }}>{dayLabel(txn.date)}</td>
                      <td>
                        <div className="col">
                          <span style={{ fontWeight: 600 }}>{txn.description}</span>
                          <span className="mute" style={{ fontSize: 12.5 }}>{categoryName(txn.category)} · {account?.name ?? 'Deleted account'}</span>
                        </div>
                      </td>
                      <td className="num">{txn.type === 'expense' ? amount : ''}</td>
                      <td className="num pos">{txn.type === 'income' ? amount : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card col" style={{ gap: 4 }}>
          <h2 className="h" style={{ fontSize: 18, marginBottom: 4 }}>Needs a look</h2>
          <div className="col">
            {todos.map((d) => (
              <div key={d.key} className="lrow todo-row">
                <span className="dot todo-dot" style={{ background: d.color }} />
                <div className="grow col">
                  <span style={{ fontWeight: 600 }}>{d.title}</span>
                  <span className="mute" style={{ fontSize: 12.5 }}>{d.sub}</span>
                </div>
                <button className="btn ghost sm" onClick={d.go}>{d.cta}</button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
