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

-- Lock every table to the server. No policies = no access through the public/publishable key.
do $$
declare t text;
begin
  foreach t in array array['profiles','food_logs','water_logs','exercise_logs','weight_logs','ai_usage','analytics_events',
    'mood_checkins','saved_meals','friendships','blocks','reports','referrals','social_posts','push_tokens','push_log',
    'billing_events','search_cache','product_cache']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- Private bucket for meal photos. Paths look like nomnom/uploads/<user id>/<uuid>.jpg (unchanged from the old backend).
insert into storage.buckets (id, name, public) values ('meal-photos', 'meal-photos', false)
on conflict (id) do nothing;
