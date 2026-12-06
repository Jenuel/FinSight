'use client';

import React, { useState } from 'react';
import { useFinance } from '@/lib/context';
import { Account, AccountType } from '@/lib/types';
import { BASE_CURRENCY, currencySymbol, formatMoney, sumMoney, todayIso } from '@/lib/money';
import { classificationFor, isOrphanedTransferLeg, netWorthBase } from '@/lib/ledger';
import { useRequestId } from '@/lib/request-id';
import { COVER_COLORS, ICONS, TYPE_GROUPS, TYPE_ICON, TYPE_LABELS, accountKind, dayLabel, emblemFor, guessType } from '@/lib/design';
import { INSTITUTIONS, Institution, searchInstitutions } from '@/lib/institutions';
import { CloseButton, ModalShell } from '@/components/ui/modal';
import { ErrorNote, PathIcon, useAction, useToast } from '@/components/ui/bits';
import { useFunds } from '@/lib/funds';

const SLIP_CURRENCIES = ['PHP', 'USD', 'JPY', 'EUR'];

const GROUPS: [ReturnType<typeof accountKind>, string][] = [
    ['cash', 'Cash and bank'],
    ['liab', 'Credit cards and loans'],
    ['inv', 'Investments'],
    ['asset', 'Property and other assets'],
];

const NAME_PLACEHOLDER: Record<AccountType, string> = {
    checking: 'e.g. Payroll Checking',
    savings: 'e.g. Emergency Savings',
    ewallet: 'e.g. E-wallet',
    cash: 'e.g. Cash in wallet',
    credit: 'e.g. Rewards Card',
    loan: 'e.g. Car Loan',
    investment: 'e.g. ETF Brokerage',
    property: 'e.g. Condo unit',
    vehicle: 'e.g. Family car',
    other_asset: 'e.g. Watch collection',
};

interface SlipForm {
    id: string | null;
    name: string;
    type: AccountType;
    currency: string;
    color: string;
    icon: keyof typeof ICONS;
    iconSet: boolean;
    openedOn: string;
    balance: string;
}

const newForm = (): SlipForm => ({
    id: null,
    name: '',
    type: 'savings',
    currency: BASE_CURRENCY,
    color: COVER_COLORS[0][0],
    icon: 'bank',
    iconSet: false,
    openedOn: todayIso(),
    balance: '',
});

const parseAmount = (v: string) => {
    const n = parseFloat(v.replace(/,/g, ''));
    return Number.isFinite(n) ? n : 0;
};

/**
 * Markup follows the design's Accounts screen and account slip. Motion kept
 * from client/: root animate-fade-in; account rows hover background
 * (group, all 200ms), swatch tile group-hover scale 1.05, name hover colour
 * (transition-colors); type tiles and currency picks (all 200ms); colour
 * swatches (transition-all, selected scale 1.10, hover 1.05); emblem picks
 * (all 150ms, selected 1.02); the type suggestion keeps the detection badge's
 * animate-fade-in; dialogs use components/ui/modal.tsx.
 * Design motion on new elements: the preview book (.pbook float, hover tilt).
 */
