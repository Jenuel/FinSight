"""
A session's opening comes from the ledger, and a period is reconciled at most
once. Either mistake books part of the ledger a second time as an adjustment.
"""
from datetime import date
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from transactions.models import Transaction
from .models import OverlapError, ReconciliationSession


class ReconciliationPeriodTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.client.force_authenticate(user=self.user)
        self.account = Account.objects.create(
            user=self.user, name='BPI', account_type='savings',
            balance=D('10000.00'), opening_balance=D('10000.00'), opened_on=date(2025, 12, 1),
        )

    def spend(self, amount, on):
        Transaction.objects.create(
            account=self.account, transaction_type='expense', amount=D(amount), transaction_date=on,
        )

    def open(self, start, end, **extra):
        return self.client.post(reverse('reconciliation-list'), {
            'account': self.account.id, 'period_start': start, 'period_end': end, **extra,
        }, format='json')

    def close(self, session_id, actual):
        url = reverse('reconciliation-close', kwargs={'pk': session_id})
        return self.client.post(url, {'actual_balance': actual}, format='json')

    def reconcile(self, start, end, actual):
        r = self.open(start, end)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = self.close(r.data['id'], actual)
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        return r.data

    def balance(self):
        self.account.refresh_from_db()
        return self.account.balance

    # -- F-03: the opening is the ledger's ----------------------------------

    def test_a_gap_between_periods_is_not_booked_again(self):
        self.spend('800.00', date(2026, 1, 10))
        jan = self.reconcile('2026-01-01', '2026-01-31', '9000.00')
        self.assertEqual(jan['variance'], '-200.00')
        # February and March are never reconciled.
        self.spend('2000.00', date(2026, 2, 14))
        self.spend('300.00', date(2026, 3, 3))
        self.assertEqual(self.balance(), D('6700.00'))

        # The client used to send the January statement as April's opening.
        r = self.open('2026-04-01', '2026-04-30', opening_balance='9000.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data['opening_balance'], '6700.00')
        r = self.close(r.data['id'], '6700.00')
        self.assertEqual((r.data['expected_balance'], r.data['variance']), ('6700.00', '0.00'))
        self.assertEqual(Transaction.objects.filter(is_adjustment=True).count(), 1)
        self.assertEqual(self.balance(), D('6700.00'))

    def test_a_first_period_in_the_past_ignores_later_rows(self):
        self.spend('100.00', date(2026, 1, 10))
        self.spend('400.00', date(2026, 2, 10))  # after the period
        jan = self.reconcile('2026-01-01', '2026-01-31', '9900.00')
        self.assertEqual(
            (jan['opening_balance'], jan['expected_balance'], jan['variance']),
            ('10000.00', '9900.00', '0.00'),
        )
        self.assertEqual(self.balance(), D('9500.00'))

    def test_the_opening_is_read_again_at_close(self):
        r = self.open('2026-02-01', '2026-02-28')
        self.assertEqual(r.data['opening_balance'], '10000.00')
        # A January expense found while the February session is open.
        self.spend('250.00', date(2026, 1, 20))
        r = self.close(r.data['id'], '9750.00')
        self.assertEqual(
            (r.data['opening_balance'], r.data['expected_balance'], r.data['variance']),
            ('9750.00', '9750.00', '0.00'),
        )

    def test_the_next_period_opens_at_the_last_statement(self):
        self.spend('100.00', date(2026, 1, 10))
        self.reconcile('2026-01-01', '2026-01-31', '9850.00')  # books -50
        r = self.open('2026-02-01', '2026-02-28')
        self.assertEqual(r.data['opening_balance'], '9850.00')

    # -- F-04: a period is reconciled once -----------------------------------

    def test_the_same_period_cannot_be_reconciled_twice(self):
        self.reconcile('2026-01-01', '2026-01-31', '9800.00')
        for start, end in [('2026-01-01', '2026-01-31'), ('2026-01-15', '2026-02-15'), ('2025-12-01', '2026-01-01')]:
            r = self.open(start, end)
            self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, (start, end))
            self.assertIn('period_start', r.data)
        # Open-ended, from before the closed period.
        r = self.open('2025-12-15', None)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Transaction.objects.filter(is_adjustment=True).count(), 1)
        self.assertEqual(self.balance(), D('9800.00'))

    def test_adjacent_periods_are_fine(self):
        self.reconcile('2026-01-01', '2026-01-31', '10000.00')
        self.assertEqual(self.open('2026-02-01', '2026-02-28').status_code, status.HTTP_201_CREATED)

    def test_an_open_session_cannot_be_moved_onto_a_closed_period(self):
        self.reconcile('2026-01-01', '2026-01-31', '10000.00')
        session_id = self.open('2026-02-01', '2026-02-28').data['id']
        url = reverse('reconciliation-detail', kwargs={'pk': session_id})
        r = self.client.patch(url, {'period_start': '2026-01-20'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_close_refuses_an_overlap_made_outside_the_api(self):
        self.reconcile('2026-01-01', '2026-01-31', '9800.00')
        session = ReconciliationSession.objects.create(
            account=self.account, period_start=date(2026, 1, 1), period_end=date(2026, 1, 31),
            opening_balance=D('10000.00'),
        )
        with self.assertRaises(OverlapError):
            session.close(D('9800.00'))
        r = self.close(session.id, '9800.00')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Transaction.objects.filter(is_adjustment=True).count(), 1)
        self.assertEqual(self.balance(), D('9800.00'))
