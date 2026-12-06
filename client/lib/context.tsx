'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
    Account,
    AccountInput,
    Transaction,
    FinanceState,
    EMPTY_STATE,
    TransferInput,
    FxRate,
    Valuation,
    Security,
    Price,
    InvestmentTransactionInput,
    NetWorthQuery,
    NetWorthSeries,
    Holding,
    ReconciliationInput,
    StateKey,
    STATE_KEYS,
    TransactionPage,
    TransactionQuery,
    TransactionInput,
    FundInput,
    FundMoveInput,
    FundAllocation,
} from './types';
import { DataService, getDataService } from './services/data-service';
import { ApiError, ApiErrorKind } from './services/api-service';
import { useAppAuth } from './auth';

/** Why loading failed: an ApiError kind, or 'unknown' (e.g. a bug in local mode). */
export type LoadErrorKind = ApiErrorKind | 'unknown';

interface LoadError {
    message: string;
    kind: LoadErrorKind;
}

function toLoadError(err: unknown, fallback: string): LoadError {
    return {
        message: err instanceof Error ? err.message : fallback,
        kind: err instanceof ApiError ? err.kind : 'unknown',
    };
}

interface FinanceContextType {
    state: FinanceState;
    isLoaded: boolean;
    /** The first load failed; the app has no data to show. */
    error: string | null;
    errorKind: LoadErrorKind | null;
    /** A change was saved, but reloading the data afterwards failed, so what is shown may be stale. */
    refreshError: string | null;
    /** Load everything again from the data source (shows the loading state). */
    reload: () => Promise<void>;
    /**
     * Goes up by one after every saved change. Views that load their own data
     * (the paged transaction list) depend on it to refetch.
     */
    dataVersion: number;
    /** One page of the transaction list, filtered, with totals for every matching row. */
    listTransactions: (query: TransactionQuery) => Promise<TransactionPage>;
    addAccount: (account: AccountInput) => Promise<void>;
    updateAccount: (id: string, updates: Partial<Account>) => Promise<void>;
    deleteAccount: (id: string) => Promise<void>;
    /** On an account with funds, `fundId`/`fundSplit` pick the pocket (Unassigned when left out). */
    addTransaction: (transaction: TransactionInput) => Promise<void>;
    updateTransaction: (id: string, updates: Partial<Transaction>) => Promise<void>;
    deleteTransaction: (id: string) => Promise<void>;
    addTransfer: (transfer: TransferInput) => Promise<void>;
    deleteTransfer: (transferGroup: string) => Promise<void>;
    addFxRate: (rate: Omit<FxRate, 'id'>) => Promise<void>;
    deleteFxRate: (id: string) => Promise<void>;
    addValuation: (valuation: Omit<Valuation, 'id'>) => Promise<void>;
    deleteValuation: (id: string) => Promise<void>;
    addSecurity: (security: Omit<Security, 'id'>) => Promise<void>;
    deleteSecurity: (id: string) => Promise<void>;
    addPrice: (price: Omit<Price, 'id'>) => Promise<void>;
    deletePrice: (id: string) => Promise<void>;
    addInvestmentTransaction: (input: InvestmentTransactionInput) => Promise<void>;
    deleteInvestmentTransaction: (id: string) => Promise<void>;
    startReconciliation: (input: ReconciliationInput) => Promise<void>;
    closeReconciliation: (id: string, actualBalance: number) => Promise<void>;
    /** Undo a close: its adjustment is deleted and its period's rows go back to pending. */
    reopenReconciliation: (id: string) => Promise<void>;
    discardReconciliation: (id: string) => Promise<void>;
    getNetWorthSeries: (query?: NetWorthQuery) => Promise<NetWorthSeries>;
    getHoldings: (date?: string) => Promise<Holding[]>;
    /** Start a fund, optionally with money from Unassigned. */
    addFund: (input: FundInput) => Promise<void>;
    /** Reallocate between two pockets of one account; the balance stays the same. */
    moveFunds: (input: FundMoveInput) => Promise<void>;
    /** An account's fund ledger, newest first. Depend on dataVersion to refetch after a change. */
    listFundLedger: (accountId: string) => Promise<FundAllocation[]>;
}

