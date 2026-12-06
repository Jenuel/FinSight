import {
    Account,
    FinanceState,
    Fund,
    FundAllocation,
    FundChoice,
    FundInput,
    FundMoveInput,
    FUND_ACCOUNT_TYPES,
    FUND_COLORS,
    Transaction,
} from '../types';
import { formatMoney, fromCents, toCents, todayIso } from '../money';

/**
 * Funds for local mode (browser storage and the guest demo): the same rules
 * as the server's funds app (backend/funds/services.py), so the app behaves
 * the same offline.
 *
 * Every change to a pocket is an append-only allocation row; a fund's
 * balance is the sum of its rows, and Unassigned is always the account
 * balance minus its funds. A write stages its rows in a Book, refuses if any
 * pocket would go below zero, and only then touches the store. The caller
 * saves the store afterwards, so a refused write leaves nothing behind.
 *
 * Transactions reach this module through syncTransaction(), which every
 * local balance change calls right after moving the balance, as
 * Transaction.save()/delete() do on the server.
 */

/** An allocation as stored: `reverses` marks the earlier row a correction cancels. */
export type StoredAllocation = Omit<FundAllocation, 'fundName' | 'fundColor'> & { reverses: string | null };

export type FundStore = FinanceState & { fundAllocations: StoredAllocation[] };

const NAME_MAX = 40;
const UNASSIGNED_NAME = 'Unassigned';

