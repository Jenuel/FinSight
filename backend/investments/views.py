from datetime import date
from decimal import Decimal

from django.db.models import ProtectedError
from django.utils import timezone
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import api_view, throttle_classes
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle

from accounts.query_params import uuid_param
from config.throttles import ReportsRateThrottle
from funds.idempotency import run_once
from fx.services import RateBook, base_currency, quantize_money
from .models import Security, Price, InvestmentTransaction
from .serializers import SecuritySerializer, PriceSerializer, InvestmentTransactionSerializer
from .services import (
    InvestmentError,
    PriceBook,
    plain_decimal,
    positions_as_of,
    record_investment_transaction,
    delete_investment_transaction,
)

UNIT_PRICE = Decimal('0.000001')


class SecurityViewSet(viewsets.ModelViewSet):
    serializer_class = SecuritySerializer

    def get_queryset(self):
        return Security.objects.filter(user=self.request.user)

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    def perform_destroy(self, instance):
        try:
            instance.delete()
        except ProtectedError:
            raise ValidationError({'detail': f'{instance.symbol} has trades. Delete them first.'})


class PriceViewSet(viewsets.ModelViewSet):
    serializer_class = PriceSerializer

    def get_queryset(self):
        queryset = Price.objects.select_related('security').filter(security__user=self.request.user)
        security = uuid_param(self.request, 'security')
        if security:
            queryset = queryset.filter(security_id=security)
        return queryset


class InvestmentTransactionViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """
    Create, list and delete only. A trade owns a cash leg on another account,
    so correcting one means deleting it (which reverses the cash leg) and
    recording it again; there is no partial edit that could leave them apart.
    """
    serializer_class = InvestmentTransactionSerializer

    def get_queryset(self):
        queryset = InvestmentTransaction.objects.select_related('security', 'account').filter(
            account__user=self.request.user
        )
        for param in ('account', 'security'):
            value = uuid_param(self.request, param)
            if value:
                queryset = queryset.filter(**{f'{param}_id': value})
        kind = self.request.query_params.get('kind')
        if kind:
            queryset = queryset.filter(kind=kind)
        return queryset

    def create(self, request, *args, **kwargs):
        # A repeated save with the same `request_id` records one trade.
        return run_once(request, 'investment-transactions.create', lambda: self._create(request))

    def _create(self, request):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            obj = record_investment_transaction(
                account=data['account'],
                security=data['security'],
                kind=data['kind'],
                on_date=data.get('date') or timezone.localdate(),
                quantity=data.get('quantity'),
                price=data.get('price'),
                fees=data.get('fees'),
                amount=data.get('amount'),
                cash_account=data.get('cash_account'),
                cash_amount=data.get('cash_amount'),
                note=data.get('note', ''),
            )
        except InvestmentError as exc:
            raise ValidationError({'detail': str(exc)})
        return Response(self.get_serializer(obj).data, status=status.HTTP_201_CREATED)

    def perform_destroy(self, instance):
        try:
            deleted = delete_investment_transaction(instance)
        except InvestmentError as exc:
            raise ValidationError({'detail': str(exc)})
        if not deleted:
            # Another request deleted it between our lookup and the row lock.
            raise NotFound()


@api_view(['GET'])
@throttle_classes([UserRateThrottle, ReportsRateThrottle])
def holdings(request):
    """
    GET /api/holdings/?account=<id>&date=YYYY-MM-DD

    One row per (investment account, security) with units still held:
    quantity, average cost, latest price, market value (security currency and
    base currency), and unrealized gain.
    """
    on_date = request.query_params.get('date')
    try:
        on_date = date.fromisoformat(on_date) if on_date else timezone.localdate()
    except ValueError:
        raise ValidationError({'date': 'Use YYYY-MM-DD.'})

    trades = InvestmentTransaction.objects.select_related('security', 'account').filter(
        account__user=request.user
    )
    account_id = uuid_param(request, 'account')
    if account_id:
        trades = trades.filter(account_id=account_id)
    trades = list(trades)

    securities = {t.security_id: t.security for t in trades}
    accounts = {t.account_id: t.account for t in trades}
    prices = PriceBook(list(securities.values()), trades)
    rates = RateBook(request.user)

    rows = []
    for (acc_id, sec_id), pos in positions_as_of(trades, on_date).items():
        if pos.quantity == 0 and pos.dividends == 0 and pos.realized == 0:
            continue
        security, account = securities[sec_id], accounts[acc_id]
        price, price_date, price_source = prices.price_on(sec_id, on_date)
        market_value = None if price is None else quantize_money(pos.quantity * price)
        market_value_base = (
            None if market_value is None else rates.try_convert(market_value, security.currency, on_date)
        )
        rows.append({
            'account': str(acc_id),
            'account_name': account.name,
            'security': str(sec_id),
            'symbol': security.symbol,
            'name': security.name,
            'asset_type': security.asset_type,
            'currency': security.currency,
            'quantity': plain_decimal(pos.quantity),
            'cost': str(quantize_money(pos.cost)),
            'average_cost': None if not pos.quantity else str((pos.cost / pos.quantity).quantize(UNIT_PRICE)),
            'price': None if price is None else str(price),
            'price_date': None if price_date is None else price_date.isoformat(),
            'price_source': price_source,
            'market_value': None if market_value is None else str(market_value),
            'market_value_base': None if market_value_base is None else str(market_value_base),
            'unrealized_gain': None if market_value is None else str(quantize_money(market_value - pos.cost)),
            'realized_gain': str(quantize_money(pos.realized)),
            'dividends': str(quantize_money(pos.dividends)),
        })
    rows.sort(key=lambda r: (r['account_name'], r['symbol']))
    return Response({'date': on_date.isoformat(), 'base_currency': base_currency(), 'holdings': rows})
