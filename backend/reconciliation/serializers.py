from rest_framework import serializers
from .models import ReconciliationSession
from transactions.serializers import AccountMinimalSerializer

class ReconciliationSessionSerializer(serializers.ModelSerializer):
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
        read_only_fields = [
            'expected_balance',
            'actual_balance',
            'variance',
            'status',
            'created_at',
            'closed_at'
        ]

    def validate_account(self, value):
        # IsAuthenticated is global, so there is always a user here.
        if value.user != self.context['request'].user:
            raise serializers.ValidationError("You do not have permission to access this account.")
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
        return attrs


class ReconciliationCloseSerializer(serializers.Serializer):
    actual_balance = serializers.DecimalField(max_digits=12, decimal_places=2)
