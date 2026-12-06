"""
Errors raised by fund rules.

A FundError is a refused write the person can fix (a fund is short, a name is
taken). It carries a stable `code` that clients branch on, a readable message,
and the numbers the UI needs to explain it, all as JSON-safe values (money as
decimal strings). config/exception_handler.py turns it into a 400 response
shaped `{"detail": ..., "code": ..., ...data}`.

A FundIntegrityError means an invariant failed after a write: a bug or a
balance changed outside the fund-aware code. The write is rolled back and the
details are logged, not shown, since they describe internal state.
"""
import logging

logger = logging.getLogger('funds')


class FundError(ValueError):
    def __init__(self, code, message, **data):
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data

    def as_dict(self):
        return {'detail': self.message, 'code': self.code, **self.data}


class FundIntegrityError(RuntimeError):
    code = 'funds_out_of_balance'

    def __init__(self, account, problems):
        self.account = account
        self.problems = problems
        super().__init__(f'Funds out of balance on account {account.pk}: {problems}')
        logger.error(
            'funds_out_of_balance account=%s problems=%s', account.pk, problems,
        )


class AppendOnlyError(Exception):
    """Raised when code tries to change or remove a fund allocation row."""