export function AccountsPage({ onOpenFunds }: { onOpenFunds?: (accountId: string) => void } = {}) {
    const { state, addAccount, updateAccount, deleteAccount } = useFinance();
    const { fundsOf } = useFunds();
    const say = useToast();
    const { run, busy } = useAction();
    const [form, setForm] = useState<SlipForm | null>(null);
    const [formError, setFormError] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<Account | null>(null);
    const [typed, setTyped] = useState('');
    const [deleteError, setDeleteError] = useState<string | null>(null);

    const { assets, liabilities, netWorth } = netWorthBase(state.accounts);
    const leftOut = state.accounts.filter((a) => a.currentValueBase === null);

    // One id per account the person adds, kept if they retry a failed save.
    const [createRequestId, renewCreateRequestId] = useRequestId();
    const openNew = () => { setFormError(null); setForm(newForm()); renewCreateRequestId(); };
    const openEdit = (a: Account) => {
        setFormError(null);
        setForm({ id: a.id, name: a.name, type: a.type, currency: a.currency, color: a.color, icon: emblemFor(a.icon, a.type), iconSet: true, openedOn: a.openedOn ?? todayIso(), balance: '' });
    };
    const close = () => setForm(null);

    return (
        <div className="col animate-fade-in" style={{ gap: 20 }}>
            <div className="g4">
                <div className="card col" style={{ gap: 4, padding: 16 }}><span className="lbl">Net worth</span><span className="mono" style={{ fontSize: 21, fontWeight: 600 }}>{formatMoney(netWorth)}</span></div>
                <div className="card col" style={{ gap: 4, padding: 16 }}><span className="lbl">What you own</span><span className="mono" style={{ fontSize: 21, fontWeight: 600 }}>{formatMoney(assets)}</span></div>
                <div className="card col" style={{ gap: 4, padding: 16 }}><span className="lbl">What you owe</span><span className="mono loss" style={{ fontSize: 21, fontWeight: 600 }}>{formatMoney(-liabilities)}</span></div>
                <div className="card col" style={{ gap: 8, padding: 16, justifyContent: 'center' }}><button className="btn" onClick={openNew}>+ Add account</button></div>
            </div>

            {leftOut.length > 0 && (
                <p className="pill warn" style={{ alignSelf: 'flex-start' }}>
                    {leftOut.length}{leftOut.length === 1 ? ' account is' : ' accounts are'} left out: {leftOut.map((a) => a.name).join(', ')} needs an FX rate.
                </p>
            )}

            {state.accounts.length === 0 && (
                <div className="card col" style={{ alignItems: 'center', gap: 12, padding: '48px 20px', textAlign: 'center' }}>
                    <p className="h" style={{ fontSize: 20 }}>No accounts yet</p>
                    <p className="mute">Add a bank, wallet, card or asset to start your ledger.</p>
                    <button className="btn" onClick={openNew}>+ Add account</button>
                </div>
            )}

            {GROUPS.map(([kind, name]) => {
                const items = state.accounts.filter((a) => accountKind(a.type) === kind);
                if (items.length === 0) return null;
                const total = sumMoney(items.map((a) => a.currentValueBase));
                return (
                    <section key={kind} className="card col" style={{ gap: 2 }}>
                        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                            <h2 className="h" style={{ fontSize: 18 }}>{name}</h2>
                            <span className="mono mute" style={{ fontWeight: 600 }}>{formatMoney(total)}</span>
                        </div>
                        {items.map((a) => {
                            const native = kind === 'inv' ? 'From holdings' : kind === 'asset' ? 'Manual value' : formatMoney(a.balance, a.currency);
                            const php = kind === 'inv' || kind === 'asset'
                                ? (a.currentValueBase === null ? 'No FX rate yet' : formatMoney(a.currentValueBase))
                                : a.currency === BASE_CURRENCY ? '' : a.currentValueBase === null ? 'No FX rate yet' : `≈ ${formatMoney(a.currentValueBase)}`;
                            const nFunds = fundsOf(a.id).length;
                            return (
                                // Row hover keeps client/'s card hover (group, all 200ms); the negative
                                // margin keeps the design's spacing.
                                <div key={a.id} className="lrow group transition-all duration-200 hover:bg-[var(--paper2)]" style={{ flexWrap: 'wrap', margin: '0 -8px', padding: '11px 8px', borderRadius: 10 }}>
                                    <span className="sw transition-transform group-hover:scale-105" style={{ background: a.color }}>
                                        <PathIcon d={ICONS[emblemFor(a.icon, a.type)]} size={18} />
                                    </span>
                                    <div className="grow col" style={{ minWidth: 160 }}>
                                        <span className="group-hover:text-[var(--acc)] transition-colors" style={{ fontWeight: 600 }}>{a.name}</span>
                                        <span className="mute" style={{ fontSize: 12.5 }}>{TYPE_LABELS[a.type]} · {a.currency}{kind === 'liab' ? ' · amount owed' : ''}</span>
                                    </div>
                                    <div className="col" style={{ textAlign: 'right' }}>
                                        <span className={`mono ${a.balance < 0 ? 'loss' : ''}`} style={{ fontWeight: 600, fontSize: 15 }}>{native}</span>
                                        <span className="mono mute" style={{ fontSize: 12.5 }}>{php}</span>
                                    </div>
                                    {/* Funds (design: Funds page) are offered on cash and bank accounts. */}
                                    {kind === 'cash' && onOpenFunds && (
                                        <button className={nFunds ? 'btn sm' : 'btn ghost sm'} onClick={() => onOpenFunds(a.id)}>
                                            {nFunds ? `${nFunds} ${nFunds === 1 ? 'fund' : 'funds'}` : 'Set up funds'}
                                        </button>
                                    )}
                                    <button className="btn ghost sm" onClick={() => openEdit(a)}>Edit</button>
                                </div>
                            );
                        })}
                    </section>
                );
            })}

            {form && (
                <AccountSlip
                    form={form}
                    setForm={setForm}
                    error={formError}
                    busy={busy}
                    onClose={close}
                    onDelete={() => {
                        const a = state.accounts.find((x) => x.id === form.id);
                        close();
                        if (a) { setTyped(''); setDeleteError(null); setDeleting(a); }
                    }}
                    onSave={async () => {
                        const f = form;
                        if (!f.name.trim()) return setFormError('Give the account a name.');
                        const k = accountKind(f.type);
                        let amount = parseAmount(f.balance);
                        if (k === 'liab') amount = -Math.abs(amount);
                        const ok = await run(async () => {
                            if (f.id) {
                                const current = state.accounts.find((x) => x.id === f.id);
                                await updateAccount(f.id, {
                                    name: f.name.trim(),
                                    type: f.type,
                                    color: f.color,
                                    icon: f.icon,
                                    ...(current && current.currency !== f.currency ? { currency: f.currency } : {}),
                                });
                            } else {
                                await addAccount({ name: f.name.trim(), type: f.type, currency: f.currency, color: f.color, icon: f.icon, balance: k === 'inv' ? 0 : amount, openedOn: f.openedOn, requestId: createRequestId });
                            }
                        }, setFormError, f.id ? 'Account updated' : `${f.name.trim()} added`, 'Could not save the account.');
                        if (ok) close();
                    }}
                />
            )}

            {/* Delete account: typed confirmation (design: m.delAcct). */}
            <ModalShell open={Boolean(deleting)} onClose={() => setDeleting(null)} labelledBy="da-title" className="sheet">
                {deleting && (
                    <>
                        <h2 id="da-title" className="h" style={{ fontSize: 21 }}>Delete {deleting.name}?</h2>
                        <p>
                            This removes the account with its {state.transactions.filter((t) => t.accountId === deleting.id).length} transactions, {state.valuations.filter((v) => v.accountId === deleting.id).length} valuations
                            {accountKind(deleting.type) === 'inv' ? ` and ${state.investmentTransactions.filter((t) => t.accountId === deleting.id).length} trades` : ''}. It can&apos;t be undone.
                        </p>
                        {accountKind(deleting.type) === 'inv' && state.investmentTransactions.some((t) => t.accountId === deleting.id && t.cashTransactionId) && (
                            <p className="hint">
                                The cash those trades paid or received stays on your cash accounts, as your bank shows it. Their balances don&apos;t change.
                            </p>
                        )}
                        <DeleteAccountNotes account={deleting} />
                        <div className="fld">
                            <label htmlFor="da-in">Type <b>{deleting.name}</b> to confirm</label>
                            <input id="da-in" className="in" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
                        </div>
                        <ErrorNote message={deleteError} />
                        <div className="wrap" style={{ justifyContent: 'flex-end' }}>
                            <button className="btn ghost" onClick={() => setDeleting(null)}>Cancel</button>
                            <button
                                className="btn danger"
                                disabled={busy || typed !== deleting.name}
                                onClick={async () => {
                                    const a = deleting;
                                    const ok = await run(() => deleteAccount(a.id), setDeleteError, undefined, 'Could not delete the account.');
                                    if (ok) { setDeleting(null); say(`${a.name} deleted`); }
                                }}
                            >
                                Delete account
                            </button>
                        </div>
                    </>
                )}
            </ModalShell>
        </div>
    );
}

