from datetime import date
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from fx.models import FxRate
from transactions.models import Transaction
from .models import Security, Price, InvestmentTransaction


class InvestmentTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.other = User.objects.create_user(username='o', password='p')
        self.broker = Account.objects.create(user=self.user, name='Broker', account_type='investment',
                                             currency='USD', opened_on=date(2026, 1, 1))
        self.usd_cash = Account.objects.create(user=self.user, name='USD Cash', account_type='savings', currency='USD',
                                               balance=D('5000'), opening_balance=D('5000'), opened_on=date(2026, 1, 1))
        self.php_cash = Account.objects.create(user=self.user, name='PHP Cash', account_type='savings',
                                               balance=D('100000'), opening_balance=D('100000'), opened_on=date(2026, 1, 1))
        self.vt = Security.objects.create(user=self.user, symbol='VT', name='Vanguard Total World', currency='USD')
        self.theirs = Security.objects.create(user=self.other, symbol='VOO', currency='USD')
        self.client.force_authenticate(user=self.user)
        self.url = reverse('investment-transaction-list')

    def trade(self, **data):
        data.setdefault('account', self.broker.id)
        data.setdefault('security', self.vt.id)
        data.setdefault('date', '2026-02-01')
        return self.client.post(self.url, data, format='json')

    def cash(self, acc):
        acc.refresh_from_db()
        return acc.balance

    def test_buy_writes_cash_leg_in_same_currency(self):
        r = self.trade(kind='buy', quantity='10.5', price='100', fees='1.50', cash_account=self.usd_cash.id)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data['amount'], '1051.50')
        self.assertEqual(self.cash(self.usd_cash), D('3948.50'))
        leg = Transaction.objects.get(pk=r.data['cash_transaction'])
        self.assertEqual(leg.transfer_role, 'trade')
        self.assertFalse(leg.is_cashflow)

    def test_cross_currency_buy_needs_cash_amount(self):
        r = self.trade(kind='buy', quantity='1', price='100', cash_account=self.php_cash.id)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(InvestmentTransaction.objects.exists())
        r = self.trade(kind='buy', quantity='1', price='100', cash_account=self.php_cash.id, cash_amount='5800')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(self.cash(self.php_cash), D('94200'))

    def test_a_backdated_sell_cannot_leave_a_later_sell_short(self):
        self.trade(kind='buy', quantity='10', price='100', date='2026-01-01')
        self.assertEqual(self.trade(kind='sell', quantity='10', price='110', date='2026-03-01').status_code, 201)
        # 10 were held on 1 February, but the March sell needs all of them.
        r = self.trade(kind='sell', quantity='5', price='105', date='2026-02-01')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn('2026-03-01', r.data['detail'])
        self.assertEqual(InvestmentTransaction.objects.filter(kind='sell').count(), 1)
        # A sell that leaves enough for the later one is fine.
        self.trade(kind='buy', quantity='5', price='100', date='2026-01-15')
        self.assertEqual(self.trade(kind='sell', quantity='5', price='105', date='2026-02-01').status_code, 201)

    def test_cannot_sell_more_than_held(self):
        self.trade(kind='buy', quantity='2', price='100')
        r = self.trade(kind='sell', quantity='3', price='110', date='2026-03-01')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        r = self.trade(kind='sell', quantity='1', price='110', date='2026-01-15')  # before the buy
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_holdings_use_average_cost_and_latest_price(self):
        self.trade(kind='buy', quantity='10', price='100', date='2026-01-10')
        self.trade(kind='buy', quantity='10', price='120', date='2026-02-10')
        self.trade(kind='sell', quantity='5', price='130', fees='2', date='2026-03-10', cash_account=self.usd_cash.id)
        self.trade(kind='dividend', amount='12.34', date='2026-03-20', cash_account=self.usd_cash.id)
        Price.objects.create(security=self.vt, date=date(2026, 3, 31), close=D('125'))
        FxRate.objects.create(user=self.user, currency='USD', date=date(2026, 1, 1), rate=D('56'))

        r = self.client.get(reverse('holdings'), {'date': '2026-04-01'})
        self.assertEqual(r.status_code, 200)
        (h,) = r.data['holdings']
        self.assertEqual(h['quantity'], '15')
        self.assertEqual(h['average_cost'], '110.000000')
        self.assertEqual(h['cost'], '1650.00')
        self.assertEqual(h['market_value'], '1875.00')
        self.assertEqual(h['market_value_base'], '105000.00')
        self.assertEqual(h['unrealized_gain'], '225.00')
        self.assertEqual(h['realized_gain'], '98.00')  # 648 proceeds - 550 cost
        self.assertEqual(h['dividends'], '12.34')
        # Sell proceeds (648) and the dividend (12.34) landed in cash.
        self.assertEqual(self.cash(self.usd_cash), D('5660.34'))
        dividend_leg = Transaction.objects.get(category='Dividends')
        self.assertTrue(dividend_leg.is_cashflow)

    def test_market_value_flows_into_net_worth(self):
        self.trade(kind='buy', quantity='10', price='100', date='2026-01-10', cash_account=self.usd_cash.id)
        Price.objects.create(security=self.vt, date=date(2026, 1, 31), close=D('110'))
        FxRate.objects.create(user=self.user, currency='USD', date=date(2026, 1, 1), rate=D('56'))
        r = self.client.get(reverse('net-worth'), {'from': '2026-01-01', 'to': '2026-01-31'})
        (point,) = r.data['points']
        # cash: 100000 PHP + (5000-1000) USD*56 ; holdings: 1100 USD*56
        self.assertEqual(point['assets'], str(D('100000') + D('4000') * 56 + D('1100') * 56) + '.00')
        broker = next(a for a in r.data['accounts'] if a['name'] == 'Broker')
        self.assertEqual(broker['value'], '1100.00')

    def test_delete_reverses_cash_and_guards_later_sells(self):
        buy = self.trade(kind='buy', quantity='2', price='100', cash_account=self.usd_cash.id).data
        self.trade(kind='sell', quantity='2', price='100', date='2026-03-01')
        r = self.client.delete(reverse('investment-transaction-detail', kwargs={'pk': buy['id']}))
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        sell = InvestmentTransaction.objects.get(kind='sell')
        self.client.delete(reverse('investment-transaction-detail', kwargs={'pk': sell.id}))
        r = self.client.delete(reverse('investment-transaction-detail', kwargs={'pk': buy['id']}))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.cash(self.usd_cash), D('5000'))
        self.assertFalse(Transaction.objects.exists())

    def test_trades_only_on_own_investment_accounts_and_securities(self):
        self.assertEqual(self.trade(kind='buy', quantity='1', price='1', security=self.theirs.id).status_code, 400)
        self.assertEqual(self.trade(kind='buy', quantity='1', price='1', account=self.usd_cash.id).status_code, 400)
        self.assertEqual(self.trade(kind='buy', quantity='0', price='1').status_code, 400)

    def test_trade_rows_cannot_be_edited(self):
        r = self.trade(kind='buy', quantity='1', price='1')
        url = reverse('investment-transaction-detail', kwargs={'pk': r.data['id']})
        self.assertEqual(self.client.patch(url, {'quantity': '5'}, format='json').status_code, 405)

    def test_security_and_price_endpoints(self):
        r = self.client.post(reverse('security-list'), {'symbol': 'vwrl', 'currency': 'eur', 'asset_type': 'etf'}, format='json')
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual((r.data['symbol'], r.data['currency']), ('VWRL', 'EUR'))
        self.assertEqual(self.client.post(reverse('security-list'), {'symbol': 'VWRL', 'currency': 'EUR'}, format='json').status_code, 400)
        r = self.client.post(reverse('price-list'), {'security': self.vt.id, 'date': '2026-01-01', 'close': '101.5'}, format='json')
        self.assertEqual(r.status_code, 201, r.data)
        r = self.client.post(reverse('price-list'), {'security': self.theirs.id, 'date': '2026-01-01', 'close': '1'}, format='json')
        self.assertEqual(r.status_code, 400)
        self.assertEqual([s['symbol'] for s in self.client.get(reverse('security-list')).data], ['VT', 'VWRL'])
        self.trade(kind='buy', quantity='1', price='1')
        self.assertEqual(self.client.delete(reverse('security-detail', kwargs={'pk': self.vt.id})).status_code, 400)


