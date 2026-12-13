CREATE TABLE "inr_deposit_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"amount_inr" numeric(20, 2) NOT NULL,
	"rate" numeric(14, 6) NOT NULL,
	"credit_usdt" numeric(20, 8) NOT NULL,
	"payment_method_id" text,
	"method_snapshot" jsonb NOT NULL,
	"status" text DEFAULT 'awaiting_payment' NOT NULL,
	"utr" text,
	"screenshot_key" text,
	"screenshot_content_type" text,
	"screenshot_bytes" integer,
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_id" text,
	"reviewed_by_name" text,
	"rejection_reason" text,
	"ledger_tx_id" text,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "inr_deposit_requests_status_known" CHECK ("inr_deposit_requests"."status" in ('awaiting_payment', 'pending_verification', 'credited', 'rejected', 'cancelled')),
	CONSTRAINT "inr_deposit_requests_amount_positive" CHECK ("inr_deposit_requests"."amount_inr" > 0),
	CONSTRAINT "inr_deposit_requests_rate_positive" CHECK ("inr_deposit_requests"."rate" > 0),
	CONSTRAINT "inr_deposit_requests_credit_has_ledger" CHECK (("inr_deposit_requests"."status" = 'credited') = ("inr_deposit_requests"."ledger_tx_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "inr_payment_methods" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"upi_id" text,
	"qr_storage_key" text,
	"account_holder_name" text,
	"bank_name" text,
	"account_number" text,
	"ifsc" text,
	"branch" text,
	"instructions" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_id" text NOT NULL,
	"created_by_name" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_id" text NOT NULL,
	"updated_by_name" text NOT NULL,
	CONSTRAINT "inr_payment_methods_type_known" CHECK ("inr_payment_methods"."type" in ('qr', 'upi', 'upi_qr', 'bank'))
);
--> statement-breakpoint
ALTER TABLE "inr_deposit_requests" ADD CONSTRAINT "inr_deposit_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inr_deposit_requests" ADD CONSTRAINT "inr_deposit_requests_ledger_tx_id_transactions_id_fk" FOREIGN KEY ("ledger_tx_id") REFERENCES "public"."transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inr_deposit_requests_user_idx" ON "inr_deposit_requests" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "inr_deposit_requests_status_idx" ON "inr_deposit_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "inr_deposit_requests_utr_idx" ON "inr_deposit_requests" USING btree ("utr");--> statement-breakpoint
CREATE UNIQUE INDEX "inr_deposit_requests_one_awaiting_per_user_key" ON "inr_deposit_requests" USING btree ("user_id") WHERE "inr_deposit_requests"."status" = 'awaiting_payment';--> statement-breakpoint
CREATE UNIQUE INDEX "inr_deposit_requests_ledger_tx_key" ON "inr_deposit_requests" USING btree ("ledger_tx_id") WHERE "inr_deposit_requests"."ledger_tx_id" is not null;--> statement-breakpoint
CREATE INDEX "inr_payment_methods_enabled_idx" ON "inr_payment_methods" USING btree ("enabled","sort_order");