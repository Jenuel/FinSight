"""
Project-wide list paging (settings.REST_FRAMEWORK['DEFAULT_PAGINATION_CLASS']).

Paging stays opt-in: a request with `?limit=` gets a page
({count, next, previous, results}); one without gets the plain array that
callers have always received. The plain array is capped, though. Sign-up is
open, so without a cap one account could fill its ledger and then make every
unpaged list serialize all of it, holding one of the few gunicorn workers per
request. Above the cap an unpaged request is refused with code `page_required`
and the caller pages instead; the web client always pages, so it never hits
the cap.
"""
from rest_framework.exceptions import ValidationError
from rest_framework.pagination import LimitOffsetPagination

# Most rows an unpaged list may return. Lists that stay small in practice
# (accounts, funds, securities) never get near it; a long ledger does.
MAX_UNPAGED_ROWS = 1000


class CappedLimitOffsetPagination(LimitOffsetPagination):
    default_limit = None
    max_limit = 200

    def paginate_queryset(self, queryset, request, view=None):
        if self.get_limit(request) is None:
            # One indexed probe, not a COUNT: is there a row past the cap?
            if queryset[MAX_UNPAGED_ROWS:MAX_UNPAGED_ROWS + 1].exists():
                raise ValidationError({
                    'detail': (
                        f'This list has more than {MAX_UNPAGED_ROWS} rows. Page through it with '
                        f'?limit= (up to {self.max_limit}) and ?offset=.'
                    ),
                    'code': 'page_required',
                })
            return None
        return super().paginate_queryset(stable_order(queryset), request, view)


def stable_order(queryset):
    """
    The queryset ordered with the primary key as the last tie-breaker.

    Offset paging over an order with ties (two prices on one date, two
    accounts with one name) lets the database return tied rows in a different
    order per query, so a row could show on two pages or on none. Every
    model's ordering ends in a column that can repeat, so `pk` is appended
    unless the order already includes it.
    """
    ordering = list(queryset.query.order_by) or list(queryset.model._meta.ordering)
    names = {str(field).lstrip('-') for field in ordering}
    if names & {'pk', 'id', queryset.model._meta.pk.name}:
        return queryset
    return queryset.order_by(*ordering, 'pk')
