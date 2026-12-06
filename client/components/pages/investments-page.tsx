'use client';

import { useEffect, useState } from 'react';
import { useFinance } from '@/lib/context';
import { AssetType, Holding, InvestmentKind, InvestmentTransaction } from '@/lib/types';
import { BASE_CURRENCY, formatMoney, formatQuantity, sumMoney, todayIso } from '@/lib/money';
import { isLedgerAccount } from '@/lib/ledger';
import { useRequestId } from '@/lib/request-id';
import { dayLabel } from '@/lib/design';
import { Sheet } from '@/components/ui/modal';
import { ErrorNote, useAction, useConfirm, useToast } from '@/components/ui/bits';

const ASSET_TYPES: { value: AssetType; label: string }[] = [
    { value: 'etf', label: 'ETF' },
    { value: 'stock', label: 'Stock' },
    { value: 'fund', label: 'Fund' },
    { value: 'bond', label: 'Bond' },
    { value: 'crypto', label: 'Crypto' },
    { value: 'other', label: 'Other' },
];

const SECURITY_COLORS = ['#4D5FB8', '#1E8484', '#B4517A', '#8A6F1E', '#2A6699', '#6A4FA8', '#C2571A'];
const KIND = {
    buy: { label: 'Buy', cls: 'st-trade' },
    sell: { label: 'Sell', cls: 'st-transfer' },
    dividend: { label: 'Dividend', cls: 'st-cleared' },
} as const;

/** Prices older than this many days are marked stale (as in the design). */
const STALE_DAYS = 14;

const num = (v: string) => parseFloat(v.replace(/,/g, '')) || 0;

/**
 * Markup follows the design's Investments screen and its trade and security sheets.
 * Motion kept from client/:
 *   root              animate-fade-in
 *   forms             .in (all 200ms), .btn
 *   trade type        .seg buttons, transition-all duration-200
 *   delete buttons    no transition (.btn.instant)
 *   sheets            components/ui/modal.tsx motion
 *   allocation bar    .gx (design motion)
 */
