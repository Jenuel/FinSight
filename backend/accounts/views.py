from django.db.models import Count, Q
from rest_framework import viewsets
from funds.idempotency import run_once
from .models import Account, ValuationEntry
from .query_params import uuid_param
from .serializers import AccountSerializer, ValuationEntrySerializer

class AccountViewSet(viewsets.ModelViewSet):
    """
    ViewSet for viewing and editing Accounts.
    """
    serializer_class = AccountSerializer

    def get_queryset(self):
        # IsAuthenticated is enforced globally (see REST_FRAMEWORK in settings),
        # so request.user is always a real user here. Scoping every read to the
        # owner is what makes object-level permissions implicit on detail routes.
        return Account.objects.filter(user=self.request.user).annotate(
            fund_count=Count('funds', filter=Q(funds__status='active'))
        )

    def create(self, request, *args, **kwargs):
        # A repeated save with the same `request_id` creates one account.
        return run_once(
            request, 'accounts.create',
            lambda: super(AccountViewSet, self).create(request, *args, **kwargs),
        )

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    def perform_destroy(self, instance):
        # Account.delete() removes the fund history too, keeps trade cash
        # legs and the other side of transfers on the remaining accounts.
        instance.delete()


class ValuationEntryViewSet(viewsets.ModelViewSet):
    """Hand-typed values for manually valued accounts (property, vehicle)."""
    serializer_class = ValuationEntrySerializer

    def get_queryset(self):
        queryset = ValuationEntry.objects.select_related('account').filter(account__user=self.request.user)
        account_id = uuid_param(self.request, 'account')
        if account_id:
            queryset = queryset.filter(account_id=account_id)
        return queryset
