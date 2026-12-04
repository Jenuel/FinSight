"""
Parsing for list-endpoint filters.

Passing a raw query string straight into a queryset filter on a UUID or date
column makes Django raise its own `ValidationError` when the value is
malformed (`?account=abc`, `?start_date=yesterday`). DRF doesn't catch that
one, so the request ended as a 500. Parsing here first turns a bad filter into
a 400 that names the parameter.
"""
import uuid
from datetime import date

from rest_framework.exceptions import ValidationError


def uuid_param(request, name):
    """The UUID in `?name=`, None when absent or empty, or a 400 when malformed."""
    raw = request.query_params.get(name)
    if not raw:
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        raise ValidationError({name: f'{raw!r} is not a valid ID.'})


def date_param(request, name):
    """The date in `?name=YYYY-MM-DD`, None when absent or empty, or a 400 when malformed."""
    raw = request.query_params.get(name)
    if not raw:
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        raise ValidationError({name: 'Use YYYY-MM-DD.'})
