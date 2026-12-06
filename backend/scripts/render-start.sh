#!/bin/sh
# Start command for the Render free plan (render.yaml `dockerCommand`).
#
# Why migrate here when the image deliberately does not: Render runs
# `preDeployCommand` only on paid plans, so on the free plan this is the only
# place migrations can run. The usual objection to migrating at start, several
# instances racing each other, does not apply: a free service runs exactly one
# instance. `migrate` is a no-op when nothing is pending, so a cold start after
# the service sleeps costs only a moment.
#
# On a paid plan, delete `dockerCommand` from render.yaml and restore
# `preDeployCommand: python manage.py migrate --noinput`; the image's own CMD
# then starts gunicorn without migrating.
#
# `set -e`: if a migration fails, the server must not start against a
# half-migrated schema. The deploy fails its health check and Render keeps the
# previous version live.
set -e

python manage.py migrate --noinput

# Keep these gunicorn flags in step with the CMD in backend/Dockerfile.
exec gunicorn config.wsgi:application \
    --bind "0.0.0.0:${PORT:-8000}" \
    --workers 3 \
    --timeout 60 \
    --access-logfile - \
    --error-logfile -
