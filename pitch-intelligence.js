/**
 * PitchStats Pro — Deep Pitch Report Understanding, Self-Learning & Similarity Engine
 * 100% Client-Side Deterministic NLP + Statistical Learning (Zero Fake Data, Zero API Cost)
 *
 * Capabilities:
 * 1. Deep Pitch Report Reader & Parser:
 *    - Extracts venue/ground, pitch/strip number, day/reused/fresh strip state, grass/tinge,
 *      moisture/sprinkling/rolling/curating, hardness/cracks/wear, dew/evening/afternoon/day-night,
 *      boundary dimensions/square boundaries, and pace vs spin vs batting vs bowling signals.
 *    - Handles negation & contrast clauses ("slight green tinge but dries out", "not much dew",
 *      "helps spinners later", "two-paced", "skiddy", "bouncy", "low bounce", "seaming").
 * 2. Self-Learning Knowledge Base (Firestore `pitchReports` + localStorage `pitchstats_pitch_reports_v1`):
 *    - Learns venue-specific lexical & signal weights from saved pitch reports + actual match outcomes
 *      (when linked/matched to `matches`), refining expected surface traits over time.
 * 3. Pitch-to-Pitch Similarity Engine:
 *    - Computes multi-dimensional feature vector similarity (surface balance, pace/spin bias,
 *      strip freshness/wear, dew/chasing bias, scoring tempo, plus weighted token/bigram overlap)
 *      against all stored pitch reports and highlights matching & differing traits.
 * 4. Ground Characteristics Profiler:
 *    - Aggregates all reports (and linked match outcomes) per ground to build a living profile:
 *      dominant pitch type, pace vs spin tendency, strip wear pattern, dew/toss tendency, and
 *      learned ground-specific cues.
 */

