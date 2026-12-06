export type TransactionType = 'income' | 'expense';

export interface Category {
    id: string;
    name: string;
    icon: string;
    type: TransactionType;
}

export type AccountType =
    | 'checking'
    | 'savings'
    | 'credit'
    | 'cash'
    | 'ewallet'
    | 'loan'
    | 'investment'
    | 'property'
    | 'vehicle'
    | 'other_asset';

/** How an account is valued: from its transactions, by hand, or from investment holdings. */
export type ValuationMode = 'ledger' | 'manual' | 'market';
export type Classification = 'asset' | 'liability';

export interface Account {
    id: string;
    name: string;
    type: AccountType;
    /** Ledger balance in the account's currency. Liabilities are negative (amount owed). */
    balance: number;
    currency: string;
    createdAt?: string;
    color: string;
    icon: string;
    openingBalance?: number;
    /** YYYY-MM-DD the opening balance applies from. */
    openedOn?: string;
    classification: Classification;
    valuationMode: ValuationMode;
    /** What the account is worth today, in its own currency. Null if it can't be valued (missing FX rate). */
    currentValue: number | null;
    /** The same, in the base currency (PHP). Null when an FX rate is missing. */
    currentValueBase: number | null;
}

/** What a client supplies to create an account; the rest is derived. */
export interface AccountInput {
    name: string;
    type: AccountType;
    currency: string;
    color: string;
    icon: string;
    /** Opening balance (ledger accounts) or first valuation (manual accounts). */
    balance: number;
    openedOn?: string;
    /** Sent as `request_id`: a retried save with the same id records once (lib/request-id.ts). */
    requestId?: string;
}

/**
 * out/in: the two sides of a transfer between own accounts (not income or spending).
 * fee: a transfer fee (real spending). trade: the cash side of an investment buy/sell.
 */
export type TransferRole = 'out' | 'in' | 'fee' | 'trade';

export interface Transaction {
    id: string;
    accountId: string;
    type: TransactionType;
    category: string;
    /** In the account's currency. */
    amount: number;
    description: string;
    date: string;
    tags?: string[];
    entryType?: 'exact' | 'estimated' | 'manual';
    reconciliationStatus?: 'pending' | 'cleared' | 'adjusted';
    isAdjustment?: boolean;
    /** Excluded from a reconciliation's expected balance. Stored by the server; nothing sets it automatically yet. */
    isBackdated?: boolean;
    /** On an adjustment entry: the reconciliation session whose close created it. */
    reconciliationSessionId?: string | null;
    transferGroup?: string | null;
    transferRole?: TransferRole | null;
    /** The amount in the base currency at the transaction date's FX rate. Null when no rate exists. */
    amountBase?: number | null;
}

/**
 * Which fund a new transaction uses, on an account with funds (see the funds
 * app). Left out, the money goes to or comes from Unassigned. Edits never send
 * it: an edited row keeps the pockets it had.
 */
export interface FundChoice {
    /** The fund that pays (money out) or receives (money in); null is Unassigned. */
    fundId?: string | null;
    /** A deposit split by hand; whatever the parts leave goes to Unassigned. */
    fundSplit?: { fundId: string; amount: number }[];
}

/** What a client supplies to record a transaction. */
export type TransactionInput = Omit<Transaction, 'id'> & FundChoice & {
    /** Sent as `request_id`: a retried save with the same id records once (lib/request-id.ts). */
    requestId?: string;
};

/** The colours a fund can have: `key` is what the API stores, `hex` what the UI draws. */
export const FUND_COLORS = [
    { key: 'green', hex: '#0F7A5F', label: 'Green' },
    { key: 'blue', hex: '#2A6699', label: 'Blue' },
    { key: 'orange', hex: '#C2621A', label: 'Orange' },
    { key: 'purple', hex: '#6A4FA8', label: 'Purple' },
    { key: 'pink', hex: '#B0306A', label: 'Pink' },
    { key: 'olive', hex: '#5C7A1F', label: 'Olive' },
    { key: 'gold', hex: '#8A6A12', label: 'Gold' },
] as const;

/** Account types whose balance can be split into funds (Account.FUND_TYPES on the server). */
export const FUND_ACCOUNT_TYPES: readonly AccountType[] = ['savings', 'checking', 'ewallet', 'cash'];

/** A named pocket inside one cash account. Money in no fund is Unassigned, which is derived, never stored. */
export interface Fund {
    id: string;
    accountId: string;
    name: string;
    /** A hex colour from FUND_COLORS. */
    color: string;
    /** In the account's currency. Never below zero. */
    balance: number;
    status: 'active' | 'archived';
    sortOrder: number;
    /** Money has moved through it, so it can only be archived, not deleted. */
    hasHistory: boolean;
}

