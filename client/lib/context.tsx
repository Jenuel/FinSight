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
    addAccount: (account: AccountInput) => Promise<void>;
    updateAccount: (id: string, updates: Partial<Account>) => Promise<void>;
    deleteAccount: (id: string) => Promise<void>;
    addTransaction: (transaction: Omit<Transaction, 'id'>) => Promise<void>;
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
    discardReconciliation: (id: string) => Promise<void>;
    getNetWorthSeries: (query?: NetWorthQuery) => Promise<NetWorthSeries>;
    getHoldings: (date?: string) => Promise<Holding[]>;
}

const FinanceContext = createContext<FinanceContextType | undefined>(undefined);

export function FinanceProvider({ children }: { children: React.ReactNode }) {
    const [state, setState] = useState<FinanceState>(EMPTY_STATE);
    const [isLoaded, setIsLoaded] = useState(false);
    const [error, setError] = useState<LoadError | null>(null);
    const [refreshError, setRefreshError] = useState<string | null>(null);

    // Clerk's getToken in API mode, a no-op in local mode (see lib/auth.tsx).
    // Already stable, so it is safe as an effect dependency.
    const { getToken: stableGetToken } = useAppAuth();

    type LoadResult = { data: FinanceState } | { error: unknown };

    const fetchAll = useCallback(
        (): Promise<LoadResult> =>
            getDataService(stableGetToken).fetchState().then((data) => ({ data }), (error: unknown) => ({ error })),
        [stableGetToken],
    );

    const settle = useCallback((result: LoadResult) => {
        if ('data' in result) {
            setState(result.data);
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
     * Run a mutation, then reload all state. Balances, current values and
     * base-currency amounts are derived (by the server in API mode), so the UI
     * never computes them optimistically: it shows what the source of truth says.
     *
     * Only a failed mutation rejects. If the mutation succeeded but the reload
     * after it fails, the change is saved: rejecting would tell the user it
     * failed and invite a duplicate, so it is reported as refreshError instead.
     */
    const mutate = useCallback(
        async (label: string, action: (service: DataService) => Promise<unknown>) => {
            const service = getDataService(stableGetToken);
            try {
                await action(service);
            } catch (err) {
                console.error(`Failed to ${label}`, err);
                throw err;
            }
            try {
                setState(await service.fetchState());
                setRefreshError(null);
            } catch (err) {
                console.error(`Saved, but reloading after "${label}" failed`, err);
                setRefreshError(toLoadError(err, 'Could not reload your data.').message);
            }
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

    const value: FinanceContextType = {
        state,
        isLoaded,
        error: error?.message ?? null,
        errorKind: error?.kind ?? null,
        refreshError,
        reload,
        addAccount: (a) => mutate('create account', (s) => s.createAccount(a)),
        updateAccount: (id, u) => mutate('update account', (s) => s.updateAccount(id, u)),
        deleteAccount: (id) => mutate('delete account', (s) => s.deleteAccount(id)),
        addTransaction: (t) => mutate('create transaction', (s) => s.createTransaction(t)),
        updateTransaction: (id, u) => mutate('update transaction', (s) => s.updateTransaction(id, u)),
        deleteTransaction: (id) => mutate('delete transaction', (s) => s.deleteTransaction(id)),
        addTransfer: (t) => mutate('create transfer', (s) => s.createTransfer(t)),
        deleteTransfer: (g) => mutate('delete transfer', (s) => s.deleteTransfer(g)),
        addFxRate: (r) => mutate('add FX rate', (s) => s.createFxRate(r)),
        deleteFxRate: (id) => mutate('delete FX rate', (s) => s.deleteFxRate(id)),
        addValuation: (v) => mutate('add valuation', (s) => s.createValuation(v)),
        deleteValuation: (id) => mutate('delete valuation', (s) => s.deleteValuation(id)),
        addSecurity: (sec) => mutate('add security', (s) => s.createSecurity(sec)),
        deleteSecurity: (id) => mutate('delete security', (s) => s.deleteSecurity(id)),
        addPrice: (p) => mutate('add price', (s) => s.createPrice(p)),
        deletePrice: (id) => mutate('delete price', (s) => s.deletePrice(id)),
        addInvestmentTransaction: (t) => mutate('record trade', (s) => s.createInvestmentTransaction(t)),
        deleteInvestmentTransaction: (id) => mutate('delete trade', (s) => s.deleteInvestmentTransaction(id)),
        startReconciliation: (r) => mutate('start reconciliation', (s) => s.createReconciliation(r)),
        closeReconciliation: (id, actual) => mutate('close reconciliation', (s) => s.closeReconciliation(id, actual)),
        discardReconciliation: (id) => mutate('discard reconciliation', (s) => s.deleteReconciliation(id)),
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
