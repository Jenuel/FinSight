"""
Every fund write goes through this module.

Each operation runs in one database transaction that locks the account row
(the same lock Transaction.save() takes), stages its allocation rows in a Book,
checks that no pocket goes below zero, then writes the rows and cached fund
balances together and re-checks the invariants before commit. Unassigned is
never stored: it is account balance - sum(fund balances), computed under the
lock.

Transactions reach this module through Transaction.save()/delete(), which call
sync_transaction() inside their own atomic block after moving the balance. So
every path that changes a balance (the transactions API, transfers, trade cash
legs, reconciliation adjustments) is fund-aware without its own fund code. A
caller picks the pocket by attaching a FundPlan as `txn.fund_plan` before
save(); without one, money goes to and comes from Unassigned.
"""
import uuid
from dataclasses import dataclass
from decimal import Decimal

from django.db import IntegrityError, transaction as db_transaction
from django.db.models import Max, Sum
from django.utils import timezone

from accounts.models import Account
from .errors import FundError, FundIntegrityError
from .integrity import account_problems
from .models import Fund, FundAllocation
from .money import format_money, money_str, parse_amount

ZERO = Decimal('0.00')
UNASSIGNED = 'Unassigned'
# Names a fund can't take because the Funds page already uses them.
RESERVED_NAMES = frozenset({'unassigned'})

_NO_POCKET = object()
# Unassigned's floor for a write that records a fact: nothing is below it.
NO_FLOOR = Decimal('-Infinity')


@dataclass(frozen=True)
class FundPlan:
    """
    Which pocket a transaction's money goes to or comes from.

    pocket: a Fund, or None for Unassigned.
    split:  for a deposit only, ((Fund, amount), ...) typed by hand; whatever
            the parts leave of the deposit goes to Unassigned.
    """
    pocket: Fund | None = None
    split: tuple | None = None


# --- helpers -----------------------------------------------------------------

def lock_account(account):
    return Account.objects.select_for_update().get(pk=account.pk)


def require_eligible(account):
    if not account.funds_eligible:
        raise FundError(
            'account_not_eligible',
            'Funds work on savings, checking, e-wallet and cash accounts.',
            account_type=account.account_type,
        )


def clean_name(name):
    name = (name or '').strip() if isinstance(name, str) else ''
    if not name:
        raise FundError('fund_name_invalid', 'Give the fund a name.')
    if len(name) > Fund.NAME_MAX_LENGTH:
        raise FundError('fund_name_invalid', f'Keep the name to {Fund.NAME_MAX_LENGTH} characters or fewer.')
    return name


def ensure_name_free(account, name, exclude_pk=None):
    taken = name.lower() in RESERVED_NAMES
    if not taken:
        clash = Fund.objects.filter(account=account, status='active', name__iexact=name)
        if exclude_pk is not None:
            clash = clash.exclude(pk=exclude_pk)
        taken = clash.exists()
    if taken:
        raise FundError('fund_name_taken', f'There is already a fund called {name}.', name=name)


def ensure_color(color):
    if color not in dict(Fund.COLOR_CHOICES):
        raise FundError(
            'fund_color_invalid',
            'Pick one of the fund colours.',
            choices=[value for value, _ in Fund.COLOR_CHOICES],
        )


def transaction_label(txn):
    return ((txn.description or '').strip() or txn.category or 'Transaction')[:150]


def live_allocations():
    """Allocation rows that currently place a transaction's money: not yet reversed by an edit or delete."""
    return (
        FundAllocation.objects.filter(kind='transaction', reversed_by__isnull=True)
        .select_related('fund')
        .order_by('seq')
    )


def last_seq(account):
    return FundAllocation.objects.filter(account=account).aggregate(last=Max('seq'))['last'] or 0


def unassigned_of(account):
    """Unassigned for an account, from its stored balance. Read-only callers only."""
    return account.balance - sum((f.balance for f in Fund.objects.filter(account=account)), ZERO)


