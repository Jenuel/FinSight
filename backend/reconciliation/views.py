from django.db import transaction
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from accounts.models import Account
from accounts.query_params import uuid_param
from .models import AlreadyClosedError, OverlapError, ReconciliationSession, ReopenError
from .serializers import ReconciliationSessionSerializer, ReconciliationCloseSerializer

ALREADY_CLOSED = 'This reconciliation session is already closed.'


class ReconciliationSessionViewSet(viewsets.ModelViewSet):
    """
    ViewSet for viewing and editing Reconciliation Sessions.

    An open session can be edited or discarded. A closed one is a record:
    its expected balance, variance and adjustment were booked against its
    period and opening balance, so changing or deleting it afterwards would
    leave those results describing a period that no longer exists. The
    transactions in its period are locked too (ClosedPeriodError). To change
    either, reopen it (POST .../reopen/), which undoes the close.
    """
    serializer_class = ReconciliationSessionSerializer

    def get_queryset(self):
        queryset = ReconciliationSession.objects.select_related('account').filter(
            account__user=self.request.user
        )

        # Query parameter filtering
        account_id = uuid_param(self.request, 'account')
        if account_id:
            queryset = queryset.filter(account_id=account_id)

        status_param = self.request.query_params.get('status')
        if status_param:
            queryset = queryset.filter(status=status_param)

        return queryset

    def _save_as_only_open_session(self, serializer):
        # REC-08: an account has at most one open session. The account row is
        # locked so two concurrent creates (a double-submit) can't both pass
        # the check.
        data, instance = serializer.validated_data, serializer.instance
        account = data.get('account') or instance.account
        start = data.get('period_start', getattr(instance, 'period_start', None))
        end = data['period_end'] if 'period_end' in data else getattr(instance, 'period_end', None)
        with transaction.atomic():
            account = Account.objects.select_for_update().get(pk=account.pk)
            others = ReconciliationSession.objects.filter(account=account, status='open')
            if instance is not None:
                others = others.exclude(pk=instance.pk)
            if others.exists():
                # A list, like the serializer's own field errors.
                raise ValidationError({
                    'account': [f'{account.name} already has an open reconciliation. Close or discard it first.']
                })
            # A period that shares a day with a closed one would book that
            # day's variance a second time.
            done = ReconciliationSession.closed_overlapping(account, start, end).order_by('-period_end').first()
            if done is not None:
                raise ValidationError({
                    'period_start': [
                        f'{account.name} is already reconciled from {done.period_start.isoformat()} '
                        f'to {done.period_end.isoformat()}. Start the new period after '
                        f'{done.period_end.isoformat()}.'
                    ]
                })
            # The opening is the ledger's, never the client's (see
            # ReconciliationSession.ledger_balance_before); close() reads it
            # again, so this is what the session shows while it is open.
            serializer.save(opening_balance=ReconciliationSession.ledger_balance_before(account, start))

    def perform_create(self, serializer):
        self._save_as_only_open_session(serializer)

    def perform_update(self, serializer):
        if serializer.instance.status == 'closed':
            raise ValidationError({'detail': 'This reconciliation session is closed and can no longer be changed.'})
        self._save_as_only_open_session(serializer)

    def perform_destroy(self, instance):
        if instance.status == 'closed':
            raise ValidationError({'detail': 'This reconciliation session is closed and can no longer be deleted.'})
        instance.delete()

    @action(detail=True, methods=['POST'])
    def close(self, request, pk=None):
        session = self.get_object()
        if session.status == 'closed':
            raise ValidationError({'detail': ALREADY_CLOSED})

        serializer = ReconciliationCloseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        actual_balance = serializer.validated_data['actual_balance']

        try:
            session.close(actual_balance)
        except AlreadyClosedError:
            raise ValidationError({'detail': ALREADY_CLOSED})
        except OverlapError as exc:
            raise ValidationError({'detail': str(exc)})

        # Reload session to get computed values
        session.refresh_from_db()
        return Response(self.get_serializer(session).data)

    @action(detail=True, methods=['POST'])
    def reopen(self, request, pk=None):
        """
        Undo a close (the account's latest closed session only): its
        adjustment is deleted and its period's rows go back to pending, so
        entries in the period can be changed and the session closed again.
        """
        session = self.get_object()
        try:
            session.reopen()
        except ReopenError as exc:
            raise ValidationError({'detail': str(exc)})
        return Response(self.get_serializer(session).data)
