# Functional requirements

What FinSight must do, as numbered requirements by area, plus the product decisions still open. Behaviour and data rules only, no visual design.
Read this when building or changing a feature, to check the expected behaviour. What is currently missing or broken is tracked in [known-issues](known-issues.md), not here.

## 1. Access and session (AUTH)
| ID | Requirement |
|---|---|
| AUTH-01 | A visitor who is not signed in sees only the sign-in screen. No finance data is loaded or shown. |
| AUTH-02 | In API mode, a user signs in with email and password through Clerk. |
| AUTH-03 | In API mode, a new user signs up with name, email and password, then confirms an emailed one-time code. |
| AUTH-04 | Sign-in and sign-up errors from the auth provider are shown to the user. |
| AUTH-05 | In local mode, a one-click demo sign-in is offered, with no credentials. |
| AUTH-06 | The demo sign-in opens a seeded guest workspace. Guest data never goes to the API, even when the build uses API mode. |
| AUTH-07 | Sign-out clears the local session and ends the Clerk session if one exists, then returns the user to sign-in. |
| AUTH-08 | A signed-in session survives a page reload. |
| AUTH-09 | Every API request carries the signed-in user's token. An expired session leads the user back to sign-in instead of failing silently. |
| AUTH-10 | A user can reset a forgotten password with a code emailed to them. (Decision 7) |

## 2. Data source and modes (MODE)
| ID | Requirement |
|---|---|
| MODE-01 | The build selects API mode (Django backend, Clerk sign-in) or local mode (browser storage) through `NEXT_PUBLIC_DATA_SOURCE`. Local is the default. |
| MODE-02 | Local mode seeds demo data on first load and saves every change to browser storage. |
| MODE-03 | The API base URL is set per deployment and must include `/api`. |
| MODE-04 | Every feature works the same way in both modes. The only difference is where the data is stored. |
| MODE-05 | When data is stored only in the browser (local build or guest demo), every screen says so and warns against using it for real finances. |
| MODE-06 | Data saved by an older version of local mode still loads. |

## 3. Navigation and app shell (NAV)
| ID | Requirement |
|---|---|
| NAV-01 | The app has eight sections: Dashboard, Accounts, Transactions, Net Worth, Investments, Analytics, Reconcile, and Data & settings. |
| NAV-02 | The Accounts and Transactions sections show how many items they contain. |
| NAV-03 | Every section is reachable on a small screen. |
| NAV-04 | Signing in opens the Dashboard. |
| NAV-05 | Selecting the app name or logo returns to the Dashboard. |
| NAV-06 | Logging a transaction is available from every section. |
| NAV-07 | Pressing `N` opens the quick log from any section, but not while the user is typing in a field. |
| NAV-08 | The signed-in user's email (or the demo label) is shown, with a sign-out control. |
| NAV-09 | The shell shows the user's net worth in PHP, and links to the Net Worth section when some accounts can't be converted. |

## 4. Accounts (ACC)
| ID | Requirement |
|---|---|
| ACC-01 | The user can create an account with a name (required), a type, a currency, an opening date, an opening balance, a colour and an icon. Types: checking, savings, e-wallet, cash, credit card, loan, investment, property, vehicle, other asset. |
| ACC-02 | The user can pick a known bank or e-wallet from a preset list, which fills in the name, type, colour and icon. |
| ACC-03 | Typing an account name suggests a type and icon. |
| ACC-04 | The user can edit an account's name, type, colour and icon. A type change that would change how the account is valued is refused once it has activity, and a switch between something owned and something owed is refused once it has activity or a balance (decision 15). |
| ACC-05 | Each account has a currency (default PHP), and every amount for that account is shown in it. |
| ACC-06 | A cash account's balance never changes silently. Changing it goes through reconciliation (REC-11), so the history stays correct. |
| ACC-07 | Deleting an account requires the user to type its exact name. Its transactions, valuations, trades and funds go with it (decision 16). Transfers with other accounts stay there as one-sided entries (decision 17). |
| ACC-08 | The accounts list shows each account's name, type, currency, current value, colour and icon, with an empty state and an add action when there are none. Foreign-currency accounts also show the PHP value, or that a rate is missing. |
| ACC-09 | The accounts page shows net worth, total assets and total owed in PHP, plus a subtotal per account type, and says how many accounts are left out for a missing FX rate. |
| ACC-10 | Credit cards and loans are liabilities. Their balance is entered and shown as a negative amount owed, and the form explains the sign. |
| ACC-11 | An account's currency cannot change once it has transactions, valuations or trades. |
| ACC-12 | Property, vehicle and other-asset accounts are valued by hand. The opening amount becomes the first valuation, and editing the value records a new dated valuation. |
| ACC-13 | Investment accounts start empty. Their value comes from holdings. |

