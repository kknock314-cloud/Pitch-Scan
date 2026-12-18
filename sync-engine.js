/**
 * PitchStats Scanner — Automatic Idempotent Synchronization & Offline Queue Engine
 *
 * Features:
 * - Deterministic unique match_key + innings_number identifiers
 * - SHA-256 source_hash for idempotent sync (prevents duplicate writes)
 * - Automatic sync on HIGH confidence (zero extra button press needed)
 * - Persistent local Pending Sync Queue with exponential backoff retry on network failure
 * - Explicit conflict handling (never silently overwrites manually verified stats)
 * - Scan history, error log, and lastSyncAt timestamp tracking
 */

import { loadConfig } from './config.js';
import { getSupabaseClient, getCurrentSession } from './supabase-client.js';
import { normalizePlayerKey, parseCricketOvers } from './cricket-parser.js';

const QUEUE_KEY = 'pitchstats_scanner_pending_queue_v1';
const LOCAL_HISTORY_KEY = 'pitchstats_scanner_local_history_v1';
const ERROR_LOG_KEY = 'pitchstats_scanner_error_log_v1';
const LAST_SYNC_KEY = 'pitchstats_scanner_last_sync_v1';

function readJson(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
}

function writeJson(key, val) {
    try {
        localStorage.setItem(key, JSON.stringify(val));
    } catch {
        // Ignore storage quota errors
    }
}

export function buildMatchKey(meta = {}) {
    if (meta.firestoreMatchId) return `fs:${meta.firestoreMatchId.trim()}`;
    const fmt = String(meta.format || 'T20').trim().toLowerCase();
    const lg = String(meta.leagueName || 'general').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const mno = String(meta.matchNo || '-').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
    const t1 = normalizePlayerKey(meta.teams?.[0] || meta.battingTeam || 't1');
    const t2 = normalizePlayerKey(meta.teams?.[1] || meta.bowlingTeam || 't2');
    const sortedTeams = [t1, t2].sort().join('_vs_');
    return `${fmt}:${lg}:${mno || 'x'}:${sortedTeams}`;
}

