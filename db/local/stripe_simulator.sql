-- Only applied when no Stripe key is set. Holds the state a real Stripe account would hold.
create table sim_subscriptions (
  id text primary key,
  customer_id text not null,
  tenant_id uuid not null references tenants (id) on delete cascade,
  lookup_key text not null,
  status text not null,
  current_period_end bigint not null,
  cancel_at_period_end boolean not null default false
);
create table sim_checkouts (
  id text primary key,
  tenant_id uuid not null references tenants (id) on delete cascade,
  lookup_key text not null,
  done boolean not null default false
);
alter table sim_subscriptions enable row level security;
alter table sim_checkouts enable row level security;
grant select, insert, update on sim_subscriptions, sim_checkouts to fieldboard_system;
create policy system_all on sim_subscriptions for all to fieldboard_system using (true) with check (true);
create policy system_all on sim_checkouts for all to fieldboard_system using (true) with check (true);