class Book:
    """
    Pocket balances of one locked account during one write.

    Rows are staged in memory by post() and only written by commit(), so a
    write that would leave a pocket negative is refused before anything is
    stored. Unassigned is tracked explicitly here (starting from the derived
    figure) so commit() can confirm the rows explain the account balance.
    """

    def __init__(self, account, *, balance=None, unassigned_may_go_short=False):
        self.account = account
        # True for a write that records something that already happened (see
        # Transaction.allow_unassigned_short): Unassigned has no floor then.
        self.unassigned_may_go_short = unassigned_may_go_short
        # The account balance as these rows see it. Transaction.save() has
        # already moved the stored balance when it calls in, so it passes the
        # balance from before the write.
        self.balance = account.balance if balance is None else balance
        self.funds = {f.pk: f for f in Fund.objects.filter(account=account)}
        self.unassigned = self.balance - sum((f.balance for f in self.funds.values()), ZERO)
        self.unassigned_start = self.unassigned
        self.rows = []
        self.touched = []
        self.group_id = uuid.uuid4()
        # Safe to continue from the last number: every writer holds the account lock.
        self._seq = last_seq(account)

    def add_fund(self, fund):
        self.funds[fund.pk] = fund

    def name(self, fund_id):
        return UNASSIGNED if fund_id is None else self.funds[fund_id].name

    def balance_of(self, fund_id):
        return self.unassigned if fund_id is None else self.funds[fund_id].balance

    def floor(self, fund_id):
        # A fund never goes below zero. Unassigned doesn't either, but if it
        # already was (a balance changed outside this code, or a write that
        # records a fact took it there), a write only has to not make it
        # worse. A write that records a fact may take it anywhere.
        if fund_id is not None:
            return ZERO
        if self.unassigned_may_go_short:
            return NO_FLOOR
        return min(ZERO, self.unassigned_start)

    def snapshot(self):
        return {None: self.unassigned, **{pk: f.balance for pk, f in self.funds.items()}}

    def pocket(self, fund_id):
        return {'fund': None if fund_id is None else str(fund_id), 'name': self.name(fund_id)}

    def new_group(self):
        self.group_id = uuid.uuid4()

    def check_pocket(self, fund, *, allow_archived=False):
        """The id of a fund (None for Unassigned) a plan names, after checking it belongs here."""
        if fund is None:
            return None
        current = self.funds.get(fund.pk)
        if current is None:
            raise FundError(
                'fund_not_in_account', f"That fund isn't part of {self.account.name}.", fund=str(fund.pk),
            )
        if not current.is_active and not allow_archived:
            raise FundError('fund_archived', 'This fund is archived.', fund=str(fund.pk))
        return current.pk

    def post(self, fund_id, amount, kind, *, moves_balance, transaction=None, reverses=None, note=''):
        """Stage one allocation. `moves_balance` is true for rows that go with a change to the account balance."""
        if fund_id is None:
            self.unassigned += amount
            after = self.unassigned
        else:
            fund = self.funds[fund_id]
            fund.balance += amount
            after = fund.balance
            if fund_id not in self.touched:
                self.touched.append(fund_id)
        if moves_balance:
            self.balance += amount
        row = FundAllocation(
            account=self.account,
            fund_id=fund_id,
            amount=amount,
            kind=kind,
            transaction=transaction,
            reverses=reverses,
            group_id=self.group_id,
            seq=self._next_seq(),
            balance_after=after,
            note=note[:200],
        )
        self.rows.append(row)
        return row

    def post_opening(self):
        """Unassigned's first ledger row: the balance when funds started on the account."""
        if self.balance:
            row = FundAllocation(
                account=self.account, fund_id=None, amount=self.balance, kind='opening',
                group_id=self.group_id, seq=self._next_seq(), balance_after=self.unassigned,
                note='Balance when funds started',
            )
            self.rows.append(row)

    def _next_seq(self):
        self._seq += 1
        return self._seq

    def short_pocket(self, prefer=()):
        """The first pocket below its floor (preferred pockets first), or _NO_POCKET."""
        seen = set()
        for fund_id in [*prefer, *self.touched, None]:
            if fund_id in seen:
                continue
            seen.add(fund_id)
            if self.balance_of(fund_id) < self.floor(fund_id):
                return fund_id
        return _NO_POCKET

    def commit(self, *, check=True):
        if self.balance != self.account.balance:
            # The staged rows don't explain the account's balance: a bug in the
            # caller. Never store them.
            raise FundIntegrityError(self.account, [{
                'check': 'rows_explain_balance',
                'expected': money_str(self.account.balance), 'actual': money_str(self.balance),
            }])
        now = timezone.now()
        for fund_id in self.touched:
            # update(), not save(): only the balance changes, so a concurrent
            # rename can't be overwritten with a stale name or vice versa.
            Fund.objects.filter(pk=fund_id).update(balance=self.funds[fund_id].balance, updated_at=now)
        for row in self.rows:
            row.save()
        if check:
            floor = None if self.unassigned_may_go_short else min(ZERO, self.unassigned_start)
            problems = account_problems(self.account, unassigned_floor=floor)
            if problems:
                raise FundIntegrityError(self.account, problems)


