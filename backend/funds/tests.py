"""
Funds within an account. Covers the release checklist of the funds spec:
the sum rule after every operation, the no-negative rule and its quick fixes,
moves, edits and deletes of fund-linked transactions, idempotent saves,
ineligible accounts, the migration's starting state and exact money.
"""
import uuid
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth.models import User
from django.core.management import call_command
from django.core.management.base import CommandError
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from transactions.models import Transaction
from .errors import AppendOnlyError
from .integrity import account_problems
from .models import Fund, FundAllocation
from .money import parse_amount, format_money
from .errors import FundError
from .services import FundPlan, create_fund, move_between, unassigned_of


class FundTestCase(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.other = User.objects.create_user(username='o', password='p')
        self.bank = self.account('BPI Savings', 'savings', '184250.00')
        self.client.force_authenticate(user=self.user)

    def account(self, name, account_type='savings', balance='0.00', currency='PHP', user=None):
        return Account.objects.create(
            user=user or self.user, name=name, account_type=account_type, currency=currency,
            balance=D(balance), opening_balance=D(balance),
        )

    # --- API helpers ---------------------------------------------------------

    def new_fund(self, name, amount='0', account=None, **extra):
        r = self.client.post(reverse('fund-list'), {
            'account': str((account or self.bank).pk), 'name': name, 'starting_amount': amount, **extra,
        }, format='json')
        return r

    def fund(self, name, amount='0', account=None, **extra):
        r = self.new_fund(name, amount, account, **extra)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        return Fund.objects.get(pk=r.data['id'])

    def txn(self, kind, amount, account=None, **extra):
        data = {
            'account': str((account or self.bank).pk), 'transaction_type': kind, 'amount': amount,
            'category': 'Food', 'description': 'Grocery run', 'transaction_date': '2026-12-01', **extra,
        }
        return self.client.post(reverse('transaction-list'), data, format='json')

    def spend(self, amount, fund=None, account=None, **extra):
        return self.txn('expense', amount, account, fund=None if fund is None else str(fund.pk), **extra)

    def deposit(self, amount, fund=None, account=None, **extra):
        return self.txn('income', amount, account, fund=None if fund is None else str(fund.pk), **extra)

    def move(self, amount, from_fund=None, to_fund=None, account=None, **extra):
        return self.client.post(reverse('fund-move'), {
            'account': str((account or self.bank).pk),
            'from_fund': None if from_fund is None else str(from_fund.pk),
            'to_fund': None if to_fund is None else str(to_fund.pk),
            'amount': amount, **extra,
        }, format='json')

    # --- state helpers -------------------------------------------------------

    def bal(self, fund):
        fund.refresh_from_db()
        return fund.balance

    def unassigned(self, account=None):
        account = account or self.bank
        account.refresh_from_db()
        return unassigned_of(account)

    def assertBalanced(self, account=None, unassigned_may_be_short=False):
        """
        The sum rule and every other invariant, including the history checks.
        `unassigned_may_be_short` after a write that records a fact, which may
        leave Unassigned below zero.
        """
        account = account or self.bank
        account.refresh_from_db()
        funds = sum((f.balance for f in account.funds.filter(status='active')), D('0'))
        self.assertEqual(funds + unassigned_of(account), account.balance)
        floor = None if unassigned_may_be_short else D('0.00')
        self.assertEqual(account_problems(account, unassigned_floor=floor, full=True), [])

    def assertCode(self, response, code):
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertEqual(response.data['code'], code, response.data)


class CreateFundTests(FundTestCase):
    def test_first_fund_enables_funds_and_writes_the_opening_row(self):
        self.assertFalse(self.bank.funds_enabled)
        spend_money = self.fund('Spend Money', '10000.00', color='blue')
        self.bank.refresh_from_db()
        self.assertTrue(self.bank.funds_enabled)
        self.assertEqual(spend_money.balance, D('10000.00'))
        self.assertEqual(spend_money.color, 'blue')
        self.assertEqual(self.unassigned(), D('174250.00'))

        opening = FundAllocation.objects.get(kind='opening')
        self.assertIsNone(opening.fund)
        self.assertEqual(opening.amount, D('184250.00'))
        self.assertEqual(opening.note, 'Balance when funds started')
        moves = FundAllocation.objects.filter(kind='move').order_by('seq')
        self.assertEqual([(m.fund_id, m.amount, m.balance_after) for m in moves], [
            (None, D('-10000.00'), D('174250.00')),
            (spend_money.pk, D('10000.00'), D('10000.00')),
        ])
        self.assertEqual(len({m.group_id for m in moves}), 1)
        self.assertBalanced()

    def test_starting_amount_cannot_exceed_unassigned(self):
        self.fund('Emergency', '184000.00')
        r = self.new_fund('Travel', '250.01')
        self.assertCode(r, 'unassigned_insufficient')
        self.assertEqual(r.data['unassigned'], '250.00')
        self.assertEqual(r.data['detail'], 'Unassigned only has ₱250.00.')
        self.assertFalse(Fund.objects.filter(name='Travel').exists())

    def test_starting_amount_defaults_to_zero(self):
        r = self.client.post(reverse('fund-list'), {'account': str(self.bank.pk), 'name': 'Gifts'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data['balance'], '0.00')
        self.assertFalse(r.data['has_history'])
        self.assertEqual(FundAllocation.objects.filter(kind='move').count(), 0)

    def test_name_rules(self):
        self.fund('Travel')
        self.assertCode(self.new_fund('  travel '), 'fund_name_taken')
        self.assertCode(self.new_fund('Unassigned'), 'fund_name_taken')
        self.assertCode(self.new_fund('   '), 'fund_name_invalid')
        self.assertCode(self.new_fund('x' * 41), 'fund_name_invalid')
        self.assertEqual(self.fund('  Bills  ').name, 'Bills')
        # Another account may use the same name.
        self.fund('Travel', account=self.account('GCash', 'ewallet'))

    def test_name_is_free_again_after_archive(self):
        travel = self.fund('Travel')
        self.client.post(reverse('fund-archive', args=[travel.pk]), {}, format='json')
        self.fund('Travel')
        self.assertEqual(Fund.objects.filter(name='Travel').count(), 2)

    def test_bad_amounts_are_rejected_not_rounded(self):
        for amount in ('-5', '10.005', 'abc', '1,2345', '0x10'):
            self.assertCode(self.new_fund('Travel', amount), 'amount_invalid')
        self.assertEqual(self.fund('Travel', '1,250.50').balance, D('1250.50'))

    def test_cannot_use_another_users_account(self):
        theirs = self.account('Theirs', user=self.other)
        r = self.new_fund('Travel', account=theirs)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('account', r.data)

    def test_negative_balance_account_cannot_start_funds(self):
        overdrawn = self.account('Wallet', 'cash', '-50.00')
        self.assertCode(self.new_fund('Food', account=overdrawn), 'unassigned_insufficient')
        overdrawn.refresh_from_db()
        self.assertFalse(overdrawn.funds_enabled)


class IneligibleAccountTests(FundTestCase):
    def test_every_fund_operation_is_rejected(self):
        for kind in ('credit', 'loan', 'investment', 'property', 'vehicle', 'other_asset'):
            acc = self.account(f'A {kind}', kind)
            self.assertCode(self.new_fund('Bills', account=acc), 'account_not_eligible')
            self.assertCode(self.move('1.00', account=acc), 'account_not_eligible')

    def test_a_fund_of_another_account_cannot_be_used(self):
        card = self.account('Card', 'credit', '-1000.00')
        travel = self.fund('Travel', '100.00')
        r = self.spend('10.00', fund=travel, account=card)
        self.assertCode(r, 'account_not_eligible')
        wallet = self.account('Wallet', 'cash', '500.00')
        r = self.spend('10.00', fund=travel, account=wallet)
        self.assertCode(r, 'fund_not_in_account')
        wallet.refresh_from_db()
        self.assertEqual(wallet.balance, D('500.00'))

    def test_account_type_and_currency_are_locked_while_funds_are_active(self):
        travel = self.fund('Travel')
        url = reverse('account-detail', args=[self.bank.pk])
        r = self.client.patch(url, {'account_type': 'credit'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('account_type', r.data)
        r = self.client.patch(url, {'currency': 'USD'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('currency', r.data)
        # Moving between eligible types is fine.
        r = self.client.patch(url, {'account_type': 'checking'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.client.post(reverse('fund-archive', args=[travel.pk]), {}, format='json')
        # With its funds archived, a balance still keeps it an asset (F-14).
        r = self.client.patch(url, {'account_type': 'credit'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('liability', str(r.data['account_type']))
        # An empty account whose funds are archived can become any type.
        spare = self.account('Spare', 'savings', '0.00')
        spare_fund = self.fund('Spare fund', account=spare)
        self.client.post(reverse('fund-archive', args=[spare_fund.pk]), {}, format='json')
        r = self.client.patch(reverse('account-detail', args=[spare.pk]), {'account_type': 'credit'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

    def test_ineligible_account_transactions_skip_funds(self):
        card = self.account('Card', 'credit', '-1000.00')
        r = self.spend('500.00', account=card)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data['fund_allocations'], [])
        self.assertFalse(FundAllocation.objects.exists())


class SpendTests(FundTestCase):
    def setUp(self):
        super().setUp()
        self.spend_money = self.fund('Spend Money', '10000.00')
        self.emergency = self.fund('Emergency', '100000.00')
        self.travel = self.fund('Travel', '23500.00')
        self.bills = self.fund('Bills', '20000.00')
        # Unassigned: 184,250 - 153,500 = 30,750

    def test_only_the_picked_fund_goes_down(self):
        r = self.spend('2345.60', fund=self.spend_money)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.bal(self.spend_money), D('7654.40'))
        self.assertEqual(self.bal(self.emergency), D('100000.00'))
        self.assertEqual(self.unassigned(), D('30750.00'))
        self.bank.refresh_from_db()
        self.assertEqual(self.bank.balance, D('181904.40'))
        self.assertEqual(r.data['fund_allocations'], [{
            'fund': str(self.spend_money.pk), 'name': 'Spend Money', 'color': 'green',
            'status': 'active', 'amount': '-2345.60',
        }])
        row = FundAllocation.objects.get(transaction_id=r.data['id'])
        self.assertEqual((row.kind, row.balance_after), ('transaction', D('7654.40')))
        self.assertBalanced()

    def test_no_fund_comes_from_unassigned(self):
        r = self.txn('expense', '750.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.unassigned(), D('30000.00'))
        self.assertEqual(r.data['fund_allocations'][0]['fund'], None)
        self.assertEqual(r.data['fund_allocations'][0]['name'], 'Unassigned')
        self.assertBalanced()

    def test_spend_of_exactly_the_balance_succeeds(self):
        r = self.spend('10000.00', fund=self.spend_money)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.bal(self.spend_money), D('0.00'))
        self.assertEqual(self.spend_money.status, 'active')
        self.assertBalanced()

    def test_spend_of_balance_plus_a_centavo_is_rejected(self):
        r = self.spend('10000.01', fund=self.spend_money)
        self.assertCode(r, 'fund_insufficient')
        self.assertEqual(r.data['shortfall'], '0.01')
        self.assertEqual(r.data['balance'], '10000.00')
        self.assertEqual(r.data['pocket'], {'fund': str(self.spend_money.pk), 'name': 'Spend Money'})
        # Nothing was written: not the transaction, not the balance.
        self.assertFalse(Transaction.objects.exists())
        self.bank.refresh_from_db()
        self.assertEqual(self.bank.balance, D('184250.00'))
        self.assertEqual(self.bal(self.spend_money), D('10000.00'))

    def test_canvas_message_and_quick_fixes(self):
        r = self.spend('12500.00', fund=self.spend_money)
        self.assertCode(r, 'fund_insufficient')
        self.assertEqual(
            r.data['detail'],
            "Spend Money only has ₱10,000.00. This is ₱2,500.00 more than the fund holds, "
            "and a fund can't go below zero.",
        )
        self.assertEqual(r.data['fixes'], [
            {
                'type': 'move',
                'from': {'fund': None, 'name': 'Unassigned'},
                'to': {'fund': str(self.spend_money.pk), 'name': 'Spend Money'},
                'amount': '2500.00',
                'label': 'Move ₱2,500.00 in from Unassigned',
            },
            {
                'type': 'spend_from',
                'pocket': {'fund': str(self.emergency.pk), 'name': 'Emergency'},
                'label': 'Spend from Emergency instead',
            },
        ])

    def test_move_fix_uses_the_largest_fund_when_unassigned_is_short(self):
        move_between(self.bank, from_fund=None, to_fund=self.bills, amount='30000.00')  # Unassigned 750
        r = self.spend('12500.00', fund=self.spend_money)
        move_fix = r.data['fixes'][0]
        self.assertEqual(move_fix['type'], 'move')
        self.assertEqual(move_fix['from']['name'], 'Emergency')

    def test_no_fix_when_nothing_qualifies(self):
        r = self.spend('200000.00', fund=self.spend_money)
        self.assertCode(r, 'fund_insufficient')
        self.assertEqual(r.data['fixes'], [])

    def test_quick_fix_move_then_spend(self):
        r = self.spend('12500.00', fund=self.spend_money)
        fix = r.data['fixes'][0]
        r = self.move(fix['amount'], from_fund=None, to_fund=self.spend_money)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = self.spend('12500.00', fund=self.spend_money)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.bal(self.spend_money), D('0.00'))
        self.assertEqual(self.unassigned(), D('28250.00'))
        self.assertBalanced()

    def test_unassigned_is_blocked_like_any_fund(self):
        r = self.txn('expense', '30750.01')
        self.assertCode(r, 'fund_insufficient')
        self.assertEqual(r.data['pocket'], {'fund': None, 'name': 'Unassigned'})
        self.assertEqual(r.data['shortfall'], '0.01')
        self.assertIn('more than Unassigned holds', r.data['detail'])
        # Move fix from the largest fund; spend from Emergency instead.
        self.assertEqual([f['type'] for f in r.data['fixes']], ['move', 'spend_from'])
        self.assertEqual(r.data['fixes'][0]['from']['name'], 'Emergency')

    def test_archived_fund_cannot_be_picked(self):
        gifts = self.fund('Gifts')
        self.client.post(reverse('fund-archive', args=[gifts.pk]), {}, format='json')
        self.assertCode(self.spend('1.00', fund=gifts), 'fund_archived')
        self.assertCode(self.deposit('1.00', fund=gifts), 'fund_archived')


class DepositTests(FundTestCase):
    def setUp(self):
        super().setUp()
        self.spend_money = self.fund('Spend Money', '10000.00')
        self.emergency = self.fund('Emergency', '100000.00')
        self.travel = self.fund('Travel', '23500.00')
        self.bills = self.fund('Bills', '20000.00')

    def test_deposit_defaults_to_unassigned(self):
        r = self.txn('income', '5000.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.unassigned(), D('35750.00'))
        self.assertBalanced()

    def test_deposit_to_one_fund(self):
        r = self.deposit('5000.00', fund=self.travel)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.bal(self.travel), D('28500.00'))
        self.assertEqual(self.unassigned(), D('30750.00'))
        self.assertBalanced()

    def test_split_by_hand_with_a_rest(self):
        r = self.txn('income', '45000.00', fund_split=[
            {'fund': str(self.spend_money.pk), 'amount': '15000.00'},
            {'fund': str(self.emergency.pk), 'amount': '10000.00'},
            {'fund': str(self.travel.pk), 'amount': '5000.00'},
            {'fund': str(self.bills.pk), 'amount': '0'},
        ])
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.bal(self.spend_money), D('25000.00'))
        self.assertEqual(self.bal(self.emergency), D('110000.00'))
        self.assertEqual(self.bal(self.travel), D('28500.00'))
        self.assertEqual(self.bal(self.bills), D('20000.00'))
        self.assertEqual(self.unassigned(), D('45750.00'))
        rows = FundAllocation.objects.filter(transaction_id=r.data['id'])
        self.assertEqual(rows.count(), 4)  # three funds + the rest; no row for the 0 part
        self.assertEqual(len({row.group_id for row in rows}), 1)
        self.assertEqual(sum(row.amount for row in rows), D('45000.00'))
        self.assertEqual(len(r.data['fund_allocations']), 4)
        self.assertBalanced()

    def test_split_with_all_parts_zero_goes_to_unassigned(self):
        r = self.txn('income', '100.00', fund_split=[{'fund': str(self.travel.pk), 'amount': '0'}])
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        rows = FundAllocation.objects.filter(transaction_id=r.data['id'])
        self.assertEqual([(row.fund_id, row.amount) for row in rows], [(None, D('100.00'))])

    def test_split_exceeding_the_deposit_is_rejected(self):
        r = self.txn('income', '1000.00', fund_split=[
            {'fund': str(self.travel.pk), 'amount': '700.00'},
            {'fund': str(self.bills.pk), 'amount': '500.00'},
        ])
        self.assertCode(r, 'split_exceeds_amount')
        self.assertEqual((r.data['sum'], r.data['excess']), ('1200.00', '200.00'))
        self.assertEqual(r.data['detail'], 'The split adds up to ₱1,200.00, which is ₱200.00 more than the deposit.')
        self.assertFalse(Transaction.objects.exists())

    def test_split_rules(self):
        r = self.txn('expense', '10.00', fund_split=[{'fund': str(self.travel.pk), 'amount': '5'}])
        self.assertCode(r, 'split_invalid')
        r = self.txn('income', '10.00', fund_split=[
            {'fund': str(self.travel.pk), 'amount': '5'}, {'fund': str(self.travel.pk), 'amount': '1'},
        ])
        self.assertCode(r, 'split_invalid')
        r = self.txn('income', '10.00', fund=str(self.travel.pk),
                     fund_split=[{'fund': str(self.travel.pk), 'amount': '5'}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('fund_split', r.data)

    def test_money_is_exact(self):
        wallet = self.account('Wallet', 'cash', '0.00')
        a = self.fund('A', account=wallet)
        b = self.fund('B', account=wallet)
        c = self.fund('C', account=wallet)
        r = self.txn('income', '0.03', account=wallet, fund_split=[
            {'fund': str(f.pk), 'amount': '0.01'} for f in (a, b, c)
        ])
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual([self.bal(f) for f in (a, b, c)], [D('0.01')] * 3)
        self.assertEqual(self.unassigned(wallet), D('0.00'))
        self.assertBalanced(wallet)


class MoveTests(FundTestCase):
    def setUp(self):
        super().setUp()
        self.spend_money = self.fund('Spend Money', '10000.00')
        self.travel = self.fund('Travel', '23500.00')

    def test_move_changes_only_the_split(self):
        before = self.bank.balance
        txns = Transaction.objects.count()
        r = self.move('2500.00', from_fund=self.spend_money, to_fund=self.travel)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.bank.refresh_from_db()
        self.assertEqual(self.bank.balance, before)
        self.assertEqual(Transaction.objects.count(), txns)
        self.assertEqual(self.bal(self.spend_money), D('7500.00'))
        self.assertEqual(self.bal(self.travel), D('26000.00'))
        self.assertEqual([a['amount'] for a in r.data['allocations']], ['-2500.00', '2500.00'])
        self.assertEqual(r.data['allocations'][0]['group_id'], r.data['allocations'][1]['group_id'])
        self.assertBalanced()

    def test_moves_to_and_from_unassigned(self):
        self.move('750.00', from_fund=None, to_fund=self.travel)
        self.assertEqual(self.unassigned(), D('150000.00'))
        self.move('10000.00', from_fund=self.spend_money, to_fund=None)
        self.assertEqual(self.unassigned(), D('160000.00'))
        self.assertEqual(self.bal(self.spend_money), D('0.00'))
        self.assertBalanced()

    def test_move_rules(self):
        self.assertCode(self.move('1.00', self.travel, self.travel), 'same_pocket')
        self.assertCode(self.move('1.00', None, None), 'same_pocket')
        self.assertCode(self.move('0', self.travel, None), 'amount_invalid')
        r = self.move('10000.01', self.spend_money, self.travel)
        self.assertCode(r, 'fund_insufficient')
        self.assertEqual(r.data['shortfall'], '0.01')
        self.assertEqual(r.data['fixes'], [])

    def test_a_fund_of_another_users_account_is_not_found(self):
        theirs = self.account('Theirs', user=self.other, balance='100.00')
        their_fund = create_fund(theirs, name='Secret', starting_amount='50')
        r = self.move('1.00', from_fund=their_fund, to_fund=None)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('from_fund', r.data)


class EditDeleteTests(FundTestCase):
    def setUp(self):
        super().setUp()
        self.spend_money = self.fund('Spend Money', '10000.00')
        self.travel = self.fund('Travel', '20000.00')

    def url(self, pk):
        return reverse('transaction-detail', args=[pk])

    def test_edit_without_a_fund_keeps_the_pocket(self):
        r = self.spend('1000.00', fund=self.spend_money)
        rows_before = FundAllocation.objects.count()
        r2 = self.client.patch(self.url(r.data['id']), {'description': 'Groceries'}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.data)
        self.assertEqual(FundAllocation.objects.count(), rows_before)  # nothing to correct
        r2 = self.client.patch(self.url(r.data['id']), {'amount': '1500.00'}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.data)
        self.assertEqual(self.bal(self.spend_money), D('8500.00'))
        self.assertEqual(r2.data['fund_allocations'][0]['amount'], '-1500.00')
        self.assertBalanced()

    def test_edit_moves_the_spend_to_another_pocket(self):
        r = self.spend('1000.00', fund=self.spend_money)
        r2 = self.client.patch(self.url(r.data['id']), {'fund': str(self.travel.pk)}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.data)
        self.assertEqual(self.bal(self.spend_money), D('10000.00'))
        self.assertEqual(self.bal(self.travel), D('19000.00'))
        r3 = self.client.patch(self.url(r.data['id']), {'fund': None}, format='json')
        self.assertEqual(r3.status_code, status.HTTP_200_OK, r3.data)
        self.assertEqual(self.bal(self.travel), D('20000.00'))
        self.assertEqual(self.unassigned(), D('153250.00'))
        # The history is kept: corrections point at the rows they cancel.
        corrections = FundAllocation.objects.filter(kind='correction')
        self.assertEqual(corrections.count(), 2)
        self.assertTrue(all(c.reverses_id for c in corrections))
        self.assertBalanced()

    def test_edit_counts_the_old_spend_as_available(self):
        r = self.spend('1000.00', fund=self.spend_money)  # Spend Money 9,000
        r2 = self.client.patch(self.url(r.data['id']), {'amount': '10500.00'}, format='json')
        self.assertCode(r2, 'fund_insufficient')
        self.assertEqual((r2.data['balance'], r2.data['shortfall']), ('10000.00', '500.00'))
        r2 = self.client.patch(self.url(r.data['id']), {'amount': '10000.00'}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.data)
        self.assertEqual(self.bal(self.spend_money), D('0.00'))
        self.assertBalanced()

    def test_edit_is_rejected_when_a_pocket_would_go_negative(self):
        r = self.deposit('5000.00', fund=self.travel)
        self.spend('24000.00', fund=self.travel)  # Travel 1000
        r2 = self.client.patch(self.url(r.data['id']), {'amount': '3000.00'}, format='json')
        self.assertCode(r2, 'fund_insufficient')
        self.assertEqual(r2.data['pocket']['name'], 'Travel')
        self.assertEqual((r2.data['balance'], r2.data['shortfall']), ('1000.00', '1000.00'))
        self.assertEqual(Transaction.objects.get(pk=r.data['id']).amount, D('5000.00'))
        self.assertEqual(self.bal(self.travel), D('1000.00'))

    def test_delete_returns_a_spend_to_its_pocket(self):
        r = self.spend('2345.60', fund=self.spend_money)
        r2 = self.client.delete(self.url(r.data['id']))
        self.assertEqual(r2.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.bal(self.spend_money), D('10000.00'))
        self.assertTrue(FundAllocation.objects.filter(kind='transaction', transaction__isnull=True).exists())
        self.assertBalanced()

    def test_delete_of_a_spent_deposit_is_rejected(self):
        r = self.deposit('5000.00', fund=self.travel)
        self.spend('24000.00', fund=self.travel)
        r2 = self.client.delete(self.url(r.data['id']))
        self.assertCode(r2, 'fund_insufficient')
        self.assertEqual((r2.data['balance'], r2.data['shortfall']), ('1000.00', '4000.00'))
        self.assertEqual(r2.data['detail'], 'Travel would go below zero. Move ₱4,000.00 into Travel first.')
        # The one-click move fix, and no "spend from" (nothing is being spent).
        self.assertEqual([f['type'] for f in r2.data['fixes']], ['move'])
        self.assertEqual(r2.data['fixes'][0]['amount'], '4000.00')
        self.assertTrue(Transaction.objects.filter(pk=r.data['id']).exists())

    def test_delete_of_a_spend_from_an_archived_fund_returns_to_unassigned(self):
        r = self.spend('10000.00', fund=self.spend_money)
        self.client.post(reverse('fund-archive', args=[self.spend_money.pk]), {}, format='json')
        self.client.delete(self.url(r.data['id']))
        self.assertEqual(self.bal(self.spend_money), D('0.00'))
        self.assertEqual(self.unassigned(), D('164250.00'))
        self.assertBalanced()

    def test_edit_of_a_split_deposit_keeps_the_parts(self):
        r = self.txn('income', '1000.00', fund_split=[{'fund': str(self.travel.pk), 'amount': '600.00'}])
        r2 = self.client.patch(self.url(r.data['id']), {'amount': '800.00'}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.data)
        self.assertEqual(self.bal(self.travel), D('20600.00'))
        amounts = sorted(a['amount'] for a in r2.data['fund_allocations'])
        self.assertEqual(amounts, ['200.00', '600.00'])
        self.assertCode(self.client.patch(self.url(r.data['id']), {'amount': '500.00'}, format='json'),
                        'split_exceeds_amount')
        self.assertCode(self.client.patch(self.url(r.data['id']), {'transaction_type': 'expense'}, format='json'),
                        'split_invalid')
        self.assertBalanced()

    def test_moving_a_transaction_to_another_account(self):
        wallet = self.account('Wallet', 'cash', '1000.00')
        food = self.fund('Food', '1000.00', account=wallet)
        r = self.spend('500.00', fund=self.spend_money)
        r2 = self.client.patch(self.url(r.data['id']), {'account': str(wallet.pk), 'fund': str(food.pk)}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.data)
        self.assertEqual(self.bal(self.spend_money), D('10000.00'))
        self.assertEqual(self.bal(food), D('500.00'))
        self.assertBalanced()
        self.assertBalanced(wallet)

    def test_transactions_from_before_funds_keep_no_fund(self):
        old = Transaction.objects.create(account=self.account('Wallet', 'cash', '1000.00'),
                                         transaction_type='expense', amount=D('100.00'), category='Food')
        wallet = old.account
        wallet.refresh_from_db()
        self.fund('Food', '400.00', account=wallet)  # Unassigned 500
        self.client.patch(self.url(old.pk), {'description': 'Lunch'}, format='json')
        self.assertFalse(FundAllocation.objects.filter(transaction=old).exists())
        r = self.client.delete(self.url(old.pk))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.unassigned(wallet), D('600.00'))
        self.assertBalanced(wallet)


class LoggingFormTests(FundTestCase):
    """The Fund field on every logging form: slip, Quick log and transfers all reach the same rules."""

    def setUp(self):
        super().setUp()
        self.spend_money = self.fund('Spend Money', '10000.00')
        self.emergency = self.fund('Emergency', '100000.00')
        self.gcash = self.account('GCash', 'ewallet', '0.00')

    def test_same_overspend_is_blocked_identically_from_a_slip_and_a_transfer(self):
        from_slip = self.spend('12500.00', fund=self.spend_money)
        from_transfer = self.client.post(reverse('transfer-list'), {
            'from_account': str(self.bank.pk), 'to_account': str(self.gcash.pk),
            'amount': '12000.00', 'fee': '500.00', 'date': '2026-12-01',
            'from_fund': str(self.spend_money.pk),
        }, format='json')
        self.assertCode(from_slip, 'fund_insufficient')
        self.assertCode(from_transfer, 'fund_insufficient')
        for key in ('detail', 'pocket', 'balance', 'shortfall', 'fixes'):
            self.assertEqual(from_slip.data[key], from_transfer.data[key], key)

    def test_no_fund_field_records_to_unassigned(self):
        r = self.txn('expense', '100.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data['fund_allocations'][0]['fund'], None)
        self.assertEqual(self.unassigned(), D('74150.00'))

    def test_editing_a_500_spend_to_600_needs_only_100_more(self):
        self.move('9400.00', self.spend_money, None)  # Spend Money 600
        r = self.spend('500.00', fund=self.spend_money)  # Spend Money 100
        url = reverse('transaction-detail', args=[r.data['id']])
        r2 = self.client.patch(url, {'amount': '600.00', 'fund': str(self.spend_money.pk)}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.data)
        self.assertEqual(self.bal(self.spend_money), D('0.00'))
        r3 = self.client.patch(url, {'amount': '600.01'}, format='json')
        self.assertCode(r3, 'fund_insufficient')
        self.assertEqual(r3.data['shortfall'], '0.01')

    def test_moving_to_another_account_restores_the_old_fund(self):
        wallet = self.account('Wallet', 'cash', '1000.00')
        self.fund('Food', account=wallet)
        r = self.spend('500.00', fund=self.spend_money)
        r2 = self.client.patch(reverse('transaction-detail', args=[r.data['id']]),
                               {'account': str(wallet.pk)}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.data)
        self.assertEqual(self.bal(self.spend_money), D('10000.00'))
        self.assertEqual(r2.data['fund_allocations'][0]['fund'], None)  # Unassigned on the wallet
        self.assertEqual(self.unassigned(wallet), D('500.00'))
        self.assertBalanced()
        self.assertBalanced(wallet)

    def test_to_fund_must_belong_to_the_destination(self):
        r = self.client.post(reverse('transfer-list'), {
            'from_account': str(self.bank.pk), 'to_account': str(self.gcash.pk),
            'amount': '10.00', 'date': '2026-12-01', 'to_fund': str(self.emergency.pk),
        }, format='json')
        self.assertCode(r, 'fund_not_in_account')
        self.assertFalse(Transaction.objects.exists())

    def test_a_transfer_within_one_account_points_to_a_move(self):
        r = self.client.post(reverse('transfer-list'), {
            'from_account': str(self.bank.pk), 'to_account': str(self.bank.pk),
            'amount': '10.00', 'date': '2026-12-01',
            'from_fund': str(self.spend_money.pk), 'to_fund': str(self.emergency.pk),
        }, format='json')
        self.assertCode(r, 'transfer_within_account')
        self.assertIn('Move money between funds', r.data['detail'])


class ArchiveDeleteFundTests(FundTestCase):
    def setUp(self):
        super().setUp()
        self.travel = self.fund('Travel', '2500.00')

    def test_archive_needs_an_empty_fund(self):
        r = self.client.post(reverse('fund-archive', args=[self.travel.pk]), {}, format='json')
        self.assertCode(r, 'fund_not_empty')
        self.assertEqual(r.data['detail'], 'Move its ₱2,500.00 out first.')

    def test_empty_to_unassigned_and_archive(self):
        url = reverse('fund-archive', args=[self.travel.pk])
        r = self.client.post(url, {'empty_to_unassigned': True}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual((r.data['status'], r.data['balance']), ('archived', '0.00'))
        self.assertIsNotNone(r.data['archived_at'])
        self.assertEqual(self.unassigned(), D('184250.00'))
        # Archiving again is harmless.
        self.assertEqual(self.client.post(url, {}, format='json').status_code, status.HTTP_200_OK)
        self.assertBalanced()

    def test_delete_only_without_history(self):
        r = self.client.delete(reverse('fund-detail', args=[self.travel.pk]))
        self.assertCode(r, 'fund_has_history')
        gifts = self.fund('Gifts')
        r = self.client.delete(reverse('fund-detail', args=[gifts.pk]))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)

    def test_rename_recolour_reorder(self):
        self.fund('Bills')
        url = reverse('fund-detail', args=[self.travel.pk])
        r = self.client.patch(url, {'name': 'Japan trip', 'color': 'gold', 'sort_order': 5}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual((r.data['name'], r.data['color'], r.data['sort_order']), ('Japan trip', 'gold', 5))
        self.assertEqual(r.data['balance'], '2500.00')
        self.assertCode(self.client.patch(url, {'name': 'bills'}, format='json'), 'fund_name_taken')
        r = self.client.patch(url, {'color': 'teal'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_account_with_fund_history_deletes_with_it(self):
        # Funds used, then archived: the account still deletes (ACC-07), and
        # its funds and fund ledger go with it.
        self.spend('100.00', fund=self.travel)
        self.client.post(reverse('fund-archive', args=[self.travel.pk]), {'empty_to_unassigned': True}, format='json')
        other = self.account('GCash', 'ewallet', '50.00')
        self.fund('Food', '20.00', account=other)
        r = self.client.delete(reverse('account-detail', args=[self.bank.pk]))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Account.objects.filter(pk=self.bank.pk).exists())
        self.assertFalse(Fund.objects.filter(account_id=self.bank.pk).exists())
        self.assertFalse(FundAllocation.objects.filter(account_id=self.bank.pk).exists())
        # Another account's funds are untouched.
        self.assertTrue(FundAllocation.objects.filter(account=other).exists())
        self.assertBalanced(other)


class TransferTests(FundTestCase):
    def setUp(self):
        super().setUp()
        self.gcash = self.account('GCash', 'ewallet', '0.00')
        self.travel = self.fund('Travel', '1000.00')
        self.food = self.fund('Food', account=self.gcash)

    def transfer(self, amount, **extra):
        return self.client.post(reverse('transfer-list'), {
            'from_account': str(self.bank.pk), 'to_account': str(self.gcash.pk),
            'amount': amount, 'date': '2026-12-01', **extra,
        }, format='json')

    def test_each_leg_uses_its_own_pocket(self):
        r = self.transfer('900.00', fee='15.00', from_fund=str(self.travel.pk), to_fund=str(self.food.pk))
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.bal(self.travel), D('85.00'))
        self.assertEqual(self.bal(self.food), D('900.00'))
        self.assertBalanced()
        self.assertBalanced(self.gcash)

    def test_amount_and_fee_are_checked_together(self):
        r = self.transfer('990.00', fee='15.00', from_fund=str(self.travel.pk))
        self.assertCode(r, 'fund_insufficient')
        self.assertEqual(r.data['shortfall'], '5.00')
        self.assertFalse(Transaction.objects.exists())

    def test_without_pockets_both_legs_use_unassigned(self):
        r = self.transfer('500.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.unassigned(), D('182750.00'))
        self.assertEqual(self.unassigned(self.gcash), D('500.00'))
        # Deleting the transfer gives each pocket its money back.
        self.client.delete(reverse('transfer-detail', args=[r.data['transfer_group']]))
        self.assertEqual(self.unassigned(), D('183250.00'))
        self.assertEqual(self.unassigned(self.gcash), D('0.00'))
        self.assertBalanced()
        self.assertBalanced(self.gcash)


class RecordedFactTests(FundTestCase):
    """Writes that record what already happened are never refused for funds."""

    def setUp(self):
        super().setUp()
        self.gcash = self.account('GCash', 'ewallet', '0.00')
        self.travel = self.fund('Travel', '1000.00')
        self.food = self.fund('Food', account=self.gcash)

    def test_deleting_a_transfer_whose_deposit_was_spent(self):
        r = self.client.post(reverse('transfer-list'), {
            'from_account': str(self.bank.pk), 'to_account': str(self.gcash.pk), 'amount': '900.00',
            'date': '2026-12-01', 'from_fund': str(self.travel.pk), 'to_fund': str(self.food.pk),
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.spend('600.00', fund=self.food, account=self.gcash).status_code, 201)

        r = self.client.delete(reverse('transfer-detail', args=[r.data['transfer_group']]))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT, getattr(r, 'data', None))
        # Food gives back the 300 it still holds; Unassigned covers the 600
        # it spent, and shows the shortfall.
        self.assertEqual(self.bal(self.food), D('0.00'))
        self.assertEqual(self.unassigned(self.gcash), D('-600.00'))
        self.assertBalanced(self.gcash, unassigned_may_be_short=True)
        self.assertEqual(self.bal(self.travel), D('1000.00'))
        self.assertBalanced()

    def test_a_trade_paid_from_an_account_with_everything_in_funds(self):
        from investments.models import Security

        broker = self.account('Broker', 'investment')
        vt = Security.objects.create(user=self.user, symbol='VT', currency='PHP')
        self.move('183250.00', None, self.travel)  # Unassigned 0
        r = self.client.post(reverse('investment-transaction-list'), {
            'account': str(broker.pk), 'security': str(vt.pk), 'date': '2026-12-01',
            'kind': 'buy', 'quantity': '1', 'price': '500', 'cash_account': str(self.bank.pk),
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.unassigned(), D('-500.00'))
        self.assertBalanced(unassigned_may_be_short=True)
        # Deleting the trade gives it back.
        r = self.client.delete(reverse('investment-transaction-detail', args=[r.data['id']]))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.unassigned(), D('0.00'))
        self.assertBalanced()


class ReconciliationTests(FundTestCase):
    def setUp(self):
        super().setUp()
        self.emergency = self.fund('Emergency', '184000.00')  # Unassigned 250

    def close(self, actual):
        r = self.client.post(reverse('reconciliation-list'), {
            'account': str(self.bank.pk), 'period_start': '2026-11-01', 'period_end': '2026-11-30',
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        return self.client.post(reverse('reconciliation-close', args=[r.data['id']]),
                                {'actual_balance': actual}, format='json')

    def test_adjustment_comes_from_unassigned(self):
        r = self.close('184100.00')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self.unassigned(), D('100.00'))
        self.assertBalanced()

    def test_adjustment_larger_than_unassigned_leaves_it_short(self):
        # The statement is a fact: the close is recorded, the fund keeps its
        # money and Unassigned shows the shortfall for the person to fix.
        r = self.close('183000.00')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self.unassigned(), D('-1000.00'))
        self.emergency.refresh_from_db()
        self.assertEqual(self.emergency.balance, D('184000.00'))
        self.assertBalanced(unassigned_may_be_short=True)
        r = self.client.get(reverse('fund-overview'), {'account': str(self.bank.pk)})
        self.assertEqual((r.data['balanced'], r.data['out_of_balance_by']), (False, '1000.00'))
        # Ordinary spends still can't make it worse; a move back repairs it.
        self.assertCode(self.txn('expense', '1.00'), 'fund_insufficient')
        r = self.move('1000.00', self.emergency, None)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertBalanced()

    def test_reopen_gives_the_adjustment_back(self):
        session_id = self.client.post(reverse('reconciliation-list'), {
            'account': str(self.bank.pk), 'period_start': '2026-11-01', 'period_end': '2026-11-30',
        }, format='json').data['id']
        self.client.post(reverse('reconciliation-close', args=[session_id]), {'actual_balance': '183000.00'}, format='json')
        r = self.client.post(reverse('reconciliation-reopen', args=[session_id]))
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self.unassigned(), D('250.00'))
        self.assertBalanced()


class OverviewLedgerTests(FundTestCase):
    def test_overview_shows_the_balance_card(self):
        travel = self.fund('Travel', '23500.00', color='orange')
        self.spend('500.00', fund=travel, description='Ferry tickets')
        r = self.client.get(reverse('fund-overview'), {'account': str(self.bank.pk)})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data['account']['balance'], '183750.00')
        self.assertEqual((r.data['funds_total'], r.data['unassigned']), ('23000.00', '160750.00'))
        self.assertTrue(r.data['balanced'])
        self.assertIsNone(r.data['out_of_balance_by'])
        self.assertEqual(r.data['fund_count'], 1)
        card = r.data['funds'][0]
        self.assertEqual(card['last_activity'], {
            'date': '2026-12-01', 'particulars': 'Ferry tickets', 'amount': '-500.00',
        })

    def test_overview_requires_an_owned_account(self):
        self.assertEqual(self.client.get(reverse('fund-overview')).status_code, status.HTTP_400_BAD_REQUEST)
        theirs = self.account('Theirs', user=self.other)
        r = self.client.get(reverse('fund-overview'), {'account': str(theirs.pk)})
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_out_of_balance_is_reported(self):
        self.fund('Emergency', '184250.00')
        # A balance changed outside the fund-aware code.
        Account.objects.filter(pk=self.bank.pk).update(balance=D('184000.00'))
        r = self.client.get(reverse('fund-overview'), {'account': str(self.bank.pk)})
        self.assertFalse(r.data['balanced'])
        self.assertEqual(r.data['out_of_balance_by'], '250.00')

    def test_ledger_lists_rows_newest_first(self):
        travel = self.fund('Travel', '100.00')
        self.move('50.00', travel, None)
        r = self.client.get(reverse('fund-allocation-list'), {'account': str(self.bank.pk), 'fund': str(travel.pk)})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual([(row['amount'], row['balance_after']) for row in r.data],
                         [('-50.00', '50.00'), ('100.00', '100.00')])
        r = self.client.get(reverse('fund-allocation-list'), {'fund': 'unassigned'})
        self.assertEqual([row['kind'] for row in r.data], ['move', 'move', 'opening'])
        r = self.client.get(reverse('fund-allocation-list'), {'limit': 1})
        self.assertEqual(r.data['count'], 5)
        self.assertEqual(len(r.data['results']), 1)

    def test_other_users_ledger_is_hidden(self):
        theirs = self.account('Theirs', user=self.other, balance='100.00')
        create_fund(theirs, name='Secret', starting_amount='50')
        r = self.client.get(reverse('fund-allocation-list'))
        self.assertEqual(r.data, [])
        self.assertEqual(self.client.get(reverse('fund-list')).data, [])

    def test_accounts_show_the_funds_button_state(self):
        self.fund('Travel')
        self.account('Card', 'credit')
        r = self.client.get(reverse('account-list'))
        by_name = {a['name']: a for a in r.data}
        self.assertEqual(
            (by_name['BPI Savings']['fund_count'], by_name['BPI Savings']['funds_enabled'],
             by_name['BPI Savings']['funds_eligible']),
            (1, True, True),
        )
        self.assertEqual((by_name['Card']['fund_count'], by_name['Card']['funds_eligible']), (0, False))


class IdempotencyTests(FundTestCase):
    def test_repeated_transaction_save_records_once(self):
        travel = self.fund('Travel', '1000.00')
        request_id = str(uuid.uuid4())
        first = self.spend('100.00', fund=travel, request_id=request_id)
        second = self.spend('100.00', fund=travel, request_id=request_id)
        self.assertEqual(first.status_code, status.HTTP_201_CREATED, first.data)
        self.assertEqual(second.status_code, status.HTTP_201_CREATED)
        self.assertEqual(second['Idempotent-Replayed'], 'true')
        self.assertEqual(second.data['id'], first.data['id'])
        self.assertEqual(Transaction.objects.count(), 1)
        self.assertEqual(self.bal(travel), D('900.00'))

    def test_repeated_move_and_create_record_once(self):
        request_id = str(uuid.uuid4())
        self.new_fund('Travel', '10.00', request_id=request_id)
        self.new_fund('Travel', '10.00', request_id=request_id)
        self.assertEqual(Fund.objects.count(), 1)
        travel = Fund.objects.get()
        move_id = str(uuid.uuid4())
        self.move('5.00', travel, None, request_id=move_id)
        self.move('5.00', travel, None, request_id=move_id)
        self.assertEqual(self.bal(travel), D('5.00'))
        # The same id for another action is refused.
        r = self.spend('1.00', request_id=move_id)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('request_id', r.data)

    def test_failed_save_frees_the_request_id(self):
        travel = self.fund('Travel', '10.00')
        request_id = str(uuid.uuid4())
        self.assertCode(self.spend('20.00', fund=travel, request_id=request_id), 'fund_insufficient')
        r = self.spend('5.00', fund=travel, request_id=request_id)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_malformed_request_id(self):
        r = self.spend('1.00', request_id='not-a-uuid')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('request_id', r.data)


class IntegrityTests(FundTestCase):
    def run_check(self, *args):
        out = StringIO()
        try:
            call_command('verify_balances', *args, stdout=out)
        except CommandError as exc:
            return out.getvalue(), exc
        return out.getvalue(), None

    def test_migration_state_every_account_starts_unassigned(self):
        """Accounts that existed before funds: no rows, funds 0, Unassigned = balance, transactions untouched."""
        Transaction.objects.create(account=self.bank, transaction_type='expense', amount=D('250.00'))
        self.bank.refresh_from_db()
        self.assertFalse(self.bank.funds_enabled)
        self.assertFalse(FundAllocation.objects.exists())
        self.assertEqual(unassigned_of(self.bank), self.bank.balance)
        out, error = self.run_check()
        self.assertIsNone(error, out)

    def test_command_reports_a_fund_that_drifted_from_its_ledger(self):
        travel = self.fund('Travel', '100.00')
        Fund.objects.filter(pk=travel.pk).update(balance=D('90.00'))
        out, error = self.run_check()
        self.assertIsNotNone(error)
        self.assertIn('fund_matches_ledger', out)

    def test_command_reports_a_tampered_balance_under_funds(self):
        self.fund('Emergency', '184250.00')
        Account.objects.filter(pk=self.bank.pk).update(balance=D('184000.00'))
        out, error = self.run_check()
        self.assertIsNotNone(error)
        self.assertIn('unassigned_matches_ledger', out)

    def test_command_accepts_a_short_unassigned_left_by_a_recorded_fact(self):
        # A reconciliation adjustment larger than Unassigned leaves it short.
        # That is the person's to sort out on the Funds page, not a fault.
        self.fund('Emergency', '184250.00')
        r = self.client.post(reverse('reconciliation-list'), {
            'account': str(self.bank.pk), 'period_start': '2026-11-01', 'period_end': '2026-11-30',
        }, format='json')
        r = self.client.post(reverse('reconciliation-close', args=[r.data['id']]),
                             {'actual_balance': '184000.00'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self.unassigned(), D('-250.00'))
        out, error = self.run_check()
        self.assertIsNone(error, out)
        self.assertNotIn('unassigned_not_negative', out)

    def test_a_write_cannot_deepen_a_negative_unassigned_but_can_repair_it(self):
        emergency = self.fund('Emergency', '184250.00')
        Account.objects.filter(pk=self.bank.pk).update(balance=D('184000.00'))  # Unassigned -250
        self.assertCode(self.txn('expense', '1.00'), 'fund_insufficient')
        r = self.move('250.00', emergency, None)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.unassigned(), D('0.00'))

    def test_restoring_a_tampered_balance_needs_no_history_row(self):
        self.fund('Travel', '100.00')
        Account.objects.filter(pk=self.bank.pk).update(balance=D('1.00'))
        out, error = self.run_check('--fix')
        self.assertIn('Repaired 1', out)
        self.assertIsNone(error, out)
        self.assertFalse(FundAllocation.objects.filter(kind='correction').exists())
        self.assertBalanced()

    def test_a_transaction_written_behind_the_ledger_is_recorded_on_unassigned(self):
        self.fund('Travel', '100.00')
        txn = Transaction(account=self.bank, transaction_type='income', amount=D('500.00'))
        # Skip Transaction.save(): the balance and the funds never hear of it.
        super(Transaction, txn).save()
        out, error = self.run_check('--fix')
        self.assertIn('Repaired 1', out)
        self.assertIsNone(error, out)
        row = FundAllocation.objects.get(kind='correction')
        self.assertEqual((row.fund, row.amount), (None, D('500.00')))
        self.assertBalanced()

    def test_allocations_are_append_only(self):
        self.fund('Travel', '100.00')
        row = FundAllocation.objects.first()
        with self.assertRaises(AppendOnlyError):
            row.save()
        with self.assertRaises(AppendOnlyError):
            row.delete()
        with self.assertRaises(AppendOnlyError):
            FundAllocation.objects.all().delete()
        with self.assertRaises(AppendOnlyError):
            FundAllocation.objects.update(amount=1)


class MoneyTests(APITestCase):
    def test_parse_amount(self):
        self.assertEqual(parse_amount('1,234.5', 'PHP'), D('1234.50'))
        self.assertEqual(parse_amount(2500.5, 'PHP'), D('2500.50'))
        self.assertEqual(parse_amount('1500', 'JPY'), D('1500.00'))
        for bad, currency in (('1500.5', 'JPY'), ('0.001', 'PHP'), ('1e3', 'PHP'), (True, 'PHP'), ('0', 'PHP')):
            with self.assertRaises(FundError):
                parse_amount(bad, currency)
        self.assertEqual(parse_amount('0', 'PHP', allow_zero=True), D('0.00'))

    def test_format_money(self):
        self.assertEqual(format_money(D('2500'), 'PHP'), '₱2,500.00')
        self.assertEqual(format_money(D('1500.00'), 'JPY'), '¥1,500')
        self.assertEqual(format_money(D('-12'), 'CAD'), '-CAD 12.00')


class PlanTests(FundTestCase):
    """The service layer directly, as other backend code (imports, scripts) would use it."""

    def test_fund_plan_on_a_saved_transaction(self):
        travel = self.fund('Travel', '100.00')
        txn = Transaction(account=self.bank, transaction_type='expense', amount=D('40.00'))
        txn.fund_plan = FundPlan(pocket=travel)
        txn.save()
        self.assertIsNone(txn.fund_plan)
        self.assertEqual(self.bal(travel), D('60.00'))
        txn.delete()
        self.assertEqual(self.bal(travel), D('100.00'))
        self.assertBalanced()
