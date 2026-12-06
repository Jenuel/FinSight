'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useFinance } from '@/lib/context';
import { Account, DEFAULT_CATEGORIES, Transaction, TransactionType } from '@/lib/types';
import { parseQuickLog } from '@/lib/quick-log-parser';
import { currencySymbol, formatMoney, subMoney, todayIso } from '@/lib/money';
import { isLedgerAccount, isOrphanedTradeLeg, isOrphanedTransferLeg } from '@/lib/ledger';
import { useRequestId } from '@/lib/request-id';
import { amountInWords, categoryColor, categoryName, dayLabel, slipSerial, TabId } from '@/lib/design';
import { CloseButton, ModalShell, Sheet } from '@/components/ui/modal';
import { PathIcon, useAction, useConfirm, useToast } from '@/components/ui/bits';
import { UNASSIGNED, apiFundId, fundIdIn, overspendFixes, pocketsOf, useFunds } from '@/lib/funds';
import { FundBlock, FundPick, spendOpts } from '@/components/ui/funds';
import { closedSessionCovering } from '@/lib/reconciliation';

/**
 * Transaction dialogs shared by every page: quick log (N), the transaction slip
 * (new / edit), the transfer slip and the locked-entry sheet. Markup follows the
 * design; deletes go through the shared confirm sheet (components/ui/bits.tsx).
 *
 * Motion (see docs/motion.md):
 *   every dialog            ModalShell: fade-in wrapper, scrim transition-opacity,
 *                           panel animate-fade-in-up + transition-all duration-200
 *   close buttons           transition-all duration-150 (CloseButton)
 *   quick log input         transition-all duration-200
 *   quick log receipt       transition-all duration-200
 *   "can't read" block      transition-colors
 *   quick log focus         focus after 100ms, and after 50ms when opened with N
 *   direction tabs          .sltab (150ms)
 *   amount panel            .slipamt transition-all duration-200
 *   particulars / fee       .slipline (200ms)
 *   Today / Yesterday       .cpick (design CSS transition)
 *   swap button             .rswap (design CSS transition)
 * New in the redesign (design motion): account / category / date dropdowns (.ddbtn,
 * .ddpop ddIn 160ms, .ddchev turn, .calday), receipt field dropdowns (.qfbtn).
 *
 * Funds (design: Funds page): on an account that has funds, a new withdrawal or
 * deposit picks a fund (Unassigned if none) in the slip and the quick log, and
 * spending more than a fund holds is blocked. Accounts without funds, and edits
 * to existing entries, work exactly as before. The fund goes with the new
 * transaction (`fundId`), and the server books it in the same write. See lib/funds.tsx.
 */

interface TxDraft {
    accountId: string;
    type: TransactionType;
    category: string;
    amount: number;
    description: string;
    date: string;
    /** Fund for a new entry on an account with funds (Unassigned when absent). */
    fundId?: string;
}

interface LedgerModals {
    openQuickLog: (opts?: { viaHotkey?: boolean }) => void;
    openNewTransaction: (draft?: Partial<TxDraft>) => void;
    openTransaction: (txn: Transaction) => void;
    openTransfer: () => void;
    requestDelete: (txnId: string) => void;
}

const LedgerModalsContext = createContext<LedgerModals | null>(null);

export function useLedgerModals() {
    const ctx = useContext(LedgerModalsContext);
    if (!ctx) throw new Error('useLedgerModals must be used within LedgerModalsProvider');
    return ctx;
}

type Open =
    | { kind: 'quick'; viaHotkey: boolean }
    | { kind: 'tx'; id: string | null; draft: TxDraft }
    | { kind: 'locked'; txnId: string }
    | { kind: 'xfer' }
    | null;

const blankDraft = (accountId: string): TxDraft => ({
    accountId,
    type: 'expense',
    category: 'food',
    amount: 0,
    description: '',
    date: todayIso(),
});

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const yesterdayIso = () => { const d = new Date(); d.setDate(d.getDate() - 1); return isoOf(d); };
const parseIso = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const num = (v: string) => parseFloat(v.replace(/,/g, '')) || 0;
const signedMoney = (t: Transaction, cur?: string) => formatMoney(t.type === 'income' ? t.amount : -t.amount, cur, { signed: true });

/** "Tue, 3 Dec", or with the year when it isn't this year. */
function calLabel(date: string) {
    if (!date) return 'Pick a date';
    const d = parseIso(date);
    return `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}${String(d.getFullYear()) === todayIso().slice(0, 4) ? '' : ` ${d.getFullYear()}`}`;
}

function calHint(date: string) {
    if (!date) return '';
    const diff = Math.round((parseIso(todayIso()).getTime() - parseIso(date).getTime()) / 86400000);
    return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : diff > 1 ? `${diff} days ago` : `In ${-diff} day${diff === -1 ? '' : 's'}`;
}

// ---------------------------------------------------------------------------
// Shared bits: dropdown placement, calendar, field icons
// ---------------------------------------------------------------------------

interface DdPos { up: boolean; off: number; mh: number }

/** Open a slip dropdown below its button, or above it when there's more room there. */
function placeDd(e: React.MouseEvent<HTMLElement>, need = 220): DdPos | null {
    const el = e.currentTarget;
    const box = el.closest('.slip');
    const wrap = el.closest('.ddwrap');
    if (!box || !wrap) return null;
    const r = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    const below = b.bottom - r.bottom - 18;
    const above = r.top - b.top - 18;
    const up = below < need && above > below;
    const mh = Math.max(150, Math.min(330, up ? above : below));
    return up ? { up: true, off: w.bottom - r.top + 6, mh } : { up: false, off: r.bottom - w.top + 6, mh };
}

const popStyle = (p: DdPos | null): React.CSSProperties | undefined =>
    !p ? undefined : p.up ? { top: 'auto', bottom: Math.round(p.off), transformOrigin: 'bottom center' } : { top: Math.round(p.off) };
const listStyle = (p: DdPos | null): React.CSSProperties | undefined => (p ? { maxHeight: Math.round(p.mh - 44) } : undefined);

const Chevron = ({ size = 16, cls = 'ddchev' }: { size?: number; cls?: string }) => (
    <svg className={cls} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={size === 16 ? 2.4 : 2.6} strokeLinecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
);
const CalIcon = ({ size = 18 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={size === 18 ? 2 : 2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
);

/** The design's calendar popover body. Future days can't be picked. */
function Calendar({ date, onPick }: { date: string; onPick: (date: string) => void }) {
    const today = todayIso();
    const [view, setView] = useState((date || today).slice(0, 7));
    const y = Number(view.slice(0, 4));
    const m = Number(view.slice(5, 7)) - 1;
    const lead = (new Date(y, m, 1).getDay() + 6) % 7;
    const dim = new Date(y, m + 1, 0).getDate();
    const cells = Math.ceil((lead + dim) / 7) * 7;
    const shift = (k: number) => { const t = new Date(y, m + k, 1); setView(`${t.getFullYear()}-${pad(t.getMonth() + 1)}`); };
    return (
        <>
            <div className="calhead">
                <button className="calnav" aria-label="Previous month" onClick={() => shift(-1)}><PathIcon d="m15 6-6 6 6 6" size={16} strokeWidth={2.4} /></button>
                <span className="col" style={{ alignItems: 'center' }}>
                    <span className="h" style={{ fontSize: 15 }}>{MONTHS[m]}</span>
                    <span className="mono mute" style={{ fontSize: 10.5, letterSpacing: '.14em' }}>{y}</span>
                </span>
                <button className="calnav" aria-label="Next month" onClick={() => shift(1)}><PathIcon d="m9 6 6 6-6 6" size={16} strokeWidth={2.4} /></button>
            </div>
            <div className="calgrid">
                {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((w, i) => <span key={i} className="calwd">{w}</span>)}
                {Array.from({ length: cells }, (_, i) => {
                    const d = new Date(y, m, 1 - lead + i);
                    const ds = isoOf(d);
                    const cls = [
                        d.getMonth() !== m ? 'out' : '',
                        ds === date ? 'on' : '',
                        ds === today ? 'today' : '',
                        ds > today ? 'future' : '',
                        d.getDay() === 0 || d.getDay() === 6 ? 'wkend' : '',
                    ].filter(Boolean).join(' ');
                    return (
                        <button
                            key={ds}
                            className={`calday ${cls}`}
                            aria-label={`${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`}
                            aria-pressed={ds === date}
                            disabled={ds > today}
                            onClick={() => onPick(ds)}
                        >
                            {d.getDate()}
                        </button>
                    );
                })}
            </div>
            <div className="calfoot">
                <span className="mono mute" style={{ fontSize: 11 }}>{calHint(date)}</span>
                <button className="btn link sm" onClick={() => onPick(today)}>Jump to today</button>
            </div>
        </>
    );
}

/** Search field of a dropdown: Enter picks the first match, Escape closes only the dropdown. */
function DdSearch({ placeholder, value, onChange, onEnter, onEscape }: {
    placeholder: string; value: string; onChange: (v: string) => void; onEnter: () => void; onEscape: () => void;
}) {
    return (
        <input
            className="ddsearch"
            autoFocus
            placeholder={placeholder}
            aria-label={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onEscape(); }
                if (e.key === 'Enter') { e.preventDefault(); onEnter(); }
            }}
        />
    );
}

