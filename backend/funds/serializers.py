from rest_framework import serializers

from accounts.models import Account
from .models import Fund, FundAllocation
from .services import UNASSIGNED


class OwnedAccountField(serializers.PrimaryKeyRelatedField):
    """An account id, scoped to the requesting user: another user's id reads as missing."""

    def get_queryset(self):
        return Account.objects.filter(user=self.context['request'].user)


class OwnedFundField(serializers.PrimaryKeyRelatedField):
    """A fund id, scoped to the requesting user's accounts. Null means Unassigned where allowed."""

    def get_queryset(self):
        return Fund.objects.select_related('account').filter(account__user=self.context['request'].user)


class FundSerializer(serializers.ModelSerializer):
    # True once money has moved through the fund: it can then only be
    # archived, not deleted. Annotated by FundViewSet; queried otherwise.
    has_history = serializers.SerializerMethodField()

    class Meta:
        model = Fund
        fields = [
            'id', 'account', 'name', 'color', 'balance', 'status', 'sort_order',
            'has_history', 'created_at', 'updated_at', 'archived_at',
        ]
        read_only_fields = fields

    def get_has_history(self, obj):
        value = getattr(obj, 'has_history', None)
        if value is None:
            value = obj.allocations.exists()
        return value


class FundCreateSerializer(serializers.Serializer):
    account = OwnedAccountField()
    # Name and amount are checked by funds.services, which answers with the
    # stable error codes (fund_name_invalid, amount_invalid) rather than DRF's
    # field messages.
    name = serializers.CharField(allow_blank=True, trim_whitespace=False)
    color = serializers.ChoiceField(choices=Fund.COLOR_CHOICES, default='green')
    starting_amount = serializers.CharField(required=False, default='0')


class FundUpdateSerializer(serializers.Serializer):
    name = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    color = serializers.ChoiceField(choices=Fund.COLOR_CHOICES, required=False)
    sort_order = serializers.IntegerField(required=False, min_value=0)


class FundArchiveSerializer(serializers.Serializer):
    # "Move everything to Unassigned and archive" on the Funds page.
    empty_to_unassigned = serializers.BooleanField(required=False, default=False)


class FundMoveSerializer(serializers.Serializer):
    account = OwnedAccountField()
    from_fund = OwnedFundField(allow_null=True)
    to_fund = OwnedFundField(allow_null=True)
    amount = serializers.CharField()
    note = serializers.CharField(required=False, allow_blank=True, max_length=200, default='')


class FundAllocationSerializer(serializers.ModelSerializer):
    """One fund ledger ("passbook") row."""
    fund_name = serializers.SerializerMethodField()
    fund_color = serializers.SerializerMethodField()
    fund_status = serializers.SerializerMethodField()
    # The transaction's date for a transaction row, else the day it was written.
    date = serializers.SerializerMethodField()
    particulars = serializers.SerializerMethodField()

    class Meta:
        model = FundAllocation
        fields = [
            'id', 'account', 'fund', 'fund_name', 'fund_color', 'fund_status',
            'amount', 'balance_after', 'kind', 'transaction', 'reverses', 'group_id', 'seq',
            'date', 'particulars', 'note', 'created_at',
        ]
        read_only_fields = fields

    def get_fund_name(self, obj):
        return obj.fund.name if obj.fund_id else UNASSIGNED

    def get_fund_color(self, obj):
        return obj.fund.color if obj.fund_id else None

    def get_fund_status(self, obj):
        return obj.fund.status if obj.fund_id else None

    def get_date(self, obj):
        if obj.kind == 'transaction' and obj.transaction_id:
            return obj.transaction.transaction_date.isoformat()
        return obj.created_at.date().isoformat()

    def get_particulars(self, obj):
        # The live description while the transaction exists, so an edited
        # description shows; the note keeps the label once it is deleted.
        if obj.kind == 'transaction' and obj.transaction_id:
            return (obj.transaction.description or '').strip() or obj.transaction.category
        return obj.note or obj.get_kind_display()


class FundSlimSerializer(serializers.Serializer):
    """A transaction's live allocation, as the transactions list shows it (a fund chip, or "Split")."""
    fund = serializers.UUIDField(source='fund_id', allow_null=True)
    name = serializers.SerializerMethodField()
    color = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)

    def get_name(self, obj):
        return obj.fund.name if obj.fund_id else UNASSIGNED

    def get_color(self, obj):
        return obj.fund.color if obj.fund_id else None

    def get_status(self, obj):
        return obj.fund.status if obj.fund_id else None
