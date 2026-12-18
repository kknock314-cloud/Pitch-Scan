/**
 * PitchStats Scanner — Configuration & Thresholds Store
 * Zero hardcoded credentials or service-role keys.
 * All Supabase settings (Project URL + Public Anon Key only) and validation thresholds
 * are stored locally in the user's browser and editable from Settings.
 */

const CONFIG_STORAGE_KEY = 'pitchstats_scanner_config_v1';

export const DEFAULT_CONFIG = {
    supabaseUrl: '',
    supabaseAnonKey: '',
    useEdgeFunction: false,
    edgeFunctionName: 'sync-scorecard',
    autoSyncHighConfidence: true,
    thresholds: {
        // Configurable confidence cutoffs (0.00 - 1.00), calibrated against scorecard test suites
        highConfidenceMin: 0.88,
        mediumConfidenceMin: 0.68,
        minRowConfidenceForHigh: 0.78,
        minPlayerNameConfidence: 0.75,
        minTableClassificationConfidence: 0.80,
        strikeRateTolerance: 0.35,
        economyTolerance: 0.18,
        maxRetriesOnNetworkError: 4
    },
    imageDefaults: {
        preset: 'auto', // 'auto' | 'dark_ui' | 'light_ui' | 'high_contrast'
        autoTrimHeaderPct: 0,
        upscaleFactor: 1.6
    }
};

export function loadConfig() {
    try {
        const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
        if (!raw) return structuredClone(DEFAULT_CONFIG);
        const parsed = JSON.parse(raw);
        return {
            ...DEFAULT_CONFIG,
            ...parsed,
            thresholds: { ...DEFAULT_CONFIG.thresholds, ...(parsed.thresholds || {}) },
            imageDefaults: { ...DEFAULT_CONFIG.imageDefaults, ...(parsed.imageDefaults || {}) }
        };
    } catch {
        return structuredClone(DEFAULT_CONFIG);
    }
}

export function saveConfig(nextCfg) {
    const merged = {
        ...DEFAULT_CONFIG,
        ...nextCfg,
        supabaseUrl: String(nextCfg?.supabaseUrl || '').trim().replace(/\/+$/, ''),
        supabaseAnonKey: String(nextCfg?.supabaseAnonKey || '').trim(),
        thresholds: {
            ...DEFAULT_CONFIG.thresholds,
            ...(nextCfg?.thresholds || {})
        },
        imageDefaults: {
            ...DEFAULT_CONFIG.imageDefaults,
            ...(nextCfg?.imageDefaults || {})
        }
    };
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(merged));
    return merged;
}

export function hasSupabaseConfig(cfg = loadConfig()) {
    return Boolean(
        cfg.supabaseUrl &&
        /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(cfg.supabaseUrl) &&
        cfg.supabaseAnonKey &&
        cfg.supabaseAnonKey.length > 20
    );
}
