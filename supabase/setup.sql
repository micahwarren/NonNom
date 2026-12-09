-- NomNom database for Supabase. Run once in Supabase → SQL Editor (safe to re-run).
--
-- Design:
-- * Every table is private: row level security is ON with no client policies. Only the NomNom API (Vercel, using the
--   server-side database connection / service role) reads and writes. The app never queries tables directly.
-- * IDs are 24-character hex strings, the same format the old Emergent/MongoDB backend used. Migrated records keep
--   their original IDs, so a user's ID (also their RevenueCat app user ID) never changes.
-- * Logins live in Supabase Auth (auth.users). profiles.auth_user_id links the two.

create table if not exists public.profiles (
  id text primary key,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  email text not null,
  name text not null default '',
  username text unique,
  plan text not null default 'free',
  entitlement_source text,
  entitlement_synced_at timestamptz,
  last_billing_event text,
  onboarding_complete boolean not null default false,
  profile jsonb not null default '{}'::jsonb,
  targets jsonb not null default '{}'::jsonb,
  targets_rationale jsonb not null default '[]'::jsonb,
  macro_mode text,
  daily_calorie_goal integer,
  daily_water_goal_ml integer,
  streak_days integer not null default 0,
  longest_streak integer not null default 0,
  last_logged_day text,
  last_freeze_week text,
  last_freeze_day text,
  streak_freezes jsonb not null default '[]'::jsonb,
  level integer not null default 1,
  last_level_up_day text,
  buddy jsonb not null default '{"equipped": {}}'::jsonb,
  unlocked_cosmetics jsonb not null default '[]'::jsonb,
  achievements jsonb not null default '[]'::jsonb,
  notifications jsonb not null default '{}'::jsonb,
  privacy jsonb not null default '{}'::jsonb,
  nom_name text not null default 'Nom',
  invite_code text unique,
  legal_acceptance jsonb,
  legal_acceptance_history jsonb not null default '[]'::jsonb,
  push_registered_at timestamptz,
  push_platform text,
  tz_offset integer not null default 0,
  extra jsonb not null default '{}'::jsonb,           -- any legacy fields carried over from the old database
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_email_key on public.profiles (lower(email));

create table if not exists public.food_logs (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  name text not null,
  brand text,
  meal text,
  serving_label text,
  quantity double precision not null default 1,
  calories double precision not null default 0,
  protein_g double precision not null default 0,
  carbs_g double precision not null default 0,
  fat_g double precision not null default 0,
  fiber_g double precision,
  sugar_g double precision,
  sodium_mg double precision,
  source text not null default 'manual',
  data_source text not null default 'user',
  barcode text,
  provider text,
  provider_id text,
  image_path text,
  scan_id text,
  health_score integer,
  logged_at timestamptz not null default now()
);
create index if not exists food_logs_user_time on public.food_logs (user_id, logged_at desc);
create index if not exists food_logs_image on public.food_logs (image_path) where image_path is not null;

create table if not exists public.water_logs (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  amount_ml integer not null,
  logged_at timestamptz not null default now()
);
create index if not exists water_logs_user_time on public.water_logs (user_id, logged_at desc);

create table if not exists public.exercise_logs (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  activity text not null,
  duration_min integer not null,
  calories_burned integer not null default 0,
  logged_at timestamptz not null default now()
);
create index if not exists exercise_logs_user_time on public.exercise_logs (user_id, logged_at desc);

create table if not exists public.weight_logs (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  weight_kg double precision not null,
  source text,
  logged_at timestamptz not null default now()
);
create index if not exists weight_logs_user_time on public.weight_logs (user_id, logged_at);

create table if not exists public.ai_usage (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  type text not null,
  status text not null,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_user_time on public.ai_usage (user_id, type, created_at desc);

create table if not exists public.analytics_events (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  name text not null,
  props jsonb not null default '{}'::jsonb,
  client_ts text,
  created_at timestamptz not null default now()
);

create table if not exists public.mood_checkins (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  date text not null,
  states jsonb not null default '[]'::jsonb,
  text text,
  interpreted jsonb not null default '[]'::jsonb,
  method text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, date)
);

create table if not exists public.saved_meals (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  name text not null,
  description text not null default '',
  calories double precision not null default 0,
  protein_g double precision not null default 0,
  carbs_g double precision not null default 0,
  fat_g double precision not null default 0,
  servings integer not null default 1,
  ingredients jsonb not null default '[]'::jsonb,
  recipe jsonb not null default '[]'::jsonb,
  times_logged integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists saved_meals_user on public.saved_meals (user_id, created_at desc);

-- A friendship row links exactly two users; pair_key = the two IDs sorted and joined with ':'.
create table if not exists public.friendships (
  id text primary key,
  users text[] not null,
  pair_key text not null unique,
  requester text not null,
  status text not null default 'pending',
  via text,
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);
create index if not exists friendships_users on public.friendships using gin (users);

create table if not exists public.blocks (
  id text primary key,
  blocker text not null references public.profiles(id) on delete cascade,
  blocked text not null,
  created_at timestamptz not null default now(),
  unique (blocker, blocked)
);

-- Reports of other users (App Store guideline 1.2). Reviewed by the owner in the Supabase dashboard.
create table if not exists public.reports (
  id text primary key,
  reporter text not null references public.profiles(id) on delete cascade,
  reported text not null,
  reason text not null,
  details text,
  created_at timestamptz not null default now()
);
create index if not exists reports_reported on public.reports (reported);

create table if not exists public.referrals (
  id text primary key,
  referrer_id text,
  invitee_id text not null unique,
  code text,
  reward_granted boolean not null default false,
  anonymized boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists referrals_referrer on public.referrals (referrer_id);

create table if not exists public.social_posts (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  kind text not null,
  text text not null,
  meta jsonb not null default '{}'::jsonb,
  dedupe_key text not null unique,
  reactions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists social_posts_user on public.social_posts (user_id, id desc);

create table if not exists public.push_tokens (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  platform text,
  expo_token text unique,
  native_token text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_tokens_user on public.push_tokens (user_id);

create table if not exists public.push_log (
  user_id text not null references public.profiles(id) on delete cascade,
  kind text not null,
  day text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, kind, day)
);

create table if not exists public.billing_events (
  id text primary key,
  event_id text unique,
  type text not null,
  user_id text,
  app_user_id text,
  product_id text,
  store text,
  environment text,
  price double precision,
  currency text,
  purchased_at_ms bigint,
  expiration_at_ms bigint,
  raw jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now()
);
create index if not exists billing_events_user on public.billing_events (user_id, received_at desc);

create table if not exists public.search_cache (
  q text primary key,
  results jsonb not null,
  providers jsonb not null,
  cached_at timestamptz not null default now()
);

create table if not exists public.product_cache (
  barcode text primary key,
  product jsonb,
  cached_at timestamptz not null default now()
);

-- --- October 2026 additions (also in migrations/2026-12-09-emergent-october.sql) ---------------------------------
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

-- Lock every table to the server. No policies = no access through the public/publishable key.
do $$
declare t text;
begin
  foreach t in array array['profiles','food_logs','water_logs','exercise_logs','weight_logs','ai_usage','analytics_events',
    'mood_checkins','saved_meals','friendships','blocks','reports','referrals','social_posts','push_tokens','push_log',
    'billing_events','search_cache','product_cache','target_history','usda_portions','deletion_retry']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- Private bucket for meal photos. Paths look like nomnom/uploads/<user id>/<uuid>.jpg (unchanged from the old backend).
insert into storage.buckets (id, name, public) values ('meal-photos', 'meal-photos', false)
on conflict (id) do nothing;
