'use client';

import { useEffect, useRef, useState } from 'react';
import { useFinance } from '@/lib/context';
import { ALL_CATEGORIES, Transaction, TransactionPage } from '@/lib/types';
import { BASE_CURRENCY, formatMoney } from '@/lib/money';
import { categoryColor, categoryName, dayLabel } from '@/lib/design';
import { useLedgerModals } from '@/components/ledger-modals';
import { ErrorNote } from '@/components/ui/bits';

const PAGE = 10;
/** The API's max_limit for one page (backend TransactionPagination). */
const MAX_PAGE = 200;
/** Wait for typing to pause before searching, so each keystroke isn't a request. */
const SEARCH_DELAY_MS = 250;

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
 *
 * Rows come a page at a time from listTransactions (server-side paging in API
 * mode, LIST-10), with totals for every matching row, not only the loaded ones.
 */
export function TransactionsPage() {
    const { state, listTransactions, dataVersion } = useFinance();
    const { openTransaction, openNewTransaction } = useLedgerModals();

    const [searchQuery, setSearchQuery] = useState('');
    const [search, setSearch] = useState('');
    const [typeFilter, setTypeFilter] = useState<'all' | 'income' | 'expense'>('all');
    const [accountFilter, setAccountFilter] = useState<string>('all');
    const [categoryFilter, setCategoryFilter] = useState<string>('all');

    const [rows, setRows] = useState<Transaction[]>([]);
    const [page, setPage] = useState<Omit<TransactionPage, 'results'> | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    // The list is loading until the answer for the current filters and data
    // version has arrived, or while "show more" waits for its page.
    const [settledKey, setSettledKey] = useState<string | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    // How many rows are loaded, read when a saved change reloads the list so
    // the same number stays on screen. A ref, so loading more doesn't refetch.
    const loaded = useRef(PAGE);
    // Answers to superseded requests (a filter changed meanwhile) are dropped.
    const latest = useRef(0);

    useEffect(() => {
        const t = setTimeout(() => setSearch(searchQuery), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [searchQuery]);

    const filters = {
        search,
        kind: typeFilter,
        accountId: accountFilter === 'all' ? undefined : accountFilter,
        category: categoryFilter === 'all' ? undefined : categoryFilter,
    };

    const filterKey = JSON.stringify(filters);
    const requestKey = `${filterKey}|${dataVersion}`;
    const loading = settledKey !== requestKey || loadingMore;

    /**
     * Start loading rows [offset, offset + limit). State is only set in the
     * promise callbacks, and an answer to a request that a newer one has
     * superseded (a filter changed meanwhile) is dropped.
     */
    const fetchPage = (offset: number, limit: number, append: boolean) => {
        const request = ++latest.current;
        const key = requestKey;
        return listTransactions({ ...filters, offset, limit }).then(
            ({ results, ...rest }) => {
                if (request !== latest.current) return;
                setRows((prev) => (append ? [...prev, ...results] : results));
                setPage(rest);
                setLoadError(null);
                setSettledKey(key);
                loaded.current = (append ? offset : 0) + results.length;
            },
            (err: unknown) => {
                if (request !== latest.current) return;
                setLoadError(err instanceof Error ? err.message : 'Could not load transactions.');
                setSettledKey(key);
            },
        );
    };

    // First page whenever a filter changes; after a saved change, reload as
    // many rows as were on screen. fetchPage reads only the current filters,
    // which filterKey stands for.
    const lastFilterKey = useRef(filterKey);
    useEffect(() => {
        const filtersChanged = lastFilterKey.current !== filterKey;
        lastFilterKey.current = filterKey;
        const limit = filtersChanged ? PAGE : Math.min(Math.max(loaded.current, PAGE), MAX_PAGE);
        void fetchPage(0, limit, false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [filterKey, dataVersion, listTransactions]);

    const showMore = async () => {
        setLoadingMore(true);
        await fetchPage(rows.length, PAGE, true);
        setLoadingMore(false);
    };

    const count = page?.count ?? 0;
    const totals = page?.totals ?? { income: 0, expense: 0, net: 0, missingRates: 0 };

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
        setSearch('');
    };

    const ledgerAccounts = state.accounts.filter((a) => a.valuationMode === 'ledger');
    const usedCategories = ALL_CATEGORIES.filter((c) => state.transactions.some((t) => t.category === c.id));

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
                            onChange={(e) => setSearchQuery(e.target.value)}
                        />
                    </div>
                    <div className="seg">
                        {([
                            { id: 'all', label: 'All' },
                            { id: 'income', label: 'Money in' },
                            { id: 'expense', label: 'Money out' },
                        ] as const).map((type) => (
                            <button key={type.id} className={typeFilter === type.id ? 'on' : ''} aria-pressed={typeFilter === type.id} onClick={() => setTypeFilter(type.id)}>
                                {type.label}
                            </button>
                        ))}
                    </div>
                    <select className="in transition-colors" aria-label="Account" value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)} style={{ width: 'auto', minWidth: 160 }}>
                        <option value="all">All accounts</option>
                        {ledgerAccounts.map((acc) => <option key={acc.id} value={acc.id}>{acc.name}</option>)}
                    </select>
                    <select className="in transition-colors" aria-label="Category" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} style={{ width: 'auto', minWidth: 150 }}>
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
                <div className="card col" style={{ gap: 2, padding: '14px 16px' }}><span className="lbl">Money in</span><span className="mono pos" style={{ fontSize: 19, fontWeight: 600 }}>{formatMoney(totals.income)}</span></div>
                <div className="card col" style={{ gap: 2, padding: '14px 16px' }}><span className="lbl">Money out</span><span className="mono" style={{ fontSize: 19, fontWeight: 600 }}>{formatMoney(totals.expense)}</span></div>
                <div className="card col" style={{ gap: 2, padding: '14px 16px' }}><span className="lbl">Net</span><span className={`mono ${totals.net >= 0 ? 'pos' : 'loss'}`} style={{ fontSize: 19, fontWeight: 600 }}>{formatMoney(totals.net, BASE_CURRENCY, { signed: true })}</span></div>
            </div>
            <p className="hint" style={{ marginTop: -8 }}>
                Totals cover every row that matches, in PHP. Transfers, trades and adjustments are left out.
                {totals.missingRates > 0 && ` ${totals.missingRates} ${totals.missingRates === 1 ? 'row is' : 'rows are'} left out because ${totals.missingRates === 1 ? 'its currency has' : 'their currencies have'} no FX rate for the date.`}
            </p>

            <ErrorNote message={loadError} />

            <section className="card" style={{ padding: '8px 8px 12px' }}>
                {page === null ? (
                    <p className="mute" style={{ padding: '48px 16px', textAlign: 'center' }}>{loading ? 'Loading transactions…' : ''}</p>
                ) : count === 0 ? (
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
                                    {rows.map((txn) => {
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
                            <span className="hint">Showing {rows.length} of {count}</span>
                            {count > rows.length && (
                                <button className="btn ghost sm" onClick={showMore} disabled={loading}>
                                    {loading ? 'Loading…' : `Show ${Math.min(PAGE, count - rows.length)} more`}
                                </button>
                            )}
                        </div>
                    </>
                )}
            </section>
        </div>
    );
}
