-- Google sign-in links to an existing user only when the user's email is marked verified (Better
-- Auth answers account_not_linked otherwise). Sign-up is closed, so every row was created by the
-- company (seed, import, a script or an admin) and its address is vouched for. Users added from
-- now on are created verified; this covers the accounts that existed before.
UPDATE "user" SET email_verified = true WHERE NOT email_verified;
