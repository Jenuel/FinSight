from django.contrib import admin
from .models import Fund, FundAllocation


@admin.register(Fund)
class FundAdmin(admin.ModelAdmin):
    list_display = ('name', 'account', 'balance', 'status', 'sort_order')
    list_filter = ('status', 'account__user')
    search_fields = ('name', 'account__name')
    # Read-only. Funds change only through funds.services (the API), which
    # locks the account and checks the invariants; an admin save writes the
    # whole row, including a possibly stale cached balance.
    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(FundAllocation)
class FundAllocationAdmin(admin.ModelAdmin):
    """Read-only: the fund ledger is append-only."""
    list_display = ('created_at', 'account', 'fund', 'amount', 'kind', 'balance_after', 'note')
    list_filter = ('kind', 'account__user')
    ordering = ('-created_at', '-seq')

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
