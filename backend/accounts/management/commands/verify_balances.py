"""
Check every stored Account.balance against its transactions, and every
account's funds against its balance.

    python manage.py verify_balances           # report only; exits 1 on any problem
    python manage.py verify_balances --fix     # also rewrite drifted balances

Account.balance is derived state: opening_balance plus the signed sum of the
account's transactions. Transaction.save()/delete() keep it in step, but any
path that skips them (raw SQL, a data migration, a restore of a partial
backup) can leave it wrong without anyone noticing. This command is the check
for that, and the only sanctioned way to repair it.

For accounts that use funds it also checks the fund invariants
(funds.integrity.account_problems with the history checks): each fund equals
its allocations, nothing is negative, Unassigned's rows add up, moves net to
zero, transactions are fully allocated. Fund problems are reported, never
auto-fixed: the person decides which pocket the money belongs in. Run it
after a deploy that touches money, and on a schedule.
"""
from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction as db_transaction
from django.db.models import Sum, Q, Value
from django.db.models.functions import Coalesce

from accounts.models import Account
from funds.integrity import account_problems
from funds.services import resync_unassigned_history

ZERO = Decimal('0.00')


def expected_balances(accounts):
    """{account_id: opening_balance + income - expense} for ledger-mode accounts."""
    annotated = accounts.annotate(
        income=Coalesce(Sum('transactions__amount', filter=Q(transactions__transaction_type='income')), Value(ZERO)),
        expense=Coalesce(Sum('transactions__amount', filter=Q(transactions__transaction_type='expense')), Value(ZERO)),
    )
    return {a.id: (a, a.opening_balance + a.income - a.expense) for a in annotated}


def find_drift(accounts=None):
    """[(account, stored, expected)] for every account whose balance is off."""
    accounts = accounts if accounts is not None else Account.objects.all()
    drift = []
    for account, expected in expected_balances(accounts).values():
        if account.balance != expected:
            drift.append((account, account.balance, expected))
    return drift


class Command(BaseCommand):
    help = 'Check that each account balance equals opening balance + its transactions; --fix repairs drift.'

    def add_arguments(self, parser):
        parser.add_argument('--fix', action='store_true', help='Rewrite drifted balances to the expected value.')
        parser.add_argument('--user', help='Only check accounts of this username.')

    def handle(self, *args, **options):
        accounts = Account.objects.all()
        if options['user']:
            accounts = accounts.filter(user__username=options['user'])

        drift = find_drift(accounts)
        checked = accounts.count()

        if not drift:
            self.stdout.write(self.style.SUCCESS(f'All {checked} account balances match their transactions.'))
        else:
            for account, stored, expected in drift:
                self.stdout.write(
                    f'{account.id}  {account.name} ({account.user}): stored {stored}, '
                    f'expected {expected}, off by {stored - expected}'
                )
            if not options['fix']:
                self.report_funds(accounts)
                raise CommandError(f'{len(drift)} of {checked} accounts have drifted. Re-run with --fix to repair.')

            with db_transaction.atomic():
                for account, _, _ in drift:
                    locked = Account.objects.select_for_update().get(pk=account.pk)
                    # Recompute under the lock in case a transaction landed meanwhile.
                    _, expected = expected_balances(Account.objects.filter(pk=account.pk))[account.pk]
                    locked.balance = expected
                    locked.save(update_fields=['balance', 'updated_at'])
                    # The repair changes Unassigned; keep its history adding up.
                    resync_unassigned_history(locked, 'Balance repaired by verify_balances')
            self.stdout.write(self.style.WARNING(f'Repaired {len(drift)} account balance(s).'))

        broken = self.report_funds(accounts)
        if broken:
            raise CommandError(
                f'{broken} account(s) have fund problems. They are not repaired automatically: '
                'move money between funds, or fix the data, then run this again.'
            )

    def report_funds(self, accounts):
        """Print each fund problem; return how many accounts have one."""
        with_funds = accounts.filter(funds_enabled=True, account_type__in=Account.FUND_TYPES)
        broken = 0
        for account in with_funds:
            # Unassigned below zero isn't a fault: recording a fact (an
            # adjustment, a trade's cash leg) may leave it short, and the
            # Funds page asks the person to move money back.
            problems = account_problems(account, unassigned_floor=None, full=True)
            if not problems:
                continue
            broken += 1
            for problem in problems:
                details = ', '.join(f'{k} {v}' for k, v in problem.items() if k != 'check')
                self.stdout.write(f'{account.id}  {account.name} ({account.user}): funds {problem["check"]}: {details}')
        if not broken:
            self.stdout.write(self.style.SUCCESS(f'Funds add up on all {with_funds.count()} account(s) that use them.'))
        return broken
