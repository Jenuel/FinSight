from decimal import Decimal

from django.db import transaction as db_transaction
from django.utils import timezone
from rest_framework import serializers
from django.contrib.auth.models import User

from fx.services import MissingRateError
from .fields import CurrencyCodeField, OwnedAccountField
from .models import Account, ValuationEntry


class UserMinimalSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ['id', 'username', 'email']


def valuer_from_context(context):
    """One Valuer per request: it loads the user's whole ledger once."""
    from networth.services import Valuer

    valuer = context.get('valuer')
    if valuer is None:
        request = context.get('request')
        if not request or not request.user.is_authenticated:
            return None
        valuer = context['valuer'] = Valuer(request.user)
    return valuer


class AccountSerializer(serializers.ModelSerializer):
    userid = serializers.CharField(source='user_id', read_only=True)

    # `balance` is DERIVED STATE, maintained exclusively by Transaction.save()/
    # delete() under select_for_update() (see transactions/models.py). Letting a
    # client write it would permanently desync the ledger from its transactions,
    # so it is read-only on both create and update. An opening balance is instead
    # supplied once, at creation, via `initial_balance`.
    balance = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    opening_balance = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    initial_balance = serializers.DecimalField(
        max_digits=14,
        decimal_places=2,
        write_only=True,
        required=False,
        default=Decimal('0.00'),
        help_text=(
            'Opening balance on `opened_on`. Accepted only on create; ignored on update. '
            'For a manually valued account (property, vehicle) it becomes the first valuation.'
        ),
    )
    currency = CurrencyCodeField(required=False)
    classification = serializers.CharField(read_only=True)
    valuation_mode = serializers.CharField(read_only=True)
    # What the account is worth today in its own currency: the ledger balance,
    # the latest manual valuation, or the market value of its holdings.
    current_value = serializers.SerializerMethodField()
    # The same, in the base currency (PHP). Null when an FX rate is missing.
    current_value_base = serializers.SerializerMethodField()
    # Funds (see the funds app). `funds_eligible`: the type can hold funds
    # (savings, checking, e-wallet, cash). `fund_count`: active funds, for the
    # Accounts page's "Set up funds" / "N funds" button.
    funds_enabled = serializers.BooleanField(read_only=True)
    funds_eligible = serializers.BooleanField(read_only=True)
    fund_count = serializers.SerializerMethodField()

    class Meta:
        model = Account
        fields = [
            'id',
            'userid',
            'name',
            'balance',
            'opening_balance',
            'initial_balance',
            'opened_on',
            'currency',
            'account_type',
            'classification',
            'valuation_mode',
            'current_value',
            'current_value_base',
            'funds_enabled',
            'funds_eligible',
            'fund_count',
            'color',
            'icon',
            'created_at',
            'updated_at'
        ]
        read_only_fields = ['created_at', 'updated_at']

    def _values(self, obj):
        cache = self.context.setdefault('_account_values', {})
        if obj.pk not in cache:
            valuer = valuer_from_context(self.context)
            today = timezone.localdate()
            value = value_base = None
            if valuer is not None:
                # The valuer was loaded before this object may have changed
                # (create/update responses), so value ledger accounts from the
                # object itself and only use the valuer for the other modes.
                try:
                    if obj.valuation_mode == 'ledger':
                        value = obj.balance
                    else:
                        value = valuer.value(obj, today)
                    value_base = valuer.rates.convert(value, obj.currency, today)
                except MissingRateError:
                    pass
            cache[obj.pk] = (value, value_base)
        return cache[obj.pk]

    def get_current_value(self, obj):
        value = self._values(obj)[0]
        return None if value is None else str(value)

    def get_current_value_base(self, obj):
        value = self._values(obj)[1]
        return None if value is None else str(value)

    def get_fund_count(self, obj):
        count = getattr(obj, 'fund_count', None)
        if count is None:
            count = obj.funds.filter(status='active').count() if obj.pk else 0
        return count

    def validate_currency(self, value):
        if self.instance and value != self.instance.currency and self.instance.has_activity():
            raise serializers.ValidationError(
                'Currency cannot change once the account has transactions, valuations or trades: '
                'every recorded amount is in the current currency.'
            )
        if self.instance and value != self.instance.currency and self.instance.has_active_funds():
            # Every fund amount is in the account's currency.
            raise serializers.ValidationError(
                'Currency cannot change while the account has funds. Archive its funds first.'
            )
        return value

    def validate_account_type(self, value):
        if (
            self.instance
            and value not in Account.FUND_TYPES
            and self.instance.has_active_funds()
        ):
            raise serializers.ValidationError(
                'Only savings, checking, e-wallet and cash accounts can have funds. '
                "Archive this account's funds before changing its type."
            )
        if (
            self.instance
            and Account.classification_for(value) != self.instance.classification
            and (self.instance.has_activity() or self.instance.balance != 0 or self.instance.opening_balance != 0)
        ):
            # An asset's balance is money held; a liability's is money owed
            # (stored negative). Switching one to the other would turn every
            # recorded amount and the opening balance into the opposite, so
            # net worth would show a held balance as a negative debt.
            kinds = {'asset': 'an asset', 'liability': 'a liability'}
            raise serializers.ValidationError(
                f'An account with a balance or activity cannot switch from {kinds[self.instance.classification]} '
                f'to {kinds[Account.classification_for(value)]}. Create a new account instead.'
            )
        if (
            self.instance
            and Account.valuation_mode_for(value) != self.instance.valuation_mode
            and self.instance.has_activity()
        ):
            raise serializers.ValidationError(
                f'An account with activity cannot switch from {self.instance.valuation_mode} '
                f'to {Account.valuation_mode_for(value)} valuation. Create a new account instead.'
            )
        return value

    def validate(self, attrs):
        if self.instance is None:
            mode = Account.valuation_mode_for(attrs.get('account_type', 'cash'))
            if mode == 'market' and attrs.get('initial_balance'):
                raise serializers.ValidationError({
                    'initial_balance': 'Investment accounts start empty; record buys to add holdings.'
                })
        return attrs

    def create(self, validated_data):
        initial = validated_data.pop('initial_balance', Decimal('0.00')) or Decimal('0.00')
        mode = Account.valuation_mode_for(validated_data.get('account_type', 'cash'))
        with db_transaction.atomic():
            if mode == 'ledger':
                validated_data['balance'] = initial
                validated_data['opening_balance'] = initial
            account = super().create(validated_data)
            if mode == 'manual' and initial:
                ValuationEntry.objects.create(account=account, date=account.opened_on, value=initial)
        return account

    def update(self, instance, validated_data):
        # Drop it rather than error: the field is meaningless post-creation, and a
        # client echoing back a full object shouldn't get a 400 for it.
        validated_data.pop('initial_balance', None)
        return super().update(instance, validated_data)


class ValuationEntrySerializer(serializers.ModelSerializer):
    # Scoped to the caller's accounts: another user's id reads as missing.
    account = OwnedAccountField()

    class Meta:
        model = ValuationEntry
        fields = ['id', 'account', 'date', 'value', 'note', 'created_at']
        read_only_fields = ['created_at']
        validators = []

    def validate_account(self, value):
        if value.valuation_mode != 'manual':
            raise serializers.ValidationError(
                f'{value.name} is valued from its {value.valuation_mode}, not by hand.'
            )
        return value

    def validate(self, attrs):
        account = attrs.get('account', getattr(self.instance, 'account', None))
        on_date = attrs.get('date', getattr(self.instance, 'date', None))
        clash = ValuationEntry.objects.filter(account=account, date=on_date)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({'date': f'{account.name} already has a value for {on_date}.'})
        return attrs
