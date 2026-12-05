import uuid
from django.conf import settings
from django.db import models
from accounts.models import iso_currency_validator


class FxRate(models.Model):
    """
    How many units of the base currency (settings.BASE_CURRENCY, PHP) one unit
    of `currency` was worth on `date`. Typed in by hand for v1 (source='manual').

    Rates are per user: each user keeps a private ledger, and a hand-typed rate
    is part of that ledger, not shared reference data.
    """
    SOURCE_CHOICES = [
        ('manual', 'Manual'),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='fx_rates')
    date = models.DateField()
    currency = models.CharField(max_length=3, validators=[iso_currency_validator])
    # 8 decimal places: enough for weak-currency pairs (e.g. JPY, VND to PHP)
    # without rounding the conversion itself.
    rate = models.DecimalField(max_digits=18, decimal_places=8)
    source = models.CharField(max_length=20, choices=SOURCE_CHOICES, default='manual')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-date', 'currency']
        constraints = [
            models.UniqueConstraint(fields=['user', 'currency', 'date'], name='unique_fx_rate_per_day'),
            models.CheckConstraint(condition=models.Q(rate__gt=0), name='fx_rate_positive'),
        ]

    def __str__(self):
        return f"1 {self.currency} = {self.rate} {settings.BASE_CURRENCY} on {self.date}"