export interface FundInput {
    accountId: string;
    name: string;
    /** A hex colour from FUND_COLORS. */
    color: string;
    /** Moved in from Unassigned when the fund starts. */
    startingAmount: number;
    /** Sent as `request_id`: a retried save with the same id records once (lib/request-id.ts). */
    requestId?: string;
}

/** A reallocation inside one account: the balance stays the same. null is Unassigned. */
export interface FundMoveInput {
    accountId: string;
    fromFundId: string | null;
    toFundId: string | null;
    amount: number;
    note?: string;
    /** Sent as `request_id`: a retried save with the same id records once (lib/request-id.ts). */
    requestId?: string;
}

/**
 * One row of an account's fund ledger: a signed amount added to (+) or taken
 * from (-) one pocket. Rows of one action (both halves of a move, the parts of
 * a split deposit) share `groupId`.
 */
export interface FundAllocation {
    id: string;
    accountId: string;
    /** null is Unassigned. */
    fundId: string | null;
    fundName: string;
    /** Hex colour; null for Unassigned. */
    fundColor: string | null;
    amount: number;
    /** The pocket's balance right after this row. */
    balanceAfter: number;
    kind: 'transaction' | 'move' | 'opening' | 'correction';
    transactionId: string | null;
    groupId: string;
    /** Write order on the account. */
    seq: number;
    /** YYYY-MM-DD */
    date: string;
    particulars: string;
}

export interface TransferInput {
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    /** Amount received, in the receiving account's currency. Required when currencies differ. */
    toAmount?: number;
    fee?: number;
    date: string;
    description?: string;
    /** Sent as `request_id`: a retried save with the same id records once (lib/request-id.ts). */
    requestId?: string;
}

export interface FxRate {
    id: string;
    /** YYYY-MM-DD */
    date: string;
    currency: string;
    /** Base-currency units per one unit of `currency`. */
    rate: number;
}

export interface Valuation {
    id: string;
    accountId: string;
    date: string;
    value: number;
    note?: string;
}

export type AssetType = 'etf' | 'stock' | 'fund' | 'bond' | 'crypto' | 'other';

export interface Security {
    id: string;
    symbol: string;
    name: string;
    exchange: string;
    assetType: AssetType;
    currency: string;
}

export interface Price {
    id: string;
    securityId: string;
    date: string;
    close: number;
}

export type InvestmentKind = 'buy' | 'sell' | 'dividend';

export interface InvestmentTransaction {
    id: string;
    accountId: string;
    securityId: string;
    date: string;
    kind: InvestmentKind;
    quantity: number;
    price: number;
    fees: number;
    /** Total in the security's currency: cost incl. fees, net proceeds, or the dividend. */
    amount: number;
    cashAccountId?: string | null;
    cashAmount?: number | null;
    cashTransactionId?: string | null;
    note?: string;
    createdAt?: string;
}

export interface InvestmentTransactionInput {
    accountId: string;
    securityId: string;
    date: string;
    kind: InvestmentKind;
    quantity?: number;
    price?: number;
    fees?: number;
    /** Dividends only: the cash received, in the security's currency. */
    amount?: number;
    cashAccountId?: string | null;
    /** Required when the cash account's currency differs from the security's. */
    cashAmount?: number | null;
    note?: string;
    /** Sent as `request_id`: a retried save with the same id records once (lib/request-id.ts). */
    requestId?: string;
}

export interface Holding {
    accountId: string;
    accountName: string;
    securityId: string;
    symbol: string;
    name: string;
    assetType: AssetType;
    currency: string;
    quantity: number;
    cost: number;
    averageCost: number | null;
    price: number | null;
    priceDate: string | null;
    priceSource: 'price' | 'trade' | null;
    marketValue: number | null;
    marketValueBase: number | null;
    unrealizedGain: number | null;
    realizedGain: number;
    dividends: number;
}

export interface NetWorthPoint {
    date: string;
    assets: number;
    liabilities: number;
    netWorth: number;
    /** False when some account could not be converted for lack of an FX rate. */
    complete: boolean;
}

export interface NetWorthAccountValue {
    id: string;
    name: string;
    type: AccountType;
    classification: Classification;
    valuationMode: ValuationMode;
    currency: string;
    value: number | null;
    valueBase: number | null;
}

export interface NetWorthSeries {
    baseCurrency: string;
    interval: 'day' | 'week' | 'month';
    from: string;
    to: string;
    points: NetWorthPoint[];
    accounts: NetWorthAccountValue[];
    missingRates: { currency: string; neededOn: string }[];
}

export interface NetWorthQuery {
    from?: string;
    to?: string;
    interval?: 'day' | 'week' | 'month';
}

/** A statement check for one account over a period (backend: reconciliation app). */
export interface ReconciliationSession {
    id: string;
    accountId: string;
    periodStart: string;
    periodEnd: string | null;
    openingBalance: number;
    expectedBalance: number | null;
    actualBalance: number | null;
    variance: number | null;
    status: 'open' | 'closed';
    createdAt?: string;
    closedAt?: string | null;
}

