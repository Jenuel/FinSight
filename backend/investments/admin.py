from django.contrib import admin
from .models import Security, Price, InvestmentTransaction


@admin.register(Security)
class SecurityAdmin(admin.ModelAdmin):
    list_display = ('symbol', 'name', 'exchange', 'asset_type', 'currency', 'user')
    list_filter = ('asset_type', 'currency', 'user')
    search_fields = ('symbol', 'name')


@admin.register(Price)
class PriceAdmin(admin.ModelAdmin):
    list_display = ('security', 'date', 'close', 'source')
    list_filter = ('source',)
    ordering = ('-date',)


@admin.register(InvestmentTransaction)
class InvestmentTransactionAdmin(admin.ModelAdmin):
    list_display = ('date', 'account', 'kind', 'security', 'quantity', 'price', 'amount')
    list_filter = ('kind', 'account__user')
    ordering = ('-date',)
    readonly_fields = ('cash_transaction', 'created_at')

    def get_actions(self, request):
        # Bulk delete would skip InvestmentTransaction.delete() and orphan the
        # cash legs (and skip their balance reversal).
        actions = super().get_actions(request)
        actions.pop('delete_selected', None)
        return actions

    def delete_queryset(self, request, queryset):
        for obj in queryset:
            obj.delete()
