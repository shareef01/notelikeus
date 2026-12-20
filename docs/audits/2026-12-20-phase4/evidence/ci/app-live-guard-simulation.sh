#!/usr/bin/env bash
# Extracted body of the native-live app step, with cargo output supplied by FAKE_OUTPUT.
set -euo pipefail
output="$(cat "$FAKE_OUTPUT")"
printf '%s\n' "$output" >/dev/null
if printf '%s\n' "$output" | grep -q 'skipped:'; then
  echo "FAIL: skip detected"
  exit 1
fi
for name in \
  signed_in_notes_sync_between_installs_and_stay_apart_from_guest_notes \
  signed_in_images_upload_between_installs_and_delete_through_local_worker; do
  if ! printf '%s\n' "$output" | grep -q "test .*${name} ... ok"; then
    echo "FAIL: missing $name"
    exit 1
  fi
done
if ! printf '%s\n' "$output" | grep -qE 'test result: ok\. 2 passed; 0 failed'; then
  echo "FAIL: expected 2 passed"
  exit 1
fi
echo "PASS: guard accepted output"
