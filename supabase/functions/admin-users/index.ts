// =====================================================================
//  Supabase Edge Function: admin-users
//  Lets the admin manage logins from the dashboard (Users tab):
//    list · create · reset_password · set_active (disable / enable)
//  Only callers whose profile role is "admin" are allowed.
//
//  Optional secret: USERNAME_DOMAIN (default "darvan.local").
//  Must match USERNAME_DOMAIN in web/config.js.
// =====================================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Caller must be a logged-in admin
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: { user: caller } } = await sb.auth.getUser(token);
    if (!caller) return json({ error: "Please log in again." }, 401);
    const { data: me } = await sb.from("profiles").select("role").eq("id", caller.id).single();
    if (me?.role !== "admin") return json({ error: "Admins only." }, 403);

    const body = await req.json().catch(() => ({}));
    const domain = Deno.env.get("USERNAME_DOMAIN") || "darvan.local";

    switch (body.action) {
      case "list": {
        const { data: profiles, error } = await sb.from("profiles")
          .select("id, username, full_name, role, created_at").order("username");
        if (error) throw error;
        const { data: au } = await sb.auth.admin.listUsers({ perPage: 1000 });
        const now = new Date();
        const disabled = new Map(
          (au?.users ?? []).map((u) => [u.id, !!u.banned_until && new Date(u.banned_until) > now]),
        );
        return json({ users: profiles.map((p) => ({ ...p, active: !disabled.get(p.id) })) });
      }

      case "create": {
        const username = String(body.username ?? "").trim().toLowerCase();
        const password = String(body.password ?? "");
        const full_name = String(body.full_name ?? "").trim().slice(0, 80) || null;
        const role = body.role === "admin" ? "admin" : "worker";
        if (!/^[a-z0-9._-]{2,32}$/.test(username)) {
          return json({ error: "Username: 2–32 characters — letters, numbers, dot, dash or underscore." }, 400);
        }
        if (password.length < 8) return json({ error: "Password must be at least 8 characters." }, 400);

        const { data, error } = await sb.auth.admin.createUser({
          email: `${username}@${domain}`,
          password,
          email_confirm: true,
          user_metadata: { username, full_name },
        });
        if (error) {
          return json({ error: /already|exists|registered/i.test(error.message) ? "That username is already taken." : error.message }, 400);
        }
        if (role === "admin") await sb.from("profiles").update({ role }).eq("id", data.user.id);
        return json({ ok: true });
      }

      case "reset_password": {
        const password = String(body.password ?? "");
        if (password.length < 8) return json({ error: "Password must be at least 8 characters." }, 400);
        const { error } = await sb.auth.admin.updateUserById(String(body.user_id), { password });
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }

      case "set_active": {
        if (body.user_id === caller.id) return json({ error: "You can't disable your own account." }, 400);
        const { error } = await sb.auth.admin.updateUserById(String(body.user_id), {
          ban_duration: body.active ? "none" : "876000h", // ~100 years = disabled
        });
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }

      default:
        return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: "Server error. Please try again." }, 500);
  }
});
