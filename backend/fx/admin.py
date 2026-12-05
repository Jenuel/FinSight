from django.contrib import admin
from .models import FxRate


@admin.register(FxRate)
class FxRateAdmin(admin.ModelAdmin):
    list_display = ('date', 'currency', 'rate', 'source', 'user')
    list_filter = ('currency', 'source', 'user')
    ordering = ('-date', 'currency')
