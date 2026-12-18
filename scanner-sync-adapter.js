/**
 * PitchStats Pro — PitchStats Scanner Sync Adapter & Realtime Bridge
 *
 * Connects PitchStats Pro (Firebase Firestore) to PitchStats Scanner (Supabase PostgreSQL)
 * without modifying any existing PitchStats Pro data structures, UI, AI Hub, or Pitch Lab.
 *
 * Security: Uses ONLY Supabase public anon key + personal user login (RLS enforced).
 * Conflict Safety: Never silently overwrites manually entered batters/bowlers in Firestore.
 */

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const SYNC_CFG_KEY = 'pitchstats_pro_scanner_sync_cfg_v1';
const APPLIED_HASHES_KEY = 'pitchstats_pro_applied_hashes_v1';

function readJson(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
}

function writeJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}

export function normalizeKey(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/\((c|wk|c&wk|sub|imp)\)/gi, '')
        .replace(/[^a-z0-9]/g, '')
        .trim();
}

/**
 * Pure Data Adapter: transforms one Supabase scanner_innings (+ batters + bowlers)
 * into PitchStats Pro's exact `inn1` / `inn2` object format while preserving
 * all existing PitchStats Pro fields (sessions, wickets, etc.).
 */
export function adaptScannerInningsToPitchStats(scannerInnings, existingInn = {}) {
    const rawBatters = Array.isArray(scannerInnings?.scanner_batters) ? scannerInnings.scanner_batters : [];
    const rawBowlers = Array.isArray(scannerInnings?.scanner_bowlers) ? scannerInnings.scanner_bowlers : [];

    // Sort strictly by exact batting_position & bowling_position and deduplicate within role
    const seenBat = new Set();
    const batters = [...rawBatters]
        .sort((a, b) => (Number(a.batting_position) || 0) - (Number(b.batting_position) || 0))
        .filter((b) => {
            const k = b.player_key || normalizeKey(b.player_name);
            if (!k || seenBat.has(k)) return false;
            seenBat.add(k);
            return true;
        })
        .map((b) => {
            const dMode = b.dismissal_mode || (b.is_not_out ? 'not_out' : 'out');
            const status = dMode === 'not_out' ? 'not_out' : (dMode === 'retired_hurt' ? 'retired_hurt' : 'out');
            const entry = {
                name: String(b.player_name || 'Batter').trim(),
                r: Math.max(0, parseInt(b.runs, 10) || 0),
                b: Math.max(0, parseInt(b.balls, 10) || 0),
                fours: Math.max(0, parseInt(b.fours, 10) || 0),
                sixes: Math.max(0, parseInt(b.sixes, 10) || 0),
                dismissalMode: dMode,
                status,
                battingPosition: Number(b.batting_position) || undefined
            };
            if (b.dismissed_by) entry.dismissedBy = String(b.dismissed_by).trim();
            if (b.dismissal_text) entry.dismissalText = String(b.dismissal_text).trim();
            if (dMode === 'run_out') entry.runOut = true;
            if (dMode === 'retired_hurt') entry.retiredHurt = true;
            return entry;
        });

    const seenBowl = new Set();
    const bowlers = [...rawBowlers]
        .sort((a, b) => (Number(a.bowling_position) || 0) - (Number(b.bowling_position) || 0))
        .filter((bw) => {
            const k = bw.player_key || normalizeKey(bw.player_name);
            if (!k || seenBowl.has(k)) return false;
            seenBowl.add(k);
            return true;
        })
        .map((bw) => {
            const entry = {
                name: String(bw.player_name || 'Bowler').trim(),
                o: Number(bw.overs) || 0,
                m: Math.max(0, parseInt(bw.maidens, 10) || 0),
                r: Math.max(0, parseInt(bw.runs_conceded, 10) || 0),
                w: Math.max(0, parseInt(bw.wickets, 10) || 0),
                bowlType: bw.bowl_type === 'spin' ? 'spin' : 'pace',
                bowlingPosition: Number(bw.bowling_position) || undefined
            };
            if (Number(bw.wides) > 0) entry.wd = parseInt(bw.wides, 10);
            if (Number(bw.no_balls) > 0) entry.nb = parseInt(bw.no_balls, 10);
            if (Array.isArray(bw.dismissals) && bw.dismissals.length > 0) {
                entry.dismissals = bw.dismissals.map((x) => String(x || '').trim()).filter(Boolean);
            }
            return entry;
        });

    // Auto-calculate pacers & spinners wickets matching PitchStats Pro's exact logic
    const pacersWkts = bowlers.length > 0
        ? bowlers.reduce((s, bw) => s + (bw.bowlType !== 'spin' ? (bw.w || 0) : 0), 0)
        : (existingInn.pacers ?? 0);
    const spinnersWkts = bowlers.length > 0
        ? bowlers.reduce((s, bw) => s + (bw.bowlType === 'spin' ? (bw.w || 0) : 0), 0)
        : (existingInn.spinners ?? 0);

    const nextInn = {
        ...existingInn, // Preserves ov6, ov10, ov15, ov20, ov6Wkt..ov20Wkt untouched!
        runs: scannerInnings.total_runs !== null && scannerInnings.total_runs !== undefined
            ? Number(scannerInnings.total_runs)
            : (existingInn.runs ?? 0),
        wkts: scannerInnings.total_wickets !== null && scannerInnings.total_wickets !== undefined
            ? Number(scannerInnings.total_wickets)
            : (existingInn.wkts ?? 0),
        overs: scannerInnings.overs_completed !== null && scannerInnings.overs_completed !== undefined
            ? Number(scannerInnings.overs_completed)
            : (existingInn.overs ?? 0),
        pacers: pacersWkts,
        spinners: spinnersWkts,
        batters,
        bowlers,
        extrasTotal: Number(scannerInnings.extras_total) || 0,
        scannerSyncHash: scannerInnings.source_hash || '',
        scannerSyncedAt: scannerInnings.synced_at || new Date().toISOString()
    };

    return nextInn;
}

