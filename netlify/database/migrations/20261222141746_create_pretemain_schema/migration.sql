CREATE TYPE "circle_role" AS ENUM('owner', 'member');--> statement-breakpoint
CREATE TYPE "event_type" AS ENUM('item_created', 'item_updated', 'item_shared', 'item_unshared', 'item_archived', 'loan_proposed', 'loan_accepted', 'loan_declined', 'loan_returned', 'gift_proposed', 'gift_accepted', 'gift_declined');--> statement-breakpoint
CREATE TYPE "exchange_status" AS ENUM('pending', 'active', 'declined', 'completed');--> statement-breakpoint
CREATE TYPE "exchange_type" AS ENUM('loan', 'gift');--> statement-breakpoint
CREATE TYPE "item_category" AS ENUM('clothing', 'shoes', 'toys', 'books', 'childcare', 'furniture', 'other');--> statement-breakpoint
CREATE TYPE "item_condition" AS ENUM('new', 'very_good', 'good', 'worn');--> statement-breakpoint
CREATE TYPE "item_season" AS ENUM('all_year', 'spring', 'summer', 'autumn', 'winter');--> statement-breakpoint
CREATE TABLE "circle_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"circle_id" uuid NOT NULL,
	"code_hash" text NOT NULL UNIQUE,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "circle_invitations_code_is_hashed" CHECK ("code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "circle_invitations_expiry" CHECK ("expires_at" > "created_at")
);
--> statement-breakpoint
CREATE TABLE "circle_members" (
	"circle_id" uuid,
	"user_id" uuid,
	"role" "circle_role" DEFAULT 'member'::"circle_role" NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circle_members_pkey" PRIMARY KEY("circle_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "circles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circles_name_length" CHECK (char_length(btrim("name")) between 1 and 100),
	CONSTRAINT "circles_description_length" CHECK (char_length("description") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"item_id" uuid NOT NULL,
	"circle_id" uuid,
	"author_id" uuid NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comments_content_length" CHECK (char_length(btrim("content")) between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "exchanges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"item_id" uuid NOT NULL,
	"item_name" text NOT NULL,
	"type" "exchange_type" NOT NULL,
	"initiator_id" uuid,
	"owner_id" uuid,
	"recipient_id" uuid,
	"status" "exchange_status" DEFAULT 'pending'::"exchange_status" NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"responded_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"due_date" date,
	"note" text,
	CONSTRAINT "exchanges_distinct_parties" CHECK ("owner_id" <> "recipient_id"),
	CONSTRAINT "exchanges_initiator_is_party" CHECK ("initiator_id" = "owner_id" or "initiator_id" = "recipient_id"),
	CONSTRAINT "exchanges_due_date_only_for_loans" CHECK ("due_date" is null or "type" = 'loan'),
	CONSTRAINT "exchanges_note_length" CHECK (char_length("note") <= 500),
	CONSTRAINT "exchanges_status_dates" CHECK (case "status"
        when 'pending' then "responded_at" is null and "started_at" is null and "ended_at" is null
        when 'active' then "type" = 'loan' and "responded_at" is not null and "started_at" is not null and "ended_at" is null
        when 'declined' then "responded_at" is not null and "started_at" is null and "ended_at" is null
        when 'completed' then "responded_at" is not null and "started_at" is not null and "ended_at" is not null
      end),
	CONSTRAINT "exchanges_dates_order" CHECK ("responded_at" >= "proposed_at" and "started_at" >= "responded_at" and "ended_at" >= "started_at")
);
--> statement-breakpoint
CREATE TABLE "item_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"item_id" uuid NOT NULL,
	"actor_id" uuid,
	"type" "event_type" NOT NULL,
	"exchange_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_events_exchange_matches_type" CHECK (("type"::text like 'item\_%') = ("exchange_id" is null))
);
--> statement-breakpoint
CREATE TABLE "item_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"item_id" uuid NOT NULL,
	"storage_key" text NOT NULL UNIQUE,
	"alt_text" text DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "item_photos_item_id_position_key" UNIQUE("item_id","position"),
	CONSTRAINT "item_photos_storage_key_format" CHECK (char_length("storage_key") between 1 and 500 and "storage_key" !~* '^data:'),
	CONSTRAINT "item_photos_alt_text_length" CHECK (char_length("alt_text") <= 300),
	CONSTRAINT "item_photos_position_positive" CHECK ("position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"owner_id" uuid,
	"circle_id" uuid,
	"name" text NOT NULL,
	"category" "item_category" NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"condition" "item_condition" NOT NULL,
	"size" text,
	"recommended_age" text,
	"season" "item_season" DEFAULT 'all_year'::"item_season" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "items_name_length" CHECK (char_length(btrim("name")) between 2 and 100),
	CONSTRAINT "items_description_length" CHECK (char_length("description") <= 1000),
	CONSTRAINT "items_size_length" CHECK (char_length("size") between 1 and 50),
	CONSTRAINT "items_recommended_age_length" CHECK (char_length("recommended_age") between 1 and 50),
	CONSTRAINT "items_without_owner_are_archived" CHECK ("owner_id" is not null or ("archived_at" is not null and "circle_id" is null))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"username" text NOT NULL,
	"password_hash" text,
	"google_subject" text UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_length" CHECK (char_length("username") between 3 and 40),
	CONSTRAINT "users_username_format" CHECK ("username" = btrim("username") and "username" !~ '[@[:cntrl:]]'),
	CONSTRAINT "users_password_is_hashed" CHECK ("password_hash" ~ '^scrypt[$][0-9]+[$][0-9]+[$][0-9]+[$][^$]+[$][^$]+$'),
	CONSTRAINT "users_has_login_method" CHECK ("password_hash" is not null or "google_subject" is not null)
);
--> statement-breakpoint
CREATE INDEX "circle_invitations_circle_id_idx" ON "circle_invitations" ("circle_id");--> statement-breakpoint
CREATE INDEX "circle_invitations_created_by_idx" ON "circle_invitations" ("created_by");--> statement-breakpoint
CREATE INDEX "circle_members_user_id_idx" ON "circle_members" ("user_id");--> statement-breakpoint
CREATE INDEX "circles_created_by_idx" ON "circles" ("created_by");--> statement-breakpoint
CREATE INDEX "comments_item_id_created_at_idx" ON "comments" ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "comments_circle_id_idx" ON "comments" ("circle_id");--> statement-breakpoint
CREATE INDEX "comments_author_id_idx" ON "comments" ("author_id");--> statement-breakpoint
CREATE UNIQUE INDEX "exchanges_one_open_loan_per_item" ON "exchanges" ("item_id") WHERE "type" = 'loan' and "status" in ('pending', 'active');--> statement-breakpoint
CREATE UNIQUE INDEX "exchanges_one_pending_gift_per_item" ON "exchanges" ("item_id") WHERE "type" = 'gift' and "status" = 'pending';--> statement-breakpoint
CREATE INDEX "exchanges_item_id_idx" ON "exchanges" ("item_id");--> statement-breakpoint
CREATE INDEX "exchanges_initiator_id_idx" ON "exchanges" ("initiator_id");--> statement-breakpoint
CREATE INDEX "exchanges_owner_id_idx" ON "exchanges" ("owner_id");--> statement-breakpoint
CREATE INDEX "exchanges_recipient_id_idx" ON "exchanges" ("recipient_id");--> statement-breakpoint
CREATE INDEX "item_events_item_id_created_at_idx" ON "item_events" ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "item_events_actor_id_idx" ON "item_events" ("actor_id");--> statement-breakpoint
CREATE INDEX "item_events_exchange_id_idx" ON "item_events" ("exchange_id");--> statement-breakpoint
CREATE INDEX "items_owner_id_idx" ON "items" ("owner_id");--> statement-breakpoint
CREATE INDEX "items_circle_id_owner_id_idx" ON "items" ("circle_id","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_username_lower_key" ON "users" (lower("username"));--> statement-breakpoint
ALTER TABLE "circle_invitations" ADD CONSTRAINT "circle_invitations_circle_id_circles_id_fkey" FOREIGN KEY ("circle_id") REFERENCES "circles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "circle_invitations" ADD CONSTRAINT "circle_invitations_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "circle_members" ADD CONSTRAINT "circle_members_circle_id_circles_id_fkey" FOREIGN KEY ("circle_id") REFERENCES "circles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "circle_members" ADD CONSTRAINT "circle_members_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "circles" ADD CONSTRAINT "circles_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_item_id_items_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_circle_id_circles_id_fkey" FOREIGN KEY ("circle_id") REFERENCES "circles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_id_users_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_item_id_items_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id");--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_initiator_id_users_id_fkey" FOREIGN KEY ("initiator_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_recipient_id_users_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "item_events" ADD CONSTRAINT "item_events_item_id_items_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "item_events" ADD CONSTRAINT "item_events_actor_id_users_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "item_events" ADD CONSTRAINT "item_events_exchange_id_exchanges_id_fkey" FOREIGN KEY ("exchange_id") REFERENCES "exchanges"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "item_photos" ADD CONSTRAINT "item_photos_item_id_items_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_shared_by_circle_member_fkey" FOREIGN KEY ("circle_id","owner_id") REFERENCES "circle_members"("circle_id","user_id");