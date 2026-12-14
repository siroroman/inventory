CREATE TABLE "service_provider_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_provider_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"role" text NOT NULL,
	"name" text,
	"phone" text,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "service_provider_contacts_provider_id_sort_order_key" UNIQUE("service_provider_id","sort_order"),
	CONSTRAINT "service_provider_contacts_role_not_blank" CHECK (btrim("service_provider_contacts"."role") <> ''),
	CONSTRAINT "service_provider_contacts_phone_or_email" CHECK (coalesce(btrim("service_provider_contacts"."phone"), '') <> '' OR coalesce(btrim("service_provider_contacts"."email"), '') <> '')
);
--> statement-breakpoint
ALTER TABLE "service_provider_contacts" ADD CONSTRAINT "service_provider_contacts_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_provider_contacts" ADD CONSTRAINT "service_provider_contacts_provider_id_fk" FOREIGN KEY ("service_provider_id") REFERENCES "public"."service_providers"("id") ON DELETE restrict ON UPDATE no action;