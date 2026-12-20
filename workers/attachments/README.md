# Attachment lifecycle integration check

From the repository root, with Node.js 24 and the `notelikeus` local Supabase stack running at `http://127.0.0.1:54326` with current migrations:

```sh
npm ci
npm ci --prefix workers/attachments
npm --prefix workers/attachments run test:lifecycle
```

On a fresh machine, start the stack with `npx supabase start` after installing the root dependencies. The check itself never starts, stops, or resets Supabase. It reads local credentials directly from `supabase status`, validates the API URL against loopback, and does not print the credentials. No Cloudflare credentials or Wrangler configuration are needed.

The check runs the actual Worker entry point in workerd via Miniflare with a fresh, nonpersistent R2 bucket. Real local Auth and PostgREST handle sign-in, note writes, attachment content claims, listing, and deletion confirmation. Two disposable users share note and attachment IDs to verify independent namespaces. The check exercises a v1 identical-byte retry, four pairs of concurrent v2 PUTs with different bytes, note commit and SHA-256 download verification, confirmed object deletion and retired-ID rejection, and the other account's unaffected bytes. It cleans up the disposable users and verifies their removal, then disposes of the emulator.

The `Account deletion e2e` workflow also runs this command. This is not a test of hosted R2, Cloudflare edge behavior, or a deployed Worker; attachment rate limiting is not configured in the emulator.

Uploads finalize through the service-role `finalize_note_attachment_put_worker` RPC against a
migrated database, so this local check requires a stack built from the current migrations
(`20261220010000` or later). The Worker falls back to the legacy user-token finalize only when that
RPC is absent; on a migrated database without `SUPABASE_SERVICE_ROLE_KEY`, uploads fail closed.
