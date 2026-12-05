"""
Check every stored Account.balance against its transactions.

    python manage.py verify_balances           # report only; exits 1 on drift
    python manage.py verify_balances --fix     # also rewrite drifted balances

Account.balance is derived state: opening_balance plus the signed sum of the
account's transactions. Transaction.save()/delete() keep it in step, but any
path that skips them (raw SQL, a data migration, a restore of a partial
backup) can leave it wrong without anyone noticing. This command is the check
for that, and the only sanctioned way to repair it.
"""
from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction as db_transaction
from django.db.models import Sum, Q, Value
from django.db.models.functions import Coalesce

from accounts.models import Account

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
            return

        for account, stored, expected in drift:
            self.stdout.write(
                f'{account.id}  {account.name} ({account.user}): stored {stored}, '
                f'expected {expected}, off by {stored - expected}'
            )

        if not options['fix']:
            raise CommandError(f'{len(drift)} of {checked} accounts have drifted. Re-run with --fix to repair.')

        with db_transaction.atomic():
            for account, _, _ in drift:
                locked = Account.objects.select_for_update().get(pk=account.pk)
                # Recompute under the lock in case a transaction landed meanwhile.
                _, expected = expected_balances(Account.objects.filter(pk=account.pk))[account.pk]
                locked.balance = expected
                locked.save(update_fields=['balance', 'updated_at'])
        self.stdout.write(self.style.WARNING(f'Repaired {len(drift)} account balance(s).'))