def _insufficient(book, before, fund_id, *, start=None, spend=None, adjustment=False, with_fixes=True,
                  undoing=False):
    """
    The error for a pocket that would end below zero, with the numbers and
    quick fixes the slip shows. `before` is the pockets just before the new
    rows (an edit's old rows already reversed, so a re-spent amount counts as
    available); `start` is the pockets before the whole write, reported
    instead when reversing a deposit is itself what takes the pocket below zero.
    `undoing`: the pocket is short because a deposit is being deleted or
    reduced, not because of a new spend, so the message asks for a move in.
    """
    currency = book.account.currency
    have = before[fund_id]
    if start is not None and have < book.floor(fund_id):
        have = start[fund_id]
    shortfall = book.floor(fund_id) - book.balance_of(fund_id)
    if adjustment and fund_id is None:
        return FundError(
            'unassigned_insufficient',
            f'Unassigned only has {format_money(have, currency)}. Move '
            f'{format_money(shortfall, currency)} back to Unassigned from a fund first.',
            unassigned=money_str(have),
            shortfall=money_str(shortfall),
        )
    name = book.name(fund_id)
    if undoing:
        message = f'{name} would go below zero. Move {format_money(shortfall, currency)} into {name} first.'
    else:
        holder = 'the fund' if fund_id is not None else 'Unassigned'
        message = (
            f'{name} only has {format_money(have, currency)}. This is '
            f'{format_money(shortfall, currency)} more than {holder} holds, and '
            f"{'a fund' if fund_id is not None else 'it'} can't go below zero."
        )
    return FundError(
        'fund_insufficient',
        message,
        pocket=book.pocket(fund_id),
        balance=money_str(have),
        shortfall=money_str(shortfall),
        fixes=quick_fixes(book, before, fund_id, shortfall, spend) if with_fixes else [],
    )


def quick_fixes(book, before, fund_id, shortfall, spend=None):
    """
    The blocked slip's two fixes, offered only when they exist:

      * move: bring the shortfall in. From Unassigned if it holds that much,
        else from the other fund with the largest balance that does.
      * spend_from: pay the whole amount from another pocket instead (the
        fund or Unassigned with the largest balance that covers it). Only for
        a spend; it writes nothing, the client switches the slip's pocket.
    """
    currency = book.account.currency
    others = [
        f for f in book.funds.values()
        if f.is_active and f.pk != fund_id
    ]
    fixes = []

    donor = _NO_POCKET
    if fund_id is not None and before[None] >= shortfall:
        donor = None
    else:
        able = [f for f in others if before[f.pk] >= shortfall]
        if able:
            donor = max(able, key=lambda f: (before[f.pk], -f.sort_order)).pk
    if donor is not _NO_POCKET:
        fixes.append({
            'type': 'move',
            'from': book.pocket(donor),
            'to': book.pocket(fund_id),
            'amount': money_str(shortfall),
            'label': f'Move {format_money(shortfall, currency)} in from {book.name(donor)}',
        })

    if spend is not None:
        # (balance, Unassigned first on a tie, then display order)
        candidates = [(before[f.pk], 0, -f.sort_order, f.pk) for f in others if before[f.pk] >= spend]
        if fund_id is not None and before[None] >= spend:
            candidates.append((before[None], 1, 0, None))
        if candidates:
            best = max(candidates, key=lambda c: c[:3])[3]
            fixes.append({
                'type': 'spend_from',
                'pocket': book.pocket(best),
                'label': f'Spend from {book.name(best)} instead',
            })
    return fixes


# --- transactions ------------------------------------------------------------

