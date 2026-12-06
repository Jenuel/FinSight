import uuid
from collections import OrderedDict
from decimal import Decimal

from django.db.models import CharField, Prefetch, Q
from django.db.models.functions import Cast
from rest_framework import viewsets, status, serializers
from rest_framework.exceptions import ValidationError, NotFound
from rest_framework.response import Response
from accounts.fields import OwnedAccountField
from accounts.query_params import date_param, uuid_param
from config.pagination import CappedLimitOffsetPagination
from funds.idempotency import run_once
from funds.serializers import OwnedFundField
from funds.services import live_allocations
from .models import Transaction
from .serializers import TransactionSerializer, rate_book_from_context
from .services import create_transfer, delete_transfer, TransferError

class TransactionPagination(CappedLimitOffsetPagination):
    """
    Opt-in paging, as on every list (config/pagination.py): a request that
    sends `?limit=` gets a page, one without gets the plain array, up to
    MAX_UNPAGED_ROWS rows. A page also carries `totals` across every matching
    row, unless the request sends `totals=false`.
    """

    def get_paginated_response(self, data, totals=None):
        body = OrderedDict([
            ('count', self.count),
            ('next', self.get_next_link()),
            ('previous', self.get_previous_link()),
            ('results', data),
        ])
        if totals is not None:
            body['totals'] = totals
        return Response(body)


class TransactionViewSet(viewsets.ModelViewSet):
    """
    ViewSet for viewing and editing Transactions.
    """
    serializer_class = TransactionSerializer
    pagination_class = TransactionPagination

    def get_queryset(self):
        # select_related('account') because TransactionSerializer embeds
        # account_details; without it, listing N transactions costs N+1 queries.
        queryset = Transaction.objects.select_related('account').filter(
            account__user=self.request.user
        ).prefetch_related(
            # The fund chip on each row, without a query per transaction.
            Prefetch('fund_allocations', queryset=live_allocations(), to_attr='live_fund_allocations')
        )

        # Query parameter filtering
        account_id = uuid_param(self.request, 'account')
        if account_id:
            queryset = queryset.filter(account_id=account_id)

        transaction_type = self.request.query_params.get('transaction_type')
        if transaction_type:
            queryset = queryset.filter(transaction_type=transaction_type)

        category = self.request.query_params.get('category')
        if category:
            queryset = queryset.filter(category__iexact=category)

        start_date = date_param(self.request, 'start_date')
        if start_date:
            queryset = queryset.filter(transaction_date__gte=start_date)

        end_date = date_param(self.request, 'end_date')
        if end_date:
            queryset = queryset.filter(transaction_date__lte=end_date)

        entry_type = self.request.query_params.get('entry_type')
        if entry_type:
            queryset = queryset.filter(entry_type=entry_type)

        reconciliation_status = self.request.query_params.get('reconciliation_status')
        if reconciliation_status:
            queryset = queryset.filter(reconciliation_status=reconciliation_status)

        reconciliation_session = uuid_param(self.request, 'reconciliation_session')
        if reconciliation_session:
            queryset = queryset.filter(reconciliation_session_id=reconciliation_session)

        is_adjustment = self.request.query_params.get('is_adjustment')
        if is_adjustment is not None:
            queryset = queryset.filter(is_adjustment=is_adjustment.lower() in ('true', '1', 't'))

        is_backdated = self.request.query_params.get('is_backdated')
        if is_backdated is not None:
            queryset = queryset.filter(is_backdated=is_backdated.lower() in ('true', '1', 't'))

        transfer_group = uuid_param(self.request, 'transfer_group')
        if transfer_group:
            queryset = queryset.filter(transfer_group=transfer_group)

        # Income and spending only: no transfer legs, no trade legs, no
        # reconciliation adjustments. A transfer fee is real spending, so it stays.
        cashflow = self.request.query_params.get('cashflow')
        if cashflow is not None and cashflow.lower() in ('true', '1', 't'):
            queryset = queryset.exclude(transfer_role__in=Transaction.NON_CASHFLOW_ROLES).exclude(is_adjustment=True)

        search = (self.request.query_params.get('search') or '').strip()
        if search:
            # The amount is matched as text so "1,250" and "1250" both find
            # 1250.00, the way the client's own search box always worked.
            queryset = queryset.annotate(amount_text=Cast('amount', CharField())).filter(
                Q(description__icontains=search)
                | Q(category__icontains=search)
                | Q(amount_text__icontains=search.replace(',', ''))
            )

        # `-id` breaks ties so rows sharing a date and creation time keep one
        # order between pages; otherwise a row could show on two pages or none.
        return queryset.order_by('-transaction_date', '-created_at', '-id')

    def create(self, request, *args, **kwargs):
        # A repeated save with the same `request_id` records once.
        return run_once(
            request, 'transactions.create',
            lambda: super(TransactionViewSet, self).create(request, *args, **kwargs),
        )

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        page = self.paginate_queryset(queryset)
        if page is None:
            serializer = self.get_serializer(queryset, many=True)
            return Response(serializer.data)
        serializer = self.get_serializer(page, many=True)
        # Totals read every matching row, so a client loading the whole
        # history page by page skips them rather than paying that per page.
        wants_totals = request.query_params.get('totals', '').lower() not in ('false', '0', 'f')
        totals = self._totals(queryset) if wants_totals else None
        return self.paginator.get_paginated_response(serializer.data, totals)

    def _totals(self, queryset):
        """
        Income and spending across every row that matches the filters, not only
        this page, in the base currency (requirement LIST-07). Transfer and trade
        legs and adjustments are left out, as on the transactions page.

        A row whose currency has no FX rate on or before its date can't be
        converted. It is counted in `missing_rates` instead of being treated as
        0, so the client can say the totals are incomplete.
        """
        book = rate_book_from_context(self.get_serializer_context())
        income = Decimal('0')
        expense = Decimal('0')
        missing = 0
        rows = (
            queryset.exclude(transfer_role__in=Transaction.NON_CASHFLOW_ROLES)
            .exclude(is_adjustment=True)
            .values_list('transaction_type', 'amount', 'account__currency', 'transaction_date')
        )
        for kind, amount, currency, on_date in rows:
            value = book.try_convert(amount, currency, on_date) if book else None
            if value is None:
                missing += 1
            elif kind == 'income':
                income += value
            else:
                expense += value
        cent = Decimal('0.01')
        return {
            'income': str(income.quantize(cent)),
            'expense': str(expense.quantize(cent)),
            'net': str((income - expense).quantize(cent)),
            'missing_rates': missing,
        }

    def perform_destroy(self, instance):
        if instance.transfer_role and not (instance.is_orphaned_trade_leg or instance.is_orphaned_transfer_leg):
            # A dict, not a bare string: DRF renders a bare string as a list
            # (`["..."]`), and every other error in the API is `{"detail": ...}`.
            raise ValidationError({
                'detail': 'This row is one side of a transfer or investment trade. Delete it through '
                '/api/transfers/ or /api/investment-transactions/ so every side goes together.'
            })
        if instance.transfer_role:
            # An orphaned leg: removing it undoes something recorded, as
            # deleting a whole transfer or trade does, so funds never refuse it.
            instance.allow_unassigned_short = True
        deleted, _ = instance.delete()
        if not deleted:
            # Another request (a second tab, a retried DELETE) removed it
            # between our lookup and the delete's row lock.
            raise NotFound()


