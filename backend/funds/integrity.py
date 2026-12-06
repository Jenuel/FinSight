"""
Fund invariant checks, shared by the check every fund write runs before it
commits (funds.services.Book.commit) and by `manage.py verify_balances`.

Each problem is a dict with a `check` name and JSON-safe values, so it can be
logged as is and printed by the command.
"""
from decimal import Decimal

from django.db.models import Sum

from transactions.models import Transaction
from .models import Fund, FundAllocation
from .money import money_str

ZERO = Decimal('0.00')


def account_problems(account, *, unassigned_floor=ZERO, full=False):
    """
    The fund invariants that fail for `account`, as a list (empty when sound).

    The quick checks run on every fund write: each fund's cached balance equals
    the sum of its allocations, no fund is negative, an archived fund holds
    zero, and Unassigned is not below `unassigned_floor`. The floor is 0,
    except that a write on an account already below 0 (a balance changed
    outside the fund-aware code) only has to not make it worse, so the person
    can still move money back to Unassigned to repair it. None skips the
    check: a write that records a fact (a reconciliation adjustment, a trade's
    cash leg) may leave Unassigned short, and the Funds page shows it.

    `full` adds the history checks the integrity command runs: Unassigned's
    rows add up to the derived Unassigned, every move nets to zero, and every
    fund-linked transaction's live rows add up to its signed amount.
    """
    problems = []
    ledger = dict(
        FundAllocation.objects.filter(account=account, fund__isnull=False)
        .values('fund')
        .annotate(total=Sum('amount'))
        .values_list('fund', 'total')
    )
    funds_total = ZERO
    for fund_id, name, balance, status in Fund.objects.filter(account=account).values_list(
        'id', 'name', 'balance', 'status'
    ):
        funds_total += balance
        expected = ledger.pop(fund_id, ZERO)
        if balance != expected:
            problems.append({
                'check': 'fund_matches_ledger', 'fund': str(fund_id), 'name': name,
                'expected': money_str(expected), 'actual': money_str(balance),
            })
        if balance < 0:
            problems.append({'check': 'fund_not_negative', 'fund': str(fund_id), 'name': name,
                             'actual': money_str(balance)})
        if status == 'archived' and balance != 0:
            problems.append({'check': 'archived_fund_empty', 'fund': str(fund_id), 'name': name,
                             'actual': money_str(balance)})
    # Rows on this account that point at another account's fund.
    for fund_id, total in ledger.items():
        problems.append({'check': 'allocation_account_matches_fund', 'fund': str(fund_id),
                         'actual': money_str(total)})

    unassigned = account.balance - funds_total
    if unassigned_floor is not None and unassigned < unassigned_floor:
        problems.append({
            'check': 'unassigned_not_negative',
            'expected': money_str(unassigned_floor), 'actual': money_str(unassigned),
        })

    if full:
        problems.extend(_history_problems(account, unassigned))
    return problems


def _history_problems(account, unassigned):
    problems = []
    rows = FundAllocation.objects.filter(account=account)

    history = rows.filter(fund__isnull=True).aggregate(total=Sum('amount'))['total'] or ZERO
    if history != unassigned:
        problems.append({
            'check': 'unassigned_matches_ledger',
            'expected': money_str(unassigned), 'actual': money_str(history),
        })

    for group_id, total in (
        rows.filter(kind='move').values('group_id').annotate(total=Sum('amount'))
        .exclude(total=0).values_list('group_id', 'total')
    ):
        problems.append({'check': 'move_is_neutral', 'group_id': str(group_id), 'actual': money_str(total)})

    live = dict(
        rows.filter(kind='transaction', transaction__isnull=False, reversed_by__isnull=True)
        .values('transaction')
        .annotate(total=Sum('amount'))
        .values_list('transaction', 'total')
    )
    if live:
        for txn in Transaction.objects.filter(pk__in=live.keys()).only(
            'id', 'account_id', 'amount', 'transaction_type'
        ):
            total = live[txn.pk]
            expected = txn.signed_amount if txn.account_id == account.pk else ZERO
            if total != expected:
                problems.append({
                    'check': 'transaction_fully_allocated', 'transaction': str(txn.pk),
                    'expected': money_str(expected), 'actual': money_str(total),
                })
    return problems
