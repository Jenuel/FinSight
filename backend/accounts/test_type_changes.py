"""An account can't switch between asset and liability once it holds money."""
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from transactions.models import Transaction
from .models import Account


class ClassificationLockTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.client.force_authenticate(user=self.user)

    def patch(self, account, account_type):
        return self.client.patch(reverse('account-detail', args=[account.pk]), {'account_type': account_type}, format='json')

    def test_a_used_checking_account_cannot_become_a_credit_card(self):
        acc = Account.objects.create(user=self.user, name='BDO', account_type='checking')
        Transaction.objects.create(account=acc, transaction_type='income', amount=D('10000.00'))
        Transaction.objects.create(account=acc, transaction_type='expense', amount=D('100.00'))
        r = self.patch(acc, 'credit')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('asset to a liability', str(r.data['account_type']))
        acc.refresh_from_db()
        self.assertEqual(acc.account_type, 'checking')
        # Within the same kind is fine.
        self.assertEqual(self.patch(acc, 'savings').status_code, status.HTTP_200_OK)

    def test_an_opening_balance_alone_also_locks_it(self):
        card = Account.objects.create(user=self.user, name='Card', account_type='credit',
                                      balance=D('-1200.00'), opening_balance=D('-1200.00'))
        self.assertEqual(self.patch(card, 'cash').status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.patch(card, 'loan').status_code, status.HTTP_200_OK)

    def test_an_empty_account_can_still_change(self):
        acc = Account.objects.create(user=self.user, name='New', account_type='checking')
        self.assertEqual(self.patch(acc, 'credit').status_code, status.HTTP_200_OK)
