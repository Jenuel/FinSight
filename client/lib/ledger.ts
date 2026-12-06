import { Account, AccountType, Classification, InvestmentTransaction, Transaction, ValuationMode } from './types';
import { sumMoney } from './money';

// Mirrors backend accounts.models.Account: classification and valuation mode
// are derived from the account type, never stored separately.
const LIABILITY_TYPES: ReadonlySet<AccountType> = new Set(['credit', 'loan']);
const MANUAL_TYPES: ReadonlySet<AccountType> = new Set(['property', 'vehicle', 'other_asset']);
const MARKET_TYPES: ReadonlySet<AccountType> = new Set(['investment']);

export function classificationFor(type: AccountType): Classification {
    return LIABILITY_TYPES.has(type) ? 'liability' : 'asset';
}

export function valuationModeFor(type: AccountType): ValuationMode {
    if (MANUAL_TYPES.has(type)) return 'manual';
    if (MARKET_TYPES.has(type)) return 'market';
    return 'ledger';
}

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
    checking: 'Checking',
    savings: 'Savings',
    credit: 'Credit Card',
    cash: 'Cash',
    ewallet: 'E-Wallet',
    loan: 'Loan',
    investment: 'Investment',
    property: 'Property',
    vehicle: 'Vehicle',
    other_asset: 'Other Asset',
};

export const LEDGER_ACCOUNT_TYPES: AccountType[] = ['checking', 'savings', 'ewallet', 'cash', 'credit', 'loan'];
export const ALL_ACCOUNT_TYPES: AccountType[] = [...LEDGER_ACCOUNT_TYPES, 'investment', 'property', 'vehicle', 'other_asset'];

/** Accounts that hold cash and take transactions (not property, not investment holdings). */
export function isLedgerAccount(account: Account): boolean {
    return account.valuationMode === 'ledger';
}

/**
 * Transfer legs and investment trade legs move money between your own
 * accounts; they are not income or spending. A transfer fee is spending.
 */
export function isCashflow(txn: Transaction): boolean {
    return !txn.transferRole || txn.transferRole === 'fee';
}

/**
 * A trade's cash leg whose investment transaction no longer exists. Older data
 * can hold these: deleting an investment account used to leave its trades' cash
 * legs on the funding accounts. Such a row can be deleted on its own.
 */
export function isOrphanedTradeLeg(txn: Transaction, trades: InvestmentTransaction[]): boolean {
    return txn.transferRole === 'trade' && !trades.some((t) => t.cashTransactionId === txn.id);
}

export function isTransferLeg(txn: Transaction): boolean {
    return txn.transferRole === 'out' || txn.transferRole === 'in' || txn.transferRole === 'fee';
}

/**
 * A transfer row with no side left on another account: that account was
 * deleted. It stays a transfer (not income or spending) and, as the API
 * allows, can be deleted on its own.
 */
export function isOrphanedTransferLeg(txn: Transaction, transactions: Transaction[]): boolean {
    return isTransferLeg(txn) && Boolean(txn.transferGroup)
        && !transactions.some((t) => t.transferGroup === txn.transferGroup && t.accountId !== txn.accountId);
}

/**
 * Transactions with `amount` replaced by the base-currency (PHP) amount, for
 * totals across accounts. Rows with no FX rate for their date are dropped
 * (and counted, so the UI can say so).
 */
export function inBaseCurrency(transactions: Transaction[]): { rows: Transaction[]; missing: number } {
    const rows: Transaction[] = [];
    let missing = 0;
    for (const t of transactions) {
        if (t.amountBase === null || t.amountBase === undefined) {
            missing += 1;
        } else {
            rows.push({ ...t, amount: t.amountBase });
        }
    }
    return { rows, missing };
}

/** Income and spending only, in the base currency. */
export function cashflowInBase(transactions: Transaction[]) {
    return inBaseCurrency(transactions.filter(isCashflow));
}

/** Sum of every account's value in the base currency: assets minus amounts owed. */
export function netWorthBase(accounts: Account[]) {
    const missing = accounts.filter((a) => a.currentValueBase === null).length;
    const assets = sumMoney(accounts.filter((a) => a.classification === 'asset').map((a) => a.currentValueBase));
    const liabilities = -sumMoney(accounts.filter((a) => a.classification === 'liability').map((a) => a.currentValueBase));
    return { assets, liabilities, netWorth: sumMoney([assets, -liabilities]), missing };
}

/** Sum of the cash (ledger) accounts in the base currency. */
export function cashBase(accounts: Account[]) {
    return sumMoney(accounts.filter(isLedgerAccount).map((a) => a.currentValueBase));
}
