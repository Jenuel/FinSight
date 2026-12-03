---
name: commit
description: Commit FinSight working-tree changes as a series of well-sized, logically separated commits with Conventional Commits messages. Use when the user asks to commit, split up, or clean up uncommitted changes (e.g. "commit this", "commit my work", "break this into commits").
---

# Commit

Turn the current working tree into a clean, reviewable history: each commit is one logical change, builds and passes tests on its own, and has a message that explains *why*.

Only commit when the user asked for it. Never push, amend published commits, or skip hooks unless told to.

## 1. Survey the changes

Run these together:

```bash
git status --short
git diff --stat
git diff --cached --stat
git log --oneline -15
git branch --show-current
```

- If the branch is `main`, create a feature branch first (`git switch -c <type>/<short-topic>`).
- If anything is already staged, ask whether to keep that staging or start over (`git restore --staged .`).
- Read the actual diffs (`git diff -- <path>`) for every file you will commit. Untracked files: read them before adding — never `git add` something you have not looked at.

## 2. Never commit these

Stop and warn the user if any of these show up as changed or untracked:

- `.env`, `.env.*` (except `.env.example` / `.env.production.example`), `backend/.env`, `client/.env.local`
- `.clerk/`, `credentials*.json`, private keys, tokens
- `backend/db.sqlite3`, `node_modules/`, `.next/`, `.venv/`, `__pycache__/`
- `.claude/settings.local.json`

Never use `git add .` or `git add -A`. Stage by explicit path.

## 3. Plan the commits (chunk sizing)

Group the changes into commits before staging anything. A good commit:

- **Does one thing.** You can describe it in one subject line without "and". If the subject needs "and", it is probably two commits.
- **Stands alone.** Checking it out gives a working tree: imports resolve, migrations apply, tests pass. Order commits so dependencies land first (model → serializer/service → view/URL → client code that calls it).
- **Is reviewable.** Aim for roughly 50–400 lines of hand-written change. Generated files (migrations, `uv.lock`, `package-lock.json`) don't count toward that, but they still go with the change that produced them.

Keep together in the same commit:

| Change | Goes with |
|---|---|
| Django model edit | its migration in `*/migrations/` |
| New backend behavior | its tests (`test_*.py`) |
| `pyproject.toml` / `package.json` change | the matching `uv.lock` / `package-lock.json` |
| API field rename/addition | the `client/lib/types.ts` + `client/lib/services/api-service.ts` mapping that consumes it, if splitting would break the build |
| New component | the page that first renders it, if it is unused otherwise |

Split apart:

- Refactors / renames / formatting **from** behavior changes (`refactor:` commit first, then `feat:`/`fix:`).
- Backend from client, when each side works on its own.
- Infra (`Dockerfile`, `docker-compose*.yml`, `.github/workflows/`) from app code.
- Docs (`docs/`, `*.md`) from code, unless the doc describes exactly that one change.
- Unrelated fixes you noticed along the way — each gets its own `fix:` commit.

Too small is also wrong: don't make a commit that only adds an unused helper, or a migration without its model change, or a "fix typo from previous commit" when the previous commit is not yet pushed (fold it in instead).

**If the plan has more than 3 commits, show it to the user as a numbered list (subject + files) and get a go-ahead before committing.**

## 4. Stage each commit precisely

Whole files:

```bash
git add -- path/one.py path/two.py
```

Only some hunks of a file (interactive `git add -p` does not work in this environment): write the wanted hunks as a patch and apply it to the index. `$SCRATCH` below means the session's scratchpad directory, never the repo.

```bash
git diff -- path/file.py > "$SCRATCH/full.patch"   # edit a copy down to the hunks you want
git apply --cached --recount "$SCRATCH/part.patch"
git diff --cached -- path/file.py                   # confirm exactly what is staged
```

Before every commit, confirm the staged set:

```bash
git diff --cached --stat
```

## 5. Verify before committing

Run the checks that cover what is staged (commands from `docs/testing.md`):

- Backend code (from `backend/`):
  `SECRET_KEY=x DEBUG=True uv run python manage.py test --settings=config.settings_test`
  If models changed: `SECRET_KEY=x DEBUG=True uv run python manage.py makemigrations --check --dry-run --settings=config.settings_test`
- Client code (from `client/`): `npx tsc --noEmit` and `npx eslint .`

Checks run against the whole working tree, not just the index, so they prove the final state, not each intermediate commit. When a split is risky (e.g. a backend commit that the client commit depends on), say so in the summary instead of claiming each commit was tested alone. If a check fails, stop and report it — don't commit around it.

## 6. Write the message

Format — [Conventional Commits](https://www.conventionalcommits.org/), matching this repo's history:

```
<type>[optional scope][!]: <subject>

<body: why this change, what it does at a high level>

<trailers>
```

**Type** (pick the one that describes the user-visible effect):

| Type | Use for |
|---|---|
| `feat` | new capability for users or API clients |
| `fix` | bug fix |
| `refactor` | code change with no behavior change |
| `perf` | performance improvement |
| `test` | adding or fixing tests only |
| `docs` | documentation only |
| `build` | Dockerfile, dependencies, build config |
| `ci` | `.github/workflows/` |
| `chore` | tooling, `.gitignore`, housekeeping |
| `style` | formatting only |

**Scope** is optional. This repo's history mostly omits it; when used, name the area: `feat(transactions):`, `fix(fx):`, `ci(backend):`.

**Subject line**
- Imperative mood: "add", "fix", "remove" — not "added", "adds", "adding".
- Lowercase after the colon, no trailing period.
- ≤ 72 characters total (aim for ~50). Say what changes, not which files.
- Good: `fix: reject transfers between the same account`
- Bad: `fix: Updated views.py and serializers.py.` / `feat: changes` / `wip`

**Body** — required unless the subject says everything (one-line typo fixes, dependency bumps):
- Blank line after the subject. Wrap at 72 columns.
- Explain *why* the change is needed and anything non-obvious: the invariant it protects, the bug's cause, a trade-off made, what was deliberately left out.
- Don't narrate the diff line by line; the diff already says *what*.
- Bullets are fine for several related points.

**Breaking changes** — append `!` after the type/scope and add a footer:
```
feat(api)!: return amounts as decimal strings

BREAKING CHANGE: `amount` and `balance` are now strings like "12.50"
instead of floats. Clients must parse them as decimals.
```

**Trailers** — at the end, after a blank line: `Refs: #123`, `Closes: #123`, and any attribution trailer the session instructions require (e.g. `Co-Authored-By:`).

## 7. Commit

Pass the message through a heredoc so formatting survives (Bash tool):

```bash
git commit -F - <<'EOF'
fix: reject transfers between the same account

Creating a transfer whose source and destination were the same account
wrote two legs that cancelled out, leaving a no-op pair in the ledger
and double-counting it in transfer reports. Validate in the service
layer so both the API and admin paths are covered.

Co-Authored-By: ...
EOF
```

If a pre-commit hook fails, fix the cause, re-stage, and make a **new** commit attempt — don't use `--no-verify` and don't `--amend` (the failed commit never happened, so amending would rewrite the previous one).

## 8. Report

After the last commit, show `git log --oneline <base>..HEAD` and `git status --short`, and tell the user:
- the commits made, in order,
- anything left uncommitted and why,
- which checks ran and their result, and any commit not tested on its own.

Don't push unless the user asks.
