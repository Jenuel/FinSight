'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFinance } from '@/lib/context';
import { BASE_CURRENCY, formatMoney, sumMoney } from '@/lib/money';
import { cashBase, cashflowInBase, inBaseCurrency, isLedgerAccount } from '@/lib/ledger';
import { categoryColor, categoryName, dayLabel } from '@/lib/design';

/*
 * Markup follows the design's Analytics screen. Motion kept from client/:
 *   mount skeleton           root animate-fade-in + animate-pulse blocks
 *   root                     animate-fade-in
 *   month nav buttons (x4)   transition-all (on .btn ghost sm)
 *   summary figures          key={summary month} + animate-fade-in (replays on month change)
 *   category mix             was a donut (600ms ease-out, keyed by month): now the design's
 *                            stacked bar, .rc-mix 600ms ease-out, keyed by month
 *   ranked category rows     hover bg, transition-colors
 *   ranked category bars     transition-all duration-500
 *   largest expense rows     hover bg + border, transition-colors
 *   group buttons            .seg button (all 150ms)
 *   money in and out bars    were recharts bars (600ms): .rc-bar 600ms, keyed by Day/Month/Year
 *   cash balance history     was a recharts area keyed by mode (500ms): .rc-area 500ms, keyed by Day/Month/Year
 * The page's separate "spending over time" chart and its own Day/Month/Year toggle are
 * folded into "Money in and out over time", as in the design.
 */

type Group = 'day' | 'month' | 'year';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const iso = (d: Date) => `${ym(d)}-${String(d.getDate()).padStart(2, '0')}`;
const mLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
function mShift(m: string, k: number) {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + k, 1);
  return ym(d);
}

/** The design's chart geometry: evenly spaced points, padded top and bottom. */
function chart(vals: number[], W: number, H: number, pad: number) {
  const n = vals.length;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const rng = hi - lo || 1;
  const xy = vals.map((v, i) => [((i + 0.5) * W) / n, pad + (1 - (v - lo) / rng) * (H - 2 * pad)]);
  const line = 'M' + xy.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L');
  const area = `${line} L${xy[n - 1][0].toFixed(1)} ${H} L${xy[0][0].toFixed(1)} ${H} Z`;
  return { line, area };
}

/** Month picker as in the design: ‹ label ›. */
function MonthNav({ label, onPrev, onNext, prevDisabled, nextDisabled, big }: {
  label: string; onPrev: () => void; onNext: () => void; prevDisabled: boolean; nextDisabled: boolean; big?: boolean;
}) {
  return (
    <div className="row" style={{ gap: 6 }}>
      <button className="btn ghost sm transition-all" aria-label="Previous month" onClick={onPrev} disabled={prevDisabled}>‹</button>
      {big
        ? <span className="h" style={{ fontSize: 17, minWidth: 120, textAlign: 'center' }}>{label}</span>
        : <span className="mono" style={{ minWidth: 90, textAlign: 'center', fontWeight: 600 }}>{label}</span>}
      <button className="btn ghost sm transition-all" aria-label="Next month" onClick={onNext} disabled={nextDisabled}>›</button>
    </div>
  );
}

