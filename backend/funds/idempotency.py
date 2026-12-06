"""
Idempotent saves: a client sends `request_id` (a UUID it generates per save)
with a create, and a repeat of the same id gets the first response back
instead of writing again. A double click or a retry after a dropped
connection then can't spend twice.

The id is stored in the same database transaction as the write. If the write
fails, the id is rolled back with it and the client may retry with it. Two
concurrent requests with one id serialise on the unique index: the second
waits for the first to commit, then reads its stored response.
"""
import uuid

from django.db import IntegrityError, transaction as db_transaction
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from .models import IdempotencyRecord


class _Refused(Exception):
    def __init__(self, response):
        self.response = response


def request_id_from(request):
    raw = request.data.get('request_id') if hasattr(request.data, 'get') else None
    if raw in (None, ''):
        return None
    try:
        return uuid.UUID(str(raw))
    except ValueError:
        raise ValidationError({'request_id': ['Must be a UUID.']})


def run_once(request, scope, write):
    """Run `write()` (which returns a Response) once per request id; replay its response for repeats."""
    key = request_id_from(request)
    if key is None:
        return write()
    try:
        with db_transaction.atomic():
            record = IdempotencyRecord.objects.create(user=request.user, key=key, scope=scope)
            response = write()
            if response.status_code >= 400:
                # Not a completed write: free the id for a retry.
                raise _Refused(response)
            record.status_code = response.status_code
            record.response = response.data
            record.save(update_fields=['status_code', 'response'])
            return response
    except _Refused as refused:
        return refused.response
    except IntegrityError:
        record = IdempotencyRecord.objects.filter(user=request.user, key=key).first()
        if record is None:
            raise
    if record.scope != scope:
        raise ValidationError({'request_id': ['This request id was already used for a different action.']})
    response = Response(record.response, status=record.status_code)
    response['Idempotent-Replayed'] = 'true'
    return response
