-- SEC-02: table privileges the API roles never use.
--
-- Supabase's default privileges grant `anon` and `authenticated` everything on every table created
-- in `public`: SELECT, INSERT, UPDATE and DELETE, and also TRUNCATE, REFERENCES and TRIGGER. Row-level
-- security only filters the first four. TRUNCATE ignores RLS and fires no row triggers, so the
-- `sync_mutation_guard` that refuses direct writes would not see it either.
--
-- Nothing reaches these today: PostgREST and pg_graphql issue no TRUNCATE, and neither role can log in
-- to run SQL. But the protection then rests on that alone, and every new table inherits the grant.
-- Revoke what is unused:
--   * `anon` is never signed in. No policy names it, every RPC already refuses it, and no client
--     reads a table before signing in, so it needs no table privilege at all.
--   * `authenticated` keeps SELECT/INSERT/UPDATE/DELETE: the SECURITY INVOKER RPCs (`apply_note_change`
--     and the rest) write as the caller, under RLS and the mutation guard. It loses TRUNCATE,
--     REFERENCES and TRIGGER, which no RPC uses.
-- The default privileges for tables `postgres` creates here later change the same way.

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM authenticated;
