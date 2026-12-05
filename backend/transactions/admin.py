from django.contrib import admin
from .models import Transaction


@admin.register(Transaction)
class TransactionAdmin(admin.ModelAdmin):
    list_display = ('id', 'account', 'transaction_type', 'amount', 'category', 'transaction_date', 'transfer_role')
    list_filter = ('transaction_type', 'category', 'transaction_date', 'account__user')
    search_fields = ('category', 'description', 'account__name', 'account__user__username')
    ordering = ('-transaction_date', '-created_at')
    readonly_fields = ('created_at', 'updated_at', 'transfer_group', 'transfer_role')

    def get_actions(self, request):
        # The stock "delete selected" action calls QuerySet.delete(), which
        # skips Transaction.delete() and would leave balances wrong (and is
        # blocked by TransactionQuerySet anyway). Delete rows one at a time.
        actions = super().get_actions(request)
        actions.pop('delete_selected', None)
        return actions

    def delete_queryset(self, request, queryset):
        for obj in queryset:
            obj.delete()
