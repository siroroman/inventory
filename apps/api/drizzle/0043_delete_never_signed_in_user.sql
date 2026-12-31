-- An admin may remove for good a user who never signed in (added by mistake, SPEC §2). The API's
-- role keeps no DELETE on "user": anyone who signed in is the author of records and audit entries
-- and is deactivated instead. This function is the one way to delete, and only a user without an
-- account (no Google link, no password); their sessions, if any, go with them (ON DELETE CASCADE).
CREATE FUNCTION delete_never_signed_in_user(target uuid) RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH gone AS (
    DELETE FROM public."user" u
    WHERE u.id = target
      AND NOT EXISTS (SELECT 1 FROM public.account a WHERE a.user_id = u.id)
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM gone);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION delete_never_signed_in_user(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION delete_never_signed_in_user(uuid) TO app_runtime;
