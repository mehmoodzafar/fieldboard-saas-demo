-- Who may see and change what. Three roles, no superuser at run time:
--   fieldboard_login   what the server connects as. Owns nothing, can do nothing by itself.
--   fieldboard_app     used for every signed-in request. Row level security applies.
--   fieldboard_system  used for sign-in and Stripe events. Cannot touch jobs, customers or tickets.
-- On a real server run once: alter role fieldboard_login login password '...';

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'fieldboard_app') then
    create role fieldboard_app nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'fieldboard_system') then
    create role fieldboard_system nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'fieldboard_login') then
    create role fieldboard_login nologin noinherit;
  end if;
end $$;
grant fieldboard_app, fieldboard_system to fieldboard_login;

create schema app;
revoke all on schema app from public;
grant usage on schema app to fieldboard_app, fieldboard_system;
grant usage on schema public to fieldboard_app, fieldboard_system;

-- The request does not tell the database which company it belongs to. It only passes
-- the hash of the session token, and the database looks the company up itself.
create function app.tenant_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select s.tenant_id
  from public.sessions s
  join public.memberships m on m.tenant_id = s.tenant_id and m.user_id = s.user_id
  where s.token_hash = nullif(current_setting('app.session', true), '')
    and s.expires_at > now() and m.active
$$;

create function app.user_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select s.user_id
  from public.sessions s
  join public.memberships m on m.tenant_id = s.tenant_id and m.user_id = s.user_id
  where s.token_hash = nullif(current_setting('app.session', true), '')
    and s.expires_at > now() and m.active
$$;

create function app.member_role() returns text
language sql stable security definer set search_path = '' as $$
  select m.role
  from public.sessions s
  join public.memberships m on m.tenant_id = s.tenant_id and m.user_id = s.user_id
  where s.token_hash = nullif(current_setting('app.session', true), '')
    and s.expires_at > now() and m.active
$$;

create function app.is_staff() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(app.member_role() in ('owner', 'dispatcher'), false)
$$;

revoke all on all functions in schema app from public;
grant execute on function app.tenant_id(), app.user_id(), app.member_role(), app.is_staff() to fieldboard_app;

alter table tenants enable row level security;
alter table users enable row level security;
alter table memberships enable row level security;
alter table sessions enable row level security;
alter table invites enable row level security;
alter table login_attempts enable row level security;
alter table customers enable row level security;
alter table jobs enable row level security;
alter table bookings enable row level security;
alter table tickets enable row level security;
alter table ticket_messages enable row level security;
alter table plans enable row level security;
alter table subscriptions enable row level security;
alter table stripe_events enable row level security;

-- Column grants: password hashes, invite token hashes and sessions are never readable here.
grant select (id, name, timezone) on tenants to fieldboard_app;
grant select (id, email, name) on users to fieldboard_app;
grant select on memberships to fieldboard_app;
grant update (active) on memberships to fieldboard_app;
grant select (id, tenant_id, email, role, created_by, created_at, expires_at, accepted_at) on invites to fieldboard_app;
grant insert (tenant_id, email, role, token_hash, created_by) on invites to fieldboard_app;
grant delete on invites to fieldboard_app;
grant select on customers to fieldboard_app;
grant insert (tenant_id, name, phone, address) on customers to fieldboard_app;
grant select on jobs to fieldboard_app;
grant insert (tenant_id, customer_id, title, notes, duration_minutes, urgent) on jobs to fieldboard_app;
grant update (title, notes, duration_minutes, urgent, status) on jobs to fieldboard_app;
grant select on bookings to fieldboard_app;
grant insert (job_id, tenant_id, tech_id, starts_at) on bookings to fieldboard_app;
grant update (tech_id, starts_at) on bookings to fieldboard_app;
grant delete on bookings to fieldboard_app;
grant select on tickets to fieldboard_app;
grant insert (tenant_id, job_id, subject, created_by) on tickets to fieldboard_app;
grant update (status) on tickets to fieldboard_app;
grant select on ticket_messages to fieldboard_app;
grant insert (tenant_id, ticket_id, author_id, body) on ticket_messages to fieldboard_app;
grant select on plans to fieldboard_app;
grant select on subscriptions to fieldboard_app;
grant select on stripe_events to fieldboard_app;

-- "(select f())" makes Postgres run the lookup once per statement, not once per row.
create policy tenant_read on tenants for select to fieldboard_app
  using (id = (select app.tenant_id()));