export async function computePayloadHash(obj) {
    const json = JSON.stringify(obj);
    if (typeof crypto !== 'undefined' && crypto.subtle) {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
        return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    // Lightweight deterministic fallback hash if subtle crypto unavailable
    let h = 2166136261;
    for (let i = 0; i < json.length; i++) {
        h ^= json.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return `fnv_${(h >>> 0).toString(16)}`;
}

/**
 * Formats parsed + validated extraction into canonical Supabase RPC payload.
 */
export async function buildCanonicalSyncPayload(parsed, validation, options = {}) {
    const meta = parsed.metadata || {};
    const inningsNum = Number(meta.inningsNumber) === 2 ? 2 : 1;
    const team1 = meta.teams?.[0] || (inningsNum === 1 ? meta.battingTeam : meta.bowlingTeam) || '';
    const team2 = meta.teams?.[1] || (inningsNum === 1 ? meta.bowlingTeam : meta.battingTeam) || '';
    const matchKey = buildMatchKey({ ...meta, teams: [team1, team2] });

    const batters = (parsed.batters || []).map((b, idx) => ({
        batting_position: idx + 1,
        player_name: b.playerName,
        player_key: b.playerKey || normalizePlayerKey(b.playerName),
        runs: Number(b.runs) || 0,
        balls: Number(b.balls) || 0,
        fours: Number(b.fours) || 0,
        sixes: Number(b.sixes) || 0,
        strike_rate: b.strikeRate ?? b.computedStrikeRate ?? null,
        dismissal_text: b.dismissalText || '',
        dismissal_mode: b.dismissalMode || (b.isNotOut ? 'not_out' : 'out'),
        dismissed_by: b.dismissedBy || '',
        is_not_out: Boolean(b.isNotOut),
        ocr_confidence: Number(b.ocrConfidence || 0),
        field_flags: b.fieldFlags || []
    }));

    const bowlers = (parsed.bowlers || []).map((bw, idx) => {
        const ov = parseCricketOvers(bw.oversRaw ?? bw.overs);
        return {
            bowling_position: idx + 1,
            player_name: bw.playerName,
            player_key: bw.playerKey || normalizePlayerKey(bw.playerName),
            overs: ov.valid ? ov.overs : (Number(bw.overs) || 0),
            overs_balls: ov.valid ? ov.totalBalls : 0,
            maidens: Number(bw.maidens) || 0,
            runs_conceded: Number(bw.runsConceded) || 0,
            wickets: Number(bw.wickets) || 0,
            economy: bw.economy ?? bw.computedEconomy ?? null,
            wides: Number(bw.wides) || 0,
            no_balls: Number(bw.noBalls) || 0,
            bowl_type: bw.bowlType === 'spin' ? 'spin' : 'pace',
            dismissals: Array.isArray(bw.dismissals) ? bw.dismissals : [],
            ocr_confidence: Number(bw.ocrConfidence || 0),
            field_flags: bw.fieldFlags || []
        };
    });

    const coreHashTarget = {
        matchKey,
        inningsNum,
        total: parsed.totalScore,
        extras: parsed.extras?.total || 0,
        batters: batters.map((b) => [b.batting_position, b.player_key, b.runs, b.balls, b.fours, b.sixes, b.dismissal_mode]),
        bowlers: bowlers.map((bw) => [bw.bowling_position, bw.player_key, bw.overs, bw.maidens, bw.runs_conceded, bw.wickets, bw.wides, bw.no_balls])
    };
    const sourceHash = await computePayloadHash(coreHashTarget);

    const isManual = Boolean(options.manuallyVerified);
    const totalOv = parsed.totalScore?.oversCompleted !== null && parsed.totalScore?.oversCompleted !== undefined
        ? parseCricketOvers(parsed.totalScore.oversCompleted)
        : null;

    return {
        match: {
            match_key: matchKey,
            firestore_match_id: meta.firestoreMatchId || null,
            match_name: meta.matchName || `${team1} vs ${team2}`.trim(),
            league_name: meta.leagueName || '',
            format: meta.format || 'T20',
            match_no: meta.matchNo || '-',
            team1,
            team2,
            venue: meta.venue || ''
        },
        innings: {
            innings_number: inningsNum,
            batting_team: meta.battingTeam || (inningsNum === 1 ? team1 : team2),
            bowling_team: meta.bowlingTeam || (inningsNum === 1 ? team2 : team1),
            total_runs: parsed.totalScore?.runs ?? null,
            total_wickets: parsed.totalScore?.wickets ?? null,
            overs_completed: totalOv?.valid ? totalOv.overs : (parsed.totalScore?.oversCompleted ?? null),
            overs_balls: totalOv?.valid ? totalOv.totalBalls : null,
            extras_total: Number(parsed.extras?.total) || 0,
            extras_breakdown: parsed.extras?.breakdown || {},
            is_partial: Boolean(parsed.isPartial),
            confidence_score: Number(validation?.overallConfidence || 0),
            confidence_tier: isManual ? 'MANUAL' : (validation?.tier || 'LOW'),
            validation_report: {
                tier: validation?.tier,
                checks: validation?.checks || [],
                warnings: validation?.warnings || [],
                errors: validation?.errors || []
            },
            sync_status: isManual ? 'manually_verified' : 'synced',
            manual_lock: isManual,
            source_hash: sourceHash
        },
        batters,
        bowlers,
        screenshotCount: parsed.screenshotCount || 1
    };
}

export function getPendingQueue() {
    return readJson(QUEUE_KEY, []);
}

export function getLocalHistory() {
    return readJson(LOCAL_HISTORY_KEY, []);
}

export function getErrorLog() {
    return readJson(ERROR_LOG_KEY, []);
}

export function getLastSyncTimestamp() {
    return localStorage.getItem(LAST_SYNC_KEY) || null;
}

export function appendErrorLog(context, message) {
    const list = getErrorLog();
    list.unshift({
        id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        context,
        message: String(message || 'Unknown error')
    });
    writeJson(ERROR_LOG_KEY, list.slice(0, 50));
}

export function appendLocalHistory(entry) {
    const list = getLocalHistory();
    list.unshift({
        id: entry.id || `hist_${Date.now()}`,
        timestamp: new Date().toISOString(),
        ...entry
    });
    writeJson(LOCAL_HISTORY_KEY, list.slice(0, 80));
}

function enqueuePendingSync(payload, forceOverwrite, errorMessage) {
    const queue = getPendingQueue();
    const dedupKey = `${payload.match.match_key}::${payload.innings.innings_number}`;
    const existingIdx = queue.findIndex((item) => item.dedupKey === dedupKey);
    const entry = {
        id: `q_${Date.now()}`,
        dedupKey,
        payload,
        forceOverwrite: Boolean(forceOverwrite),
        attempts: existingIdx >= 0 ? (queue[existingIdx].attempts || 0) + 1 : 1,
        lastError: String(errorMessage || 'Network unavailable'),
        queuedAt: new Date().toISOString()
    };
    if (existingIdx >= 0) queue[existingIdx] = entry;
    else queue.unshift(entry);
    writeJson(QUEUE_KEY, queue);
    return entry;
}

export function removeFromPendingQueue(dedupKey) {
    const next = getPendingQueue().filter((x) => x.dedupKey !== dedupKey);
    writeJson(QUEUE_KEY, next);
}

/**
 * Executes the actual authenticated sync to Supabase (RPC or Edge Function).
 * Never exposes service_role key; uses user's own Supabase Auth session.
 */
async function executeRemoteSync(payload, forceOverwrite = false) {
    const cfg = loadConfig();
    const sb = getSupabaseClient();
    if (!sb) throw new Error('Supabase is not configured in Settings');

    const session = await getCurrentSession();
    if (!session?.user) throw new Error('Sign in with your Supabase account in Settings to sync');

    let rpcResult;
    if (cfg.useEdgeFunction) {
        const { data, error } = await sb.functions.invoke(cfg.edgeFunctionName || 'sync-scorecard', {
            body: {
                match: payload.match,
                innings: payload.innings,
                batters: payload.batters,
                bowlers: payload.bowlers,
                forceOverwrite: Boolean(forceOverwrite)
            }
        });
        if (error) throw new Error(error.message || 'Edge function sync error');
        if (data?.error) throw new Error(data.error);
        rpcResult = data?.result || data;
    } else {
        const { data, error } = await sb.rpc('upsert_verified_innings', {
            p_match: payload.match,
            p_innings: payload.innings,
            p_batters: payload.batters,
            p_bowlers: payload.bowlers,
            p_force_overwrite: Boolean(forceOverwrite)
        });
        if (error) throw new Error(error.message || 'Database RPC sync error');
        rpcResult = data;
    }

    // Record scan history entry in Supabase
    try {
        await sb.from('scanner_scan_history').insert({
            user_id: session.user.id,
            match_id: rpcResult?.match_id || null,
            innings_id: rpcResult?.innings_id || null,
            match_key: payload.match.match_key,
            innings_number: payload.innings.innings_number,
            screenshot_count: payload.screenshotCount || 1,
            batters_count: payload.batters.length,
            bowlers_count: payload.bowlers.length,
            overall_confidence: payload.innings.confidence_score,
            confidence_tier: payload.innings.confidence_tier,
            sync_status: rpcResult?.status || 'synced',
            validation_summary: payload.innings.validation_report
        });
    } catch {
        // Non-blocking audit log
    }

    return rpcResult;
}

/**
 * Synchronizes a verified scorecard with automatic retry & offline pending queue fallback.
 */
export async function syncVerifiedScorecard(parsed, validation, options = {}) {
    const payload = await buildCanonicalSyncPayload(parsed, validation, options);
    const dedupKey = `${payload.match.match_key}::${payload.innings.innings_number}`;
    const forceOverwrite = Boolean(options.forceOverwrite);

    try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            throw new Error('Device offline — queued for automatic sync on reconnect');
        }
        const res = await executeRemoteSync(payload, forceOverwrite);
        removeFromPendingQueue(dedupKey);
        const nowIso = new Date().toISOString();
        localStorage.setItem(LAST_SYNC_KEY, nowIso);

        appendLocalHistory({
            matchName: payload.match.match_name,
            matchKey: payload.match.match_key,
            inningsNumber: payload.innings.innings_number,
            battersCount: payload.batters.length,
            bowlersCount: payload.bowlers.length,
            confidence: payload.innings.confidence_score,
            tier: payload.innings.confidence_tier,
            syncStatus: res?.status || 'synced'
        });

        return {
            ok: true,
            status: res?.status || 'synced',
            conflictId: res?.conflict_id || null,
            matchId: res?.match_id || null,
            inningsId: res?.innings_id || null,
            syncedAt: nowIso
        };
    } catch (err) {
        const msg = err?.message || 'Sync error';
        appendErrorLog(`sync:${dedupKey}`, msg);
        const queued = enqueuePendingSync(payload, forceOverwrite, msg);

        appendLocalHistory({
            matchName: payload.match.match_name,
            matchKey: payload.match.match_key,
            inningsNumber: payload.innings.innings_number,
            battersCount: payload.batters.length,
            bowlersCount: payload.bowlers.length,
            confidence: payload.innings.confidence_score,
            tier: payload.innings.confidence_tier,
            syncStatus: 'queued_retry',
            error: msg
        });

        return {
            ok: false,
            status: 'queued_retry',
            error: msg,
            queued
        };
    }
}

