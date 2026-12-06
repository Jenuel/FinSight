'use client';

import { useCallback } from 'react';
import { useFinance } from './context';
import { subMoney, sumMoney } from './money';
import { dayLabel } from './design';
import { FUND_COLORS } from './types';
import type { Fund, FundAllocation } from './types';

export type { Fund } from './types';

/**
 * Funds: named pockets inside one cash account (design: "Funds" page).
 *
 * Rules (enforced by the server's funds app, and by the offline service in
 * local mode):
 * - A fund belongs to one account. Money in no fund is Unassigned, and
 *   funds plus Unassigned always equal the account balance, so Unassigned is
 *   derived (balance minus the funds), never stored.
 * - No fund, and not Unassigned, can go below zero; overspending is refused.
 * - Moving money between funds is a reallocation, not a transfer: the account
 *   balance stays the same.
 * - Balances only (no targets); income is split by hand each time.
 *
 * Every withdrawal or deposit logged on an account with funds picks a fund
 * (Unassigned if none) on the Funds page, the transaction slip and the quick
 * log alike: the transaction carries `fundId` (or `fundSplit`) and the server
 * books it in the same write as the balance. Edits keep the pockets a row
 * already had; transfers, trade cash legs and reconciliation adjustments use
 * Unassigned.
 *
 * Funds are a FinanceState list (`state.funds`), reloaded with every ledger
 * change. The fund ledger is per account and loaded by the Funds page.
 */

/** The id used for Unassigned wherever a fund id is expected. */
export const UNASSIGNED = 'un';
export const UNASSIGNED_COLOR = '#7A8781';
export const DEFAULT_FUND_COLOR: string = FUND_COLORS.find((c) => c.key === 'pink')!.hex;
/** Fund.NAME_MAX_LENGTH on the server. */
export const FUND_NAME_MAX = 40;

/** The fund id to send to the API: null for Unassigned. */
export function apiFundId(id: string): string | null {
    return id === UNASSIGNED ? null : id;
}

/** Active funds of one account, in the order the Funds page shows them. */
export function activeFunds(all: Fund[], accountId: string): Fund[] {
    return all
        .filter((f) => f.accountId === accountId && f.status === 'active')
        .sort((a, b) => a.sortOrder - b.sortOrder);
}

/** The active funds of an account, from the loaded finance state. */
export function useFunds() {
    const { state } = useFinance();
    const fundsOf = useCallback((accountId: string) => activeFunds(state.funds, accountId), [state.funds]);
    return { fundsOf };
}

/** Money in the account that is in no fund. */
export function unassignedOf(balance: number, funds: Fund[]): number {
    return subMoney(balance, sumMoney(funds.map((f) => f.balance)));
}

/** A fund, or Unassigned dressed as one, for pickers and chips. */
export type Pocket = Pick<Fund, 'id' | 'name' | 'color' | 'balance'>;

/** Unassigned first, then the funds: the order every picker shows. */
export function pocketsOf(balance: number, funds: Fund[]): Pocket[] {
    return [{ id: UNASSIGNED, name: 'Unassigned', color: UNASSIGNED_COLOR, balance: unassignedOf(balance, funds) }, ...funds];
}

/** The id if it names one of these funds, else Unassigned (e.g. after the account changed). */
export function fundIdIn(funds: Fund[], id: string | null | undefined): string {
    return id && funds.some((f) => f.id === id) ? id : UNASSIGNED;
}

/** What a fund (or Unassigned) holds. */
export function pocketBalance(balance: number, funds: Fund[], id: string): number {
    if (id === UNASSIGNED) return unassignedOf(balance, funds);
    return funds.find((f) => f.id === id)?.balance ?? 0;
}

/** The best fixes for an overspend: a donor to move the shortfall from, and a fund that could pay it all. */
export function overspendFixes(pockets: Pocket[], selected: string, amount: number, short: number) {
    const others = pockets.filter((p) => p.id !== selected);
    const donor = others
        .filter((p) => p.balance >= short)
        .sort((a, b) => (a.id === UNASSIGNED ? -1 : b.id === UNASSIGNED ? 1 : b.balance - a.balance))[0];
    const enough = others.filter((p) => p.balance >= amount).sort((a, b) => b.balance - a.balance)[0];
    return { donor, enough };
}

// ---------- the fund passbook ----------

/**
 * One line of the Funds page passbook, built from fund ledger rows. Pockets
 * carry the name and colour the row was written with, so an archived fund
 * still shows as itself.
 */
export type FundEntry =
    | {
        id: string; date: string; description: string; kind: 'out' | 'in'; pocket: Pocket; amount: number; after: number;
        /** Rows that aren't a withdrawal or deposit of their own. */
        tag?: 'opening' | 'correction';
    }
    | { id: string; date: string; description: string; kind: 'move'; from: Pocket; to: Pocket; amount: number; after: number }
    | { id: string; date: string; description: string; kind: 'split'; amount: number; parts: [Pocket, number][] };

function rowPocket(r: FundAllocation): Pocket {
    return r.fundId === null
        ? { id: UNASSIGNED, name: 'Unassigned', color: UNASSIGNED_COLOR, balance: r.balanceAfter }
        : { id: r.fundId, name: r.fundName, color: r.fundColor ?? UNASSIGNED_COLOR, balance: r.balanceAfter };
}

/**
 * Group ledger rows (newest first) into passbook lines: both halves of a move
 * make one line, the parts of a split deposit make one line, and every other
 * row stands alone.
 */
export function fundEntries(rows: FundAllocation[]): FundEntry[] {
    const groups = new Map<string, FundAllocation[]>();
    for (const r of rows) {
        const g = groups.get(r.groupId);
        if (g) g.push(r);
        else groups.set(r.groupId, [r]);
    }
    const out: FundEntry[] = [];
    for (const [groupId, g] of groups) {
        const bySeq = [...g].sort((a, b) => a.seq - b.seq);
        const first = bySeq[0];
        if (g.length === 2 && g.every((r) => r.kind === 'move')) {
            const from = bySeq.find((r) => r.amount < 0) ?? bySeq[0];
            const to = bySeq.find((r) => r.amount > 0) ?? bySeq[1];
            out.push({ id: groupId, date: first.date, description: first.particulars, kind: 'move', from: rowPocket(from), to: rowPocket(to), amount: to.amount, after: to.balanceAfter });
        } else if (g.length > 1 && g.every((r) => r.kind === 'transaction' && r.amount > 0)) {
            out.push({
                id: groupId, date: first.date, description: first.particulars, kind: 'split',
                amount: sumMoney(g.map((r) => r.amount)),
                parts: bySeq.map((r) => [rowPocket(r), r.amount]),
            });
        } else {
            // Newest first, like the rows themselves.
            for (const r of [...bySeq].reverse()) {
                out.push({
                    id: r.id, date: r.date, description: r.particulars,
                    kind: r.amount < 0 ? 'out' : 'in',
                    pocket: rowPocket(r), amount: Math.abs(r.amount), after: r.balanceAfter,
                    tag: r.kind === 'opening' || r.kind === 'correction' ? r.kind : undefined,
                });
            }
        }
    }
    return out;
}

/** "Grocery run, 1 Dec": the last thing that changed a fund, from its ledger rows (newest first). */
export function lastActivity(rows: FundAllocation[], fundId: string): string {
    const r = rows.find((x) => x.fundId === fundId);
    return r ? `${r.particulars}, ${dayLabel(r.date)}` : 'No activity yet';
}