export function AnalyticsPage() {
  const { state } = useFinance();

  // Income and spending only: transfers between your own accounts and
  // investment trades are excluded so they don't inflate both totals.
  const cashflowTxns = useMemo(() => cashflowInBase(state.transactions).rows, [state.transactions]);
  // Every movement on cash accounts (including transfers), for balance history.
  const ledgerTxns = useMemo(() => {
    const ledgerIds = new Set(state.accounts.filter(isLedgerAccount).map((a) => a.id));
    return inBaseCurrency(state.transactions.filter((t) => ledgerIds.has(t.accountId))).rows;
  }, [state.accounts, state.transactions]);

  const thisMonth = ym(new Date());
  const firstMonth = mShift(thisMonth, -11);
  // The design opens on the last full month.
  const [summaryMonth, setSummaryMonth] = useState(() => mShift(ym(new Date()), -1));
  const [categoryMonth, setCategoryMonth] = useState(() => mShift(ym(new Date()), -1));
  const [group, setGroup] = useState<Group>('month');
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    // This mount flag drives the pulse skeleton (existing client/ motion).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsMounted(true);
  }, []);

  const spendOf = (m: string) => sumMoney(cashflowTxns.filter((t) => t.type === 'expense' && t.date.slice(0, 7) === m).map((t) => t.amount));
  const incomeOf = (m: string) => sumMoney(cashflowTxns.filter((t) => t.type === 'income' && t.date.slice(0, 7) === m).map((t) => t.amount));

  // Summary
  const sSpend = spendOf(summaryMonth);
  const sPrevSpend = spendOf(mShift(summaryMonth, -1));
  const sBal = sumMoney([incomeOf(summaryMonth), -sSpend]);
  const sPrevBal = sumMoney([incomeOf(mShift(summaryMonth, -1)), -sPrevSpend]);
  const spChg = sPrevSpend ? Math.round(((sSpend - sPrevSpend) / Math.abs(sPrevSpend)) * 100) : 0;
  const prevName = MONTHS[Number(mShift(summaryMonth, -1).slice(5, 7)) - 1];

  // Spending by category
  const catExpenses = cashflowTxns.filter((t) => t.type === 'expense' && t.date.slice(0, 7) === categoryMonth);
  const byCat: Record<string, number> = {};
  catExpenses.forEach((t) => { byCat[t.category] = (byCat[t.category] ?? 0) + t.amount; });
  const cKeys = Object.keys(byCat).sort((a, b) => byCat[b] - byCat[a]);
  const cTot = sumMoney(cKeys.map((k) => byCat[k]));
  const cMax = cKeys.length ? byCat[cKeys[0]] : 1;
  const big = [...catExpenses].sort((a, b) => b.amount - a.amount).slice(0, 5);

  // Money in and out over time
  const now = new Date();
  const series = (() => {
    const sumIn = (pred: (d: string) => boolean) => sumMoney(cashflowTxns.filter((t) => t.type === 'income' && pred(t.date)).map((t) => t.amount));
    const sumOut = (pred: (d: string) => boolean) => sumMoney(cashflowTxns.filter((t) => t.type === 'expense' && pred(t.date)).map((t) => t.amount));
    if (group === 'month') {
      // The last six full months, as in the design.
      return [6, 5, 4, 3, 2, 1].map((k) => {
        const m = mShift(thisMonth, -k);
        return { label: MONTHS[Number(m.slice(5, 7)) - 1].slice(0, 3), inV: sumIn((d) => d.slice(0, 7) === m), outV: sumOut((d) => d.slice(0, 7) === m) };
      });
    }
    if (group === 'year') {
      return [2, 1, 0].map((k) => {
        const y = String(now.getFullYear() - k);
        return { label: y, inV: sumIn((d) => d.slice(0, 4) === y), outV: sumOut((d) => d.slice(0, 4) === y) };
      });
    }
    return [9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((k) => {
      const day = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - k));
      return { label: dayLabel(day), inV: sumIn((d) => d === day), outV: sumOut((d) => d === day) };
    });
  })();
  const sMax = Math.max(1, ...series.map((p) => Math.max(p.inV, p.outV)));

  // Cash balance history: end-of-period balances, walked back from today.
  const cashNow = cashBase(state.accounts);
  const balanceAt = (boundary: string) => sumMoney([
    cashNow,
    ...ledgerTxns.filter((t) => t.date > boundary).map((t) => (t.type === 'income' ? -t.amount : t.amount)),
  ]);
  const cashPoints = (() => {
    const today = iso(now);
    if (group === 'year') {
      return [
        ...[2, 1].map((k) => ({ label: String(now.getFullYear() - k), v: balanceAt(`${now.getFullYear() - k}-12-31`) })),
        { label: 'Now', v: balanceAt(today) },
      ];
    }
    if (group === 'month') {
      return [
        ...[6, 5, 4, 3, 2, 1].map((k) => {
          const end = new Date(now.getFullYear(), now.getMonth() - k + 1, 0);
          return { label: MONTHS[end.getMonth()].slice(0, 3), v: balanceAt(iso(end)) };
        }),
        { label: 'Now', v: balanceAt(today) },
      ];
    }
    return [9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((k) => {
      const day = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - k));
      return { label: dayLabel(day), v: balanceAt(day) };
    });
  })();
  const cashGeo = chart(cashPoints.map((p) => p.v), 700, 180, 14);

  if (!isMounted) {
    // client/ mount skeleton: fade-in root, pulsing blocks.
    const block = (h: number, w: string | number, o = 0.7) => <div className="animate-pulse" style={{ height: h, width: w, borderRadius: 8, background: 'var(--line)', opacity: o }} />;
    return (
      <div className="col animate-fade-in" style={{ gap: 20 }}>
        <div className="card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '18px 28px' }}>
          {[...Array(3)].map((_, i) => (
            <div key={i} className="col" style={{ gap: 8 }}>{block(12, 80, 0.6)}{block(26, 120, 0.8)}{block(12, 64, 0.5)}</div>
          ))}
        </div>
        <div className="g21">
          <div className="card animate-pulse" style={{ height: 320 }} />
          <div className="card animate-pulse" style={{ height: 320 }} />
        </div>
      </div>
    );
  }

  return (
    <div className="col animate-fade-in" style={{ gap: 20 }}>
      <section className="card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '18px 28px', alignItems: 'center' }}>
        <div className="col" style={{ gap: 8 }}>
          <MonthNav
            big
            label={mLabel(summaryMonth)}
            onPrev={() => setSummaryMonth(mShift(summaryMonth, -1))}
            onNext={() => setSummaryMonth(mShift(summaryMonth, 1))}
            prevDisabled={summaryMonth <= firstMonth}
            nextDisabled={summaryMonth >= thisMonth}
          />
          <span className="hint">Summary month</span>
        </div>
        <div key={`s-${summaryMonth}`} className="col animate-fade-in">
          <span className="lbl">Spending</span>
          <span className="mono" style={{ fontSize: 22, fontWeight: 600 }}>{formatMoney(sSpend)}</span>
          <span className={spChg <= 0 ? 'pos' : 'loss'} style={{ fontSize: 13, fontWeight: 600 }}>
            {spChg <= 0 ? `▼ ${Math.abs(spChg)}% less` : `▲ ${spChg}% more`} than {prevName}{spChg <= 0 ? ', good' : ', watch this'}
          </span>
        </div>
        <div key={`b-${summaryMonth}`} className="col animate-fade-in">
          <span className="lbl">Balance change</span>
          <span className="mono" style={{ fontSize: 22, fontWeight: 600 }}>{formatMoney(sBal, BASE_CURRENCY, { signed: true })}</span>
          <span className={sBal >= sPrevBal ? 'pos' : 'loss'} style={{ fontSize: 13, fontWeight: 600 }}>
            {sBal >= sPrevBal ? '▲ better' : '▼ worse'} than the month before
          </span>
        </div>
      </section>

      <div className="g21">
        <section className="card col" style={{ gap: 14 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <h2 className="h" style={{ fontSize: 18 }}>Spending by category</h2>
            <MonthNav
              label={mLabel(categoryMonth).replace(' 20', " '")}
              onPrev={() => setCategoryMonth(mShift(categoryMonth, -1))}
              onNext={() => setCategoryMonth(mShift(categoryMonth, 1))}
              prevDisabled={categoryMonth <= firstMonth}
              nextDisabled={categoryMonth >= thisMonth}
            />
          </div>
          {cKeys.length === 0 ? (
            <div className="col" style={{ alignItems: 'center', padding: '40px 0', gap: 8 }}>
              <span className="stamp st-pending">No spending</span>
              <p className="mute">Nothing was spent in {mLabel(categoryMonth).replace(' 20', " '")}.</p>
            </div>
          ) : (
            <div className="col" style={{ gap: 14 }}>
              <div key={categoryMonth} className="rc-mix" style={{ display: 'flex', height: 22, borderRadius: 6, overflow: 'hidden', gap: 2 }}>
                {cKeys.map((k) => (
                  <div key={k} title={categoryName(k)} style={{ background: categoryColor(k), width: `${((byCat[k] / cTot) * 100).toFixed(2)}%` }} />
                ))}
              </div>
              {cKeys.map((k, i) => (
                <div key={k} className="row hover:bg-[var(--paper2)] transition-colors" style={{ gap: 12, margin: '-4px -6px', padding: '4px 6px', borderRadius: 8 }}>
                  <span className="mono mute" style={{ width: 20 }}>{i + 1}</span>
                  <span className="dot" style={{ background: categoryColor(k) }} />
                  <span className="grow" style={{ fontWeight: 500 }}>{categoryName(k)}</span>
                  <div style={{ flex: 2, height: 8, borderRadius: 4, background: 'var(--rule)' }}>
                    <div className="transition-all duration-500" style={{ height: 8, borderRadius: 4, background: categoryColor(k), width: `${((byCat[k] / cMax) * 100).toFixed(1)}%` }} />
                  </div>
                  <span className="mono" style={{ width: 110, textAlign: 'right', fontWeight: 600 }}>{formatMoney(byCat[k])}</span>
                  <span className="mono mute" style={{ width: 40, textAlign: 'right' }}>{Math.round((byCat[k] / cTot) * 100)}%</span>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="card col" style={{ gap: 4 }}>
          <h2 className="h" style={{ fontSize: 18, marginBottom: 4 }}>Largest expenses</h2>
          {big.length === 0 && <p className="mute" style={{ padding: '20px 0' }}>None this month.</p>}
          {big.map((t) => (
            <div key={t.id} className="lrow hover:bg-[var(--paper2)] hover:border-[var(--line)] transition-colors" style={{ margin: '0 -8px', padding: '11px 8px', borderRadius: 10, border: '1px solid transparent' }}>
              <span className="mono mute" style={{ width: 52 }}>{dayLabel(t.date)}</span>
              <div className="grow col"><span style={{ fontWeight: 600 }}>{t.description}</span><span className="mute" style={{ fontSize: 12.5 }}>{categoryName(t.category)}</span></div>
              <span className="mono" style={{ fontWeight: 600 }}>{formatMoney(t.amount)}</span>
            </div>
          ))}
        </section>
      </div>

      <section className="card col" style={{ gap: 16 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <h2 className="h" style={{ fontSize: 18 }}>Money in and out over time</h2>
          <div className="seg">
            {(['day', 'month', 'year'] as Group[]).map((g) => (
              <button key={g} className={group === g ? 'on' : ''} aria-pressed={group === g} onClick={() => setGroup(g)}>
                {g === 'day' ? 'Day' : g === 'month' ? 'Month' : 'Year'}
              </button>
            ))}
          </div>
        </div>
        <div className="row" style={{ gap: 18, fontSize: 13 }}>
          <span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: 'var(--acc)' }} />Money in</span>
          <span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: 'var(--ink)' }} />Money out</span>
        </div>
        <div key={group} className="bars">
          {series.map((p) => (
            <div key={p.label} className="grp" title={`${p.label}: in ${formatMoney(p.inV)}, out ${formatMoney(p.outV)}`}>
              <div className="b rc-bar" style={{ height: `${((p.inV / sMax) * 100).toFixed(1)}%`, background: 'var(--acc)' }} />
              <div className="b rc-bar" style={{ height: `${((p.outV / sMax) * 100).toFixed(1)}%`, background: 'var(--ink)' }} />
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 10, padding: '0 4px', marginTop: -8 }}>
          {series.map((p) => <span key={p.label} className="mono mute" style={{ flex: 1, textAlign: 'center', fontSize: 11.5 }}>{p.label}</span>)}
        </div>
      </section>

      <section className="card col" style={{ gap: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h2 className="h" style={{ fontSize: 18 }}>Cash balance history</h2>
          <span className="mono" style={{ fontWeight: 600 }}>{formatMoney(cashNow)}</span>
        </div>
        <svg viewBox="0 0 700 180" width="100%" role="img" aria-label="Cash balance history ending at the current cash total" style={{ display: 'block', overflow: 'visible' }}>
          <path d="M0 45H700M0 90H700M0 135H700" stroke="var(--rule)" fill="none" />
          <g key={group} className="rc-area">
            <path d={cashGeo.area} fill="var(--acc)" fillOpacity={0.1} />
            <path d={cashGeo.line} fill="none" stroke="var(--acc)" strokeWidth={2.5} strokeLinejoin="round" />
          </g>
        </svg>
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cashPoints.length}, minmax(0, 1fr))` }}>
          {cashPoints.map((p) => <span key={p.label} className="mono mute" style={{ fontSize: 11.5, textAlign: 'center' }}>{p.label}</span>)}
        </div>
        <p className="hint">Cash accounts only, transfers included, in PHP. Follows the Day, Month or Year setting above.</p>
      </section>
    </div>
  );
}
