from rest_framework import serializers
from .models import Transaction
from accounts.models import Account
from funds.serializers import FundSlimSerializer, OwnedFundField
from funds.services import FundPlan, live_allocations
from fx.services import RateBook

class AccountMinimalSerializer(serializers.ModelSerializer):
    class Meta:
        model = Account
        fields = ['id', 'name', 'currency']


def rate_book_from_context(context):
    """One RateBook per request, shared by every row the serializer renders."""
    book = context.get('rate_book')
    if book is None:
        request = context.get('request')
        if not request or not request.user.is_authenticated:
            return None
        book = context['rate_book'] = RateBook(request.user)
    return book


class FundPartSerializer(serializers.Serializer):
    fund = OwnedFundField()
    # Parsed by funds.services against the account's currency.
    amount = serializers.CharField()


def fund_plan_from(validated_data):
    """Pop the fund fields off validated data: a FundPlan, or None when neither was sent."""
    sent_fund = 'fund' in validated_data
    fund = validated_data.pop('fund', None)
    split = validated_data.pop('fund_split', None)
    if split is not None:
        return FundPlan(split=tuple((part['fund'], part['amount']) for part in split))
    if sent_fund:
        return FundPlan(pocket=fund)
    return None


class TransactionSerializer(serializers.ModelSerializer):
    account_details = AccountMinimalSerializer(source='account', read_only=True)
    # Which fund pays (a withdrawal) or receives (a deposit), on an account
    # that uses funds. null means Unassigned. Left out: a new transaction uses
    # Unassigned, an edited one keeps the pockets it had.
    fund = OwnedFundField(write_only=True, required=False, allow_null=True)
    # A deposit split by hand: [{"fund": id, "amount": "1000.00"}, ...]. The
    # rest of the deposit goes to Unassigned.
    fund_split = FundPartSerializer(many=True, write_only=True, required=False)
    # The transaction's live fund allocations: one row for a single pocket
    # (a fund, or Unassigned with fund null), several for a split deposit,
    # none on an account without funds.
    fund_allocations = serializers.SerializerMethodField()
    # The amount in the base currency (PHP) at the transaction date's FX rate,
    # so clients can total across accounts without doing conversion
    # themselves. Null when no rate exists on or before that date.
    amount_base = serializers.SerializerMethodField()

    class Meta:
        model = Transaction
        fields = [
            'id',
            'account',
            'account_details',
            'transaction_type',
            'amount',
            'category',
            'description',
            'transaction_date',
            'entry_type',
            'reconciliation_status',
            'reconciliation_session',
            'is_adjustment',
            'is_backdated',
            'transfer_group',
            'transfer_role',
            'amount_base',
            'fund',
            'fund_split',
            'fund_allocations',
            'created_at',
            'updated_at'
        ]
        read_only_fields = [
            'created_at',
            'updated_at',
            # Transfer links are only written by transactions.services, which
            # creates every leg together; a client setting them would create a
            # half-transfer.
            'transfer_group',
            'transfer_role',
            # Reconciliation results are only written by
            # ReconciliationSession.close(). A writable `reconciliation_session`
            # accepted any session ID, another user's included; a writable
            # `is_adjustment` or `reconciliation_status` let a client hide a row
            # from a reconciliation's expected balance or mark it cleared
            # without a statement behind it. `entry_type` and `is_backdated`
            # stay writable: they are the user's own description of the entry.
            'reconciliation_session',
            'reconciliation_status',
            'is_adjustment',
        ]

    def get_amount_base(self, obj):
        book = rate_book_from_context(self.context)
        if book is None:
            return None
        value = book.try_convert(obj.amount, obj.account.currency, obj.transaction_date)
        return None if value is None else str(value)

    def get_fund_allocations(self, obj):
        rows = getattr(obj, 'live_fund_allocations', None)
        if rows is None:
            rows = live_allocations().filter(transaction=obj)
        return FundSlimSerializer(rows, many=True).data

    def create(self, validated_data):
        plan = fund_plan_from(validated_data)
        instance = Transaction(**validated_data)
        instance.fund_plan = plan
        instance.save()
        return instance

    def update(self, instance, validated_data):
        instance.fund_plan = fund_plan_from(validated_data)
        # Prefetched by the viewset before the write; read them again for the response.
        instance.__dict__.pop('live_fund_allocations', None)
        return super().update(instance, validated_data)

    def validate(self, attrs):
        if 'fund' in attrs and 'fund_split' in attrs:
            raise serializers.ValidationError(
                {'fund_split': 'Send either one fund or a split, not both.'}
            )
        if self.instance is not None and self.instance.transfer_role:
            raise serializers.ValidationError(
                'This row is part of a transfer or investment trade. Delete the transfer '
                '(or the investment transaction) and record it again instead of editing one side.'
            )
        account = attrs.get('account')
        if account is not None and account.valuation_mode != 'ledger':
            raise serializers.ValidationError(
                {'account': f'{account.name} is not a cash account; it is valued {account.valuation_mode}, not by transactions.'}
            )
        return attrs

    def validate_account(self, value):
        # Prevents posting a transaction into someone else's account. The viewset's
        # get_queryset() scopes reads; this scopes writes.
        request = self.context.get('request')
        if not request or not request.user.is_authenticated:
            raise serializers.ValidationError("Authentication is required.")
        if value.user != request.user:
            raise serializers.ValidationError("You do not have permission to access this account.")
        return value