def sync_transaction(txn, account, *, removed, added, plan=None, deleting=False, allow_short=False):
    """
    Bring a transaction's fund allocations on `account` in line with the write
    Transaction.save()/delete() just made, under that method's account lock.

    removed: the signed amount the write took off this account (the old row's
             effect; 0 for a new row or a row that moved here from another account)
    added:   the signed amount it put on (0 for a delete or a row moving away)

    The transaction's live rows are reversed by correction rows (an archived
    fund's share goes back to Unassigned instead), then the new rows are
    written from `plan` (the FundPlan the caller set as `txn.fund_plan`) or,
    without one, in the same pockets as before (Unassigned for a new row). An
    edit that doesn't change the amount, account or pockets writes nothing.

    allow_short: the write records something that already happened (a
    reconciliation adjustment, a trade's cash leg, undoing a trade or a
    transfer), so it is never refused for funds. Unassigned may go below zero,
    and a fund asked to give back more than it holds gives what it has while
    Unassigned covers the rest. Funds themselves still never go below zero.
    The Funds page shows the shortfall so the person can move money back.
    """
    if not (account.funds_enabled and account.funds_eligible):
        if added and plan is not None and (plan.pocket is not None or plan.split):
            require_eligible(account)
            named = plan.pocket or plan.split[0][0]
            raise FundError(
                'fund_not_in_account', f"That fund isn't part of {account.name}.", fund=str(named.pk),
            )
        return

    book = Book(account, balance=account.balance - added + removed, unassigned_may_go_short=allow_short)
    start = book.snapshot()
    live = []
    if removed:
        live = list(
            FundAllocation.objects.filter(
                transaction_id=txn.pk, account=account, kind='transaction', reversed_by__isnull=True,
            ).order_by('seq')
        )
    to_unassigned = plan is None or (plan.pocket is None and not plan.split)
    if not live and added == removed and to_unassigned:
        # A row from before funds started, edited without changing its money:
        # it keeps no fund, as the migration left it.
        return
    desired = _desired_rows(book, live, plan, added)
    live_total = sum((r.amount for r in live), ZERO)
    if [(r.fund_id, r.amount) for r in live] == desired and live_total == removed:
        return

    label = transaction_label(txn)
    if live or live_total != removed:
        verb = 'Deleted' if deleting else 'Edited'
        link = None if deleting else txn
        for row in live:
            target = row.fund_id
            if target is not None and not book.funds[target].is_active:
                # An archived fund holds zero and takes no money; what would
                # return to it goes back to Unassigned.
                target = None
            held = book.balance_of(target)
            if allow_short and target is not None and held < row.amount:
                # Undoing a deposit the fund has since spent: the fund gives
                # back what it holds and Unassigned covers the rest, so the
                # fund stays at zero or above. One of the two rows reverses
                # the original (a row can be reversed only once).
                rest = row.amount - max(held, ZERO)
                if held > 0:
                    book.post(target, -held, 'correction', moves_balance=True,
                              transaction=link, reverses=row, note=f'{verb}: {label}')
                book.post(None, -rest, 'correction', moves_balance=True, transaction=link,
                          reverses=None if held > 0 else row,
                          note=f'{verb}: {label} (more than {book.name(target)} held)')
                continue
            book.post(target, -row.amount, 'correction', moves_balance=True,
                      transaction=link, reverses=row, note=f'{verb}: {label}')
        # A row from before funds started has no allocations to reverse, so
        # its effect leaves Unassigned directly.
        untracked = live_total - removed
        if untracked:
            book.post(None, untracked, 'correction', moves_balance=True,
                      transaction=link, note=f'{verb}: {label} (from before funds)')

    before = book.snapshot()
    book.new_group()
    for fund_id, amount in desired:
        book.post(fund_id, amount, 'transaction', moves_balance=True, transaction=txn, note=label)

    short = book.short_pocket(prefer=[fund_id for fund_id, _ in desired])
    if short is not _NO_POCKET:
        spend = None
        if len(desired) == 1 and desired[0][1] < 0 and desired[0][0] == short:
            spend = -desired[0][1]
        raise _insufficient(book, before, short, start=start, spend=spend,
                            adjustment=txn.is_adjustment, undoing=spend is None)
    book.commit()


def _desired_rows(book, live, plan, added):
    """[(fund_id or None, signed amount)] for the transaction's new allocation."""
    if not added:
        return []
    if plan is None:
        return _same_pockets(book, live, added)
    if plan.split is not None:
        if added < 0:
            raise FundError('split_invalid', 'A withdrawal comes from one fund. Pick which fund pays.')
        return _split_rows(book, plan.split, added)
    return [(book.check_pocket(plan.pocket), added)]


