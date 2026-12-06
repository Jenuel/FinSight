"""
Project-wide DRF exception handler.

Fund rules are enforced deep in the ledger (Transaction.save() calls into
funds.services), so a FundError can surface from any endpoint that moves a
balance: transactions, transfers, trades, reconciliation closes. Mapping it
here, once, gives every one of them the same response:

    400 {"detail": "<readable message>", "code": "<stable code>", ...numbers}

A ClosedPeriodError (a write inside a closed reconciliation period) and a
FutureDateError (an entry dated in the future) are raised from the same place
and get the same shape.

Everything else falls through to DRF's default handler unchanged.
"""
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler

from funds.errors import FundError, FundIntegrityError
from transactions.models import ClosedPeriodError, FutureDateError


def exception_handler(exc, context):
    if isinstance(exc, (FundError, ClosedPeriodError, FutureDateError)):
        return Response(exc.as_dict(), status=status.HTTP_400_BAD_REQUEST)
    if isinstance(exc, FundIntegrityError):
        # Already logged with its details when raised; the client only learns
        # that nothing was saved.
        return Response(
            {
                'detail': 'Your funds would no longer add up to the account balance, so nothing was saved.',
                'code': exc.code,
            },
            status=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
    return drf_exception_handler(exc, context)