/**
 * Matches a Supabase scanner_matches record against PitchStats Pro's existing Firestore `allMatches`.
 */
export function findMatchingFirestoreMatch(scannerMatch, allMatches = []) {
    if (!scannerMatch || !Array.isArray(allMatches)) return null;

    // 1. Direct Firestore document ID match (highest accuracy)
    if (scannerMatch.firestore_match_id) {
        const direct = allMatches.find((m) => m.id === scannerMatch.firestore_match_id);
        if (direct) return direct;
    }

    // 2. Canonical match by Team Pair + Format (+ Match No. if provided)
    const st1 = normalizeKey(scannerMatch.team1);
    const st2 = normalizeKey(scannerMatch.team2);
    const sFmt = String(scannerMatch.format || 'T20').toLowerCase();
    const sNo = String(scannerMatch.match_no || '').trim();

    if (!st1 || !st2) return null;

    const candidates = allMatches.filter((m) => {
        const mt1 = normalizeKey(m.team1);
        const mt2 = normalizeKey(m.team2);
        const teamsMatch = (mt1 === st1 && mt2 === st2) || (mt1 === st2 && mt2 === st1);
        const fmtMatch = String(m.format || 'T20').toLowerCase() === sFmt;
        return teamsMatch && fmtMatch;
    });

    if (candidates.length === 0) return null;
    if (sNo && sNo !== '-') {
        const byNo = candidates.find((m) => String(m.matchNo || '').trim() === sNo);
        if (byNo) return byNo;
    }
    return candidates[0];
}

/**
 * Determines whether applying a scanner innings would conflict with existing manual entries.
 */
export function hasManualOverwriteConflict(existingInn, scannerInnings) {
    if (!existingInn) return false;
    const hasExistingPlayers = (Array.isArray(existingInn.batters) && existingInn.batters.length > 0) ||
        (Array.isArray(existingInn.bowlers) && existingInn.bowlers.length > 0);
    if (!hasExistingPlayers) return false;

    // If previously synced from Scanner with same hash -> idempotent, no conflict
    if (existingInn.scannerSyncHash && existingInn.scannerSyncHash === scannerInnings.source_hash) {
        return false;
    }
    // If existing players exist WITHOUT a scannerSyncHash, they were manually entered -> protect them!
    if (!existingInn.scannerSyncHash) {
        return true;
    }
    return false;
}

