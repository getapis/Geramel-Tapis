-- =====================================================================
-- Gym Intelligence Partner — Supabase schema
-- Run once in: Supabase Dashboard → SQL Editor → New query → Run.
-- Safe to re-run (uses IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS).
-- =====================================================================

-- ---------- Admins ----------
-- Only users listed here can read leads or edit testimonials.
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins a where a.user_id = (select auth.uid()));
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

drop policy if exists "admins read own row" on public.admins;
create policy "admins read own row" on public.admins
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------- Leads (contact form) ----------
create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 1 and 120),
  email text not null check (char_length(email) <= 200 and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  gym text check (char_length(gym) <= 160),
  pillar text check (char_length(pillar) <= 60),
  message text not null check (char_length(message) between 1 and 5000),
  status text not null default 'new'
    check (status in ('new', 'contacted', 'call booked', 'won', 'lost', 'spam')),
  notes text check (char_length(notes) <= 5000),
  page text check (char_length(page) <= 300),
  updated_at timestamptz not null default now()
);
create index if not exists leads_created_at_idx on public.leads (created_at desc);
create index if not exists leads_email_idx on public.leads (lower(email));
alter table public.leads enable row level security;

-- Visitors cannot read or write the table directly. They submit through
-- submit_lead() below, which validates and rate-limits.
drop policy if exists "admins read leads" on public.leads;
create policy "admins read leads" on public.leads
  for select to authenticated using ((select public.is_admin()));
drop policy if exists "admins update leads" on public.leads;
create policy "admins update leads" on public.leads
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists "admins delete leads" on public.leads;
create policy "admins delete leads" on public.leads
  for delete to authenticated using ((select public.is_admin()));

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists leads_touch on public.leads;
create trigger leads_touch before update on public.leads
  for each row execute function public.touch_updated_at();

create or replace function public.submit_lead(
  p_name text,
  p_email text,
  p_gym text default null,
  p_pillar text default null,
  p_message text default null,
  p_website text default null,   -- honeypot: real visitors leave it empty
  p_page text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
begin
  -- Bot filled the hidden field: accept silently, store nothing.
  if coalesce(trim(p_website), '') <> '' then
    return;
  end if;

  -- Same address: at most 3 enquiries an hour.
  if (select count(*) from public.leads
      where lower(email) = v_email and created_at > now() - interval '1 hour') >= 3 then
    raise exception 'Too many messages from this address. Please try again later.'
      using errcode = 'P0001';
  end if;

  -- Whole site: at most 30 enquiries an hour (flood protection).
  if (select count(*) from public.leads where created_at > now() - interval '1 hour') >= 30 then
    raise exception 'The form is busy. Please email directly.' using errcode = 'P0001';
  end if;

  insert into public.leads (name, email, gym, pillar, message, page)
  values (
    trim(p_name),
    v_email,
    nullif(trim(coalesce(p_gym, '')), ''),
    nullif(trim(coalesce(p_pillar, '')), ''),
    trim(p_message),
    left(p_page, 300)
  );
end $$;
revoke all on function public.submit_lead(text, text, text, text, text, text, text) from public;
grant execute on function public.submit_lead(text, text, text, text, text, text, text) to anon, authenticated;

-- ---------- Testimonials ----------
create table if not exists public.testimonials (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  context text check (char_length(context) <= 160),
  quote text not null check (char_length(quote) between 1 and 1000),
  attribution text not null default 'Gym Owner, Australia' check (char_length(attribution) <= 160),
  sort_order integer not null default 0,
  published boolean not null default true
);
alter table public.testimonials enable row level security;

drop policy if exists "public reads published testimonials" on public.testimonials;
create policy "public reads published testimonials" on public.testimonials
  for select to anon, authenticated using (published or (select public.is_admin()));
drop policy if exists "admins insert testimonials" on public.testimonials;
create policy "admins insert testimonials" on public.testimonials
  for insert to authenticated with check ((select public.is_admin()));
drop policy if exists "admins update testimonials" on public.testimonials;
create policy "admins update testimonials" on public.testimonials
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists "admins delete testimonials" on public.testimonials;
create policy "admins delete testimonials" on public.testimonials
  for delete to authenticated using ((select public.is_admin()));

-- Seed with the four testimonials already on the site (only if empty).
insert into public.testimonials (context, quote, attribution, sort_order)
select * from (values
  ('On ramping up during onboarding', 'You are doing a fantastic job picking things up extremely quick.', 'Gym Owner, Australia', 1),
  ('On the reporting & automation rebuild', 'Wow, I''m excited to have a look at it all. A day to move the needle forward on the business!', 'Gym Owner, Australia', 2),
  ('On daily Meta Ads reviews', 'The leads have been much stronger since you''ve been reviewing them daily — I don''t want this to drop off.', 'Gym Owner, Australia', 3),
  ('On a client-facing design deliverable', 'I love the logo! This looks great… I''m pretty happy with that.', 'Gym Owner, Australia', 4)
) as v(context, quote, attribution, sort_order)
where not exists (select 1 from public.testimonials);

-- ---------- Table privileges ----------
-- Newer Supabase projects don't grant table access by default. Grant the
-- minimum; the row-level security policies above still decide which rows.
revoke all on public.leads, public.testimonials, public.admins from anon, authenticated;
grant select, update, delete on public.leads to authenticated;
grant select on public.testimonials to anon, authenticated;
grant insert, update, delete on public.testimonials to authenticated;
grant select on public.admins to authenticated;

-- ---------- Live updates in the admin page ----------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'leads'
  ) then
    alter publication supabase_realtime add table public.leads;
  end if;
end $$;

-- ---------- Make yourself an admin ----------
-- 1) Authentication → Users → Add user → (your email + a strong password, tick "Auto confirm")
-- 2) Then run this with your email:
-- insert into public.admins (user_id)
-- select id from auth.users where email = 'you@example.com'
-- on conflict do nothing;
