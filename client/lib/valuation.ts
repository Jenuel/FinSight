/**
 * Client-side valuation for local/guest mode. In API mode the server does all
 * of this (backend networth/, investments/, fx/); this module mirrors those
 * rules so the offline demo behaves the same way.
 */
import {
    Account,
    FinanceState,
    FxRate,
    Holding,
    InvestmentTransaction,
    NetWorthPoint,
    NetWorthQuery,
    NetWorthSeries,
    Price,
} from './types';
import { BASE_CURRENCY, fromCents, sumMoney, toCents, todayIso } from './money';

const MAX_POINTS = 400;

/** Latest rate on or before a date, per currency. Missing rate = null, never a guess. */
export class RateBook {
    private byCurrency = new Map<string, FxRate[]>();

    constructor(rates: FxRate[]) {
        for (const r of [...rates].sort((a, b) => a.date.localeCompare(b.date))) {
            const list = this.byCurrency.get(r.currency) ?? [];
            list.push(r);
            this.byCurrency.set(r.currency, list);
        }
    }

    rateToBase(currency: string, date: string): number | null {
        if (currency === BASE_CURRENCY) return 1;
        const list = this.byCurrency.get(currency);
        if (!list) return null;
        let found: number | null = null;
        for (const r of list) {
            if (r.date <= date) found = r.rate;
            else break;
        }
        return found;
    }

    convert(amount: number, from: string, date: string, to: string = BASE_CURRENCY): number | null {
        if (from === to) return amount;
        const fromRate = this.rateToBase(from, date);
        const toRate = this.rateToBase(to, date);
        if (fromRate === null || toRate === null) return null;
        return fromCents(Math.round((amount * fromRate * 100) / toRate));
    }
}

interface Position {
    quantity: number;
    cost: number;
    dividends: number;
    realized: number;
}

