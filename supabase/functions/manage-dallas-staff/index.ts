import { createClient } from "npm:@supabase/supabase-js@2.89.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !serviceKey || !anonKey) return json({ error: "Dallas staff management is not configured on the server." }, 500);

  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Sign in as the Dallas owner first." }, 401);

  const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: userData, error: userError } = await authClient.auth.getUser(token);
  if (userError || !userData.user) return json({ error: "Your session is invalid or expired. Sign in again." }, 401);
  const caller = userData.user;

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request body." }, 400); }
  const action = String(body?.action || "");
  const businessId = String(body?.businessId || "").trim();

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  let membershipQuery = admin
    .from("business_members")
    .select("business_id, role")
    .eq("user_id", caller.id)
    .eq("role", "owner");
  if (businessId) membershipQuery = membershipQuery.eq("business_id", businessId);
  const { data: ownerMembership, error: ownerError } = await membershipQuery.maybeSingle();
  if (ownerError) return json({ error: "Could not identify the active Dallas workspace. Sign out and sign in again, then retry." }, 409);
  if (!ownerMembership) return json({ error: "Only the Dallas owner can manage staff accounts in this workspace." }, 403);

  if (action === "list") {
    const { data: members, error } = await admin
      .from("business_members")
      .select("user_id,role,created_at")
      .eq("business_id", ownerMembership.business_id)
      .in("role", ["manager", "cashier"])
      .order("created_at", { ascending: true });
    if (error) return json({ error: "Could not load staff accounts." }, 500);
    const { data: users, error: usersError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (usersError) return json({ error: "Could not load staff account email addresses." }, 500);
    const emails = new Map((users.users || []).map((u: any) => [u.id, u.email || ""]));
    const phones = new Map((users.users || []).map((u: any) => [u.id, u.phone || ""]));
    return json({ staff: (members || []).map((m: any) => ({ ...m, email: emails.get(m.user_id) || "", phone: phones.get(m.user_id) || "" })) });
  }

  if (action === "create") {
    const email = String(body?.email || "").trim().toLowerCase();
    const password = String(body?.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter a valid cashier email address." }, 400);
    if (email === (caller.email || "").toLowerCase()) return json({ error: "The owner email cannot also be used for a cashier account." }, 400);
    if (password.length < 8) return json({ error: "Use a password with at least 8 characters." }, 400);
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { dallas_role: "cashier" },
    });
    if (createError || !created.user) return json({ error: createError?.message || "Could not create the cashier account." }, 400);
    const { error: memberInsertError } = await admin.from("business_members").insert({
      business_id: ownerMembership.business_id,
      user_id: created.user.id,
      role: "cashier",
      added_by: caller.id,
    });
    if (memberInsertError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return json({ error: "The account was created but could not be added to Dallas. The account creation was rolled back." }, 500);
    }
    return json({ ok: true, staff: { user_id: created.user.id, email, role: "cashier" } }, 201);
  }

  if (action === "remove") {
    const userId = String(body?.userId || "");
    if (!userId) return json({ error: "Select a staff account to remove." }, 400);
    if (userId === caller.id) return json({ error: "You cannot remove your own owner access." }, 400);
    const { data: member, error: memberError } = await admin
      .from("business_members")
      .select("user_id,role")
      .eq("business_id", ownerMembership.business_id)
      .eq("user_id", userId)
      .maybeSingle();
    if (memberError || !member || !["manager", "cashier"].includes(member.role)) return json({ error: "That staff account was not found." }, 404);
    const { error } = await admin.from("business_members").delete().eq("business_id", ownerMembership.business_id).eq("user_id", userId);
    if (error) return json({ error: "Could not remove staff access." }, 500);
    return json({ ok: true });
  }

  return json({ error: "Unsupported staff management action." }, 400);
});