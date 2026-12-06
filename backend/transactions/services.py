"""
Transfers between a user's own accounts.

A transfer is written as linked rows sharing one `transfer_group` UUID, all in
one atomic block so a half-written transfer can never exist:

  * `out`: an expense row on the sending account
  * `in`:  an income row on the receiving account
  * `fee`: optional expense row on the sending account (real spending)

Between accounts in different currencies the two legs carry their own amounts
(e.g. PHP 5,600 out, USD 100 in), so the rate actually received is stored as
fact rather than recomputed from a typed-in FX rate later.

Paying a credit card is a transfer from a cash account to the card account:
the card's (negative) balance moves toward zero.
"""
import uuid
from decimal import Decimal

from django.db import transaction as db_transaction

from accounts.models import Account
from funds.errors import FundError
from funds.services import FundPlan, ensure_can_spend
from .models import Transaction

TRANSFER_CATEGORY = 'Transfer'
FEE_CATEGORY = 'Fees'


class TransferError(ValueError):
    pass


def create_transfer(
    *,
    from_account,
    to_account,
    amount,
    on_date,
    to_amount=None,
    fee=None,
    description='',
    from_fund=None,
    to_fund=None,
):
    """
    `from_fund` / `to_fund`: the pocket each leg uses on an account with funds
    (None is Unassigned). The outgoing leg is a spend from `from_fund`, the fee
    too; the incoming leg is a deposit to `to_fund`. There is no fund-to-fund
    transfer across accounts: each leg only touches its own account's pockets.
    """
    amount = Decimal(amount)
    fee = Decimal(fee) if fee else Decimal('0')

    if from_account.pk == to_account.pk:
        if from_account.funds_enabled and from_account.funds_eligible:
            # Money between two funds of one account is a move, which leaves
            # the balance alone; a transfer would book an out and an in row.
            raise FundError(
                'transfer_within_account',
                "Both sides are the same account, so this isn't a transfer. "
                'Use Move money between funds instead.',
                account=str(from_account.pk),
            )
        raise TransferError('Choose two different accounts.')
    if from_account.user_id != to_account.user_id:
        raise TransferError('Both accounts must belong to you.')
    if amount <= 0:
        raise TransferError('Amount must be greater than zero.')
    if fee < 0:
        raise TransferError('Fee cannot be negative.')

    same_currency = from_account.currency == to_account.currency
    if to_amount is None or to_amount == '':
        if not same_currency:
            raise TransferError(
                f'{from_account.currency} to {to_account.currency}: enter the amount received '
                f'in {to_account.currency}.'
            )
        to_amount = amount
    to_amount = Decimal(to_amount)
    if to_amount <= 0:
        raise TransferError('Amount received must be greater than zero.')
    if same_currency and to_amount != amount:
        raise TransferError('Both accounts use the same currency, so the amounts must match. Record any fee separately.')

    group = uuid.uuid4()
    label = description or f'{from_account.name} → {to_account.name}'
    common = {
        'transfer_group': group,
        'transaction_date': on_date,
        'description': label,
    }

    with db_transaction.atomic():
        # Check the source pocket covers the amount and the fee together, so
        # the error names the whole shortfall rather than failing on the fee.
        locked = Account.objects.select_for_update().get(pk=from_account.pk)
        ensure_can_spend(locked, from_fund, amount + fee)
        rows = [
            _create(
                FundPlan(pocket=from_fund),
                account=from_account,
                transaction_type='expense',
                amount=amount,
                category=TRANSFER_CATEGORY,
                transfer_role='out',
                **common,
            ),
            _create(
                FundPlan(pocket=to_fund),
                account=to_account,
                transaction_type='income',
                amount=to_amount,
                category=TRANSFER_CATEGORY,
                transfer_role='in',
                **common,
            ),
        ]
        if fee > 0:
            rows.append(
                _create(
                    FundPlan(pocket=from_fund),
                    account=from_account,
                    transaction_type='expense',
                    amount=fee,
                    category=FEE_CATEGORY,
                    transfer_role='fee',
                    **{**common, 'description': f'Fee: {label}'},
                )
            )
    return group, rows


def _create(plan, **fields):
    row = Transaction(**fields)
    row.fund_plan = plan
    row.save()
    return row


def delete_transfer(user, group):
    """Delete every row of a transfer, reversing each balance effect."""
    with db_transaction.atomic():
        rows = list(
            Transaction.objects.select_for_update()
            .filter(transfer_group=group, account__user=user)
            .exclude(transfer_role='trade')
        )
        if not rows:
            return 0
        for row in rows:
            # Undoing a transfer puts each account back as it was; a fund
            # pocket that has since spent the money must not block that.
            # Unassigned covers what the pocket can't (it may go below zero).
            row.allow_unassigned_short = True
            row.delete()
        return len(rows)
