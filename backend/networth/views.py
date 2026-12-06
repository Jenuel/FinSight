from datetime import date

from rest_framework.decorators import api_view, throttle_classes
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle

from config.throttles import ReportsRateThrottle
from .services import net_worth_series

INTERVALS = ('day', 'week', 'month')


def _parse_date(value, name):
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ValidationError({name: 'Use YYYY-MM-DD.'})


@api_view(['GET'])
@throttle_classes([UserRateThrottle, ReportsRateThrottle])
def net_worth(request):
    """
    GET /api/net-worth/?from=YYYY-MM-DD&to=YYYY-MM-DD&interval=month

    Per period end: assets, liabilities (as a positive amount owed) and net
    worth, all in the base currency. A point is `complete: false` when an
    account could not be converted for lack of an FX rate; `missing_rates`
    names the currency and the earliest date a rate is needed for.
    """
    interval = request.query_params.get('interval', 'month')
    if interval not in INTERVALS:
        raise ValidationError({'interval': f'One of {", ".join(INTERVALS)}.'})
    start = _parse_date(request.query_params.get('from'), 'from')
    end = _parse_date(request.query_params.get('to'), 'to')
    try:
        return Response(net_worth_series(request.user, start, end, interval))
    except ValueError as exc:
        raise ValidationError({'detail': str(exc)})
