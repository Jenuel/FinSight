"""
Funds API.

    GET    /api/funds/?account=&status=      funds (plain array)
    POST   /api/funds/                       start a fund (optionally with money from Unassigned)
    PATCH  /api/funds/{id}/                  rename, recolour, reorder
    DELETE /api/funds/{id}/                  only a fund that never held money
    POST   /api/funds/{id}/archive/          archive (optionally emptying it to Unassigned first)
    POST   /api/funds/move/                  move money between two pockets of one account
    GET    /api/funds/overview/?account=     the Funds page: balance, funds, Unassigned, sum check
    GET    /api/fund-allocations/?account=   the fund ledger ("passbook entries")

Every write goes through funds.services, which locks the account and checks
the fund invariants before commit. Creates and moves accept a client
`request_id` so a repeated save records once (funds.idempotency).
"""
from django.db.models import Exists, OuterRef
from django.shortcuts import get_object_or_404
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.pagination import LimitOffsetPagination
from rest_framework.response import Response

from accounts.models import Account
from accounts.query_params import uuid_param
from .idempotency import run_once
from .models import Fund, FundAllocation
from .money import money_str
from .serializers import (
    FundAllocationSerializer,
    FundArchiveSerializer,
    FundCreateSerializer,
    FundMoveSerializer,
    FundSerializer,
    FundUpdateSerializer,
)
from . import services


def owned_account(request, *, required=True):
    account_id = uuid_param(request, 'account')
    if account_id is None:
        if required:
            raise ValidationError({'account': 'This parameter is required.'})
        return None
    return get_object_or_404(Account, pk=account_id, user=request.user)


class FundViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    serializer_class = FundSerializer

    def get_queryset(self):
        queryset = (
            Fund.objects.filter(account__user=self.request.user)
            .annotate(has_history=Exists(FundAllocation.objects.filter(fund=OuterRef('pk'))))
        )
        account_id = uuid_param(self.request, 'account')
        if account_id:
            queryset = queryset.filter(account_id=account_id)
        fund_status = self.request.query_params.get('status')
        if fund_status:
            queryset = queryset.filter(status=fund_status)
        return queryset

    def create(self, request, *args, **kwargs):
        def write():
            serializer = FundCreateSerializer(data=request.data, context={'request': request})
            serializer.is_valid(raise_exception=True)
            data = serializer.validated_data
            fund = services.create_fund(
                data['account'],
                name=data['name'],
                color=data['color'],
                starting_amount=data['starting_amount'],
            )
            return Response(FundSerializer(fund).data, status=status.HTTP_201_CREATED)

        return run_once(request, 'funds.create', write)

    def update(self, request, *args, **kwargs):
        fund = self.get_object()
        serializer = FundUpdateSerializer(data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        fund = services.update_fund(fund, **serializer.validated_data)
        return Response(FundSerializer(fund).data)

    def partial_update(self, request, *args, **kwargs):
        return self.update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        services.delete_fund(self.get_object())
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['POST'])
    def archive(self, request, pk=None):
        fund = self.get_object()
        serializer = FundArchiveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        fund = services.archive_fund(fund, **serializer.validated_data)
        return Response(FundSerializer(fund).data)

    @action(detail=False, methods=['POST'])
    def move(self, request):
        def write():
            serializer = FundMoveSerializer(data=request.data, context={'request': request})
            serializer.is_valid(raise_exception=True)
            data = serializer.validated_data
            group_id, rows = services.move_between(
                data['account'],
                from_fund=data['from_fund'],
                to_fund=data['to_fund'],
                amount=data['amount'],
                note=data['note'],
            )
            account = data['account']
            account.refresh_from_db()
            return Response(
                {
                    'group_id': str(group_id),
                    'allocations': FundAllocationSerializer(rows, many=True).data,
                    'unassigned': money_str(services.unassigned_of(account)),
                },
                status=status.HTTP_201_CREATED,
            )

        return run_once(request, 'funds.move', write)

    @action(detail=False, methods=['GET'])
    def overview(self, request):
        account = owned_account(request)
        include_archived = request.query_params.get('include_archived', '').lower() in ('true', '1', 't')
        funds = list(self.get_queryset().filter(account=account))
        funds_total = sum((f.balance for f in funds), services.ZERO)
        unassigned = account.balance - funds_total
        shown = [f for f in funds if include_archived or f.is_active]

        cards = []
        for fund in shown:
            card = FundSerializer(fund).data
            last = (
                FundAllocation.objects.filter(fund=fund)
                .select_related('fund', 'transaction')
                .order_by('-seq')
                .first()
            )
            card['last_activity'] = None if last is None else {
                'date': FundAllocationSerializer().get_date(last),
                'particulars': FundAllocationSerializer().get_particulars(last),
                'amount': money_str(last.amount),
            }
            cards.append(card)

        return Response({
            'account': {
                'id': str(account.pk),
                'name': account.name,
                'account_type': account.account_type,
                'currency': account.currency,
                'balance': money_str(account.balance),
            },
            'funds_eligible': account.funds_eligible,
            'funds_enabled': account.funds_enabled,
            'fund_count': sum(1 for f in funds if f.is_active),
            'funds_total': money_str(funds_total),
            'unassigned': money_str(unassigned),
            # The "Balanced" stamp: funds + Unassigned = balance holds by
            # construction, so what can fail is Unassigned dropping below zero
            # after a balance changed outside the fund-aware code.
            'balanced': unassigned >= 0,
            'out_of_balance_by': None if unassigned >= 0 else money_str(-unassigned),
            'funds': cards,
        })


class FundLedgerPagination(LimitOffsetPagination):
    """Opt-in paging, as for transactions: without `?limit=` the whole ledger comes back as a plain array."""
    default_limit = None
    max_limit = 200


class FundAllocationViewSet(viewsets.ReadOnlyModelViewSet):
    """
    The fund ledger, newest first. Filters: `account`, `fund` (an id, or
    `unassigned`), `group_id`, `transaction`, `kind`.
    """
    serializer_class = FundAllocationSerializer
    pagination_class = FundLedgerPagination

    def get_queryset(self):
        queryset = FundAllocation.objects.select_related('fund', 'transaction').filter(
            account__user=self.request.user
        )
        account_id = uuid_param(self.request, 'account')
        if account_id:
            queryset = queryset.filter(account_id=account_id)
        if self.request.query_params.get('fund') == 'unassigned':
            queryset = queryset.filter(fund__isnull=True)
        else:
            fund_id = uuid_param(self.request, 'fund')
            if fund_id:
                queryset = queryset.filter(fund_id=fund_id)
        for name in ('group_id', 'transaction'):
            value = uuid_param(self.request, name)
            if value:
                queryset = queryset.filter(**{name: value})
        kind = self.request.query_params.get('kind')
        if kind:
            queryset = queryset.filter(kind=kind)
        if account_id:
            # The exact write order on the account.
            return queryset.order_by('-seq')
        # Across accounts the timestamp comes first; `-id` breaks the last
        # ties so paging is stable.
        return queryset.order_by('-created_at', '-seq', '-id')
