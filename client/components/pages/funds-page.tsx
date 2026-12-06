'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useFinance } from '@/lib/context';
import { Account, FUND_COLORS, FundAllocation } from '@/lib/types';
import { currencySymbol, formatMoney, parseMoney, subMoney, sumMoney, todayIso } from '@/lib/money';
import { useRequestId } from '@/lib/request-id';
import { TYPE_LABELS, dayLabel, slipSerial } from '@/lib/design';
import {
    DEFAULT_FUND_COLOR,
    FUND_NAME_MAX,
    Fund,
    FundEntry,
    Pocket,
    UNASSIGNED,
    apiFundId,
    fundEntries,
    lastActivity,
    overspendFixes,
    pocketsOf,
    unassignedOf,
    useFunds,
} from '@/lib/funds';
import { CloseButton, ModalShell } from '@/components/ui/modal';
import { ErrorNote, PathIcon, useAction, useToast } from '@/components/ui/bits';
import { FundBlock, FundChip, FundOpt, FundPick, cssVars, spendOpts } from '@/components/ui/funds';

/**
 * Funds: pockets inside one cash account. Markup follows the design's Funds
 * page (Funds-App.dc.html): account header, the "how this balance is split"
 * band, fund cards, the fund passbook, and three dialogs (transaction slip
 * with a fund picker, move between funds, start a fund).
 *
 * Funds and their ledger come from the data service (see lib/funds.tsx).
 * Money out and money in are real transactions that carry the fund they use,
 * so the server books the fund in the same write as the balance; moves
 * between funds never touch the ledger.
 *
 * Motion: root animate-fade-in like every page; dialogs use
 * components/ui/modal.tsx. Fund cards, fund picks and the split bar carry
 * design motion (new elements), see globals.css.
 */

const AMOUNT_LIMIT = 1_000_000;

type Modal =
    | { kind: 'tx'; init: Partial<TxForm> }
    | { kind: 'move'; init: Partial<MoveForm> }
    | { kind: 'new' };

interface Ctx {
    account: Account;
    cur: string;
    funds: Fund[];
    un: number;
    all: Pocket[];
    pocket: (id: string) => Pocket;
    money: (n: number) => string;
    today: string;
    /** Reallocate between funds (or Unassigned). Leaves the account balance alone. */
    /** requestId: one per move the person means, kept across a retry (F-10). */
    move: (from: string, to: string, amount: number, requestId?: string) => Promise<void>;
    onClose: () => void;
}