/** Keeps Escape inside an open dropdown from closing the whole dialog. */
const escapeCloses = (open: boolean, close: () => void) => (e: React.KeyboardEvent) => {
    if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
};

const accountMatches = (a: Account, q: string) => !q || a.name.toLowerCase().includes(q) || a.currency.toLowerCase().includes(q) || a.type.includes(q);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function LedgerModalsProvider({ children, onGoTo }: { children: React.ReactNode; onGoTo?: (tab: TabId) => void }) {
    const { state, deleteTransaction, deleteTransfer } = useFinance();
    const ledgerAccounts = useMemo(() => state.accounts.filter(isLedgerAccount), [state.accounts]);
    const [open, setOpen] = useState<Open>(null);
    const confirm = useConfirm();
    const { run, busy } = useAction();
    const say = useToast();

    const firstAccount = ledgerAccounts[0]?.id ?? '';

    const askDelete = useCallback((txnId: string) => {
        // A delete is already on its way (STATE-06): asking again would send it twice.
        if (busy) return;
        const txn = state.transactions.find((t) => t.id === txnId);
        if (!txn) return;
        if (txn.transferGroup && txn.transferRole && txn.transferRole !== 'trade') {
            const group = txn.transferGroup;
            const n = state.transactions.filter((t) => t.transferGroup === group).length;
            // The other account was deleted: only this account changes.
            const oneSided = isOrphanedTransferLeg(txn, state.transactions);
            const here = state.accounts.find((a) => a.id === txn.accountId)?.name ?? 'this account';
            confirm({
                title: oneSided ? 'Delete this entry?' : 'Delete this transfer?',
                body: oneSided
                    ? `The other account was deleted, so only ${here} changes: ${n === 1 ? 'this row goes' : `these ${n} rows go`} and its balance is restored.`
                    : `All ${n} rows go, and both balances are restored.`,
                ok: n === 1 ? 'Delete entry' : `Delete ${n} rows`,
                onYes: async () => { if (await run(() => deleteTransfer(group), say, 'Transfer deleted')) setOpen(null); },
            });
            return;
        }
        const acc = state.accounts.find((a) => a.id === txn.accountId);
        confirm({
            title: 'Delete this transaction?',
            body: `Its effect on ${acc?.name ?? 'the account'} is reversed.`,
            ok: 'Delete',
            onYes: async () => { if (await run(() => deleteTransaction(txn.id), say, 'Transaction deleted')) setOpen(null); },
        });
    }, [busy, state.transactions, state.accounts, confirm, run, say, deleteTransaction, deleteTransfer]);

    const api = useMemo<LedgerModals>(() => ({
        openQuickLog: (opts) => setOpen({ kind: 'quick', viaHotkey: Boolean(opts?.viaHotkey) }),
        openNewTransaction: (draft) => setOpen({ kind: 'tx', id: null, draft: { ...blankDraft(firstAccount), ...draft } }),
        openTransaction: (txn) => {
            // Transfer and trade legs change only through their parent, and an
            // adjustment only by reopening the reconciliation that booked it.
            if (txn.transferRole || txn.isAdjustment) {
                setOpen({ kind: 'locked', txnId: txn.id });
                return;
            }
            setOpen({
                kind: 'tx',
                id: txn.id,
                draft: {
                    accountId: txn.accountId,
                    type: txn.type,
                    category: txn.category,
                    amount: txn.amount,
                    description: txn.description,
                    date: txn.date.slice(0, 10),
                },
            });
        },
        openTransfer: () => setOpen({ kind: 'xfer' }),
        requestDelete: askDelete,
    }), [firstAccount, askDelete]);

    const close = useCallback(() => setOpen(null), []);

    return (
        <LedgerModalsContext.Provider value={api}>
            {children}
            <QuickLog
                open={open?.kind === 'quick'}
                viaHotkey={open?.kind === 'quick' && open.viaHotkey}
                onClose={close}
                onFullForm={(draft) => setOpen({ kind: 'tx', id: null, draft })}
            />
            {open?.kind === 'tx' && (
                <TransactionSlip key={open.id ?? 'new'} id={open.id} initial={open.draft} onClose={close} onDelete={askDelete} />
            )}
            {open?.kind === 'locked' && (
                <LockedSheet
                    txnId={open.txnId}
                    onClose={close}
                    onDelete={askDelete}
                    onGoToInvestments={() => { close(); onGoTo?.('investments' as TabId); }}
                    onGoToReconcile={() => { close(); onGoTo?.('reconcile' as TabId); }}
                />
            )}
            {open?.kind === 'xfer' && <TransferSlip onClose={close} />}
        </LedgerModalsContext.Provider>
    );
}

// ---------------------------------------------------------------------------
// Quick log
// ---------------------------------------------------------------------------

type QField = 'type' | 'amt' | 'cat' | 'acct' | 'date' | 'desc' | 'fund';
type QOverrides = Partial<Record<QField, string>>;

const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "… fund Spend Money" in a quick log line, up to an "on Mon D" date or the end. */
const FUND_PHRASE = /\s+fund\s+(.+?)(?=\s+on\s+[a-z]{3}\s+\d|\s*$)/i;