function AccountSlip({
    form,
    setForm,
    error,
    busy,
    onClose,
    onSave,
    onDelete,
}: {
    form: SlipForm;
    setForm: React.Dispatch<React.SetStateAction<SlipForm | null>>;
    error: string | null;
    busy: boolean;
    onClose: () => void;
    onSave: () => void;
    onDelete: () => void;
}) {
    const { state } = useFinance();
    const set = (patch: Partial<SlipForm>) => setForm((f) => (f ? { ...f, ...patch } : f));
    const editing = Boolean(form.id);
    const current = editing ? state.accounts.find((a) => a.id === form.id) : undefined;
    const hasActivity = editing && Boolean(
        state.transactions.some((t) => t.accountId === form.id) ||
        state.valuations.some((v) => v.accountId === form.id) ||
        state.investmentTransactions.some((t) => t.accountId === form.id),
    );
    const [typeError, setTypeError] = useState<string | null>(null);
    const k = accountKind(form.type);
    const amount = parseAmount(form.balance);
    const sym = currencySymbol(form.currency);
    const suggestion = editing ? null : guessType(form.name);
    // Preset banks and e-wallets (ACC-02): picking one fills in the name, type,
    // colour and emblem, all of which stay editable.
    const applyPreset = (inst: Institution) => {
        setTypeError(null);
        set({ name: inst.name, type: inst.type, color: inst.color, icon: inst.icon, iconSet: true });
    };
    const presetMatches = editing ? [] : searchInstitutions(form.name).filter((i) => i.name !== form.name.trim());
    const currencies = SLIP_CURRENCIES.includes(form.currency) ? SLIP_CURRENCIES : [...SLIP_CURRENCIES, form.currency];

    const pickType = (t: AccountType) => {
        if (current && hasActivity && accountKind(t) !== accountKind(current.type)) {
            setTypeError("This account has activity, so it can only switch to a type of the same kind.");
            return;
        }
        if (current && classificationFor(t) !== current.classification && (current.balance !== 0 || (current.openingBalance ?? 0) !== 0)) {
            // Asset ↔ liability would turn money held into money owed.
            setTypeError("This account has a balance, so it can't switch between something you have and something you owe.");
            return;
        }
        setTypeError(null);
        set({ type: t, icon: form.iconSet ? form.icon : TYPE_ICON[t] });
    };

    const kindTxt = `${TYPE_LABELS[form.type]}${k === 'liab' ? ' · owed' : k === 'asset' ? ' · asset' : k === 'inv' ? ' · holdings' : ''}`.toUpperCase();
    const coverBal = k === 'inv'
        ? 'Value from holdings'
        : current
            ? formatMoney(current.valuationMode === 'ledger' ? current.balance : current.currentValue ?? 0, form.currency)
            : formatMoney(k === 'liab' ? -Math.abs(amount) : amount, form.currency);
    const coverNote = k === 'liab'
        ? 'Shown in red on your net worth until paid off.'
        : k === 'asset' ? 'Counted in net worth at its latest valuation.'
            : k === 'inv' ? 'Track ETFs and trades from Investments.'
                : 'Spendable money. Counts toward cash on hand.';
    const balLbl = k === 'liab' ? 'Outstanding balance' : k === 'asset' ? 'Current value' : 'Opening balance';
    const balHint = k === 'liab'
        ? 'Enter what you owe. It is stored and shown as a negative amount.'
        : k === 'asset' ? 'Becomes the first dated valuation. Change it later from Net worth.'
            : k === 'inv' ? 'Investment accounts start empty. Their value comes from your holdings.'
                : editing ? 'To change the balance, reconcile the account. Balances are never overwritten.' : 'The balance on the opening date.';

    return (
        <ModalShell open onClose={onClose} labelledBy="af-title" className="slip slip-acct" style={{ '--tone': form.color } as React.CSSProperties}>
            <aside className="slipstub acstub" aria-hidden="true">
                <span className="mono" style={{ fontSize: 10.5, letterSpacing: '.16em', opacity: 0.7 }}>PREVIEW</span>
                <div className="pbook">
                    <div className="pbspine" />
                    <div className="pbcover">
                        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                            <span className="pbicon"><PathIcon d={ICONS[form.icon]} size={22} /></span>
                            <span className="mono pbcur">{form.currency}</span>
                        </div>
                        <div className="col" style={{ gap: 4 }}>
                            <span className="mono pbkind">{kindTxt}</span>
                            <span className="h pbname">{form.name.trim() || 'Untitled account'}</span>
                        </div>
                        <div className="pbfoot">
                            <span className="mono">{coverBal}</span>
                            <span className="mono" style={{ opacity: 0.75 }}>SINCE {dayLabel(form.openedOn, true).toUpperCase()}</span>
                        </div>
                    </div>
                </div>
                <p className="mono" style={{ fontSize: 11.5, opacity: 0.7, lineHeight: 1.5 }}>{coverNote}</p>
            </aside>

            <form className="slipbody" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
                <div className="row sliphead" style={{ justifyContent: 'space-between', gap: 10 }}>
                    <div className="col" style={{ gap: 2 }}>
                        <span className="mono mute" style={{ fontSize: 11, letterSpacing: '.14em' }}>{editing ? 'ACCOUNT DETAILS' : 'NEW ACCOUNT'}</span>
                        <h2 id="af-title" className="h" style={{ fontSize: 22 }}>{editing ? `Edit ${form.name || 'account'}` : 'Open a new passbook'}</h2>
                    </div>
                    <CloseButton onClick={onClose} />
                </div>

                <div className="col" style={{ gap: 10 }}>
                    <span className="sliplbl">What kind of account?</span>
                    {TYPE_GROUPS.map(([label, types]) => (
                        <div key={label} className="tgroup">
                            <span className="tglbl">{label}</span>
                            <div className="tgrid">
                                {types.map((t) => (
                                    <button key={t} type="button" className={`ttile ${form.type === t ? 'on' : ''}`} aria-pressed={form.type === t} onClick={() => pickType(t)}>
                                        <PathIcon d={ICONS[TYPE_ICON[t]]} size={18} />
                                        <span>{TYPE_LABELS[t]}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>

                {!editing && (
                    <div className="col" style={{ gap: 6 }}>
                        <label className="sliplbl" htmlFor="af-preset">Known bank or e-wallet</label>
                        <select
                            id="af-preset"
                            className="in"
                            value=""
                            onChange={(e) => {
                                const inst = INSTITUTIONS.find((i) => i.name === e.target.value);
                                if (inst) applyPreset(inst);
                            }}
                        >
                            <option value="">Pick one to fill in the details, or type below</option>
                            {TYPE_GROUPS.map(([label, types]) => {
                                const options = INSTITUTIONS.filter((i) => types.includes(i.type));
                                return options.length === 0 ? null : (
                                    <optgroup key={label} label={label}>
                                        {options.map((i) => <option key={i.name} value={i.name}>{i.name} · {TYPE_LABELS[i.type]}</option>)}
                                    </optgroup>
                                );
                            })}
                        </select>
                    </div>
                )}

                <div className="col" style={{ gap: 6 }}>
                    <label className="sliplbl" htmlFor="af-name">Name on the passbook</label>
                    <input id="af-name" className="slipline acname" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder={NAME_PLACEHOLDER[form.type]} autoComplete="off" />
                    {presetMatches.length > 0 && (
                        <div className="wrap animate-fade-in" style={{ gap: 6 }} aria-label="Matching banks and e-wallets">
                            {presetMatches.map((i) => (
                                <button key={i.name} type="button" className="cpick" onClick={() => applyPreset(i)}>
                                    <PathIcon d={ICONS[i.icon]} size={14} />
                                    {i.name} · {TYPE_LABELS[i.type]}
                                </button>
                            ))}
                        </div>
                    )}
                    {suggestion && suggestion !== form.type && (
                        <button type="button" className="cpick animate-fade-in" style={{ alignSelf: 'flex-start', borderStyle: 'dashed' }} onClick={() => set({ type: suggestion, icon: TYPE_ICON[suggestion] })}>
                            Looks like {suggestion === 'ewallet' ? 'an e-wallet' : `a ${TYPE_LABELS[suggestion].toLowerCase()}`}. Use that type?
                        </button>
                    )}
                </div>

                <div className="col" style={{ gap: 8 }}>
                    <span className="sliplbl">Currency</span>
                    <div className="wrap" style={{ gap: 6 }}>
                        {currencies.map((c) => (
                            <button key={c} type="button" className={`curpick ${form.currency === c ? 'on' : ''}`} aria-pressed={form.currency === c} disabled={hasActivity} onClick={() => set({ currency: c })}>
                                <span className="mono" style={{ fontSize: 16 }}>{currencySymbol(c)}</span><span className="mono">{c}</span>
                            </button>
                        ))}
                    </div>
                    {hasActivity && <span className="hint">Locked: this account already has activity.</span>}
                </div>

                {!editing && (
                    <div className="slipamt acamt">
                        <div className="xamts">
                            {k !== 'inv' && (
                                <div className="col" style={{ gap: 2, minWidth: 0 }}>
                                    <label htmlFor="af-bal" className="sliplbl">{balLbl}</label>
                                    <div className="row" style={{ gap: 6, alignItems: 'baseline' }}>
                                        <span className="mono slipsym">{sym}</span>
                                        <input id="af-bal" className="mono slipin" inputMode="decimal" placeholder="0.00" autoComplete="off" value={form.balance} onChange={(e) => set({ balance: e.target.value })} style={{ fontSize: 32 }} />
                                    </div>
                                </div>
                            )}
                            <div className="col" style={{ gap: 2, minWidth: 0 }}>
                                <label htmlFor="af-open" className="sliplbl">Opened on</label>
                                <input id="af-open" className="slipline mono" type="date" value={form.openedOn} max={todayIso()} onChange={(e) => set({ openedOn: e.target.value })} style={{ minHeight: 50, fontSize: 15 }} />
                            </div>
                        </div>
                        <p className="slipwords" style={{ fontStyle: 'normal' }}>{balHint}</p>
                    </div>
                )}
                {editing && <p className="hint">{balHint}</p>}

                <div className="g2" style={{ gap: 14 }}>
                    <div className="col" style={{ gap: 8 }}>
                        <span className="sliplbl">Cover colour</span>
                        <div className="wrap" style={{ gap: 8 }}>
                            {COVER_COLORS.map(([color, label]) => {
                                const on = form.color === color;
                                return (
                                    <button key={color} type="button" aria-label={label} aria-pressed={on} onClick={() => set({ color })} className={`cswatch transition-all ${on ? 'on scale-110' : 'hover:scale-105'}`} style={{ '--c': color } as React.CSSProperties} />
                                );
                            })}
                        </div>
                    </div>
                    <div className="col" style={{ gap: 8 }}>
                        <span className="sliplbl">Emblem</span>
                        <div className="wrap" style={{ gap: 6 }}>
                            {(Object.keys(ICONS) as (keyof typeof ICONS)[]).map((key) => (
                                <button key={key} type="button" className={`epick ${form.icon === key ? 'on' : ''}`} aria-label={key} aria-pressed={form.icon === key} onClick={() => set({ icon: key, iconSet: true })}>
                                    <PathIcon d={ICONS[key]} size={18} />
                                </button>
                            ))}
                        </div>
                    </div>
                </div>

                <ErrorNote message={typeError ?? error} />

                <div className="slipfoot">
                    <div>{editing && <button type="button" className="btn link" style={{ color: 'var(--loss)' }} onClick={onDelete}>Delete account</button>}</div>
                    <div className="wrap">
                        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
                        <button type="submit" className="btn slipgo" disabled={busy}>{busy ? 'Opening…' : editing ? 'Save changes' : 'Open passbook'}</button>
                    </div>
                </div>
            </form>
        </ModalShell>
    );
}

/**
 * What else deleting an account changes: transfers with other accounts stay
 * there as one-sided entries, and the account's funds go with it.
 */
function DeleteAccountNotes({ account }: { account: Account }) {
    const { state } = useFinance();
    const groups = new Set(
        state.transactions
            .filter((t) => t.accountId === account.id && t.transferGroup && t.transferRole !== 'trade')
            .map((t) => t.transferGroup),
    );
    const others = new Set(
        state.transactions
            .filter((t) => t.accountId !== account.id && t.transferGroup && groups.has(t.transferGroup) && !isOrphanedTransferLeg(t, state.transactions))
            .map((t) => t.transferGroup),
    );
    const hasFunds = state.funds.some((f) => f.accountId === account.id);
    return (
        <>
            {others.size > 0 && (
                <p className="hint">
                    {others.size === 1 ? '1 transfer' : `${others.size} transfers`} with your other accounts stay{others.size === 1 ? 's' : ''} on those accounts as one-sided entries, so their balances don&apos;t change. You can delete those entries later.
                </p>
            )}
            {hasFunds && <p className="hint">Its funds and their history go with it.</p>}
        </>
    );
}
