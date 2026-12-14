-- A provider's single contact person, phone and email become the first row of its list of contacts
-- (the next migration drops the old columns). A contact needs a phone or an email, so a provider
-- that has only a contact person gets no row: the name moves to the note instead, and nothing is lost.

INSERT INTO service_provider_contacts (service_provider_id, sort_order, role, name, phone, email, created_by)
SELECT
	id,
	0,
	CASE WHEN nullif(btrim(contact_person), '') IS NULL THEN 'Kontakt' ELSE 'Kontaktní osoba' END,
	nullif(btrim(contact_person), ''),
	nullif(btrim(phone), ''),
	nullif(btrim(email), ''),
	created_by
FROM service_providers
WHERE nullif(btrim(phone), '') IS NOT NULL OR nullif(btrim(email), '') IS NOT NULL;
--> statement-breakpoint
UPDATE service_providers
SET note = CASE
	WHEN nullif(btrim(note), '') IS NULL THEN 'Kontaktní osoba: ' || btrim(contact_person)
	ELSE note || E'\n' || 'Kontaktní osoba: ' || btrim(contact_person)
END
WHERE nullif(btrim(contact_person), '') IS NOT NULL
	AND nullif(btrim(phone), '') IS NULL
	AND nullif(btrim(email), '') IS NULL;