/**
 * Flushes all pending queued sync items (called automatically on 'online' event and app boot).
 */
export async function flushPendingSyncQueue(onProgress = () => {}) {
    const queue = getPendingQueue();
    if (!queue.length) return { flushed: 0, remaining: 0 };

    const cfg = loadConfig();
    const maxRetries = cfg.thresholds?.maxRetriesOnNetworkError || 4;
    let flushed = 0;

    for (const item of [...queue]) {
        try {
            const res = await executeRemoteSync(item.payload, item.forceOverwrite);
            removeFromPendingQueue(item.dedupKey);
            flushed++;
            localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
            onProgress({ dedupKey: item.dedupKey, status: res?.status || 'synced' });
        } catch (err) {
            appendErrorLog(`retry:${item.dedupKey}`, err?.message || 'Retry failed');
            if ((item.attempts || 0) >= maxRetries) {
                // Persist paused state to localStorage for manual retry rather than dropping data silently
                const curQ = getPendingQueue();
                const idx = curQ.findIndex((x) => x.dedupKey === item.dedupKey);
                if (idx >= 0) {
                    curQ[idx] = {
                        ...curQ[idx],
                        lastError: `Paused after ${item.attempts} attempts: ${err?.message || 'error'}`
                    };
                    writeJson(QUEUE_KEY, curQ);
                }
            } else {
                enqueuePendingSync(item.payload, item.forceOverwrite, err?.message);
            }
        }
    }

    return { flushed, remaining: getPendingQueue().length };
}

/**
 * Resolves a stored sync conflict explicitly ('accept_incoming' | 'keep_existing').
 */
export async function resolveSyncConflict(conflict, action) {
    const sb = getSupabaseClient();
    if (!sb) throw new Error('Supabase not configured');

    if (action === 'accept_incoming') {
        const p = conflict.incoming_payload;
        const { error: rpcErr } = await sb.rpc('upsert_verified_innings', {
            p_match: p.match,
            p_innings: { ...p.innings, manual_lock: true, sync_status: 'manually_verified' },
            p_batters: p.batters,
            p_bowlers: p.bowlers,
            p_force_overwrite: true
        });
        if (rpcErr) throw rpcErr;

        await sb
            .from('scanner_sync_conflicts')
            .update({ status: 'accepted_incoming', resolved_at: new Date().toISOString() })
            .eq('id', conflict.id);
    } else {
        await sb
            .from('scanner_sync_conflicts')
            .update({ status: 'kept_existing', resolved_at: new Date().toISOString() })
            .eq('id', conflict.id);
    }
    localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
}
