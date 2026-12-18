/**
 * PitchStats Scanner — Secure Supabase Client
 * Uses ONLY the public anon key + authenticated user JWT (Supabase Auth).
 * NEVER stores or uses a service_role key in frontend code.
 */

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { loadConfig, hasSupabaseConfig } from './config.js';

let client = null;
let activeUrl = '';
let activeKey = '';

export function getSupabaseClient(forceRecreate = false) {
    const cfg = loadConfig();
    if (!hasSupabaseConfig(cfg)) return null;

    if (!forceRecreate && client && activeUrl === cfg.supabaseUrl && activeKey === cfg.supabaseAnonKey) {
        return client;
    }

    activeUrl = cfg.supabaseUrl;
    activeKey = cfg.supabaseAnonKey;
    client = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
        }
    });
    return client;
}

export async function getCurrentSession() {
    const sb = getSupabaseClient();
    if (!sb) return null;
    const { data } = await sb.auth.getSession();
    return data?.session || null;
}

export async function signInEmail(email, password) {
    const sb = getSupabaseClient();
    if (!sb) throw new Error('Configure Supabase URL and Anon Key in Settings first.');
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
}

export async function signUpEmail(email, password) {
    const sb = getSupabaseClient();
    if (!sb) throw new Error('Configure Supabase URL and Anon Key in Settings first.');
    const { data, error } = await sb.auth.signUp({ email, password });
    if (error) throw error;
    return data;
}

export async function signOutUser() {
    const sb = getSupabaseClient();
    if (!sb) return;
    await sb.auth.signOut();
}

export function onAuthChanged(callback) {
    const sb = getSupabaseClient();
    if (!sb) return () => {};
    const { data } = sb.auth.onAuthStateChange((_event, session) => {
        callback(session || null);
    });
    return () => data?.subscription?.unsubscribe?.();
}

export async function fetchKnownMatches(limit = 40) {
    const sb = getSupabaseClient();
    if (!sb) return [];
    const { data, error } = await sb
        .from('scanner_matches')
        .select('id, match_key, firestore_match_id, match_name, league_name, format, match_no, team1, team2, venue, updated_at')
        .order('updated_at', { ascending: false })
        .limit(limit);
    if (error) throw error;
    return data || [];
}

export async function fetchRemoteScanHistory(limit = 30) {
    const sb = getSupabaseClient();
    if (!sb) return [];
    const { data, error } = await sb
        .from('scanner_scan_history')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit);
    if (error) throw error;
    return data || [];
}

export async function fetchOpenConflicts() {
    const sb = getSupabaseClient();
    if (!sb) return [];
    const { data, error } = await sb
        .from('scanner_sync_conflicts')
        .select('*, scanner_matches(match_name, team1, team2, match_no)')
        .eq('status', 'open')
        .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
}
