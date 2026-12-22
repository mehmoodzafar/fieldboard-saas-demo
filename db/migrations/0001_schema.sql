-- Fieldboard schema. Plain SQL for Postgres 15 and newer (PGlite, Supabase, Neon).
-- Every business table carries tenant_id, and every foreign key between business
-- tables includes it, so a row can never point at another company's row.

create extension if not exists btree_gist;

create table tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 80),
  timezone text not null,
  next_job_number integer not null default 1001,
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null check (length(email) <= 254),
  name text not null check (length(trim(name)) between 1 and 80),
  password_hash text not null,
  created_at timestamptz not null default now()
);
create unique index users_email_key on users (lower(email));

create table memberships (
  tenant_id uuid not null references tenants (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  role text not null check (role in ('owner', 'dispatcher', 'technician')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
create index memberships_user_idx on memberships (user_id);

create table sessions (
  token_hash text primary key,
  tenant_id uuid not null,
  user_id uuid not null,
  csrf_token text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  foreign key (tenant_id, user_id) references memberships (tenant_id, user_id) on delete cascade
);

create table invites (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  email text not null check (length(email) <= 254),
  role text not null check (role in ('dispatcher', 'technician')),
  token_hash text not null unique,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  foreign key (tenant_id, created_by) references memberships (tenant_id, user_id)
);
create index invites_tenant_idx on invites (tenant_id);

create table login_attempts (
  id bigint generated always as identity primary key,
  key text not null,
  at timestamptz not null default now()
);
create index login_attempts_key_idx on login_attempts (key, at);

create table customers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 80),
  phone text not null default '' check (length(phone) <= 40),
  address text not null default '' check (length(address) <= 200),
  unique (tenant_id, id)
);

create table jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  number integer not null,
  customer_id uuid not null,
  title text not null check (length(trim(title)) between 1 and 120),
  notes text not null default '' check (length(notes) <= 2000),
  duration_minutes integer not null check (duration_minutes between 15 and 720),
  urgent boolean not null default false,
  status text not null default 'open'
    check (status in ('open', 'en_route', 'in_progress', 'done', 'cancelled')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, number),
  foreign key (tenant_id, customer_id) references customers (tenant_id, id)
);
create index jobs_created_idx on jobs (tenant_id, created_at);

-- A job has at most one booking. The exclusion constraint is the only thing that
-- decides about double-booking, so two saves at the same moment cannot both win.
create table bookings (
  job_id uuid primary key,
  tenant_id uuid not null,
  tech_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  check (ends_at > starts_at),
  foreign key (tenant_id, job_id) references jobs (tenant_id, id) on delete cascade,
  foreign key (tenant_id, tech_id) references memberships (tenant_id, user_id),
  constraint bookings_no_overlap exclude using gist (
    tenant_id with =,
    tech_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  )
);
create index bookings_day_idx on bookings (tenant_id, starts_at);

create table tickets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  job_id uuid not null,
  subject text not null check (length(trim(subject)) between 1 and 140),
  status text not null default 'open' check (status in ('open', 'waiting', 'closed')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, job_id) references jobs (tenant_id, id) on delete cascade,
  foreign key (tenant_id, created_by) references memberships (tenant_id, user_id)
);
create index tickets_job_idx on tickets (tenant_id, job_id);

create table ticket_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  ticket_id uuid not null,
  author_id uuid not null,
  body text not null check (length(trim(body)) between 1 and 4000),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, ticket_id) references tickets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, author_id) references memberships (tenant_id, user_id)
);
create index ticket_messages_ticket_idx on ticket_messages (tenant_id, ticket_id);

create table plans (
  id text primary key,
  name text not null,
  price_cents integer not null,
  max_members integer not null,
  max_jobs_per_month integer not null,
  lookup_key text unique,
  position integer not null
);
insert into plans (id, name, price_cents, max_members, max_jobs_per_month, lookup_key, position) values
  ('starter', 'Starter', 0, 3, 40, null, 1),
  ('crew', 'Crew', 4900, 10, 400, 'fieldboard_crew_monthly', 2),
  ('fleet', 'Fleet', 12900, 50, 4000, 'fieldboard_fleet_monthly', 3);

create table subscriptions (
  tenant_id uuid primary key references tenants (id) on delete cascade,
  plan_id text not null default 'starter' references plans (id),
  status text not null default 'none',
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);

create table stripe_events (
  id text primary key,
  type text not null,
  tenant_id uuid references tenants (id) on delete cascade,
  outcome text not null,
  received_at timestamptz not null default clock_timestamp()
);
