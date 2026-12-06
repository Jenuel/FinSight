import {
    Account,
    AccountInput,
    Transaction,
    FinanceState,
    DEFAULT_CATEGORIES,
    ACCOUNT_COLORS,
    TransferInput,
    FxRate,
    Valuation,
    Security,
    Price,
    InvestmentTransaction,
    InvestmentTransactionInput,
    NetWorthQuery,
    NetWorthSeries,
    Holding,
    EMPTY_STATE,
    ReconciliationSession,
    ReconciliationInput,
    TransactionPage,
    TransactionQuery,
    TransactionInput,
    Fund,
    FundInput,
    FundMoveInput,
    FundAllocation,
    FUND_ACCOUNT_TYPES,
} from '../types';
import { DataService } from './data-service';
import {
    closedOverlap,
    closedPeriodMessage,
    closedSessionCovering,
    ledgerBalanceBefore,
    overlapMessage,
    reopenable,
} from '../reconciliation';
import * as localFunds from './local-funds';
import { FundStore, syncTransaction, txSigned, unlinkTransaction } from './local-funds';
import { cashflowInBase, classificationFor, isCashflow, isOrphanedTradeLeg, isOrphanedTransferLeg, valuationModeFor } from '../ledger';
import { fromCents, sumMoney, toCents, todayIso } from '../money';
import { holdingsAsOf, netWorthSeries, positionsAsOf, withDerivedValues } from '../valuation';

const STORAGE_KEY = 'pragmatic-finance-data';

