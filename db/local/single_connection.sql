-- PGlite only. It has one connection, and that connection started as the superuser, so one
-- statement that changes its own role must not be possible. A server closes this with two logins.
revoke execute on function pg_catalog.set_config(text, text, boolean) from public;
grant execute on function pg_catalog.set_config(text, text, boolean) to fieldboard_login, fieldboard_service;
revoke usage on language plpgsql from public;
