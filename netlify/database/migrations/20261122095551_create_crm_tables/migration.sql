CREATE TABLE "agents" (
	"id" serial PRIMARY KEY,
	"identity_id" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"phone" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead_notes" (
	"id" serial PRIMARY KEY,
	"lead_id" integer NOT NULL,
	"author" text NOT NULL,
	"body" text NOT NULL,
	"system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" serial PRIMARY KEY,
	"kind" text NOT NULL,
	"item" text NOT NULL,
	"name" text NOT NULL,
	"mobile" text NOT NULL,
	"city" text DEFAULT '' NOT NULL,
	"amount" text DEFAULT '' NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"port_insurer" text DEFAULT '' NOT NULL,
	"port_sum_insured" text DEFAULT '' NOT NULL,
	"port_renewal" text DEFAULT '' NOT NULL,
	"port_members" text DEFAULT '' NOT NULL,
	"source" text DEFAULT 'website' NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"agent_id" integer,
	"assigned_at" timestamp with time zone,
	"follow_up_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "lead_notes_lead_idx" ON "lead_notes" ("lead_id");--> statement-breakpoint
CREATE INDEX "leads_agent_idx" ON "leads" ("agent_id");--> statement-breakpoint
CREATE INDEX "leads_created_idx" ON "leads" ("created_at");--> statement-breakpoint
ALTER TABLE "lead_notes" ADD CONSTRAINT "lead_notes_lead_id_leads_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE SET NULL;