export function FundsPage({ accountId, onBack }: { accountId: string; onBack: () => void }) {
    const { state, dataVersion, listFundLedger, moveFunds } = useFinance();
    const { fundsOf } = useFunds();
    const [modal, setModal] = useState<Modal | null>(null);
    const account = state.accounts.find((a) => a.id === accountId);

    // The fund ledger, reloaded after every saved change (dataVersion).
    const [ledger, setLedger] = useState<{ rows: FundAllocation[] | null; error: string | null }>({ rows: null, error: null });
    const [ledgerTry, setLedgerTry] = useState(0);
    useEffect(() => {
        let cancelled = false;
        listFundLedger(accountId).then(
            (rows) => { if (!cancelled) setLedger({ rows, error: null }); },
            (err: unknown) => {
                if (!cancelled) setLedger((l) => ({ rows: l.rows, error: err instanceof Error ? err.message : 'Could not load the fund ledger.' }));
            },
        );
        return () => { cancelled = true; };
    }, [accountId, dataVersion, listFundLedger, ledgerTry]);

    if (!account) {
        return (
            <div className="card col animate-fade-in" style={{ alignItems: 'center', gap: 12, padding: '48px 20px', textAlign: 'center' }}>
                <p className="h" style={{ fontSize: 20 }}>This account is gone</p>
                <p className="mute">It may have been deleted. Its funds went with it.</p>
                <button className="btn ghost sm" onClick={onBack}>Back to accounts</button>
            </div>
        );
    }

    const cur = account.currency;
    const money = (n: number) => formatMoney(n, cur);
    const funds = fundsOf(account.id);
    const rows = ledger.rows ?? [];
    const total = account.balance;
    const un = unassignedOf(total, funds);
    const inFunds = sumMoney(funds.map((f) => f.balance));
    const pct = (n: number) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);
    const all = pocketsOf(total, funds);
    const pocket = (id: string): Pocket => all.find((p) => p.id === id) ?? all[0];
    const today = todayIso();

    const move = (from: string, to: string, amount: number, requestId?: string) =>
        moveFunds({ accountId: account.id, fromFundId: apiFundId(from), toFundId: apiFundId(to), amount, requestId });

    const close = () => setModal(null);
    const ctx: Ctx = { account, cur, funds, un, all, pocket, money, today, move, onClose: close };

    const openTx = (init: Partial<TxForm> = {}) => setModal({ kind: 'tx', init });
    const openMove = (init: Partial<MoveForm> = {}) => setModal({ kind: 'move', init });
    const openNew = () => setModal({ kind: 'new' });

    const initials = account.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '·';
    const seal = cssVars({ '--c': account.color, '--c2': 'rgba(255,255,255,.55)', '--t': '#FFFFFF' });
    const fundsWord = funds.length ? `${funds.length} ${funds.length === 1 ? 'fund' : 'funds'}` : 'no funds yet';
    const sub = `${TYPE_LABELS[account.type]} · ${cur} · ${fundsWord}`;
    const overdrawn = un < 0;
    // Unassigned goes below zero when something that already happened was
    // recorded (a reconciliation adjustment, a trade's cash leg, undoing a
    // transfer) and it held less than that. Offer the move that repairs it,
    // from the fund with the most money.
    const shortBy = overdrawn ? subMoney(0, un) : 0;
    const richest = [...funds].filter((f) => f.status === 'active').sort((a, b) => b.balance - a.balance)[0];

    const bar = [
        ...funds.map((f) => ({ key: f.id, name: f.name, color: f.color, cls: '', flex: Math.max(f.balance, 0), pct: `${pct(f.balance)}%`, title: `${f.name} ${money(f.balance)}` })),
        { key: UNASSIGNED, name: 'Unassigned', color: 'transparent', cls: 'un', flex: Math.max(un, 0), pct: `${pct(un)}%`, title: `Unassigned ${money(un)}` },
    ];
    const equation = `${funds.length} ${funds.length === 1 ? 'fund' : 'funds'} ${money(inFunds)} + Unassigned ${money(un)} = ${money(total)}`;

    return (
        <div className="col fxpage animate-fade-in" style={{ gap: 22 }}>
            {/* phone top bar */}
            <div className="fxtop">
                <button className="x" aria-label="Back to accounts" style={{ marginLeft: -8 }} onClick={onBack}>
                    <PathIcon d="m15 6-6 6 6 6" size={20} strokeWidth={2.2} />
                </button>
                <span className="fxseal" style={{ ...seal, width: 34, height: 34, fontSize: 10.5 }}>{initials}</span>
                <span className="col grow">
                    <span className="h" style={{ fontSize: 17 }}>{account.name}</span>
                    <span className="mute" style={{ fontSize: 12 }}>{sub}</span>
                </span>
            </div>

            {/* desktop header */}
            <header className="fxhead">
                <div className="col" style={{ gap: 8 }}>
                    <button className="fxcrumb" onClick={onBack}>
                        <PathIcon d="m15 6-6 6 6 6" size={15} strokeWidth={2.2} />
                        Accounts
                    </button>
                    <div className="row" style={{ gap: 14 }}>
                        <span className="fxseal" style={seal}>{initials}</span>
                        <div className="col" style={{ gap: 2 }}>
                            <h1 className="h" style={{ fontSize: 'clamp(26px, 3vw, 34px)' }}>{account.name}</h1>
                            <span className="mute" style={{ fontSize: 13.5 }}>{sub}</span>
                        </div>
                    </div>
                </div>
                <div className="wrap" style={{ gap: 10, alignItems: 'center' }}>
                    <button className="btn" onClick={() => openTx()}>
                        <PathIcon d="M12 5v14M5 12h14" size={16} strokeWidth={2.4} />
                        New transaction
                    </button>
                    <button className="btn ghost" onClick={() => openMove({ to: funds[0]?.id ?? UNASSIGNED })}>
                        <PathIcon d="M4 8h13l-3-3M20 16H7l3 3" size={16} />
                        Move between funds
                    </button>
                </div>
            </header>

            {/* balance band */}
            <section className="band ruled fxband">
                <div className="col" style={{ gap: 6 }}>
                    <span className="mute" style={{ fontSize: 13 }}>Account balance</span>
                    <span className="mono fxbal">{money(total)}</span>
                    <span style={{ fontSize: 13 }}>
                        <span className="mute">{money(inFunds)} in funds,</span>{' '}
                        <span style={{ color: overdrawn ? '#F2B38A' : '#7CE0BC', fontWeight: 600 }}>{money(un)} unassigned</span>
                    </span>
                </div>
                <div className="col" style={{ gap: 0, minWidth: 0 }}>
                    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                        <span className="mono" style={{ fontSize: 11, letterSpacing: '.14em', color: 'var(--side-ink)' }}>HOW THIS BALANCE IS SPLIT</span>
                    </div>
                    <div className="fxbar" role="img" aria-label={bar.map((b) => `${b.name} ${b.pct}`).join(', ')}>
                        {bar.map((b) => (
                            <span key={b.key} className={b.cls} style={{ ...cssVars({ '--c': b.color }), flex: `${b.flex} 1 0` }} title={b.title} />
                        ))}
                    </div>
                    <div className="fxleg">
                        {bar.map((b) => (
                            <span key={b.key}><i className={b.cls} style={cssVars({ '--c': b.color })} />{b.name} <b>{b.pct}</b></span>
                        ))}
                    </div>
                    <div className="fxsum">
                        <span>{equation}</span>
                        {/* Unassigned goes below zero when a recorded fact took more
                            than it held; say so rather than hide it. */}
                        {overdrawn
                            ? <span className="stamp" style={{ color: '#F2B38A' }}>Funds exceed balance</span>
                            : <span className="stamp">Balanced</span>}
                    </div>
                </div>
            </section>

            {/* phone actions */}
            <div className="ph-only fxacts2">
                <button className="btn" onClick={() => openTx()}>Spend</button>
                <button className="btn ghost" onClick={() => openTx({ dir: 'in' })}>Deposit</button>
                <button className="btn ghost" onClick={() => openMove({ to: funds[0]?.id ?? UNASSIGNED })}>Move</button>
            </div>

            {/* funds */}
            <section className="col" style={{ gap: 12 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                    <div className="col" style={{ gap: 2 }}>
                        <h2 className="h" style={{ fontSize: 19 }}>Funds</h2>
                        <span className="mute tb-only" style={{ fontSize: 13 }}>Pockets inside this account. Spending from a fund lowers only that fund.</span>
                    </div>
                    <button className="btn ghost sm" onClick={openNew}>+ New fund</button>
                </div>
                <div className="fxgrid">
                    {funds.map((f) => (
                        <article key={f.id} className="fxcard" style={cssVars({ '--c': f.color })}>
                            <span className="fxname"><span className="dot" style={{ background: f.color }} />{f.name}</span>
                            <span className="fxamt">{money(f.balance)}</span>
                            <div className="fxmeter" aria-hidden="true"><span style={{ width: `${Math.min(Math.max(pct(f.balance), 0), 100)}%` }} /></div>
                            <span className="fxlast">{pct(f.balance)}% of the account{ledger.rows ? ` · ${lastActivity(rows, f.id)}` : ''}</span>
                            <div className="fxacts">
                                <button className="btn ghost sm" onClick={() => openTx({ fund: f.id })}>Spend</button>
                                <button className="btn link sm" onClick={() => openMove({ from: f.id, to: UNASSIGNED })}>Move</button>
                            </div>
                        </article>
                    ))}
                    <article className="fxcard un">
                        <span className="fxname">
                            <span className="dot" style={{ background: 'transparent', border: '2px dashed var(--mute)', width: 11, height: 11 }} />
                            Unassigned
                        </span>
                        <span className={`fxamt ${overdrawn ? 'loss' : ''}`}>{money(un)}</span>
                        <div className="fxmeter" aria-hidden="true"><span style={{ width: `${Math.min(Math.max(pct(un), 0), 100)}%`, background: 'var(--mute)', opacity: 0.5 }} /></div>
                        <span className="fxlast">
                            {overdrawn
                                ? `Short by ${money(shortBy)}. Something already recorded (an adjustment, a trade or an undo) took more than was unassigned. Move money back from a fund.`
                                : 'Not in any fund yet. Spending with no fund comes from here.'}
                        </span>
                        <div className="fxacts">
                            {overdrawn && richest
                                ? <button className="btn sm" onClick={() => openMove({ from: richest.id, to: UNASSIGNED, amt: Math.min(shortBy, richest.balance).toFixed(2) })}>Move money back</button>
                                : <button className="btn ghost sm" onClick={() => openMove({ from: UNASSIGNED, to: funds[0]?.id ?? UNASSIGNED })}>Assign to a fund</button>}
                        </div>
                    </article>
                    <button className="fxcard add" onClick={openNew}>
                        <span className="fxplus"><PathIcon d="M12 5v14M5 12h14" size={18} strokeWidth={2.2} /></span>
                        <span style={{ fontWeight: 600 }}>New fund</span>
                        <span style={{ fontSize: 12.5 }}>Starts with money from Unassigned</span>
                    </button>
                </div>
            </section>

            <FundLedger
                entries={ledger.rows ? fundEntries(ledger.rows) : null}
                error={ledger.error}
                onRetry={() => setLedgerTry((n) => n + 1)}
                money={money}
            />

            {modal?.kind === 'tx' && <TxSlip ctx={ctx} init={modal.init} />}
            {modal?.kind === 'move' && <MoveSheet ctx={ctx} init={modal.init} />}
            {modal?.kind === 'new' && <NewFundSheet ctx={ctx} />}
        </div>
    );
}

// ---------- passbook ----------

function FundLedger({ entries, error, onRetry, money }: {
    entries: FundEntry[] | null;
    error: string | null;
    onRetry: () => void;
    money: (n: number) => string;
}) {
    const rows = (entries ?? []).map((e) => {
        const date = dayLabel(e.date);
        if (e.kind === 'move') {
            return {
                e, date, from: e.from, to: e.to,
                amount: <span className="mono st-move" style={{ fontWeight: 600 }}>{money(e.amount)}</span>,
                after: `${e.to.name} ${money(e.after)}`,
                afterShort: `${e.to.name} ${money(e.after)}`,
            };
        }
        if (e.kind === 'split') {
            return { e, date, amount: <span className="mono pos" style={{ fontWeight: 600 }}>+{money(e.amount)}</span>, after: '', afterShort: '' };
        }
        return {
            e, date, fund: e.pocket,
            amount: <span className={`mono ${e.kind === 'out' ? 'neg' : 'pos'}`} style={{ fontWeight: 600 }}>{e.kind === 'out' ? '−' : '+'}{money(e.amount)}</span>,
            after: `${e.pocket.name} ${money(e.after)}`,
            afterShort: `Left ${money(e.after)}`,
        };
    });

    const parts = (e: FundEntry) => e.kind === 'split'
        ? e.parts.map(([p, a]) => <FundChip key={p.id} p={p}>{p.name} {money(a)}</FundChip>)
        : null;
    const tagStamp = (e: FundEntry) => e.kind !== 'move' && e.kind !== 'split' && e.tag
        ? <span className="stamp">{e.tag === 'opening' ? 'Opening' : 'Correction'}</span>
        : null;

    return (
        <section className="card col" style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <h2 className="h" style={{ fontSize: 18 }}>Passbook entries</h2>
                <span className="mute" style={{ fontSize: 12.5 }}>Each entry shows the fund it used and that fund&apos;s balance after</span>
            </div>
            {error && (
                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <ErrorNote message={error} />
                    <button className="btn ghost sm" onClick={onRetry}>Try again</button>
                </div>
            )}
            {entries === null && !error && <p className="mute" style={{ padding: '18px 0 8px' }}>Loading fund activity…</p>}
            {entries !== null && rows.length === 0 && (
                <p className="mute" style={{ padding: '18px 0 8px' }}>
                    No fund activity yet. Start a fund to split this balance into pockets, then pick a fund when you log a withdrawal or deposit.
                </p>
            )}
            {rows.length > 0 && (
                <>
                    <div className="scroll tb-only">
                        <table className="ledger" style={{ minWidth: 760 }}>
                            <thead><tr><th>Date</th><th>Particulars</th><th>Fund</th><th className="r">Amount</th><th className="r">Fund after</th></tr></thead>
                            <tbody>
                                {rows.map((r) => (
                                    <tr key={r.e.id}>
                                        <td className="mono mute" style={{ whiteSpace: 'nowrap' }}>{r.date}</td>
                                        <td>
                                            <div className="row" style={{ gap: 8 }}>
                                                <span style={{ fontWeight: 600 }}>{r.e.description}</span>
                                                {r.e.kind === 'move' && <span className="stamp st-move">Reallocated</span>}
                                                {r.e.kind === 'split' && <span className="stamp st-cleared">Split by hand</span>}
                                                {tagStamp(r.e)}
                                            </div>
                                            {r.e.kind === 'split' && <div className="fxsplit">{parts(r.e)}</div>}
                                        </td>
                                        <td className="fxpart-cell">
                                            {r.e.kind === 'move' && r.from && r.to && (
                                                <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                                                    <FundChip p={r.from} /><span className="fxarrow">→</span><FundChip p={r.to} />
                                                </span>
                                            )}
                                            {r.fund && <FundChip p={r.fund} />}
                                            {r.e.kind === 'split' && <span className="mute" style={{ fontSize: 12.5 }}>{r.e.parts.length} funds</span>}
                                        </td>
                                        <td className="num">{r.amount}</td>
                                        <td className="num mute">{r.after}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="fxrows ph-only">
                        {rows.map((r) => (
                            <div key={r.e.id} className="fxrow">
                                <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
                                    <span style={{ fontWeight: 600 }}>{r.e.description}</span>
                                    {r.e.kind === 'move' && r.from && r.to && (
                                        <span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                                            <FundChip p={r.from} /><span className="fxarrow">→</span><FundChip p={r.to} />
                                        </span>
                                    )}
                                    {r.fund && (
                                        <span className="row" style={{ gap: 6 }}>
                                            <FundChip p={r.fund} /><span className="mono mute" style={{ fontSize: 11.5 }}>{r.date}</span>
                                        </span>
                                    )}
                                    {r.e.kind === 'split' && <div className="fxsplit" style={{ marginTop: 0 }}>{parts(r.e)}</div>}
                                </div>
                                <div className="col" style={{ textAlign: 'right', gap: 2 }}>
                                    {r.amount}
                                    <span className="mono mute" style={{ fontSize: 11.5 }}>{r.afterShort}</span>
                                </div>
                            </div>
                        ))}
                    </div>
                </>
            )}
        </section>
    );
}

// ---------- transaction slip with a fund ----------

interface TxForm {
    dir: 'out' | 'in';
    amt: string;
    desc: string;
    fund: string;
    split: boolean;
    parts: Record<string, string>;
}

function TxSlip({ ctx, init }: { ctx: Ctx; init: Partial<TxForm> }) {
    const [requestId] = useRequestId();
    const [moveRequestId, renewMoveRequestId] = useRequestId();
    const { addTransaction } = useFinance();
    const say = useToast();
    const { run, busy } = useAction();
    const { account, cur, funds, all, pocket, money, today } = ctx;
    const [form, setForm] = useState<TxForm>({ dir: 'out', amt: '', desc: '', fund: UNASSIGNED, split: false, parts: {}, ...init });
    const [error, setError] = useState<string | null>(null);
    const set = (patch: Partial<TxForm>) => { setError(null); setForm((f) => ({ ...f, ...patch })); };
    const blockRef = useRef<HTMLDivElement>(null);

    const isOut = form.dir === 'out';
    const amt = parseMoney(form.amt);
    const sel = pocket(form.fund);
    const blocked = isOut && amt > 0 && amt > sel.balance;
    const short = subMoney(amt, sel.balance);
    const splitting = form.split && !isOut;

    // On a phone the warning can sit below the fold; bring it into view.
    useEffect(() => {
        if (blocked) blockRef.current?.scrollIntoView({ block: 'nearest' });
    }, [blocked]);

    const opts = spendOpts(all, form.fund, isOut ? amt : 0, money);

    const fixes: { label: string; act: () => void }[] = [];
    if (blocked) {
        const { donor, enough } = overspendFixes(all, sel.id, amt, short);
        if (donor) {
            fixes.push({
                label: `Move ${money(short)} in from ${donor.name}`,
                act: () => void run(
                    () => ctx.move(donor.id, sel.id, short, moveRequestId),
                    setError,
                    `${money(short)} moved from ${donor.name} to ${sel.name}`,
                    'Could not move the money.',
                ).then((ok) => { if (ok) renewMoveRequestId(); }),
            });
        }
        if (enough) fixes.push({ label: `Spend from ${enough.name} instead`, act: () => set({ fund: enough.id }) });
    }

    const partOf = (id: string) => parseMoney(form.parts[id]);
    const partSum = sumMoney(funds.map((f) => partOf(f.id)));
    const rest = subMoney(amt, partSum);
    const partNeg = splitting && funds.some((f) => partOf(f.id) < 0);
    const splitBad = splitting && rest < 0;
    const tooBig = amt > AMOUNT_LIMIT;
    const cant = amt <= 0 || blocked || splitBad || partNeg || tooBig;
    const splitCount = funds.filter((f) => partOf(f.id) > 0).length + (rest > 0 ? 1 : 0);

    const checkError = splitBad
        ? `The split adds up to ${money(partSum)}, which is ${money(-rest)} more than the deposit.`
        : partNeg ? 'Split amounts can\'t be negative.'
            : tooBig ? 'Amounts over 1,000,000 aren\'t accepted.' : null;

    const save = async () => {
        if (cant || busy) return;
        const desc = form.desc.trim() || (isOut ? 'Withdrawal' : 'Deposit');
        const parts = funds.filter((f) => partOf(f.id) > 0).map((f) => ({ fundId: f.id, amount: partOf(f.id) }));
        // A real transaction that carries its fund: the server books the
        // fund in the same write as the balance, and refuses an overspend.
        const ok = await run(
            () => addTransaction({
                accountId: account.id,
                type: isOut ? 'expense' : 'income',
                category: isOut ? 'other-expense' : 'other-income',
                amount: amt,
                description: desc,
                date: new Date(today).toISOString(),
                tags: [],
                ...(splitting ? { fundSplit: parts } : { fundId: apiFundId(sel.id) }),
                requestId,
            }),
            setError,
            undefined,
            'Could not save the transaction.',
        );
        if (!ok) return;
        if (isOut) say(`${money(amt)} taken from ${sel.name}`);
        else if (splitting) {
            const n = parts.length + (rest > 0 ? 1 : 0);
            say(`${money(amt)} split across ${n} ${n === 1 ? 'fund' : 'funds'}`);
        } else say(`${money(amt)} added to ${sel.name}`);
        ctx.onClose();
    };

    const fundLabel = splitting ? `Split, ${splitCount} funds` : sel.name;
    const amtTxt = amt ? formatMoney(isOut ? -amt : amt, cur, { signed: true }) : money(0);

    return (
        <ModalShell open onClose={ctx.onClose} labelledBy="fx-tx-title" className={isOut ? 'slip slip-out' : 'slip slip-in'} modalClassName="fxmodal">
            <aside className="slipstub" aria-hidden="true">
                <div className="col" style={{ gap: 4 }}>
                    <span className="mono" style={{ fontSize: 10.5, letterSpacing: '.16em', opacity: 0.7 }}>FINSIGHT PASSBOOK</span>
                    <span className="h" style={{ fontSize: 19, lineHeight: 1.1 }}>{isOut ? 'Withdrawal slip' : 'Deposit slip'}</span>
                    <span className="mono" style={{ fontSize: 11.5, opacity: 0.7 }}>No. {slipSerial(null)}</span>
                </div>
                <div className="stubsum">
                    <span className="mono stubamt">{amtTxt}</span>
                    <div className="stubln"><span>Acct</span><span>{account.name}</span></div>
                    <div className="stubln"><span>Fund</span><span>{fundLabel}</span></div>
                    <div className="stubln"><span>Date</span><span>{dayLabel(today, true)}</span></div>
                </div>
                <span className={blocked ? 'stamp stubstamp' : 'stamp stubstamp st-cleared'}>
                    {blocked ? 'Not enough' : isOut ? `From ${sel.name}` : 'Deposit'}
                </span>
            </aside>

            <form className="slipbody" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                <div className="row sliphead" style={{ justifyContent: 'space-between', gap: 10 }}>
                    <div className="col" style={{ gap: 2 }}>
                        <span className="mono mute" style={{ fontSize: 11, letterSpacing: '.14em' }}>{isOut ? 'NEW ENTRY · MONEY OUT' : 'NEW ENTRY · MONEY IN'}</span>
                        <h2 id="fx-tx-title" className="h" style={{ fontSize: 22 }}>{isOut ? 'Spend from a fund' : 'Add money to funds'}</h2>
                    </div>
                    <CloseButton onClick={ctx.onClose} />
                </div>

                <div className="sliptabs" role="group" aria-label="Direction">
                    <button type="button" className={`sltab out ${isOut ? 'on' : ''}`} aria-pressed={isOut} onClick={() => set({ dir: 'out', split: false })}>
                        <PathIcon d="M12 5v14M6 13l6 6 6-6" size={18} strokeWidth={2.2} />
                        <span className="col" style={{ alignItems: 'flex-start' }}><b>Money out</b><small>Withdrawal</small></span>
                    </button>
                    <button type="button" className={`sltab in ${!isOut ? 'on' : ''}`} aria-pressed={!isOut} onClick={() => set({ dir: 'in' })}>
                        <PathIcon d="M12 19V5M6 11l6-6 6 6" size={18} strokeWidth={2.2} />
                        <span className="col" style={{ alignItems: 'flex-start' }}><b>Money in</b><small>Deposit</small></span>
                    </button>
                </div>

                <div className="slipamt">
                    <label htmlFor="fx-amt" className="sliplbl">Amount in figures</label>
                    <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                        <span className="mono slipsym">{currencySymbol(cur)}</span>
                        <input id="fx-amt" className="mono slipin" inputMode="decimal" placeholder="0.00" autoComplete="off" value={form.amt} onChange={(e) => set({ amt: e.target.value })} />
                        <span className="mono mute" style={{ fontSize: 13 }}>{cur}</span>
                    </div>
                </div>

                <div className="col" style={{ gap: 8 }}>
                    <label className="sliplbl" htmlFor="fx-desc">Particulars</label>
                    <input id="fx-desc" className="slipline" placeholder="What was it for?" value={form.desc} onChange={(e) => set({ desc: e.target.value })} />
                </div>

                <div className="fxacctline">
                    <span className="fxseal" style={{ ...cssVars({ '--c': account.color, '--c2': 'rgba(255,255,255,.55)', '--t': '#FFFFFF' }), width: 30, height: 30, fontSize: 9.5 }}>
                        {account.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('')}
                    </span>
                    <span className="col grow"><span className="sliplbl">Account</span><b>{account.name}</b></span>
                    <span className="mono mute" style={{ fontSize: 12.5 }}>{money(account.balance)}</span>
                </div>

                {/* one fund (money out, or money in without a split) */}
                {!splitting && (
                    <div className="col" style={{ gap: 10 }}>
                        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <div className="col" style={{ gap: 2 }}>
                                <span className="sliplbl">{isOut ? 'Spend from which fund?' : 'Which fund gets it?'}</span>
                                <span className="hint">{isOut ? 'Leave it on Unassigned if this isn\'t from a fund.' : 'Leave it on Unassigned and split it later, or split it now.'}</span>
                            </div>
                            {!isOut && funds.length > 0 && <button type="button" className="btn link sm" onClick={() => set({ split: true })}>Split across funds</button>}
                        </div>
                        <FundPick label="Fund" opts={opts} onPick={(id) => set({ fund: id })} />
                        {amt > 0 && !blocked && (
                            <div className="fxafter">
                                <FundChip p={sel} />
                                <span>{money(sel.balance)}</span>
                                <span className="fxarrow">→</span>
                                <b>{money(isOut ? subMoney(sel.balance, amt) : sumMoney([sel.balance, amt]))}</b>
                            </div>
                        )}
                    </div>
                )}

                {blocked && (
                    <FundBlock
                        ref={blockRef}
                        icon
                        title={`${sel.name} only has ${money(sel.balance)}`}
                        body={`This is ${money(short)} more than the fund holds, and a fund can't go below zero. Move money in first, or spend from another fund.`}
                        fixes={fixes}
                    />
                )}

                {/* split by hand (money in) */}
                {splitting && (
                    <div className="col" style={{ gap: 10 }}>
                        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <div className="col" style={{ gap: 2 }}>
                                <span className="sliplbl">Split by hand</span>
                                <span className="hint">Type how much goes to each fund. The rest stays in Unassigned.</span>
                            </div>
                            <button type="button" className="btn link sm" onClick={() => set({ split: false })}>Put it all in one fund</button>
                        </div>
                        <div className="fxparts">
                            {funds.map((f) => (
                                <div key={f.id} className="fxpart">
                                    <FundChip p={f} style={{ justifySelf: 'start' }} />
                                    <input
                                        className="in"
                                        inputMode="decimal"
                                        placeholder="0.00"
                                        value={form.parts[f.id] ?? ''}
                                        aria-label={`Amount for ${f.name}`}
                                        onChange={(e) => { const v = e.target.value; setError(null); setForm((s) => ({ ...s, parts: { ...s.parts, [f.id]: v } })); }}
                                    />
                                </div>
                            ))}
                            <div className="fxpart rest">
                                <span className="fxfund un" style={{ justifySelf: 'start' }}>Unassigned</span>
                                <span className={rest < 0 ? 'mono loss' : 'mono'}>{money(rest)}</span>
                            </div>
                        </div>
                    </div>
                )}

                <ErrorNote message={checkError ?? error} />

                <div className="slipfoot">
                    <span className="hint">{isOut ? `Only ${sel.name} goes down. The other funds stay as they are.` : 'Funds plus Unassigned will still equal the balance.'}</span>
                    <div className="wrap">
                        <button type="button" className="btn ghost" onClick={ctx.onClose}>Cancel</button>
                        <button type="submit" className="btn slipgo" disabled={cant || busy}>
                            {busy ? 'Saving…' : isOut ? 'Record withdrawal' : 'Record deposit'}
                        </button>
                    </div>
                </div>
            </form>
        </ModalShell>
    );
}

// ---------- move between funds ----------

interface MoveForm { from: string; to: string; amt: string }

function MoveSheet({ ctx, init }: { ctx: Ctx; init: Partial<MoveForm> }) {
    const [requestId] = useRequestId();
    const { run, busy } = useAction();
    const { account, cur, all, pocket, money } = ctx;
    const [form, setForm] = useState<MoveForm>({ from: UNASSIGNED, to: UNASSIGNED, amt: '', ...init });
    const [error, setError] = useState<string | null>(null);
    const set = (patch: Partial<MoveForm>) => { setError(null); setForm((f) => ({ ...f, ...patch })); };

    const amt = parseMoney(form.amt);
    const from = pocket(form.from), to = pocket(form.to);
    const over = amt > from.balance;
    const cant = amt <= 0 || over || form.from === form.to;
    const preview = amt > 0 && !over;

    const fromOpts: FundOpt[] = all.map((p) => {
        const on = form.from === p.id;
        return { p, on, sub: on && preview ? `${money(p.balance)} → ${money(subMoney(p.balance, amt))}` : money(p.balance), extra: p.balance <= 0 && !on ? 'dim' : undefined };
    });
    const toOpts: FundOpt[] = all.map((p) => {
        const on = form.to === p.id;
        return { p, on, sub: on && preview ? `${money(p.balance)} → ${money(sumMoney([p.balance, amt]))}` : money(p.balance), extra: p.id === form.from ? 'dim' : undefined };
    });

    const save = async () => {
        if (cant || busy) return;
        const ok = await run(
            () => ctx.move(form.from, form.to, amt, requestId),
            setError,
            `${money(amt)} moved to ${to.name}. Balance unchanged.`,
            'Could not move the money.',
        );
        if (ok) ctx.onClose();
    };

    return (
        <ModalShell open onClose={ctx.onClose} labelledBy="fx-mv-title" className="sheet fxsheet" modalClassName="fxmodal">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div className="col" style={{ gap: 2 }}>
                    <span className="mono mute" style={{ fontSize: 11, letterSpacing: '.14em' }}>REALLOCATION · {account.name.toUpperCase()}</span>
                    <h2 id="fx-mv-title" className="h" style={{ fontSize: 22 }}>Move money between funds</h2>
                </div>
                <CloseButton onClick={ctx.onClose} />
            </div>

            <div className="slipamt">
                <label htmlFor="fx-mv-amt" className="sliplbl">Amount to move</label>
                <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                    <span className="mono slipsym">{currencySymbol(cur)}</span>
                    <input id="fx-mv-amt" className="mono slipin" inputMode="decimal" placeholder="0.00" autoComplete="off" value={form.amt} onChange={(e) => set({ amt: e.target.value })} />
                    {from.balance > 0 && (
                        <button type="button" className="btn link sm" onClick={() => set({ amt: money(from.balance).replace(/[^0-9.,]/g, '') })}>All {money(from.balance)}</button>
                    )}
                </div>
            </div>

            <div className="fxmove">
                <div className="col" style={{ gap: 8 }}>
                    <span className="sliplbl">From</span>
                    <FundPick label="From fund" opts={fromOpts} onPick={(id) => set({ from: id, to: form.to === id ? form.from : form.to })} />
                </div>
                <div className="fxmid" aria-hidden="true"><span><PathIcon d="M5 12h14M13 6l6 6-6 6" size={20} strokeWidth={2.2} /></span></div>
                <div className="col" style={{ gap: 8 }}>
                    <span className="sliplbl">To</span>
                    <FundPick label="To fund" opts={toOpts} onPick={(id) => set({ to: id })} />
                </div>
            </div>

            <ErrorNote message={over ? `${from.name} only has ${money(from.balance)}. A fund can't go below zero.` : error} />

            <div className="fxnote">
                <PathIcon d="M3 7h18v13H3zM5 7V4h12v3" size={18} style={{ marginTop: 1 }} />
                <span>This stays inside {account.name}, so it isn&apos;t a transfer. The account balance stays at <b className="mono">{money(account.balance)}</b>, only the split changes.</span>
            </div>

            <div className="wrap" style={{ justifyContent: 'flex-end', paddingTop: 6, borderTop: '1.5px dashed var(--line)' }}>
                <button className="btn ghost" onClick={ctx.onClose}>Cancel</button>
                <button className="btn slipgo" onClick={() => void save()} disabled={cant || busy}>{busy ? 'Moving…' : amt > 0 ? `Move ${money(amt)}` : 'Move money'}</button>
            </div>
        </ModalShell>
    );
}

// ---------- start a fund ----------

const FUND_IDEAS = ['Gifts', 'School', 'Health', 'Car upkeep'];

function NewFundSheet({ ctx }: { ctx: Ctx }) {
    const [requestId] = useRequestId();
    const { addFund } = useFinance();
    const { run, busy } = useAction();
    const { account, cur, funds, un, money } = ctx;
    const [name, setName] = useState('');
    const [color, setColor] = useState(DEFAULT_FUND_COLOR);
    const [amtText, setAmtText] = useState('');
    const [saveError, setSaveError] = useState<string | null>(null);

    const amt = parseMoney(amtText);
    const trimmed = name.trim();
    const taken = funds.some((f) => f.name.toLowerCase() === trimmed.toLowerCase()) || trimmed.toLowerCase() === 'unassigned';
    const over = amt > un;
    const long = trimmed.length > FUND_NAME_MAX;
    const cant = !trimmed || taken || over || amt < 0 || long;
    const error = taken
        ? `There is already a fund called ${trimmed}.`
        : long ? `Keep the name to ${FUND_NAME_MAX} characters or fewer.`
            : over ? `Unassigned only has ${money(un)}.`
                : amt < 0 ? 'The starting amount can\'t be negative.' : saveError;
    const ideas = FUND_IDEAS.filter((n) => !funds.some((f) => f.name === n));
    const preview: Pocket = { id: 'new', name: trimmed || 'New fund', color, balance: amt };

    const save = async () => {
        if (cant || busy) return;
        const ok = await run(
            () => addFund({ accountId: account.id, name: trimmed, color, startingAmount: Math.max(amt, 0), requestId }),
            setSaveError,
            `${trimmed} fund started`,
            'Could not start the fund.',
        );
        if (ok) ctx.onClose();
    };

    return (
        <ModalShell open onClose={ctx.onClose} labelledBy="fx-nf-title" className="sheet fxsheet nf" modalClassName="fxmodal">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div className="col" style={{ gap: 2 }}>
                    <span className="mono mute" style={{ fontSize: 11, letterSpacing: '.14em' }}>NEW FUND · {account.name.toUpperCase()}</span>
                    <h2 id="fx-nf-title" className="h" style={{ fontSize: 22 }}>Start a fund</h2>
                </div>
                <CloseButton onClick={ctx.onClose} />
            </div>

            <div className="col" style={{ gap: 8 }}>
                <label className="sliplbl" htmlFor="fx-nf-name">Fund name</label>
                <input
                    id="fx-nf-name"
                    className="slipline"
                    style={{ fontSize: 20, fontFamily: 'var(--font-heading)', fontWeight: 600 }}
                    placeholder="e.g. Gifts"
                    autoComplete="off"
                    value={name}
                    onChange={(e) => { setSaveError(null); setName(e.target.value); }}
                />
                {ideas.length > 0 && (
                    <div className="wrap" style={{ gap: 6 }}>
                        {ideas.map((n) => <button key={n} type="button" className="chip" onClick={() => setName(n)}>{n}</button>)}
                    </div>
                )}
            </div>

            <div className="col" style={{ gap: 8 }}>
                <span className="sliplbl">Colour</span>
                <div className="fxcols">
                    {FUND_COLORS.map(({ hex: v, label }) => (
                        <button
                            key={v}
                            type="button"
                            className="fxcol"
                            style={cssVars({ '--c': v, '--ring': color === v ? 'var(--ink)' : 'transparent' })}
                            aria-label={label}
                            aria-pressed={color === v}
                            onClick={() => setColor(v)}
                        />
                    ))}
                </div>
            </div>

            <div className="slipamt">
                <label htmlFor="fx-nf-amt" className="sliplbl">Starting amount, from Unassigned</label>
                <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                    <span className="mono slipsym">{currencySymbol(cur)}</span>
                    <input id="fx-nf-amt" className="mono slipin" inputMode="decimal" placeholder="0.00" autoComplete="off" value={amtText} onChange={(e) => setAmtText(e.target.value)} />
                </div>
                <p className="hint" style={{ marginTop: 8 }}>Unassigned has {money(un)}. You can leave this at zero and add money later.</p>
            </div>

            <ErrorNote message={error} />

            <div className="fxmini">
                <span className="fxfund un">Unassigned</span><span />
                <span className="mono">{money(un)} → {money(subMoney(un, Math.max(Math.min(amt, un), 0)))}</span>
                <FundChip p={preview} /><span />
                <span className="mono" style={{ fontWeight: 600 }}>+{money(amt)}</span>
            </div>

            <div className="wrap" style={{ justifyContent: 'flex-end', paddingTop: 6, borderTop: '1.5px dashed var(--line)' }}>
                <button className="btn ghost" onClick={ctx.onClose}>Cancel</button>
                <button className="btn" onClick={() => void save()} disabled={cant || busy}>{busy ? 'Starting…' : 'Create fund'}</button>
            </div>
        </ModalShell>
    );
}
