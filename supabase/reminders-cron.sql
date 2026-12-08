-- Meal and streak reminders: every 5 minutes Supabase calls the NomNom API, which sends whatever pushes are due
-- (same schedule as the old backend: breakfast 8:00, lunch 12:30, dinner 18:30, streak 20:30, user's local time).
--
-- Before running this, once:
--   1. Database -> Extensions: enable pg_cron and pg_net.
--   2. Pick a long random value (e.g. `openssl rand -hex 32`). Put it in Vercel as CRON_SECRET, and in
--      Supabase -> Project Settings -> Vault as a secret named nomnom_cron_secret. Never paste it into this file.
--   3. Replace YOUR-API.vercel.app below with the real API address.
-- Safe to re-run.

create or replace function public.nomnom_kick_reminders() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare secret text;
begin
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'nomnom_cron_secret' limit 1;
  if secret is null then raise warning 'nomnom_cron_secret is not in Vault; reminders are off'; return; end if;
  perform net.http_post(
    url := 'https://YOUR-API.vercel.app/api/cron/reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
end $$;
revoke all on function public.nomnom_kick_reminders() from public, anon, authenticated;

select cron.schedule('nomnom-reminders', '*/5 * * * *', 'select public.nomnom_kick_reminders();');
-- Reminder de-duplication rows are only needed for a couple of weeks.
select cron.schedule('nomnom-push-log-cleanup', '17 3 * * *', $$delete from public.push_log where created_at < now() - interval '14 days'$$);
