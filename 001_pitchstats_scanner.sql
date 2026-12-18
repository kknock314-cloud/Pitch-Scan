-- ============================================================================
-- PitchStats Scanner — Supabase PostgreSQL Schema, Strict RLS & Atomic Sync RPC
-- Personal-use, zero service-role key in frontend, idempotent & conflict-safe.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. MATCHES TABLE (Canonical match identity & PitchStats Pro Firestore link)
CREATE TABLE IF NOT EXISTS public.scanner_matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    match_key TEXT NOT NULL,
    firestore_match_id TEXT,
    match_name TEXT NOT NULL DEFAULT '',
    league_name TEXT NOT NULL DEFAULT '',
    format TEXT NOT NULL DEFAULT 'T20' CHECK (format IN ('T20', 'ODI', 'Test', 'T10')),
    match_no TEXT NOT NULL DEFAULT '-',
    team1 TEXT NOT NULL DEFAULT '',
    team2 TEXT NOT NULL DEFAULT '',
    venue TEXT NOT NULL DEFAULT '',
    match_date DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_scanner_matches_user_key UNIQUE (user_id, match_key)
);

CREATE INDEX IF NOT EXISTS idx_scanner_matches_user ON public.scanner_matches(user_id);
CREATE INDEX IF NOT EXISTS idx_scanner_matches_firestore ON public.scanner_matches(user_id, firestore_match_id);

-- 2. INNINGS TABLE (Strict 1st / 2nd innings separation, validation & sync state)
CREATE TABLE IF NOT EXISTS public.scanner_innings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    match_id UUID NOT NULL REFERENCES public.scanner_matches(id) ON DELETE CASCADE,
    innings_number SMALLINT NOT NULL CHECK (innings_number IN (1, 2)),
    batting_team TEXT NOT NULL DEFAULT '',
    bowling_team TEXT NOT NULL DEFAULT '',
    total_runs INTEGER CHECK (total_runs IS NULL OR total_runs >= 0),
    total_wickets SMALLINT CHECK (total_wickets IS NULL OR (total_wickets >= 0 AND total_wickets <= 10)),
    overs_completed NUMERIC(4,1) CHECK (overs_completed IS NULL OR overs_completed >= 0),
    overs_balls INTEGER CHECK (overs_balls IS NULL OR overs_balls >= 0),
    extras_total INTEGER NOT NULL DEFAULT 0 CHECK (extras_total >= 0),
    extras_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_partial BOOLEAN NOT NULL DEFAULT FALSE,
    confidence_score NUMERIC(5,4) NOT NULL DEFAULT 0,
    confidence_tier TEXT NOT NULL DEFAULT 'LOW' CHECK (confidence_tier IN ('HIGH', 'MEDIUM', 'LOW', 'MANUAL')),
    validation_report JSONB NOT NULL DEFAULT '{}'::jsonb,
    sync_status TEXT NOT NULL DEFAULT 'synced' CHECK (sync_status IN ('synced', 'pending_review', 'conflict', 'failed', 'manually_verified')),
    manual_lock BOOLEAN NOT NULL DEFAULT FALSE,
    source_hash TEXT NOT NULL DEFAULT '',
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_scanner_innings_match_num UNIQUE (user_id, match_id, innings_number)
);

CREATE INDEX IF NOT EXISTS idx_scanner_innings_user_sync ON public.scanner_innings(user_id, sync_status, updated_at DESC);

-- 3. BATTERS TABLE (Exact batting order preserved; unique per innings + player_key)
CREATE TABLE IF NOT EXISTS public.scanner_batters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    innings_id UUID NOT NULL REFERENCES public.scanner_innings(id) ON DELETE CASCADE,
    batting_position SMALLINT NOT NULL CHECK (batting_position >= 1 AND batting_position <= 11),
    player_name TEXT NOT NULL,
    player_key TEXT NOT NULL,
    runs INTEGER NOT NULL DEFAULT 0 CHECK (runs >= 0),
    balls INTEGER NOT NULL DEFAULT 0 CHECK (balls >= 0),
    fours INTEGER NOT NULL DEFAULT 0 CHECK (fours >= 0),
    sixes INTEGER NOT NULL DEFAULT 0 CHECK (sixes >= 0),
    strike_rate NUMERIC(6,2),
    dismissal_text TEXT NOT NULL DEFAULT '',
    dismissal_mode TEXT NOT NULL DEFAULT 'out' CHECK (dismissal_mode IN ('out', 'not_out', 'run_out', 'retired_hurt')),
    dismissed_by TEXT NOT NULL DEFAULT '',
    is_not_out BOOLEAN NOT NULL DEFAULT FALSE,
    ocr_confidence NUMERIC(5,4) NOT NULL DEFAULT 0,
    field_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_scanner_batters_innings_player UNIQUE (innings_id, player_key),
    CONSTRAINT uq_scanner_batters_innings_pos UNIQUE (innings_id, batting_position)
);