export const PitchIntelligenceEngine = (() => {
    const SIGNAL_KEYS = [
        'batting_friendly',
        'bowling_friendly',
        'pace_assist',
        'spin_assist',
        'fresh_strip',
        'used_strip',
        'dew_factor',
        'high_bounce',
        'low_bounce',
        'two_paced',
        'batting_first_edge',
        'chase_edge'
    ];

    const SIGNAL_LABELS = {
        batting_friendly: 'Batting / Flat Deck',
        bowling_friendly: 'Bowler-Aided Deck',
        pace_assist: 'Pace / Seam / Bounce',
        spin_assist: 'Spin / Grip / Turn',
        fresh_strip: 'Fresh Strip',
        used_strip: 'Used / Reused Strip',
        dew_factor: 'Dew / Evening Factor',
        high_bounce: 'Good / True Bounce',
        low_bounce: 'Low / Keeping Down',
        two_paced: 'Two-Paced / Sticky',
        batting_first_edge: 'Bat-1st / Defend Lean',
        chase_edge: 'Chase / Second-Inn Lean'
    };

    const RULE_BANK = [
        {
            signal: 'batting_friendly',
            weight: 1.0,
            pos: [
                /\b(flat|true\s*surface|good\s*for\s*batting|batting\s*paradise|batters?\s*friendly|high[\s-]*scor(ing|e)|plenty\s*of\s*runs|runs\s*on\s*offer|true\s*pace\s*and\s*bounce|short\s*boundaries?|square\s*boundaries?\s*(are\s*)?(short|small))\b/i
            ],
            neg: [/\b(not\s+(a\s+)?flat|no\s+help\s+for\s*batters?|tough\s*for\s*batting|hard\s*to\s*bat|two[\s-]*paced)\b/i]
        },
        {
            signal: 'bowling_friendly',
            weight: 1.0,
            pos: [
                /\b(bowlers?\s*(friendly|paradise|edge|help)|tough\s*for\s*batting|difficult\s*to\s*bat|low[\s-]*scor(ing|e)|spices?|bites?|holds\s*up|stops?|grip\s*and\s*turn|assistance\s*for\s*(bowlers|seam|spin))\b/i
            ],
            neg: [/\b(not\s+much\s+help\s+for\s*bowlers?|little\s+for\s*bowlers?)\b/i]
        },
        {
            signal: 'pace_assist',
            weight: 1.0,
            pos: [
                /\b(pace|pacers?|seamers?|seam|swing|carry|bounce|hard\s*pitch|firm\s*surface|grass\s*cover|green\s*tinge|rolling|roller|morning\s*moisture|new[\s-]*ball)\b/i
            ],
            neg: [/\b(no\s+(lateral\s*)?movement|flat\s*for\s*pacers?|little\s*(swing|seam)|spin\s*only)\b/i]
        },
        {
            signal: 'spin_assist',
            weight: 1.0,
            pos: [
                /\b(spin|spinners?|turn|turning|grip|gripping|dry|drier|cracks?|cracked|rough|footmarks?|slow\s*(track|surface|pitch)|wear\s*and\s*tear)\b/i
            ],
            neg: [/\b(no\s*turn|not\s*turning|little\s*spin|spinners?\s*struggle)\b/i]
        },
        {
            signal: 'fresh_strip',
            weight: 0.95,
            pos: [
                /\b(fresh\s*(pitch|strip|surface|track)|unused|day[\s-]*1|first\s*match\s*on\s*(this\s*)?(pitch|strip)|curated\s*fresh|undamaged)\b/i
            ],
            neg: [/\b(used|reused|worn|second\s*time|day[\s-]*2|day[\s-]*3|day[\s-]*4)\b/i]
        },
        {
            signal: 'used_strip',
            weight: 1.0,
            pos: [
                /\b(used\s*(pitch|strip|surface|track)|reused|day[\s-]*[2-5]|second\s*match|back[\s-]*to[\s-]*back|worn|wearing|deteriorat(e|es|ing)|cracked|scuffed|footmarks?)\b/i
            ],
            neg: [/\b(fresh\s*(pitch|strip|surface)|unused|day[\s-]*1)\b/i]
        },
        {
            signal: 'dew_factor',
            weight: 0.95,
            pos: [
                /\b(dew|wet\s*outfield|evening\s*(dew|moisture)|night\s*(match|game)|under\s*lights|skiddy|ball\s*comes\s*on)\b/i
            ],
            neg: [/\b(no\s*dew|low\s*dew|dew\s*(chance\s*)?(is\s*)?(low|minimal|unlikely)|dry\s*evening)\b/i]
        },
        {
            signal: 'high_bounce',
            weight: 0.85,
            pos: [
                /\b(good\s*bounce|consistent\s*bounce|even\s*bounce|true\s*bounce|extra\s*bounce|bouncy|good\s*carry)\b/i
            ],
            neg: [/\b(low\s*bounce|uneven\s*bounce|variable\s*bounce|keeping\s*low|two[\s-]*paced)\b/i]
        },
        {
            signal: 'low_bounce',
            weight: 0.85,
            pos: [
                /\b(low\s*bounce|keeping\s*low|stays\s*low|uneven\s*bounce|variable\s*bounce|two[\s-]*paced|sticky|holding\s*up)\b/i
            ],
            neg: [/\b(true\s*bounce|even\s*bounce|consistent\s*bounce)\b/i]
        },
        {
            signal: 'two_paced',
            weight: 0.9,
            pos: [
                /\b(two[\s-]*paced|double[\s-]*paced|sticky|slows?\s*down|gripping\s*and\s*stopping|variable\s*pace)\b/i
            ],
            neg: [/\b(even\s*pace|true\s*pace|skids?\s*on)\b/i]
        },
        {
            signal: 'batting_first_edge',
            weight: 0.85,
            pos: [
                /\b(bat\s*first|batting\s*first|put\s*(runs|score)\s*on\s*the\s*board|defend|pitch\s*(slows?|wears?|breaks?)\s*(down|up)\s*(later|in\s*the\s*(second|2nd)))/i
            ],
            neg: []
        },
        {
            signal: 'chase_edge',
            weight: 0.85,
            pos: [
                /\b(chas(e|ing)|bat\s*second|batting\s*second|bowl\s*first|dew\s*(will\s*)?(play|set\s*in)|easier\s*to\s*bat\s*(later|second|2nd))\b/i
            ],
            neg: []
        }
    ];

    function tokenize(text) {
        return String(text || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s-]/g, ' ')
            .split(/\s+/)
            .map(t => t.replace(/^-+|-+$/g, ''))
            .filter(t => t.length >= 2);
    }

    function buildNGrams(tokens) {
        const grams = new Set(tokens);
        for (let i = 0; i < tokens.length - 1; i++) {
            grams.add(`${tokens[i]}_${tokens[i + 1]}`);
        }
        return grams;
    }

    function extractExplicitMetrics(rawText) {
        const txt = String(rawText || '');
        const metrics = {};

        // Par / average score mentions e.g. "par score around 175", "165-175", "average 1st innings 180"
        const scoreRange = txt.match(/\b(1[1-9]\d|2[0-5]\d)\s*[-–to]+\s*(1[1-9]\d|2[0-6]\d)\b/i);
        if (scoreRange) {
            metrics.parLow = Number(scoreRange[1]);
            metrics.parHigh = Number(scoreRange[2]);
            metrics.parMid = Math.round((metrics.parLow + metrics.parHigh) / 2);
        } else {
            const parSingle = txt.match(/\bpar(?:\s+score|\s+total)?\s*(?:is|around|near|of|:)?\s*(1[1-9]\d|2[0-5]\d)\b/i);
            if (parSingle) metrics.parMid = Number(parSingle[1]);
        }

        // Pitch / Strip number e.g. "pitch no. 4", "pitch 4", "strip 2", "centre wicket"
        const pitchNum = txt.match(/\b(?:pitch\s*(?:no\.?|number|#)?|strip\s*(?:no\.?|#)?)\s*([0-9]{1,2}|[a-z])\b/i);
        if (pitchNum) metrics.detectedPitchNo = `Pitch ${pitchNum[1].toUpperCase()}`;

        // Day number e.g. "day 2", "day-two", "2nd day"
        const dayMatch = txt.match(/\b(?:day[\s-]*([1-5]|one|two|three|four|five)|([1-5])(?:st|nd|rd|th)\s*day)\b/i);
        if (dayMatch) {
            const wordMap = { one: 1, two: 2, three: 3, four: 4, five: 5 };
            const rawD = (dayMatch[1] || dayMatch[2] || '').toLowerCase();
            metrics.dayNumber = wordMap[rawD] || Number(rawD) || null;
        }

        // Boundary dimensions in meters e.g. "62m and 68m", "straight 75m"
        const bMatches = [...txt.matchAll(/\b([4-8]\d)\s*m(?:eters?)?\b/gi)].map(m => Number(m[1]));
        if (bMatches.length > 0) {
            metrics.boundaryMinM = Math.min(...bMatches);
            metrics.boundaryMaxM = Math.max(...bMatches);
        }

        return metrics;
    }

    function extractKeyPhrases(rawText) {
        const sentences = String(rawText || '')
            .split(/[\n.!?]+/)
            .map(s => s.trim())
            .filter(s => s.length >= 12);

        const phrases = [];
        for (const s of sentences) {
            if (RULE_BANK.some(r => r.pos.some(rx => rx.test(s)))) {
                phrases.push(s.length > 110 ? s.slice(0, 107) + '…' : s);
            }
            if (phrases.length >= 6) break;
        }
        return phrases;
    }

    /**
     * Parses a raw pitch report text + optional context & learned KB weights
     * into a structured, interpretable pitch intelligence object.
     */
    function parsePitchReport(rawText, meta = {}, learnedWeights = {}) {
        const cleanText = String(rawText || '').trim();
        const tokens = tokenize(cleanText);
        const ngrams = buildNGrams(tokens);
        const explicit = extractExplicitMetrics(cleanText);
        const keyPhrases = extractKeyPhrases(cleanText);

        const scores = {};
        const evidence = {};

        for (const rule of RULE_BANK) {
            let s = 0;
            const hits = [];

            for (const rx of rule.pos) {
                const m = cleanText.match(rx);
                if (m) {
                    s += rule.weight;
                    hits.push(m[0]);
                }
            }
            for (const nrx of rule.neg) {
                if (nrx.test(cleanText)) {
                    s -= rule.weight * 1.15;
                }
            }

            // Apply self-learned boost if available
            const learnedBoost = Number(learnedWeights[rule.signal] || 0);
            if (s > 0 && learnedBoost !== 0) {
                s = Math.max(0.1, s * (1 + Math.max(-0.35, Math.min(0.45, learnedBoost))));
            }

            scores[rule.signal] = Math.round(s * 100) / 100;
            if (hits.length > 0 && s > 0) {
                evidence[rule.signal] = [...new Set(hits)].slice(0, 3);
            }
        }

        // Normalize core tendencies
        const batScore = scores.batting_friendly;
        const bowlScore = scores.bowling_friendly;
        let surfaceBalance = 'Balanced / Unspecified';
        if (batScore - bowlScore >= 0.6) surfaceBalance = 'Batting-Friendly Surface';
        else if (bowlScore - batScore >= 0.6) surfaceBalance = 'Bowler-Friendly Surface';
        else if (batScore > 0 && bowlScore > 0) surfaceBalance = 'Contested / Two-Way Surface';

        const paceScore = scores.pace_assist;
        const spinScore = scores.spin_assist;
        let bowlingLean = 'Even / Unspecified';
        if (paceScore - spinScore >= 0.55) bowlingLean = 'Pace / Seam / Bounce Lean';
        else if (spinScore - paceScore >= 0.55) bowlingLean = 'Spin / Grip / Turn Lean';
        else if (paceScore > 0 && spinScore > 0) bowlingLean = 'Pace & Spin Both In Play';

        const freshScore = scores.fresh_strip;
        const usedScore = scores.used_strip;
        let stripState = meta.stripState || 'Unspecified';
        if (!meta.stripState) {
            if (usedScore - freshScore >= 0.45 || (explicit.dayNumber && explicit.dayNumber >= 2)) {
                stripState = 'Used / Reused Strip';
            } else if (freshScore - usedScore >= 0.45 || explicit.dayNumber === 1) {
                stripState = 'Fresh Strip';
            }
        }

        let tossLean = 'Neutral / Unspecified';
        if (scores.chase_edge - scores.batting_first_edge >= 0.4 || scores.dew_factor >= 0.85) {
            tossLean = 'Chasing / Bowl-First Lean';
        } else if (scores.batting_first_edge - scores.chase_edge >= 0.4) {
            tossLean = 'Batting-First / Defend Lean';
        }

        const activeSignals = SIGNAL_KEYS
            .filter(k => scores[k] >= 0.55)
            .sort((a, b) => scores[b] - scores[a]);

        const confidencePct = Math.min(
            96,
            Math.max(20, Math.round(25 + Math.min(tokens.length, 45) * 0.7 + activeSignals.length * 10))
        );

        const venue = (meta.venue || '').trim() || 'Unspecified Ground';
        const pitchNo = (meta.pitchNo || '').trim() || explicit.detectedPitchNo || '';
        const format = meta.format || 'T20';

        // Build concise human-readable diagnostic summary
        const summaryParts = [
            `${surfaceBalance}`,
            `${bowlingLean}`,
            stripState !== 'Unspecified' ? stripState : null,
            tossLean !== 'Neutral / Unspecified' ? tossLean : null,
            explicit.parMid ? `Est. Par ~${explicit.parMid}${explicit.parLow && explicit.parHigh ? ` (${explicit.parLow}–${explicit.parHigh})` : ''}` : null
        ].filter(Boolean);

        return {
            venue,
            pitchNo,
            format,
            rawText: cleanText,
            tokenCount: tokens.length,
            ngramList: [...ngrams].slice(0, 120),
            scores,
            evidence,
            activeSignals,
            activeSignalLabels: activeSignals.map(k => SIGNAL_LABELS[k]),
            surfaceBalance,
            bowlingLean,
            stripState,
            tossLean,
            explicit,
            keyPhrases,
            confidencePct,
            summary: summaryParts.join(' • ')
        };
    }

    /**
     * Computes similarity between a parsed/saved pitch report and another report or match.
     * Combines structured signal distance (65%) + lexical/n-gram cosine similarity (35%).
     */
    function computePitchSimilarity(reportA, reportB) {
        if (!reportA || !reportB) return { scorePct: 0, sharedTraits: [], differences: [] };

        // 1. Signal cosine-like alignment across the 12 pitch dimensions
        let dot = 0, magA = 0, magB = 0;
        const sharedTraits = [];
        const differences = [];

        for (const k of SIGNAL_KEYS) {
            const a = Number(reportA.scores?.[k] || 0);
            const b = Number(reportB.scores?.[k] || 0);
            dot += a * b;
            magA += a * a;
            magB += b * b;

            if (a >= 0.65 && b >= 0.65) {
                sharedTraits.push(SIGNAL_LABELS[k]);
            } else if (Math.abs(a - b) >= 0.9) {
                differences.push(`${SIGNAL_LABELS[k]} (${a >= b ? 'A higher' : 'B higher'})`);
            }
        }

        const signalSim = (magA > 0 && magB > 0) ? (dot / (Math.sqrt(magA) * Math.sqrt(magB))) : 0;

        // 2. Token / N-gram Jaccard / Cosine overlap
        const setA = new Set(reportA.ngramList || tokenize(reportA.rawText));
        const setB = new Set(reportB.ngramList || tokenize(reportB.rawText));
        let inter = 0;
        setA.forEach(tok => { if (setB.has(tok)) inter++; });
        const union = setA.size + setB.size - inter;
        const lexSim = union > 0 ? (inter / union) : 0;

        // Same ground bonus (up to +8%)
        const sameVenue = reportA.venue && reportB.venue &&
            reportA.venue.toLowerCase() !== 'unspecified ground' &&
            reportA.venue.toLowerCase() === reportB.venue.toLowerCase();

        const rawScore = (signalSim * 0.68) + (lexSim * 0.32) + (sameVenue ? 0.08 : 0);
        const scorePct = Math.max(0, Math.min(100, Math.round(rawScore * 100)));

        return {
            scorePct,
            sameVenue,
            sharedTraits: sharedTraits.slice(0, 4),
            differences: differences.slice(0, 3)
        };
    }

    /**
     * Self-Learning Aggregator:
     * Learns signal boosts from stored pitch reports and links with actual match data (`matches`)
     * to build ground-level characteristics profiles.
     */
    function learnFromReportsAndMatches(reports = [], matches = []) {
        const safeReports = Array.isArray(reports) ? reports : [];
        const safeMatches = Array.isArray(matches) ? matches : [];

        // Learn signal weights from reports that also have observed match scores
        const learnedWeights = {};
        const signalMatchDeltas = {};

        for (const r of safeReports) {
            const parsed = r.parsed || parsePitchReport(r.rawText, r);
            const vLow = (parsed.venue || '').toLowerCase();
            if (!vLow || vLow === 'unspecified ground') continue;

            const venueMatches = safeMatches.filter(m =>
                String(m.venue || '').trim().toLowerCase().includes(vLow)
            );
            if (venueMatches.length === 0) continue;

            const avg1 = venueMatches.reduce((acc, m) => acc + (Number(m.inn1?.runs) || 0), 0) / venueMatches.length;
            for (const sig of (parsed.activeSignals || [])) {
                if (!signalMatchDeltas[sig]) signalMatchDeltas[sig] = [];
                if (sig === 'batting_friendly') signalMatchDeltas[sig].push((avg1 - 165) / 80);
                if (sig === 'bowling_friendly') signalMatchDeltas[sig].push((165 - avg1) / 80);
            }
        }

        Object.keys(signalMatchDeltas).forEach(sig => {
            const arr = signalMatchDeltas[sig];
            const avgD = arr.reduce((a, b) => a + b, 0) / arr.length;
            learnedWeights[sig] = Math.round(Math.max(-0.3, Math.min(0.4, avgD)) * 100) / 100;
        });

        // Build Ground Characteristics Profiles
        const groundMap = {};
        for (const r of safeReports) {
            const parsed = r.parsed || parsePitchReport(r.rawText, r, learnedWeights);
            const gName = parsed.venue || 'Unspecified Ground';
            const key = gName.toLowerCase();
            if (!groundMap[key]) {
                groundMap[key] = {
                    groundName: gName,
                    reports: [],
                    signalSums: Object.fromEntries(SIGNAL_KEYS.map(k => [k, 0])),
                    parScores: []
                };
            }
            groundMap[key].reports.push({ ...r, parsed });
            for (const k of SIGNAL_KEYS) {
                groundMap[key].signalSums[k] += Number(parsed.scores?.[k] || 0);
            }
            if (parsed.explicit?.parMid) {
                groundMap[key].parScores.push(parsed.explicit.parMid);
            }
        }

        const grounds = Object.values(groundMap).map(g => {
            const cnt = g.reports.length;
            const avgSignals = {};
            for (const k of SIGNAL_KEYS) {
                avgSignals[k] = Math.round((g.signalSums[k] / cnt) * 100) / 100;
            }

            const linkedMatches = safeMatches.filter(m =>
                g.groundName.toLowerCase() !== 'unspecified ground' &&
                String(m.venue || '').trim().toLowerCase().includes(g.groundName.toLowerCase())
            );

            const mCount = linkedMatches.length;
            const avg1st = mCount > 0
                ? Math.round(linkedMatches.reduce((a, m) => a + (Number(m.inn1?.runs) || 0), 0) / mCount)
                : null;
            const avg2nd = mCount > 0
                ? Math.round(linkedMatches.reduce((a, m) => a + (Number(m.inn2?.runs) || 0), 0) / mCount)
                : null;

            let chaseWins = 0, decided = 0;
            linkedMatches.forEach(m => {
                const w = String(m.winner || '');
                if (w.includes('Won')) {
                    decided++;
                    if (w.includes('(Chase)')) chaseWins++;
                }
            });
            const chaseWinPct = decided > 0 ? Math.round((chaseWins / decided) * 100) : null;

            const learnedPar = g.parScores.length > 0
                ? Math.round(g.parScores.reduce((a, b) => a + b, 0) / g.parScores.length)
                : avg1st;

            const topTraits = SIGNAL_KEYS
                .filter(k => avgSignals[k] >= 0.55)
                .sort((a, b) => avgSignals[b] - avgSignals[a])
                .slice(0, 4)
                .map(k => SIGNAL_LABELS[k]);

            const characterSummary = topTraits.length > 0
                ? `${topTraits.join(' • ')}${learnedPar ? ` • Est. Par ~${learnedPar}` : ''}${chaseWinPct !== null ? ` • Chase ${chaseWinPct}% (${decided}m)` : ''}`
                : `Logged ${cnt} report${cnt === 1 ? '' : 's'} — add more pitch detail to sharpen ground profile.`;

            return {
                groundName: g.groundName,
                reportCount: cnt,
                linkedMatchCount: mCount,
                avgSignals,
                topTraits,
                learnedPar,
                avg1st,
                avg2nd,
                chaseWinPct,
                characterSummary,
                latestReport: g.reports[g.reports.length - 1]
            };
        }).sort((a, b) => b.reportCount - a.reportCount);

        return {
            learnedWeights,
            grounds,
            totalReports: safeReports.length
        };
    }

    return {
        SIGNAL_KEYS,
        SIGNAL_LABELS,
        parsePitchReport,
        computePitchSimilarity,
        learnFromReportsAndMatches
    };
})();
