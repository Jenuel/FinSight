from rest_framework import serializers

from .models import Account, iso_currency_validator


class OwnedAccountField(serializers.PrimaryKeyRelatedField):
    """
    An account id, looked up among the requesting user's accounts only.

    Another user's id then fails exactly like an id that doesn't exist
    (`Invalid pk "…" - object does not exist.`). Looking the id up among all
    accounts and checking the owner afterwards gave a different message for
    a foreign account, which confirmed to the caller that it exists.
    """

    def get_queryset(self):
        return Account.objects.filter(user=self.context['request'].user)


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
