# Security Policy

## Supported Versions

Fixes ship in the next release on the latest minor line. Android, the native Rust Windows app and
the web app share one version number; the web app is always the latest build. The legacy Kotlin
Windows desktop app (Compose MSI) was last released in 2.9.0 and is no longer supported.

| Version | Supported          |
| ------- | ------------------ |
| 2.10.x  | :white_check_mark: |
| < 2.10  | :x:                |

Devices older than 2.5.0 do not understand the server's "account deleted" answer (`NL003`) and keep
failing to sync after their account is deleted elsewhere; update them.

## Reporting a Vulnerability

If you discover a potential security issue in Notelikeus, please report it responsibly:

- **Maintainer:** [@shareef01](https://github.com/shareef01)
- Please open a private security advisory on GitHub or contact the maintainer directly.
- Include detailed steps to reproduce the issue and any relevant platform/version information.

Please do not disclose security vulnerabilities publicly until they have been investigated and addressed.

## Backend security model

Cloud data is protected by Supabase Auth, PostgreSQL row-level security, RPC authorization (callers cannot pass arbitrary owner IDs), and mutation guards that block direct writes of revision/owner fields. Attachment blobs are authorized by a Cloudflare Worker that verifies the Supabase JWT and derives object keys from the authenticated user. Client apps only ship a public anon/publishable key; they must never contain a `service_role` key.
