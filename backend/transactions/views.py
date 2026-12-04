import uuid

from rest_framework import viewsets, status, serializers
from rest_framework.exceptions import ValidationError, NotFound
from rest_framework.response import Response
from accounts.models import Account
from accounts.query_params import date_param, uuid_param
from .models import Transaction
from .serializers import TransactionSerializer, rate_book_from_context
from .services import create_transfer, delete_transfer, TransferError

class TransactionViewSet(viewsets.ModelViewSet):
    """
    ViewSet for viewing and editing Transactions.
    """
    serializer_class = TransactionSerializer

    def get_queryset(self):
        # select_related('account') because TransactionSerializer embeds
        # account_details; without it, listing N transactions costs N+1 queries.
        queryset = Transaction.objects.select_related('account').filter(
            account__user=self.request.user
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

        return queryset

    def perform_destroy(self, instance):
        if instance.transfer_role and not instance.is_orphaned_trade_leg:
            # A dict, not a bare string: DRF renders a bare string as a list
            # (`["..."]`), and every other error in the API is `{"detail": ...}`.
            raise ValidationError({
                'detail': 'This row is one side of a transfer or investment trade. Delete it through '
                '/api/transfers/ or /api/investment-transactions/ so every side goes together.'
            })
        instance.delete()


class TransferSerializer(serializers.Serializer):
    from_account = serializers.PrimaryKeyRelatedField(queryset=Account.objects.all())
    to_account = serializers.PrimaryKeyRelatedField(queryset=Account.objects.all())
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    to_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    fee = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    date = serializers.DateField()
    description = serializers.CharField(required=False, allow_blank=True, default='')

    def _owned(self, value):
        if value.user != self.context['request'].user:
            # Same message as a missing id: don't confirm another user's account exists.
            raise serializers.ValidationError('Account not found.')
        if value.valuation_mode != 'ledger':
            raise serializers.ValidationError(f'{value.name} is not a cash account.')
        return value

    def validate_from_account(self, value):
        return self._owned(value)

    def validate_to_account(self, value):
        return self._owned(value)


class TransferViewSet(viewsets.ViewSet):
    """
    POST   /api/transfers/          create a transfer (2 or 3 linked rows)
    DELETE /api/transfers/{group}/  delete every row of a transfer
    """

    def create(self, request):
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
