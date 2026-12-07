import type { Config } from "@netlify/functions";
import { Hono, type Context as HonoContext } from "hono";
import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { admin, getUser, login, logout, refreshSession, AuthError } from "@netlify/identity";
import { db } from "../../db/index.js";
import { agents, leadNotes, leads } from "../../db/schema.js";

// The CRM API lives in a Netlify Function (not a Netlify Server) because the
// Identity admin operations used to create agent logins need the operator token
// that only the Functions runtime provides.

const STATUSES = ["new", "contacted", "interested", "documents", "follow_up", "converted", "lost"] as const;

type Me =
  | { role: "admin"; id: string; email: string; name: string; agentId: null }
  | { role: "agent"; id: string; email: string; name: string; agentId: number };

const app = new Hono().basePath("/api");

const clip = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const bad = (c: HonoContext, msg: string, status: 400 | 401 | 403 | 404 | 409 | 500 = 400) =>
  c.json({ error: msg }, status);

async function currentUser(): Promise<Me | null> {
  try {
    await refreshSession();
  } catch {
    /* ignore — falls through to getUser */
  }
  const user = await getUser();
  if (!user) return null;
  const roles = user.roles ?? [];
  if (roles.includes("admin")) {
    return { role: "admin", id: user.id, email: user.email ?? "", name: user.name || "Admin", agentId: null };
  }
  const [agent] = await db.select().from(agents).where(eq(agents.identityId, user.id)).limit(1);
  if (!agent || !agent.active) return null;
  return { role: "agent", id: user.id, email: agent.email, name: agent.name, agentId: agent.id };
}

async function requireUser(c: HonoContext) {
  const me = await currentUser();
  if (!me) return { me: null, res: bad(c, "Please log in.", 401) };
  return { me, res: null };
}

/* ---------------- Public: website enquiry ---------------- */

app.post("/leads", async (c) => {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== "object") return bad(c, "Invalid request.");
  if (clip(b.hp)) return c.json({ ok: true }); // honeypot: silently accept bots
  const name = clip(b.name, 120);
  const mobile = clip(b.mobile, 15).replace(/\s/g, "");
  const kind = clip(b.kind, 20) === "Insurance" ? "Insurance" : "Loan";
  const item = clip(b.item, 80) || "Not specified";
  if (name.length < 2) return bad(c, "Please enter your name.");
  if (!/^[6-9]\d{9}$/.test(mobile)) return bad(c, "Please enter a valid 10-digit mobile number.");

  const [lead] = await db
    .insert(leads)
    .values({
      kind,
      item,
      name,
      mobile,
      city: clip(b.city, 80),
      amount: clip(b.amount, 60),
      details: clip(b.details, 2000),
      portInsurer: clip(b.portInsurer, 120),
      portSumInsured: clip(b.portSumInsured, 60),
      portRenewal: clip(b.portRenewal, 60),
      portMembers: clip(b.portMembers, 10),
      source: clip(b.source, 60) || "website",
    })
    .returning({ id: leads.id });
  return c.json({ ok: true, id: lead.id }, 201);
});

/* ---------------- Auth ---------------- */

app.post("/auth/login", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const email = clip(b.email, 200).toLowerCase();
  const password = typeof b.password === "string" ? b.password : "";
  if (!email || !password) return bad(c, "Enter your email and password.");
  try {
    await login(email, password);
  } catch (e) {
    if (e instanceof AuthError && (e.status === 400 || e.status === 401)) return bad(c, "Wrong email or password.", 401);
    return bad(c, "Login is not available right now. Please try again.", 500);
  }
  return c.json({ ok: true });
});

app.post("/auth/logout", async (c) => {
  try {
    await logout();
  } catch {
    /* cookies are cleared anyway */
  }
  return c.json({ ok: true });
});

app.get("/me", async (c) => {
  const me = await currentUser();
  if (!me) {
    const user = await getUser();
    // Logged in to Identity but not an admin or an active agent
    if (user) return c.json({ error: "Your account does not have CRM access. Contact the admin." }, 403);
    return bad(c, "Please log in.", 401);
  }
  return c.json(me);
});

/* ---------------- Leads ---------------- */