export function createScannerSyncBridge({
    db,
    collection,
    addDoc,
    updateDoc,
    doc,
    serverTimestamp,
    getIsAdmin,
    getAllMatches,
    showToast,
    onStatusChange
}) {
    let supabase = null;
    let realtimeChannel = null;
    let session = null;
    let pendingConflicts = [];
    let lastSyncAt = null;
    let syncState = 'unconfigured'; // 'unconfigured' | 'signed_out' | 'connected' | 'syncing' | 'conflict'

    const loadCfg = () => readJson(SYNC_CFG_KEY, { supabaseUrl: '', supabaseAnonKey: '', autoApplyToFirestore: true });
    const saveCfg = (cfg) => writeJson(SYNC_CFG_KEY, {
        supabaseUrl: String(cfg.supabaseUrl || '').trim().replace(/\/+$/, ''),
        supabaseAnonKey: String(cfg.supabaseAnonKey || '').trim(),
        autoApplyToFirestore: cfg.autoApplyToFirestore !== false
    });

    const emitStatus = () => {
        onStatusChange?.({
            syncState,
            session,
            pendingConflicts,
            lastSyncAt,
            configured: Boolean(loadCfg().supabaseUrl && loadCfg().supabaseAnonKey)
        });
    };

    function initClient() {
        const cfg = loadCfg();
        if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
            supabase = null;
            syncState = 'unconfigured';
            emitStatus();
            return null;
        }
        supabase = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
            auth: { persistSession: true, autoRefreshToken: true }
        });
        return supabase;
    }

    async function applyInningsRecord(record, forceOverwrite = false) {
        const sMatch = record.scanner_matches;
        if (!sMatch) return { status: 'skipped' };

        const appliedHashes = readJson(APPLIED_HASHES_KEY, {});
        const recordKey = `${record.id}`;
        if (!forceOverwrite && record.source_hash && appliedHashes[recordKey] === record.source_hash) {
            return { status: 'already_applied' };
        }

        const matches = getAllMatches() || [];
        const existingMatch = findMatchingFirestoreMatch(sMatch, matches);
        const innKey = Number(record.innings_number) === 2 ? 'inn2' : 'inn1';

        if (!getIsAdmin()) {
            return { status: 'awaiting_admin_login' };
        }

        if (existingMatch) {
            const existingInn = existingMatch[innKey] || {};
            if (!forceOverwrite && hasManualOverwriteConflict(existingInn, record)) {
                if (!pendingConflicts.some((c) => c.record.id === record.id)) {
                    pendingConflicts.push({ record, existingMatch, innKey });
                }
                syncState = 'conflict';
                emitStatus();
                return { status: 'conflict' };
            }

            const adaptedInn = adaptScannerInningsToPitchStats(record, existingInn);
            await updateDoc(doc(db, 'matches', existingMatch.id), { [innKey]: adaptedInn });

            // Link back firestore_match_id into Supabase for exact future matching
            if (!sMatch.firestore_match_id && supabase) {
                supabase.from('scanner_matches').update({ firestore_match_id: existingMatch.id }).eq('id', sMatch.id).then(() => {});
            }

            appliedHashes[recordKey] = record.source_hash || Date.now();
            writeJson(APPLIED_HASHES_KEY, appliedHashes);
            return { status: 'updated', matchId: existingMatch.id, innKey };
        } else {
            // Create a compatible new match record in PitchStats Pro Firestore
            const adaptedInn = adaptScannerInningsToPitchStats(record, {});
            const emptyInn = { runs: 0, wkts: 0, overs: 0, pacers: 0, spinners: 0 };
            const team1 = sMatch.team1 || (innKey === 'inn1' ? record.batting_team : record.bowling_team) || 'Team 1';
            const team2 = sMatch.team2 || (innKey === 'inn1' ? record.bowling_team : record.batting_team) || 'Team 2';

            const payload = {
                leagueType: 'Domestic',
                format: sMatch.format || 'T20',
                leagueName: sMatch.league_name || 'Scanned Match',
                team1,
                team2,
                venue: sMatch.venue || 'Unknown Venue',
                pitchNo: '-',
                matchNo: sMatch.match_no || '-',
                pitchTrack: '',
                timeOfDay: 'Night',
                pitchCondition: '',
                pitchReport: '',
                superOver: { enabled: false },
                inn1: innKey === 'inn1' ? adaptedInn : emptyInn,
                inn2: innKey === 'inn2' ? adaptedInn : emptyInn,
                winner: 'Result Pending',
                createdAt: serverTimestamp()
            };

            const newRef = await addDoc(collection(db, 'matches'), payload);
            if (supabase) {
                supabase.from('scanner_matches').update({ firestore_match_id: newRef.id }).eq('id', sMatch.id).then(() => {});
            }
            appliedHashes[recordKey] = record.source_hash || Date.now();
            writeJson(APPLIED_HASHES_KEY, appliedHashes);
            return { status: 'created', matchId: newRef.id, innKey };
        }
    }

    async function pullAndSyncNow(silent = false) {
        if (!supabase || !session?.user) return { applied: 0 };
        const cfg = loadCfg();
        syncState = 'syncing';
        emitStatus();

        try {
            const { data, error } = await supabase
                .from('scanner_innings')
                .select('*, scanner_matches(*), scanner_batters(*), scanner_bowlers(*)')
                .in('sync_status', ['synced', 'manually_verified'])
                .order('synced_at', { ascending: true });

            if (error) throw error;

            let applied = 0;
            let conflicts = 0;

            if (cfg.autoApplyToFirestore) {
                for (const rec of (data || [])) {
                    const res = await applyInningsRecord(rec, false);
                    if (res.status === 'updated' || res.status === 'created') applied++;
                    if (res.status === 'conflict') conflicts++;
                }
            }

            lastSyncAt = new Date().toISOString();
            syncState = pendingConflicts.length > 0 ? 'conflict' : 'connected';
            emitStatus();

            if (!silent && applied > 0) {
                showToast?.(`Scanner Sync: ${applied} verified innings applied to PitchStats Pro!`);
            } else if (!silent && conflicts > 0) {
                showToast?.(`Scanner Sync: ${conflicts} conflict(s) held — open Sync modal to resolve`);
            }
            return { applied, conflicts, totalRemote: (data || []).length };
        } catch (err) {
            syncState = 'connected';
            emitStatus();
            if (!silent) showToast?.(`Scanner Sync error: ${err.message}`);
            return { applied: 0, error: err.message };
        }
    }

    async function pushFirestoreMatchesCatalog() {
        if (!supabase || !session?.user) throw new Error('Sign into Supabase first');
        const matches = (getAllMatches() || []).slice(0, 60);
        let pushed = 0;
        for (const m of matches) {
            const matchKey = `fs:${m.id}`;
            const { error } = await supabase.from('scanner_matches').upsert({
                user_id: session.user.id,
                match_key: matchKey,
                firestore_match_id: m.id,
                match_name: `${m.team1 || 'Team 1'} vs ${m.team2 || 'Team 2'}`,
                league_name: m.leagueName || '',
                format: ['T20', 'ODI', 'Test', 'T10'].includes(m.format) ? m.format : 'T20',
                match_no: String(m.matchNo || '-'),
                team1: m.team1 || '',
                team2: m.team2 || '',
                venue: m.venue || ''
            }, { onConflict: 'user_id,match_key' });
            if (!error) pushed++;
        }
        showToast?.(`Linked ${pushed} PitchStats Pro matches with Scanner!`);
        return pushed;
    }

    async function resolveConflict(recordId, action) {
        const idx = pendingConflicts.findIndex((c) => c.record.id === recordId);
        if (idx < 0) return;
        const item = pendingConflicts[idx];
        pendingConflicts.splice(idx, 1);

        if (action === 'accept_scanner') {
            await applyInningsRecord(item.record, true);
            showToast?.('Applied Scanner scorecard to PitchStats Pro');
        } else {
            const appliedHashes = readJson(APPLIED_HASHES_KEY, {});
            appliedHashes[item.record.id] = item.record.source_hash || Date.now();
            writeJson(APPLIED_HASHES_KEY, appliedHashes);
            showToast?.('Kept existing manual PitchStats Pro data');
        }
        syncState = pendingConflicts.length > 0 ? 'conflict' : 'connected';
        emitStatus();
    }

    function startRealtime() {
        if (!supabase || !session?.user) return;
        if (realtimeChannel) {
            supabase.removeChannel(realtimeChannel);
            realtimeChannel = null;
        }
        realtimeChannel = supabase
            .channel('pitchstats-scanner-sync')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'scanner_innings' }, () => {
                pullAndSyncNow(false);
            })
            .subscribe();
    }

    async function connect() {
        const sb = initClient();
        if (!sb) return;
        const { data } = await sb.auth.getSession();
        session = data?.session || null;
        if (!session?.user) {
            syncState = 'signed_out';
            emitStatus();
            return;
        }
        syncState = 'connected';
        emitStatus();
        startRealtime();
        await pullAndSyncNow(true);
    }

    async function signIn(email, password) {
        if (!supabase) initClient();
        if (!supabase) throw new Error('Enter Supabase Project URL and Anon Key first');
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        session = data.session;
        syncState = 'connected';
        emitStatus();
        startRealtime();
        await pullAndSyncNow(false);
    }

    async function signOut() {
        if (realtimeChannel && supabase) {
            supabase.removeChannel(realtimeChannel);
            realtimeChannel = null;
        }
        if (supabase) await supabase.auth.signOut();
        session = null;
        syncState = 'signed_out';
        emitStatus();
    }

    return {
        loadCfg,
        saveCfg,
        connect,
        signIn,
        signOut,
        pullAndSyncNow,
        pushFirestoreMatchesCatalog,
        resolveConflict,
        getStatus: () => ({ syncState, session, pendingConflicts, lastSyncAt })
    };
}