function QuickLog({ open, viaHotkey, onClose, onFullForm }: {
    open: boolean;
    viaHotkey: boolean;
    onClose: () => void;
    onFullForm: (draft: TxDraft) => void;
}) {
    const { state, addTransaction } = useFinance();
    const [requestId, renewRequestId] = useRequestId();
    const { fundsOf } = useFunds();
    const ledgerAccounts = useMemo(() => state.accounts.filter(isLedgerAccount), [state.accounts]);
    const { run, busy } = useAction();
    const say = useToast();
    const inputRef = useRef<HTMLInputElement>(null);
    const today = todayIso();

    // The design keeps what was typed (orig) and the fields fixed on the receipt
    // (overrides); a fix rewrites the line above to match.
    const [line, setLine] = useState('');
    const [orig, setOrig] = useState<string | null>(null);
    const [qo, setQo] = useState<QOverrides>({});
    const [dd, setDd] = useState<'cat' | 'acct' | 'date' | null>(null);
    const [ddq, setDdq] = useState('');
    const [pos, setPos] = useState<{ t: number; r: number } | null>(null);
    const [saveError, setSaveError] = useState<string | null>(null);

    // client/ focus timing: 50ms after the N key, 100ms after any open.
    useEffect(() => {
        if (!open) return;
        const timers = [setTimeout(() => inputRef.current?.focus(), 100)];
        if (viaHotkey) timers.push(setTimeout(() => inputRef.current?.focus(), 50));
        return () => timers.forEach(clearTimeout);
    }, [open, viaHotkey]);

    /**
     * Parse a line, taking out a "fund <name>" phrase when it names a fund of
     * the parsed account. Anything else reads exactly as it did before funds.
     */
    const parseLine = (text: string) => {
        let fundTxt = '';
        const stripped = text.replace(FUND_PHRASE, (_m, g: string) => { fundTxt = g.trim(); return ''; });
        const plain = () => ({ p: parseQuickLog(text, ledgerAccounts), fund: null as string | null });
        if (!fundTxt) return plain();
        const p = parseQuickLog(stripped, ledgerAccounts);
        if (!p.isValid) return plain();
        const funds = fundsOf(p.accountId ?? ledgerAccounts[0]?.id ?? '');
        const want = fundTxt.toLowerCase();
        const hit = want === 'unassigned'
            ? UNASSIGNED
            : (funds.find((f) => f.name.toLowerCase() === want) ?? funds.find((f) => f.name.toLowerCase().startsWith(want)))?.id;
        return hit ? { p, fund: hit } : plain();
    };

    const merge = (text: string, o: QOverrides) => {
        if (!text.trim()) return null;
        const { p, fund: parsedFund } = parseLine(text);
        if (!p.isValid) return { ok: false as const, message: p.message };
        const type = (o.type as TransactionType | undefined) ?? p.type;
        const cats = DEFAULT_CATEGORIES.filter((c) => c.type === type).map((c) => c.id);
        let cat = o.cat ?? p.category;
        if (!cats.includes(cat)) cat = type === 'income' ? 'other-income' : 'other-expense';
        const abs = o.amt != null ? Math.abs(num(o.amt)) : Math.abs(p.amount);
        const acct = o.acct ?? p.accountId ?? ledgerAccounts[0]?.id ?? '';
        return {
            ok: true as const,
            type,
            cats,
            cat,
            abs,
            acct,
            // A fund of another account (after the account was changed) falls back to Unassigned.
            fund: fundIdIn(fundsOf(acct), o.fund ?? parsedFund),
            date: o.date ?? p.dateString ?? today,
            desc: o.desc != null ? o.desc.trim() || 'Quick Log' : p.description || 'Quick Log',
            parsedType: p.type,
            parsedAmt: String(Math.abs(p.amount)),
            parsedDesc: p.description,
        };
    };

    const typed = orig ?? line;
    const Q = merge(typed, qo);
    const account = Q?.ok ? state.accounts.find((a) => a.id === Q.acct) : undefined;
    // Funds of the chosen account: a Fund row shows only when it has some.
    const qFunds = account ? fundsOf(account.id) : [];
    const qPockets = account && qFunds.length ? pocketsOf(account.balance, qFunds) : [];
    const qFund = Q?.ok ? qPockets.find((p) => p.id === Q.fund) : undefined;
    const qFundShort = Boolean(Q?.ok && Q.type === 'expense' && qFund && Q.abs > qFund.balance);
    const qErr = !Q?.ok ? '' : !(Q.abs > 0) ? 'Enter an amount above zero.' : Q.abs > 1000000 ? "Amounts over 1,000,000 can't be quick-logged." : !account ? 'Pick an account.'
        : qFundShort && qFund ? `${qFund.name} only has ${formatMoney(qFund.balance, account.currency)}. Pick another fund, or move money in first.` : '';
    const canSave = Boolean(Q?.ok) && !qErr;

    const compose = (q: NonNullable<typeof Q> & { ok: true }) => {
        const amt = q.abs > 0 ? String(+q.abs.toFixed(2)) : '0';
        const desc = q.desc && q.desc !== 'Quick Log' ? ` ${q.desc.charAt(0).toLowerCase()}${q.desc.slice(1)}` : '';
        const date = q.date && q.date !== today ? ` on ${MON3[Number(q.date.slice(5, 7)) - 1]} ${Number(q.date.slice(8, 10))}` : '';
        const acc = state.accounts.find((a) => a.id === q.acct);
        const fundName = q.fund === UNASSIGNED ? '' : fundsOf(q.acct).find((f) => f.id === q.fund)?.name;
        return `${q.type === 'income' ? '+' : ''}${amt}${desc} for ${categoryName(q.cat)} from ${acc?.name ?? ''}${fundName ? ` fund ${fundName}` : ''}${date}`;
    };

    const applyQo = (o: QOverrides) => {
        const base = orig ?? line;
        if (!Object.keys(o).length) {
            setQo({}); setOrig(null); setLine(base);
            return;
        }
        const q = merge(base, o);
        setQo(o); setOrig(base);
        if (q?.ok) setLine(compose(q));
    };
    const setField = (k: QField, v: string) => {
        const o = { ...qo, [k]: v };
        if (k === 'type') delete o.cat;
        setDd(null); setDdq(''); setPos(null);
        applyQo(o);
    };
    const undo = (k: QField) => {
        const o = { ...qo };
        delete o[k];
        if (k === 'type') delete o.cat;
        applyQo(o);
    };

    const reset = () => {
        setLine(''); setOrig(null); setQo({}); setDd(null); setDdq(''); setPos(null); setSaveError(null);
        renewRequestId();
    };
    const handleClose = () => { reset(); onClose(); };

    const save = async () => {
        if (!Q?.ok || !canSave || busy || !account) return;
        const q = Q;
        const ok = await run(
            () => addTransaction({
                accountId: q.acct,
                type: q.type,
                category: q.cat,
                amount: q.abs,
                description: q.desc,
                date: new Date(q.date).toISOString(),
                tags: [],
                // The server books the fund in the same write as the balance.
                ...(qFunds.length ? { fundId: apiFundId(q.fund) } : {}),
                requestId,
            }),
            setSaveError,
            undefined,
            'Could not save the transaction.',
        );
        if (ok) {
            say(`Logged ${q.desc}, ${formatMoney(q.type === 'income' ? q.abs : -q.abs, account.currency, { signed: true })}`);
            handleClose();
        }
    };

    const full = () => {
        const draft: TxDraft = Q?.ok
            ? { accountId: Q.acct, type: Q.type, category: Q.cat, amount: Q.abs, description: Q.desc === 'Quick Log' ? '' : Q.desc, date: Q.date, fundId: Q.fund }
            : blankDraft(ledgerAccounts[0]?.id || '');
        reset();
        onFullForm(draft);
    };

    const toggleDd = (k: 'cat' | 'acct' | 'date') => (e: React.MouseEvent<HTMLElement>) => {
        if (dd === k) { setDd(null); setPos(null); return; }
        const el = e.currentTarget;
        const sheet = el.closest('.qlsheet');
        const r = el.getBoundingClientRect();
        const b = sheet?.getBoundingClientRect();
        setDd(k); setDdq('');
        setPos(b ? { t: r.bottom - b.top + 6, r: Math.max(0, b.right - r.right - 8) } : null);
    };
    const closeDd = () => { setDd(null); setDdq(''); setPos(null); };

    const q = ddq.trim().toLowerCase();
    const items = !Q?.ok
        ? []
        : dd === 'acct'
            ? ledgerAccounts.filter((a) => accountMatches(a, q)).map((a) => ({ key: a.id, name: a.name, color: a.color, mark: 'apdot', side: formatMoney(a.balance, a.currency), on: a.id === Q.acct, pick: () => setField('acct', a.id) }))
            : dd === 'cat'
                ? Q.cats.filter((c) => !q || categoryName(c).toLowerCase().includes(q)).map((c) => ({ key: c, name: categoryName(c), color: categoryColor(c), mark: 'ddcat', side: '', on: c === Q.cat, pick: () => setField('cat', c) }))
                : [];

    const fld = (k: QField) => (qo[k] != null ? 'qf edited' : 'qf');
    const undoBtn = (k: QField) => (qo[k] != null ? <button className="qundo" title="Use what was typed" aria-label="Undo change" onClick={() => undo(k)}>↺</button> : null);
    const fieldKey = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
    const edits = Object.keys(qo).length;

    return (
        <ModalShell open={open} onClose={handleClose} modalClassName="qlmodal" className="qlsheet" labelledBy="ql-label">
            <div onKeyDown={escapeCloses(Boolean(dd), closeDd)}>
                <div className="row" style={{ background: 'var(--paper)', border: '1.5px solid var(--ink)', borderRadius: 14, padding: '6px 6px 6px 16px', gap: 10, boxShadow: '0 18px 40px rgba(0,0,0,.22)' }}>
                    <span className="mono" style={{ fontWeight: 600, color: 'var(--acc)', fontSize: 18 }}>›</span>
                    <label id="ql-label" htmlFor="ql" className="sr-only">Quick log</label>
                    <input
                        id="ql"
                        ref={inputRef}
                        className="mono transition-all duration-200"
                        autoComplete="off"
                        placeholder="250 lunch from everyday savings fund spend money  ·  +4500 salary on Nov 30"
                        value={line}
                        onChange={(e) => { setLine(e.target.value); setQo({}); setOrig(null); setSaveError(null); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
                        style={{ flex: 1, minWidth: 0, border: 0, outline: 0, background: 'transparent', color: 'var(--ink)', fontSize: 16, minHeight: 46 }}
                    />
                    <button className="btn sm" onClick={save} disabled={!canSave || busy}>Log</button>
                </div>

                {Q ? (
                    <div className="transition-all duration-200" style={{ margin: '8px 14px 0', filter: 'drop-shadow(0 16px 24px rgba(0,0,0,.18))' }}>
                        <div className="receipt" aria-live="polite">
                            {Q.ok ? (
                                <div>
                                    <div className="ln" style={{ fontWeight: 600, alignItems: 'center' }}>
                                        <span className="row" style={{ gap: 6 }}>
                                            <button
                                                className={`qflip ${qo.type != null ? 'edited' : ''}`}
                                                title={Q.type === 'income' ? 'Switch to money out' : 'Switch to money in'}
                                                onClick={() => {
                                                    const o = { ...qo };
                                                    const next = Q.type === 'income' ? 'expense' : 'income';
                                                    if (next === Q.parsedType) delete o.type; else o.type = next;
                                                    delete o.cat;
                                                    applyQo(o);
                                                }}
                                            >
                                                {Q.type === 'income' ? 'MONEY IN' : 'MONEY OUT'} ⇄
                                            </button>
                                            {undoBtn('type')}
                                        </span>
                                        <span>{formatMoney(Q.type === 'income' ? Q.abs : -Q.abs, account?.currency, { signed: true })}</span>
                                    </div>
                                    <div className="perf" />
                                    <div className="ln qrow">
                                        <label className="mute" htmlFor="qf-amt">Amount ({account?.currency ?? ''})</label>
                                        <span className="qcell">
                                            {undoBtn('amt')}
                                            <input id="qf-amt" className={fld('amt')} inputMode="decimal" value={qo.amt ?? Q.parsedAmt} onChange={(e) => applyQo({ ...qo, amt: e.target.value })} onKeyDown={fieldKey} />
                                        </span>
                                    </div>
                                    <div className="ln qrow">
                                        <label className="mute" htmlFor="qf-cat">Category</label>
                                        <span className="qcell">
                                            {undoBtn('cat')}
                                            <button id="qf-cat" className={`${fld('cat')} qfbtn ${dd === 'cat' ? 'open' : ''}`} aria-haspopup="listbox" aria-expanded={dd === 'cat'} onClick={toggleDd('cat')} style={{ '--c': categoryColor(Q.cat) } as React.CSSProperties}>
                                                <span className="ddcat" style={{ width: 9, height: 9 }} />
                                                <span>{categoryName(Q.cat)}</span>
                                                <Chevron size={12} cls="" />
                                            </button>
                                        </span>
                                    </div>
                                    <div className="ln qrow">
                                        <label className="mute" htmlFor="qf-acct">Account</label>
                                        <span className="qcell">
                                            {undoBtn('acct')}
                                            <button id="qf-acct" className={`${fld('acct')} qfbtn ${dd === 'acct' ? 'open' : ''}`} aria-haspopup="listbox" aria-expanded={dd === 'acct'} onClick={toggleDd('acct')} style={{ '--c': account?.color ?? '#8C9A94' } as React.CSSProperties}>
                                                <span className="qbar" />
                                                <span>{account?.name ?? 'Choose an account'}</span>
                                                <Chevron size={12} cls="" />
                                            </button>
                                        </span>
                                    </div>
                                    {account && qPockets.length > 0 && (
                                        <div className="ln qrow">
                                            <label className="mute" htmlFor="qf-fund">Fund</label>
                                            <span className="qcell">
                                                {undoBtn('fund')}
                                                <select id="qf-fund" className={fld('fund')} value={Q.fund} onChange={(e) => setField('fund', e.target.value)}>
                                                    {qPockets.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatMoney(p.balance, account.currency)}</option>)}
                                                </select>
                                            </span>
                                        </div>
                                    )}
                                    <div className="ln qrow">
                                        <label className="mute" htmlFor="qf-date">Date</label>
                                        <span className="qcell">
                                            {undoBtn('date')}
                                            <button id="qf-date" className={`${fld('date')} qfbtn ${dd === 'date' ? 'open' : ''}`} aria-haspopup="dialog" aria-expanded={dd === 'date'} onClick={toggleDd('date')}>
                                                <CalIcon size={13} />
                                                <span>{calLabel(Q.date)}</span>
                                                <Chevron size={12} cls="" />
                                            </button>
                                        </span>
                                    </div>
                                    <div className="ln qrow">
                                        <label className="mute" htmlFor="qf-desc">Note</label>
                                        <span className="qcell">
                                            {undoBtn('desc')}
                                            <input id="qf-desc" className={fld('desc')} value={qo.desc ?? Q.parsedDesc} onChange={(e) => applyQo({ ...qo, desc: e.target.value })} onKeyDown={fieldKey} />
                                        </span>
                                    </div>
                                    {(qErr || saveError) && <p className="err" role="alert" style={{ fontSize: 12.5, marginTop: 6 }}>{qErr || saveError}</p>}
                                    <div className="perf" />
                                    {edits > 0 && (
                                        <div className="ln" style={{ fontSize: 12, color: 'var(--acc)' }}>
                                            <span>{edits === 1 ? '1 field' : `${edits} fields`} changed. The line above was rewritten to match.</span>
                                            <button className="btn link sm" onClick={() => applyQo({})}>Reset all</button>
                                        </div>
                                    )}
                                    <div className="ln mute" style={{ fontSize: 12 }}>
                                        <span>Tab to fix a field · Enter to save</span>
                                        <button className="btn link sm" onClick={full}>Full form</button>
                                    </div>
                                </div>
                            ) : (
                                <div>
                                    <div className="ln transition-colors" style={{ fontWeight: 600, color: 'var(--loss)' }}><span>Can&apos;t read that yet</span></div>
                                    <div className="perf" />
                                    <p style={{ fontSize: 12.5 }}>{Q.message}</p>
                                    <p className="mute" style={{ fontSize: 12.5, marginTop: 6 }}>
                                        Format: amount, words, optional &quot;from account&quot; and &quot;on Mon D&quot;. A leading + means money in.
                                    </p>
                                    <div className="ln" style={{ fontSize: 12, marginTop: 6 }}>
                                        <span />
                                        <button className="btn link sm" onClick={full}>Use the full form instead</button>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                ) : (
                    <p className="mono" style={{ margin: '12px 16px 0', fontSize: 12.5, color: '#E8EFEA', textShadow: '0 1px 2px rgba(0,0,0,.4)' }}>
                        Type an amount and a few words. Fix any field on the receipt if the guess is wrong. Enter saves, Esc closes.
                    </p>
                )}

                {dd && Q?.ok && (
                    <>
                        <div className="ddshade" onClick={closeDd} />
                        {dd === 'date' ? (
                            <div className="ddpop calpop qpop" role="dialog" aria-label="Choose a date" style={pos ? { top: Math.round(pos.t), right: Math.round(pos.r), left: 'auto' } : undefined}>
                                <Calendar date={Q.date} onPick={(d) => setField('date', d)} />
                            </div>
                        ) : (
                            <div className="ddpop qpop" role="listbox" style={pos ? { top: Math.round(pos.t), right: Math.round(pos.r), left: 'auto' } : undefined}>
                                <DdSearch
                                    placeholder={dd === 'acct' ? 'Search accounts' : 'Search categories'}
                                    value={ddq}
                                    onChange={setDdq}
                                    onEnter={() => items[0]?.pick()}
                                    onEscape={closeDd}
                                />
                                <div className="ddlist">
                                    {items.map((a) => (
                                        <button key={a.key} className={`dditem ${a.on ? 'on' : ''}`} role="option" aria-selected={a.on} onClick={a.pick} style={{ '--c': a.color } as React.CSSProperties}>
                                            <span className={a.mark} />
                                            <span className="grow" style={{ minWidth: 0 }}>{a.name}</span>
                                            <span className="mono mute" style={{ fontSize: 12 }}>{a.side}</span>
                                        </button>
                                    ))}
                                    {items.length === 0 && <p className="mute" style={{ padding: '10px 12px', fontSize: 13 }}>Nothing matches.</p>}
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>
        </ModalShell>
    );
}

// ---------------------------------------------------------------------------
// Transaction slip (new / edit)
// ---------------------------------------------------------------------------

function TransactionSlip({ id, initial, onClose, onDelete }: {
    id: string | null;
    initial: TxDraft;
    onClose: () => void;
    onDelete: (id: string) => void;
}) {
    const { state, addTransaction, updateTransaction, moveFunds } = useFinance();
    const [requestId] = useRequestId();
    const [moveRequestId, renewMoveRequestId] = useRequestId();
    const { fundsOf } = useFunds();
    const ledgerAccounts = useMemo(() => state.accounts.filter(isLedgerAccount), [state.accounts]);
    const { run, busy } = useAction();
    const [form, setForm] = useState<TxDraft>(initial);
    const [amountText, setAmountText] = useState(initial.amount ? String(initial.amount) : '');
    const [error, setError] = useState<string | null>(null);
    const [dd, setDd] = useState<'acct' | 'cat' | 'date' | null>(null);
    const [ddq, setDdq] = useState('');
    const [pos, setPos] = useState<DdPos | null>(null);

    const account = state.accounts.find((a) => a.id === form.accountId);
    const cur = account?.currency ?? 'PHP';
    const amount = Math.abs(num(amountText));
    const isIncome = form.type === 'income';
    const today = todayIso();
    const yesterday = yesterdayIso();

    // Funds: only a new entry on an account that has funds picks one.
    const funds = account && !id ? fundsOf(account.id) : [];
    const pockets = account && funds.length ? pocketsOf(account.balance, funds) : [];
    const fundSel = fundIdIn(funds, form.fundId);
    const selPocket = pockets.find((p) => p.id === fundSel);
    const spend = form.type === 'expense' ? amount : 0;
    const fundShort = selPocket && spend > selPocket.balance ? subMoney(spend, selPocket.balance) : 0;
    const fundBlocked = Boolean(selPocket) && fundShort > 0;
    const money = (n: number) => formatMoney(n, cur);
    const fundFixes: { label: string; act: () => void }[] = [];
    if (account && selPocket && fundBlocked) {
        const { donor, enough } = overspendFixes(pockets, fundSel, spend, fundShort);
        if (donor) {
            fundFixes.push({
                label: `Move ${money(fundShort)} in from ${donor.name}`,
                act: () => void run(
                    () => moveFunds({ accountId: account.id, fromFundId: apiFundId(donor.id), toFundId: apiFundId(fundSel), amount: fundShort, requestId: moveRequestId }),
                    setError,
                    `${money(fundShort)} moved from ${donor.name} to ${selPocket.name}`,
                    'Could not move the money.',
                ).then((ok) => { if (ok) renewMoveRequestId(); }),
            });
        }
        if (enough) fundFixes.push({ label: `Use ${enough.name} instead`, act: () => setForm({ ...form, fundId: enough.id }) });
    }

    const catUse: Record<string, number> = {};
    state.transactions.forEach((t) => { catUse[t.category] = (catUse[t.category] ?? 0) + 1; });
    const typeCats = DEFAULT_CATEGORIES.filter((c) => c.type === form.type).map((c) => c.id);
    const allCats = (form.category && !typeCats.includes(form.category) ? [form.category, ...typeCats] : typeCats)
        .sort((x, y) => (catUse[y] ?? 0) - (catUse[x] ?? 0));
    const q = ddq.trim().toLowerCase();
    const acctList = ledgerAccounts.filter((a) => accountMatches(a, q));
    const catList = allCats.filter((c) => !q || categoryName(c).toLowerCase().includes(q));

    const closeDd = () => { setDd(null); setDdq(''); setPos(null); };
    const toggle = (k: 'acct' | 'cat' | 'date') => (e: React.MouseEvent<HTMLElement>) => {
        if (dd === k) return closeDd();
        setDd(k); setDdq(''); setPos(placeDd(e, k === 'date' ? 330 : 220));
    };
    const pickA = (accountId: string) => { setForm({ ...form, accountId }); closeDd(); };
    const pickC = (category: string) => { setForm({ ...form, category }); closeDd(); };

    const setType = (type: TransactionType) => {
        if (type === form.type) return;
        setForm({ ...form, type, category: type === 'income' ? 'salary' : 'food' });
    };

    const original = id ? state.transactions.find((t) => t.id === id) : null;
    const status = original?.reconciliationStatus ?? 'pending';
    // An entry in a closed reconciliation period keeps its money as reconciled:
    // its words and category can change, its amount, direction, account and
    // date can't until that reconciliation is reopened (the server refuses).
    const lockedBy = original ? closedSessionCovering(state.reconciliations, original.accountId, original.date) : undefined;

    const save = async () => {
        setError(null);
        if (id && lockedBy) {
            const ok = await run(
                () => updateTransaction(id, { category: form.category, description: form.description.trim() || 'Quick Log' }),
                setError,
                'Changes saved',
                'Could not save the transaction.',
            );
            if (ok) onClose();
            return;
        }
        if (!(amount > 0)) return setError('Enter an amount above zero.');
        if (amount > 1000000) return setError("Couldn't save: amounts over 1,000,000 aren't accepted. Your entry is kept.");
        if (!account) return setError('Pick a cash account.');
        if (fundBlocked || busy) return;
        const payload = {
            accountId: form.accountId,
            type: form.type,
            category: form.category,
            amount,
            description: form.description.trim() || 'Quick Log',
            date: new Date(form.date).toISOString(),
        };
        const ok = await run(
            () => (id
                ? updateTransaction(id, payload)
                // The server books the fund in the same write as the balance.
                : addTransaction({ ...payload, tags: [], ...(funds.length ? { fundId: apiFundId(fundSel) } : {}), requestId })),
            setError,
            id ? 'Changes saved' : 'Transaction saved',
            'Could not save the transaction.',
        );
        if (ok) onClose();
    };

    return (
        <ModalShell open onClose={onClose} labelledBy="tx-title" className={`slip ${isIncome ? 'slip-in' : 'slip-out'} ${dd ? 'dd-open' : ''}`}>
            <aside className="slipstub" aria-hidden="true">
                <div className="col" style={{ gap: 4 }}>
                    <span className="mono" style={{ fontSize: 10.5, letterSpacing: '.16em', opacity: 0.7 }}>FINSIGHT PASSBOOK</span>
                    <span className="h" style={{ fontSize: 19, lineHeight: 1.1 }}>{isIncome ? 'Deposit slip' : 'Withdrawal slip'}</span>
                    <span className="mono" style={{ fontSize: 11.5, opacity: 0.7 }}>No. {slipSerial(id)}</span>
                </div>
                <div className="stubsum">
                    <span className="mono stubamt">{amount > 0 ? (isIncome ? '+' : '−') : ''}{formatMoney(amount, cur, { absolute: true })}</span>
                    <div className="stubln"><span>Acct</span><span>{account?.name ?? '—'}</span></div>
                    <div className="stubln"><span>For</span><span>{categoryName(form.category)}</span></div>
                    <div className="stubln"><span>Date</span><span>{dayLabel(form.date || today, true)}</span></div>
                </div>
                <span className={`stamp stubstamp ${id ? `st-${status}` : 'st-pending'}`}>{id ? status : 'Draft'}</span>
            </aside>

            <div className="slipbody" onKeyDown={escapeCloses(Boolean(dd), closeDd)}>
                <div className="row sliphead" style={{ justifyContent: 'space-between', gap: 10 }}>
                    <div className="col" style={{ gap: 2 }}>
                        <span className="mono mute" style={{ fontSize: 11, letterSpacing: '.14em' }}>{id ? 'AMEND ENTRY' : 'NEW ENTRY'}</span>
                        <h2 id="tx-title" className="h" style={{ fontSize: 22 }}>{id ? (isIncome ? 'Edit deposit' : 'Edit withdrawal') : isIncome ? 'Record money in' : 'Record money out'}</h2>
                    </div>
                    <CloseButton onClick={onClose} />
                </div>

                {lockedBy && (
                    <p className="hint" role="note">
                        Reconciled from {dayLabel(lockedBy.periodStart, true)} to {lockedBy.periodEnd ? dayLabel(lockedBy.periodEnd, true) : 'today'}.
                        {' '}You can change the particulars and category. To change the amount, direction, account or date, reopen that reconciliation in Reconcile.
                    </p>
                )}

                <div className="slipgrid">
                    <div className="col" style={{ gap: 16, minWidth: 0 }}>
                        <div className="sliptabs" role="group" aria-label="Direction">
                            <button className={`sltab out ${!isIncome ? 'on' : ''}`} aria-pressed={!isIncome} disabled={Boolean(lockedBy)} onClick={() => setType('expense')}>
                                <PathIcon d="M12 5v14M6 13l6 6 6-6" strokeWidth={2.2} />
                                <span className="col" style={{ alignItems: 'flex-start' }}><b>Money out</b><small>Withdrawal</small></span>
                            </button>
                            <button className={`sltab in ${isIncome ? 'on' : ''}`} aria-pressed={isIncome} disabled={Boolean(lockedBy)} onClick={() => setType('income')}>
                                <PathIcon d="M12 19V5M6 11l6-6 6 6" strokeWidth={2.2} />
                                <span className="col" style={{ alignItems: 'flex-start' }}><b>Money in</b><small>Deposit</small></span>
                            </button>
                        </div>

                        <div className="slipamt transition-all duration-200">
                            <label htmlFor="tf-amt" className="sliplbl">Amount in figures</label>
                            <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                                <span className="mono slipsym">{currencySymbol(cur)}</span>
                                <input id="tf-amt" className="mono slipin" inputMode="decimal" placeholder="0.00" autoComplete="off" autoFocus={!id}
                                    readOnly={Boolean(lockedBy)} value={amountText} onChange={(e) => setAmountText(e.target.value.replace(/[^\d.,]/g, ''))} />
                                <span className="mono mute" style={{ fontSize: 13 }}>{cur}</span>
                            </div>
                            <p className="slipwords"><span className="sliplbl">In words</span> <span>{amount > 1000000 ? 'over the 1,000,000 limit' : amountInWords(amount, cur)}</span></p>
                        </div>
                        <div className="col" style={{ gap: 8 }}>
                            <label className="sliplbl" htmlFor="tf-desc">Particulars</label>
                            <input id="tf-desc" className="slipline" placeholder="What was it for?" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                        </div>
                    </div>

                    <div className="col" style={{ gap: 16, minWidth: 0 }}>
                        <div className="col" style={{ gap: 14 }}>
                            <div className="ddwrap">
                                <span className="sliplbl" id="tf-acct-l">{isIncome ? 'Deposit into' : 'Pay from'}</span>
                                <button className={`ddbtn ${dd === 'acct' ? 'open' : ''}`} aria-haspopup="listbox" aria-expanded={dd === 'acct'} aria-labelledby="tf-acct-l" disabled={Boolean(lockedBy)} onClick={toggle('acct')} style={{ '--c': account?.color ?? 'var(--line)' } as React.CSSProperties}>
                                    <span className="apdot" />
                                    <span className="col" style={{ minWidth: 0, alignItems: 'flex-start', flex: 1 }}>
                                        <b>{account?.name ?? 'Choose an account'}</b>
                                        <small className="mono mute">{account ? `${formatMoney(account.balance, account.currency)} · ${account.currency}` : 'Required'}</small>
                                    </span>
                                    <Chevron />
                                </button>
                                {dd === 'acct' && (
                                    <>
                                        <div className="ddshade" onClick={closeDd} />
                                        <div className="ddpop" role="listbox" aria-labelledby="tf-acct-l" style={popStyle(pos)}>
                                            <DdSearch placeholder="Search accounts" value={ddq} onChange={setDdq} onEnter={() => acctList[0] && pickA(acctList[0].id)} onEscape={closeDd} />
                                            <div className="ddlist" style={listStyle(pos)}>
                                                {acctList.map((a) => (
                                                    <button key={a.id} className={`dditem ${a.id === form.accountId ? 'on' : ''}`} role="option" aria-selected={a.id === form.accountId} onClick={() => pickA(a.id)} style={{ '--c': a.color } as React.CSSProperties}>
                                                        <span className="apdot" style={{ height: 22 }} />
                                                        <span className="grow" style={{ minWidth: 0 }}>{a.name}</span>
                                                        <span className="mono mute" style={{ fontSize: 12 }}>{formatMoney(a.balance, a.currency)}</span>
                                                    </button>
                                                ))}
                                                {acctList.length === 0 && <p className="mute" style={{ padding: '10px 12px', fontSize: 13 }}>No account matches.</p>}
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                            {pockets.length > 0 && (
                                <div className="col" style={{ gap: 8 }}>
                                    <div className="col" style={{ gap: 2 }}>
                                        <span className="sliplbl">{isIncome ? 'Which fund gets it?' : 'Spend from which fund?'}</span>
                                        <span className="hint">{isIncome ? 'Unassigned if you\'ll split it later.' : 'Unassigned if it isn\'t from a fund.'}</span>
                                    </div>
                                    <FundPick small label="Fund" opts={spendOpts(pockets, fundSel, spend, money)} onPick={(fundId) => setForm({ ...form, fundId })} />
                                    {fundBlocked && selPocket && (
                                        <FundBlock
                                            title={`${selPocket.name} only has ${money(selPocket.balance)}`}
                                            body={`This is ${money(fundShort)} more than it holds, and a fund can't go below zero.`}
                                            fixes={fundFixes}
                                        />
                                    )}
                                </div>
                            )}
                            <div className="ddwrap">
                                <span className="sliplbl" id="tf-cat-l">Category</span>
                                <button className={`ddbtn ${dd === 'cat' ? 'open' : ''}`} aria-haspopup="listbox" aria-expanded={dd === 'cat'} aria-labelledby="tf-cat-l" onClick={toggle('cat')} style={{ '--c': form.category ? categoryColor(form.category) : 'var(--line)' } as React.CSSProperties}>
                                    <span className="ddcat" />
                                    <span className="col" style={{ minWidth: 0, alignItems: 'flex-start', flex: 1 }}>
                                        <b>{form.category ? categoryName(form.category) : 'Choose a category'}</b>
                                        <small className="mono mute">{form.category ? `${catUse[form.category] ?? 0} entries so far` : 'Required'}</small>
                                    </span>
                                    <Chevron />
                                </button>
                                {dd === 'cat' && (
                                    <>
                                        <div className="ddshade" onClick={closeDd} />
                                        <div className="ddpop" role="listbox" aria-labelledby="tf-cat-l" style={popStyle(pos)}>
                                            <DdSearch placeholder="Search categories" value={ddq} onChange={setDdq} onEnter={() => catList[0] && pickC(catList[0])} onEscape={closeDd} />
                                            <div className="ddlist" style={listStyle(pos)}>
                                                {catList.map((c) => (
                                                    <button key={c} className={`dditem ${c === form.category ? 'on' : ''}`} role="option" aria-selected={c === form.category} onClick={() => pickC(c)} style={{ '--c': categoryColor(c) } as React.CSSProperties}>
                                                        <span className="ddcat" />
                                                        <span className="grow">{categoryName(c)}</span>
                                                        <span className="mono mute" style={{ fontSize: 12 }}>{catUse[c] ? `${catUse[c]}×` : ''}</span>
                                                    </button>
                                                ))}
                                                {catList.length === 0 && <p className="mute" style={{ padding: '10px 12px', fontSize: 13 }}>No category matches.</p>}
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>

                        <div className="col" style={{ gap: 8 }}>
                            <label className="sliplbl" htmlFor="tf-date">Date</label>
                            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                <div className="ddwrap calwrap">
                                    <button className={`ddbtn datebtn ${dd === 'date' ? 'open' : ''}`} id="tf-date" aria-haspopup="dialog" aria-expanded={dd === 'date'} disabled={Boolean(lockedBy)} onClick={toggle('date')}>
                                        <CalIcon />
                                        <span className="mono" style={{ flex: 1, fontWeight: 600 }}>{calLabel(form.date)}</span>
                                        <Chevron />
                                    </button>
                                    {dd === 'date' && (
                                        <>
                                            <div className="ddshade" onClick={closeDd} />
                                            <div className="ddpop calpop" role="dialog" aria-label="Choose a date" style={popStyle(pos)}>
                                                <Calendar date={form.date} onPick={(date) => { setForm({ ...form, date }); closeDd(); }} />
                                            </div>
                                        </>
                                    )}
                                </div>
                                <button className={`cpick ${form.date === today ? 'on' : ''}`} disabled={Boolean(lockedBy)} onClick={() => setForm({ ...form, date: today })}>Today</button>
                                <button className={`cpick ${form.date === yesterday ? 'on' : ''}`} disabled={Boolean(lockedBy)} onClick={() => setForm({ ...form, date: yesterday })}>Yesterday</button>
                            </div>
                        </div>
                    </div>
                </div>

                {error && <p className="err" role="alert">{error}</p>}

                <div className="slipfoot">
                    <div>{id && !lockedBy && <button className="btn link" style={{ color: 'var(--loss)' }} onClick={() => onDelete(id)}>Delete entry</button>}</div>
                    <div className="wrap">
                        <button className="btn ghost" onClick={onClose}>Cancel</button>
                        <button className="btn slipgo" onClick={save} disabled={busy || fundBlocked}>{busy ? 'Posting…' : fundBlocked && selPocket ? `Not enough in ${selPocket.name}` : id ? 'Save changes' : 'Post to passbook'}</button>
                    </div>
                </div>
            </div>
        </ModalShell>
    );
}

// ---------------------------------------------------------------------------
// Locked entry: one leg of a transfer or the cash side of a trade
// ---------------------------------------------------------------------------

function LockedSheet({ txnId, onClose, onDelete, onGoToInvestments, onGoToReconcile }: {
    txnId: string;
    onClose: () => void;
    onDelete: (id: string) => void;
    onGoToInvestments: () => void;
    onGoToReconcile: () => void;
}) {
    const { state } = useFinance();
    const txn = state.transactions.find((t) => t.id === txnId);
    if (!txn) return null;
    if (txn.isAdjustment) {
        const acc = state.accounts.find((a) => a.id === txn.accountId);
        return (
            <Sheet
                open
                onClose={onClose}
                id="lk-title"
                title="Reconciliation adjustment"
                footer={
                    <>
                        <button className="btn ghost" onClick={onClose}>Close</button>
                        <button className="btn" onClick={onGoToReconcile}>Go to Reconcile</button>
                    </>
                }
            >
                <span className="stamp st-adjusted" style={{ alignSelf: 'flex-start', fontSize: 13 }}>Adjustment</span>
                <div className="lrow">
                    <span className="mono mute" style={{ width: 56 }}>{dayLabel(txn.date)}</span>
                    <span className="grow">{acc?.name ?? '?'}</span>
                    <span className="mono" style={{ fontWeight: 600 }}>{signedMoney(txn, acc?.currency)}</span>
                </div>
                <p className="mute">
                    A reconciliation booked this so the ledger matches the statement. To change or remove it, reopen
                    that reconciliation in Reconcile: the adjustment is removed and you can close it again.
                </p>
            </Sheet>
        );
    }
    const isTrade = txn.transferRole === 'trade';
    // A trade leg whose trade is gone has nothing to delete it through, so it
    // gets its own delete button (the API allows deleting exactly these rows).
    const isOrphan = isOrphanedTradeLeg(txn, state.investmentTransactions);
    // Same for a transfer side whose other account was deleted.
    const isTransferOrphan = isOrphanedTransferLeg(txn, state.transactions);
    const legs = txn.transferGroup ? state.transactions.filter((t) => t.transferGroup === txn.transferGroup) : [txn];

    return (
        <Sheet
            open
            onClose={onClose}
            id="lk-title"
            title={isTrade ? 'Investment trade' : 'Transfer'}
            footer={
                <>
                    <button className="btn ghost" onClick={onClose}>Close</button>
                    {isOrphan || isTransferOrphan
                        ? <button className="btn danger" onClick={() => onDelete(txn.id)}>Delete entry</button>
                        : isTrade
                            ? <button className="btn" onClick={onGoToInvestments}>Go to Investments</button>
                            : <button className="btn danger" onClick={() => onDelete(txn.id)}>Delete transfer</button>}
                </>
            }
        >
            <span className={`stamp ${isTrade ? 'st-trade' : 'st-transfer'}`} style={{ alignSelf: 'flex-start', fontSize: 13 }}>{isTrade ? 'Trade' : 'Transfer'}</span>
            <div className="col" style={{ gap: 0 }}>
                {legs.map((t) => {
                    const acc = state.accounts.find((a) => a.id === t.accountId);
                    return (
                        <div key={t.id} className="lrow">
                            <span className="mono mute" style={{ width: 56 }}>{dayLabel(t.date)}</span>
                            <span className="grow">{acc?.name ?? '?'}{t.transferRole === 'fee' ? ' · fee' : ''}</span>
                            <span className="mono" style={{ fontWeight: 600 }}>{signedMoney(t, acc?.currency)}</span>
                        </div>
                    );
                })}
            </div>
            <p className="mute">
                {isOrphan
                    ? "This is the cash side of a trade whose investment account was deleted. The money really moved, so it stays on this account and isn't counted as income or spending. Delete it only if it never happened: that reverses its effect on the balance."
                    : isTransferOrphan
                    ? "This is one side of a transfer whose other account was deleted. The money really moved, so it stays on this account and isn't counted as income or spending. Delete it only if it never happened: that reverses its effect on the balance."
                    : isTrade
                    ? 'This is the cash side of a trade. It can only be removed by deleting the trade in Investments.'
                    : "A transfer moves money between your accounts, so it isn't income or spending. Its sides can't be changed one at a time; delete it and record it again to fix it."}
            </p>
        </Sheet>
    );
}

// ---------------------------------------------------------------------------
// Transfer slip
// ---------------------------------------------------------------------------

function TransferSlip({ onClose }: { onClose: () => void }) {
    const { state, addTransfer } = useFinance();
    const [requestId] = useRequestId();
    const accounts = useMemo(() => state.accounts.filter(isLedgerAccount), [state.accounts]);
    const { run, busy } = useAction();
    const today = todayIso();
    const yesterday = yesterdayIso();

    const [fromId, setFromId] = useState(() => accounts[0]?.id ?? '');
    const [toId, setToId] = useState(() => accounts[1]?.id ?? '');
    const [amount, setAmount] = useState('');
    const [toAmount, setToAmount] = useState('');
    const [fee, setFee] = useState('');
    const [date, setDate] = useState(today);
    const [description, setDescription] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [dd, setDd] = useState<'from' | 'to' | 'date' | null>(null);
    const [ddq, setDdq] = useState('');
    const [pos, setPos] = useState<DdPos | null>(null);

    const from = accounts.find((a) => a.id === fromId);
    const to = accounts.find((a) => a.id === toId);
    const fromCur = from?.currency ?? 'PHP';
    const toCur = to?.currency ?? 'PHP';
    const crossCurrency = fromCur !== toCur;
    const sent = num(amount);
    const received = crossCurrency ? num(toAmount) : sent;
    const feeValue = num(fee);

    const closeDd = () => { setDd(null); setDdq(''); setPos(null); };
    const toggle = (k: 'from' | 'to' | 'date') => (e: React.MouseEvent<HTMLElement>) => {
        if (dd === k) return closeDd();
        setDd(k); setDdq(''); setPos(placeDd(e, k === 'date' ? 330 : 220));
    };
    const q = ddq.trim().toLowerCase();
    const pool = dd === 'to' ? accounts.filter((a) => a.id !== fromId) : accounts;
    const list = pool.filter((a) => accountMatches(a, q));
    const pick = (k: 'from' | 'to', id: string) => {
        setError(null);
        if (k === 'from') {
            setFromId(id);
            if (toId === id) setToId(accounts.find((a) => a.id !== id)?.id ?? '');
        } else {
            setToId(id);
        }
        setToAmount('');
        closeDd();
    };
    const swap = () => { setFromId(toId); setToId(fromId); setToAmount(''); setError(null); };

    const submit = async () => {
        setError(null);
        if (!from || !to || from.id === to.id) return setError('Pick two different accounts.');
        if (!(sent > 0)) return setError('Enter the amount sent.');
        if (crossCurrency && !(received > 0)) return setError(`Enter the amount received in ${to.currency}.`);
        const ok = await run(
            () => addTransfer({
                fromAccountId: from.id,
                toAccountId: to.id,
                amount: sent,
                toAmount: crossCurrency ? received : undefined,
                fee: fee ? feeValue : undefined,
                date,
                description: description.trim() || undefined,
                requestId,
            }),
            setError,
            'Transfer recorded',
            'Could not save the transfer.',
        );
        if (ok) onClose();
    };

    const rateTxt = crossCurrency && sent && received
        ? `Rate received: ${fromCur === 'PHP' ? `₱${(sent / received).toFixed(4)} per 1 ${toCur}` : `1 ${fromCur} = ${(received / sent).toFixed(4)} ${toCur}`}. Saved as fact.`
        : 'Enter both amounts to see the rate you got.';

    const accountDd = (k: 'from' | 'to', acc: Account | undefined, after: number, afterCls: string) => (
        <div className="ddwrap">
            <span className="sliplbl" id={`xf-${k}-l`}>{k === 'from' ? 'From' : 'To'}</span>
            <button className={`ddbtn ${dd === k ? 'open' : ''}`} aria-haspopup="listbox" aria-expanded={dd === k} aria-labelledby={`xf-${k}-l`} onClick={toggle(k)} style={{ '--c': acc?.color ?? '#8C9A94' } as React.CSSProperties}>
                <span className="apdot" />
                <span className="col" style={{ minWidth: 0, alignItems: 'flex-start', flex: 1 }}>
                    <b>{acc?.name ?? 'Choose an account'}</b>
                    <small className="mono mute">{formatMoney(acc?.balance ?? 0, acc?.currency)} → <span className={afterCls}>{formatMoney(after, acc?.currency)}</span></small>
                </span>
                <Chevron />
            </button>
            {dd === k && (
                <>
                    <div className="ddshade" onClick={closeDd} />
                    <div className="ddpop" role="listbox" aria-labelledby={`xf-${k}-l`} style={popStyle(pos)}>
                        <DdSearch placeholder="Search accounts" value={ddq} onChange={setDdq} onEnter={() => list[0] && pick(k, list[0].id)} onEscape={closeDd} />
                        <div className="ddlist" style={listStyle(pos)}>
                            {list.map((a) => {
                                const sel = a.id === (k === 'to' ? toId : fromId);
                                return (
                                    <button key={a.id} className={`dditem ${sel ? 'on' : ''}`} role="option" aria-selected={sel} onClick={() => pick(k, a.id)} style={{ '--c': a.color } as React.CSSProperties}>
                                        <span className="apdot" style={{ height: 22 }} />
                                        <span className="grow" style={{ minWidth: 0 }}>{a.name}</span>
                                        <span className="mono mute" style={{ fontSize: 12 }}>{formatMoney(a.balance, a.currency)}</span>
                                    </button>
                                );
                            })}
                            {list.length === 0 && <p className="mute" style={{ padding: '10px 12px', fontSize: 13 }}>No account matches.</p>}
                        </div>
                    </div>
                </>
            )}
        </div>
    );

    return (
        <ModalShell open onClose={onClose} labelledBy="xf-title" className={`slip slip-xfer ${dd ? 'dd-open' : ''}`}>
            <aside className="slipstub" aria-hidden="true">
                <div className="col" style={{ gap: 4 }}>
                    <span className="mono" style={{ fontSize: 10.5, letterSpacing: '.16em', opacity: 0.7 }}>FINSIGHT PASSBOOK</span>
                    <span className="h" style={{ fontSize: 19, lineHeight: 1.1 }}>Transfer slip</span>
                    <span className="mono" style={{ fontSize: 11.5, opacity: 0.7 }}>No. NEW</span>
                </div>
                <div className="stubsum">
                    <span className="mono stubamt">{formatMoney(sent, fromCur)}</span>
                    <div className="stubln"><span>From</span><span>{from?.name ?? 'Choose an account'}</span></div>
                    <div className="stubln"><span>To</span><span>{to?.name ?? 'Choose an account'}</span></div>
                    <div className="stubln"><span>Gets</span><span>{formatMoney(received, toCur, { signed: true })}</span></div>
                    <div className="stubln"><span>Fee</span><span>{formatMoney(feeValue, fromCur)}</span></div>
                    <div className="stubln"><span>Date</span><span>{dayLabel(date, true)}</span></div>
                </div>
                <span className="stamp stubstamp st-transfer">Transfer</span>
            </aside>

            <div className="slipbody" onKeyDown={escapeCloses(Boolean(dd), closeDd)}>
                <div className="row sliphead" style={{ justifyContent: 'space-between', gap: 10 }}>
                    <div className="col" style={{ gap: 2 }}>
                        <span className="mono mute" style={{ fontSize: 11, letterSpacing: '.14em' }}>NEW TRANSFER</span>
                        <h2 id="xf-title" className="h" style={{ fontSize: 22 }}>Move money between accounts</h2>
                    </div>
                    <CloseButton onClick={onClose} />
                </div>

                <div className="slipgrid">
                    <div className="col" style={{ gap: 16, minWidth: 0 }}>
                        <div className="slipamt transition-all duration-200">
                            <div className="xamts">
                                <div className="col" style={{ gap: 2, minWidth: 0 }}>
                                    <label htmlFor="xf-amt" className="sliplbl">You send</label>
                                    <div className="row" style={{ gap: 6, alignItems: 'baseline' }}>
                                        <span className="mono slipsym">{currencySymbol(fromCur)}</span>
                                        <input id="xf-amt" className="mono slipin" inputMode="decimal" placeholder="0.00" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))} />
                                    </div>
                                </div>
                                {crossCurrency && (
                                    <div className="col" style={{ gap: 2, minWidth: 0 }}>
                                        <label htmlFor="xf-recv" className="sliplbl">They get ({toCur})</label>
                                        <div className="row" style={{ gap: 6, alignItems: 'baseline' }}>
                                            <span className="mono slipsym">{currencySymbol(toCur)}</span>
                                            <input id="xf-recv" className="mono slipin" inputMode="decimal" placeholder="0.00" autoComplete="off" value={toAmount} onChange={(e) => setToAmount(e.target.value.replace(/[^\d.,]/g, ''))} />
                                        </div>
                                    </div>
                                )}
                            </div>
                            {crossCurrency && <p className="slipwords"><span className="sliplbl">Rate</span> <span>{rateTxt}</span></p>}
                            <div className="row xfee">
                                <label htmlFor="xf-fee" className="sliplbl">Fee</label>
                                <span className="mono mute">{currencySymbol(fromCur)}</span>
                                <input id="xf-fee" className="slipline mono" inputMode="decimal" placeholder="0.00" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d.,]/g, ''))} style={{ maxWidth: 120, minHeight: 32 }} />
                                <span className="hint">Booked as spending under Fees</span>
                            </div>
                        </div>
                        <div className="col" style={{ gap: 8 }}>
                            <label className="sliplbl" htmlFor="xf-note">Particulars</label>
                            <input id="xf-note" className="slipline" placeholder="Optional note" value={description} onChange={(e) => setDescription(e.target.value)} />
                        </div>
                    </div>

                    <div className="col" style={{ gap: 16, minWidth: 0 }}>
                        <div className="col xroute">
                            {accountDd('from', from, Math.round(((from?.balance ?? 0) - sent - feeValue) * 100) / 100, 'loss')}
                            <div className="xflow" aria-hidden="true">
                                <span className="xline" />
                                <button className="rswap" onClick={swap} aria-label="Swap from and to" title="Swap" tabIndex={-1}>
                                    <PathIcon d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4" size={16} strokeWidth={2.2} />
                                </button>
                            </div>
                            {accountDd('to', to, Math.round(((to?.balance ?? 0) + received) * 100) / 100, 'pos')}
                            {to?.classification === 'liability' && (
                                <p className="pill blue" style={{ alignSelf: 'flex-start', marginTop: 8 }}>This pays down what you owe on {to.name}.</p>
                            )}
                        </div>
                        <div className="col" style={{ gap: 8 }}>
                            <label className="sliplbl" htmlFor="xf-date">Date</label>
                            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                <div className="ddwrap calwrap">
                                    <button className={`ddbtn datebtn ${dd === 'date' ? 'open' : ''}`} id="xf-date" aria-haspopup="dialog" aria-expanded={dd === 'date'} onClick={toggle('date')}>
                                        <CalIcon />
                                        <span className="mono" style={{ flex: 1, fontWeight: 600 }}>{calLabel(date)}</span>
                                        <Chevron />
                                    </button>
                                    {dd === 'date' && (
                                        <>
                                            <div className="ddshade" onClick={closeDd} />
                                            <div className="ddpop calpop" role="dialog" aria-label="Choose a date" style={popStyle(pos)}>
                                                <Calendar date={date} onPick={(d) => { setDate(d); closeDd(); }} />
                                            </div>
                                        </>
                                    )}
                                </div>
                                <button className={`cpick ${date === today ? 'on' : ''}`} onClick={() => setDate(today)}>Today</button>
                                <button className={`cpick ${date === yesterday ? 'on' : ''}`} onClick={() => setDate(yesterday)}>Yesterday</button>
                            </div>
                        </div>
                    </div>
                </div>

                {accounts.length < 2 && <p className="mute">You need at least two cash accounts to record a transfer.</p>}
                {error && <p className="err" role="alert">{error}</p>}

                <div className="slipfoot">
                    <span className="hint">Not counted as income or spending.</span>
                    <div className="wrap">
                        <button className="btn ghost" onClick={onClose}>Cancel</button>
                        <button className="btn slipgo" onClick={submit} disabled={busy || accounts.length < 2}>{busy ? 'Posting…' : 'Post transfer'}</button>
                    </div>
                </div>
            </div>
        </ModalShell>
    );
}