CREATE INDEX IF NOT EXISTS idx_scanner_batters_innings ON public.scanner_batters(innings_id, batting_position);

-- 4. BOWLERS TABLE (Exact bowling order preserved; separate from batters so dual-role players work)
CREATE TABLE IF NOT EXISTS public.scanner_bowlers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    innings_id UUID NOT NULL REFERENCES public.scanner_innings(id) ON DELETE CASCADE,
    bowling_position SMALLINT NOT NULL CHECK (bowling_position >= 1 AND bowling_position <= 11),
    player_name TEXT NOT NULL,
    player_key TEXT NOT NULL,
    overs NUMERIC(4,1) NOT NULL DEFAULT 0 CHECK (overs >= 0),
    overs_balls INTEGER NOT NULL DEFAULT 0 CHECK (overs_balls >= 0),
    maidens INTEGER NOT NULL DEFAULT 0 CHECK (maidens >= 0),
    runs_conceded INTEGER NOT NULL DEFAULT 0 CHECK (runs_conceded >= 0),
    wickets SMALLINT NOT NULL DEFAULT 0 CHECK (wickets >= 0 AND wickets <= 10),
    economy NUMERIC(6,2),
    wides INTEGER NOT NULL DEFAULT 0 CHECK (wides >= 0),
    no_balls INTEGER NOT NULL DEFAULT 0 CHECK (no_balls >= 0),
    bowl_type TEXT NOT NULL DEFAULT 'pace' CHECK (bowl_type IN ('pace', 'spin')),
    dismissals JSONB NOT NULL DEFAULT '[]'::jsonb,
    ocr_confidence NUMERIC(5,4) NOT NULL DEFAULT 0,
    field_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_scanner_bowlers_innings_player UNIQUE (innings_id, player_key),
    CONSTRAINT uq_scanner_bowlers_innings_pos UNIQUE (innings_id, bowling_position)
);

CREATE INDEX IF NOT EXISTS idx_scanner_bowlers_innings ON public.scanner_bowlers(innings_id, bowling_position);

-- 5. SCAN HISTORY & AUDIT LOG
CREATE TABLE IF NOT EXISTS public.scanner_scan_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    match_id UUID REFERENCES public.scanner_matches(id) ON DELETE SET NULL,
    innings_id UUID REFERENCES public.scanner_innings(id) ON DELETE SET NULL,
    match_key TEXT NOT NULL DEFAULT '',
    innings_number SMALLINT,
    screenshot_count SMALLINT NOT NULL DEFAULT 1,
    batters_count SMALLINT NOT NULL DEFAULT 0,
    bowlers_count SMALLINT NOT NULL DEFAULT 0,
    overall_confidence NUMERIC(5,4) NOT NULL DEFAULT 0,
    confidence_tier TEXT NOT NULL DEFAULT 'LOW',
    sync_status TEXT NOT NULL DEFAULT 'pending',
    validation_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scanner_history_user_time ON public.scanner_scan_history(user_id, created_at DESC);

-- 6. SYNC CONFLICTS TABLE (Protects manually verified stats from silent overwrite)
CREATE TABLE IF NOT EXISTS public.scanner_sync_conflicts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    match_id UUID NOT NULL REFERENCES public.scanner_matches(id) ON DELETE CASCADE,
    innings_id UUID NOT NULL REFERENCES public.scanner_innings(id) ON DELETE CASCADE,
    innings_number SMALLINT NOT NULL CHECK (innings_number IN (1, 2)),
    incoming_hash TEXT NOT NULL,
    incoming_payload JSONB NOT NULL,
    reason TEXT NOT NULL DEFAULT 'Manually verified innings already exists',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted_incoming', 'kept_existing', 'dismissed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_scanner_conflicts_open ON public.scanner_sync_conflicts(user_id, status);

-- ============================================================================
-- UPDATED_AT TRIGGER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.scanner_touch_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_scanner_matches_updated ON public.scanner_matches;
CREATE TRIGGER trg_scanner_matches_updated
    BEFORE UPDATE ON public.scanner_matches
    FOR EACH ROW EXECUTE FUNCTION public.scanner_touch_updated_at();