export function InvestmentsPage() {
    const { state, getHoldings, addSecurity, deleteSecurity, addPrice, deletePrice, addInvestmentTransaction, deleteInvestmentTransaction } = useFinance();
    const { run, busy } = useAction();
    const confirm = useConfirm();
    const say = useToast();
    const today = todayIso();

    const [holdings, setHoldings] = useState<Holding[]>([]);
    const [loadError, setLoadError] = useState<string | null>(null);
    // False until the first holdings response: before that the totals are
    // unknown, not zero. Later reloads keep showing the last good figures.
    const [holdingsLoaded, setHoldingsLoaded] = useState(false);
    useEffect(() => {
        let cancelled = false;
        getHoldings()
            .then((h) => { if (!cancelled) { setHoldings(h); setHoldingsLoaded(true); setLoadError(null); } })
            .catch((err) => { if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Could not load holdings.'); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state]);

    const investmentAccounts = state.accounts.filter((a) => a.valuationMode === 'market');
    const cashAccounts = state.accounts.filter(isLedgerAccount);
    const colorOf = (securityId: string) => SECURITY_COLORS[Math.max(0, state.securities.findIndex((s) => s.id === securityId)) % SECURITY_COLORS.length];
    const rateToday = (cur: string) => {
        if (cur === BASE_CURRENCY) return 1;
        const r = state.fxRates.filter((x) => x.currency === cur && x.date <= today).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
        return r ? r.rate : null;
    };
    const toPhp = (v: number | null, cur: string) => {
        const r = rateToday(cur);
        return r === null || v === null ? 0 : v * r;
    };

    const live = holdings.filter((h) => h.quantity > 0 || h.realizedGain !== 0 || h.dividends !== 0);
    const total = sumMoney(holdings.map((h) => h.marketValueBase));
    const unreal = sumMoney(holdings.map((h) => toPhp(h.unrealizedGain, h.currency)));
    const real = sumMoney(holdings.map((h) => toPhp(h.realizedGain, h.currency)));
    const divs = sumMoney(holdings.map((h) => toPhp(h.dividends, h.currency)));
    const missing = holdings.filter((h) => h.quantity > 0 && h.marketValueBase === null).map((h) => h.symbol);
    const allocTotal = sumMoney(holdings.map((h) => ((h.marketValueBase ?? 0) > 0 ? h.marketValueBase : 0)));
    const stale = (() => {
        const d = new Date();
        d.setDate(d.getDate() - STALE_DAYS);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    })();

    // --- Trade sheet ---
    const emptyTrade = { accountId: '', securityId: '', kind: 'buy' as InvestmentKind, date: today, quantity: '', price: '', fees: '', amount: '', cashAccountId: '', cashAmount: '' };
    const [tradeOpen, setTradeOpen] = useState(false);
    const [trade, setTrade] = useState(emptyTrade);
    const [tradeError, setTradeError] = useState<string | null>(null);
    const tradeAccount = investmentAccounts.find((a) => a.id === (trade.accountId || investmentAccounts[0]?.id));
    const tradeSecurity = state.securities.find((s) => s.id === (trade.securityId || state.securities[0]?.id));
    const tradeCur = tradeSecurity?.currency ?? BASE_CURRENCY;
    const cashAccount = cashAccounts.find((a) => a.id === trade.cashAccountId);
    const needsCashAmount = Boolean(cashAccount && cashAccount.currency !== tradeCur);
    const tradeTotal = trade.kind === 'dividend'
        ? num(trade.amount)
        : trade.kind === 'sell'
            ? num(trade.quantity) * num(trade.price) - num(trade.fees)
            : num(trade.quantity) * num(trade.price) + num(trade.fees);
    const held = state.investmentTransactions
        .filter((t) => t.securityId === tradeSecurity?.id && t.accountId === tradeAccount?.id && t.date <= trade.date)
        .reduce((u, t) => u + (t.kind === 'buy' ? t.quantity : t.kind === 'sell' ? -t.quantity : 0), 0);
    const cashNote = !cashAccount
        ? 'No cash account: only units are recorded.'
        : trade.kind === 'dividend'
            ? `Counts as income in ${cashAccount.name}.`
            : `Cash side in ${cashAccount.name} is a trade, not spending.`;

    // One id per trade the person enters, kept if they retry a failed save.
    const [tradeRequestId, renewTradeRequestId] = useRequestId();
    const openTrade = () => {
        renewTradeRequestId();
        const firstCur = state.securities[0]?.currency ?? BASE_CURRENCY;
        setTrade({ ...emptyTrade, cashAccountId: cashAccounts.find((a) => a.currency === firstCur)?.id ?? '' });
        setTradeError(null);
        setTradeOpen(true);
    };
    const submitTrade = async () => {
        setTradeError(null);
        if (!tradeAccount) return setTradeError('Add an account of type Investment on the Accounts page first.');
        if (!tradeSecurity) return setTradeError('Add a security first.');
        if (trade.kind === 'dividend') {
            if (!(num(trade.amount) > 0)) return setTradeError('Enter the amount received.');
        } else {
            if (!(num(trade.quantity) > 0) || !(num(trade.price) > 0)) return setTradeError('Enter units and a price above zero.');
            if (trade.kind === 'sell' && num(trade.quantity) > held + 1e-9) {
                return setTradeError(`You held ${formatQuantity(held)} units on that date, so you can't sell ${formatQuantity(num(trade.quantity))}.`);
            }
        }
        if (needsCashAmount && !(num(trade.cashAmount) > 0)) return setTradeError(`Enter the cash amount in ${cashAccount?.currency}.`);
        const ok = await run(() => addInvestmentTransaction({
            accountId: tradeAccount.id,
            securityId: tradeSecurity.id,
            kind: trade.kind,
            date: trade.date,
            quantity: trade.kind === 'dividend' ? 0 : num(trade.quantity),
            price: trade.kind === 'dividend' ? 0 : num(trade.price),
            fees: trade.kind === 'dividend' ? 0 : num(trade.fees),
            amount: trade.kind === 'dividend' ? num(trade.amount) : undefined,
            cashAccountId: trade.cashAccountId || null,
            cashAmount: needsCashAmount ? num(trade.cashAmount) : null,
            note: '',
            requestId: tradeRequestId,
        }), setTradeError, 'Trade recorded', 'Could not record the trade.');
        if (ok) setTradeOpen(false);
    };

    // --- Security sheet ---
    const emptySec = { symbol: '', name: '', exchange: '', assetType: 'etf' as AssetType, currency: 'USD' };
    const [secOpen, setSecOpen] = useState(false);
    const [sec, setSec] = useState(emptySec);
    const [secError, setSecError] = useState<string | null>(null);
    const openSecurity = () => {
        setSec(emptySec);
        setSecError(null);
        setSecOpen(true);
    };
    const submitSecurity = async () => {
        setSecError(null);
        const symbol = sec.symbol.trim().toUpperCase();
        if (!symbol || !sec.name.trim()) return setSecError('Symbol and name are required.');
        if (state.securities.some((x) => x.symbol === symbol && x.exchange.toLowerCase() === sec.exchange.trim().toLowerCase())) {
            return setSecError(`${symbol} on ${sec.exchange.trim() || 'that exchange'} already exists.`);
        }
        const ok = await run(() => addSecurity({ ...sec, symbol }), setSecError, `${symbol} added`, 'Could not add the security.');
        if (ok) setSecOpen(false);
    };

    // --- Price form ---
    const [price, setPrice] = useState({ securityId: '', date: today, close: '' });
    const [priceError, setPriceError] = useState<string | null>(null);
    const priceSecurity = state.securities.find((s) => s.id === (price.securityId || state.securities[0]?.id));
    const submitPrice = async () => {
        setPriceError(null);
        const close = num(price.close);
        if (!priceSecurity) return setPriceError('Add a security first.');
        if (!(close > 0)) return setPriceError('Enter a price above zero.');
        const ok = await run(() => addPrice({ securityId: priceSecurity.id, date: price.date, close }), setPriceError, 'Price saved', 'Could not save the price.');
        if (ok) setPrice({ ...price, close: '' });
    };

    const [listError, setListError] = useState<string | null>(null);
    const remove = (fn: () => Promise<void>, done: string) => run(fn, setListError, done, 'Could not delete.');
    const secOf = (id: string) => state.securities.find((s) => s.id === id);

    const deleteTrade = (t: InvestmentTransaction) => {
        if (t.kind === 'buy') {
            const others = state.investmentTransactions.filter((x) => x.securityId === t.securityId && x.accountId === t.accountId && x.id !== t.id);
            const bought = others.filter((x) => x.kind === 'buy').reduce((u, x) => u + x.quantity, 0);
            const sold = others.filter((x) => x.kind === 'sell' && x.date >= t.date).reduce((u, x) => u + x.quantity, 0);
            if (sold > bought) return say('A later sale depends on this buy. Delete the sale first.');
        }
        confirm({
            title: 'Delete this trade?',
            body: "Its cash side is reversed too. Trades can't be edited, so record it again if needed.",
            ok: 'Delete trade',
            onYes: () => remove(() => deleteInvestmentTransaction(t.id), 'Trade deleted'),
        });
    };

    return (
        <div className="col animate-fade-in" style={{ gap: 20 }}>
            <ErrorNote message={loadError} />

            <div className="g4">
                <div className="card col" style={{ gap: 4, padding: 16 }}><span className="lbl">Market value, {BASE_CURRENCY}</span><span className="mono" style={{ fontSize: 21, fontWeight: 600 }}>{holdingsLoaded ? formatMoney(total) : '—'}</span></div>
                <div className="card col" style={{ gap: 4, padding: 16 }}><span className="lbl">Unrealized gain</span><span className={`mono ${holdingsLoaded ? (unreal >= 0 ? 'pos' : 'loss') : 'mute'}`} style={{ fontSize: 21, fontWeight: 600 }}>{holdingsLoaded ? formatMoney(unreal, BASE_CURRENCY, { signed: true }) : '—'}</span></div>
                <div className="card col" style={{ gap: 4, padding: 16 }}><span className="lbl">Realized gain</span><span className="mono" style={{ fontSize: 21, fontWeight: 600 }}>{holdingsLoaded ? formatMoney(real, BASE_CURRENCY, { signed: true }) : '—'}</span></div>
                <div className="card col" style={{ gap: 4, padding: 16 }}><span className="lbl">Dividends</span><span className="mono" style={{ fontSize: 21, fontWeight: 600 }}>{holdingsLoaded ? formatMoney(divs) : '—'}</span></div>
            </div>
            {missing.length > 0 && <p className="pill warn" style={{ alignSelf: 'flex-start' }}>{missing.join(', ')} left out: needs an FX rate.</p>}

            <section className="card col" style={{ gap: 12 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                    <h2 className="h" style={{ fontSize: 18 }}>Holdings</h2>
                    <div className="wrap">
                        <button className="btn ghost sm" onClick={openSecurity}>Add security</button>
                        <button className="btn sm" onClick={openTrade}>Record trade</button>
                    </div>
                </div>
                <div style={{ display: 'flex', height: 12, borderRadius: 6, overflow: 'hidden', gap: 2 }}>
                    {allocTotal > 0 && holdings.filter((h) => (h.marketValueBase ?? 0) > 0).map((h) => (
                        <div key={`${h.accountId}-${h.securityId}`} className="gx" style={{ background: colorOf(h.securityId), width: `${(((h.marketValueBase ?? 0) / allocTotal) * 100).toFixed(2)}%` }} />
                    ))}
                </div>
                <div className="scroll">
                    <table className="ledger" style={{ minWidth: 940 }}>
                        <thead><tr><th>Security</th><th className="r">Units</th><th className="r">Avg cost</th><th className="r">Price</th><th className="r">Market value</th><th className="r">Unrealized</th><th className="r">Realized</th><th className="r">Dividends</th><th className="r">In {BASE_CURRENCY}</th></tr></thead>
                        <tbody>
                            {live.length === 0 && (
                                <tr>
                                    <td colSpan={9} className="mute" style={{ textAlign: 'center', padding: '28px 12px', fontSize: 13.5 }}>
                                        {!holdingsLoaded
                                            ? (loadError ? "Holdings couldn't be loaded." : 'Loading holdings…')
                                            : investmentAccounts.length === 0
                                                ? 'No investment account yet. Add one on the Accounts page, then record a buy here.'
                                                : 'No holdings yet. Record a buy to add one.'}
                                    </td>
                                </tr>
                            )}
                            {live.map((h) => {
                                const fromTrade = h.priceSource === 'trade';
                                const pxNote = fromTrade ? 'last trade price' : h.priceDate ? `as of ${dayLabel(h.priceDate)}` : '';
                                const pxCls = fromTrade || (h.priceDate && h.priceDate < stale) ? 'loss' : 'mute';
                                return (
                                    <tr key={`${h.accountId}-${h.securityId}`}>
                                        <td>
                                            <div className="row" style={{ gap: 10 }}>
                                                <span className="dot" style={{ background: colorOf(h.securityId) }} />
                                                <div className="col"><span className="mono" style={{ fontWeight: 600 }}>{h.symbol}</span><span className="mute" style={{ fontSize: 12.5 }}>{h.name}</span></div>
                                            </div>
                                        </td>
                                        <td className="num">{formatQuantity(h.quantity)}</td>
                                        <td className="num">{h.quantity > 0 && h.averageCost !== null ? formatMoney(h.averageCost, h.currency) : '—'}</td>
                                        <td className="num"><div className="col"><span>{h.price === null ? '—' : formatMoney(h.price, h.currency)}</span><span className={pxCls} style={{ fontSize: 11.5 }}>{pxNote}</span></div></td>
                                        <td className="num">{formatMoney(h.marketValue ?? 0, h.currency)}</td>
                                        <td className={`num ${(h.unrealizedGain ?? 0) >= 0 ? 'pos' : 'loss'}`}>{formatMoney(h.unrealizedGain ?? 0, h.currency, { signed: true })}</td>
                                        <td className="num">{h.realizedGain ? formatMoney(h.realizedGain, h.currency, { signed: true }) : '—'}</td>
                                        <td className="num">{h.dividends ? formatMoney(h.dividends, h.currency) : '—'}</td>
                                        <td className="num" style={{ fontWeight: 600 }}>{h.marketValueBase === null ? 'needs rate' : formatMoney(h.marketValueBase)}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </section>

            <div className="g2" style={{ alignItems: 'start' }}>
                <section className="card col" style={{ gap: 6 }}>
                    <h2 className="h" style={{ fontSize: 18, marginBottom: 4 }}>Trades</h2>
                    <ErrorNote message={listError} />
                    {[...state.investmentTransactions].sort((a, b) => (a.date < b.date ? 1 : -1)).map((t) => {
                        const s = secOf(t.securityId);
                        const cur = s?.currency ?? BASE_CURRENCY;
                        const sym = s?.symbol ?? '?';
                        return (
                            <div key={t.id} className="lrow">
                                <span className={`stamp ${KIND[t.kind].cls}`}>{KIND[t.kind].label}</span>
                                <div className="grow col">
                                    <span style={{ fontWeight: 600 }}>{sym}{t.kind === 'dividend' ? ' dividend' : ` · ${formatQuantity(t.quantity)} units at ${formatMoney(t.price, cur)}`}</span>
                                    <span className="mono mute" style={{ fontSize: 12.5 }}>{dayLabel(t.date, true)}{t.fees ? ` · fee ${formatMoney(t.fees, cur)}` : ''}</span>
                                </div>
                                <span className="mono" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{formatMoney(t.amount, cur)}</span>
                                <button className="btn link sm instant" disabled={busy} onClick={() => deleteTrade(t)}>Delete</button>
                            </div>
                        );
                    })}
                    <p className="hint" style={{ marginTop: 6 }}>Trades can&apos;t be edited. Delete one and record it again; its cash side is reversed too.</p>
                </section>

                <section className="card col" style={{ gap: 12 }}>
                    <h2 className="h" style={{ fontSize: 18 }}>Securities and closing prices</h2>
                    {state.securities.map((s) => {
                        const h = holdings.find((x) => x.securityId === s.id);
                        const hasTrades = state.investmentTransactions.some((t) => t.securityId === s.id);
                        return (
                            <div key={s.id} className="lrow" style={{ flexWrap: 'wrap' }}>
                                <span className="dot" style={{ background: colorOf(s.id) }} />
                                <div className="grow col" style={{ minWidth: 150 }}>
                                    <span><span className="mono" style={{ fontWeight: 600 }}>{s.symbol}</span> · {s.name}</span>
                                    <span className="mute" style={{ fontSize: 12.5 }}>{ASSET_TYPES.find((t) => t.value === s.assetType)?.label ?? s.assetType} · {s.exchange} · {s.currency}</span>
                                </div>
                                <span className="mono" style={{ fontSize: 13 }}>{h && h.price !== null ? formatMoney(h.price, s.currency) : 'No price'}</span>
                                {!hasTrades && (
                                    <button
                                        className="btn link sm instant"
                                        disabled={busy}
                                        onClick={() => confirm({ title: `Delete ${s.symbol}?`, body: 'It has no trades, so nothing else changes.', ok: 'Delete', onYes: () => remove(() => deleteSecurity(s.id), `${s.symbol} deleted`) })}
                                    >
                                        Delete
                                    </button>
                                )}
                            </div>
                        );
                    })}
                    <div className="perf" />
                    <p className="lbl">Type a closing price</p>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 10, alignItems: 'end' }}>
                        <div className="fld">
                            <label htmlFor="px-sec">Security</label>
                            <select id="px-sec" className="in" value={priceSecurity?.id ?? ''} onChange={(e) => setPrice({ ...price, securityId: e.target.value })}>
                                {state.securities.map((s) => <option key={s.id} value={s.id}>{s.symbol}</option>)}
                            </select>
                        </div>
                        <div className="fld"><label htmlFor="px-date">Date</label><input id="px-date" className="in" type="date" value={price.date} max={today} onChange={(e) => setPrice({ ...price, date: e.target.value })} /></div>
                        <div className="fld"><label htmlFor="px-amt">Price</label><input id="px-amt" className="in mono" inputMode="decimal" value={price.close} onChange={(e) => setPrice({ ...price, close: e.target.value })} /></div>
                        <button className="btn" onClick={submitPrice} disabled={busy}>Save price</button>
                    </div>
                    <ErrorNote message={priceError} />
                    <div>
                        {[...state.prices].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 6).map((p) => {
                            const s = secOf(p.securityId);
                            const amt = formatMoney(p.close, s?.currency);
                            return (
                                <div key={p.id} className="lrow">
                                    <span className="mono" style={{ fontWeight: 600, width: 56 }}>{s?.symbol ?? '?'}</span>
                                    <span className="mono mute grow">{dayLabel(p.date, true)}</span>
                                    <span className="mono">{amt}</span>
                                    <button
                                        className="btn link sm instant"
                                        disabled={busy}
                                        onClick={() => confirm({ title: 'Delete this price?', body: `${s?.symbol ?? '?'} ${amt} on ${dayLabel(p.date, true)}.`, ok: 'Delete', onYes: () => remove(() => deletePrice(p.id), 'Price deleted') })}
                                    >
                                        Delete
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </section>
            </div>

            <Sheet
                open={tradeOpen}
                onClose={() => setTradeOpen(false)}
                id="tr-title"
                title="Record a trade"
                footer={
                    <>
                        <button className="btn ghost" onClick={() => setTradeOpen(false)}>Cancel</button>
                        <button className="btn" onClick={submitTrade} disabled={busy}>
                            {busy ? 'Saving…' : `Record ${trade.kind === 'buy' ? 'buy' : trade.kind === 'sell' ? 'sale' : 'dividend'}`}
                        </button>
                    </>
                }
            >
                <div className="seg" role="group" aria-label="Trade type" style={{ width: '100%' }}>
                    {(['buy', 'sell', 'dividend'] as InvestmentKind[]).map((k) => (
                        <button key={k} className={`transition-all duration-200 ${trade.kind === k ? 'on' : ''}`} aria-pressed={trade.kind === k} onClick={() => { setTrade({ ...trade, kind: k }); setTradeError(null); }}>
                            {KIND[k].label}
                        </button>
                    ))}
                </div>
                {investmentAccounts.length > 1 && (
                    // Not in the design (it has one brokerage); needed when there are several.
                    <div className="fld">
                        <label htmlFor="tr-acct">Account</label>
                        <select id="tr-acct" className="in" value={tradeAccount?.id ?? ''} onChange={(e) => setTrade({ ...trade, accountId: e.target.value })}>
                            {investmentAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                    </div>
                )}
                <div className="g2" style={{ gap: 12 }}>
                    <div className="fld">
                        <label htmlFor="tr-sec">Security</label>
                        <select id="tr-sec" className="in" value={tradeSecurity?.id ?? ''} onChange={(e) => setTrade({ ...trade, securityId: e.target.value })}>
                            {state.securities.map((s) => <option key={s.id} value={s.id}>{s.symbol} · {s.currency}</option>)}
                        </select>
                    </div>
                    <div className="fld"><label htmlFor="tr-date">Date</label><input id="tr-date" className="in" type="date" value={trade.date} max={today} onChange={(e) => setTrade({ ...trade, date: e.target.value })} /></div>
                </div>
                {trade.kind === 'dividend' ? (
                    <div className="fld"><label htmlFor="tr-dv">Amount received ({tradeCur})</label><input id="tr-dv" className="in mono" inputMode="decimal" value={trade.amount} onChange={(e) => setTrade({ ...trade, amount: e.target.value })} /></div>
                ) : (
                    <>
                        <div className="g3" style={{ gap: 12 }}>
                            <div className="fld"><label htmlFor="tr-u">Units</label><input id="tr-u" className="in mono" inputMode="decimal" value={trade.quantity} onChange={(e) => setTrade({ ...trade, quantity: e.target.value })} /></div>
                            <div className="fld"><label htmlFor="tr-p">Price ({tradeCur})</label><input id="tr-p" className="in mono" inputMode="decimal" value={trade.price} onChange={(e) => setTrade({ ...trade, price: e.target.value })} /></div>
                            <div className="fld"><label htmlFor="tr-f">Fees ({tradeCur})</label><input id="tr-f" className="in mono" inputMode="decimal" placeholder="0.00" value={trade.fees} onChange={(e) => setTrade({ ...trade, fees: e.target.value })} /></div>
                        </div>
                        <span className="hint">You hold {formatQuantity(held)} units on that date.</span>
                    </>
                )}
                <div className="g2" style={{ gap: 12 }}>
                    <div className="fld">
                        <label htmlFor="tr-cash">Cash account</label>
                        <select id="tr-cash" className="in" value={trade.cashAccountId} onChange={(e) => setTrade({ ...trade, cashAccountId: e.target.value })}>
                            <option value="">None, record units only</option>
                            {cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}
                        </select>
                    </div>
                    {needsCashAmount && (
                        <div className="fld"><label htmlFor="tr-ca">Cash amount ({cashAccount?.currency})</label><input id="tr-ca" className="in mono" inputMode="decimal" value={trade.cashAmount} onChange={(e) => setTrade({ ...trade, cashAmount: e.target.value })} /></div>
                    )}
                </div>
                <div className="receipt" style={{ background: 'var(--paper2)' }}>
                    <div className="ln" style={{ fontWeight: 600 }}>
                        <span>{trade.kind === 'dividend' ? 'Dividend received' : trade.kind === 'sell' ? 'Net proceeds' : 'Total cost'}</span>
                        <span>{formatMoney(tradeTotal, tradeCur)}</span>
                    </div>
                    <div className="ln mute" style={{ fontSize: 12 }}><span>{cashNote}</span></div>
                </div>
                {tradeError && <p className="err" role="alert">{tradeError}</p>}
            </Sheet>

            <Sheet
                open={secOpen}
                onClose={() => setSecOpen(false)}
                id="sc-title"
                title="Add a security"
                footer={
                    <>
                        <button className="btn ghost" onClick={() => setSecOpen(false)}>Cancel</button>
                        <button className="btn" onClick={submitSecurity} disabled={busy}>Add security</button>
                    </>
                }
            >
                <div className="g2" style={{ gap: 12 }}>
                    <div className="fld"><label htmlFor="sc-sym">Symbol</label><input id="sc-sym" className="in mono" placeholder="e.g. GLBX" value={sec.symbol} onChange={(e) => { setSec({ ...sec, symbol: e.target.value.toUpperCase() }); setSecError(null); }} /></div>
                    <div className="fld"><label htmlFor="sc-ex">Exchange</label><input id="sc-ex" className="in" placeholder="e.g. NYSE" value={sec.exchange} onChange={(e) => setSec({ ...sec, exchange: e.target.value })} /></div>
                </div>
                <div className="fld"><label htmlFor="sc-name">Name</label><input id="sc-name" className="in" value={sec.name} onChange={(e) => setSec({ ...sec, name: e.target.value })} /></div>
                <div className="g2" style={{ gap: 12 }}>
                    <div className="fld">
                        <label htmlFor="sc-type">Asset type</label>
                        <select id="sc-type" className="in" value={sec.assetType} onChange={(e) => setSec({ ...sec, assetType: e.target.value as AssetType })}>
                            {ASSET_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                        </select>
                    </div>
                    <div className="fld">
                        <label htmlFor="sc-cur">Currency</label>
                        <select id="sc-cur" className="in" value={sec.currency} onChange={(e) => setSec({ ...sec, currency: e.target.value })}>
                            {['USD', 'PHP', 'JPY', 'EUR'].map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                    </div>
                </div>
                {secError && <p className="err" role="alert">{secError}</p>}
            </Sheet>
        </div>
    );
}
