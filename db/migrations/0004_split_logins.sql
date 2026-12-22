-- Signed-in requests and sign-in use two different database logins.
-- With one login for both, any SQL that slipped into a signed-in request could run
-- "set role fieldboard_system" and read every company's people and password hashes.
--   fieldboard_login    signed-in requests. Can only become fieldboard_app.
--   fieldboard_service  sign-in, sign-up, invites and Stripe. Can only become fieldboard_system.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'fieldboard_service') then
    create role fieldboard_service nologin noinherit;
  end if;
  -- A temporary table named "customers" would hide the real one from the next request
  -- on the same pooled connection.
  execute format('revoke temporary on database %I from public', current_database());
end $$;
grant fieldboard_system to fieldboard_service;
revoke fieldboard_system from fieldboard_login;
