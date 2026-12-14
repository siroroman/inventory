-- A provider's contacts are replaced as a whole list on every save (like a location's), so the API
-- deletes the old rows; the audit log keeps what they were.
GRANT SELECT, INSERT, UPDATE, DELETE ON service_provider_contacts TO app_runtime;
--> statement-breakpoint
-- A contact's name is human-facing like every other name column, so it compares in Czech order (see 0008).
ALTER TABLE service_provider_contacts ALTER COLUMN name TYPE text COLLATE cs_cz;
