from rest_framework import serializers
from accounts.fields import OwnedAccountField
from .models import ReconciliationSession
from transactions.serializers import AccountMinimalSerializer

class ReconciliationSessionSerializer(serializers.ModelSerializer):
    # Scoped to the caller's accounts: another user's id reads as missing.
    account = OwnedAccountField()
    account_details = AccountMinimalSerializer(source='account', read_only=True)

    class Meta:
        model = ReconciliationSession
        fields = [
            'id',
            'account',
            'account_details',
            'period_start',
            'period_end',
            'opening_balance',
            'expected_balance',
            'actual_balance',
            'variance',
            'status',
            'created_at',
            'closed_at'
        ]
        # The opening balance is computed from the ledger by the server (see
        # ReconciliationSession.ledger_balance_before). A client-sent one is
        # ignored, so older clients that still send it keep working.
        read_only_fields = [
            'opening_balance',
            'expected_balance',
            'actual_balance',
            'variance',
            'status',
            'created_at',
            'closed_at'
        ]

    def validate_account(self, value):
        # A close may post an adjustment transaction, and transactions post
        # only to ledger accounts; a property or investment account has no
        # statement balance to reconcile anyway.
        if value.valuation_mode != 'ledger':
            raise serializers.ValidationError(
                f'{value.name} is valued {value.valuation_mode}, not by transactions, so it has nothing to reconcile.'
            )
        return value

    def validate(self, attrs):
        start = attrs.get('period_start', getattr(self.instance, 'period_start', None))
        end = attrs.get('period_end', getattr(self.instance, 'period_end', None))
        if start and end and end < start:
            raise serializers.ValidationError({'period_end': 'The period has to end after it starts.'})
        # A close books its adjustment on period_end, and entries can't be
        # dated in the future (transactions.models.latest_entry_date).
        from transactions.models import latest_entry_date
        for field, day in (('period_start', start), ('period_end', end)):
            if day and day > latest_entry_date():
                raise serializers.ValidationError({field: "A statement can't cover days that haven't happened yet."})
        return attrs


class ReconciliationCloseSerializer(serializers.Serializer):
    actual_balance = serializers.DecimalField(max_digits=12, decimal_places=2)
