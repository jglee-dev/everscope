#!/bin/sh
# Back up everscope's settings tables (users, alert rules/channels/history, SLOs, error status) from the ClickHouse container.
# Spans, metrics and logs are not backed up: they expire after 72 h by design.
#   deploy/backup.sh            -> deploy/backups/<UTC timestamp>/<table>.native, keeps the newest $KEEP (default 14)
# Cron (daily 03:30): 30 3 * * * /path/to/everscope/deploy/backup.sh >> /path/to/everscope/deploy/backup.log 2>&1
#
# Restore (tables must exist: run the migration first, see docs/self-hosting.md), per table:
#   c='clickhouse-client --user otel --password "$CLICKHOUSE_PASSWORD" -d otel'
#   docker compose -f deploy/compose.yml exec -T clickhouse sh -c "$c -q 'TRUNCATE TABLE everscope_users'"
#   docker compose -f deploy/compose.yml exec -T clickhouse sh -c "$c -q 'INSERT INTO everscope_users FORMAT Native'" \
#     < deploy/backups/<timestamp>/everscope_users.native
# Alert channel URLs are encrypted with AUTH_SECRET: restore with the same AUTH_SECRET or enter the URLs again in the UI.
set -eu
umask 077 # everscope_users holds password hashes

dir=$(cd "$(dirname "$0")" && pwd)
keep=${KEEP:-14}
out="$dir/backups/$(date -u +%Y%m%dT%H%M%SZ)"
tables="everscope_users everscope_alert_rules everscope_alert_channels everscope_slos everscope_error_status everscope_alerts"

# The password stays inside the container (its own environment); nothing secret is passed on the command line here.
ch() {
  docker compose -f "$dir/compose.yml" exec -T clickhouse \
    sh -c 'clickhouse-client --user otel --password "$CLICKHOUSE_PASSWORD" -d otel -q "$0"' "$1"
}

# Write into $tmp and rename only when every table succeeded, so a failed run never looks like a complete backup.
tmp="$out.partial"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp"
for t in $tables; do
  # A table is created the first time its screen is used; skip the ones that do not exist yet.
  exists=$(ch "EXISTS TABLE $t")
  if [ "$exists" = 1 ]; then
    ch "SELECT * FROM $t FORMAT Native" > "$tmp/$t.native"
    echo "$t: $(wc -c < "$tmp/$t.native" | tr -d ' ') bytes"
  else
    echo "$t: not created yet, skipped"
  fi
done
mv "$tmp" "$out"
echo "backup: $out"

# Keep the newest $keep backups (names sort by time).
ls -1d "$dir"/backups/*Z/ | sort -r | tail -n +"$((keep + 1))" | while read -r old; do
  rm -rf "$old"
done
