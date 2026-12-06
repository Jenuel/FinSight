import { sumMoney } from './money';
import type { ReconciliationSession, Transaction } from './types';

/**
 * Reconciliation period rules shared by the reconcile page and local mode.
 * They mirror the server's (backend/reconciliation/models.py), so the page's
 * preview matches what a close books in either mode.
 */

/**
 * The account's ledger balance at the end of the day before `day`: its
 * balance less every row dated `day` or later. Every row counts, adjustments
 * and backdated rows included. This is a session's opening balance; the
 * server computes it the same way and ignores any opening a client sends.
 */
export function ledgerBalanceBefore(balance: number, transactions: Transaction[], accountId: string, day: string): number {
    return sumMoney([
        balance,
        ...transactions
            .filter((t) => t.accountId === accountId && t.date.slice(0, 10) >= day)
            .map((t) => (t.type === 'income' ? -t.amount : t.amount)),
    ]);
}

/** The account's closed sessions, latest period first. */
export function closedSessions(reconciliations: ReconciliationSession[], accountId: string): ReconciliationSession[] {
    return reconciliations
        .filter((r) => r.accountId === accountId && r.status === 'closed')
        .sort((a, b) => ((a.periodEnd ?? '') < (b.periodEnd ?? '') ? 1 : -1));
}

/**
 * A closed session of the account that shares a day with start..end (an
 * open-ended period runs on indefinitely). Reconciling a day twice would book
 * its variance twice, so such a period is refused.
 */
export function closedOverlap(
    reconciliations: ReconciliationSession[],
    accountId: string,
    start: string,
    end: string | null,
): ReconciliationSession | undefined {
    return closedSessions(reconciliations, accountId).find(
        (r) => r.periodEnd !== null && r.periodEnd >= start && (end === null || r.periodStart <= end),
    );
}

/** The refusal for a period that overlaps `done`, worded as the server's. */
export function overlapMessage(accountName: string, done: ReconciliationSession): string {
    return `${accountName} is already reconciled from ${done.periodStart} to ${done.periodEnd}. Start the new period after ${done.periodEnd}.`;
}

/** The calendar day after a YYYY-MM-DD date. */
export function dayAfter(iso: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
}

/**
 * The closed session of the account whose period covers `day`, if any. Money
 * in a closed period can't be added, changed or deleted until that session is
 * reopened (the server's ClosedPeriodError).
 */
export function closedSessionCovering(
    reconciliations: ReconciliationSession[],
    accountId: string,
    day: string,
): ReconciliationSession | undefined {
    const d = day.slice(0, 10);
    return reconciliations.find(
        (r) => r.accountId === accountId && r.status === 'closed' && r.periodEnd !== null && r.periodStart <= d && d <= r.periodEnd,
    );
}

/** The refusal for a write inside a closed period, worded as the server's. */
export function closedPeriodMessage(accountName: string, session: ReconciliationSession): string {
    return `${accountName} is reconciled from ${session.periodStart} to ${session.periodEnd}. Reopen that reconciliation to change entries in it.`;
}

/**
 * The account's latest closed session: the only one that can be reopened, and
 * only while the account has no open session.
 */
export function reopenable(reconciliations: ReconciliationSession[], accountId: string): ReconciliationSession | undefined {
    if (reconciliations.some((r) => r.accountId === accountId && r.status === 'open')) return undefined;
    return closedSessions(reconciliations, accountId)[0];
}