def _same_pockets(book, live, added):
    """No pocket was sent: keep the pockets the transaction already used (Unassigned for a new one)."""
    def usable(fund_id):
        return fund_id if fund_id is None or book.funds[fund_id].is_active else None

    if not live:
        return [(None, added)]
    if len(live) == 1:
        return [(usable(live[0].fund_id), added)]
    if added < 0:
        raise FundError(
            'split_invalid',
            'This deposit was split across funds. Pick one fund for the withdrawal.',
        )
    parts = [(book.funds[row.fund_id], row.amount) for row in live if usable(row.fund_id) is not None]
    return _split_rows(book, parts, added)


def _split_rows(book, parts, added):
    currency = book.account.currency
    rows, seen, total = [], set(), ZERO
    for fund, raw in parts:
        fund_id = book.check_pocket(fund)
        if fund_id is None:
            raise FundError('split_invalid', 'List funds only; whatever is left goes to Unassigned.')
        if fund_id in seen:
            raise FundError('split_invalid', 'Each fund can appear only once in a split.')
        seen.add(fund_id)
        part = parse_amount(raw, currency, allow_zero=True, field='fund_split')
        total += part
        if part:
            rows.append((fund_id, part))
    if total > added:
        excess = total - added
        raise FundError(
            'split_exceeds_amount',
            f'The split adds up to {format_money(total, currency)}, which is '
            f'{format_money(excess, currency)} more than the deposit.',
            sum=money_str(total),
            excess=money_str(excess),
        )
    rest = added - total
    if rest:
        rows.append((None, rest))
    return rows


def ensure_can_spend(account, pocket, amount):
    """
    Refuse up front when `pocket` can't cover `amount` on a locked account.

    For writes that take several rows from one pocket (a transfer and its fee),
    so the error names the whole shortfall instead of failing on the second row.
    """
    if not (account.funds_enabled and account.funds_eligible):
        if pocket is not None:
            require_eligible(account)
            raise FundError('fund_not_in_account', f"That fund isn't part of {account.name}.", fund=str(pocket.pk))
        return
    book = Book(account)
    fund_id = book.check_pocket(pocket)
    before = book.snapshot()
    book.post(fund_id, -amount, 'transaction', moves_balance=True)  # staged only, never committed
    short = book.short_pocket(prefer=[fund_id])
    if short is not _NO_POCKET:
        raise _insufficient(book, before, short, spend=amount)


def resync_unassigned_history(account, note):
    """
    After verify_balances --fix rewrote a balance, bring Unassigned's history
    in line with it with one correction row, so the rows keep adding up to
    the derived Unassigned. `account` is locked and holds the repaired balance.

    The gap is measured, not taken from the repair: a balance that was
    tampered with and is now restored never reached the history, so it needs
    no row, while a transaction written behind the ledger's back (raw SQL)
    does. Not checked before commit: a repair must land even if it leaves
    Unassigned negative, which the integrity check then reports.
    """
    if not (account.funds_enabled and account.funds_eligible):
        return
    unassigned = unassigned_of(account)
    history = (
        FundAllocation.objects.filter(account=account, fund__isnull=True)
        .aggregate(total=Sum('amount'))['total'] or ZERO
    )
    gap = unassigned - history
    if gap:
        FundAllocation.objects.create(
            account=account, fund=None, amount=gap, kind='correction',
            seq=last_seq(account) + 1, balance_after=unassigned, note=note,
        )


# --- fund operations ---------------------------------------------------------

