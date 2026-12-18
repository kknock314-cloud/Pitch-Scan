// Supabase Edge Function: sync-scorecard
// Deploy with: supabase functions deploy sync-scorecard
// Verifies the caller's Supabase Auth JWT and invokes upsert_verified_innings under RLS.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Missing Authorization header" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

    // Forward caller JWT so PostgreSQL RLS enforces auth.uid() = user_id strictly
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: "Unauthorized user session" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const { match, innings, batters, bowlers, forceOverwrite = false } = body ?? {};

    if (!match?.match_key || ![1, 2].includes(Number(innings?.innings_number))) {
      return new Response(
        JSON.stringify({ error: "Invalid payload: match.match_key and innings.innings_number (1 or 2) required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Server-side cricket sanity guard (never silently modifies values)
    const cleanBatters = Array.isArray(batters) ? batters : [];
    const cleanBowlers = Array.isArray(bowlers) ? bowlers : [];
    if (cleanBatters.length > 11 || cleanBowlers.length > 11) {
      return new Response(
        JSON.stringify({ error: "Cricket rule violation: more than 11 players in one innings table" }),
        { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { data, error } = await supabase.rpc("upsert_verified_innings", {
      p_match: match,
      p_innings: innings,
      p_batters: cleanBatters,
      p_bowlers: cleanBowlers,
      p_force_overwrite: Boolean(forceOverwrite),
    });

    if (error) {
      return new Response(JSON.stringify({ error: error.message }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ ok: true, result: data }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : "Server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
