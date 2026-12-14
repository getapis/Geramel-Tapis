-- =====================================================================
-- Gym Intelligence Partner: outbound prospects pipeline (added 10 Dec 2026)
-- Run after schema.sql. Safe to re-run.
-- prospects     = gym owners we reach out to (LinkedIn, email, Instagram)
-- prospect_log  = every touch: email sent, reply, follow, opt-out (audit trail)
-- Inbound enquiries from the website stay in public.leads.
-- =====================================================================

create table if not exists public.prospects (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  tier text not null default 'A' check (tier in ('A', 'B', 'C')),
  owner_name text not null check (char_length(owner_name) between 1 and 160),
  first_name text check (char_length(first_name) <= 60),
  gym text not null check (char_length(gym) between 1 and 160),
  location text check (char_length(location) <= 160),
  country text not null default 'AU' check (country in ('AU', 'NZ', 'UK', 'US', 'Other')),
  gym_type text check (char_length(gym_type) <= 80),
  hook text check (char_length(hook) <= 600),
  opener text check (char_length(opener) <= 600),
  email text check (email is null or (char_length(email) <= 200 and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  email_source text check (char_length(email_source) <= 300),
  phone text check (char_length(phone) <= 40),
  website text check (char_length(website) <= 300),
  instagram text check (char_length(instagram) <= 300),
  linkedin_url text check (char_length(linkedin_url) <= 300),
  on_linkedin text not null default 'unknown' check (on_linkedin in ('yes', 'no', 'unsure', 'unknown')),
  li_degree text check (li_degree in ('1st', '2nd', '3rd+')),
  li_followed boolean not null default false,
  li_connected boolean not null default false,
  source_url text check (char_length(source_url) <= 300),
  stage text not null default 'to research' check (stage in (
    'to research', 'engaging', 'contacted', 'replied', 'snapshot offered',
    'snapshot done', 'call booked', 'client', 'not a fit', 'opted out')),
  email_step smallint not null default 0 check (email_step between 0 and 4),
  last_contact_at timestamptz,
  next_action_on date,
  opted_out boolean not null default false,
  opted_out_at timestamptz,
  notes text check (char_length(notes) <= 5000),
  unique (owner_name, gym)
);
create index if not exists prospects_stage_idx on public.prospects (stage);
create index if not exists prospects_next_idx on public.prospects (next_action_on);
create unique index if not exists prospects_email_uq on public.prospects (lower(email)) where email is not null;

create table if not exists public.prospect_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  prospect_id uuid not null references public.prospects (id) on delete cascade,
  channel text not null check (channel in ('email', 'linkedin', 'instagram', 'facebook', 'phone', 'other')),
  kind text not null check (char_length(kind) between 1 and 60),
  summary text check (char_length(summary) <= 2000)
);
create index if not exists prospect_log_p_idx on public.prospect_log (prospect_id, created_at desc);

-- Opting out is permanent: stage locks to 'opted out' and the time is recorded.
create or replace function public.prospects_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  if new.opted_out then
    new.stage := 'opted out';
    new.opted_out_at := coalesce(new.opted_out_at, now());
  end if;
  return new;
end $$;
drop trigger if exists prospects_guard on public.prospects;
create trigger prospects_guard before insert or update on public.prospects
  for each row execute function public.prospects_guard();

alter table public.prospects enable row level security;
alter table public.prospect_log enable row level security;

do $$
declare t text;
begin
  foreach t in array array['prospects', 'prospect_log'] loop
    execute format('drop policy if exists "admins all %1$s" on public.%1$I', t);
    execute format('create policy "admins all %1$s" on public.%1$I for all to authenticated
                    using ((select public.is_admin())) with check ((select public.is_admin()))', t);
  end loop;
end $$;

revoke all on public.prospects, public.prospect_log from anon, authenticated;
grant select, insert, update, delete on public.prospects, public.prospect_log to authenticated;

-- 14 Dec 2026: premium tier P (multi-site owners) + "sites" wording used in the premium emails. Safe to re-run.
alter table public.prospects drop constraint if exists prospects_tier_check;
alter table public.prospects add constraint prospects_tier_check check (tier in ('P', 'A', 'B', 'C'));
alter table public.prospects add column if not exists sites text check (char_length(sites) <= 80);

-- 14 Dec 2026: LinkedIn activity counter (Ram sends everything by hand; this only counts it). Safe to re-run.
create table if not exists public.linkedin_activity (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null check (kind in ('invite', 'invite_note', 'comment', 'like', 'message', 'follow')),
  prospect_id uuid references public.prospects (id) on delete set null,
  note text check (char_length(note) <= 300)
);
create index if not exists linkedin_activity_time_idx on public.linkedin_activity (created_at desc);
alter table public.linkedin_activity enable row level security;
drop policy if exists "admins all linkedin_activity" on public.linkedin_activity;
create policy "admins all linkedin_activity" on public.linkedin_activity for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
revoke all on public.linkedin_activity from anon, authenticated;
grant select, insert, delete on public.linkedin_activity to authenticated;
