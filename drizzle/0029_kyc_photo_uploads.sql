ALTER TABLE "kyc_submissions" ADD COLUMN "photo_uploads" jsonb;--> statement-breakpoint
-- Referral notifications are on by default (new referrals and commissions are
-- real account events). Only the default changes: a customer's own choice in
-- user_notification_preferences is untouched.
UPDATE "notification_categories" SET "default_enabled" = true, "description" = 'New referrals joining, commissions earned and credited.' WHERE "id" = 'referral';
