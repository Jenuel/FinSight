from rest_framework import serializers

from .models import iso_currency_validator


class CurrencyCodeField(serializers.CharField):
    """An ISO 4217 code. Normalises case and whitespace before validating, so 'usd' is accepted as 'USD'."""

    def __init__(self, **kwargs):
        kwargs.setdefault('max_length', 3)
        kwargs.setdefault('validators', [iso_currency_validator])
        super().__init__(**kwargs)

    def to_internal_value(self, data):
        if isinstance(data, str):
            data = data.strip().upper()
        return super().to_internal_value(data)
