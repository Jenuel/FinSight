from django.contrib import admin
from .models import Account, ValuationEntry

@admin.register(Account)
class AccountAdmin(admin.ModelAdmin):
    list_display = ('name', 'user', 'balance', 'opening_balance', 'opened_on', 'currency', 'account_type')
    list_filter = ('account_type', 'user', 'currency')
    search_fields = ('name', 'user__username', 'user__email')
    ordering = ('user', 'name')
    # balance is derived from transactions; editing it here would desync the
    # ledger. Use `manage.py verify_balances --fix` to repair a drifted balance.
    readonly_fields = ('balance', 'created_at', 'updated_at')

    def delete_queryset(self, request, queryset):
        # "Delete selected" would call QuerySet.delete(), skipping
        # Account.delete(), which removes an investment account's trades
        # together with their cash legs on the funding accounts.
        for obj in queryset:
            obj.delete()


@admin.register(ValuationEntry)
class ValuationEntryAdmin(admin.ModelAdmin):
    list_display = ('account', 'date', 'value', 'note')
    list_filter = ('account__user',)
    ordering = ('-date',)