app.get("/leads", async (c) => {
  const { me, res } = await requireUser(c);
  if (!me) return res;
  const status = c.req.query("status");
  const agent = c.req.query("agent");
  const q = clip(c.req.query("q"), 80);

  const where: SQL[] = [];
  if (me.role === "agent") where.push(eq(leads.agentId, me.agentId));
  else if (agent === "none") where.push(sql`${leads.agentId} is null`);
  else if (agent && /^\d+$/.test(agent)) where.push(eq(leads.agentId, Number(agent)));
  if (status && (STATUSES as readonly string[]).includes(status)) where.push(eq(leads.status, status));
  if (q) {
    const like = `%${q}%`;
    where.push(or(ilike(leads.name, like), ilike(leads.mobile, like), ilike(leads.city, like), ilike(leads.item, like))!);
  }

  const rows = await db
    .select({
      lead: leads,
      agentName: agents.name,
    })
    .from(leads)
    .leftJoin(agents, eq(leads.agentId, agents.id))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(leads.createdAt))
    .limit(500);

  return c.json(rows.map((r) => ({ ...r.lead, agentName: r.agentName })));
});

async function loadLeadFor(me: Me, id: number) {
  const [row] = await db
    .select({ lead: leads, agentName: agents.name, agentPhone: agents.phone })
    .from(leads)
    .leftJoin(agents, eq(leads.agentId, agents.id))
    .where(eq(leads.id, id))
    .limit(1);
  if (!row) return null;
  if (me.role === "agent" && row.lead.agentId !== me.agentId) return null;
  return { ...row.lead, agentName: row.agentName, agentPhone: row.agentPhone };
}

app.get("/leads/:id{[0-9]+}", async (c) => {
  const { me, res } = await requireUser(c);
  if (!me) return res;
  const lead = await loadLeadFor(me, Number(c.req.param("id")));
  if (!lead) return bad(c, "Lead not found.", 404);
  const notes = await db
    .select()
    .from(leadNotes)
    .where(eq(leadNotes.leadId, lead.id))
    .orderBy(desc(leadNotes.createdAt));
  return c.json({ ...lead, notes });
});

app.patch("/leads/:id{[0-9]+}", async (c) => {
  const { me, res } = await requireUser(c);
  if (!me) return res;
  const lead = await loadLeadFor(me, Number(c.req.param("id")));
  if (!lead) return bad(c, "Lead not found.", 404);
  const b = await c.req.json().catch(() => ({}));

  const set: Partial<typeof leads.$inferInsert> = {};
  const log: string[] = [];

  if (typeof b.status === "string" && b.status !== lead.status) {
    if (!(STATUSES as readonly string[]).includes(b.status)) return bad(c, "Unknown status.");
    set.status = b.status;
    log.push(`Status changed to "${b.status.replace("_", " ")}"`);
  }
  if ("followUpAt" in b) {
    const d = b.followUpAt ? new Date(b.followUpAt) : null;
    if (d && isNaN(d.getTime())) return bad(c, "Invalid follow-up date.");
    set.followUpAt = d;
    log.push(d ? `Follow-up set for ${d.toISOString().slice(0, 10)}` : "Follow-up cleared");
  }
  if ("agentId" in b) {
    if (me.role !== "admin") return bad(c, "Only the admin can assign leads.", 403);
    if (b.agentId === null || b.agentId === "") {
      if (lead.agentId !== null) {
        set.agentId = null;
        set.assignedAt = null;
        log.push("Unassigned");
      }
    } else {
      const agentId = Number(b.agentId);
      const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
      if (!agent || !agent.active) return bad(c, "That agent is not active.");
      if (agentId !== lead.agentId) {
        set.agentId = agentId;
        set.assignedAt = new Date();
        log.push(`Assigned to ${agent.name}`);
      }
    }
  }

  if (!log.length) return c.json({ ok: true });
  set.updatedAt = new Date();
  await db.update(leads).set(set).where(eq(leads.id, lead.id));
  await db.insert(leadNotes).values(log.map((body) => ({ leadId: lead.id, author: me.name, body, system: true })));
  return c.json({ ok: true });
});

app.post("/leads/:id{[0-9]+}/notes", async (c) => {
  const { me, res } = await requireUser(c);
  if (!me) return res;
  const lead = await loadLeadFor(me, Number(c.req.param("id")));
  if (!lead) return bad(c, "Lead not found.", 404);
  const b = await c.req.json().catch(() => ({}));
  const body = clip(b.body, 2000);
  if (!body) return bad(c, "Write a note first.");
  await db.insert(leadNotes).values({ leadId: lead.id, author: me.name, body });
  await db.update(leads).set({ updatedAt: new Date() }).where(eq(leads.id, lead.id));
  return c.json({ ok: true }, 201);
});