function newId(prefix: string) {
    return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

/** A transaction's effect on its account balance, in signed cents. */
export function txSigned(t: Pick<Transaction, 'type' | 'amount'>): number {
    return (t.type === 'income' ? 1 : -1) * toCents(t.amount);
}

function fundsEnabled(store: FundStore, account: Account): boolean {
    return FUND_ACCOUNT_TYPES.includes(account.type)
        && (store.funds.some((f) => f.accountId === account.id) || store.fundAllocations.some((r) => r.accountId === account.id));
}

function requireEligible(account: Account) {
    if (!FUND_ACCOUNT_TYPES.includes(account.type)) {
        throw new Error('Funds work on savings, checking, e-wallet and cash accounts.');
    }
}

/** Stages one write's rows on one account. Amounts are in cents. */
class Book {
    readonly rows: StoredAllocation[] = [];
    groupId = newId('fg');
    private seq: number;
    private fundCents: Map<string, number>;
    private unassignedCents: number;
    private readonly unassignedStart: number;
    private touched = new Set<string>();
    /** Pocket balances before the current group, for the "only has" message. */
    private before = new Map<string | null, number>();

    constructor(
        private store: FundStore,
        readonly account: Account,
        balanceCents = toCents(account.balance),
        /** A write that records a fact: Unassigned has no floor (see syncTransaction). */
        private readonly unassignedMayGoShort = false,
    ) {
        const funds = store.funds.filter((f) => f.accountId === account.id);
        this.fundCents = new Map(funds.map((f) => [f.id, toCents(f.balance)]));
        this.unassignedCents = balanceCents - funds.reduce((s, f) => s + toCents(f.balance), 0);
        this.unassignedStart = this.unassignedCents;
        this.snapshot();
        this.seq = store.fundAllocations.filter((r) => r.accountId === account.id).reduce((m, r) => Math.max(m, r.seq), 0);
    }

    get unassigned() {
        return this.unassignedCents;
    }

    fund(id: string): Fund | undefined {
        return this.store.funds.find((f) => f.id === id && f.accountId === this.account.id);
    }

    name(id: string | null) {
        return id === null ? UNASSIGNED_NAME : this.fund(id)?.name ?? 'That fund';
    }

    balanceOf(id: string | null) {
        return id === null ? this.unassignedCents : this.fundCents.get(id) ?? 0;
    }

    /** A pocket money can go to or come from: Unassigned (null) or an active fund of this account. */
    checkPocket(id: string | null): string | null {
        if (id === null) return null;
        const fund = this.fund(id);
        if (!fund) throw new Error(`That fund isn't part of ${this.account.name}.`);
        if (fund.status !== 'active') throw new Error('This fund is archived.');
        return id;
    }

    addFund(fund: Fund) {
        this.fundCents.set(fund.id, 0);
    }

    newGroup() {
        this.groupId = newId('fg');
        this.snapshot();
    }

    private snapshot() {
        this.before = new Map<string | null, number>([[null, this.unassignedCents], ...this.fundCents]);
    }

    /** Unassigned's first row: the balance when funds started on the account. */
    postOpening() {
        if (!this.unassignedCents) return;
        this.push({ fundId: null, cents: this.unassignedCents, kind: 'opening', note: 'Balance when funds started' });
    }

    post(fundId: string | null, cents: number, kind: StoredAllocation['kind'], opts: { transactionId?: string | null; reverses?: string; note: string; date?: string }) {
        if (fundId === null) this.unassignedCents += cents;
        else {
            this.fundCents.set(fundId, (this.fundCents.get(fundId) ?? 0) + cents);
            this.touched.add(fundId);
        }
        this.push({ fundId, cents, kind, ...opts });
    }

    private push(r: { fundId: string | null; cents: number; kind: StoredAllocation['kind']; transactionId?: string | null; reverses?: string; note: string; date?: string }) {
        this.rows.push({
            id: newId('fa'),
            accountId: this.account.id,
            fundId: r.fundId,
            amount: fromCents(r.cents),
            balanceAfter: fromCents(this.balanceOf(r.fundId)),
            kind: r.kind,
            transactionId: r.transactionId ?? null,
            reverses: r.reverses ?? null,
            groupId: this.groupId,
            seq: ++this.seq,
            date: (r.date ?? todayIso()).slice(0, 10),
            particulars: r.note,
        });
    }

    /**
     * A fund never goes below zero. Unassigned doesn't either, but if it
     * already was (a balance changed outside the fund code, or a write that
     * records a fact took it there), a write only has to not make it worse.
     * A write that records a fact may take it anywhere.
     */
    private floor(id: string | null) {
        if (id !== null) return 0;
        return this.unassignedMayGoShort ? -Infinity : Math.min(0, this.unassignedStart);
    }

    /** Refuse the write if a pocket ends below its floor (the preferred pockets are named first). */
    ensureNoneShort(prefer: (string | null)[] = []) {
        const pockets: (string | null)[] = [...prefer, ...this.touched, null];
        const short = pockets.find((id) => this.balanceOf(id) < this.floor(id));
        if (short === undefined) return;
        // Worded as the server words fund_insufficient.
        const money = (c: number) => formatMoney(fromCents(c), this.account.currency);
        const has = this.before.get(short) ?? 0;
        throw new Error(
            `${this.name(short)} only has ${money(has)}. This is ${money(this.floor(short) - this.balanceOf(short))} more than `
            + `${short === null ? 'it holds' : 'the fund holds'}, and a fund can't go below zero.`,
        );
    }

    commit() {
        this.store.fundAllocations.push(...this.rows);
        this.store.funds = this.store.funds.map((f) => (this.fundCents.has(f.id) && f.accountId === this.account.id
            ? { ...f, balance: fromCents(this.fundCents.get(f.id)!), hasHistory: f.hasHistory || this.rows.some((r) => r.fundId === f.id) }
            : f));
    }
}

function liveRows(store: FundStore, transactionId: string, accountId: string) {
    const reversed = new Set(store.fundAllocations.map((r) => r.reverses).filter(Boolean));
    return store.fundAllocations
        .filter((r) => r.transactionId === transactionId && r.accountId === accountId && r.kind === 'transaction' && !reversed.has(r.id))
        .sort((a, b) => a.seq - b.seq);
}

type Desired = [string | null, number][];

function splitRows(book: Book, parts: { fundId: string; cents: number }[], added: number): Desired {
    const rows: Desired = [];
    const seen = new Set<string>();
    let total = 0;
    for (const p of parts) {
        const id = book.checkPocket(p.fundId);
        if (id === null) throw new Error('List funds only; whatever is left goes to Unassigned.');
        if (seen.has(id)) throw new Error('Each fund can appear only once in a split.');
        if (p.cents < 0) throw new Error("Split amounts can't be negative.");
        seen.add(id);
        total += p.cents;
        if (p.cents) rows.push([id, p.cents]);
    }
    if (total > added) {
        const cur = book.account.currency;
        throw new Error(`The split adds up to ${formatMoney(fromCents(total), cur)}, which is ${formatMoney(fromCents(total - added), cur)} more than the deposit.`);
    }
    if (added - total) rows.push([null, added - total]);
    return rows;
}

function desiredRows(book: Book, live: StoredAllocation[], plan: FundChoice | undefined, added: number): Desired {
    if (!added) return [];
    if (plan?.fundSplit) {
        if (added < 0) throw new Error('A withdrawal comes from one fund. Pick which fund pays.');
        return splitRows(book, plan.fundSplit.map((p) => ({ fundId: p.fundId, cents: toCents(p.amount) })), added);
    }
    if (plan && plan.fundId !== undefined) return [[book.checkPocket(plan.fundId), added]];
    // No pocket chosen: keep the ones the transaction already used (Unassigned for a new one).
    const usable = (id: string | null) => (id === null || book.fund(id)?.status === 'active' ? id : null);
    if (live.length === 0) return [[null, added]];
    if (live.length === 1) return [[usable(live[0].fundId), added]];
    if (added < 0) throw new Error('This deposit was split across funds. Pick one fund for the withdrawal.');
    const parts = live.filter((r) => r.fundId !== null && usable(r.fundId) !== null).map((r) => ({ fundId: r.fundId!, cents: toCents(r.amount) }));
    return splitRows(book, parts, added);
}

/**
 * Bring a transaction's fund rows on one account in line with the balance
 * change just made (backend: funds.services.sync_transaction). `removed` and
 * `added` are the signed cents the write took off and put on this account;
 * the account balance already includes them. Throws (writing nothing) when a
 * pocket would go below zero.
 *
 * allowShort: the write records something that already happened (a
 * reconciliation adjustment, a trade's cash leg, undoing a trade or a
 * transfer), so it is never refused for funds. Unassigned may go below zero,
 * and a fund asked to give back more than it holds gives what it has while
 * Unassigned covers the rest. Funds themselves still never go below zero.
 */
export function syncTransaction(
    store: FundStore,
    txn: Transaction,
    accountId: string,
    removed: number,
    added: number,
    plan?: FundChoice,
    deleting = false,
    allowShort = false,
) {
    const account = store.accounts.find((a) => a.id === accountId);
    if (!account) return;
    if (!fundsEnabled(store, account)) {
        if (added && (plan?.fundId || plan?.fundSplit?.length)) {
            requireEligible(account);
            throw new Error(`That fund isn't part of ${account.name}.`);
        }
        return;
    }

    const book = new Book(store, account, toCents(account.balance) - added + removed, allowShort);
    const live = removed ? liveRows(store, txn.id, account.id) : [];
    const toUnassigned = !plan || (!plan.fundId && !plan.fundSplit);
    // A row from before funds started, edited without changing its money: it keeps no fund.
    if (!live.length && added === removed && toUnassigned) return;

    const desired = desiredRows(book, live, plan, added);
    const liveTotal = live.reduce((s, r) => s + toCents(r.amount), 0);
    const same = live.length === desired.length && live.every((r, i) => r.fundId === desired[i][0] && toCents(r.amount) === desired[i][1]);
    if (same && liveTotal === removed) return;

    const label = (txn.description || '').trim() || txn.category || 'Transaction';
    if (live.length || liveTotal !== removed) {
        const verb = deleting ? 'Deleted' : 'Edited';
        const link = deleting ? null : txn.id;
        for (const row of live) {
            // An archived fund holds zero and takes no money: its share goes back to Unassigned.
            const target = row.fundId !== null && book.fund(row.fundId)?.status !== 'active' ? null : row.fundId;
            const cents = toCents(row.amount);
            const held = book.balanceOf(target);
            if (allowShort && target !== null && held < cents) {
                // Undoing a deposit the fund has since spent: the fund gives back
                // what it holds and Unassigned covers the rest.
                const rest = cents - Math.max(held, 0);
                if (held > 0) book.post(target, -held, 'correction', { transactionId: link, reverses: row.id, note: `${verb}: ${label}` });
                book.post(null, -rest, 'correction', {
                    transactionId: link,
                    reverses: held > 0 ? undefined : row.id,
                    note: `${verb}: ${label} (more than ${book.name(target)} held)`,
                });
                continue;
            }
            book.post(target, -cents, 'correction', { transactionId: link, reverses: row.id, note: `${verb}: ${label}` });
        }
        const untracked = liveTotal - removed;
        if (untracked) book.post(null, untracked, 'correction', { transactionId: link, note: `${verb}: ${label} (from before funds)` });
    }

    book.newGroup();
    for (const [fundId, cents] of desired) {
        book.post(fundId, cents, 'transaction', { transactionId: txn.id, note: label, date: txn.date });
    }
    book.ensureNoneShort(desired.map(([id]) => id));
    book.commit();
}

/** A deleted transaction's rows stay as history, unlinked (on_delete=SET_NULL). */
export function unlinkTransaction(store: FundStore, transactionId: string) {
    for (const r of store.fundAllocations) if (r.transactionId === transactionId) r.transactionId = null;
}

export function createFund(store: FundStore, input: FundInput): Fund {
    const account = store.accounts.find((a) => a.id === input.accountId);
    if (!account) throw new Error('Account not found');
    requireEligible(account);
    const name = input.name.trim();
    if (!name) throw new Error('Give the fund a name.');
    if (name.length > NAME_MAX) throw new Error(`Keep the name to ${NAME_MAX} characters or fewer.`);
    if (!FUND_COLORS.some((c) => c.hex.toLowerCase() === input.color.toLowerCase())) throw new Error('Pick one of the fund colours.');
    const taken = name.toLowerCase() === UNASSIGNED_NAME.toLowerCase()
        || store.funds.some((f) => f.accountId === account.id && f.status === 'active' && f.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new Error(`There is already a fund called ${name}.`);
    const amount = toCents(input.startingAmount);
    if (amount < 0) throw new Error("The starting amount can't be negative.");

    const book = new Book(store, account);
    if (!fundsEnabled(store, account)) {
        if (book.unassigned < 0) throw new Error(`${account.name}'s balance is below zero, so there is nothing to split into funds yet.`);
        book.postOpening();
    }
    if (amount > book.unassigned) throw new Error(`Unassigned only has ${formatMoney(fromCents(book.unassigned), account.currency)}.`);

    const mine = store.funds.filter((f) => f.accountId === account.id);
    const fund: Fund = {
        id: newId('fund'),
        accountId: account.id,
        name,
        color: input.color,
        balance: 0,
        status: 'active',
        sortOrder: mine.length ? Math.max(...mine.map((f) => f.sortOrder)) + 1 : 0,
        hasHistory: false,
    };
    store.funds = [...store.funds, fund];
    book.addFund(fund);
    if (amount) {
        book.newGroup();
        book.post(null, -amount, 'move', { note: `Started ${name}` });
        book.post(fund.id, amount, 'move', { note: `Started ${name}` });
    }
    book.commit();
    return store.funds.find((f) => f.id === fund.id)!;
}

export function moveFunds(store: FundStore, input: FundMoveInput) {
    const account = store.accounts.find((a) => a.id === input.accountId);
    if (!account) throw new Error('Account not found');
    requireEligible(account);
    const amount = toCents(input.amount);
    if (!(amount > 0)) throw new Error('Enter an amount above zero.');
    const book = new Book(store, account);
    const from = book.checkPocket(input.fromFundId);
    const to = book.checkPocket(input.toFundId);
    if (from === to) throw new Error('Pick two different funds.');
    const note = input.note?.trim() || `${book.name(from)} → ${book.name(to)}`;
    book.post(from, -amount, 'move', { note });
    book.post(to, amount, 'move', { note });
    book.ensureNoneShort([from]);
    book.commit();
}

/** An account's fund ledger, newest first, shaped as GET /api/fund-allocations/?account= returns it. */
export function fundLedger(store: FundStore, accountId: string): FundAllocation[] {
    const txns = new Map(store.transactions.map((t) => [t.id, t]));
    const funds = new Map(store.funds.map((f) => [f.id, f]));
    return store.fundAllocations
        .filter((r) => r.accountId === accountId)
        .sort((a, b) => b.seq - a.seq)
        .map(({ reverses: _reverses, ...r }) => {
            void _reverses;
            const fund = r.fundId === null ? undefined : funds.get(r.fundId);
            // A transaction row shows the live description and date while the transaction exists.
            const t = r.kind === 'transaction' && r.transactionId ? txns.get(r.transactionId) : undefined;
            return {
                ...r,
                fundName: fund?.name ?? UNASSIGNED_NAME,
                fundColor: fund?.color ?? null,
                date: t ? t.date.slice(0, 10) : r.date,
                particulars: t ? (t.description || '').trim() || t.category : r.particulars,
            };
        });
}