function byDate<T extends { date: string; createdAt?: string }>(a: T, b: T) {
    return a.date.localeCompare(b.date) || (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
}

/** Average-cost positions keyed by `${accountId}|${securityId}`. */
export function positionsAsOf(trades: InvestmentTransaction[], date?: string): Map<string, Position> {
    const positions = new Map<string, Position>();
    for (const t of [...trades].sort(byDate)) {
        if (date && t.date > date) continue;
        const key = `${t.accountId}|${t.securityId}`;
        const pos = positions.get(key) ?? { quantity: 0, cost: 0, dividends: 0, realized: 0 };
        if (t.kind === 'buy') {
            pos.quantity += t.quantity;
            pos.cost += t.amount;
        } else if (t.kind === 'sell') {
            const removed = pos.quantity > 0 ? pos.cost * (t.quantity / pos.quantity) : 0;
            pos.realized += t.amount - removed;
            pos.quantity -= t.quantity;
            pos.cost -= removed;
            if (Math.abs(pos.quantity) < 1e-9) {
                pos.quantity = 0;
                pos.cost = 0;
            }
        } else {
            pos.dividends += t.amount;
        }
        positions.set(key, pos);
    }
    return positions;
}

/** Latest typed-in price on or before a date, falling back to the latest trade price. */
export function priceOn(
    securityId: string,
    date: string,
    prices: Price[],
    trades: InvestmentTransaction[],
): { price: number; date: string; source: 'price' | 'trade' } | null {
    let best: Price | null = null;
    for (const p of prices) {
        if (p.securityId === securityId && p.date <= date && (!best || p.date > best.date)) best = p;
    }
    let trade: InvestmentTransaction | null = null;
    for (const t of [...trades].sort(byDate)) {
        if (t.securityId === securityId && t.kind !== 'dividend' && t.date <= date) trade = t;
    }
    if (best && (!trade || best.date >= trade.date)) return { price: best.close, date: best.date, source: 'price' };
    if (trade) return { price: trade.price, date: trade.date, source: 'trade' };
    return null;
}

/** An account's value on a date in its own currency, or null if a rate is missing. */
export function accountValueOn(account: Account, date: string, state: FinanceState, rates: RateBook): number | null {
    if (account.valuationMode === 'manual') {
        const entries = state.valuations
            .filter((v) => v.accountId === account.id && v.date <= date)
            .sort((a, b) => a.date.localeCompare(b.date));
        return entries.length ? entries[entries.length - 1].value : 0;
    }
    if (account.valuationMode === 'market') {
        const trades = state.investmentTransactions.filter((t) => t.accountId === account.id);
        let total = 0;
        for (const [key, pos] of positionsAsOf(trades, date)) {
            if (pos.quantity === 0) continue;
            const securityId = key.split('|')[1];
            const security = state.securities.find((s) => s.id === securityId);
            const price = priceOn(securityId, date, state.prices, state.investmentTransactions);
            if (!security || !price) continue;
            const converted = rates.convert(pos.quantity * price.price, security.currency, date, account.currency);
            if (converted === null) return null;
            total += converted;
        }
        return fromCents(Math.round(total * 100));
    }
    const opening = account.openedOn && date >= account.openedOn ? account.openingBalance ?? 0 : 0;
    const moved = state.transactions
        .filter((t) => t.accountId === account.id && t.date.slice(0, 10) <= date)
        .map((t) => (t.type === 'income' ? t.amount : -t.amount));
    return sumMoney([opening, ...moved]);
}

function isOpenOn(account: Account, date: string, state: FinanceState): boolean {
    if (!account.openedOn || date >= account.openedOn) return true;
    return (
        state.transactions.some((t) => t.accountId === account.id && t.date.slice(0, 10) <= date) ||
        state.valuations.some((v) => v.accountId === account.id && v.date <= date) ||
        state.investmentTransactions.some((t) => t.accountId === account.id && t.date <= date)
    );
}

function iso(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseIso(s: string): Date {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
}

export function periodEnds(from: string, to: string, interval: 'day' | 'week' | 'month'): string[] {
    const out: string[] = [];
    const start = parseIso(from);
    if (interval === 'day') {
        for (const d = new Date(start); iso(d) <= to; d.setDate(d.getDate() + 1)) out.push(iso(d));
        return out;
    }
    if (interval === 'week') {
        const d = new Date(start);
        d.setDate(d.getDate() + ((7 - d.getDay()) % 7)); // next Sunday
        for (; iso(d) < to; d.setDate(d.getDate() + 7)) out.push(iso(d));
        out.push(to);
        return out;
    }
    for (let y = start.getFullYear(), m = start.getMonth(); ; m++) {
        const last = iso(new Date(y, m + 1, 0));
        if (last >= to) break;
        out.push(last);
    }
    out.push(to);
    return out;
}

/** Decorate raw local data with the derived fields the API would send. */
export function withDerivedValues(state: FinanceState): FinanceState {
    const rates = new RateBook(state.fxRates);
    const today = todayIso();
    const accountsById = new Map(state.accounts.map((a) => [a.id, a]));
    const transactions = state.transactions.map((t) => {
        const account = accountsById.get(t.accountId);
        return {
            ...t,
            amountBase: account ? rates.convert(t.amount, account.currency, t.date.slice(0, 10)) : null,
        };
    });
    const withTx = { ...state, transactions };
    const accounts = state.accounts.map((a) => {
        const currentValue = a.valuationMode === 'ledger' ? a.balance : accountValueOn(a, today, withTx, rates);
        return {
            ...a,
            currentValue,
            currentValueBase: currentValue === null ? null : rates.convert(currentValue, a.currency, today),
        };
    });
    return { ...withTx, accounts };
}

export function netWorthSeries(state: FinanceState, query: NetWorthQuery = {}): NetWorthSeries {
    const rates = new RateBook(state.fxRates);
    const to = query.to ?? todayIso();
    const interval = query.interval ?? 'month';
    const candidates = [
        ...state.accounts.map((a) => a.openedOn).filter((d): d is string => Boolean(d)),
        ...state.transactions.map((t) => t.date.slice(0, 10)),
        ...state.valuations.map((v) => v.date),
        ...state.investmentTransactions.map((t) => t.date),
    ];
    const earliest = candidates.length ? candidates.reduce((a, b) => (a < b ? a : b)) : to;
    const from = query.from ?? (earliest < to ? earliest : to);
    const dates = periodEnds(from, to, interval).slice(-MAX_POINTS);

    const missingFirst = new Map<string, string>();
    const points: NetWorthPoint[] = dates.map((date) => {
        let assets = 0;
        let liabilities = 0;
        let complete = true;
        for (const account of state.accounts) {
            if (!isOpenOn(account, date, state)) continue;
            const value = accountValueOn(account, date, state, rates);
            const base = value === null ? null : rates.convert(value, account.currency, date);
            if (base === null) {
                complete = false;
                if (!missingFirst.has(account.currency)) missingFirst.set(account.currency, date);
                continue;
            }
            if (account.classification === 'liability') liabilities -= toCents(base);
            else assets += toCents(base);
        }
        return {
            date,
            assets: fromCents(assets),
            liabilities: fromCents(liabilities),
            netWorth: fromCents(assets - liabilities),
            complete,
        };
    });

    return {
        baseCurrency: BASE_CURRENCY,
        interval,
        from,
        to,
        points,
        accounts: state.accounts.map((a) => {
            const value = accountValueOn(a, to, state, rates);
            return {
                id: a.id,
                name: a.name,
                type: a.type,
                classification: a.classification,
                valuationMode: a.valuationMode,
                currency: a.currency,
                value,
                valueBase: value === null ? null : rates.convert(value, a.currency, to),
            };
        }),
        missingRates: [...missingFirst.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([currency, neededOn]) => ({ currency, neededOn })),
    };
}

export function holdingsAsOf(state: FinanceState, date: string = todayIso()): Holding[] {
    const rates = new RateBook(state.fxRates);
    const rows: Holding[] = [];
    for (const [key, pos] of positionsAsOf(state.investmentTransactions, date)) {
        if (pos.quantity === 0 && pos.dividends === 0 && pos.realized === 0) continue;
        const [accountId, securityId] = key.split('|');
        const account = state.accounts.find((a) => a.id === accountId);
        const security = state.securities.find((s) => s.id === securityId);
        if (!account || !security) continue;
        const price = priceOn(securityId, date, state.prices, state.investmentTransactions);
        const marketValue = price ? fromCents(Math.round(pos.quantity * price.price * 100)) : null;
        const cost = fromCents(Math.round(pos.cost * 100));
        rows.push({
            accountId,
            accountName: account.name,
            securityId,
            symbol: security.symbol,
            name: security.name,
            assetType: security.assetType,
            currency: security.currency,
            quantity: pos.quantity,
            cost,
            averageCost: pos.quantity ? pos.cost / pos.quantity : null,
            price: price?.price ?? null,
            priceDate: price?.date ?? null,
            priceSource: price?.source ?? null,
            marketValue,
            marketValueBase: marketValue === null ? null : rates.convert(marketValue, security.currency, date),
            unrealizedGain: marketValue === null ? null : fromCents(toCents(marketValue) - toCents(cost)),
            realizedGain: fromCents(Math.round(pos.realized * 100)),
            dividends: fromCents(Math.round(pos.dividends * 100)),
        });
    }
    return rows.sort((a, b) => a.accountName.localeCompare(b.accountName) || a.symbol.localeCompare(b.symbol));
}