DROP TRIGGER IF EXISTS trg_scanner_innings_updated ON public.scanner_innings;
CREATE TRIGGER trg_scanner_innings_updated
    BEFORE UPDATE ON public.scanner_innings
    FOR EACH ROW EXECUTE FUNCTION public.scanner_touch_updated_at();

-- ============================================================================
-- STRICT ROW LEVEL SECURITY (Personal-use isolation: auth.uid() = user_id)
-- ============================================================================
ALTER TABLE public.scanner_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scanner_innings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scanner_batters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scanner_bowlers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scanner_scan_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scanner_sync_conflicts ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'scanner_matches',
        'scanner_innings',
        'scanner_batters',
        'scanner_bowlers',
        'scanner_scan_history',
        'scanner_sync_conflicts'
    ] LOOP
        EXECUTE format('DROP POLICY IF EXISTS "owner_select_%s" ON public.%I;', tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS "owner_insert_%s" ON public.%I;', tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS "owner_update_%s" ON public.%I;', tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS "owner_delete_%s" ON public.%I;', tbl, tbl);

        EXECUTE format('CREATE POLICY "owner_select_%s" ON public.%I FOR SELECT USING (auth.uid() = user_id);', tbl, tbl);
        EXECUTE format('CREATE POLICY "owner_insert_%s" ON public.%I FOR INSERT WITH CHECK (auth.uid() = user_id);', tbl, tbl);
        EXECUTE format('CREATE POLICY "owner_update_%s" ON public.%I FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);', tbl, tbl);
        EXECUTE format('CREATE POLICY "owner_delete_%s" ON public.%I FOR DELETE USING (auth.uid() = user_id);', tbl, tbl);
    END LOOP;
END $$;

-- ============================================================================
-- ATOMIC IDEMPOTENT UPSERT RPC (Runs as SECURITY INVOKER -> respects RLS!)
-- Protects manually verified innings via conflict detection unless p_force_overwrite = TRUE.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.upsert_verified_innings(
    p_match JSONB,
    p_innings JSONB,
    p_batters JSONB,
    p_bowlers JSONB,
    p_force_overwrite BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_match_id UUID;
    v_innings_id UUID;
    v_existing_innings public.scanner_innings%ROWTYPE;
    v_innings_num SMALLINT := COALESCE((p_innings->>'innings_number')::SMALLINT, 1);
    v_source_hash TEXT := COALESCE(p_innings->>'source_hash', '');
    v_conflict_id UUID;
    v_bat JSONB;
    v_bowl JSONB;
    v_pos SMALLINT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF v_innings_num NOT IN (1, 2) THEN
        RAISE EXCEPTION 'innings_number must be 1 or 2';
    END IF;

    -- 1. Idempotent upsert match
    INSERT INTO public.scanner_matches (
        user_id, match_key, firestore_match_id, match_name, league_name,
        format, match_no, team1, team2, venue
    )
    VALUES (
        v_uid,
        COALESCE(NULLIF(TRIM(p_match->>'match_key'), ''), gen_random_uuid()::TEXT),
        NULLIF(TRIM(COALESCE(p_match->>'firestore_match_id', '')), ''),
        COALESCE(p_match->>'match_name', ''),
        COALESCE(p_match->>'league_name', ''),
        COALESCE(NULLIF(p_match->>'format', ''), 'T20'),
        COALESCE(NULLIF(p_match->>'match_no', ''), '-'),
        COALESCE(p_match->>'team1', ''),
        COALESCE(p_match->>'team2', ''),
        COALESCE(p_match->>'venue', '')
    )
    ON CONFLICT (user_id, match_key) DO UPDATE SET
        firestore_match_id = COALESCE(EXCLUDED.firestore_match_id, public.scanner_matches.firestore_match_id),
        match_name = CASE WHEN EXCLUDED.match_name <> '' THEN EXCLUDED.match_name ELSE public.scanner_matches.match_name END,
        league_name = CASE WHEN EXCLUDED.league_name <> '' THEN EXCLUDED.league_name ELSE public.scanner_matches.league_name END,
        team1 = CASE WHEN EXCLUDED.team1 <> '' THEN EXCLUDED.team1 ELSE public.scanner_matches.team1 END,
        team2 = CASE WHEN EXCLUDED.team2 <> '' THEN EXCLUDED.team2 ELSE public.scanner_matches.team2 END,
        venue = CASE WHEN EXCLUDED.venue <> '' THEN EXCLUDED.venue ELSE public.scanner_matches.venue END,
        updated_at = NOW()
    RETURNING id INTO v_match_id;

    -- 2. Check existing innings for idempotency or manual-verification conflict
    SELECT * INTO v_existing_innings
    FROM public.scanner_innings
    WHERE user_id = v_uid AND match_id = v_match_id AND innings_number = v_innings_num;

    IF FOUND THEN
        -- Exact same content already synced -> idempotent no-op
        IF v_source_hash <> '' AND v_existing_innings.source_hash = v_source_hash AND NOT p_force_overwrite THEN
            RETURN jsonb_build_object(
                'status', 'already_synced',
                'match_id', v_match_id,
                'innings_id', v_existing_innings.id,
                'synced_at', v_existing_innings.synced_at
            );
        END IF;

        -- Existing record is manually verified / locked -> raise conflict instead of silent overwrite
        IF v_existing_innings.manual_lock = TRUE AND NOT p_force_overwrite THEN
            INSERT INTO public.scanner_sync_conflicts (
                user_id, match_id, innings_id, innings_number, incoming_hash, incoming_payload, reason
            )
            VALUES (
                v_uid, v_match_id, v_existing_innings.id, v_innings_num, v_source_hash,
                jsonb_build_object('match', p_match, 'innings', p_innings, 'batters', p_batters, 'bowlers', p_bowlers),
                'Target innings is manually verified/locked. Explicit conflict resolution required.'
            )
            RETURNING id INTO v_conflict_id;

            RETURN jsonb_build_object(
                'status', 'conflict',
                'conflict_id', v_conflict_id,
                'match_id', v_match_id,
                'innings_id', v_existing_innings.id
            );
        END IF;

        UPDATE public.scanner_innings SET
            batting_team = COALESCE(NULLIF(p_innings->>'batting_team', ''), batting_team),
            bowling_team = COALESCE(NULLIF(p_innings->>'bowling_team', ''), bowling_team),
            total_runs = (p_innings->>'total_runs')::INTEGER,
            total_wickets = (p_innings->>'total_wickets')::SMALLINT,
            overs_completed = (p_innings->>'overs_completed')::NUMERIC,
            overs_balls = (p_innings->>'overs_balls')::INTEGER,
            extras_total = COALESCE((p_innings->>'extras_total')::INTEGER, 0),
            extras_breakdown = COALESCE(p_innings->'extras_breakdown', '{}'::jsonb),
            is_partial = COALESCE((p_innings->>'is_partial')::BOOLEAN, FALSE),
            confidence_score = COALESCE((p_innings->>'confidence_score')::NUMERIC, 0),
            confidence_tier = COALESCE(NULLIF(p_innings->>'confidence_tier', ''), 'HIGH'),
            validation_report = COALESCE(p_innings->'validation_report', '{}'::jsonb),
            sync_status = COALESCE(NULLIF(p_innings->>'sync_status', ''), 'synced'),
            manual_lock = COALESCE((p_innings->>'manual_lock')::BOOLEAN, manual_lock),
            source_hash = v_source_hash,
            synced_at = NOW(),
            updated_at = NOW()
        WHERE id = v_existing_innings.id
        RETURNING id INTO v_innings_id;
    ELSE
        INSERT INTO public.scanner_innings (
            user_id, match_id, innings_number, batting_team, bowling_team,
            total_runs, total_wickets, overs_completed, overs_balls,
            extras_total, extras_breakdown, is_partial,
            confidence_score, confidence_tier, validation_report,
            sync_status, manual_lock, source_hash, synced_at
        )
        VALUES (
            v_uid, v_match_id, v_innings_num,
            COALESCE(p_innings->>'batting_team', ''),
            COALESCE(p_innings->>'bowling_team', ''),
            (p_innings->>'total_runs')::INTEGER,
            (p_innings->>'total_wickets')::SMALLINT,
            (p_innings->>'overs_completed')::NUMERIC,
            (p_innings->>'overs_balls')::INTEGER,
            COALESCE((p_innings->>'extras_total')::INTEGER, 0),
            COALESCE(p_innings->'extras_breakdown', '{}'::jsonb),
            COALESCE((p_innings->>'is_partial')::BOOLEAN, FALSE),
            COALESCE((p_innings->>'confidence_score')::NUMERIC, 0),
            COALESCE(NULLIF(p_innings->>'confidence_tier', ''), 'HIGH'),
            COALESCE(p_innings->'validation_report', '{}'::jsonb),
            COALESCE(NULLIF(p_innings->>'sync_status', ''), 'synced'),
            COALESCE((p_innings->>'manual_lock')::BOOLEAN, FALSE),
            v_source_hash,
            NOW()
        )
        RETURNING id INTO v_innings_id;
    END IF;

    -- 3. Atomically replace batters in exact batting order
    DELETE FROM public.scanner_batters WHERE innings_id = v_innings_id AND user_id = v_uid;
    v_pos := 0;
    FOR v_bat IN SELECT * FROM jsonb_array_elements(COALESCE(p_batters, '[]'::jsonb)) LOOP
        v_pos := v_pos + 1;
        INSERT INTO public.scanner_batters (
            user_id, innings_id, batting_position, player_name, player_key,
            runs, balls, fours, sixes, strike_rate,
            dismissal_text, dismissal_mode, dismissed_by, is_not_out,
            ocr_confidence, field_flags
        )
        VALUES (
            v_uid, v_innings_id,
            COALESCE((v_bat->>'batting_position')::SMALLINT, v_pos),
            COALESCE(v_bat->>'player_name', ''),
            COALESCE(v_bat->>'player_key', ''),
            COALESCE((v_bat->>'runs')::INTEGER, 0),
            COALESCE((v_bat->>'balls')::INTEGER, 0),
            COALESCE((v_bat->>'fours')::INTEGER, 0),
            COALESCE((v_bat->>'sixes')::INTEGER, 0),
            (v_bat->>'strike_rate')::NUMERIC,
            COALESCE(v_bat->>'dismissal_text', ''),
            COALESCE(NULLIF(v_bat->>'dismissal_mode', ''), 'out'),
            COALESCE(v_bat->>'dismissed_by', ''),
            COALESCE((v_bat->>'is_not_out')::BOOLEAN, FALSE),
            COALESCE((v_bat->>'ocr_confidence')::NUMERIC, 0),
            COALESCE(v_bat->'field_flags', '[]'::jsonb)
        )
        ON CONFLICT (innings_id, player_key) DO NOTHING;
    END LOOP;

    -- 4. Atomically replace bowlers in exact bowling order
    DELETE FROM public.scanner_bowlers WHERE innings_id = v_innings_id AND user_id = v_uid;
    v_pos := 0;
    FOR v_bowl IN SELECT * FROM jsonb_array_elements(COALESCE(p_bowlers, '[]'::jsonb)) LOOP
        v_pos := v_pos + 1;
        INSERT INTO public.scanner_bowlers (
            user_id, innings_id, bowling_position, player_name, player_key,
            overs, overs_balls, maidens, runs_conceded, wickets,
            economy, wides, no_balls, bowl_type, dismissals,
            ocr_confidence, field_flags
        )
        VALUES (
            v_uid, v_innings_id,
            COALESCE((v_bowl->>'bowling_position')::SMALLINT, v_pos),
            COALESCE(v_bowl->>'player_name', ''),
            COALESCE(v_bowl->>'player_key', ''),
            COALESCE((v_bowl->>'overs')::NUMERIC, 0),
            COALESCE((v_bowl->>'overs_balls')::INTEGER, 0),
            COALESCE((v_bowl->>'maidens')::INTEGER, 0),
            COALESCE((v_bowl->>'runs_conceded')::INTEGER, 0),
            COALESCE((v_bowl->>'wickets')::SMALLINT, 0),
            (v_bowl->>'economy')::NUMERIC,
            COALESCE((v_bowl->>'wides')::INTEGER, 0),
            COALESCE((v_bowl->>'no_balls')::INTEGER, 0),
            CASE WHEN (v_bowl->>'bowl_type') = 'spin' THEN 'spin' ELSE 'pace' END,
            COALESCE(v_bowl->'dismissals', '[]'::jsonb),
            COALESCE((v_bowl->>'ocr_confidence')::NUMERIC, 0),
            COALESCE(v_bowl->'field_flags', '[]'::jsonb)
        )
        ON CONFLICT (innings_id, player_key) DO NOTHING;
    END LOOP;

    RETURN jsonb_build_object(
        'status', 'synced',
        'match_id', v_match_id,
        'innings_id', v_innings_id,
        'synced_at', NOW()
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.upsert_verified_innings(JSONB, JSONB, JSONB, JSONB, BOOLEAN) TO authenticated;

-- Enable Supabase Realtime on innings & conflicts so PitchStats Pro receives instant updates
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.scanner_innings;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.scanner_sync_conflicts;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
    END IF;
END $$;
