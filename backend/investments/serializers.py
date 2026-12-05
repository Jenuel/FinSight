from rest_framework import serializers

from accounts.fields import CurrencyCodeField
from accounts.models import Account
from .models import Security, Price, InvestmentTransaction


class SecuritySerializer(serializers.ModelSerializer):
    currency = CurrencyCodeField(required=False)

    class Meta:
        model = Security
        fields = ['id', 'symbol', 'name', 'exchange', 'asset_type', 'currency', 'created_at']
        read_only_fields = ['created_at']
        # (user, symbol, exchange) uniqueness is checked in validate(): user
        # is not a client field, so DRF can't build that validator itself.
        validators = []

    def validate_symbol(self, value):
        return value.strip().upper()

    def validate_currency(self, value):
        if self.instance and value != self.instance.currency and self.instance.transactions.exists():
            raise serializers.ValidationError('Currency cannot change once the security has trades.')
        return value

    def validate(self, attrs):
        user = self.context['request'].user
        symbol = attrs.get('symbol', getattr(self.instance, 'symbol', None))
        exchange = attrs.get('exchange', getattr(self.instance, 'exchange', ''))
        clash = Security.objects.filter(user=user, symbol=symbol, exchange=exchange)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({'symbol': f'You already have {symbol} on this exchange.'})
        return attrs


class OwnedSecurityField(serializers.PrimaryKeyRelatedField):
    def get_queryset(self):
        return Security.objects.filter(user=self.context['request'].user)


class OwnedAccountField(serializers.PrimaryKeyRelatedField):
    def get_queryset(self):
        return Account.objects.filter(user=self.context['request'].user)


class PriceSerializer(serializers.ModelSerializer):
    security = OwnedSecurityField()

    class Meta:
        model = Price
        fields = ['id', 'security', 'date', 'close', 'source', 'created_at']
        read_only_fields = ['source', 'created_at']
        validators = []

    def validate(self, attrs):
        security = attrs.get('security', getattr(self.instance, 'security', None))
        on_date = attrs.get('date', getattr(self.instance, 'date', None))
        clash = Price.objects.filter(security=security, date=on_date)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({'date': f'{security.symbol} already has a price for {on_date}.'})
        return attrs


class InvestmentTransactionSerializer(serializers.ModelSerializer):
    account = OwnedAccountField()
    security = OwnedSecurityField()
    cash_account = OwnedAccountField(required=False, allow_null=True)
    # For dividends: the cash received, in the security's currency. For buys
    # and sells it's computed from quantity x price +/- fees.
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, allow_null=True)

    class Meta:
        model = InvestmentTransaction
        fields = [
            'id', 'account', 'security', 'date', 'kind', 'quantity', 'price', 'fees', 'amount',
            'cash_account', 'cash_amount', 'cash_transaction', 'note', 'created_at',
        ]
        read_only_fields = ['cash_transaction', 'created_at']
