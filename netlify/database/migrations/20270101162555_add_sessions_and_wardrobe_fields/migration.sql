CREATE TYPE "age_range" AS ENUM('0_3_months', '3_6_months', '6_12_months', '12_18_months', '18_24_months', '2_3_years', '4_5_years', '6_8_years', '9_12_years', 'teen', 'adult', 'all_ages');--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sessions_token_is_hashed" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "items" DROP CONSTRAINT "items_recommended_age_length";--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "is_available" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ALTER COLUMN "recommended_age" SET DATA TYPE "age_range" USING "recommended_age"::"age_range";--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" ("expires_at");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_sheet_is_complete" CHECK ("owner_id" is null or ("size" is not null and "recommended_age" is not null));