function newId(prefix: string) {
    return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

/** Bring data saved by older versions up to the current shape. */
function normalize(raw: Partial<FundStore>): FundStore {
    const state: FundStore = { ...EMPTY_STATE, categories: DEFAULT_CATEGORIES, fundAllocations: [], ...raw };
    for (const key of ['fxRates', 'valuations', 'securities', 'prices', 'investmentTransactions', 'reconciliations', 'funds', 'fundAllocations'] as const) {
        if (!Array.isArray(state[key])) (state as unknown as Record<string, unknown[]>)[key] = [];
    }
    state.accounts = state.accounts.map((a) => {
        const moved = sumMoney(
            state.transactions
                .filter((t) => t.accountId === a.id)
                .map((t) => (t.type === 'income' ? t.amount : -t.amount)),
        );
        const firstTx = state.transactions
            .filter((t) => t.accountId === a.id)
            .map((t) => t.date.slice(0, 10))
            .sort()[0];
        const created = (a.createdAt ?? new Date().toISOString()).slice(0, 10);
        return {
            ...a,
            classification: classificationFor(a.type),
            valuationMode: valuationModeFor(a.type),
            // Older data had no opening balance: recover it from the ledger invariant.
            openingBalance: a.openingBalance ?? fromCents(toCents(a.balance) - toCents(moved)),
            openedOn: a.openedOn ?? (firstTx && firstTx < created ? firstTx : created),
            currentValue: a.currentValue ?? null,
            currentValueBase: a.currentValueBase ?? null,
        };
    });
    return state;
}

function getStorageDataSync(): FundStore {
    if (typeof window === 'undefined') {
        return { ...EMPTY_STATE, categories: DEFAULT_CATEGORIES, fundAllocations: [] };
    }

    try {
        const data = localStorage.getItem(STORAGE_KEY);
        if (data) {
            return normalize(JSON.parse(data));
        }
    } catch (error) {
        console.error('Error reading from localStorage:', error);
    }

    return { ...EMPTY_STATE, categories: DEFAULT_CATEGORIES, fundAllocations: [] };
}

/** What the app sees: the stored data without the fund ledger (that is loaded per account). */
function publicState(store: FundStore): FinanceState {
    const { fundAllocations: _ledger, ...state } = store;
    void _ledger;
    return state;
}

function saveStorageDataSync(data: FinanceState & { fundAllocations?: localFunds.StoredAllocation[] }): void {
    if (typeof window === 'undefined') return;

    try {
        // Derived fields are recomputed on every read; don't persist them.
        const stored = {
            ...data,
            accounts: data.accounts.map((a) => ({ ...a, currentValue: null, currentValueBase: null })),
            transactions: data.transactions.map((t) => ({ ...t, amountBase: undefined })),
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } catch (error) {
        console.error('Error writing to localStorage:', error);
    }
}

function isoDaysAgo(now: Date, days: number) {
    return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function demoAccount(partial: Pick<Account, 'id' | 'name' | 'type' | 'currency' | 'icon'> & { opening: number; openedOn: string; color: string }): Account {
    return {
        id: partial.id,
        name: partial.name,
        type: partial.type,
        currency: partial.currency,
        icon: partial.icon,
        color: partial.color,
        balance: valuationModeFor(partial.type) === 'ledger' ? partial.opening : 0,
        openingBalance: valuationModeFor(partial.type) === 'ledger' ? partial.opening : 0,
        openedOn: partial.openedOn,
        createdAt: `${partial.openedOn}T00:00:00.000Z`,
        classification: classificationFor(partial.type),
        valuationMode: valuationModeFor(partial.type),
        currentValue: null,
        currentValueBase: null,
    };
}

// Generate realistic mock data for demo
export function generateMockData(): FinanceState {
    const now = new Date();
    const start = isoDaysAgo(now, 120);

    const accounts: Account[] = [
        demoAccount({ id: 'acc-1', name: 'BPI Savings', type: 'savings', currency: 'PHP', icon: 'bank', color: ACCOUNT_COLORS[0], opening: 85000, openedOn: start }),
        demoAccount({ id: 'acc-2', name: 'GCash', type: 'ewallet', currency: 'PHP', icon: 'wallet', color: ACCOUNT_COLORS[1], opening: 25000, openedOn: start }),
        demoAccount({ id: 'acc-3', name: 'Credit Card', type: 'credit', currency: 'PHP', icon: 'card', color: ACCOUNT_COLORS[2], opening: -12500, openedOn: start }),
        demoAccount({ id: 'acc-4', name: 'USD Savings', type: 'savings', currency: 'USD', icon: 'savings', color: ACCOUNT_COLORS[4], opening: 1500, openedOn: start }),
        demoAccount({ id: 'acc-5', name: 'Brokerage', type: 'investment', currency: 'USD', icon: 'savings', color: ACCOUNT_COLORS[5], opening: 0, openedOn: start }),
        demoAccount({ id: 'acc-6', name: 'Condo', type: 'property', currency: 'PHP', icon: 'bank', color: ACCOUNT_COLORS[3], opening: 0, openedOn: start }),
    ];

    const transactions: Transaction[] = [];
    const push = (t: Omit<Transaction, 'id'>, id: string) => transactions.push({ id, tags: [], ...t });

    for (let i = 0; i < 4; i++) {
        const date = isoDaysAgo(now, 115 - i * 30);
        push({ accountId: 'acc-1', type: 'income', category: 'salary', amount: 85000, description: 'Monthly Salary', date }, `txn-income-${i}`);
        // Monthly card payment: a transfer, not spending.
        const pay = isoDaysAgo(now, 100 - i * 30);
        push({ accountId: 'acc-1', type: 'expense', category: 'Transfer', amount: 8000, description: 'BPI Savings → Credit Card', date: pay, transferGroup: `tg-card-${i}`, transferRole: 'out' }, `txn-cardpay-out-${i}`);
        push({ accountId: 'acc-3', type: 'income', category: 'Transfer', amount: 8000, description: 'BPI Savings → Credit Card', date: pay, transferGroup: `tg-card-${i}`, transferRole: 'in' }, `txn-cardpay-in-${i}`);
    }

    const expenseTemplates = [
        { category: 'food', descriptions: ['Grocery', 'Restaurant', 'Coffee'], amounts: [2500, 1200, 180] },
        { category: 'transport', descriptions: ['Fuel', 'Grab', 'MRT'], amounts: [2000, 350, 30] },
        { category: 'utilities', descriptions: ['Meralco', 'Internet', 'Water'], amounts: [3800, 1699, 650] },
        { category: 'entertainment', descriptions: ['Cinema', 'Netflix', 'Concert'], amounts: [450, 549, 3500] },
        { category: 'shopping', descriptions: ['Clothing', 'Electronics', 'Home Goods'], amounts: [1800, 6500, 1200] },
        { category: 'subscription', descriptions: ['Spotify', 'iCloud', 'Software'], amounts: [149, 149, 1100] },
    ];
    // Deterministic pseudo-random so the demo looks the same on every load.
    let seed = 42;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < 70; i++) {
        const template = expenseTemplates[Math.floor(rand() * expenseTemplates.length)];
        const k = Math.floor(rand() * template.descriptions.length);
        const r = rand();
        push({
            accountId: r > 0.7 ? 'acc-3' : r > 0.55 ? 'acc-2' : 'acc-1',
            type: 'expense',
            category: template.category,
            amount: template.amounts[k],
            description: template.descriptions[k],
            date: isoDaysAgo(now, Math.floor(rand() * 115)),
        }, `txn-exp-${i}`);
    }
    push({ accountId: 'acc-1', type: 'income', category: 'freelance', amount: 18000, description: 'Freelance Project', date: isoDaysAgo(now, 20) }, 'txn-freelance');

    const fxRates: FxRate[] = [
        { id: 'fx-1', currency: 'USD', date: start, rate: 56.2 },
        { id: 'fx-2', currency: 'USD', date: isoDaysAgo(now, 60), rate: 57.1 },
        { id: 'fx-3', currency: 'USD', date: isoDaysAgo(now, 10), rate: 58.4 },
    ];
    const securities: Security[] = [
        { id: 'sec-vt', symbol: 'VT', name: 'Vanguard Total World Stock ETF', exchange: 'NYSE', assetType: 'etf', currency: 'USD' },
        { id: 'sec-bnd', symbol: 'BND', name: 'Vanguard Total Bond Market ETF', exchange: 'NASDAQ', assetType: 'etf', currency: 'USD' },
    ];
    // Bought with money already in the brokerage (no cash leg) to keep the demo ledger simple.
    const investmentTransactions: InvestmentTransaction[] = [
        { id: 'it-1', accountId: 'acc-5', securityId: 'sec-vt', date: isoDaysAgo(now, 110), kind: 'buy', quantity: 20, price: 112.4, fees: 1, amount: 2249, cashAccountId: null, cashAmount: null },
        { id: 'it-2', accountId: 'acc-5', securityId: 'sec-bnd', date: isoDaysAgo(now, 80), kind: 'buy', quantity: 15, price: 72.1, fees: 1, amount: 1082.5, cashAccountId: null, cashAmount: null },
        { id: 'it-3', accountId: 'acc-5', securityId: 'sec-vt', date: isoDaysAgo(now, 40), kind: 'buy', quantity: 5.5, price: 118.9, fees: 1, amount: 654.95, cashAccountId: null, cashAmount: null },
    ];
    const prices: Price[] = [
        { id: 'pr-1', securityId: 'sec-vt', date: isoDaysAgo(now, 5), close: 121.35 },
        { id: 'pr-2', securityId: 'sec-bnd', date: isoDaysAgo(now, 5), close: 73.02 },
    ];
    const valuations: Valuation[] = [
        { id: 'val-1', accountId: 'acc-6', date: start, value: 4200000, note: 'Purchase price' },
        { id: 'val-2', accountId: 'acc-6', date: isoDaysAgo(now, 30), value: 4350000, note: 'Broker estimate' },
    ];

    // Apply transactions to the ledger balances.
    for (const acc of accounts) {
        acc.balance = sumMoney([acc.balance, ...transactions.filter((t) => t.accountId === acc.id).map((t) => (t.type === 'income' ? t.amount : -t.amount))]);
    }

    // One closed, balanced statement check so the Reconcile screen has history.
    const recFrom = isoDaysAgo(now, 60);
    const recTo = isoDaysAgo(now, 31);
    const savings = accounts[0];
    const before = sumMoney([savings.openingBalance ?? 0, ...transactions.filter((t) => t.accountId === savings.id && t.date < recFrom).map(signed)]);
    const expected = periodBalance(transactions, savings.id, before, recFrom, recTo);
    for (const t of transactions) {
        if (t.accountId === savings.id && t.date >= recFrom && t.date <= recTo) t.reconciliationStatus = 'cleared';
    }
    const reconciliations: ReconciliationSession[] = [
        { id: 'rec-1', accountId: savings.id, periodStart: recFrom, periodEnd: recTo, openingBalance: before, expectedBalance: expected, actualBalance: expected, variance: 0, status: 'closed', createdAt: `${recTo}T09:00:00.000Z`, closedAt: `${isoDaysAgo(now, 30)}T09:00:00.000Z` },
    ];

    return {
        accounts,
        transactions,
        categories: DEFAULT_CATEGORIES,
        fxRates,
        valuations,
        securities,
        prices,
        investmentTransactions,
        reconciliations,
        funds: [],
    };
}

const signed = (t: Transaction) => (t.type === 'income' ? t.amount : -t.amount);

/**
 * Opening plus the account's entries dated inside the period. Adjustments and
 * back-dated rows are left out, as in the server's compute_expected_balance().
 */
/**
 * The ledger balance at the end of a period: the opening plus every row dated
 * in it, back-dated rows and earlier adjustments included, as the server's
 * ReconciliationSession.compute_expected_balance() counts them.
 */
function periodBalance(transactions: Transaction[], accountId: string, opening: number, from: string, to: string) {
    return sumMoney([
        opening,
        ...transactions
            .filter((t) => t.accountId === accountId && t.date.slice(0, 10) >= from && t.date.slice(0, 10) <= to)
            .map(signed),
    ]);
}

/** Refuse a write that would move money inside a closed reconciliation period (server: ClosedPeriodError). */
/**
 * As the server (FutureDateError): an entry is dated on or before the day it
 * happens. A future row would move the balance now while net worth "today"
 * leaves it out. The browser knows the person's own day, so no slack is needed.
 */
function refuseFutureDate(date: string) {
    const day = date.slice(0, 10);
    if (day > todayIso()) throw new Error(`${day} is in the future. Record an entry on or after the day it happens.`);
}

function refuseInClosedPeriod(state: FinanceState, accountId: string, date: string) {
    const session = closedSessionCovering(state.reconciliations, accountId, date);
    if (!session) return;
    const name = state.accounts.find((a) => a.id === accountId)?.name ?? 'This account';
    throw new Error(closedPeriodMessage(name, session));
}

/**
 * The first (date, units held) where a security's position in an account
 * drops below zero, replaying buys and sells in (date, entry) order, or null.
 * `add` is a trade being recorded now (after the rows already on its date);
 * `excludeId` one being deleted. Server: investments.services.first_short_point.
 */
function firstShortPoint(
    trades: InvestmentTransaction[],
    accountId: string,
    securityId: string,
    opts: { add?: { kind: 'buy' | 'sell'; date: string; quantity: number }; excludeId?: string } = {},
): { date: string; held: number } | null {
    const timeline = trades
        .filter((t) => t.accountId === accountId && t.securityId === securityId && t.kind !== 'dividend' && t.id !== opts.excludeId)
        .map((t) => ({ date: t.date.slice(0, 10), order: 0, created: t.createdAt ?? '', kind: t.kind, quantity: t.quantity }));
    if (opts.add) timeline.push({ date: opts.add.date.slice(0, 10), order: 1, created: '', kind: opts.add.kind, quantity: opts.add.quantity });
    timeline.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order || a.created.localeCompare(b.created));
    let held = 0;
    for (const t of timeline) {
        held += t.kind === 'buy' ? t.quantity : -t.quantity;
        if (held < -1e-9) return { date: t.date, held };
    }
    return null;
}

function applyToBalance(state: FinanceState, accountId: string, type: Transaction['type'], amount: number, sign: 1 | -1) {
    const acc = state.accounts.find((a) => a.id === accountId);
    if (!acc) return;
    const delta = (type === 'income' ? 1 : -1) * sign * toCents(amount);
    acc.balance = fromCents(toCents(acc.balance) + delta);
}

function requireLedger(state: FinanceState, accountId: string): Account {
    const acc = state.accounts.find((a) => a.id === accountId);
    if (!acc) throw new Error('Account not found');
    if (acc.valuationMode !== 'ledger') throw new Error(`${acc.name} is not a cash account.`);
    return acc;
}

export class LocalStorageService implements DataService {
    async fetchState(): Promise<FinanceState> {
        // Simulate network delay
        await new Promise(resolve => setTimeout(resolve, 300));

        if (typeof window === 'undefined') {
            return withDerivedValues(generateMockData());
        }

        const existing = getStorageDataSync();

        if (existing.accounts.length === 0) {
            const mockData = generateMockData();
            saveStorageDataSync(mockData);
            return withDerivedValues(mockData);
        }

        return withDerivedValues(publicState(existing));
    }

    /**
     * Same filters, order and totals as GET /api/transactions/?limit=, so the
     * transactions page behaves the same in both modes.
     */
    async listTransactions(query: TransactionQuery): Promise<TransactionPage> {
        const { transactions } = withDerivedValues(getStorageDataSync());
        const q = query.search?.trim().toLowerCase() ?? '';
        const qAmount = q.replace(/,/g, '');
        const matching = transactions
            .filter((t) => {
                if (query.kind && query.kind !== 'all' && (t.type !== query.kind || !isCashflow(t) || t.isAdjustment)) return false;
                if (query.accountId && t.accountId !== query.accountId) return false;
                if (query.category && t.category.toLowerCase() !== query.category.toLowerCase()) return false;
                if (q) {
                    return t.description.toLowerCase().includes(q) || t.category.toLowerCase().includes(q) || String(t.amount).includes(qAmount);
                }
                return true;
            })
            .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
        const { rows, missing } = cashflowInBase(matching.filter((t) => !t.isAdjustment));
        const income = sumMoney(rows.filter((t) => t.type === 'income').map((t) => t.amount));
        const expense = sumMoney(rows.filter((t) => t.type === 'expense').map((t) => t.amount));
        return {
            results: matching.slice(query.offset, query.offset + query.limit),
            count: matching.length,
            totals: { income, expense, net: sumMoney([income, -expense]), missingRates: missing },
        };
    }

    async createAccount(input: AccountInput): Promise<Account> {
        const state = getStorageDataSync();
        const mode = valuationModeFor(input.type);
        if (mode === 'market' && input.balance) {
            throw new Error('Investment accounts start empty; record buys to add holdings.');
        }
        const openedOn = input.openedOn || todayIso();
        const opening = mode === 'ledger' ? input.balance : 0;
        const newAccount: Account = {
            name: input.name,
            type: input.type,
            currency: input.currency,
            color: input.color,
            icon: input.icon,
            id: newId('acc'),
            createdAt: new Date().toISOString(),
            balance: opening,
            openingBalance: opening,
            openedOn,
            classification: classificationFor(input.type),
            valuationMode: mode,
            currentValue: null,
            currentValueBase: null,
        };
        state.accounts.push(newAccount);
        if (mode === 'manual' && input.balance) {
            state.valuations.push({ id: newId('val'), accountId: newAccount.id, date: openedOn, value: input.balance });
        }
        saveStorageDataSync(state);
        return newAccount;
    }

    async updateAccount(id: string, updates: Partial<Account>): Promise<Account> {
        const state = getStorageDataSync();
        const index = state.accounts.findIndex(a => a.id === id);
        if (index === -1) throw new Error('Account not found');
        const current = state.accounts[index];
        const hasActivity =
            state.transactions.some((t) => t.accountId === id) ||
            state.valuations.some((v) => v.accountId === id) ||
            state.investmentTransactions.some((t) => t.accountId === id);
        if (updates.currency && updates.currency !== current.currency && hasActivity) {
            throw new Error('Currency cannot change once the account has activity.');
        }
        const type = updates.type ?? current.type;
        const hasFunds = state.funds.some((f) => f.accountId === id && f.status === 'active');
        if (updates.currency && updates.currency !== current.currency && hasFunds) {
            throw new Error('Currency cannot change while the account has funds. Archive its funds first.');
        }
        if (!FUND_ACCOUNT_TYPES.includes(type) && hasFunds) {
            throw new Error("Only savings, checking, e-wallet and cash accounts can have funds. Archive this account's funds before changing its type.");
        }
        if (
            classificationFor(type) !== current.classification
            && (hasActivity || toCents(current.balance) !== 0 || toCents(current.openingBalance ?? 0) !== 0)
        ) {
            // As the server: an asset's balance is money held, a liability's is
            // money owed, so switching would flip the meaning of every amount.
            throw new Error(`An account with a balance or activity cannot switch from ${current.classification === 'asset' ? 'an asset to a liability' : 'a liability to an asset'}. Create a new account instead.`);
        }
        if (valuationModeFor(type) !== current.valuationMode && hasActivity) {
            throw new Error('An account with activity cannot change how it is valued. Create a new account instead.');
        }

        // Balance is derived: never accept it from an update.
        const { balance: _ignored, ...rest } = updates;
        void _ignored;
        const updatedAccount: Account = {
            ...current,
            ...rest,
            type,
            classification: classificationFor(type),
            valuationMode: valuationModeFor(type),
        };
        state.accounts[index] = updatedAccount;
        saveStorageDataSync(state);
        return updatedAccount;
    }

    async deleteAccount(id: string): Promise<void> {
        const state = getStorageDataSync();
        const deleted = state.accounts.find((a) => a.id === id);
        // Transfers with this account: the other side stays on its account
        // (the money really moved), as a one-sided transfer that can be
        // deleted on its own. Say which account it was, as the server does.
        const groups = new Set(
            state.transactions
                .filter((t) => t.accountId === id && t.transferGroup && t.transferRole !== 'trade')
                .map((t) => t.transferGroup),
        );
        for (const t of state.transactions) {
            if (t.accountId !== id && t.transferGroup && groups.has(t.transferGroup)) {
                t.description = `${t.description || 'Transfer'} (${deleted?.name ?? 'a deleted account'}, account deleted)`;
            }
        }
        // An investment account's trades go, but their cash legs stay on the
        // cash accounts that paid or received the money, as on the server:
        // the money really moved. Each leg's description says what it was,
        // since the trade that explained it is going.
        for (const trade of state.investmentTransactions.filter((t) => t.accountId === id && t.cashTransactionId)) {
            const leg = state.transactions.find((t) => t.id === trade.cashTransactionId);
            const symbol = state.securities.find((s) => s.id === trade.securityId)?.symbol ?? '?';
            if (!leg || leg.accountId === id) continue;
            const what = trade.kind === 'dividend'
                ? `Dividend ${symbol}`
                : `${trade.kind === 'buy' ? 'Buy' : 'Sell'} ${trade.quantity} ${symbol} at ${trade.price}`;
            leg.description = `${what} in ${deleted?.name ?? 'a deleted account'} (account deleted)`;
        }
        // The fund history explains this account's pockets only: it goes with
        // the account, like its transactions (ACC-07).
        state.funds = state.funds.filter((f) => f.accountId !== id);
        state.fundAllocations = state.fundAllocations.filter((r) => r.accountId !== id);
        state.accounts = state.accounts.filter(a => a.id !== id);
        state.transactions = state.transactions.filter(t => t.accountId !== id);
        state.valuations = state.valuations.filter(v => v.accountId !== id);
        state.investmentTransactions = state.investmentTransactions.filter(t => t.accountId !== id);
        state.reconciliations = state.reconciliations.filter(r => r.accountId !== id);
        saveStorageDataSync(state);
    }

    async createTransaction(input: TransactionInput): Promise<Transaction> {
        const state = getStorageDataSync();
        const { fundId, fundSplit, requestId: _requestId, ...transactionData } = input;
        void _requestId; // Local saves can't be lost in transit, so there is nothing to replay.
        requireLedger(state, transactionData.accountId);
        refuseFutureDate(transactionData.date);
        refuseInClosedPeriod(state, transactionData.accountId, transactionData.date);
        const newTransaction: Transaction = {
            ...transactionData,
            transferGroup: null,
            transferRole: null,
            id: newId('txn'),
        };
        state.transactions.push(newTransaction);
        applyToBalance(state, newTransaction.accountId, newTransaction.type, newTransaction.amount, 1);
        syncTransaction(state, newTransaction, newTransaction.accountId, 0, txSigned(newTransaction), { fundId, fundSplit });
        saveStorageDataSync(state);
        return newTransaction;
    }

    async updateTransaction(id: string, updates: Partial<Transaction>): Promise<Transaction> {
        const state = getStorageDataSync();
        const index = state.transactions.findIndex(t => t.id === id);
        if (index === -1) throw new Error('Transaction not found');

        const old = state.transactions[index];
        if (old.transferRole) {
            throw new Error('This row is part of a transfer or trade. Delete it and record it again.');
        }
        const updated = { ...old, ...updates, transferGroup: old.transferGroup, transferRole: old.transferRole };
        requireLedger(state, updated.accountId);
        const moved = toCents(old.amount) !== toCents(updated.amount) || old.type !== updated.type
            || old.accountId !== updated.accountId || old.date.slice(0, 10) !== updated.date.slice(0, 10);
        if (moved) {
            // Money moving out of or into a closed period. Words can still change.
            refuseInClosedPeriod(state, old.accountId, old.date);
            refuseInClosedPeriod(state, updated.accountId, updated.date);
        }
        // Moving a row into the future. A row already there can still be edited.
        if (old.date.slice(0, 10) !== updated.date.slice(0, 10)) refuseFutureDate(updated.date);

        // Undo the old effect, apply the new one (handles amount, type and account changes).
        applyToBalance(state, old.accountId, old.type, old.amount, -1);
        applyToBalance(state, updated.accountId, updated.type, updated.amount, 1);
        // Edits keep the pockets the row already had.
        if (old.accountId === updated.accountId) {
            syncTransaction(state, updated, updated.accountId, txSigned(old), txSigned(updated));
        } else {
            syncTransaction(state, updated, old.accountId, txSigned(old), 0);
            syncTransaction(state, updated, updated.accountId, 0, txSigned(updated));
        }
        state.transactions[index] = updated;
        saveStorageDataSync(state);
        return updated;
    }

    async deleteTransaction(id: string): Promise<void> {
        const state = getStorageDataSync();
        const transaction = state.transactions.find(t => t.id === id);
        if (!transaction) return;
        // A trade's cash leg normally goes with its trade, and a transfer side
        // with its transfer. A leg whose trade or other account is gone has
        // nothing left to delete it through (same rule as the API).
        const orphan = isOrphanedTradeLeg(transaction, state.investmentTransactions)
            || isOrphanedTransferLeg(transaction, state.transactions);
        if (transaction.transferRole && !orphan) {
            throw new Error('This row is one side of a transfer or trade. Delete the whole transfer instead.');
        }
        refuseInClosedPeriod(state, transaction.accountId, transaction.date);
        state.transactions = state.transactions.filter(t => t.id !== id);
        applyToBalance(state, transaction.accountId, transaction.type, transaction.amount, -1);
        // Undoing part of a trade or transfer is never refused for funds (allowShort).
        syncTransaction(state, transaction, transaction.accountId, txSigned(transaction), 0, undefined, true, orphan);
        unlinkTransaction(state, transaction.id);
        saveStorageDataSync(state);
    }

    async createTransfer(t: TransferInput): Promise<void> {
        const state = getStorageDataSync();
        const from = requireLedger(state, t.fromAccountId);
        const to = requireLedger(state, t.toAccountId);
        if (from.id === to.id) throw new Error('Choose two different accounts.');
        if (!(t.amount > 0)) throw new Error('Amount must be greater than zero.');
        const sameCurrency = from.currency === to.currency;
        const toAmount = t.toAmount ?? (sameCurrency ? t.amount : undefined);
        if (toAmount === undefined) throw new Error(`Enter the amount received in ${to.currency}.`);
        if (sameCurrency && toCents(toAmount) !== toCents(t.amount)) {
            throw new Error('Both accounts use the same currency, so the amounts must match.');
        }
        const group = newId('tg');
        const date = t.date.slice(0, 10);
        refuseFutureDate(date);
        refuseInClosedPeriod(state, from.id, date);
        refuseInClosedPeriod(state, to.id, date);
        const label = t.description || `${from.name} → ${to.name}`;
        const rows: Transaction[] = [
            { id: newId('txn'), accountId: from.id, type: 'expense', category: 'Transfer', amount: t.amount, description: label, date, transferGroup: group, transferRole: 'out', tags: [] },
            { id: newId('txn'), accountId: to.id, type: 'income', category: 'Transfer', amount: toAmount, description: label, date, transferGroup: group, transferRole: 'in', tags: [] },
        ];
        if (t.fee && t.fee > 0) {
            rows.push({ id: newId('txn'), accountId: from.id, type: 'expense', category: 'Fees', amount: t.fee, description: `Fee: ${label}`, date, transferGroup: group, transferRole: 'fee', tags: [] });
        }
        for (const r of rows) {
            state.transactions.push(r);
            applyToBalance(state, r.accountId, r.type, r.amount, 1);
            syncTransaction(state, r, r.accountId, 0, txSigned(r));
        }
        saveStorageDataSync(state);
    }

    async deleteTransfer(group: string): Promise<void> {
        const state = getStorageDataSync();
        const rows = state.transactions.filter((t) => t.transferGroup === group && t.transferRole !== 'trade');
        for (const r of rows) refuseInClosedPeriod(state, r.accountId, r.date);
        for (const r of rows) {
            applyToBalance(state, r.accountId, r.type, r.amount, -1);
            // Undoing a transfer is never refused for funds (allowShort).
            syncTransaction(state, r, r.accountId, txSigned(r), 0, undefined, true, true);
            unlinkTransaction(state, r.id);
        }
        state.transactions = state.transactions.filter((t) => !rows.includes(t));
        saveStorageDataSync(state);
    }

    async createFxRate(r: Omit<FxRate, 'id'>): Promise<FxRate> {
        const state = getStorageDataSync();
        const currency = r.currency.toUpperCase();
        if (state.fxRates.some((x) => x.currency === currency && x.date === r.date)) {
            throw new Error(`There is already a ${currency} rate for ${r.date}.`);
        }
        if (!(r.rate > 0)) throw new Error('Rate must be greater than zero.');
        const rate: FxRate = { ...r, currency, id: newId('fx') };
        state.fxRates.push(rate);
        saveStorageDataSync(state);
        return rate;
    }

    async deleteFxRate(id: string): Promise<void> {
        const state = getStorageDataSync();
        state.fxRates = state.fxRates.filter((r) => r.id !== id);
        saveStorageDataSync(state);
    }

    async createValuation(v: Omit<Valuation, 'id'>): Promise<Valuation> {
        const state = getStorageDataSync();
        const acc = state.accounts.find((a) => a.id === v.accountId);
        if (!acc || acc.valuationMode !== 'manual') throw new Error('Choose a property, vehicle or other manually valued account.');
        if (state.valuations.some((x) => x.accountId === v.accountId && x.date === v.date)) {
            throw new Error(`${acc.name} already has a value for ${v.date}.`);
        }
        const valuation: Valuation = { ...v, id: newId('val') };
        state.valuations.push(valuation);
        saveStorageDataSync(state);
        return valuation;
    }

    async deleteValuation(id: string): Promise<void> {
        const state = getStorageDataSync();
        state.valuations = state.valuations.filter((v) => v.id !== id);
        saveStorageDataSync(state);
    }

    async createSecurity(s: Omit<Security, 'id'>): Promise<Security> {
        const state = getStorageDataSync();
        const symbol = s.symbol.trim().toUpperCase();
        if (state.securities.some((x) => x.symbol === symbol && x.exchange === s.exchange)) {
            throw new Error(`You already have ${symbol} on this exchange.`);
        }
        const security: Security = { ...s, symbol, currency: s.currency.toUpperCase(), id: newId('sec') };
        state.securities.push(security);
        saveStorageDataSync(state);
        return security;
    }

    async deleteSecurity(id: string): Promise<void> {
        const state = getStorageDataSync();
        if (state.investmentTransactions.some((t) => t.securityId === id)) {
            throw new Error('This security has trades. Delete them first.');
        }
        state.securities = state.securities.filter((s) => s.id !== id);
        state.prices = state.prices.filter((p) => p.securityId !== id);
        saveStorageDataSync(state);
    }

    async createPrice(p: Omit<Price, 'id'>): Promise<Price> {
        const state = getStorageDataSync();
        if (state.prices.some((x) => x.securityId === p.securityId && x.date === p.date)) {
            throw new Error(`There is already a price for ${p.date}.`);
        }
        const price: Price = { ...p, id: newId('pr') };
        state.prices.push(price);
        saveStorageDataSync(state);
        return price;
    }

    async deletePrice(id: string): Promise<void> {
        const state = getStorageDataSync();
        state.prices = state.prices.filter((p) => p.id !== id);
        saveStorageDataSync(state);
    }

    async createInvestmentTransaction(input: InvestmentTransactionInput): Promise<InvestmentTransaction> {
        const state = getStorageDataSync();
        const account = state.accounts.find((a) => a.id === input.accountId);
        const security = state.securities.find((s) => s.id === input.securityId);
        if (!account || account.valuationMode !== 'market') throw new Error('Choose an investment account.');
        if (!security) throw new Error('Security not found.');
        if (input.date.slice(0, 10) > todayIso()) {
            // A future trade would count in holdings before it happened.
            throw new Error(`${input.date.slice(0, 10)} is in the future. Record a trade on or after the day it happens.`);
        }

        const quantity = input.kind === 'dividend' ? 0 : input.quantity ?? 0;
        const price = input.kind === 'dividend' ? 0 : input.price ?? 0;
        const fees = input.fees ?? 0;
        if (input.kind !== 'dividend' && !(quantity > 0)) throw new Error('Quantity must be greater than zero.');
        let amount: number;
        if (input.kind === 'buy') amount = fromCents(Math.round(quantity * price * 100) + toCents(fees));
        else if (input.kind === 'sell') amount = fromCents(Math.round(quantity * price * 100) - toCents(fees));
        else {
            if (!input.amount || input.amount <= 0) throw new Error('Enter the dividend amount received.');
            amount = input.amount;
        }

        if (input.kind === 'sell') {
            const held = positionsAsOf(
                state.investmentTransactions.filter((t) => t.accountId === account.id && t.securityId === security.id),
                input.date,
            ).get(`${account.id}|${security.id}`)?.quantity ?? 0;
            if (quantity > held + 1e-9) throw new Error(`You held ${held} ${security.symbol} on ${input.date}; cannot sell ${quantity}.`);
            // Enough on the day isn't enough: a later sell may need those units.
            const short = firstShortPoint(state.investmentTransactions, account.id, security.id, { add: { kind: 'sell', date: input.date, quantity } });
            if (short) {
                throw new Error(
                    `Selling ${quantity} ${security.symbol} on ${input.date} would leave you ${-short.held} short on ${short.date}, `
                    + 'when a later sell needs them. Delete or change that sell first.',
                );
            }
        }

        let cashTransactionId: string | null = null;
        let cashAmount: number | null = null;
        if (input.cashAccountId) {
            const cash = requireLedger(state, input.cashAccountId);
            refuseInClosedPeriod(state, cash.id, input.date);
            if (input.cashAmount === undefined || input.cashAmount === null) {
                if (cash.currency !== security.currency) {
                    throw new Error(`${security.symbol} trades in ${security.currency}: enter the cash amount in ${cash.currency}.`);
                }
                cashAmount = amount;
            } else {
                cashAmount = input.cashAmount;
            }
            const leg: Transaction = {
                id: newId('txn'),
                accountId: cash.id,
                type: input.kind === 'buy' ? 'expense' : 'income',
                category: input.kind === 'dividend' ? 'Dividends' : 'Investments',
                amount: cashAmount,
                description: `${input.kind[0].toUpperCase()}${input.kind.slice(1)} ${security.symbol}`,
                date: input.date,
                transferGroup: null,
                transferRole: input.kind === 'dividend' ? null : 'trade',
                tags: [],
            };
            state.transactions.push(leg);
            applyToBalance(state, leg.accountId, leg.type, leg.amount, 1);
            // The trade happened at the broker: never refused for funds (allowShort).
            syncTransaction(state, leg, leg.accountId, 0, txSigned(leg), undefined, false, true);
            cashTransactionId = leg.id;
        }

        const trade: InvestmentTransaction = {
            id: newId('it'),
            accountId: account.id,
            securityId: security.id,
            date: input.date,
            kind: input.kind,
            quantity,
            price,
            fees,
            amount,
            cashAccountId: input.cashAccountId || null,
            cashAmount,
            cashTransactionId,
            note: input.note ?? '',
            createdAt: new Date().toISOString(),
        };
        state.investmentTransactions.push(trade);
        saveStorageDataSync(state);
        return trade;
    }

    async deleteInvestmentTransaction(id: string): Promise<void> {
        const state = getStorageDataSync();
        const trade = state.investmentTransactions.find((t) => t.id === id);
        if (!trade) return;
        const remaining = state.investmentTransactions.filter((t) => t.id !== id);
        if (trade.kind === 'buy' && firstShortPoint(state.investmentTransactions, trade.accountId, trade.securityId, { excludeId: trade.id })) {
            throw new Error('Deleting this buy would leave later sells without shares. Delete those sells first.');
        }
        if (trade.cashTransactionId) {
            const leg = state.transactions.find((t) => t.id === trade.cashTransactionId);
            if (leg) {
                refuseInClosedPeriod(state, leg.accountId, leg.date);
                applyToBalance(state, leg.accountId, leg.type, leg.amount, -1);
                // Undoing a trade is never refused for funds (allowShort).
                syncTransaction(state, leg, leg.accountId, txSigned(leg), 0, undefined, true, true);
                unlinkTransaction(state, leg.id);
                state.transactions = state.transactions.filter((t) => t.id !== leg.id);
            }
        }
        state.investmentTransactions = remaining;
        saveStorageDataSync(state);
    }

    async createReconciliation(input: ReconciliationInput): Promise<ReconciliationSession> {
        const state = getStorageDataSync();
        const account = requireLedger(state, input.accountId);
        if (input.periodStart > input.periodEnd) throw new Error('The period has to end after it starts.');
        if (input.periodEnd > todayIso()) throw new Error("A statement can't cover days that haven't happened yet.");
        if (state.reconciliations.some((r) => r.accountId === input.accountId && r.status === 'open')) {
            throw new Error('This account already has an open session.');
        }
        // As the server: a period is reconciled once, and the opening comes
        // from the ledger, not from the last statement.
        const done = closedOverlap(state.reconciliations, input.accountId, input.periodStart, input.periodEnd);
        if (done) throw new Error(overlapMessage(account.name, done));
        const session: ReconciliationSession = {
            id: newId('rec'),
            accountId: input.accountId,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
            openingBalance: ledgerBalanceBefore(account.balance, state.transactions, account.id, input.periodStart),
            expectedBalance: null,
            actualBalance: null,
            variance: null,
            status: 'open',
            createdAt: new Date().toISOString(),
            closedAt: null,
        };
        state.reconciliations.unshift(session);
        saveStorageDataSync(state);
        return session;
    }

    async closeReconciliation(id: string, actualBalance: number): Promise<ReconciliationSession> {
        const state = getStorageDataSync();
        const session = state.reconciliations.find((r) => r.id === id);
        if (!session) throw new Error('Reconciliation session not found');
        if (session.status === 'closed') throw new Error('This reconciliation session is already closed.');
        const account = requireLedger(state, session.accountId);
        const end = session.periodEnd ?? todayIso();
        const done = closedOverlap(state.reconciliations, session.accountId, session.periodStart, end);
        if (done) throw new Error(overlapMessage(account.name, done));
        // Read again, as the server's close() does: a row logged, edited or
        // deleted since the session opened, for a day before the period, has moved it.
        const opening = ledgerBalanceBefore(account.balance, state.transactions, account.id, session.periodStart);
        const expected = periodBalance(state.transactions, session.accountId, opening, session.periodStart, end);
        const variance = fromCents(toCents(actualBalance) - toCents(expected));
        for (const t of state.transactions) {
            const d = t.date.slice(0, 10);
            if (t.accountId === session.accountId && !t.isAdjustment && d >= session.periodStart && d <= end && (t.reconciliationStatus ?? 'pending') === 'pending') {
                t.reconciliationStatus = 'cleared';
            }
        }
        if (variance !== 0) {
            const adj: Transaction = {
                id: newId('txn'),
                accountId: session.accountId,
                type: variance > 0 ? 'income' : 'expense',
                category: 'Reconciliation Adjustment',
                amount: Math.abs(variance),
                description: 'Reconciliation adjustment',
                date: end,
                tags: [],
                entryType: 'estimated',
                reconciliationStatus: 'adjusted',
                reconciliationSessionId: session.id,
                isAdjustment: true,
                transferGroup: null,
                transferRole: null,
            };
            state.transactions.push(adj);
            applyToBalance(state, adj.accountId, adj.type, adj.amount, 1);
            // The statement is a fact: never refused for funds (allowShort).
            syncTransaction(state, adj, adj.accountId, 0, txSigned(adj), undefined, false, true);
        }
        Object.assign(session, { periodEnd: end, openingBalance: opening, expectedBalance: expected, actualBalance, variance, status: 'closed', closedAt: new Date().toISOString() });
        saveStorageDataSync(state);
        return session;
    }

    async reopenReconciliation(id: string): Promise<ReconciliationSession> {
        const state = getStorageDataSync();
        const session = state.reconciliations.find((r) => r.id === id);
        if (!session) throw new Error('Reconciliation session not found');
        if (session.status !== 'closed') throw new Error('This reconciliation session is already open.');
        const name = state.accounts.find((a) => a.id === session.accountId)?.name ?? 'This account';
        if (state.reconciliations.some((r) => r.accountId === session.accountId && r.status === 'open')) {
            throw new Error(`${name} already has an open reconciliation. Close or discard it first.`);
        }
        // Only the latest closed session: a later one's opening includes this one's adjustment.
        const latest = reopenable(state.reconciliations, session.accountId);
        if (latest && latest.id !== session.id) {
            throw new Error(`Reopen the later reconciliation of ${name} (${latest.periodStart} to ${latest.periodEnd}) first.`);
        }
        const end = session.periodEnd ?? todayIso();
        Object.assign(session, { status: 'open', closedAt: null, expectedBalance: null, actualBalance: null, variance: null });
        // The adjustment this close booked. Adjustments stored before they
        // carried their session id are found by their date, the period end.
        const adjustments = state.transactions.filter((t) => t.accountId === session.accountId && t.isAdjustment
            && (t.reconciliationSessionId ? t.reconciliationSessionId === session.id : t.date.slice(0, 10) === end));
        for (const adj of adjustments) {
            applyToBalance(state, adj.accountId, adj.type, adj.amount, -1);
            syncTransaction(state, adj, adj.accountId, txSigned(adj), 0, undefined, true, true);
            unlinkTransaction(state, adj.id);
        }
        state.transactions = state.transactions.filter((t) => !adjustments.includes(t));
        for (const t of state.transactions) {
            const d = t.date.slice(0, 10);
            if (t.accountId === session.accountId && !t.isAdjustment && d >= session.periodStart && d <= end && t.reconciliationStatus === 'cleared') {
                t.reconciliationStatus = 'pending';
            }
        }
        saveStorageDataSync(state);
        return session;
    }

    async deleteReconciliation(id: string): Promise<void> {
        const state = getStorageDataSync();
        state.reconciliations = state.reconciliations.filter((r) => r.id !== id);
        saveStorageDataSync(state);
    }

    async createFund(input: FundInput): Promise<Fund> {
        const state = getStorageDataSync();
        const fund = localFunds.createFund(state, input);
        saveStorageDataSync(state);
        return fund;
    }

    async moveFunds(input: FundMoveInput): Promise<void> {
        const state = getStorageDataSync();
        localFunds.moveFunds(state, input);
        saveStorageDataSync(state);
    }

    async listFundLedger(accountId: string): Promise<FundAllocation[]> {
        return localFunds.fundLedger(getStorageDataSync(), accountId);
    }

    async getNetWorthSeries(query?: NetWorthQuery): Promise<NetWorthSeries> {
        return netWorthSeries(getStorageDataSync(), query);
    }

    async getHoldings(date?: string): Promise<Holding[]> {
        return holdingsAsOf(getStorageDataSync(), date);
    }
}