const FinanceContext = createContext<FinanceContextType | undefined>(undefined);

export function FinanceProvider({ children }: { children: React.ReactNode }) {
    const [state, setState] = useState<FinanceState>(EMPTY_STATE);
    const [isLoaded, setIsLoaded] = useState(false);
    const [error, setError] = useState<LoadError | null>(null);
    const [refreshError, setRefreshError] = useState<string | null>(null);
    const [dataVersion, setDataVersion] = useState(0);

    // Clerk's getToken in API mode, a no-op in local mode (see lib/auth.tsx).
    // Already stable, so it is safe as an effect dependency.
    const { getToken: stableGetToken } = useAppAuth();

    type LoadResult = { data: Partial<FinanceState> } | { error: unknown };

    const fetchAll = useCallback(
        (): Promise<LoadResult> =>
            getDataService(stableGetToken).fetchState().then((data) => ({ data }), (error: unknown) => ({ error })),
        [stableGetToken],
    );

    const settle = useCallback((result: LoadResult) => {
        if ('data' in result) {
            setState({ ...EMPTY_STATE, ...result.data });
            setDataVersion((v) => v + 1);
            setError(null);
            setRefreshError(null);
        } else {
            console.error("Failed to load data:", result.error);
            setError(toLoadError(result.error, "Failed to load data"));
        }
        // Always exit the loading state so the UI can surface the error
        // instead of spinning indefinitely.
        setIsLoaded(true);
    }, []);

    // Initialize data on mount
    useEffect(() => {
        let cancelled = false;
        fetchAll().then((result) => { if (!cancelled) settle(result); });
        return () => { cancelled = true; };
    }, [fetchAll, settle]);

    const reload = useCallback(async () => {
        setIsLoaded(false);
        settle(await fetchAll());
    }, [fetchAll, settle]);

    /**
     * Run a mutation, then reload the lists it can change. Balances, current
     * values and base-currency amounts are derived (by the server in API mode),
     * so the UI never computes them optimistically: it shows what the source of
     * truth says. `affects` must name every list the change can alter, derived
     * values included (a new FX rate changes account values and every row's
     * amountBase, so it lists accounts and transactions too).
     *
     * Only a failed mutation rejects. If the mutation succeeded but the reload
     * after it fails, the change is saved: rejecting would tell the user it
     * failed and invite a duplicate, so it is reported as refreshError instead.
     */
    const mutate = useCallback(
        async (label: string, affects: StateKey[], action: (service: DataService) => Promise<unknown>) => {
            const service = getDataService(stableGetToken);
            try {
                await action(service);
            } catch (err) {
                console.error(`Failed to ${label}`, err);
                throw err;
            }
            try {
                const fresh = await service.fetchState(affects);
                setState((prev) => ({ ...prev, ...fresh }));
                setRefreshError(null);
            } catch (err) {
                console.error(`Saved, but reloading after "${label}" failed`, err);
                setRefreshError(toLoadError(err, 'Could not reload your data.').message);
            }
            // Bumped even when the reload failed: the change itself was saved.
            setDataVersion((v) => v + 1);
        },
        [stableGetToken],
    );

    // Stable identities: pages list these as effect dependencies, so a new
    // function on every provider render would refetch on every tab switch.
    const getNetWorthSeries = useCallback(
        (q?: NetWorthQuery) => getDataService(stableGetToken).getNetWorthSeries(q),
        [stableGetToken],
    );
    const getHoldings = useCallback(
        (d?: string) => getDataService(stableGetToken).getHoldings(d),
        [stableGetToken],
    );
    const listTransactions = useCallback(
        (q: TransactionQuery) => getDataService(stableGetToken).listTransactions(q),
        [stableGetToken],
    );
    const listFundLedger = useCallback(
        (accountId: string) => getDataService(stableGetToken).listFundLedger(accountId),
        [stableGetToken],
    );

    // What each kind of change can alter (see mutate). A balance change on an
    // account with funds also moves a fund (or Unassigned), so it reloads funds.
    const LEDGER: StateKey[] = ['accounts', 'transactions', 'funds'];

    const value: FinanceContextType = {
        state,
        isLoaded,
        error: error?.message ?? null,
        errorKind: error?.kind ?? null,
        refreshError,
        reload,
        dataVersion,
        addAccount: (a) => mutate('create account', ['accounts', 'valuations'], (s) => s.createAccount(a)),
        updateAccount: (id, u) => mutate('update account', ['accounts'], (s) => s.updateAccount(id, u)),
        // Deleting an account removes its rows everywhere, trades' cash legs included.
        deleteAccount: (id) => mutate('delete account', STATE_KEYS, (s) => s.deleteAccount(id)),
        addTransaction: (t) => mutate('create transaction', LEDGER, (s) => s.createTransaction(t)),
        updateTransaction: (id, u) => mutate('update transaction', LEDGER, (s) => s.updateTransaction(id, u)),
        deleteTransaction: (id) => mutate('delete transaction', LEDGER, (s) => s.deleteTransaction(id)),
        addTransfer: (t) => mutate('create transfer', LEDGER, (s) => s.createTransfer(t)),
        deleteTransfer: (g) => mutate('delete transfer', LEDGER, (s) => s.deleteTransfer(g)),
        addFxRate: (r) => mutate('add FX rate', ['fxRates', ...LEDGER], (s) => s.createFxRate(r)),
        deleteFxRate: (id) => mutate('delete FX rate', ['fxRates', ...LEDGER], (s) => s.deleteFxRate(id)),
        addValuation: (v) => mutate('add valuation', ['valuations', 'accounts'], (s) => s.createValuation(v)),
        deleteValuation: (id) => mutate('delete valuation', ['valuations', 'accounts'], (s) => s.deleteValuation(id)),
        addSecurity: (sec) => mutate('add security', ['securities'], (s) => s.createSecurity(sec)),
        deleteSecurity: (id) => mutate('delete security', ['securities', 'prices', 'accounts'], (s) => s.deleteSecurity(id)),
        addPrice: (p) => mutate('add price', ['prices', 'accounts'], (s) => s.createPrice(p)),
        deletePrice: (id) => mutate('delete price', ['prices', 'accounts'], (s) => s.deletePrice(id)),
        addInvestmentTransaction: (t) => mutate('record trade', ['investmentTransactions', ...LEDGER], (s) => s.createInvestmentTransaction(t)),
        deleteInvestmentTransaction: (id) => mutate('delete trade', ['investmentTransactions', ...LEDGER], (s) => s.deleteInvestmentTransaction(id)),
        startReconciliation: (r) => mutate('start reconciliation', ['reconciliations'], (s) => s.createReconciliation(r)),
        closeReconciliation: (id, actual) => mutate('close reconciliation', ['reconciliations', ...LEDGER], (s) => s.closeReconciliation(id, actual)),
        reopenReconciliation: (id) => mutate('reopen reconciliation', ['reconciliations', ...LEDGER], (s) => s.reopenReconciliation(id)),
        discardReconciliation: (id) => mutate('discard reconciliation', ['reconciliations'], (s) => s.deleteReconciliation(id)),
        addFund: (f) => mutate('start fund', ['funds', 'accounts'], (s) => s.createFund(f)),
        moveFunds: (m) => mutate('move between funds', ['funds'], (s) => s.moveFunds(m)),
        listTransactions,
        listFundLedger,
        getNetWorthSeries,
        getHoldings,
    };

    return <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>;
}

export function useFinance() {
    const context = useContext(FinanceContext);
    if (!context) {
        throw new Error('useFinance must be used within FinanceProvider');
    }
    return context;
}
