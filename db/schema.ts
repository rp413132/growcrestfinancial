import { pgTable, serial, text, timestamp, integer, boolean, index } from "drizzle-orm/pg-core";

// Agents are created by the admin. Each one is linked to a Netlify Identity login.
export const agents = pgTable("agents", {
  id: serial().primaryKey(),
  identityId: text("identity_id").notNull().unique(),
  name: text().notNull(),
  email: text().notNull().unique(),
  phone: text().notNull().default(""),
  active: boolean().notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Every enquiry submitted on the website.
export const leads = pgTable(
  "leads",
  {
    id: serial().primaryKey(),
    kind: text().notNull(), // Loan | Insurance
    item: text().notNull(), // e.g. Home Loan
    name: text().notNull(),
    mobile: text().notNull(),
    city: text().notNull().default(""),
    amount: text().notNull().default(""),
    details: text().notNull().default(""),
    portInsurer: text("port_insurer").notNull().default(""),
    portSumInsured: text("port_sum_insured").notNull().default(""),
    portRenewal: text("port_renewal").notNull().default(""),
    portMembers: text("port_members").notNull().default(""),
    source: text().notNull().default("website"),
    status: text().notNull().default("new"),
    agentId: integer("agent_id").references(() => agents.id, { onDelete: "set null" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    followUpAt: timestamp("follow_up_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("leads_agent_idx").on(t.agentId), index("leads_created_idx").on(t.createdAt)],
);

// Timeline of notes and changes on a lead.
export const leadNotes = pgTable(
  "lead_notes",
  {
    id: serial().primaryKey(),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    author: text().notNull(),
    body: text().notNull(),
    system: boolean().notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("lead_notes_lead_idx").on(t.leadId)],
);