class InvestmentKnownIssueTests(APITestCase):
    """Regressions for issues once listed in docs/known-issues.md."""

    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.broker = Account.objects.create(user=self.user, name='Broker', account_type='investment',
                                             currency='USD', opened_on=date(2026, 1, 1))
        self.cash = Account.objects.create(user=self.user, name='USD Cash', account_type='savings', currency='USD',
                                           balance=D('5000'), opening_balance=D('5000'), opened_on=date(2026, 1, 1))
        self.vt = Security.objects.create(user=self.user, symbol='VT', currency='USD')
        self.client.force_authenticate(user=self.user)

    def trade(self, **data):
        data.setdefault('account', self.broker.id)
        data.setdefault('security', self.vt.id)
        data.setdefault('date', '2026-02-01')
        return self.client.post(reverse('investment-transaction-list'), data, format='json')

    def balance(self):
        self.cash.refresh_from_db()
        return self.cash.balance

    def test_deleting_an_investment_account_keeps_the_cash_side(self):
        # The money really left and came back to the cash account, so its
        # balance and history stay as the bank shows them.
        self.trade(kind='buy', quantity='10', price='100', cash_account=self.cash.id)
        self.trade(kind='sell', quantity='4', price='110', date='2026-03-01', cash_account=self.cash.id)
        self.trade(kind='dividend', amount='12.50', date='2026-03-15', cash_account=self.cash.id)
        kept = D('5000') - D('1000') + D('440') + D('12.50')
        self.assertEqual(self.balance(), kept)

        r = self.client.delete(reverse('account-detail', kwargs={'pk': self.broker.id}))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(InvestmentTransaction.objects.exists())
        self.assertEqual(self.balance(), kept)
        legs = {t.description: t for t in Transaction.objects.filter(account=self.cash)}
        self.assertEqual(sorted(legs), [
            'Buy 10 VT at 100 in Broker (account deleted)',
            'Dividend VT in Broker (account deleted)',
            'Sell 4 VT at 110 in Broker (account deleted)',
        ])
        # Buys and sells stay trade legs (not income or spending), now on
        # their own; the dividend stays real income.
        buy = legs['Buy 10 VT at 100 in Broker (account deleted)']
        self.assertEqual(buy.transfer_role, 'trade')
        self.assertTrue(buy.is_orphaned_trade_leg)
        self.assertIsNone(legs['Dividend VT in Broker (account deleted)'].transfer_role)

    def test_a_stranded_trade_leg_can_be_deleted_on_its_own(self):
        # A leg whose trade was removed without its delete() (the old cascade).
        r = self.trade(kind='buy', quantity='1', price='100', cash_account=self.cash.id)
        leg_id = r.data['cash_transaction']
        InvestmentTransaction.objects.filter(pk=r.data['id']).delete()
        self.assertEqual(self.balance(), D('4900'))

        r = self.client.delete(reverse('transaction-detail', kwargs={'pk': leg_id}))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.balance(), D('5000'))

    def test_a_live_trade_leg_still_cannot_be_deleted_on_its_own(self):
        r = self.trade(kind='buy', quantity='1', price='100', cash_account=self.cash.id)
        r = self.client.delete(reverse('transaction-detail', kwargs={'pk': r.data['cash_transaction']}))
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('detail', r.data)
        self.assertEqual(self.balance(), D('4900'))

    def test_quantities_never_print_in_exponent_form(self):
        self.trade(kind='buy', quantity='10', price='100')
        r = self.trade(kind='sell', quantity='20', price='100', date='2026-03-01')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.data['detail'], 'You held 10 VT on 2026-03-01; cannot sell 20.')

        r = self.client.get(reverse('holdings'), {'date': '2026-04-01'})
        self.assertEqual(r.data['holdings'][0]['quantity'], '10')