/** The opening balance isn't an input: it is read from the ledger (lib/reconciliation.ts). */
export interface ReconciliationInput {
    accountId: string;
    periodStart: string;
    periodEnd: string;
}

export interface FinanceState {
    accounts: Account[];
    transactions: Transaction[];
    categories: Category[];
    fxRates: FxRate[];
    valuations: Valuation[];
    securities: Security[];
    prices: Price[];
    investmentTransactions: InvestmentTransaction[];
    reconciliations: ReconciliationSession[];
    /** Every fund of every account, archived ones included. */
    funds: Fund[];
}

/** One of the lists in FinanceState, for reloading only what a change touched. */
export type StateKey = Exclude<keyof FinanceState, 'categories'>;

export const STATE_KEYS: StateKey[] = [
    'accounts',
    'transactions',
    'fxRates',
    'valuations',
    'securities',
    'prices',
    'investmentTransactions',
    'reconciliations',
    'funds',
];

/** Filters for one page of the transaction list (LIST-10). */
export interface TransactionQuery {
    /** Matches description, category and amount. */
    search?: string;
    /** income / expense: money in or out only (no transfer or trade legs, no adjustments). */
    kind?: 'all' | 'income' | 'expense';
    accountId?: string;
    category?: string;
    limit: number;
    offset: number;
}

export interface TransactionPage {
    results: Transaction[];
    /** Rows matching the filters, across all pages. */
    count: number;
    /** Income and spending of every matching row (not only this page), in the base currency. */
    totals: {
        income: number;
        expense: number;
        net: number;
        /** Rows left out of the totals because their currency has no FX rate on their date. */
        missingRates: number;
    };
}

export const EMPTY_STATE: FinanceState = {
    accounts: [],
    transactions: [],
    categories: [],
    fxRates: [],
    valuations: [],
    securities: [],
    prices: [],
    investmentTransactions: [],
    reconciliations: [],
    funds: [],
};

// Default categories
export const DEFAULT_CATEGORIES: Category[] = [
    // Income categories
    { id: 'salary', name: 'Salary', icon: '💰', type: 'income' },
    { id: 'bonus', name: 'Bonus', icon: '🎁', type: 'income' },
    { id: 'freelance', name: 'Freelance', icon: '💻', type: 'income' },
    { id: 'investment', name: 'Investment', icon: '📈', type: 'income' },
    { id: 'other-income', name: 'Other Income', icon: '⭐', type: 'income' },

    // Expense categories
    { id: 'food', name: 'Food & Dining', icon: '🍔', type: 'expense' },
    { id: 'transport', name: 'Transport', icon: '🚗', type: 'expense' },
    { id: 'utilities', name: 'Utilities', icon: '💡', type: 'expense' },
    { id: 'entertainment', name: 'Entertainment', icon: '🎬', type: 'expense' },
    { id: 'healthcare', name: 'Healthcare', icon: '🏥', type: 'expense' },
    { id: 'shopping', name: 'Shopping', icon: '🛍️', type: 'expense' },
    { id: 'subscription', name: 'Subscriptions', icon: '📱', type: 'expense' },
    { id: 'travel', name: 'Travel', icon: '✈️', type: 'expense' },
    { id: 'other-expense', name: 'Other', icon: '📌', type: 'expense' },
];

/**
 * Categories the server (and the local-mode service, which mirrors it) writes
 * on rows it creates itself: transfers, fees, trade cash legs, dividends and
 * reconciliation adjustments. They are stored as these exact names, not as
 * DEFAULT_CATEGORIES ids. They are listed for labels, colours and filtering,
 * but never offered when the user picks a category for a new entry.
 */
export const SYSTEM_CATEGORIES: Category[] = [
    { id: 'Transfer', name: 'Transfer', icon: '🔁', type: 'expense' },
    { id: 'Fees', name: 'Fees', icon: '🧾', type: 'expense' },
    { id: 'Investments', name: 'Investments', icon: '📊', type: 'expense' },
    { id: 'Dividends', name: 'Dividends', icon: '💵', type: 'income' },
    { id: 'Reconciliation Adjustment', name: 'Adjustment', icon: '⚖️', type: 'expense' },
];

/** Every category a transaction can carry: the user's choices plus the server-written ones. */
export const ALL_CATEGORIES: Category[] = [...DEFAULT_CATEGORIES, ...SYSTEM_CATEGORIES];

export const ACCOUNT_COLORS = [
    '#3b82f6', // blue
    '#10b981', // emerald
    '#f59e0b', // amber
    '#ef4444', // red
    '#8b5cf6', // violet
    '#ec4899', // pink
];