app.delete("/leads/:id{[0-9]+}", async (c) => {
  const { me, res } = await requireUser(c);
  if (!me) return res;
  if (me.role !== "admin") return bad(c, "Only the admin can delete leads.", 403);
  await db.delete(leads).where(eq(leads.id, Number(c.req.param("id"))));
  return c.json({ ok: true });
});

/* ---------------- Agents (admin only) ---------------- */

async function requireAdmin(c: HonoContext) {
  const { me, res } = await requireUser(c);
  if (!me) return { me: null, res };
  if (me.role !== "admin") return { me: null, res: bad(c, "Admin only.", 403) };
  return { me, res: null };
}

app.get("/agents", async (c) => {
  const { me, res } = await requireAdmin(c);
  if (!me) return res;
  const rows = await db
    .select({
      id: agents.id,
      name: agents.name,
      email: agents.email,
      phone: agents.phone,
      active: agents.active,
      createdAt: agents.createdAt,
      total: sql<number>`count(${leads.id})::int`,
      open: sql<number>`count(${leads.id}) filter (where ${leads.status} not in ('converted','lost'))::int`,
      converted: sql<number>`count(${leads.id}) filter (where ${leads.status} = 'converted')::int`,
    })
    .from(agents)
    .leftJoin(leads, eq(leads.agentId, agents.id))
    .groupBy(agents.id)
    .orderBy(agents.name);
  return c.json(rows);
});

app.post("/agents", async (c) => {
  const { me, res } = await requireAdmin(c);
  if (!me) return res;
  const b = await c.req.json().catch(() => ({}));
  const name = clip(b.name, 120);
  const email = clip(b.email, 200).toLowerCase();
  const phone = clip(b.phone, 15).replace(/\D/g, "");
  const password = typeof b.password === "string" ? b.password : "";
  if (name.length < 2) return bad(c, "Enter the agent's name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(c, "Enter a valid email.");
  if (password.length < 8) return bad(c, "Password must be at least 8 characters.");

  const [existing] = await db.select({ id: agents.id }).from(agents).where(eq(agents.email, email)).limit(1);
  if (existing) return bad(c, "An agent with this email already exists.", 409);

  let identityId: string;
  try {
    const user = await admin.createUser({
      email,
      password,
      data: { app_metadata: { roles: ["agent"] }, user_metadata: { full_name: name } },
    });
    identityId = user.id;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/already|exists|registered/i.test(msg)) return bad(c, "This email already has a login.", 409);
    return bad(c, "Could not create the login. " + msg, 500);
  }

  const [agent] = await db.insert(agents).values({ identityId, name, email, phone }).returning();
  return c.json(agent, 201);
});

app.patch("/agents/:id{[0-9]+}", async (c) => {
  const { me, res } = await requireAdmin(c);
  if (!me) return res;
  const id = Number(c.req.param("id"));
  const [agent] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  if (!agent) return bad(c, "Agent not found.", 404);
  const b = await c.req.json().catch(() => ({}));

  const set: Partial<typeof agents.$inferInsert> = {};
  if (typeof b.name === "string" && clip(b.name, 120).length >= 2) set.name = clip(b.name, 120);
  if (typeof b.phone === "string") set.phone = clip(b.phone, 15).replace(/\D/g, "");
  if (typeof b.active === "boolean") set.active = b.active;

  if (typeof b.password === "string" && b.password) {
    if (b.password.length < 8) return bad(c, "Password must be at least 8 characters.");
    try {
      await admin.updateUser(agent.identityId, { password: b.password });
    } catch (e) {
      return bad(c, "Could not change the password. " + (e instanceof Error ? e.message : ""), 500);
    }
  }
  if (Object.keys(set).length) await db.update(agents).set(set).where(eq(agents.id, id));
  return c.json({ ok: true });
});

app.notFound((c) => bad(c, "Not found.", 404));
app.onError((err, c) => {
  console.error(err);
  return bad(c, "Something went wrong. Please try again.", 500);
});

export default (req: Request) => app.fetch(req);

export const config: Config = {
  path: "/api/*",
};
