-- Lock every table to the service role.
--
-- Why: 001 gave every `authenticated` user full read/write on all tables. The page ships the
-- anon key publicly, so anyone able to sign up could call PostgREST directly, read every car
-- and write `settings` / `source_health`, bypassing the Worker's ALLOWED_EMAILS check and its
-- settings validation.
--
-- Now the page talks only to the Worker; Supabase Auth is used only to sign in. RLS stays
-- enabled with no policies, so anon and authenticated get nothing. The Worker uses the service
-- role, which bypasses RLS.
drop policy if exists cars_authenticated on cars;
drop policy if exists posts_authenticated on posts;
drop policy if exists price_history_authenticated on price_history;
drop policy if exists valuations_authenticated on valuations;
drop policy if exists outcomes_authenticated on outcomes;
drop policy if exists settings_authenticated on settings;
drop policy if exists source_health_authenticated on source_health;

-- Keep RLS on (no-op if already enabled).
alter table cars enable row level security;
alter table posts enable row level security;
alter table price_history enable row level security;
alter table valuations enable row level security;
alter table outcomes enable row level security;
alter table settings enable row level security;
alter table source_health enable row level security;
