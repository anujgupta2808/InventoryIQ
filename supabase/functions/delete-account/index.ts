import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Missing authorization header" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: userError } = await supabaseAdmin.auth.getUser(token);

    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let body: { confirmation?: string } = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    if (body?.confirmation !== "DELETE") {
      return new Response(JSON.stringify({ error: "Explicit confirmation ('DELETE') is required." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 1. Inspect all organization memberships for this user
    const { data: memberships, error: memErr } = await supabaseAdmin
      .from("organization_members")
      .select("organization_id, role")
      .eq("user_id", user.id);

    if (memErr) {
      throw new Error(`Failed to inspect organization memberships: ${memErr.message}`);
    }

    const deletedOrganizationIds: string[] = [];

    for (const membership of memberships || []) {
      if (membership.role === "owner") {
        // Check whether another owner exists for this organization
        const { data: otherOwners } = await supabaseAdmin
          .from("organization_members")
          .select("id")
          .eq("organization_id", membership.organization_id)
          .eq("role", "owner")
          .neq("user_id", user.id)
          .limit(1);

        if (!otherOwners || otherOwners.length === 0) {
          // Delete the organization (cascades products, sales, purchases, customers, suppliers, members, invites, devices, licenses, logs)
          const { error: orgDelErr } = await supabaseAdmin
            .from("organizations")
            .delete()
            .eq("id", membership.organization_id);

          if (orgDelErr) {
            throw new Error(`Failed to delete organization data: ${orgDelErr.message}`);
          }
          deletedOrganizationIds.push(membership.organization_id);
        }
      }
    }

    // 2. Clean user-scoped records cleanly before removing auth user
    if (user.email) {
      await supabaseAdmin
        .from("organization_invitations")
        .delete()
        .ilike("email", user.email.trim().toLowerCase());
    }
    await supabaseAdmin
      .from("audit_logs")
      .update({ user_name: "Deleted User" })
      .eq("user_id", user.id);
    await supabaseAdmin.from("organization_members").delete().eq("user_id", user.id);
    await supabaseAdmin.from("devices").delete().eq("user_id", user.id);
    await supabaseAdmin.from("user_sessions").delete().eq("user_id", user.id);
    await supabaseAdmin.from("security_events").delete().eq("user_id", user.id);
    await supabaseAdmin.from("profiles").delete().eq("id", user.id);

    // 3. Permanently hard-delete user from Supabase Auth (auth.users)
    const { error: deleteUserErr } = await supabaseAdmin.auth.admin.deleteUser(user.id, false);
    if (deleteUserErr) {
      throw new Error(`Failed to delete auth account: ${deleteUserErr.message}`);
    }

    return new Response(
      JSON.stringify({
        success: true,
        deletedUserId: user.id,
        deletedOrganizationIds,
        message: "Account and associated database records permanently deleted.",
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    return new Response(JSON.stringify({ error: (error as Error).message || "Account deletion failed." }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
