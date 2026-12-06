from django.db.models import Count, ProtectedError, Q
from rest_framework import viewsets
from rest_framework.exceptions import ValidationError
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

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    def perform_destroy(self, instance):
        try:
            instance.delete()
        except ProtectedError:
            # FundAllocation rows PROTECT their account: fund history can't be
            # deleted with it, or the pockets it explains would lose their trail.
            if instance.fund_allocations.exists():
                raise ValidationError({
                    'detail': "This account has fund history, so it can't be deleted.",
                    'code': 'account_has_fund_history',
                })
            raise


class ValuationEntryViewSet(viewsets.ModelViewSet):
    """Hand-typed values for manually valued accounts (property, vehicle)."""
    serializer_class = ValuationEntrySerializer

    def get_queryset(self):
        queryset = ValuationEntry.objects.select_related('account').filter(account__user=self.request.user)
        account_id = uuid_param(self.request, 'account')
        if account_id:
            queryset = queryset.filter(account_id=account_id)
        return queryset
