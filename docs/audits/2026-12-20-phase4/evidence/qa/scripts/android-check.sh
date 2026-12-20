#!/usr/bin/env bash
# Read-only checks for the independent Android runtime pass (p4qa stack + Worker 8796).
# Never touches the owner DB (54325) or physical phone 520c1f33; adb always targets emulator-5554.
set -uo pipefail
QA=/tmp/notelikeus-phase4-qa
SERIAL=emulator-5554
C=supabase_db_notelikeus-p4qa
WQ=/mnt/dev-data/archive/notelikeus-p4qa/worker-qa
DB="docker exec -i $C psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA"
case "${1:-all}" in
  db)
    $DB -c "select 'auth.users='||count(*) from auth.users;
            select 'notes='||count(*) from public.notes;
            select 'note_attachments='||count(*) from public.note_attachments;
            select 'account_deletion_requests='||count(*) from public.account_deletion_requests;"
    ;;
  db-email)
    email="${2:?email}"
    $DB -c "select 'user='||coalesce((select id::text from auth.users where email='$email'),'none');
            select 'notes='||count(*) from public.notes n join auth.users u on u.id=n.owner_id where u.email='$email';
            select 'attachments='||count(*) from public.note_attachments a join auth.users u on u.id=a.owner_id where u.email='$email';"
    ;;
  notes-all)
    $DB -c "select u.email||'|notes='||count(n.id)||'|att='||(select count(*) from public.note_attachments a where a.owner_id=u.id) from auth.users u left join public.notes n on n.owner_id=u.id group by u.email,u.id order by u.email;"
    ;;
  titles)
    $DB -c "select u.email||'|'||n.id||'|'||coalesce(n.title,'')||'|'||coalesce(n.content,'') from public.notes n join auth.users u on u.id=n.owner_id order by u.email,n.id;"
    ;;
  worker)
    echo "worker PUT attachments = $(grep -cE 'PUT /v[12]/attachments' "$QA/logs/wrangler-dev.log" 2>/dev/null || true)"
    echo "worker GET attachments = $(grep -cE 'GET /v[12]/attachments' "$QA/logs/wrangler-dev.log" 2>/dev/null || true)"
    ;;
  r2)
    echo "R2 object blobs = $(find "$WQ/.wrangler/state/v3/r2/notelikeus-attachments-dev/blobs" -type f 2>/dev/null | wc -l)"
    ;;
  alarms)
    adb -s "$SERIAL" shell dumpsys alarm 2>/dev/null | grep -c 'com.aus.notelikeus/.data.remote.ReminderReceiver' || true
    ;;
  notif)
    adb -s "$SERIAL" shell dumpsys notification --noredact 2>/dev/null | grep -c 'pkg=com.aus.notelikeus' || true
    ;;
  all)
    "$0" db; "$0" worker; "$0" r2
    ;;
  *)
    echo "usage: $0 [db|db-email <email>|notes-all|titles|worker|r2|alarms|notif|all]"; exit 2
    ;;
esac
