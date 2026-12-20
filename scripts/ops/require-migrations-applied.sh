#!/usr/bin/env bash
# Fails when a migration committed in supabase/migrations has not been applied to the linked
# (hosted) project. Run before deploying a client that may call an RPC only those migrations add:
# the web deploy is automatic and the database deploy is not, so this is what keeps them in order.
#
# Reads `supabase migration list --linked` on stdin (its table is "Local | Remote | Time"): a row
# whose Local column holds a version and whose Remote column is empty is a pending migration.
# Newer CLIs wrap each version in backticks, so those are stripped along with whitespace. A
# listing with no migration rows at all fails too -- that means the format changed, not that the
# database is up to date.
#
# Usage: npx supabase migration list --linked | require-migrations-applied.sh
#        npx supabase migration list --linked | require-migrations-applied.sh --allow VERSION[,VERSION]
#
# `--allow` is the explicit Worker-first acknowledgement for a migration set that must land AFTER
# the Worker that does not depend on it yet. The Worker's deploy job prints a warning and passes the
# exact pending versions; this script accepts that list only when it names exactly the pending set
# (non-empty, no missing version, no extra version, 14-digit versions only). Without `--allow`, any
# pending migration still fails, so normal deploys remain migration-first.
set -euo pipefail

allow_given=0
allow_list=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --allow)
      [[ $# -ge 2 ]] || {
        echo "::error::--allow needs a comma-separated list of migration versions."
        exit 2
      }
      allow_list="$2"
      allow_given=1
      shift 2
      ;;
    --allow=*)
      allow_list="${1#--allow=}"
      allow_given=1
      shift
      ;;
    *)
      echo "::error::Unknown argument: $1"
      exit 2
      ;;
  esac
done

allowed=()
if [[ "$allow_given" -eq 1 ]]; then
  IFS=', ' read -r -a raw_allow <<< "$allow_list"
  for value in "${raw_allow[@]}"; do
    version="$(printf '%s' "$value" | tr -d '[:space:]`')"
    [[ -z "$version" ]] && continue
    if [[ ! "$version" =~ ^[0-9]{14}$ ]]; then
      echo "::error::--allow names an invalid migration version: '${version}'"
      exit 2
    fi
    for existing in "${allowed[@]:-}"; do
      if [[ "$existing" == "$version" ]]; then
        echo "::error::--allow lists ${version} more than once."
        exit 2
      fi
    done
    allowed+=("$version")
  done
  if [[ "${#allowed[@]}" -eq 0 ]]; then
    echo "::error::--allow was given without any migration version."
    exit 2
  fi
fi

listing="$(cat)"
rows=0
pending=()
while IFS='|' read -r local remote _rest; do
  local_version="$(printf '%s' "$local" | tr -d '[:space:]`')"
  remote_version="$(printf '%s' "$remote" | tr -d '[:space:]`')"
  [[ "$local_version$remote_version" =~ ^[0-9]{14}([0-9]{14})?$ ]] || continue
  rows=$((rows + 1))
  if [[ -n "$local_version" && -z "$remote_version" ]]; then
    pending+=("$local_version")
  fi
done <<< "$listing"

if [[ "$rows" -eq 0 ]]; then
  printf '%s\n' "$listing"
  echo "::error::Could not read any migration rows from the listing above."
  exit 1
fi

if [[ "$allow_given" -eq 0 ]]; then
  if [[ "${#pending[@]}" -gt 0 ]]; then
    echo "::error::Not applied to the hosted database yet: ${pending[*]}. Run the Supabase CI workflow (deploy) first, then re-run this deploy."
    exit 1
  fi
  echo "All ${rows} migrations are applied to the hosted database."
  exit 0
fi

# Worker-first acknowledgement: the operator named pending migrations on purpose, for a Worker that
# is backward-compatible while they are absent. Require the pending set to match exactly.
if [[ "${#pending[@]}" -eq 0 ]]; then
  echo "::error::--allow was given, but no migration is pending. Refusing the Worker-first acknowledgement."
  exit 1
fi

unlisted=()
for version in "${pending[@]}"; do
  matched=0
  for allowed_version in "${allowed[@]}"; do
    [[ "$allowed_version" == "$version" ]] && matched=1
  done
  [[ "$matched" -eq 1 ]] || unlisted+=("$version")
done
not_pending=()
for allowed_version in "${allowed[@]}"; do
  matched=0
  for version in "${pending[@]}"; do
    [[ "$version" == "$allowed_version" ]] && matched=1
  done
  [[ "$matched" -eq 1 ]] || not_pending+=("$allowed_version")
done
if [[ "${#unlisted[@]}" -gt 0 || "${#not_pending[@]}" -gt 0 ]]; then
  echo "::error::--allow must name exactly the pending migrations. Pending: ${pending[*]}; allowed: ${allowed[*]}; not allowed: ${unlisted[*]:-none}; not pending: ${not_pending[*]:-none}."
  exit 1
fi
# Only migrations the current Worker is known to tolerate while absent may be acknowledged
# Worker-first: the DB-02 trust change (the Worker falls back on the old schema) and the DB-01 /
# DB-04 migrations that do not change the Worker's contract. Any other pending migration must be
# applied before the Worker deploys, as usual.
worker_first_compatible=(20261220000000 20261220010000 20261220020000)
incompatible=()
for version in "${pending[@]}"; do
  matched=0
  for compatible in "${worker_first_compatible[@]}"; do
    [[ "$compatible" == "$version" ]] && matched=1
  done
  [[ "$matched" -eq 1 ]] || incompatible+=("$version")
done
if [[ "${#incompatible[@]}" -gt 0 ]]; then
  echo "::error::--allow cannot acknowledge ${incompatible[*]}: only ${worker_first_compatible[*]} are Worker-first compatible. Apply the other pending migrations before deploying the Worker."
  exit 1
fi
echo "::warning::Worker-first deploy acknowledged: ${pending[*]} intentionally not applied yet. Deploy this Worker, verify the old-schema fallback and the service-role secret, then apply the migration(s) with Supabase CI before relying on trusted finalization."
echo "All ${rows} migrations are applied except the acknowledged Worker-first migration(s): ${pending[*]}."