## 5. Logging transactions (TXN)
| ID | Requirement |
|---|---|
| TXN-01 | Quick log accepts one line of free text, for example `50 food for lunch on Jun 1` or `+4500 salary from checking`. |
| TXN-02 | A leading `+` means income. An unsigned amount means expense. |
| TXN-03 | Before saving, the user sees a live preview of the parsed type, amount (in the account's currency), category, date and account. Invalid input shows the expected format. |
| TXN-04 | The parser reads a month and day as a date (the most recent such day that isn't in the future; decision 4), an account name, and a category from a keyword or category name. Anything else falls back to "Other". |
| TXN-05 | An amount must be a positive number no greater than 1,000,000. |
| TXN-05a | An entry can't be dated in the future (decision 14). |
| TXN-06 | A manual form creates a transaction with account, type, category, amount, optional description and date (default today). |
| TXN-07 | Category choices match the transaction type. |
| TXN-08 | The user can edit an existing transaction's amount, type, category, account, date and description. |
| TXN-09 | Deleting a transaction asks for confirmation first. |
| TXN-10 | After a successful save, the form closes and resets, and the new transaction and its effect on balances appear without a page reload. |
| TXN-11 | A transaction can only be logged against a cash account, and cannot be saved without one. |

## 6. Transfers (XFER)
| ID | Requirement |
|---|---|
| XFER-01 | The user can move money between two of their own cash accounts, with an amount, date and optional note. |
| XFER-02 | Paying a credit card is a transfer to the card account and reduces the amount owed; the dialog says so. |
| XFER-03 | Between accounts in different currencies, the user enters the amount received. The rate actually received is shown and stored as fact. |
| XFER-04 | An optional fee is recorded as spending (Fees category) on the sending account. |
| XFER-05 | Transfers are not income or spending: every income, expense and cash-flow total leaves them out. |
| XFER-06 | Transfer rows are labelled in the list, and deleting any row deletes the whole transfer after a confirmation that says how many rows go. |
| XFER-07 | One side of a transfer cannot be edited or deleted on its own. |

## 7. Transaction list (LIST)
| ID | Requirement |
|---|---|
| LIST-01 | Transactions are listed newest first. |
| LIST-02 | Free-text search matches the description, the amount and the category. |
| LIST-03 | The list can be filtered by type: all, income or expense. |
| LIST-04 | The list can be filtered by account. |
| LIST-05 | The list can be filtered by category. |
| LIST-06 | Filters combine. One action clears them all, and the list shows when any filter is active. |
| LIST-07 | The income, expense and net totals describe the filtered list. (Decision 5) |
| LIST-08 | When filters match nothing, the list shows a no-matches state with actions to clear the filters or log a transaction. |
| LIST-09 | Deleting a transaction updates the list and the totals. |
| LIST-10 | The list stays usable with a large number of transactions: it loads from the server a page at a time, and its totals still cover every matching row. (Decision 7) |
| LIST-11 | Each amount is shown in its account's currency. |
| LIST-12 | The cash side of an investment trade is labelled as a trade and can only be removed from the Investments section. |

## 8. Dashboard (DASH)
| ID | Requirement |
|---|---|
| DASH-01 | Shows income and expense totals in PHP for the current calendar month or the trailing 30 days, switchable. Transfers and trades are left out. |
| DASH-02 | Shows cash on hand across cash accounts in PHP; credit cards and loans count negative. |
| DASH-03 | Shows how value is spread across accounts. |
| DASH-04 | Shows recent transactions across all accounts, or an empty state. |
| DASH-05 | All figures update straight after any change. |
| DASH-06 | When transactions can't be converted to PHP for lack of an FX rate, says how many were left out. |

## 9. Analytics (AN)
| ID | Requirement |
|---|---|
| AN-01 | Shows spending by category for a chosen month, with previous/next month navigation. |
| AN-02 | Shows a ranked list of top spending categories. |
| AN-03 | Shows the largest expenses. |
| AN-04 | Shows money in and out over time, grouped by day, month or year. |
| AN-05 | Shows income and expenses side by side for each period. |
| AN-06 | Shows the change in spending and in balance against the previous period, and whether it is good or bad for the user (lower spending is good). |
| AN-07 | Shows cash balance history by day, month or year, ending at the current cash total. |
| AN-08 | The category breakdown and the summary can each be set to a different month. |
| AN-09 | With no data for the chosen range, the chart area shows a message instead of an empty chart. |
| AN-10 | Every figure is in PHP, converted at each transaction's date; income and spending leave out transfers and trades. |

## 10. Multi-currency (FX)
| ID | Requirement |
|---|---|
| FX-01 | The user can add an exchange rate: a currency, a date and how many PHP one unit was worth. The form suggests the currencies the user's accounts and securities use. |
| FX-02 | The user can see (newest first) and delete their rates. |
| FX-03 | A duplicate rate (same currency and date), a PHP rate, or a rate of zero or less is refused with a message. |
| FX-04 | Conversions use the latest rate on or before the date. When none exists the app never guesses: the amount is left out and the user is told which currency and date need a rate. |
| FX-05 | Selecting a missing-rate notice fills in the rate form with that currency and date. |
| FX-06 | Rates can be fetched automatically. (Out of scope for now: rates are manual.) |

## 11. Net worth (NW)
| ID | Requirement |
|---|---|
| NW-01 | Shows net worth, total assets and total owed in PHP as of today. |
| NW-02 | Shows net worth at each month end over 6 months, 1 year or all time, with the change over the range. |
| NW-03 | Months where some account could not be converted are marked incomplete, on the chart and in the table. |
| NW-04 | The same series is available as a table. |
| NW-05 | Shows each account's value today in its own currency and in PHP, grouped into assets and amounts owed, with how it is valued. |
| NW-06 | The user can add a dated value (one per date) for a property, vehicle or other asset, with an optional note, and delete past values. The latest value on or before a date is used. |
| NW-07 | Ledger accounts count from their opening date with their opening balance. |

## 12. Investments (INV)
| ID | Requirement |
|---|---|
| INV-01 | The user can add a security with symbol, name, exchange, asset type (ETF, stock, fund, bond, crypto, other) and currency. A duplicate symbol on the same exchange is refused. |
| INV-02 | The user can delete a security that has no trades. |
| INV-03 | The user can record a buy or sell (units, price per unit, fees, date) or a dividend (amount received), seeing the total cost or net proceeds before saving. |
| INV-04 | A trade can move cash in or out of a chosen cash account in the same step; with different currencies the user enters the cash amount. The cash side of a buy or sell is not spending; a dividend is income. |
| INV-05 | Selling more units than were held on that date is refused, and so is a back-dated sell that would leave a later sell short. Holdings never go negative. |
| INV-06 | Holdings show units, average cost, latest price and its date, market value, unrealized gain, realized gain, dividends and the PHP value. |
| INV-07 | The user can add and delete closing prices per security and date. Without a typed price, the latest trade price is used and labelled as such. |
| INV-08 | Total market value is shown in PHP, with a warning when a holding needs an FX rate. |
| INV-09 | Trades are listed newest first and can be deleted, which also reverses their cash side. Trades cannot be edited (decision 9). Deleting a whole investment account keeps its trades' cash side on the cash accounts (decision 11). |
| INV-10 | Investment accounts count in net worth at market value on each date. |
| INV-11 | Prices can be fetched automatically. (Out of scope for now: prices are manual.) |

## 13. Reconciliation (REC)
| ID | Requirement |
|---|---|
| REC-01 | The user can start a reconciliation for one account over a chosen period. |
| REC-02 | The opening balance is the ledger balance the day before the period starts, so it equals the last closed statement when the periods are back to back, and a skipped stretch is never booked again as an adjustment. A period can't overlap a closed one; the start date is suggested as the day after the last closed period. |
| REC-03 | While a session is open, the expected balance from the ledger is shown. |
| REC-04 | The user enters the statement balance; the variance updates while typing, with a plain-language note of the adjustment that will be booked. |
| REC-05 | The period's pending transactions are listed, so a missing entry can be spotted before closing. |
| REC-06 | Closing asks for confirmation naming the exact adjustment amount and direction. |
| REC-07 | Closing marks the period's transactions cleared. An adjustment is booked only when the variance is not zero. |
| REC-08 | An account has at most one open session, and the UI shows it. |
| REC-09 | Past sessions are listed with period, opening, expected, actual, variance and closed date. |
| REC-10 | Transactions show their reconciliation status (pending, cleared, adjusted) and whether they are adjustments. |
| REC-11 | Changing an account's balance uses the reconciliation flow. |
| REC-12 | Adjustments made by reconciliation are labelled as adjustments, not as ordinary entries. |
| REC-13 | After a close the ledger matches the statement: the expected balance counts every row in the period, back-dated rows and adjustments included (decision 10). |
| REC-14 | A closed period is locked: money in it can't be added, changed or deleted, and its adjustment can't be edited. Words and categories can still change (decision 12). |
| REC-15 | The latest closed session of an account can be reopened. Reopening deletes its adjustment and sets its rows back to pending. |

## 14. Data sync and integrity (DATA)
| ID | Requirement |
|---|---|
| DATA-01 | After startup, accounts, transactions, categories, FX rates, valuations, securities, prices, trades and reconciliations are available to every section. |
| DATA-02 | After any change, balances and values come from the source of truth: the server in API mode, the stored ledger in local mode. |
| DATA-03 | Every field the client needs from the API is mapped into the UI model. |
| DATA-04 | Money from the API is parsed exactly from decimal strings, never with `parseFloat`. |
| DATA-05 | Dates are sent as calendar dates (`YYYY-MM-DD`). |
| DATA-06 | The balance is never sent on an account update; it is set only at creation (`initial_balance`). |
| DATA-07 | Guest and demo data is never sent to the API. |
| DATA-08 | Money totals are added in whole centavos; money is sent as fixed two-decimal strings. |
| DATA-09 | Totals across accounts use the server's PHP amounts; the client does not convert currencies itself in API mode. |

## 15. Feedback, loading and errors (STATE)
| ID | Requirement |
|---|---|
| STATE-01 | A loading indicator is shown until the first data load finishes. |
| STATE-02 | If the first load fails, the user sees why (server unreachable, session expired, other error) and can retry or sign in again. |
| STATE-03 | If a save, update or delete fails, the user sees a message and their input is kept. A save that succeeded is never reported as failed. |
| STATE-04 | Every delete asks for confirmation. |
| STATE-05 | Each section has an empty state when it has no data, and shows unknown figures as unknown, not zero. |
| STATE-06 | A form cannot be submitted twice while a save is in progress. |

## 16. Preferences and formatting (PREF)
| ID | Requirement |
|---|---|
| PREF-01 | The user can switch between light and dark themes; the choice is remembered (`localStorage['finsight-theme']`). |
| PREF-02 | Amounts show the currency symbol, thousands separators and the currency's decimals (two; none for JPY). Unit quantities show up to 8 decimals without trailing zeros. |

## 17. Data export (EXP)
| ID | Requirement |
|---|---|
| EXP-01 | The user can download all their data as JSON and as CSV. |

## 18. Product decisions
Open:

2. **Tags.** The `Transaction` type has `tags`, but the API doesn't store them. Build them, or remove them from the type?
5. **List totals.** Should list totals follow the active filters, or stay overall?
6. **Local-mode sign-in.** Local mode offers only the demo. Should it support a real local account?
8. **Recurring transactions.** Not built. Confirm they stay out of scope.

Decided:

1. **Categories.** A fixed, client-side list. The server stores a category as plain text and writes its own names on the rows it creates (transfers, fees, trade legs, dividends, adjustments). Users don't define categories.
3. **Currency.** Multi-currency: a currency per account and per security, FX rates typed in by hand, totals in PHP.
4. **Quick-log dates.** A date without a year is the most recent such day that isn't in the future (`Dec 31` entered in January is last December), since future entries are refused (decision 14).
7. **Scope.** Password reset and server-side paging of the transaction list are in scope for this release (AUTH-10, LIST-10). Automatic prices and FX rates (INV-11, FX-06) and data import stay out.
9. **Editing trades.** Delete and record again. There is no edit flow (INV-09).
10. **Back-dated rows (`is_backdated`).** A label for a row logged late. It is real money the statement already shows, so reconciliation counts it like any row (REC-13).
11. **Deleting an investment account.** The cash legs of its trades stay on the cash accounts, as the bank shows them. They stay trade legs (not income or spending) and can be deleted on their own.
12. **Closed reconciliation periods.** Locked rather than marked stale: changes to money in the period are refused until the session is reopened (REC-14, REC-15).
13. **Funds and recorded facts.** Funds never stop the ledger from recording something that already happened: reconciliation adjustments, trade cash legs and undoing trades or transfers may take Unassigned below zero, and the Funds page shows the shortfall with a fix. Ordinary spends keep the fund check and its quick fixes.
14. **Future-dated entries.** Refused: transactions, transfers, trades and reconciliation periods are dated on or before the day they happen, so the balance and net worth "today" always agree. Scheduled entries stay out of scope (open decision 8).
15. **Asset ↔ liability.** An account with activity or a balance can't switch between something owned and something owed; it can still switch within one kind.
16. **Deleting an account with funds.** Its funds and fund history go with it, like its transactions.
17. **Transfers with a deleted account.** The other side stays on its account as a one-sided transfer: not income or spending, deletable on its own, with the deleted account named in its description.