class TransferSerializer(serializers.Serializer):
    # Scoped to the caller's accounts: another user's id reads as missing.
    from_account = OwnedAccountField()
    to_account = OwnedAccountField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    to_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    fee = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    date = serializers.DateField()
    description = serializers.CharField(required=False, allow_blank=True, default='')
    # The pocket each leg uses on an account with funds; null or left out is
    # Unassigned. The fee comes from the same pocket as the money sent.
    from_fund = OwnedFundField(required=False, allow_null=True, default=None)
    to_fund = OwnedFundField(required=False, allow_null=True, default=None)

    def _cash(self, value):
        if value.valuation_mode != 'ledger':
            raise serializers.ValidationError(f'{value.name} is not a cash account.')
        return value

    def validate_from_account(self, value):
        return self._cash(value)

    def validate_to_account(self, value):
        return self._cash(value)


class TransferViewSet(viewsets.ViewSet):
    """
    POST   /api/transfers/          create a transfer (2 or 3 linked rows)
    DELETE /api/transfers/{group}/  delete every row of a transfer
    """

    def create(self, request):
        return run_once(request, 'transfers.create', lambda: self._create(request))

    def _create(self, request):
        serializer = TransferSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            group, rows = create_transfer(
                from_account=data['from_account'],
                to_account=data['to_account'],
                amount=data['amount'],
                to_amount=data.get('to_amount'),
                fee=data.get('fee'),
                on_date=data['date'],
                description=data.get('description', ''),
                from_fund=data['from_fund'],
                to_fund=data['to_fund'],
            )
        except TransferError as exc:
            raise ValidationError({'detail': str(exc)})
        context = {'request': request}
        return Response(
            {
                'transfer_group': str(group),
                'transactions': TransactionSerializer(rows, many=True, context=context).data,
            },
            status=status.HTTP_201_CREATED,
        )

    def destroy(self, request, pk=None):
        try:
            group = uuid.UUID(str(pk))
        except ValueError:
            raise NotFound()
        if not delete_transfer(request.user, group):
            raise NotFound()
        return Response(status=status.HTTP_204_NO_CONTENT)
