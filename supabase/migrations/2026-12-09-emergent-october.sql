-- Emergent kept developing the old backend until Oct 27, 2026. This brings an existing NomNom database up to date with
-- those changes. Safe to re-run (idempotent). supabase/setup.sql already contains all of it for new databases.

-- profiles: exercise budget setting, verified subscription state, sign-in methods, Sign in with Apple revocation.
alter table public.profiles add column if not exists exercise_adds_calories boolean not null default false;
alter table public.profiles add column if not exists entitlement_verified_at timestamptz;
alter table public.profiles add column if not exists entitlement_expires_at timestamptz;
alter table public.profiles add column if not exists entitlement_sandbox boolean;
alter table public.profiles add column if not exists entitlement_retry_after timestamptz;
alter table public.profiles add column if not exists auth_providers jsonb not null default '[]'::jsonb;
alter table public.profiles add column if not exists has_password boolean;
alter table public.profiles add column if not exists apple_sub text;
alter table public.profiles add column if not exists apple_refresh_token text;
alter table public.profiles add column if not exists apple_link_open boolean not null default false;
create unique index if not exists profiles_apple_sub_key on public.profiles (apple_sub) where apple_sub is not null;

-- food_logs: grouped AI meals (one entry, its foods in `ingredients`) and user corrections of AI estimates.
alter table public.food_logs add column if not exists ingredients jsonb;
alter table public.food_logs add column if not exists user_corrected boolean not null default false;
alter table public.food_logs add column if not exists corrected_at timestamptz;

-- exercise_logs: MET-based estimates. calories_burned is null when logged without a personal estimate.
alter table public.exercise_logs alter column calories_burned drop not null;
alter table public.exercise_logs alter column calories_burned drop default;
alter table public.exercise_logs add column if not exists activity_key text;
alter table public.exercise_logs add column if not exists intensity text;
alter table public.exercise_logs add column if not exists met double precision;
alter table public.exercise_logs add column if not exists details text;
alter table public.exercise_logs add column if not exists source text not null default 'manual';
alter table public.exercise_logs add column if not exists user_corrected boolean not null default false;

-- Which goals applied from which day on (user data: migrated from Emergent's target_history collection).
create table if not exists public.target_history (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  effective_from text not null,                       -- local date YYYY-MM-DD
  targets jsonb not null default '{}'::jsonb,
  exercise_adds_calories boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, effective_from)
);

-- Cache: household portions of generic USDA foods ("1 large egg"), keyed by USDA fdcId.
create table if not exists public.usda_portions (
  fdc_id bigint primary key,
  portions jsonb not null default '[]'::jsonb,
  cached_at timestamptz not null default now()
);

-- RevenueCat customer erasures that failed during account deletion, retried with backoff by the cron job.
-- Holds only the app user id (the deleted account's id) and a sanitized error.
create table if not exists public.deletion_retry (
  id text primary key,
  provider text not null,
  app_user_id text not null,
  attempts integer not null default 0,
  last_error text,
  last_attempt_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (provider, app_user_id)
);

do $$
declare t text;
begin
  foreach t in array array['target_history','usda_portions','deletion_retry']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