create policy member_read on memberships for select to fieldboard_app
  using (tenant_id = (select app.tenant_id()));
create policy member_owner_update on memberships for update to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and (select app.member_role()) = 'owner' and role <> 'owner')
  with check (tenant_id = (select app.tenant_id()) and role <> 'owner');

create policy user_read on users for select to fieldboard_app
  using (exists (select 1 from memberships m
                 where m.user_id = users.id and m.tenant_id = (select app.tenant_id())));

create policy invite_owner on invites for all to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and (select app.member_role()) = 'owner')
  with check (tenant_id = (select app.tenant_id()) and (select app.member_role()) = 'owner'
              and created_by = (select app.user_id()));

create policy booking_staff on bookings for all to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and (select app.is_staff()))
  with check (tenant_id = (select app.tenant_id()) and (select app.is_staff()));
create policy booking_own on bookings for select to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and tech_id = (select app.user_id()));

create policy job_staff on jobs for all to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and (select app.is_staff()))
  with check (tenant_id = (select app.tenant_id()) and (select app.is_staff()));
create policy job_own_read on jobs for select to fieldboard_app
  using (tenant_id = (select app.tenant_id())
         and exists (select 1 from bookings b where b.job_id = jobs.id and b.tech_id = (select app.user_id())));
create policy job_own_update on jobs for update to fieldboard_app
  using (tenant_id = (select app.tenant_id())
         and exists (select 1 from bookings b where b.job_id = jobs.id and b.tech_id = (select app.user_id())))
  with check (tenant_id = (select app.tenant_id()));

create policy customer_staff on customers for all to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and (select app.is_staff()))
  with check (tenant_id = (select app.tenant_id()) and (select app.is_staff()));
create policy customer_own_job on customers for select to fieldboard_app
  using (tenant_id = (select app.tenant_id())
         and exists (select 1 from jobs j where j.customer_id = customers.id));

-- A ticket is visible to anyone who can see its job. The job policies decide that.
create policy ticket_read on tickets for select to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and exists (select 1 from jobs j where j.id = tickets.job_id));
create policy ticket_update on tickets for update to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and exists (select 1 from jobs j where j.id = tickets.job_id));
create policy ticket_insert on tickets for insert to fieldboard_app
  with check (tenant_id = (select app.tenant_id()) and created_by = (select app.user_id())
              and exists (select 1 from jobs j where j.id = tickets.job_id));
create policy message_by_ticket on ticket_messages for select to fieldboard_app
  using (tenant_id = (select app.tenant_id())
         and exists (select 1 from tickets t where t.id = ticket_messages.ticket_id));
create policy message_write on ticket_messages for insert to fieldboard_app
  with check (tenant_id = (select app.tenant_id()) and author_id = (select app.user_id())
              and exists (select 1 from tickets t where t.id = ticket_messages.ticket_id));

create policy plan_read on plans for select to fieldboard_app using (true);
create policy subscription_owner_read on subscriptions for select to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and (select app.member_role()) = 'owner');
create policy stripe_event_owner_read on stripe_events for select to fieldboard_app
  using (tenant_id = (select app.tenant_id()) and (select app.member_role()) = 'owner');

-- Sign-in, sign-up, invites and Stripe. No grant on any job, customer or ticket table.
grant select, insert on tenants, users, memberships to fieldboard_system;
grant select, insert, delete on sessions to fieldboard_system;
grant select, insert, delete on login_attempts to fieldboard_system;
grant select, update (accepted_at) on invites to fieldboard_system;
grant select on plans to fieldboard_system;
grant select, insert, update on subscriptions to fieldboard_system;
grant select, insert, update (tenant_id, outcome) on stripe_events to fieldboard_system;

create policy system_all on tenants for all to fieldboard_system using (true) with check (true);
create policy system_all on users for all to fieldboard_system using (true) with check (true);
create policy system_all on memberships for all to fieldboard_system using (true) with check (true);
create policy system_all on sessions for all to fieldboard_system using (true) with check (true);
create policy system_all on login_attempts for all to fieldboard_system using (true) with check (true);
create policy system_all on invites for all to fieldboard_system using (true) with check (true);
create policy system_all on plans for select to fieldboard_system using (true);
create policy system_all on subscriptions for all to fieldboard_system using (true) with check (true);
create policy system_all on stripe_events for all to fieldboard_system using (true) with check (true);
