from rest_framework import serializers
from accounts.fields import CurrencyCodeField
from .models import FxRate
from .services import base_currency


class FxRateSerializer(serializers.ModelSerializer):
    currency = CurrencyCodeField()
    base_currency = serializers.SerializerMethodField()

    class Meta:
        model = FxRate
        fields = ['id', 'date', 'currency', 'base_currency', 'rate', 'source', 'created_at']
        read_only_fields = ['source', 'created_at']
        # The (user, currency, date) uniqueness is checked in validate(): the
        # user is not a client-supplied field, so DRF's auto validator can't.
        validators = []

    def get_base_currency(self, obj):
        return base_currency()

    def validate_currency(self, value):
        if value == base_currency():
            raise serializers.ValidationError(
                f'{value} is the base currency; its rate is always 1.'
            )
        return value

    def validate_rate(self, value):
        if value <= 0:
            raise serializers.ValidationError('Rate must be greater than zero.')
        return value

    def validate(self, attrs):
        user = self.context['request'].user
        currency = attrs.get('currency', getattr(self.instance, 'currency', None))
        on_date = attrs.get('date', getattr(self.instance, 'date', None))
        clash = FxRate.objects.filter(user=user, currency=currency, date=on_date)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError(
                {'date': f'There is already a {currency} rate for {on_date}. Edit that one instead.'}
            )
        return attrs