def create_fund(account, *, name, color='green', starting_amount=ZERO):
    """Start a fund, optionally with money moved in from Unassigned. The first fund enables funds on the account."""
    with db_transaction.atomic():
        account = lock_account(account)
        require_eligible(account)
        name = clean_name(name)
        ensure_color(color)
        ensure_name_free(account, name)
        amount = parse_amount(starting_amount, account.currency, allow_zero=True, field='starting_amount')

        book = Book(account)
        if not account.funds_enabled:
            if book.unassigned < 0:
                raise FundError(
                    'unassigned_insufficient',
                    f"{account.name}'s balance is below zero, so there is nothing to split into funds yet.",
                    unassigned=money_str(book.unassigned),
                )
            account.funds_enabled = True
            account.save(update_fields=['funds_enabled', 'updated_at'])
            # The whole balance starts in Unassigned. Writing it as a row gives
            # the ledger a starting point that Unassigned's history adds up from.
            book.post_opening()

        if amount > book.unassigned:
            raise FundError(
                'unassigned_insufficient',
                f'Unassigned only has {format_money(book.unassigned, account.currency)}.',
                unassigned=money_str(book.unassigned),
            )

        last = Fund.objects.filter(account=account).aggregate(last=Max('sort_order'))['last']
        try:
            with db_transaction.atomic():
                fund = Fund.objects.create(
                    account=account, name=name, color=color,
                    sort_order=0 if last is None else last + 1,
                )
        except IntegrityError:
            # The account lock already serialises creates; the unique index is
            # the backstop.
            raise FundError('fund_name_taken', f'There is already a fund called {name}.', name=name)
        book.add_fund(fund)

        if amount:
            book.new_group()
            note = f'Started {name}'
            book.post(None, -amount, 'move', moves_balance=False, note=note)
            book.post(fund.pk, amount, 'move', moves_balance=False, note=note)
        book.commit()
        return fund


def update_fund(fund, *, name=None, color=None, sort_order=None):
    """Rename, recolour or reorder. Writes no allocations."""
    with db_transaction.atomic():
        lock_account(fund.account)
        fund = Fund.objects.select_related('account').get(pk=fund.pk)
        fields = ['updated_at']
        if name is not None:
            name = clean_name(name)
            if fund.is_active:
                ensure_name_free(fund.account, name, exclude_pk=fund.pk)
            fund.name = name
            fields.append('name')
        if color is not None:
            ensure_color(color)
            fund.color = color
            fields.append('color')
        if sort_order is not None:
            fund.sort_order = sort_order
            fields.append('sort_order')
        # update_fields: never write `balance` from this possibly stale copy.
        fund.save(update_fields=fields)
        return fund


def archive_fund(fund, *, empty_to_unassigned=False):
    """
    Archive a fund. It must hold zero; with `empty_to_unassigned` its whole
    balance is moved to Unassigned first, in the same transaction. Archiving
    an archived fund returns it unchanged, so a retried request is harmless.
    """
    with db_transaction.atomic():
        account = lock_account(fund.account)
        book = Book(account)
        current = book.funds[fund.pk]
        if not current.is_active:
            return current
        if current.balance > 0:
            if not empty_to_unassigned:
                raise FundError(
                    'fund_not_empty',
                    f'Move its {format_money(current.balance, account.currency)} out first.',
                    balance=money_str(current.balance),
                )
            amount = current.balance
            note = f'Emptied {current.name} to archive it'
            book.post(current.pk, -amount, 'move', moves_balance=False, note=note)
            book.post(None, amount, 'move', moves_balance=False, note=note)
        book.commit()
        current.status = 'archived'
        current.archived_at = timezone.now()
        current.save(update_fields=['status', 'archived_at', 'updated_at'])
        return current


def delete_fund(fund):
    """Hard delete, only for a fund that never held money; anything else is archived instead."""
    with db_transaction.atomic():
        lock_account(fund.account)
        if FundAllocation.objects.filter(fund=fund).exists():
            raise FundError('fund_has_history', 'This fund has history, so it can only be archived.')
        fund.delete()


def move_between(account, *, from_fund, to_fund, amount, note=''):
    """
    Reallocate inside one account: minus on one pocket, plus on the other
    (None is Unassigned). The account balance doesn't change and no
    transaction or transfer is created.

    Returns (group_id, [out_row, in_row]).
    """
    with db_transaction.atomic():
        account = lock_account(account)
        require_eligible(account)
        amount = parse_amount(amount, account.currency)
        book = Book(account)
        source = book.check_pocket(from_fund)
        target = book.check_pocket(to_fund)
        if source == target:
            raise FundError('same_pocket', 'Pick two different funds.')

        before = book.snapshot()
        note = (note or '').strip() or f'{book.name(source)} → {book.name(target)}'
        out = book.post(source, -amount, 'move', moves_balance=False, note=note)
        into = book.post(target, amount, 'move', moves_balance=False, note=note)
        short = book.short_pocket(prefer=[source])
        if short is not _NO_POCKET:
            raise _insufficient(book, before, short, with_fixes=False)
        book.commit()
        return book.group_id, [out, into]
