import {
    Account,
    AccountInput,
    Transaction,
    FinanceState,
    TransferInput,
    FxRate,
    Valuation,
    Security,
    Price,
    InvestmentTransaction,
    InvestmentTransactionInput,
    NetWorthSeries,
    NetWorthQuery,
    Holding,
    ReconciliationSession,
    ReconciliationInput,
    StateKey,
    TransactionPage,
    TransactionQuery,
    TransactionInput,
    Fund,
    FundInput,
    FundMoveInput,
    FundAllocation,
} from '../types';

export interface DataService {
    /**
     * Load the lists named in `parts` (every list when omitted). A service may
     * return more than was asked for; callers merge the result into their state.
     */
    fetchState(parts?: StateKey[]): Promise<Partial<FinanceState>>;

    /** One page of the transaction list, filtered, with totals for every matching row. */
    listTransactions(query: TransactionQuery): Promise<TransactionPage>;

    // Accounts
    createAccount(account: AccountInput): Promise<Account>;
    updateAccount(id: string, updates: Partial<Account>): Promise<Account>;
    deleteAccount(id: string): Promise<void>;

    // Transactions
    /** On an account with funds, `fundId`/`fundSplit` pick the pocket (Unassigned when left out). */
    createTransaction(transaction: TransactionInput): Promise<Transaction>;
    updateTransaction(id: string, updates: Partial<Transaction>): Promise<Transaction>;
    deleteTransaction(id: string): Promise<void>;

    // Transfers between own accounts (all legs are written and deleted together)
    createTransfer(transfer: TransferInput): Promise<void>;
    deleteTransfer(transferGroup: string): Promise<void>;

    // FX rates (base-currency units per one unit of the currency)
    createFxRate(rate: Omit<FxRate, 'id'>): Promise<FxRate>;
    deleteFxRate(id: string): Promise<void>;

    // Hand-typed values for property, vehicles and other manual assets
    createValuation(valuation: Omit<Valuation, 'id'>): Promise<Valuation>;
    deleteValuation(id: string): Promise<void>;

    // Investments
    createSecurity(security: Omit<Security, 'id'>): Promise<Security>;
    deleteSecurity(id: string): Promise<void>;
    createPrice(price: Omit<Price, 'id'>): Promise<Price>;
    deletePrice(id: string): Promise<void>;
    createInvestmentTransaction(input: InvestmentTransactionInput): Promise<InvestmentTransaction>;
    deleteInvestmentTransaction(id: string): Promise<void>;

    // Reconciliation sessions (closing books an adjustment for any variance
    // and marks the period's pending entries cleared)
    createReconciliation(input: ReconciliationInput): Promise<ReconciliationSession>;
    closeReconciliation(id: string, actualBalance: number): Promise<ReconciliationSession>;
    /** Undo a close (the account's latest closed session only): deletes its adjustment, rows back to pending. */
    reopenReconciliation(id: string): Promise<ReconciliationSession>;
    deleteReconciliation(id: string): Promise<void>;

    // Funds: pockets inside one cash account. Every fund write keeps
    // funds + Unassigned = balance, and refuses to take a pocket below zero.
    createFund(input: FundInput): Promise<Fund>;
    moveFunds(input: FundMoveInput): Promise<void>;
    /** An account's fund ledger, newest first. */
    listFundLedger(accountId: string): Promise<FundAllocation[]>;

    // Reports
    getNetWorthSeries(query?: NetWorthQuery): Promise<NetWorthSeries>;
    getHoldings(date?: string): Promise<Holding[]>;
}

import { LocalStorageService } from './local-storage-service';
import { ApiService } from './api-service';

// Single source of truth for which backend the app talks to. Resolved at build
// time (NEXT_PUBLIC_* is inlined by Next.js). When IS_API_MODE is true the app
// uses the Django API and authenticates with Clerk; otherwise it runs fully on
// localStorage for both authentication and dashboard data.
export const DATA_SOURCE = process.env.NEXT_PUBLIC_DATA_SOURCE || 'local';
export const IS_API_MODE = DATA_SOURCE === 'api';

/**
 * Returns the Clerk session token, or null when signed out. `skipCache` forces
 * a fresh token from Clerk instead of the cached one (used to retry a 401).
 */
export type TokenGetter = (options?: { skipCache?: boolean }) => Promise<string | null>;

// LocalStorageService is stateless and can be a singleton.
// ApiService requires a per-render getToken function, so it is instantiated in context.
let localServiceInstance: LocalStorageService | null = null;

export function isGuestSession(): boolean {
    return typeof window !== 'undefined' && localStorage.getItem('finsight-guest-mode') === 'true';
}

/** True when data lives only in this browser (local build or guest demo). */
export function isBrowserStorageMode(): boolean {
    return !IS_API_MODE || isGuestSession();
}

export function getDataService(getToken?: TokenGetter): DataService {
    if (IS_API_MODE && !isGuestSession()) {
        if (!getToken) {
            throw new Error('getDataService: getToken is required when NEXT_PUBLIC_DATA_SOURCE=api');
        }
        return new ApiService(getToken);
    }

    if (!localServiceInstance) {
        localServiceInstance = new LocalStorageService();
    }
    return localServiceInstance;
}
