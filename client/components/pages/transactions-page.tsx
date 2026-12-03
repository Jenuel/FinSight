'use client';

import { useMemo, useState } from 'react';
import { useFinance } from '@/lib/context';
import { DEFAULT_CATEGORIES } from '@/lib/types';
import { BASE_CURRENCY, formatMoney, sumMoney } from '@/lib/money';
import { cashflowInBase, isCashflow } from '@/lib/ledger';
import { categoryColor, categoryName, dayLabel } from '@/lib/design';
import { useLedgerModals } from '@/components/ledger-modals';

const PAGE = 10;

/**
 * Markup follows the design's Transactions screen. Motion kept from client/:
 *   root                  animate-fade-in
 *   search input          transition-all
 *   type segment buttons  .seg button (all 150ms)
 *   account/category      transition-colors
 *   clear filters         transition-colors
 *   rows                  hover background, transition-colors (.ledger tr.click td), group
 *   row description       group-hover colour, transition-colors
 * Entries are deleted from their slip, as in the design (no row delete button).
 */
export function TransactionsPage() {
    const { state } = useFinance();
    const { openTransaction, openNewTransaction } = useLedgerModals();

    const [searchQuery, setSearchQuery] = useState('');
    const [typeFilter, setTypeFilter] = useState<'all' | 'income' | 'expense'>('all');
    const [accountFilter, setAccountFilter] = useState<string>('all');
    const [categoryFilter, setCategoryFilter] = useState<string>('all');
    const [shown, setShown] = useState(PAGE);

    const filteredTransactions = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return state.transactions
            .filter((txn) => {
                // Money in / Money out mean income and spending: transfers, trades
                // and adjustments only show under All.
                if (typeFilter !== 'all' && (txn.type !== typeFilter || !isCashflow(txn) || txn.isAdjustment)) return false;
                if (accountFilter !== 'all' && txn.accountId !== accountFilter) return false;
                if (categoryFilter !== 'all' && txn.category !== categoryFilter) return false;
                if (q) {
                    return (
                        txn.description.toLowerCase().includes(q) ||
                        categoryName(txn.category).toLowerCase().includes(q) ||
                        String(txn.amount).includes(q.replace(/,/g, ''))
                    );
                }
                return true;
            })
            .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    }, [state.transactions, typeFilter, accountFilter, categoryFilter, searchQuery]);

    // Totals for the rows shown, in PHP: income and spending only.
    const totals = useMemo(() => {
        const { rows } = cashflowInBase(filteredTransactions.filter((t) => !t.isAdjustment));
        const totalIncome = sumMoney(rows.filter((t) => t.type === 'income').map((t) => t.amount));
        const totalExpense = sumMoney(rows.filter((t) => t.type === 'expense').map((t) => t.amount));
        return { totalIncome, totalExpense, net: sumMoney([totalIncome, -totalExpense]) };
    }, [filteredTransactions]);

    const active = [
        searchQuery.trim() && `"${searchQuery.trim()}"`,
        typeFilter !== 'all' && (typeFilter === 'income' ? 'money in' : 'money out'),
        accountFilter !== 'all' && (state.accounts.find((a) => a.id === accountFilter)?.name ?? ''),
        categoryFilter !== 'all' && categoryName(categoryFilter),
    ].filter((x): x is string => typeof x === 'string' && x !== '');
    const hasActiveFilters = active.length > 0;
    const handleResetFilters = () => {
        setSearchQuery('');
        setTypeFilter('all');
        setAccountFilter('all');
        setCategoryFilter('all');
        setShown(PAGE);
    };

    const ledgerAccounts = state.accounts.filter((a) => a.valuationMode === 'ledger');
    const usedCategories = DEFAULT_CATEGORIES.filter((c) => state.transactions.some((t) => t.category === c.id));
    const visible = filteredTransactions.slice(0, shown);

    return (
        <div className="col animate-fade-in" style={{ gap: 16 }}>
            <div className="card col" style={{ gap: 12, padding: 16 }}>
                <div className="wrap" style={{ gap: 10 }}>
                    <div style={{ flex: '1 1 220px' }}>
                        <label htmlFor="tx-q" className="sr">Search</label>
                        <input
                            id="tx-q"
                            className="in transition-all"
                            placeholder="Search description, amount or category"
                            value={searchQuery}
                            onChange={(e) => { setSearchQuery(e.target.value); setShown(PAGE); }}
                        />
                    </div>
                    <div className="seg">
                        {([
                            { id: 'all', label: 'All' },
                            { id: 'income', label: 'Money in' },
                            { id: 'expense', label: 'Money out' },
                        ] as const).map((type) => (
                            <button key={type.id} className={typeFilter === type.id ? 'on' : ''} aria-pressed={typeFilter === type.id} onClick={() => { setTypeFilter(type.id); setShown(PAGE); }}>
                                {type.label}
                            </button>
                        ))}
                    </div>
                    <select className="in transition-colors" aria-label="Account" value={accountFilter} onChange={(e) => { setAccountFilter(e.target.value); setShown(PAGE); }} style={{ width: 'auto', minWidth: 160 }}>
                        <option value="all">All accounts</option>
                        {ledgerAccounts.map((acc) => <option key={acc.id} value={acc.id}>{acc.name}</option>)}
                    </select>
                    <select className="in transition-colors" aria-label="Category" value={categoryFilter} onChange={(e) => { setCategoryFilter(e.target.value); setShown(PAGE); }} style={{ width: 'auto', minWidth: 150 }}>
                        <option value="all">All categories</option>
                        {usedCategories.map((cat) => <option key={cat.id} value={cat.id}>{categoryName(cat.id)}</option>)}
                    </select>
                </div>
                {hasActiveFilters && (
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                        <span className="pill blue">Filtered by {active.join(', ')}</span>
                        <button className="btn link sm transition-colors" onClick={handleResetFilters}>Clear filters</button>
                    </div>
                )}
            </div>

            <div className="g3">
                <div className="card col" style={{ gap: 2, padding: '14px 16px' }}><span className="lbl">Money in</span><span className="mono pos" style={{ fontSize: 19, fontWeight: 600 }}>{formatMoney(totals.totalIncome)}</span></div>
                <div className="card col" style={{ gap: 2, padding: '14px 16px' }}><span className="lbl">Money out</span><span className="mono" style={{ fontSize: 19, fontWeight: 600 }}>{formatMoney(totals.totalExpense)}</span></div>
                <div className="card col" style={{ gap: 2, padding: '14px 16px' }}><span className="lbl">Net</span><span className={`mono ${totals.net >= 0 ? 'pos' : 'loss'}`} style={{ fontSize: 19, fontWeight: 600 }}>{formatMoney(totals.net, BASE_CURRENCY, { signed: true })}</span></div>
            </div>
            <p className="hint" style={{ marginTop: -8 }}>Totals cover the rows below, in PHP. Transfers, trades and adjustments are left out.</p>

            <section className="card" style={{ padding: '8px 8px 12px' }}>
                {filteredTransactions.length === 0 ? (
                    <div className="col" style={{ alignItems: 'center', gap: 12, padding: '48px 16px', textAlign: 'center' }}>
                        <span className="stamp st-pending" style={{ fontSize: 14 }}>No matches</span>
                        <p className="mute">Nothing fits these filters.</p>
                        <div className="wrap" style={{ justifyContent: 'center' }}>
                            <button className="btn ghost" onClick={handleResetFilters}>Clear filters</button>
                            <button className="btn" onClick={() => openNewTransaction()}>Log a transaction</button>
                        </div>
                    </div>
                ) : (
                    <>
                        <div className="scroll">
                            <table className="ledger" style={{ minWidth: 820 }}>
                                <thead>
                                    <tr><th>Date</th><th>Particulars</th><th>Account</th><th>Stamp</th><th className="r">Withdrawal</th><th className="r">Deposit</th></tr>
                                </thead>
                                <tbody>
                                    {visible.map((txn) => {
                                        const account = state.accounts.find((acc) => acc.id === txn.accountId);
                                        const cur = account?.currency ?? BASE_CURRENCY;
                                        const amount = formatMoney(txn.amount, cur, { absolute: true });
                                        const php = cur === BASE_CURRENCY
                                            ? ''
                                            : txn.amountBase === null || txn.amountBase === undefined
                                                ? `needs ${cur} rate`
                                                : `≈ ${formatMoney(Math.abs(txn.amountBase))}`;
                                        const status = txn.reconciliationStatus ?? 'pending';
                                        const kind = txn.isAdjustment
                                            ? ['Adjustment', 'st-adjusted']
                                            : txn.transferRole === 'trade'
                                                ? ['Trade', 'st-trade']
                                                : txn.transferRole === 'out' || txn.transferRole === 'in'
                                                    ? ['Transfer', 'st-transfer']
                                                    : null;
                                        return (
                                            <tr key={txn.id} className="click group" onClick={() => openTransaction(txn)}>
                                                <td className="mono mute" style={{ whiteSpace: 'nowrap' }}>{dayLabel(txn.date)}</td>
                                                <td>
                                                    <div className="row" style={{ gap: 10 }}>
                                                        <span className="dot" style={{ background: categoryColor(txn.category) }} />
                                                        <div className="col">
                                                            <span className="group-hover:text-[var(--acc)] transition-colors" style={{ fontWeight: 600 }}>{txn.description}</span>
                                                            <span className="mute" style={{ fontSize: 12.5 }}>{categoryName(txn.category)}</span>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td className="mute">{account?.name ?? 'Deleted account'}</td>
                                                <td>
                                                    <div className="wrap" style={{ gap: 6 }}>
                                                        <span className={`stamp st-${status}`}>{status}</span>
                                                        {kind && <span className={`stamp ${kind[1]}`}>{kind[0]}</span>}
                                                    </div>
                                                </td>
                                                <td className="num">
                                                    <div className="col"><span>{txn.type === 'expense' ? amount : ''}</span><span className="mute" style={{ fontSize: 12 }}>{txn.type === 'expense' ? php : ''}</span></div>
                                                </td>
                                                <td className="num pos">
                                                    <div className="col"><span>{txn.type === 'income' ? amount : ''}</span><span className="mute" style={{ fontSize: 12 }}>{txn.type === 'income' ? php : ''}</span></div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        <div className="row" style={{ justifyContent: 'space-between', padding: '12px 12px 0', flexWrap: 'wrap' }}>
                            <span className="hint">Showing {visible.length} of {filteredTransactions.length}</span>
                            {filteredTransactions.length > shown && (
                                <button className="btn ghost sm" onClick={() => setShown(shown + PAGE)}>
                                    Show {Math.min(PAGE, filteredTransactions.length - shown)} more
                                </button>
                            )}
                        </div>
                    </>
                )}
            </section>
        </div>
    );
}
