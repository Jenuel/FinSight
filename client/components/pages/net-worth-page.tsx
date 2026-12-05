'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFinance } from '@/lib/context';
import { NetWorthSeries } from '@/lib/types';
import { BASE_CURRENCY, formatMoney, sumMoney, todayIso } from '@/lib/money';
import { accountKind, dayLabel } from '@/lib/design';
import { ErrorNote, PathIcon, useAction, useConfirm } from '@/components/ui/bits';

type Range = '6m' | '1y' | 'all';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function rangeStart(range: Range): string | undefined {
    if (range === 'all') return undefined;
    const d = new Date();
    d.setMonth(d.getMonth() - (range === '6m' ? 6 : 12));
    d.setDate(1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/** "Now" for today, "Nov" this year, "Nov 25" for earlier years (as in the design). */
function pointLabel(iso: string, today: string) {
    if (iso >= today) return 'Now';
    const [y, m] = iso.split('-');
    return `${MONTHS[Number(m) - 1]}${y === today.slice(0, 4) ? '' : ` ${y.slice(2)}`}`;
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
    return { xy, line, area };
}

const circ = (p: number[]) => `M${(p[0] - 4.5).toFixed(1)} ${p[1].toFixed(1)} a4.5 4.5 0 1 0 9 0 a4.5 4.5 0 1 0 -9 0 `;

/**
 * Markup follows the design's Net worth screen. Motion kept from client/:
 *   root                 animate-fade-in
 *   period / view tabs   .cftabs buttons (all 150ms)
 *   net worth line       no draw-in (the line chart it replaces had animation off)
 *   forms                .in (all 200ms), .btn
 *   delete buttons       no transition (.btn.instant)
 */
export function NetWorthPage() {
    const { state, getNetWorthSeries, addFxRate, deleteFxRate, addValuation, deleteValuation } = useFinance();
    const { run, busy } = useAction();
    const confirm = useConfirm();
    const [range, setRange] = useState<Range>('6m');
    const [series, setSeries] = useState<NetWorthSeries | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [showTable, setShowTable] = useState(false);
    const today = todayIso();

    // Reload whenever the ledger changes (state is replaced after every mutation).
    useEffect(() => {
        let cancelled = false;
        getNetWorthSeries({ from: rangeStart(range), interval: 'month' })
            .then((s) => { if (!cancelled) { setSeries(s); setLoadError(null); } })
            .catch((err) => { if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Could not load net worth.'); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state, range]);

    const points = useMemo(() => series?.points ?? [], [series]);
    const latest = points[points.length - 1];
    const first = points[0];
    const change = latest && first ? sumMoney([latest.netWorth, -first.netWorth]) : 0;
    const geo = useMemo(() => (points.length > 0 ? chart(points.map((p) => p.netWorth), 700, 220, 18) : null), [points]);
    const labels = points.map((p, i) => (points.length > 13 && i % 2 === 1 && i !== points.length - 1 ? '' : pointLabel(p.date, today)));
    const missingAccounts = state.accounts.filter((a) => a.currentValueBase === null).map((a) => a.name);

    // FX rate form
    const curOpts = useMemo(
        () => Array.from(new Set([...state.accounts.map((a) => a.currency), ...state.securities.map((s) => s.currency)].filter((c) => c !== BASE_CURRENCY).concat(['EUR']))),
        [state.accounts, state.securities],
    );
    const [fx, setFx] = useState({ currency: '', date: today, rate: '' });
    const [fxError, setFxError] = useState<string | null>(null);
    const fxCurrency = fx.currency || curOpts[0] || 'USD';
    const submitFx = async () => {
        setFxError(null);
        const rate = parseFloat(fx.rate.replace(/,/g, ''));
        if (!(rate > 0)) return setFxError('The rate has to be more than zero.');
        if (state.fxRates.some((r) => r.currency === fxCurrency && r.date === fx.date)) return setFxError(`There is already a ${fxCurrency} rate for ${dayLabel(fx.date, true)}.`);
        const ok = await run(() => addFxRate({ currency: fxCurrency, date: fx.date, rate }), setFxError, `${fxCurrency} rate saved`, 'Could not save the rate.');
        if (ok) setFx({ ...fx, rate: '' });
    };

    // Valuation form
    const manualAccounts = state.accounts.filter((a) => accountKind(a.type) === 'asset');
    const [val, setVal] = useState({ accountId: '', date: today, value: '', note: '' });
    const [valError, setValError] = useState<string | null>(null);
    const valAccount = manualAccounts.find((a) => a.id === (val.accountId || manualAccounts[0]?.id));
    const submitValuation = async () => {
        setValError(null);
        const value = parseFloat(val.value.replace(/,/g, ''));
        if (!valAccount) return setValError('Add a property, vehicle or other asset account first.');
        if (!(value > 0)) return setValError('Enter a value above zero.');
        if (state.valuations.some((v) => v.accountId === valAccount.id && v.date === val.date)) return setValError('This asset already has a value on that date. Delete it first.');
        const ok = await run(() => addValuation({ accountId: valAccount.id, date: val.date, value, note: val.note }), setValError, 'Value saved', 'Could not save the value.');
        if (ok) setVal({ ...val, value: '', note: '' });
    };

    const rateToday = (cur: string) => {
        const r = state.fxRates.filter((x) => x.currency === cur && x.date <= today).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
        return r ? r.rate : null;
    };
    const sides = [
        { name: 'What you own', cls: '', rows: state.accounts.filter((a) => accountKind(a.type) !== 'liab' && (a.currentValueBase ?? 0) >= 0) },
        { name: 'What you owe', cls: 'loss', rows: state.accounts.filter((a) => accountKind(a.type) === 'liab') },
    ];
    const HOW = { cash: 'Ledger balance', liab: 'Ledger balance, owed', inv: 'Market value of holdings', asset: 'Valued by hand' };
    const tableRows = points.map((p, i) => ({ p, i })).reverse();

    return (
        <div className="col animate-fade-in" style={{ gap: 20 }}>
            <ErrorNote message={loadError} />

            <section className="band col" style={{ gap: 16 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'flex-start', gap: 16 }}>
                    <div className="col" style={{ gap: 4 }}>
                        <span className="mute" style={{ fontSize: 13 }}>Net worth today, {BASE_CURRENCY}</span>
                        <span className="mono" style={{ fontSize: 'clamp(30px, 3.6vw, 42px)', fontWeight: 600, letterSpacing: '-.03em' }}>{formatMoney(latest?.netWorth ?? 0)}</span>
                        <span style={{ fontSize: 13.5 }}>
                            <span style={{ color: '#7CE0BC', fontWeight: 600 }}>{formatMoney(change, BASE_CURRENCY, { signed: true })}</span>{' '}
                            <span className="mute">over {range === '6m' ? '6 months' : range === '1y' ? '1 year' : 'all time'}</span>
                        </span>
                    </div>
                    <div className="nwctl">
                        <div className="col" style={{ gap: 6 }}>
                            <span className="nwlbl">Period</span>
                            <div className="cftabs" role="group" aria-label="Period">
                                {(['6m', '1y', 'all'] as Range[]).map((r) => (
                                    <button key={r} className={range === r ? 'on' : ''} aria-pressed={range === r} onClick={() => setRange(r)}>
                                        {r === '6m' ? '6 months' : r === '1y' ? '1 year' : 'All time'}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="col" style={{ gap: 6 }}>
                            <span className="nwlbl">View</span>
                            <div className="cftabs viewtabs" role="group" aria-label="View as">
                                <button className={!showTable ? 'on' : ''} aria-pressed={!showTable} onClick={() => setShowTable(false)} title="Chart">
                                    <PathIcon d="m3 17 6-6 4 4 8-8" size={15} strokeWidth={2.2} />Chart
                                </button>
                                <button className={showTable ? 'on' : ''} aria-pressed={showTable} onClick={() => setShowTable(true)} title="Table">
                                    <PathIcon d="M3 5h18M3 12h18M3 19h18M9 5v14" size={15} strokeWidth={2.2} />Table
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                {!showTable ? (
                    <div className="col nwview" style={{ gap: 10 }}>
                        {geo ? (
                            <>
                                <svg viewBox="0 0 700 220" width="100%" role="img" aria-label={`Net worth from ${formatMoney(first.netWorth)} to ${formatMoney(latest.netWorth)}`} style={{ display: 'block', overflow: 'visible' }}>
                                    <path d="M0 55H700M0 110H700M0 165H700" stroke="rgba(255,255,255,.08)" fill="none" />
                                    <path d={geo.area} fill="#7CE0BC" fillOpacity={0.12} />
                                    <path d={geo.line} fill="none" stroke="#7CE0BC" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
                                    <path d={geo.xy.filter((_, i) => points[i].complete).map(circ).join('') || 'M0 0'} fill="#7CE0BC" />
                                    <path d={geo.xy.filter((_, i) => !points[i].complete).map(circ).join('') || 'M0 0'} fill="#0D2A20" stroke="#F2B36B" strokeWidth={2} />
                                </svg>
                                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))`, marginTop: -6 }}>
                                    {labels.map((l, i) => <span key={i} className="mono mute" style={{ fontSize: 11.5, textAlign: 'center' }}>{l}</span>)}
                                </div>
                            </>
                        ) : (
                            <div className="mute" style={{ height: 220, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>{loadError ? 'No data.' : 'Loading…'}</div>
                        )}
                        <p className="mute" style={{ fontSize: 12.5 }}><span style={{ color: '#F2B36B' }}>○</span> Hollow points are incomplete months: an account couldn&apos;t be converted to {BASE_CURRENCY}.</p>
                    </div>
                ) : (
                    <div className="nwview nwtablewrap">
                        <table className="nwtable">
                            <thead><tr><th>Month end</th><th className="r">Net worth</th><th className="r">Change</th><th>Note</th></tr></thead>
                            <tbody>
                                {tableRows.map(({ p, i }) => {
                                    const prev = points[i - 1];
                                    return (
                                        <tr key={p.date}>
                                            <td className="mono">{pointLabel(p.date, today)}</td>
                                            <td className="mono r">{formatMoney(p.netWorth)}{p.complete ? '' : '*'}</td>
                                            <td className={`mono r ${prev && p.netWorth < prev.netWorth ? 'loss' : 'pos'}`}>{prev ? formatMoney(sumMoney([p.netWorth, -prev.netWorth]), BASE_CURRENCY, { signed: true }) : ''}</td>
                                            <td className="nwnote">{p.complete ? '' : `* Incomplete: ${missingAccounts.join(', ') || 'an account'} had no rate`}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <div className="g21">
                <div className="col" style={{ gap: 20 }}>
                    {sides.map((side) => (
                        <section key={side.name} className="card col" style={{ gap: 2 }}>
                            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                                <h2 className="h" style={{ fontSize: 18 }}>{side.name}</h2>
                                <span className={`mono ${side.cls}`} style={{ fontWeight: 600 }}>{formatMoney(sumMoney(side.rows.map((a) => a.currentValueBase)))}</span>
                            </div>
                            {side.rows.map((a) => {
                                const k = accountKind(a.type);
                                const rate = a.currency === BASE_CURRENCY ? null : rateToday(a.currency);
                                return (
                                    <div key={a.id} className="lrow">
                                        <span className="dot" style={{ background: a.color }} />
                                        <div className="grow col">
                                            <span style={{ fontWeight: 600 }}>{a.name}</span>
                                            <span className="mute" style={{ fontSize: 12.5 }}>
                                                {HOW[k]}{a.currency !== BASE_CURRENCY ? ` · converted at ${rate === null ? 'no rate' : `₱${rate.toFixed(4)}`}` : ''}
                                            </span>
                                        </div>
                                        <div className="col" style={{ textAlign: 'right' }}>
                                            <span className="mono" style={{ fontWeight: 600 }}>{a.currentValueBase === null ? 'No FX rate yet' : formatMoney(a.currentValueBase)}</span>
                                            <span className="mono mute" style={{ fontSize: 12.5 }}>{k === 'cash' || k === 'liab' ? formatMoney(a.balance, a.currency) : ''}</span>
                                        </div>
                                    </div>
                                );
                            })}
                        </section>
                    ))}

                    <section className="card col" style={{ gap: 12 }}>
                        <div className="col" style={{ gap: 2 }}>
                            <h2 className="h" style={{ fontSize: 18 }}>Valuations</h2>
                            <p className="hint">Property, vehicles and other assets are valued by hand. The latest value on or before a date counts.</p>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10, alignItems: 'end' }}>
                            <div className="fld">
                                <label htmlFor="vf-acct">Asset</label>
                                <select id="vf-acct" className="in" value={valAccount?.id ?? ''} onChange={(e) => setVal({ ...val, accountId: e.target.value })}>
                                    {manualAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                                </select>
                            </div>
                            <div className="fld"><label htmlFor="vf-date">Date</label><input id="vf-date" className="in" type="date" value={val.date} max={today} onChange={(e) => setVal({ ...val, date: e.target.value })} /></div>
                            <div className="fld"><label htmlFor="vf-amt">Value ({valAccount ? valAccount.currency === BASE_CURRENCY ? '₱' : valAccount.currency : '₱'})</label><input id="vf-amt" className="in mono" inputMode="decimal" value={val.value} onChange={(e) => setVal({ ...val, value: e.target.value })} /></div>
                            <div className="fld"><label htmlFor="vf-note">Note</label><input id="vf-note" className="in" placeholder="Optional" value={val.note} onChange={(e) => setVal({ ...val, note: e.target.value })} /></div>
                            <button className="btn" onClick={submitValuation} disabled={busy}>Add value</button>
                        </div>
                        <ErrorNote message={valError} />
                        <div>
                            {[...state.valuations].sort((a, b) => (a.date < b.date ? 1 : -1)).map((v) => {
                                const acc = state.accounts.find((a) => a.id === v.accountId);
                                const amt = formatMoney(v.value, acc?.currency);
                                return (
                                    <div key={v.id} className="lrow">
                                        <span className="mono mute" style={{ width: 92 }}>{dayLabel(v.date, true)}</span>
                                        <div className="grow col"><span style={{ fontWeight: 600 }}>{acc?.name ?? ''}</span><span className="mute" style={{ fontSize: 12.5 }}>{v.note || 'No note'}</span></div>
                                        <span className="mono" style={{ fontWeight: 600 }}>{amt}</span>
                                        <button
                                            className="btn link sm instant"
                                            disabled={busy}
                                            onClick={() => confirm({ title: 'Delete this value?', body: `${amt} on ${dayLabel(v.date, true)} will be removed.`, ok: 'Delete', onYes: () => run(() => deleteValuation(v.id), setValError, 'Value deleted') })}
                                        >
                                            Delete
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    </section>
                </div>

                <section className="card col" style={{ gap: 14 }}>
                    <div className="col" style={{ gap: 2 }}>
                        <h2 className="h" style={{ fontSize: 18 }}>Exchange rates</h2>
                        <p className="hint">PHP for one unit, typed by you. FinSight never guesses a missing rate.</p>
                    </div>
                    {series?.missingRates.map((m) => (
                        <button
                            key={m.currency}
                            onClick={() => setFx({ currency: m.currency, date: m.neededOn, rate: '' })}
                            style={{ textAlign: 'left', background: 'var(--warn-bg)', color: 'var(--warn)', border: 0, borderRadius: 10, padding: '10px 12px', cursor: 'pointer', font: '500 13px var(--font-sans)' }}
                        >
                            {m.currency} needs a rate on or before {dayLabel(m.neededOn, true)}. <b style={{ textDecoration: 'underline' }}>Fill in</b>
                        </button>
                    ))}
                    <div className="g3" style={{ gap: 10, alignItems: 'end' }}>
                        <div className="fld">
                            <label htmlFor="rf-cur">Currency</label>
                            <select id="rf-cur" className="in" value={fxCurrency} onChange={(e) => setFx({ ...fx, currency: e.target.value })}>
                                {Array.from(new Set([...curOpts, fxCurrency])).map((c) => <option key={c} value={c}>{c}</option>)}
                            </select>
                        </div>
                        <div className="fld"><label htmlFor="rf-date">Date</label><input id="rf-date" className="in" type="date" value={fx.date} max={today} onChange={(e) => setFx({ ...fx, date: e.target.value })} /></div>
                        <div className="fld"><label htmlFor="rf-rate">₱ per 1</label><input id="rf-rate" className="in mono" inputMode="decimal" placeholder="56.2000" value={fx.rate} onChange={(e) => setFx({ ...fx, rate: e.target.value })} /></div>
                    </div>
                    <ErrorNote message={fxError} />
                    <button className="btn" onClick={submitFx} disabled={busy}>Add rate</button>
                    <div className="scroll">
                        <table className="ledger">
                            <thead><tr><th>Currency</th><th>Date</th><th className="r">₱ per 1</th><th /></tr></thead>
                            <tbody>
                                {[...state.fxRates].sort((a, b) => (a.date < b.date ? 1 : -1)).map((r) => (
                                    <tr key={r.id}>
                                        <td className="mono" style={{ fontWeight: 600 }}>{r.currency}</td>
                                        <td className="mono mute">{dayLabel(r.date, true)}</td>
                                        <td className="num">₱{r.rate.toFixed(4)}</td>
                                        <td className="r">
                                            <button
                                                className="btn link sm instant"
                                                disabled={busy}
                                                onClick={() => confirm({ title: 'Delete this rate?', body: `${r.currency} at ₱${r.rate.toFixed(4)} on ${dayLabel(r.date, true)}. Amounts that rely on it may be left out of totals.`, ok: 'Delete', onYes: () => run(() => deleteFxRate(r.id), setFxError, 'Rate deleted') })}
                                            >
                                                Delete
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            </div>
        </div>
    );
}
