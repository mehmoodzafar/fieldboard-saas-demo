-- Business rules that must hold no matter which code path writes the row.
-- FBR01 = a rule said no. FBL01 = the plan limit said no.

create function app.effective_plan(tenant uuid) returns public.plans
language sql stable security definer set search_path = '' as $$
  select p.*
  from public.plans p
  where p.id = coalesce(
    (select s.plan_id from public.subscriptions s
     where s.tenant_id = tenant and s.status in ('active', 'trialing', 'past_due')),
    'starter')
$$;

create function app.count_members(tenant uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select (
    (select count(*) from public.memberships m where m.tenant_id = tenant and m.active)
    + (select count(*) from public.invites i
       where i.tenant_id = tenant and i.accepted_at is null and i.expires_at > now())
  )::integer
$$;

create function app.count_jobs_this_month(tenant uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.jobs j
  join public.tenants t on t.id = j.tenant_id
  where j.tenant_id = tenant
    and j.created_at >= date_trunc('month', now() at time zone t.timezone) at time zone t.timezone
$$;

-- What the signed-in company uses, for the billing and crew pages. Takes no argument,
-- so nobody can ask about another company.
create function app.usage() returns table (plan_id text, members integer, max_members integer, jobs integer, max_jobs integer)
language sql stable security definer set search_path = '' as $$
  select p.id, app.count_members(t.id), p.max_members, app.count_jobs_this_month(t.id), p.max_jobs_per_month
  from (select app.tenant_id() as id) t, lateral app.effective_plan(t.id) p
  where app.is_staff()
$$;

-- Triggers run before policies. This stops them from answering questions about another company.
create function app.refuse_other_company(tenant uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if current_setting('role') = 'fieldboard_app' and tenant is distinct from app.tenant_id() then
    raise exception 'not your company' using errcode = '42501';
  end if;
end $$;

-- The row lock on the company makes two sign-ups at the limit wait for each other.
create function app.check_member_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare plan public.plans;
begin
  if tg_op = 'UPDATE' then -- only memberships fire on update; invites have no "active" column
    if old.active or not new.active then
      return new;
    end if;
  end if;
  perform app.refuse_other_company(new.tenant_id);
  perform 1 from public.tenants t where t.id = new.tenant_id for update;
  plan := app.effective_plan(new.tenant_id);
  if app.count_members(new.tenant_id) >= plan.max_members then
    raise exception 'The % plan allows % people, counting open invites.', plan.name, plan.max_members
      using errcode = 'FBL01';
  end if;
  return new;
end $$;
create trigger member_limit before insert or update of active on memberships
  for each row execute function app.check_member_limit();
create trigger invite_limit before insert on invites
  for each row execute function app.check_member_limit();

create function app.before_deactivate() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.active and not new.active and exists (
    select 1 from public.bookings b join public.jobs j on j.id = b.job_id
    where b.tenant_id = old.tenant_id and b.tech_id = old.user_id
      and j.status in ('open', 'en_route', 'in_progress')) then
    raise exception 'This person still has booked jobs. Move those jobs first.' using errcode = 'FBR01';
  end if;
  return new;
end $$;
create trigger member_deactivate before update of active on memberships
  for each row execute function app.before_deactivate();

create function app.before_job_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare plan public.plans;
begin
  perform app.refuse_other_company(new.tenant_id);
  update public.tenants t set next_job_number = t.next_job_number + 1
    where t.id = new.tenant_id returning t.next_job_number - 1 into new.number;
  plan := app.effective_plan(new.tenant_id);
  if app.count_jobs_this_month(new.tenant_id) >= plan.max_jobs_per_month then
    raise exception 'The % plan allows % new jobs a month.', plan.name, plan.max_jobs_per_month
      using errcode = 'FBL01';
  end if;
  return new;
end $$;
create trigger job_insert before insert on jobs
  for each row execute function app.before_job_insert();

create function app.before_job_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  booked boolean := exists (select 1 from public.bookings b where b.job_id = old.id);
begin
  if app.member_role() = 'technician' and
     (new.title, new.notes, new.duration_minutes, new.urgent) is distinct from
     (old.title, old.notes, old.duration_minutes, old.urgent) then
    raise exception 'A technician can only change the status of a job.' using errcode = 'FBR01';
  end if;
  if new.status <> old.status then
    if app.member_role() = 'technician' and (old.status, new.status) not in
       (('open', 'en_route'), ('en_route', 'in_progress'), ('in_progress', 'done')) then
      raise exception 'A job goes on the way, started, done, in that order.' using errcode = 'FBR01';
    end if;
    if new.status in ('en_route', 'in_progress', 'done') and not booked then
      raise exception 'Book the job before changing it to that status.' using errcode = 'FBR01';
    end if;
  end if;
  new.version := old.version + 1;
  return new;
end $$;
create trigger job_update before update on jobs
  for each row execute function app.before_job_update();

create function app.after_job_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    delete from public.bookings b where b.job_id = new.id;
  elsif new.duration_minutes <> old.duration_minutes then
    update public.bookings b set starts_at = b.starts_at where b.job_id = new.id;
  end if;
  return null;
end $$;
create trigger job_updated after update of status, duration_minutes on jobs
  for each row execute function app.after_job_update();

-- Runs with the caller's own rights, so another company's job simply does not exist here.
create function app.before_booking() returns trigger
language plpgsql set search_path = '' as $$
declare job public.jobs;
begin
  select * into job from public.jobs j where j.id = new.job_id and j.tenant_id = new.tenant_id;
  if job.id is null then
    raise exception 'That job does not exist.' using errcode = '23503';
  end if;
  if job.status <> 'open' then
    raise exception 'This job is %, so it cannot be moved.',
      case job.status when 'done' then 'done' when 'cancelled' then 'cancelled' else 'already under way' end
      using errcode = 'FBR01';
  end if;
  if not exists (select 1 from public.memberships m
                 where m.tenant_id = new.tenant_id and m.user_id = new.tech_id
                   and m.role = 'technician' and m.active) then
    raise exception 'Jobs can only be booked to an active technician.' using errcode = 'FBR01';
  end if;
  -- Saves for one person queue up here. The constraint alone would also keep the data right, but
  -- two inserts checking each other can end in a deadlock error instead of a clear "already booked".
  perform pg_advisory_xact_lock(hashtextextended(new.tech_id::text, 2));
  -- Elapsed time, not wall-clock time: a 2 hour job is 2 hours on a clock-change night too.
  new.ends_at := new.starts_at + make_interval(mins => job.duration_minutes);
  return new;
end $$;
create trigger booking_before before insert or update on bookings
  for each row execute function app.before_booking();

-- Any change to a booking changes the job's version, so a stale board is noticed.
create function app.after_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.jobs j set title = j.title where j.id = coalesce(new.job_id, old.job_id);
  return null;
end $$;
create trigger booking_after after insert or update or delete on bookings
  for each row execute function app.after_booking();

create function app.before_booking_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.jobs j where j.id = old.job_id and j.status in ('en_route', 'in_progress', 'done')) then
    raise exception 'This job is under way or done, so it stays on the board.' using errcode = 'FBR01';
  end if;
  return old;
end $$;
create trigger booking_delete before delete on bookings
  for each row execute function app.before_booking_delete();

create function app.after_tenant_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = new.timezone) then
    raise exception 'Unknown time zone.' using errcode = '22023';
  end if;
  insert into public.subscriptions (tenant_id) values (new.id);
  return null;
end $$;
create trigger tenant_insert after insert on tenants
  for each row execute function app.after_tenant_insert();

revoke all on all functions in schema app from public;
grant execute on function app.usage() to fieldboard_app;
