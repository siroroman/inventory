-- The item search also matches the invoice supplier and number (to find an item for a warranty claim);
-- same expression as the other search indexes (see 0008).
CREATE INDEX items_invoice_supplier_trgm_idx ON items USING gin (f_unaccent(lower(invoice_supplier)) gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX items_invoice_number_trgm_idx ON items USING gin (f_unaccent(lower(invoice_number)) gin_trgm_ops);
