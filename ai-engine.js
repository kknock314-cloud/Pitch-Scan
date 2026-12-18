/**
 * PitchStats Pro — Professional T20 Cricket Statistician & AI Analysis Engine
 * 100% Client-Side Deterministic Statistical Engine (Zero Fake Data, Zero API Cost)
 *
 * Key Audit Corrections Implemented:
 * 1. Strict Cricket Terminology & Overs/Balls Math:
 *    - Never calls raw runs (e.g. 22 runs or 45 runs) "fast" or "slow" without actual overs/balls & RPO.
 *    - Converts overs in cricket notation (e.g. 14.3 -> 14.5 overs = 87 balls) accurately.
 *    - Explicitly documents what is/isn't stored in PitchStats Pro records (SR, Dot %, Boundary % are
 *      omitted or strictly scoped to available innings/phase/over fields — never fabricated).
 * 2. Context-Aware T20 Run-Rate & Phase Classification:
 *    - Uses baseline reference bands (<6.00 Slow, 6.00-7.49 Below-Avg, 7.50-8.99 Moderate/Competitive,
 *      9.00-10.99 Fast, 11.00-12.99 Very Fast, 13.00+ Extremely Aggressive), dynamically adjusted
 *      for phase (PP 1-6, Middle 7-15, Death 16-20), format (T20/ODI/Test), wickets in hand, and
 *      venue par/average scoring.
 * 3. RPO-First Fastest / Slowest Phase & Period Detection:
 *    - Compares Run Rate (RPO = runs / overs faced) and normalized scoring rate across phases/periods,
 *      never raw run totals (e.g. 30 in 3 ov = 10.00 RPO is faster than 40 in 6 ov = 6.67 RPO).
 *    - Also guards against short/all-out/incomplete innings distortion when ranking fastest/slowest periods.
 * 4. Sample Size & Statistical Reliability Guardrails:
 *    - Explicitly flags LOW SAMPLE SIZE when n < 4 (and especially n <= 2), showing exact match counts,
 *      innings counts, and phase/over sample counts while withholding strong venue/claim certainty.
 * 5. Mathematically Grounded Predictions & Win Probability:
 *    - Phase projections, Par Score, Batting/Chasing advantage, and Win Probability are computed from
 *      observed data with shrinkage toward priors and explicit sample/confidence disclosures.
 */

export const CricketAIEngine = (() => {
    const isNum = (v) => v !== null && v !== undefined && v !== '' && !isNaN(Number(v));
    const toNum = (v, fallback = null) => (isNum(v) ? Number(v) : fallback);
    const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
    const round1 = (v) => (v === null || isNaN(v) ? null : Math.round(v * 10) / 10);
    const round2 = (v) => (v === null || isNaN(v) ? null : Math.round(v * 100) / 100);
    const round0 = (v) => (v === null || isNaN(v) ? null : Math.round(v));

    /**
     * Converts cricket overs notation (e.g. 6.0 -> 6.0 ov / 36 balls, 14.3 -> 14.5 ov / 87 balls)
     * into exact decimal overs and legal balls faced.
     */
    function parseOversNotation(ov, fallbackFullOvers = null) {
        const raw = toNum(ov, null);
        if (raw === null || raw <= 0) {
            if (fallbackFullOvers !== null && fallbackFullOvers > 0) {
                return {
                    decimalOvers: fallbackFullOvers,
                    balls: fallbackFullOvers * 6,
                    displayOvers: `${fallbackFullOvers}.0`,
                    isEstimated: true
                };
            }
            return {
                decimalOvers: 0,
                balls: 0,
                displayOvers: '0.0',
                isEstimated: true
            };
        }
        const whole = Math.floor(raw);
        const ballsPart = Math.round((raw - whole) * 10);
        if (ballsPart >= 6) {
            const adjWhole = whole + 1;
            return {
                decimalOvers: adjWhole,
                balls: adjWhole * 6,
                displayOvers: `${adjWhole}.0`,
                isEstimated: false
            };
        }
        const dec = whole + (ballsPart / 6);
        const balls = whole * 6 + ballsPart;
        return {
            decimalOvers: dec,
            balls,
            displayOvers: `${whole}.${ballsPart}`,
            isEstimated: false
        };
    }

    function cricketOversToDecimal(ov) {
        return parseOversNotation(ov).decimalOvers;
    }

    function decimalOversToBalls(decOv) {
        return Math.max(0, Math.round(decOv * 6));
    }

    function formatBallsAsOvers(balls) {
        const b = Math.max(0, Math.round(balls || 0));
        return `${Math.floor(b / 6)}.${b % 6}`;
    }

    function getFormatMaxOvers(format) {
        if (format === 'ODI') return 50;
        if (format === 'T10') return 10;
        if (format === 'Test') return 90;
        return 20;
    }

    function getSessRunsRaw(val) {
        if (val === null || val === undefined || val === '') return null;
        if (typeof val === 'object') return toNum(val.runs, null);
        const n = toNum(val, null);
        return (n !== null && n >= 0) ? n : null;
    }

    function getSessWktsRaw(inn, wktKey, runKey) {
        if (!inn) return null;
        const direct = toNum(inn[wktKey], null);
        if (direct !== null && direct >= 0 && direct <= 10) return direct;
        if (typeof inn[runKey] === 'object' && inn[runKey] !== null) {
            const nested = toNum(inn[runKey].wkts, null);
            if (nested !== null && nested >= 0 && nested <= 10) return nested;
        }
        return null;
    }

    function mean(arr) {
        if (!arr || arr.length === 0) return null;
        return arr.reduce((a, b) => a + b, 0) / arr.length;
    }

    function median(arr) {
        if (!arr || arr.length === 0) return null;
        const s = [...arr].sort((a, b) => a - b);
        const mid = Math.floor(s.length / 2);
        return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
    }

    function percentile(arr, p) {
        if (!arr || arr.length === 0) return null;
        const s = [...arr].sort((a, b) => a - b);
        if (s.length === 1) return s[0];
        const idx = (p / 100) * (s.length - 1);
        const lo = Math.floor(idx);
        const hi = Math.ceil(idx);
        return s[lo] + (s[hi] - s[lo]) * (idx - lo);
    }

    function stdDev(arr) {
        if (!arr || arr.length < 2) return 0;
        const m = mean(arr);
        const variance = arr.reduce((sum, x) => sum + Math.pow(x - m, 2), 0) / arr.length;
        return Math.sqrt(variance);
    }

    function isUnlistedPitch(val) {
        const clean = String(val ?? '').trim().toLowerCase();
        return clean === '' || clean === '-' || clean === 'pitch' || clean === 'n/a' || clean === 'na' || clean === 'none' || clean === 'no pitch #';
    }

    function parseMatchNo(m) {
        const num = parseInt(String(m?.matchNo || '').replace(/[^0-9]/g, ''), 10);
        return isNaN(num) ? Number.MAX_SAFE_INTEGER : num;
    }

    function sortMatchesChronological(matches) {
        return [...matches].sort((a, b) => {
            const na = parseMatchNo(a);
            const nb = parseMatchNo(b);
            if (na !== nb) return na - nb;
            const ta = a.createdAt?.seconds || 0;
            const tb = b.createdAt?.seconds || 0;
            return ta - tb;
        });
    }

    /**
     * AUDIT FIX — Phase vs Cumulative Disambiguation:
     * Never confuse cumulative runs (6o, 10o, 15o, 20o totals) with individual phase runs
     * (1-6o, 7-10o, 11-15o, 16-20o brackets). Detects legacy cumulative entries and
     * converts them cleanly into individual over-bracket runs/wickets.
     */
    function normalizeInningsPhases(inn) {
        if (!inn) {
            return {
                mode: 'empty',
                p1_6: null, p7_10: null, p11_15: null, p16_20: null,
                middle_7_15: null,
                w1_6: null, w7_10: null, w11_15: null, w16_20: null,
                wMiddle_7_15: null
            };
        }

        const r6 = getSessRunsRaw(inn.ov6);
        const r10 = getSessRunsRaw(inn.ov10);
        const r15 = getSessRunsRaw(inn.ov15);
        const r20 = getSessRunsRaw(inn.ov20);
        const totalRuns = toNum(inn.runs, 0);

        const w6 = getSessWktsRaw(inn, 'ov6Wkt', 'ov6');
        const w10 = getSessWktsRaw(inn, 'ov10Wkt', 'ov10');
        const w15 = getSessWktsRaw(inn, 'ov15Wkt', 'ov15');
        const w20 = getSessWktsRaw(inn, 'ov20Wkt', 'ov20');

        const presentRuns = [r6, r10, r15, r20].filter(v => v !== null && v > 0);
        const sumPresent = presentRuns.reduce((a, b) => a + b, 0);

        let isCumulativeRuns = false;
        if (presentRuns.length >= 3 && totalRuns > 0) {
            const mono = (r6 === null || r10 === null || r10 >= r6) &&
                         (r10 === null || r15 === null || r15 >= r10) &&
                         (r15 === null || r20 === null || r20 >= r15);
            const lastMatchesTotal = (r20 !== null && Math.abs(r20 - totalRuns) <= 8) ||
                                     (r20 === null && r15 !== null && r15 > totalRuns * 0.65);
            if (mono && sumPresent > totalRuns * 1.55 && lastMatchesTotal) {
                isCumulativeRuns = true;
            }
        }

        let p1_6 = r6 !== null && r6 >= 0 ? r6 : null;
        let p7_10 = r10 !== null && r10 >= 0 ? r10 : null;
        let p11_15 = r15 !== null && r15 >= 0 ? r15 : null;
        let p16_20 = r20 !== null && r20 >= 0 ? r20 : null;

        if (isCumulativeRuns) {
            p1_6 = r6 !== null ? r6 : null;
            p7_10 = (r10 !== null && r6 !== null && r10 >= r6) ? (r10 - r6) : null;
            p11_15 = (r15 !== null && r10 !== null && r15 >= r10) ? (r15 - r10) : null;
            p16_20 = (r20 !== null && r15 !== null && r20 >= r15) ? (r20 - r15) : null;
        }

        const totalWkts = toNum(inn.wkts, 0);
        const presentWkts = [w6, w10, w15, w20].filter(v => v !== null);
        const sumWkts = presentWkts.reduce((a, b) => a + b, 0);
        let isCumulativeWkts = false;
        if (presentWkts.length >= 3 && totalWkts > 0) {
            const monoW = (w6 === null || w10 === null || w10 >= w6) &&
                          (w10 === null || w15 === null || w15 >= w10) &&
                          (w15 === null || w20 === null || w20 >= w15);
            if (monoW && sumWkts > totalWkts + 2 && (w20 === totalWkts || (w20 === null && w15 === totalWkts))) {
                isCumulativeWkts = true;
            }
        }

        let nw6 = w6, nw10 = w10, nw15 = w15, nw20 = w20;
        if (isCumulativeWkts) {
            nw6 = w6;
            nw10 = (w10 !== null && w6 !== null && w10 >= w6) ? (w10 - w6) : null;
            nw15 = (w15 !== null && w10 !== null && w15 >= w10) ? (w15 - w10) : null;
            nw20 = (w20 !== null && w15 !== null && w20 >= w15) ? (w20 - w15) : null;
        }

        const middle_7_15 = (p7_10 !== null && p11_15 !== null) ? (p7_10 + p11_15) : null;
        const wMiddle_7_15 = (nw10 !== null && nw15 !== null) ? (nw10 + nw15) : null;

        return {
            mode: isCumulativeRuns ? 'converted_cumulative' : 'bracket_phase',
            p1_6, p7_10, p11_15, p16_20, middle_7_15,
            w1_6: nw6, w7_10: nw10, w11_15: nw15, w16_20: nw20, wMiddle_7_15: wMiddle_7_15
        };
    }

    // =========================================================================
    // RUN RATE CLASSIFICATION & CRICKET TERMINOLOGY HELPERS
    // =========================================================================
    /**
     * Context-aware T20 Run Rate classification.
     * Reference T20 RPO scale:
     *  < 6.00        : Slow scoring
     *  6.00 - 7.49   : Below-average scoring
     *  7.50 - 8.99   : Moderate/competitive scoring
     *  9.00 - 10.99  : Fast scoring
     *  11.00 - 12.99 : Very fast scoring
     *  >= 13.00      : Extremely aggressive scoring
     * Adjusted dynamically for phase ('powerplay' | 'middle' | 'death' | 'overall'),
     * format ('T20' | 'ODI' | 'Test'), wickets lost, and venue par/average shift.
     */
    function classifyRunRate(rpo, options = {}) {
        if (rpo === null || rpo === undefined || isNaN(rpo) || rpo < 0) {
            return { label: 'Insufficient Data', band: 'unknown', rpo: null };
        }

        const phase = options.phase || 'overall';
        const format = options.format || 'T20';
        const wktsLost = toNum(options.wktsLost, null);
        const venueAvgRPO = toNum(options.venueAvgRPO, null);

        // Shift effective threshold gently for phase or venue context
        let shift = 0;
        if (format === 'ODI') shift += 2.2;
        else if (format === 'Test') shift += 4.5;
        else {
            if (phase === 'powerplay') shift -= 0.4;     // Powerplay RPO naturally runs slightly higher
            else if (phase === 'middle') shift += 0.35; // Middle-over consolidation has slightly lower RPO
            else if (phase === 'death') shift -= 0.75;  // Death overs demand higher RPO
        }

        if (venueAvgRPO !== null && venueAvgRPO > 0) {
            const expectedBaseRPO = format === 'ODI' ? 5.5 : (format === 'Test' ? 3.2 : 8.2);
            shift += clamp((venueAvgRPO - expectedBaseRPO) * 0.35, -1.2, 1.2);
        }

        // High wicket loss dampens aggressive classification
        let collapseCap = false;
        if (wktsLost !== null && wktsLost >= 6) {
            collapseCap = true;
        }

        const effRPO = rpo + shift;

        let label;
        let band;
        if (effRPO < 6.0) {
            label = 'Slow Scoring';
            band = 'slow';
        } else if (effRPO < 7.5) {
            label = 'Below-Average Scoring';
            band = 'below_avg';
        } else if (effRPO < 9.0) {
            label = 'Moderate / Competitive Scoring';
            band = 'moderate';
        } else if (effRPO < 11.0) {
            label = 'Fast Scoring';
            band = 'fast';
        } else if (effRPO < 13.0) {
            label = 'Very Fast Scoring';
            band = 'very_fast';
        } else {
            label = 'Extremely Aggressive Scoring';
            band = 'aggressive';
        }

        if (collapseCap && (band === 'fast' || band === 'very_fast' || band === 'aggressive')) {
            label = `${label} (Under Wicket Pressure)`;
        }

        return {
            label,
            band,
            rpo: round2(rpo),
            effectiveRPO: round2(effRPO),
            phase,
            format
        };
    }

    function classifyScoreVsPar(score, parScore) {
        if (score === null || parScore === null || parScore <= 0) {
            return { label: 'Par Benchmark Unavailable', diff: null };
        }
        const diff = round0(score - parScore);
        if (diff <= -15) return { label: `Below-Par Score (${diff} vs Par ${parScore})`, diff };
        if (diff >= 15) return { label: `Above-Par Score (+${diff} vs Par ${parScore})`, diff };
        return { label: `Competitive Total (${diff >= 0 ? '+' : ''}${diff} vs Par ${parScore})`, diff };
    }

    // =========================================================================
    // SAMPLE SIZE & STATISTICAL RELIABILITY (STRICTLY GUARDED)
    // =========================================================================
    function computeConfidence(sampleSize, dataCompleteness = 1, inningsCount = null) {
        const effInns = inningsCount !== null ? inningsCount : sampleSize;
        if (sampleSize <= 0 || effInns <= 0) {
            return {
                level: 'No Data',
                reliability: 'No Sample',
                score: 0,
                badgeClass: 'conf-none',
                isLowSample: true,
                note: 'No historical matches available in current selection.'
            };
        }

        let baseScore = 0;
        if (sampleSize >= 20) baseScore = 88;
        else if (sampleSize >= 12) baseScore = 78;
        else if (sampleSize >= 7) baseScore = 66;
        else if (sampleSize >= 4) baseScore = 52;
        else if (sampleSize === 3) baseScore = 36;
        else baseScore = 22; // n = 1 or 2 -> strictly Low Sample

        const finalScore = round0(clamp(baseScore * (0.65 + 0.35 * clamp(dataCompleteness, 0, 1)), 12, 92));

        if (sampleSize <= 2) {
            return {
                level: 'Low',
                reliability: 'LOW SAMPLE SIZE',
                score: finalScore,
                badgeClass: 'conf-low',
                isLowSample: true,
                note: `LOW SAMPLE SIZE (${sampleSize} match${sampleSize === 1 ? '' : 'es'}, ${effInns} inns): Do not treat as a proven venue or team trend.`
            };
        }

        if (sampleSize < 5 || finalScore < 45) {
            return {
                level: 'Low',
                reliability: 'LOW SAMPLE SIZE',
                score: finalScore,
                badgeClass: 'conf-low',
                isLowSample: true,
                note: `Small sample (${sampleSize} matches, ${effInns} inns) — high variance; interpret as directional only.`
            };
        }

        if (sampleSize < 10 || finalScore < 70) {
            return {
                level: 'Moderate',
                reliability: 'MODERATE SAMPLE',
                score: finalScore,
                badgeClass: 'conf-med',
                isLowSample: false,
                note: `Moderate sample (${sampleSize} matches, ${effInns} inns) — reasonable baseline with normal T20 dispersion.`
            };
        }

        return {
            level: 'High',
            reliability: 'ESTABLISHED SAMPLE',
            score: finalScore,
            badgeClass: 'conf-high',
            isLowSample: false,
            note: `Established sample (${sampleSize} matches, ${effInns} inns) with validated innings records.`
        };
    }

    function getMatchOutcome(m) {
        const w = String(m.winner || '');
        const t1 = String(m.team1 || '').trim();
        const t2 = String(m.team2 || '').trim();
        if (w.includes('(Super Over)')) {
            if (t2 && w.startsWith(t2)) return 'chase';
            if (t1 && w.startsWith(t1)) return 'bat1st';
            return 'chase';
        }
        if (w.includes('(Chase)')) return 'chase';
        if (w.includes('Won')) return 'bat1st';
        if (w.toLowerCase().includes('tied')) return 'tied';
        const r1 = toNum(m.inn1?.runs, 0);
        const r2 = toNum(m.inn2?.runs, 0);
        if (r1 > 0 && r2 > 0) {
            if (r1 > r2) return 'bat1st';
            if (r2 > r1) return 'chase';
            return 'tied';
        }
        return 'pending';
    }

    // =========================================================================
    // FEATURE 3: VENUE INTELLIGENCE
    // =========================================================================
    function analyzeVenue(scopedMatches) {
        const sorted = sortMatchesChronological(scopedMatches);
        const n = sorted.length;
        if (n === 0) {
            return {
                sampleSize: 0,
                innings1Count: 0,
                innings2Count: 0,
                totalInningsCount: 0,
                confidence: computeConfidence(0, 0, 0),
                avg1st: null, avg2nd: null, avg1stRPO: null, avg2ndRPO: null,
                high1st: null, low1st: null, high2nd: null, low2nd: null,
                bat1stWins: 0, chaseWins: 0, ties: 0, decidedCount: 0,
                bat1stWinPct: null, chaseWinPct: null,
                parScore: null, parSampleSize: 0,
                trendSeries: [], recentTrendDelta: null,
                recentTrendLabel: 'Insufficient Data',
                recentTrendObservation: 'No matches in selection.'
            };
        }

        const inn1Runs = [], inn2Runs = [], winning1stRuns = [];
        const inn1RPOs = [], inn2RPOs = [];
        let bat1stWins = 0, chaseWins = 0, ties = 0;

        const trendSeries = sorted.map((m, idx) => {
            const r1 = toNum(m.inn1?.runs, null);
            const r2 = toNum(m.inn2?.runs, null);
            const maxOv = getFormatMaxOvers(m.format);
            const ov1 = parseOversNotation(m.inn1?.overs, r1 && r1 > 0 ? maxOv : null);
            const ov2 = parseOversNotation(m.inn2?.overs, r2 && r2 > 0 ? maxOv : null);

            if (r1 !== null && r1 > 0) {
                inn1Runs.push(r1);
                if (ov1.decimalOvers > 0) inn1RPOs.push(r1 / ov1.decimalOvers);
            }
            if (r2 !== null && r2 > 0) {
                inn2Runs.push(r2);
                if (ov2.decimalOvers > 0) inn2RPOs.push(r2 / ov2.decimalOvers);
            }

            const out = getMatchOutcome(m);
            if (out === 'bat1st') {
                bat1stWins++;
                if (r1 !== null && r1 > 0) winning1stRuns.push(r1);
            } else if (out === 'chase') {
                chaseWins++;
            } else if (out === 'tied') {
                ties++;
            }

            return {
                idx: idx + 1,
                matchNo: m.matchNo || `${idx + 1}`,
                label: `${m.team1 || 'T1'} vs ${m.team2 || 'T2'}`,
                inn1: r1 && r1 > 0 ? r1 : null,
                inn2: r2 && r2 > 0 ? r2 : null,
                outcome: out
            };
        });

        const decidedCount = bat1stWins + chaseWins;
        const avg1st = round1(mean(inn1Runs));
        const avg2nd = round1(mean(inn2Runs));
        const avg1stRPO = round2(mean(inn1RPOs));
        const avg2ndRPO = round2(mean(inn2RPOs));
        const med1st = median(inn1Runs);
        const avgWin1st = mean(winning1stRuns);

        let parScore = null;
        if (winning1stRuns.length >= 2 && med1st !== null) {
            parScore = round0(avgWin1st * 0.6 + med1st * 0.4);
        } else if (avg1st !== null) {
            parScore = round0(avg1st + (decidedCount > 0 && chaseWins > bat1stWins ? 5 : 0));
        }

        const totalInningsCount = inn1Runs.length + inn2Runs.length;
        const conf = computeConfidence(n, inn1Runs.length / n, totalInningsCount);

        let recentTrendDelta = null;
        let recentTrendLabel = 'Insufficient Sample for Trend (Need ≥4 matches)';
        let recentTrendObservation = `Only ${n} match${n === 1 ? '' : 'es'} in current slice — trend reliability is low.`;

        if (inn1Runs.length >= 4) {
            const split = Math.min(5, Math.floor(inn1Runs.length / 2));
            const recentAvg = mean(inn1Runs.slice(-split));
            const earlierAvg = mean(inn1Runs.slice(0, inn1Runs.length - split));
            recentTrendDelta = round1(recentAvg - earlierAvg);
            if (recentTrendDelta >= 10) {
                recentTrendLabel = `Higher Recent 1st-Inns Totals (+${recentTrendDelta} runs over last ${split}m)`;
            } else if (recentTrendDelta <= -10) {
                recentTrendLabel = `Lower Recent 1st-Inns Totals (${recentTrendDelta} runs over last ${split}m)`;
            } else {
                recentTrendLabel = `Steady 1st-Inns Scoring (${recentTrendDelta >= 0 ? '+' : ''}${recentTrendDelta} runs vs prior)`;
            }
            recentTrendObservation = `Last ${split} 1st innings avg ${round1(recentAvg)} vs prior ${inn1Runs.length - split} avg ${round1(earlierAvg)}.`;
        }

        return {
            sampleSize: n,
            innings1Count: inn1Runs.length,
            innings2Count: inn2Runs.length,
            totalInningsCount,
            confidence: conf,
            avg1st,
            avg2nd,
            avg1stRPO,
            avg2ndRPO,
            median1st: round1(med1st),
            std1st: round1(stdDev(inn1Runs)),
            high1st: inn1Runs.length ? Math.max(...inn1Runs) : null,
            low1st: inn1Runs.length ? Math.min(...inn1Runs) : null,
            high2nd: inn2Runs.length ? Math.max(...inn2Runs) : null,
            low2nd: inn2Runs.length ? Math.min(...inn2Runs) : null,
            bat1stWins,
            chaseWins,
            ties,
            decidedCount,
            bat1stWinPct: decidedCount > 0 ? round1((bat1stWins / decidedCount) * 100) : null,
            chaseWinPct: decidedCount > 0 ? round1((chaseWins / decidedCount) * 100) : null,
            parScore,
            parSampleSize: winning1stRuns.length,
            trendSeries: trendSeries.slice(-14),
            recentTrendDelta,
            recentTrendLabel,
            recentTrendObservation
        };
    }

    // =========================================================================
    // FEATURE 2: PITCH ANALYSIS (Terminology-Accurate)
    // =========================================================================
    function analyzePitch(scopedMatches, baselineMatches) {
        const n = scopedMatches.length;
        if (n === 0) {
            return {
                sampleSize: 0,
                bowlerSampleSize: 0,
                confidence: computeConfidence(0, 0, 0),
                advantageLabel: 'No Data',
                advantageScore: 0,
                paceWktsTotal: 0, spinWktsTotal: 0,
                pacePct: null, spinPct: null,
                paceInn1Avg: null, spinInn1Avg: null, paceInn2Avg: null, spinInn2Avg: null,
                bowlingBiasLabel: 'Pace/Spin Wickets Not Logged',
                freshVsUsed: { available: false, label: 'No Repeated Strip History', details: 'Log Pitch No. or Same-Pitch Playlist across matches to compare Fresh vs Used degradation.' },
                inningsAdvantage: { label: 'Insufficient Data', scoreDelta: null, wktDelta: null },
                expectedConditions: 'No Data',
                conditionTags: []
            };
        }

        let r1Sum = 0, r1Cnt = 0, r2Sum = 0, r2Cnt = 0;
        let w1Sum = 0, w2Sum = 0;
        let p1 = 0, s1 = 0, p2 = 0, s2 = 0, bowlerSample = 0;
        const condCounts = {};

        scopedMatches.forEach(m => {
            const r1 = toNum(m.inn1?.runs, 0), r2 = toNum(m.inn2?.runs, 0);
            if (r1 > 0) { r1Sum += r1; r1Cnt++; }
            if (r2 > 0) { r2Sum += r2; r2Cnt++; }
            w1Sum += toNum(m.inn1?.wkts, 0);
            w2Sum += toNum(m.inn2?.wkts, 0);

            const mp1 = toNum(m.inn1?.pacers, 0), ms1 = toNum(m.inn1?.spinners, 0);
            const mp2 = toNum(m.inn2?.pacers, 0), ms2 = toNum(m.inn2?.spinners, 0);
            p1 += mp1; s1 += ms1; p2 += mp2; s2 += ms2;
            if ((mp1 + ms1 + mp2 + ms2) > 0) bowlerSample++;

            if (m.pitchCondition) {
                condCounts[m.pitchCondition] = (condCounts[m.pitchCondition] || 0) + 1;
            }
        });

        const avg1 = r1Cnt > 0 ? r1Sum / r1Cnt : null;
        const avg2 = r2Cnt > 0 ? r2Sum / r2Cnt : null;
        const avgW1 = w1Sum / n;
        const avgW2 = w2Sum / n;
        const avgTotalWkts = avgW1 + avgW2;

        const baseInn1 = baselineMatches.map(m => toNum(m.inn1?.runs, 0)).filter(x => x > 0);
        const baseAvg1 = baseInn1.length >= 3 ? mean(baseInn1) : 165;
        const runDiffVsBase = avg1 !== null ? avg1 - baseAvg1 : 0;

        const advantageScore = round0(clamp((runDiffVsBase * 2.2) + ((12.5 - avgTotalWkts) * 6), -100, 100));
        let advantageLabel = 'Balanced Surface';
        if (advantageScore >= 25) advantageLabel = 'Batting-Friendly Surface';
        else if (advantageScore >= 10) advantageLabel = 'Slight Batting Edge';
        else if (advantageScore <= -25) advantageLabel = 'Bowler-Friendly Surface';
        else if (advantageScore <= -10) advantageLabel = 'Slight Bowling Edge';

        const paceTotal = p1 + p2;
        const spinTotal = s1 + s2;
        const totalPS = paceTotal + spinTotal;
        const pacePct = totalPS > 0 ? round1((paceTotal / totalPS) * 100) : null;
        const spinPct = totalPS > 0 ? round1((spinTotal / totalPS) * 100) : null;

        let bowlingBiasLabel = 'Pace/Spin Wickets Not Logged';
        if (totalPS > 0) {
            if (pacePct >= 66) bowlingBiasLabel = `Pace Dominance (${pacePct}% Pace Wkts)`;
            else if (spinPct >= 46) bowlingBiasLabel = `Spin Dominance (${spinPct}% Spin Wkts)`;
            else bowlingBiasLabel = `Balanced Pace & Spin (${pacePct}%P / ${spinPct}%S)`;
        }

        // Fresh vs Used Strip Analysis
        const stripGroups = {};
        sortMatchesChronological(scopedMatches).forEach(m => {
            const key = m.pitchTrack
                ? `track:${m.pitchTrack.trim().toLowerCase()}`
                : (!isUnlistedPitch(m.pitchNo) ? `pitch:${String(m.venue || '').toLowerCase()}#${String(m.pitchNo).toLowerCase()}` : null);
            if (!key) return;
            if (!stripGroups[key]) stripGroups[key] = [];
            stripGroups[key].push(m);
        });

        const freshRuns = [], usedRuns = [], freshSpinPct = [], usedSpinPct = [];
        Object.values(stripGroups).forEach(list => {
            if (list.length < 2) return;
            list.forEach((m, i) => {
                const r1 = toNum(m.inn1?.runs, 0);
                const sp = toNum(m.inn1?.spinners, 0) + toNum(m.inn2?.spinners, 0);
                const pc = toNum(m.inn1?.pacers, 0) + toNum(m.inn2?.pacers, 0);
                const spShare = (sp + pc) > 0 ? (sp / (sp + pc)) * 100 : null;
                if (i === 0) {
                    if (r1 > 0) freshRuns.push(r1);
                    if (spShare !== null) freshSpinPct.push(spShare);
                } else {
                    if (r1 > 0) usedRuns.push(r1);
                    if (spShare !== null) usedSpinPct.push(spShare);
                }
            });
        });

        let freshVsUsed;
        if (freshRuns.length > 0 && usedRuns.length > 0) {
            const fAvg = round1(mean(freshRuns));
            const uAvg = round1(mean(usedRuns));
            const delta = round1(uAvg - fAvg);
            const fSpin = freshSpinPct.length ? round1(mean(freshSpinPct)) : null;
            const uSpin = usedSpinPct.length ? round1(mean(usedSpinPct)) : null;
            const lowStripSample = (freshRuns.length + usedRuns.length) < 4;

            freshVsUsed = {
                available: true,
                freshAvg: fAvg,
                usedAvg: uAvg,
                delta,
                freshSpinPct: fSpin,
                usedSpinPct: uSpin,
                freshCount: freshRuns.length,
                usedCount: usedRuns.length,
                label: (delta <= -8 ? `Used Strip Lower Scoring (${delta}r)` : (delta >= 8 ? `Used Strip Higher Scoring (+${delta}r)` : `Similar Scoring Across Strip (${delta >= 0 ? '+' : ''}${delta}r)`)) + (lowStripSample ? ' [Small Sample]' : ''),
                details: `Fresh (n=${freshRuns.length}): ${fAvg} vs Used (n=${usedRuns.length}): ${uAvg}` +
                         (fSpin !== null && uSpin !== null ? ` • Spin share ${fSpin}% → ${uSpin}%` : '')
            };
        } else {
            const taggedConds = Object.entries(condCounts).sort((a, b) => b[1] - a[1]);
            freshVsUsed = {
                available: false,
                label: taggedConds.length ? `Tagged: ${taggedConds[0][0]}` : 'No Repeated Strip Sequence',
                details: 'Requires ≥2 matches on the same Pitch No. or Same-Pitch Playlist to compare Fresh vs Used scoring.'
            };
        }

        const scoreDelta = (avg1 !== null && avg2 !== null) ? round1(avg2 - avg1) : null;
        const wktDelta = round1(avgW2 - avgW1);
        let innAdvLabel = 'Balanced Innings Comparison';
        if (scoreDelta !== null) {
            if (scoreDelta >= 6 || wktDelta <= -0.8) innAdvLabel = 'Chasing / 2nd-Inns Edge in Observed Sample';
            else if (scoreDelta <= -10 || wktDelta >= 0.9) innAdvLabel = 'Batting-First / 1st-Inns Edge in Observed Sample';
        }

        let expectedConditions = 'Balanced Contest';
        const topCond = Object.entries(condCounts).sort((a, b) => b[1] - a[1])[0]?.[0];
        if (topCond) {
            expectedConditions = `${topCond} (${advantageLabel})`;
        } else if (avg1 !== null) {
            if (avg1 >= 185) expectedConditions = 'High-Scoring Surface (185+ Avg 1st Inns)';
            else if (avg1 >= 165) expectedConditions = 'Competitive Batting Surface (165–184 Avg)';
            else if (avg1 >= 145) expectedConditions = 'Tactical / Two-Paced Surface (145–164 Avg)';
            else expectedConditions = 'Low-Scoring / Bowler-Aided Surface (<145 Avg)';
        }

        return {
            sampleSize: n,
            bowlerSampleSize: bowlerSample,
            confidence: computeConfidence(n, bowlerSample / n, r1Cnt + r2Cnt),
            advantageScore,
            advantageLabel,
            baselineAvg1: round1(baseAvg1),
            paceWktsTotal: paceTotal,
            spinWktsTotal: spinTotal,
            pacePct,
            spinPct,
            paceInn1Avg: bowlerSample ? round1(p1 / bowlerSample) : null,
            spinInn1Avg: bowlerSample ? round1(s1 / bowlerSample) : null,
            paceInn2Avg: bowlerSample ? round1(p2 / bowlerSample) : null,
            spinInn2Avg: bowlerSample ? round1(s2 / bowlerSample) : null,
            bowlingBiasLabel,
            freshVsUsed,
            inningsAdvantage: {
                label: innAdvLabel,
                scoreDelta,
                wktDelta,
                avgW1: round1(avgW1),
                avgW2: round1(avgW2)
            },
            expectedConditions,
            conditionTags: Object.entries(condCounts).map(([k, v]) => ({ label: k, count: v }))
        };
    }

    // =========================================================================
    // FEATURE 4: PHASE-WISE ANALYSIS (RPO-First, Balls/Overs, Rate-Based Rank)
    // =========================================================================
    function buildPhaseMetric(runsArr, wktsArr, oversCount, phaseKey, format, venueAvgRPO) {
        const runSample = runsArr.length;
        const wktSample = wktsArr.length;
        const avgRuns = round1(mean(runsArr));
        const avgWkts = round2(mean(wktsArr));
        const rpo = avgRuns !== null && oversCount > 0 ? round2(avgRuns / oversCount) : null;
        const ballsPerPhase = oversCount * 6;
        const totalBallsFaced = runSample * ballsPerPhase;
        const totalOversFaced = round1(runSample * oversCount);
        const totalRunsSampled = runSample > 0 ? round0(avgRuns * runSample) : 0;

        const rateClass = rpo !== null
            ? classifyRunRate(rpo, { phase: phaseKey, format, wktsLost: avgWkts, venueAvgRPO })
            : { label: 'No Data', band: 'unknown' };

        // Cricket phase interpretation based on RPO + wickets (never raw runs alone!)
        let phaseStyle = 'No Phase Data';
        if (rpo !== null) {
            if (phaseKey === 'powerplay') {
                if (rpo >= 9.0 && (avgWkts === null || avgWkts <= 1.8)) phaseStyle = 'Aggressive Batting (Powerplay)';
                else if (rpo >= 7.5) phaseStyle = 'Steady Scoring (Powerplay)';
                else if (avgWkts !== null && avgWkts >= 2.0) phaseStyle = 'Slow Start Under Wicket Pressure';
                else phaseStyle = 'Slow Start (Powerplay)';
            } else if (phaseKey === 'middle' || phaseKey === 'middle7_10' || phaseKey === 'middle11_15') {
                if (rpo >= 8.5 && (avgWkts === null || avgWkts <= 1.8)) phaseStyle = 'Scoring Acceleration in Middle';
                else if (avgWkts !== null && avgWkts >= 2.2) phaseStyle = 'Wicket Pressure / Consolidation';
                else if (rpo >= 6.8) phaseStyle = 'Middle-Over Consolidation';
                else phaseStyle = 'Slow / Contained Middle Overs';
            } else if (phaseKey === 'death') {
                if (rpo >= 10.5) phaseStyle = 'Death-Over Acceleration';
                else if (rpo >= 8.5) phaseStyle = 'Competitive Death Scoring';
                else phaseStyle = 'Contained / Stalled Death Overs';
            }
        }

        return {
            avgRuns,
            avgWkts,
            runRate: rpo,
            overs: oversCount,
            ballsPerInnings: ballsPerPhase,
            totalRunsSampled,
            totalOversFaced,
            totalBallsFaced,
            runSample,
            wktSample,
            rateClassification: rateClass.label,
            rateBand: rateClass.band,
            phaseStyle,
            boundaries: null,     // Not in PitchStats Pro schema — never fabricated
            dotBallPct: null      // Ball-by-ball dot balls not in schema — never fabricated
        };
    }

    function aggregatePhases(matches, format = 'T20') {
        const makeBucket = () => ({
            ppRuns: [], ppWkts: [],
            m7_10Runs: [], m7_10Wkts: [],
            m11_15Runs: [], m11_15Wkts: [],
            midRuns: [], midWkts: [],
            deathRuns: [], deathWkts: []
        });

        const inn1 = makeBucket();
        const inn2 = makeBucket();
        let legacyConvertedCount = 0;

        matches.forEach(m => {
            [['inn1', inn1], ['inn2', inn2]].forEach(([key, b]) => {
                const norm = normalizeInningsPhases(m[key]);
                if (norm.mode === 'converted_cumulative') legacyConvertedCount++;
                if (norm.p1_6 !== null) b.ppRuns.push(norm.p1_6);
                if (norm.w1_6 !== null) b.ppWkts.push(norm.w1_6);
                if (norm.p7_10 !== null) b.m7_10Runs.push(norm.p7_10);
                if (norm.w7_10 !== null) b.m7_10Wkts.push(norm.w7_10);
                if (norm.p11_15 !== null) b.m11_15Runs.push(norm.p11_15);
                if (norm.w11_15 !== null) b.m11_15Wkts.push(norm.w11_15);
                if (norm.middle_7_15 !== null) b.midRuns.push(norm.middle_7_15);
                if (norm.wMiddle_7_15 !== null) b.midWkts.push(norm.wMiddle_7_15);
                if (norm.p16_20 !== null) b.deathRuns.push(norm.p16_20);
                if (norm.w16_20 !== null) b.deathWkts.push(norm.w16_20);
            });
        });

        const buildInnSummary = (b) => {
            const pp = buildPhaseMetric(b.ppRuns, b.ppWkts, 6, 'powerplay', format, null);
            const mid = buildPhaseMetric(b.midRuns, b.midWkts, 9, 'middle', format, null);
            const m7_10 = buildPhaseMetric(b.m7_10Runs, b.m7_10Wkts, 4, 'middle7_10', format, null);
            const m11_15 = buildPhaseMetric(b.m11_15Runs, b.m11_15Wkts, 5, 'middle11_15', format, null);
            const dth = buildPhaseMetric(b.deathRuns, b.deathWkts, 5, 'death', format, null);

            // Rank fastest and slowest phases strictly by RPO (Run Rate per over), never raw runs!
            const rankedCandidates = [
                { key: 'powerplay', name: 'Powerplay (1–6 ov)', metric: pp },
                { key: 'middle', name: 'Middle Overs (7–15 ov)', metric: mid },
                { key: 'death', name: 'Death Overs (16–20 ov)', metric: dth }
            ].filter(x => x.metric.runRate !== null && x.metric.runSample > 0);

            rankedCandidates.sort((a, b2) => b2.metric.runRate - a.metric.runRate);

            const fastestPhase = rankedCandidates.length > 0 ? {
                name: rankedCandidates[0].name,
                rpo: rankedCandidates[0].metric.runRate,
                avgRuns: rankedCandidates[0].metric.avgRuns,
                overs: rankedCandidates[0].metric.overs,
                sampleSize: rankedCandidates[0].metric.runSample,
                isLowSample: rankedCandidates[0].metric.runSample < 3
            } : null;

            const slowestPhase = rankedCandidates.length > 1 ? {
                name: rankedCandidates[rankedCandidates.length - 1].name,
                rpo: rankedCandidates[rankedCandidates.length - 1].metric.runRate,
                avgRuns: rankedCandidates[rankedCandidates.length - 1].metric.avgRuns,
                overs: rankedCandidates[rankedCandidates.length - 1].metric.overs,
                sampleSize: rankedCandidates[rankedCandidates.length - 1].metric.runSample,
                isLowSample: rankedCandidates[rankedCandidates.length - 1].metric.runSample < 3
            } : null;

            // Scoring acceleration from Middle (7–15) to Death (16–20) measured in RPO delta
            const accelerationRPO = (mid.runRate !== null && dth.runRate !== null)
                ? round2(dth.runRate - mid.runRate)
                : null;

            return {
                powerplay: pp,
                middle: mid,
                middle7_10: m7_10,
                middle11_15: m11_15,
                death: dth,
                fastestPhase,
                slowestPhase,
                accelerationRPO
            };
        };

        return {
            inn1: buildInnSummary(inn1),
            inn2: buildInnSummary(inn2),
            legacyConvertedCount
        };
    }

    function analyzePhases(scopedMatches, baselineMatches, format = 'T20') {
        const n = scopedMatches.length;
        const scoped = aggregatePhases(scopedMatches, format);
        const baseline = aggregatePhases(baselineMatches, format);

        const diff = (val, baseVal) => (val !== null && baseVal !== null) ? round1(val - baseVal) : null;

        const maxPhaseSample = Math.max(
            scoped.inn1.powerplay.runSample,
            scoped.inn1.middle.runSample,
            scoped.inn1.death.runSample,
            scoped.inn2.powerplay.runSample,
            scoped.inn2.middle.runSample,
            scoped.inn2.death.runSample
        );

        return {
            sampleSize: n,
            phaseSampleSize: maxPhaseSample,
            confidence: computeConfidence(maxPhaseSample, n > 0 ? maxPhaseSample / n : 0, maxPhaseSample),
            legacyConvertedCount: scoped.legacyConvertedCount,
            boundariesAvailable: false,
            dotBallAvailable: false,
            metricsNote: 'Boundary (4s/6s) and dot-ball % are not stored in PitchStats Pro records — all speed comparisons use actual overs/balls and RPO.',
            inn1: scoped.inn1,
            inn2: scoped.inn2,
            vsBaselineInn1: {
                powerplayDelta: diff(scoped.inn1.powerplay.avgRuns, baseline.inn1.powerplay.avgRuns),
                middleDelta: diff(scoped.inn1.middle.avgRuns, baseline.inn1.middle.avgRuns),
                deathDelta: diff(scoped.inn1.death.avgRuns, baseline.inn1.death.avgRuns)
            },
            vsBaselineInn2: {
                powerplayDelta: diff(scoped.inn2.powerplay.avgRuns, baseline.inn2.powerplay.avgRuns),
                middleDelta: diff(scoped.inn2.middle.avgRuns, baseline.inn2.middle.avgRuns),
                deathDelta: diff(scoped.inn2.death.avgRuns, baseline.inn2.death.avgRuns)
            }
        };
    }

    // =========================================================================
    // FEATURE 6: TEAM COMPARISON
    // =========================================================================
    function buildTeamProfile(teamName, allMatches, formatFilter) {
        if (!teamName) return null;
        const tLow = teamName.trim().toLowerCase();
        const matches = sortMatchesChronological(allMatches.filter(m => {
            const fmtOk = (!formatFilter || formatFilter === 'All' || m.format === formatFilter);
            const t1 = String(m.team1 || '').trim().toLowerCase() === tLow;
            const t2 = String(m.team2 || '').trim().toLowerCase() === tLow;
            return fmtOk && (t1 || t2);
        }));

        const n = matches.length;
        if (n === 0) return { name: teamName, sampleSize: 0 };

        let wins = 0, losses = 0, ties = 0;
        let bat1Count = 0, bat1Wins = 0, chaseCount = 0, chaseWins = 0;
        const runsFor = [], runsAgainst = [], rpoFor = [], rpoAgainst = [];
        const wktsLost = [], wktsTaken = [];
        const ppBat = [], midBat = [], deathBat = [];
        let bowlPaceWkts = 0, bowlSpinWkts = 0, batPaceWktsConceded = 0, batSpinWktsConceded = 0;
        const form = [];

        matches.forEach(m => {
            const isT1 = String(m.team1 || '').trim().toLowerCase() === tLow;
            const myInn = isT1 ? m.inn1 : m.inn2;
            const oppInn = isT1 ? m.inn2 : m.inn1;
            const out = getMatchOutcome(m);
            const maxOv = getFormatMaxOvers(m.format);

            let res = 'T';
            if (isT1) {
                bat1Count++;
                if (out === 'bat1st') { wins++; bat1Wins++; res = 'W'; }
                else if (out === 'chase') { losses++; res = 'L'; }
                else if (out === 'tied') { ties++; res = 'T'; }
            } else {
                chaseCount++;
                if (out === 'chase') { wins++; chaseWins++; res = 'W'; }
                else if (out === 'bat1st') { losses++; res = 'L'; }
                else if (out === 'tied') { ties++; res = 'T'; }
            }
            if (out !== 'pending') form.push(res);

            const myR = toNum(myInn?.runs, 0), oppR = toNum(oppInn?.runs, 0);
            const myW = toNum(myInn?.wkts, 0), oppW = toNum(oppInn?.wkts, 0);
            const ovMy = parseOversNotation(myInn?.overs, myR > 0 ? maxOv : null);
            const ovOpp = parseOversNotation(oppInn?.overs, oppR > 0 ? maxOv : null);

            if (myR > 0) {
                runsFor.push(myR);
                if (ovMy.decimalOvers > 0) rpoFor.push(myR / ovMy.decimalOvers);
            }
            if (oppR > 0) {
                runsAgainst.push(oppR);
                if (ovOpp.decimalOvers > 0) rpoAgainst.push(oppR / ovOpp.decimalOvers);
            }
            wktsLost.push(myW);
            wktsTaken.push(oppW);

            bowlPaceWkts += toNum(oppInn?.pacers, 0);
            bowlSpinWkts += toNum(oppInn?.spinners, 0);
            batPaceWktsConceded += toNum(myInn?.pacers, 0);
            batSpinWktsConceded += toNum(myInn?.spinners, 0);

            const norm = normalizeInningsPhases(myInn);
            if (norm.p1_6 !== null) ppBat.push(norm.p1_6);
            if (norm.middle_7_15 !== null) midBat.push(norm.middle_7_15);
            if (norm.p16_20 !== null) deathBat.push(norm.p16_20);
        });

        const decided = wins + losses;
        const winPct = decided > 0 ? round1((wins / decided) * 100) : null;
        const avgBat = round1(mean(runsFor));
        const avgBowlConceded = round1(mean(runsAgainst));
        const avgBatRPO = round2(mean(rpoFor));
        const avgBowlRPO = round2(mean(rpoAgainst));
        const avgWktsLost = round1(mean(wktsLost));
        const avgWktsTaken = round1(mean(wktsTaken));
        const runsPerWkt = (avgBat !== null && avgWktsLost > 0) ? round1(avgBat / Math.max(1, avgWktsLost)) : null;

        const recent5 = form.slice(-5);
        const recent5Wins = recent5.filter(x => x === 'W').length;

        const batRating = avgBat !== null ? round0(clamp(((avgBat - 115) / 95) * 100, 15, 98)) : null;
        const bowlRating = avgBowlConceded !== null
            ? round0(clamp((((205 - avgBowlConceded) / 85) * 70) + ((avgWktsTaken / 10) * 30), 15, 98))
            : null;
        const depthRating = runsPerWkt !== null
            ? round0(clamp(((runsPerWkt - 14) / 30) * 100, 15, 98))
            : null;

        return {
            name: teamName,
            sampleSize: n,
            wins, losses, ties, decided, winPct,
            bat1Record: `${bat1Wins}/${bat1Count}`,
            chaseRecord: `${chaseWins}/${chaseCount}`,
            avgBat,
            avgBowlConceded,
            avgBatRPO,
            avgBowlRPO,
            netRunDiff: (avgBat !== null && avgBowlConceded !== null) ? round1(avgBat - avgBowlConceded) : null,
            avgWktsLost,
            avgWktsTaken,
            runsPerWkt,
            batRating,
            bowlRating,
            depthRating,
            recentForm: recent5,
            recentFormWinPct: recent5.length ? round0((recent5Wins / recent5.length) * 100) : null,
            phases: {
                pp: round1(mean(ppBat)),
                middle: round1(mean(midBat)),
                death: round1(mean(deathBat))
            },
            paceSpin: {
                bowlPacePerMatch: round2(bowlPaceWkts / n),
                bowlSpinPerMatch: round2(bowlSpinWkts / n),
                concededPacePerMatch: round2(batPaceWktsConceded / n),
                concededSpinPerMatch: round2(batSpinWktsConceded / n),
                bowlPaceTotal: bowlPaceWkts,
                bowlSpinTotal: bowlSpinWkts
            }
        };
    }

    function compareTeams(teamAName, teamBName, allMatches, formatFilter, pitchAnalysis) {
        if (!teamAName || !teamBName || teamAName.toLowerCase() === teamBName.toLowerCase()) {
            return {
                available: false,
                reason: 'Select two distinct teams in the Match Setup bar to compare batting/bowling strength, RPO, H2H, and matchup advantages.'
            };
        }

        const teamA = buildTeamProfile(teamAName, allMatches, formatFilter);
        const teamB = buildTeamProfile(teamBName, allMatches, formatFilter);

        const aLow = teamAName.trim().toLowerCase();
        const bLow = teamBName.trim().toLowerCase();
        const h2hMatches = sortMatchesChronological(allMatches.filter(m => {
            const fmtOk = (!formatFilter || formatFilter === 'All' || m.format === formatFilter);
            const t1 = String(m.team1 || '').trim().toLowerCase();
            const t2 = String(m.team2 || '').trim().toLowerCase();
            return fmtOk && ((t1 === aLow && t2 === bLow) || (t1 === bLow && t2 === aLow));
        }));

        let aH2HWins = 0, bH2HWins = 0, h2hTies = 0;
        h2hMatches.forEach(m => {
            const out = getMatchOutcome(m);
            const t1IsA = String(m.team1 || '').trim().toLowerCase() === aLow;
            if (out === 'bat1st') { if (t1IsA) aH2HWins++; else bH2HWins++; }
            else if (out === 'chase') { if (t1IsA) bH2HWins++; else aH2HWins++; }
            else if (out === 'tied') h2hTies++;
        });

        const advantages = [];
        if (teamA.avgBat !== null && teamB.avgBat !== null) {
            const diff = round1(teamA.avgBat - teamB.avgBat);
            if (Math.abs(diff) >= 6) {
                advantages.push(`${diff > 0 ? teamA.name : teamB.name} average +${Math.abs(diff)} runs higher per innings (n=${diff > 0 ? teamA.sampleSize : teamB.sampleSize}).`);
            }
        }
        if (teamA.avgBowlConceded !== null && teamB.avgBowlConceded !== null) {
            const diff = round1(teamB.avgBowlConceded - teamA.avgBowlConceded);
            if (Math.abs(diff) >= 6) {
                advantages.push(`${diff > 0 ? teamA.name : teamB.name} concede ${Math.abs(diff)} fewer runs/innings on average.`);
            }
        }
        if (pitchAnalysis?.spinPct !== null && pitchAnalysis.spinPct >= 42 && teamA.sampleSize > 0 && teamB.sampleSize > 0) {
            const spinDiff = round2(teamA.paceSpin.bowlSpinPerMatch - teamB.paceSpin.bowlSpinPerMatch);
            if (Math.abs(spinDiff) >= 0.4) {
                advantages.push(`Spin-wickets edge: ${spinDiff > 0 ? teamA.name : teamB.name} average +${Math.abs(spinDiff)} spin wkts/match.`);
            }
        }
        if (pitchAnalysis?.pacePct !== null && pitchAnalysis.pacePct >= 62 && teamA.sampleSize > 0 && teamB.sampleSize > 0) {
            const paceDiff = round2(teamA.paceSpin.bowlPacePerMatch - teamB.paceSpin.bowlPacePerMatch);
            if (Math.abs(paceDiff) >= 0.4) {
                advantages.push(`Pace-wickets edge: ${paceDiff > 0 ? teamA.name : teamB.name} average +${Math.abs(paceDiff)} pace wkts/match.`);
            }
        }
        if (h2hMatches.length >= 2 && aH2HWins !== bH2HWins) {
            advantages.push(`H2H in sample (n=${h2hMatches.length}): ${aH2HWins > bH2HWins ? teamA.name : teamB.name} lead ${Math.max(aH2HWins, bH2HWins)}–${Math.min(aH2HWins, bH2HWins)}.`);
        }

        const minSample = Math.min(teamA.sampleSize, teamB.sampleSize);
        return {
            available: true,
            teamA,
            teamB,
            h2h: {
                total: h2hMatches.length,
                teamAWins: aH2HWins,
                teamBWins: bH2HWins,
                ties: h2hTies,
                recent: h2hMatches.slice(-5).reverse()
            },
            advantages,
            confidence: computeConfidence(minSample, 1, teamA.sampleSize + teamB.sampleSize)
        };
    }

    // =========================================================================
    // FEATURE 5: SCORE PREDICTION
    // =========================================================================
    function predictScore(scopedMatches, venueAnalysis, phaseAnalysis, teamComp, tossMode) {
        const inn1Scores = scopedMatches.map(m => toNum(m.inn1?.runs, 0)).filter(x => x > 0);
        const n = inn1Scores.length;
        if (n === 0) {
            return {
                available: false,
                sampleSize: 0,
                confidence: computeConfidence(0, 0, 0)
            };
        }

        const baseAvg = mean(inn1Scores);
        const sd = stdDev(inn1Scores) || 14;

        let teamAdj = 0;
        let battingTeamLabel = 'Venue 1st-Inns Baseline';
        if (teamComp?.available) {
            const batTeam = tossMode === 'teamB_bat1' ? teamComp.teamB : (tossMode === 'teamA_bat1' ? teamComp.teamA : null);
            const bowlTeam = tossMode === 'teamB_bat1' ? teamComp.teamA : (tossMode === 'teamA_bat1' ? teamComp.teamB : null);

            if (batTeam && bowlTeam && batTeam.avgBat !== null && bowlTeam.avgBowlConceded !== null) {
                const wBat = batTeam.sampleSize / (batTeam.sampleSize + 5);
                const wBowl = bowlTeam.sampleSize / (bowlTeam.sampleSize + 5);
                const batDelta = (batTeam.avgBat - baseAvg) * wBat * 0.45;
                const bowlDelta = (bowlTeam.avgBowlConceded - baseAvg) * wBowl * 0.45;
                teamAdj = clamp(batDelta + bowlDelta, -22, 22);
                battingTeamLabel = `${batTeam.name} Bat 1st vs ${bowlTeam.name}`;
            } else if (teamComp.teamA.avgBat !== null && teamComp.teamB.avgBat !== null) {
                const combinedBat = (teamComp.teamA.avgBat + teamComp.teamB.avgBat) / 2;
                const w = Math.min(teamComp.teamA.sampleSize, teamComp.teamB.sampleSize) / (Math.min(teamComp.teamA.sampleSize, teamComp.teamB.sampleSize) + 6);
                teamAdj = clamp((combinedBat - baseAvg) * w * 0.35, -15, 15);
                battingTeamLabel = `Pre-Toss Blend (${teamComp.teamA.name} / ${teamComp.teamB.name})`;
            }
        }

        const expected1st = round0(baseAvg + teamAdj);
        const rangeHalf = Math.max(8, Math.round(sd * 0.65));
        const rangeLow = Math.max(60, expected1st - rangeHalf);
        const rangeHigh = expected1st + rangeHalf;

        const minScenario = n >= 4 ? round0(percentile(inn1Scores, 15) + teamAdj * 0.7) : Math.max(60, round0(expected1st - sd * 1.15));
        const normalScenario = expected1st;
        const highScenario = n >= 4 ? round0(percentile(inn1Scores, 85) + teamAdj * 0.7) : round0(expected1st + sd * 1.15);

        const ppBase = phaseAnalysis.inn1.powerplay.avgRuns;
        const midBase = phaseAnalysis.inn1.middle.avgRuns;
        const deathBase = phaseAnalysis.inn1.death.avgRuns;

        let phaseProjections = null;
        if (ppBase !== null && midBase !== null && deathBase !== null && (ppBase + midBase + deathBase) > 0) {
            const rawSum = ppBase + midBase + deathBase;
            const ppProj = round0((ppBase / rawSum) * expected1st);
            const midProj = round0((midBase / rawSum) * expected1st);
            const deathProj = Math.max(0, expected1st - ppProj - midProj);
            phaseProjections = {
                available: true,
                powerplay: ppProj,
                powerplayRPO: round2(ppProj / 6),
                middle: midProj,
                middleRPO: round2(midProj / 9),
                death: deathProj,
                deathRPO: round2(deathProj / 5),
                sampleSize: Math.min(
                    phaseAnalysis.inn1.powerplay.runSample,
                    phaseAnalysis.inn1.middle.runSample,
                    phaseAnalysis.inn1.death.runSample
                ),
                source: 'Scaled proportionally from observed phase splits & reconciled to projected 1st-innings total'
            };
        } else {
            phaseProjections = {
                available: false,
                note: 'Complete 1–6o, 7–10o, 11–15o, and 16–20o phase runs are needed to project phase-wise totals.'
            };
        }

        const vsPar = classifyScoreVsPar(expected1st, venueAnalysis.parScore);

        return {
            available: true,
            sampleSize: n,
            confidence: computeConfidence(n, 1, n),
            battingTeamLabel,
            expected1st,
            expectedRPO: round2(expected1st / 20),
            teamAdjustment: round1(teamAdj),
            range: { low: rangeLow, high: rangeHigh },
            scenarios: {
                minimum: Math.min(minScenario, rangeLow),
                normal: normalScenario,
                high: Math.max(highScenario, rangeHigh)
            },
            parScore: venueAnalysis.parScore,
            vsParLabel: vsPar.label,
            phaseProjections
        };
    }

    // =========================================================================
    // FEATURE 7: WIN PROBABILITY
    // =========================================================================
    function sigmoid(z) {
        return 1 / (1 + Math.exp(-z));
    }

    function calculateWinProbability(venueAnalysis, pitchAnalysis, teamComp, tossMode) {
        if (!teamComp || !teamComp.available) {
            const bat1 = venueAnalysis.bat1stWinPct;
            const chase = venueAnalysis.chaseWinPct;
            if (bat1 === null || chase === null || venueAnalysis.decidedCount === 0) {
                return {
                    mode: 'venue_only',
                    available: false,
                    sampleSize: 0,
                    confidence: computeConfidence(0, 0, 0),
                    reasoning: ['No decided match results in current selection.']
                };
            }
            const conf = computeConfidence(venueAnalysis.decidedCount, 1, venueAnalysis.decidedCount);
            return {
                mode: 'venue_only',
                available: true,
                labelA: 'Batting 1st',
                labelB: 'Chasing (2nd)',
                probA: round1(bat1),
                probB: round1(chase),
                tossImpactPct: round1(Math.abs(bat1 - chase) / 2),
                bat1stAdvantagePct: round1(bat1 - 50),
                confidence: conf,
                sampleSize: venueAnalysis.decidedCount,
                reasoning: [
                    `Observed split across ${venueAnalysis.decidedCount} decided match${venueAnalysis.decidedCount === 1 ? '' : 'es'}: Batting 1st won ${venueAnalysis.bat1stWins} (${bat1}%) vs Chasing ${venueAnalysis.chaseWins} (${chase}%).`,
                    conf.isLowSample ? 'Small sample — treat innings bias as provisional.' : 'Select Team A and Team B to model head-to-head win probability.'
                ]
            };
        }

        const A = teamComp.teamA;
        const B = teamComp.teamB;
        const reasoning = [];
        let logit = 0;

        if (A.sampleSize > 0 && B.sampleSize > 0) {
            const aSmoothedWin = (A.wins + 2.5) / (A.decided + 5);
            const bSmoothedWin = (B.wins + 2.5) / (B.decided + 5);
            const cWin = (aSmoothedWin - bSmoothedWin) * 2.2;
            logit += cWin;
            reasoning.push(`Smoothed win record: ${A.name} ${A.wins}/${A.decided} vs ${B.name} ${B.wins}/${B.decided} (n=${A.sampleSize} & n=${B.sampleSize}).`);

            if (A.netRunDiff !== null && B.netRunDiff !== null) {
                const nrdWeight = Math.min(A.sampleSize, B.sampleSize) / (Math.min(A.sampleSize, B.sampleSize) + 4);
                const cNrd = clamp((A.netRunDiff - B.netRunDiff) * 0.022 * nrdWeight, -0.55, 0.55);
                logit += cNrd;
                reasoning.push(`Avg scoring margin: ${A.name} (${A.netRunDiff >= 0 ? '+' : ''}${A.netRunDiff}) vs ${B.name} (${B.netRunDiff >= 0 ? '+' : ''}${B.netRunDiff}).`);
            }
        } else {
            reasoning.push(`Insufficient team sample (${A.name}: n=${A.sampleSize}, ${B.name}: n=${B.sampleSize}) — anchored near neutral prior.`);
        }

        if (A.recentFormWinPct !== null && B.recentFormWinPct !== null) {
            const cForm = ((A.recentFormWinPct - B.recentFormWinPct) / 100) * 0.55;
            logit += cForm;
            if (Math.abs(cForm) >= 0.08) {
                reasoning.push(`Last-5 form: ${A.name} (${A.recentForm.join('')}) vs ${B.name} (${B.recentForm.join('')}).`);
            }
        }

        if (teamComp.h2h.total > 0) {
            const h2hDiff = (teamComp.h2h.teamAWins - teamComp.h2h.teamBWins) / (teamComp.h2h.total + 3);
            logit += h2hDiff * 0.9;
            reasoning.push(`H2H in sample (n=${teamComp.h2h.total}): ${A.name} ${teamComp.h2h.teamAWins}–${teamComp.h2h.teamBWins} ${B.name}.`);
        }

        let tossLogit = 0;
        let tossImpactPct = 0;
        if (venueAnalysis.decidedCount >= 2 && venueAnalysis.bat1stWinPct !== null) {
            const venueWeight = venueAnalysis.decidedCount / (venueAnalysis.decidedCount + 5);
            const bat1Edge = ((venueAnalysis.bat1stWinPct - 50) / 50) * 0.75 * venueWeight;
            if (tossMode === 'teamA_bat1') {
                tossLogit = bat1Edge;
                reasoning.push(`Toss (${A.name} Bat 1st): Venue Bat-1st win rate is ${venueAnalysis.bat1stWinPct}% (n=${venueAnalysis.decidedCount}).`);
            } else if (tossMode === 'teamB_bat1') {
                tossLogit = -bat1Edge;
                reasoning.push(`Toss (${B.name} Bat 1st / ${A.name} Chase): Venue Chase win rate is ${venueAnalysis.chaseWinPct}% (n=${venueAnalysis.decidedCount}).`);
            } else {
                reasoning.push(`Pre-Toss: Venue split is ${venueAnalysis.bat1stWinPct}% Bat 1st vs ${venueAnalysis.chaseWinPct}% Chase (n=${venueAnalysis.decidedCount}).`);
            }
            const probWithoutToss = sigmoid(logit) * 100;
            const probWithToss = sigmoid(logit + Math.abs(bat1Edge)) * 100;
            tossImpactPct = round1(Math.abs(probWithToss - probWithoutToss));
        }

        if (pitchAnalysis?.spinPct !== null && A.sampleSize > 0 && B.sampleSize > 0) {
            const spinWeight = (pitchAnalysis.spinPct - 35) / 40;
            const cPitch = clamp((A.paceSpin.bowlSpinPerMatch - B.paceSpin.bowlSpinPerMatch) * spinWeight * 0.14, -0.25, 0.25);
            if (Math.abs(cPitch) >= 0.05) {
                logit += cPitch;
                reasoning.push(`Spin-wicket alignment (${pitchAnalysis.spinPct}% spin in sample): slight lean to ${cPitch > 0 ? A.name : B.name}.`);
            }
        }

        const finalProbA = round1(clamp(sigmoid(logit + tossLogit) * 100, 5, 95));
        const finalProbB = round1(100 - finalProbA);
        const effSample = Math.min(venueAnalysis.sampleSize || 1, Math.min(A.sampleSize, B.sampleSize));

        return {
            mode: 'matchup',
            available: true,
            labelA: A.name,
            labelB: B.name,
            probA: finalProbA,
            probB: finalProbB,
            preTossProbA: round1(clamp(sigmoid(logit) * 100, 5, 95)),
            tossMode,
            tossImpactPct,
            bat1stAdvantagePct: venueAnalysis.bat1stWinPct !== null ? round1(venueAnalysis.bat1stWinPct - 50) : null,
            sampleSize: Math.max(A.sampleSize, B.sampleSize),
            confidence: computeConfidence(effSample, 1, A.sampleSize + B.sampleSize),
            reasoning
        };
    }

    // =========================================================================
    // FEATURE 8 & 9: LIVE MATCH ANALYSIS + ADVANCED TRADING INTELLIGENCE
    // =========================================================================
    function getExpectedAtOver(decOvers, maxOvers, innPhaseStats, fallbackTotal) {
        const pp = innPhaseStats?.powerplay?.avgRuns;
        const m1 = innPhaseStats?.middle7_10?.avgRuns;
        const m2 = innPhaseStats?.middle11_15?.avgRuns;
        const dth = innPhaseStats?.death?.avgRuns;

        const wPP = innPhaseStats?.powerplay?.avgWkts ?? 1.5;
        const wM1 = innPhaseStats?.middle7_10?.avgWkts ?? 1.1;
        const wM2 = innPhaseStats?.middle11_15?.avgWkts ?? 1.5;
        const wDth = innPhaseStats?.death?.avgWkts ?? 2.4;

        let segs;
        if (maxOvers === 20 && pp !== null && m1 !== null && m2 !== null && dth !== null) {
            segs = [
                { start: 0, end: 6, runs: pp, wkts: wPP },
                { start: 6, end: 10, runs: m1, wkts: wM1 },
                { start: 10, end: 15, runs: m2, wkts: wM2 },
                { start: 15, end: 20, runs: dth, wkts: wDth }
            ];
        } else {
            const total = fallbackTotal || (maxOvers === 50 ? 275 : 165);
            if (maxOvers === 20) {
                segs = [
                    { start: 0, end: 6, runs: total * 0.295, wkts: 1.5 },
                    { start: 6, end: 10, runs: total * 0.185, wkts: 1.1 },
                    { start: 10, end: 15, runs: total * 0.245, wkts: 1.5 },
                    { start: 15, end: 20, runs: total * 0.275, wkts: 2.4 }
                ];
            } else {
                segs = [{ start: 0, end: maxOvers, runs: total, wkts: 7.0 }];
            }
        }

        let expRuns = 0, expWkts = 0, remExpRuns = 0;
        const totalCurveRuns = segs.reduce((a, s) => a + s.runs, 0);

        segs.forEach(s => {
            const span = s.end - s.start;
            if (decOvers >= s.end) {
                expRuns += s.runs;
                expWkts += s.wkts;
            } else if (decOvers > s.start) {
                const frac = (decOvers - s.start) / span;
                expRuns += s.runs * frac;
                expWkts += s.wkts * frac;
                remExpRuns += s.runs * (1 - frac);
            } else {
                remExpRuns += s.runs;
            }
        });

        let currentPhase = 'Powerplay (1–6 ov)';
        let phaseKey = 'powerplay';
        let currentPhaseExpectedRR = segs[0].runs / (segs[0].end - segs[0].start);
        let currentPhaseWktRate = segs[0].wkts / (segs[0].end - s.start || 1);
        for (const s of segs) {
            if (decOvers <= s.end) {
                if (s.start === 0) { currentPhase = 'Powerplay (1–6 ov)'; phaseKey = 'powerplay'; }
                else if (s.start === 6) { currentPhase = 'Early Middle (7–10 ov)'; phaseKey = 'middle7_10'; }
                else if (s.start === 10) { currentPhase = 'Late Middle (11–15 ov)'; phaseKey = 'middle11_15'; }
                else { currentPhase = 'Death Overs (16–20 ov)'; phaseKey = 'death'; }
                currentPhaseExpectedRR = s.runs / (s.end - s.start);
                currentPhaseWktRate = s.wkts / (s.end - s.start);
                break;
            }
        }

        return {
            expRuns,
            expWkts,
            remExpRuns,
            totalCurveRuns,
            currentPhase,
            phaseKey,
            currentPhaseExpectedRR,
            currentPhaseWktRate,
            segments: segs
        };
    }

    function parseMarketOddsToDecimal(rawInput) {
        if (rawInput === null || rawInput === undefined || String(rawInput).trim() === '') return null;
        const val = Number(rawInput);
        if (isNaN(val) || val <= 0) return null;
        if (val >= 1.01 && val < 10) return round2(val);
        if (val >= 10 && val <= 99) return round2(1 + val / 100);
        if (val >= 100) return round2(1 + val / 100);
        return null;
    }

    function analyzeLiveAndTrading(liveInput, venueAnalysis, phaseAnalysis, scorePred, winProb, format) {
        if (!liveInput || !liveInput.enabled) {
            return { enabled: false };
        }

        const fmt = format || 'T20';
        const maxOvers = getFormatMaxOvers(fmt);
        const innings = liveInput.innings === 2 ? 2 : 1;
        const runs = Math.max(0, toNum(liveInput.runs, 0));
        const wkts = clamp(toNum(liveInput.wkts, 0), 0, 10);
        const ovParsed = parseOversNotation(liveInput.overs);
        const decOvers = clamp(ovParsed.decimalOvers, 0, maxOvers);
        const target = innings === 2 ? toNum(liveInput.target, null) : null;
        const recentRuns3Ov = toNum(liveInput.recentRuns, null);
        const recentWkts3Ov = toNum(liveInput.recentWkts, null);

        const ballsBowled = decimalOversToBalls(decOvers);
        const totalBalls = maxOvers * 6;
        const ballsRemaining = Math.max(0, totalBalls - ballsBowled);
        const oversRemaining = ballsRemaining / 6;

        const innPhases = innings === 2 ? phaseAnalysis.inn2 : phaseAnalysis.inn1;
        const fallbackTotal = scorePred?.expected1st || venueAnalysis?.avg1st || 165;
        const curve = getExpectedAtOver(decOvers, maxOvers, innPhases, fallbackTotal);

        const crr = decOvers > 0 ? round2(runs / decOvers) : 0;
        const crrClass = decOvers > 0
            ? classifyRunRate(crr, { phase: curve.phaseKey, format: fmt, wktsLost: wkts })
            : { label: 'Awaiting Overs', band: 'unknown' };

        const expRR = decOvers > 0 ? round2(curve.expRuns / decOvers) : round2(curve.currentPhaseExpectedRR);
        const runDelta = round1(runs - curve.expRuns);
        const wktDelta = round1(wkts - curve.expWkts);

        const wktsRemaining = Math.max(0, 10 - wkts);
        const wktFactor = wkts >= 10 ? 0 : clamp(0.32 + 0.78 * Math.pow(wktsRemaining / 10, 0.58), 0.25, 1.08);

        const paceRatio = (decOvers >= 3 && curve.expRuns > 10)
            ? clamp(runs / curve.expRuns, 0.68, 1.38)
            : 1.0;
        const blendPace = 0.55 + 0.45 * paceRatio;

        const projectedRemaining = (wkts >= 10 || oversRemaining <= 0)
            ? 0
            : curve.remExpRuns * wktFactor * blendPace;

        const projectedScore = round0(runs + projectedRemaining);

        let runsNeeded = null, rrr = null, rrrClass = null, chaseDifficulty = null;
        if (innings === 2 && target !== null && target > 0) {
            runsNeeded = Math.max(0, target - runs);
            rrr = oversRemaining > 0 ? round2(runsNeeded / oversRemaining) : (runsNeeded === 0 ? 0 : 99.9);
            rrrClass = classifyRunRate(rrr, { phase: curve.phaseKey, format: fmt, wktsLost: wkts });
            const expRemRR = oversRemaining > 0 ? (curve.remExpRuns / oversRemaining) : 0;
            chaseDifficulty = round2(rrr - expRemRR);
        }

        // Recent scoring rate (RPO) over actual recent window (up to 3 overs)
        const recentWindowOvers = decOvers > 0 ? Math.min(3, decOvers) : 0;
        const recentRPO = (recentRuns3Ov !== null && recentWindowOvers > 0)
            ? round2(recentRuns3Ov / recentWindowOvers)
            : crr;
        const accelDelta = round2(recentRPO - curve.currentPhaseExpectedRR);

        let momentumRaw = ((crr - expRR) * 14) + (accelDelta * 10) - (wktDelta * 14);
        if (recentWkts3Ov !== null) momentumRaw -= recentWkts3Ov * 16;
        const momentumScore = round0(clamp(momentumRaw, -100, 100));

        let momentumLabel = 'Steady Scoring';
        if (momentumScore >= 35) momentumLabel = 'Aggressive Batting / Surge';
        else if (momentumScore >= 12) momentumLabel = 'Scoring Acceleration';
        else if (momentumScore <= -35) momentumLabel = 'Batting Collapse / Bowling Dominance';
        else if (momentumScore <= -12) momentumLabel = 'Wicket Pressure / Squeeze';

        const collapseFlags = [];
        let riskPoints = 20;
        if (decOvers <= 6 && wkts >= 3) {
            collapseFlags.push(`Powerplay wicket loss (${wkts} wkts in ${ovParsed.displayOvers} ov)`);
            riskPoints += 32;
        }
        if (wktDelta >= 1.5) {
            collapseFlags.push(`+${wktDelta} more wickets lost than phase norm at ${ovParsed.displayOvers} ov`);
            riskPoints += 22;
        }
        if (recentWkts3Ov !== null && recentWkts3Ov >= 2) {
            collapseFlags.push(`${recentWkts3Ov} wickets lost in last ${recentWindowOvers.toFixed(1)} ov`);
            riskPoints += 28;
        }
        if (wkts >= 6 && oversRemaining >= 4) {
            collapseFlags.push(`Lower order exposed (${wkts} down, ${formatBallsAsOvers(ballsRemaining)} ov left)`);
            riskPoints += 25;
        }
        if (innings === 2 && rrr !== null && rrr >= 12 && oversRemaining >= 2) {
            collapseFlags.push(`Steep Required Run Rate (${rrr} RPO with ${formatBallsAsOvers(ballsRemaining)} ov left)`);
            riskPoints += 18;
        }
        if (curve.currentPhaseWktRate >= 0.42) {
            riskPoints += 12;
        }
        const wicketRiskScore = clamp(round0(riskPoints), 5, 98);
        let wicketRiskLabel = 'Low Wicket Pressure';
        if (wicketRiskScore >= 72) wicketRiskLabel = 'High Batting Collapse Risk';
        else if (wicketRiskScore >= 50) wicketRiskLabel = 'Elevated Wicket Pressure';
        else if (wicketRiskScore >= 30) wicketRiskLabel = 'Moderate Wicket Risk';

        const preProbBat = (() => {
            if (!winProb?.available) return 50;
            if (winProb.mode === 'venue_only') return innings === 1 ? winProb.probA : winProb.probB;
            if (winProb.tossMode === 'teamB_bat1') return innings === 1 ? winProb.probB : winProb.probA;
            return innings === 1 ? winProb.probA : winProb.probB;
        })();

        const preLogit = Math.log(clamp(preProbBat, 5, 95) / (100 - clamp(preProbBat, 5, 95)));
        let liveLogit = preLogit;
        const parBenchmark = scorePred?.parScore || venueAnalysis?.parScore || fallbackTotal;

        if (innings === 1) {
            const projVsPar = projectedScore - parBenchmark;
            const progressWeight = clamp(decOvers / maxOvers, 0.12, 1);
            liveLogit = preLogit * (1 - progressWeight * 0.45) + (projVsPar * 0.055 * (0.45 + 0.55 * progressWeight));
        } else if (target !== null && target > 0) {
            if (runs >= target) {
                liveLogit = 6;
            } else if (wkts >= 10 || ballsRemaining === 0) {
                liveLogit = -6;
            } else {
                const marginProj = projectedScore - target;
                const progressWeight = clamp(decOvers / maxOvers, 0.15, 1);
                const wktPenalty = wkts >= 7 ? (wkts - 6) * 0.48 : 0;
                liveLogit = preLogit * (1 - progressWeight * 0.65) + (marginProj * 0.085) - wktPenalty;
            }
        }

        const liveBatWinProb = round1(clamp(sigmoid(liveLogit) * 100, 1, 99));
        const liveBowlWinProb = round1(100 - liveBatWinProb);

        const decOddsBat = parseMarketOddsToDecimal(liveInput.oddsBat);
        const decOddsBowl = parseMarketOddsToDecimal(liveInput.oddsBowl);
        let marketComparison = { available: false };

        if (decOddsBat !== null || decOddsBowl !== null) {
            const rawImpBat = decOddsBat ? (100 / decOddsBat) : null;
            const rawImpBowl = decOddsBowl ? (100 / decOddsBowl) : null;
            let impliedBat = rawImpBat, impliedBowl = rawImpBowl, overroundPct = null;

            if (rawImpBat !== null && rawImpBowl !== null) {
                const sumImp = rawImpBat + rawImpBowl;
                overroundPct = round1(sumImp - 100);
                impliedBat = round1((rawImpBat / sumImp) * 100);
                impliedBowl = round1((rawImpBowl / sumImp) * 100);
            } else if (rawImpBat !== null) {
                impliedBat = round1(rawImpBat);
                impliedBowl = round1(100 - impliedBat);
            } else {
                impliedBowl = round1(rawImpBowl);
                impliedBat = round1(100 - impliedBowl);
            }

            const fairOddsBat = round2(100 / clamp(liveBatWinProb, 2, 98));
            const fairOddsBowl = round2(100 / clamp(liveBowlWinProb, 2, 98));
            const edgeBat = round1(liveBatWinProb - impliedBat);
            const edgeBowl = round1(liveBowlWinProb - impliedBowl);

            let mispricingSignal = 'Aligned with Statistical Fair Value';
            const absEdge = Math.abs(edgeBat);
            const lowConf = (venueAnalysis.sampleSize < 4);

            if (lowConf) {
                mispricingSignal = `Model vs market gap (${edgeBat >= 0 ? '+' : ''}${edgeBat}%), but LOW SAMPLE SIZE (n=${venueAnalysis.sampleSize}) — low statistical reliability.`;
            } else if (absEdge >= 7) {
                const side = edgeBat > 0 ? 'Batting Side' : 'Bowling Side';
                mispricingSignal = `Statistical Variance: Model estimates ${side} +${absEdge}% above market implied probability (not a guaranteed edge).`;
            } else if (absEdge >= 3.5) {
                const side = edgeBat > 0 ? 'Batting Side' : 'Bowling Side';
                mispricingSignal = `Minor Variance: ${side} shows +${absEdge}% model-vs-market gap.`;
            }

            marketComparison = {
                available: true,
                decOddsBat, decOddsBowl,
                impliedBat, impliedBowl,
                overroundPct,
                fairOddsBat, fairOddsBowl,
                edgeBat, edgeBowl,
                mispricingSignal
            };
        }

        return {
            enabled: true,
            innings,
            runs,
            wkts,
            overs: ovParsed.displayOvers,
            ballsBowled,
            decOvers: round2(decOvers),
            oversRemaining: round1(oversRemaining),
            oversRemainingFormatted: formatBallsAsOvers(ballsRemaining),
            ballsRemaining,
            target,
            runsNeeded,
            crr,
            crrClassification: crrClass.label,
            expRR,
            rrr,
            rrrClassification: rrrClass?.label || null,
            chaseDifficulty,
            currentPhase: curve.currentPhase,
            recentRPO,
            expectedAtOver: { runs: round1(curve.expRuns), wkts: round1(curve.expWkts) },
            performanceDelta: { runs: runDelta, wkts: wktDelta },
            projectedScore,
            projectedRPO: round2(projectedScore / maxOvers),
            parBenchmark,
            momentum: { score: momentumScore, label: momentumLabel, accelDelta },
            wicketRisk: { score: wicketRiskScore, label: wicketRiskLabel, collapseFlags },
            liveWinProb: {
                battingTeam: liveBatWinProb,
                bowlingTeam: liveBowlWinProb,
                preMatchBatting: preProbBat,
                shiftFromPreMatch: round1(liveBatWinProb - preProbBat)
            },
            trajectory: {
                segments: curve.segments,
                currentDecOver: round2(decOvers),
                currentRuns: runs,
                projectedFinal: projectedScore,
                maxOvers
            },
            marketComparison
        };
    }

    // =========================================================================
    // FEATURE 10: HISTORICAL MATCH SIMILARITY ENGINE
    // =========================================================================
    function findSimilarMatches(allMatches, context, liveAnalysis) {
        if (!allMatches || allMatches.length === 0) {
            return { matches: [], summary: null };
        }

        const format = context.format && context.format !== 'All' ? context.format : null;
        const venueLow = String(context.venue || '').trim().toLowerCase();
        const condLow = String(context.pitchCondition || '').trim().toLowerCase();
        const trackLow = String(context.pitchTrack || '').trim().toLowerCase();
        const tALow = String(context.teamA || '').trim().toLowerCase();
        const tBLow = String(context.teamB || '').trim().toLowerCase();

        const candidates = allMatches.filter(m => !format || m.format === format);
        if (candidates.length === 0) return { matches: [], summary: null };

        let liveCheckpoint = null;
        if (liveAnalysis?.enabled && liveAnalysis.decOvers >= 3) {
            const ov = liveAnalysis.decOvers;
            if (ov <= 8) liveCheckpoint = { key: 'p1_6', overs: 6, label: '6o' };
            else if (ov <= 12.5) liveCheckpoint = { key: 'cum10', overs: 10, label: '10o' };
            else liveCheckpoint = { key: 'cum15', overs: 15, label: '15o' };
        }

        const scored = candidates.map(m => {
            let score = 0;
            let maxPossible = 0;
            const reasons = [];

            if (venueLow) {
                maxPossible += 35;
                if (String(m.venue || '').trim().toLowerCase().includes(venueLow)) {
                    score += 35;
                    reasons.push('Same Venue');
                }
            }

            const repSig = extractPitchReportSignals(m);
            if (trackLow || condLow) {
                maxPossible += 20;
                if (trackLow && String(m.pitchTrack || '').trim().toLowerCase().includes(trackLow)) {
                    score += 20;
                    reasons.push('Same Pitch Playlist');
                } else if (condLow && condLow !== 'all' && String(m.pitchCondition || '').trim().toLowerCase() === condLow) {
                    score += 18;
                    reasons.push(`Same Condition (${m.pitchCondition})`);
                } else if (repSig && condLow && condLow !== 'all') {
                    const cMatch = (condLow.includes('bat') && repSig.batting)
                        || (condLow.includes('spin') && repSig.spin)
                        || (condLow.includes('pace') && repSig.pace)
                        || (condLow.includes('dew') && repSig.chase);
                    if (cMatch) {
                        score += 14;
                        reasons.push('Pitch Report Signal Match');
                    }
                }
            } else if (repSig) {
                maxPossible += 10;
                score += 6;
                reasons.push('Pitch Report Profiled');
            }

            if (tALow || tBLow) {
                maxPossible += 25;
                const mt1 = String(m.team1 || '').trim().toLowerCase();
                const mt2 = String(m.team2 || '').trim().toLowerCase();
                const hasA = tALow && (mt1 === tALow || mt2 === tALow);
                const hasB = tBLow && (mt1 === tBLow || mt2 === tBLow);
                if (hasA && hasB) {
                    score += 25;
                    reasons.push('Exact H2H Matchup');
                } else if (hasA || hasB) {
                    score += 13;
                    reasons.push(`Involves ${hasA ? context.teamA : context.teamB}`);
                }
            }

            if (liveCheckpoint) {
                const innKey = liveAnalysis.innings === 2 ? 'inn2' : 'inn1';
                const norm = normalizeInningsPhases(m[innKey]);
                let histRunsAtCp = null;
                if (liveCheckpoint.key === 'p1_6') histRunsAtCp = norm.p1_6;
                else if (liveCheckpoint.key === 'cum10' && norm.p1_6 !== null && norm.p7_10 !== null) histRunsAtCp = norm.p1_6 + norm.p7_10;
                else if (liveCheckpoint.key === 'cum15' && norm.p1_6 !== null && norm.middle_7_15 !== null) histRunsAtCp = norm.p1_6 + norm.middle_7_15;

                if (histRunsAtCp !== null) {
                    maxPossible += 30;
                    const scaledLiveRuns = (liveAnalysis.runs / Math.max(1, liveAnalysis.decOvers)) * liveCheckpoint.overs;
                    const diff = Math.abs(histRunsAtCp - scaledLiveRuns);
                    const pts = clamp(30 - diff * 1.1, 0, 30);
                    score += pts;
                    if (pts >= 18) reasons.push(`Similar ${liveCheckpoint.label} score (${histRunsAtCp})`);
                }
            } else if (context.expectedScore) {
                const r1 = toNum(m.inn1?.runs, 0);
                if (r1 > 0) {
                    maxPossible += 20;
                    const diff = Math.abs(r1 - context.expectedScore);
                    const pts = clamp(20 - diff * 0.65, 0, 20);
                    score += pts;
                    if (pts >= 13) reasons.push(`Similar 1st-inns band (${r1})`);
                }
            }

            const similarityPct = maxPossible > 0 ? round0((score / maxPossible) * 100) : 50;
            return {
                match: m,
                similarityPct,
                reasons: reasons.length ? reasons : ['Same Format Baseline'],
                outcome: getMatchOutcome(m)
            };
        });

        const topMatches = scored
            .filter(x => x.similarityPct >= 35)
            .sort((a, b) => b.similarityPct - a.similarityPct)
            .slice(0, 5);

        if (topMatches.length === 0) {
            return { matches: [], summary: null };
        }

        const bat1Wins = topMatches.filter(x => x.outcome === 'bat1st').length;
        const chaseWins = topMatches.filter(x => x.outcome === 'chase').length;
        const avg1st = round0(mean(topMatches.map(x => toNum(x.match.inn1?.runs, 0)).filter(v => v > 0)));
        const avg2nd = round0(mean(topMatches.map(x => toNum(x.match.inn2?.runs, 0)).filter(v => v > 0)));
        const isSmallSim = topMatches.length < 4;

        return {
            matches: topMatches,
            summary: {
                count: topMatches.length,
                bat1Wins,
                chaseWins,
                avg1st,
                avg2nd,
                isLowSample: isSmallSim,
                patternNote: (isSmallSim ? `[Small n=${topMatches.length}] ` : '') + (
                    chaseWins > bat1Wins
                        ? `${chaseWins}/${topMatches.length} similar games won chasing (Avg 1st: ${avg1st ?? '-'}).`
                        : (bat1Wins > chaseWins
                            ? `${bat1Wins}/${topMatches.length} similar games won batting 1st (Avg 1st: ${avg1st ?? '-'}).`
                            : `Even split (${bat1Wins} Bat 1st / ${chaseWins} Chase) across ${topMatches.length} similar games.`)
                )
            }
        };
    }


    // =========================================================================
    // FEATURE 11: PLAYER INTELLIGENCE & LOCAL CRICKET ANALYST CHATBOT
    // =========================================================================
    function oversToDec(ovVal) {
        const raw = toNum(ovVal, 0);
        if (!raw || raw <= 0) return 0;
        const whole = Math.floor(raw);
        const balls = Math.round((raw - whole) * 10);
        if (balls >= 6) return whole + 1;
        return whole + (balls / 6);
    }

    function decToOversStr(dec) {
        const totalBalls = Math.max(0, Math.round(dec * 6));
        return `${Math.floor(totalBalls / 6)}.${totalBalls % 6}`;
    }

    function extractAllPlayerAppearances(allMatches, formatFilter = 'All') {
        const sorted = sortMatchesChronological(
            allMatches.filter(m => !formatFilter || formatFilter === 'All' || m.format === formatFilter)
        );
        const batLogs = [];
        const bowlLogs = [];

        sorted.forEach(m => {
            const venue = String(m.venue || '').trim();
            const league = String(m.leagueName || '').trim();
            const matchNo = m.matchNo || '-';
            const t1 = String(m.team1 || '').trim();
            const t2 = String(m.team2 || '').trim();

            // Inn 1: t1 bats, t2 bowls
            const b1 = Array.isArray(m.inn1?.batters) ? m.inn1.batters : [];
            b1.forEach(b => {
                const nm = String(b?.name || '').trim();
                if (!nm || nm === 'Batter') return;
                batLogs.push({
                    name: nm,
                    nameLow: nm.toLowerCase(),
                    team: t1,
                    opponent: t2,
                    venue,
                    league,
                    matchNo,
                    innings: 1,
                    r: toNum(b.r, 0),
                    b: toNum(b.b, 0),
                    fours: toNum(b.fours, 0),
                    sixes: toNum(b.sixes, 0),
                    notOut: b.status === 'not_out'
                });
            });

            const bw1 = Array.isArray(m.inn1?.bowlers) ? m.inn1.bowlers : [];
            bw1.forEach(bw => {
                const nm = String(bw?.name || '').trim();
                if (!nm || nm === 'Bowler') return;
                bowlLogs.push({
                    name: nm,
                    nameLow: nm.toLowerCase(),
                    bowlType: bw.bowlType === 'spin' ? 'spin' : 'pace',
                    team: t2,
                    opponent: t1,
                    venue,
                    league,
                    matchNo,
                    innings: 1,
                    o: toNum(bw.o, 0),
                    decO: oversToDec(bw.o),
                    m: toNum(bw.m, 0),
                    r: toNum(bw.r, 0),
                    w: toNum(bw.w, 0)
                });
            });

            // Inn 2: t2 bats, t1 bowls
            const b2 = Array.isArray(m.inn2?.batters) ? m.inn2.batters : [];
            b2.forEach(b => {
                const nm = String(b?.name || '').trim();
                if (!nm || nm === 'Batter') return;
                batLogs.push({
                    name: nm,
                    nameLow: nm.toLowerCase(),
                    team: t2,
                    opponent: t1,
                    venue,
                    league,
                    matchNo,
                    innings: 2,
                    r: toNum(b.r, 0),
                    b: toNum(b.b, 0),
                    fours: toNum(b.fours, 0),
                    sixes: toNum(b.sixes, 0),
                    notOut: b.status === 'not_out'
                });
            });

            const bw2 = Array.isArray(m.inn2?.bowlers) ? m.inn2.bowlers : [];
            bw2.forEach(bw => {
                const nm = String(bw?.name || '').trim();
                if (!nm || nm === 'Bowler') return;
                bowlLogs.push({
                    name: nm,
                    nameLow: nm.toLowerCase(),
                    bowlType: bw.bowlType === 'spin' ? 'spin' : 'pace',
                    team: t1,
                    opponent: t2,
                    venue,
                    league,
                    matchNo,
                    innings: 2,
                    o: toNum(bw.o, 0),
                    decO: oversToDec(bw.o),
                    m: toNum(bw.m, 0),
                    r: toNum(bw.r, 0),
                    w: toNum(bw.w, 0)
                });
            });
        });

        return { batLogs, bowlLogs };
    }

    function summarizeBatLogs(logs) {
        if (!logs || logs.length === 0) return null;
        const inns = logs.length;
        const runs = logs.reduce((s, x) => s + x.r, 0);
        const balls = logs.reduce((s, x) => s + x.b, 0);
        const outs = logs.filter(x => !x.notOut).length;
        const thirties = logs.filter(x => x.r >= 30 && x.r < 50).length;
        const fifties = logs.filter(x => x.r >= 50).length;
        const hs = Math.max(...logs.map(x => x.r));
        const avg = outs > 0 ? round1(runs / outs) : round1(runs);
        const sr = balls > 0 ? round1((runs / balls) * 100) : null;
        return { inns, runs, balls, outs, avg, sr, thirties, fifties, hs, recentScores: logs.slice(-5).map(x => `${x.r}${x.notOut ? '*' : ''}`) };
    }

    function summarizeBowlLogs(logs) {
        if (!logs || logs.length === 0) return null;
        const inns = logs.length;
        const decO = logs.reduce((s, x) => s + x.decO, 0);
        const runs = logs.reduce((s, x) => s + x.r, 0);
        const wkts = logs.reduce((s, x) => s + x.w, 0);
        const econ = decO > 0 ? round2(runs / decO) : null;
        const avg = wkts > 0 ? round1(runs / wkts) : null;
        const role = logs[logs.length - 1]?.bowlType === 'spin' ? 'Spinner' : 'Faster';
        return { inns, overs: decToOversStr(decO), runs, wkts, econ, avg, role, recentSpells: logs.slice(-5).map(x => `${x.w}/${x.r}`) };
    }

    function buildPlayerIntelligence(allMatches, context) {
        const fmt = context.format || 'All';
        const { batLogs, bowlLogs } = extractAllPlayerAppearances(allMatches, fmt);
        const venueLow = String(context.venue || '').trim().toLowerCase();
        const tALow = String(context.teamA || '').trim().toLowerCase();
        const tBLow = String(context.teamB || '').trim().toLowerCase();

        // Group by player
        const playerNamesMap = new Map();
        batLogs.forEach(x => { if (!playerNamesMap.has(x.nameLow)) playerNamesMap.set(x.nameLow, x.name); });
        bowlLogs.forEach(x => { if (!playerNamesMap.has(x.nameLow)) playerNamesMap.set(x.nameLow, x.name); });

        const allProfiles = [];
        playerNamesMap.forEach((displayName, nameLow) => {
            const pBat = batLogs.filter(x => x.nameLow === nameLow);
            const pBowl = bowlLogs.filter(x => x.nameLow === nameLow);
            const lastTeam = (pBat[pBat.length - 1]?.team || pBowl[pBowl.length - 1]?.team || '');

            // Filter to Team A or Team B if selected
            const teamLow = lastTeam.toLowerCase();
            const inSelectedMatch = (!tALow && !tBLow) || (tALow && teamLow === tALow) || (tBLow && teamLow === tBLow);

            const recBat = summarizeBatLogs(pBat.slice(-5));
            const recBowl = summarizeBowlLogs(pBowl.slice(-5));
            const venueBat = venueLow ? summarizeBatLogs(pBat.filter(x => x.venue.toLowerCase().includes(venueLow))) : null;
            const venueBowl = venueLow ? summarizeBowlLogs(pBowl.filter(x => x.venue.toLowerCase().includes(venueLow))) : null;

            // Form score calculation
            let formScore = 0;
            let formReasons = [];
            if (recBat && recBat.inns >= 2) {
                const batAvgVal = recBat.avg || 0;
                const srVal = recBat.sr || 120;
                if (batAvgVal >= 32 || (batAvgVal >= 24 && srVal >= 140)) {
                    formScore += 30;
                    formReasons.push(`Last ${recBat.inns} inns: ${recBat.runs}r @ ${batAvgVal} avg (${recBat.sr ?? '-'} SR) [${recBat.recentScores.join(', ')}]`);
                } else if (batAvgVal <= 13 && recBat.inns >= 3) {
                    formScore -= 28;
                    formReasons.push(`Last ${recBat.inns} inns: only ${recBat.runs}r @ ${batAvgVal} avg [${recBat.recentScores.join(', ')}]`);
                }
            }
            if (recBowl && recBowl.inns >= 2) {
                const wPerInn = recBowl.wkts / recBowl.inns;
                const ec = recBowl.econ ?? 8.0;
                if (wPerInn >= 1.5 || (wPerInn >= 1.0 && ec <= 7.2)) {
                    formScore += 30;
                    formReasons.push(`Last ${recBowl.inns} spells (${recBowl.role}): ${recBowl.wkts} wkts @ ${recBowl.econ ?? '-'} econ [${recBowl.recentSpells.join(', ')}]`);
                } else if (recBowl.wkts <= 1 && recBowl.inns >= 3 && ec >= 9.0) {
                    formScore -= 26;
                    formReasons.push(`Last ${recBowl.inns} spells (${recBowl.role}): ${recBowl.wkts} wkt, ${recBowl.econ ?? '-'} econ [${recBowl.recentSpells.join(', ')}]`);
                }
            }

            allProfiles.push({
                name: displayName,
                nameLow,
                team: lastTeam,
                inSelectedMatch,
                totalBat: summarizeBatLogs(pBat),
                totalBowl: summarizeBowlLogs(pBowl),
                recBat,
                recBowl,
                venueBat,
                venueBowl,
                formScore,
                formReasons,
                rawBat: pBat,
                rawBowl: pBowl
            });
        });

        const scopedProfiles = allProfiles.filter(p => p.inSelectedMatch);
        const hotPlayers = scopedProfiles
            .filter(p => p.formScore >= 25)
            .sort((a, b) => b.formScore - a.formScore)
            .slice(0, 5);
        const coldPlayers = scopedProfiles
            .filter(p => p.formScore <= -22)
            .sort((a, b) => a.formScore - b.formScore)
            .slice(0, 5);

        const venueTopBatters = venueLow
            ? scopedProfiles.filter(p => p.venueBat && p.venueBat.inns >= 1).sort((a, b) => b.venueBat.runs - a.venueBat.runs).slice(0, 4)
            : [];
        const venueTopBowlers = venueLow
            ? scopedProfiles.filter(p => p.venueBowl && p.venueBowl.inns >= 1).sort((a, b) => b.venueBowl.wkts - a.venueBowl.wkts || (a.venueBowl.econ ?? 99) - (b.venueBowl.econ ?? 99)).slice(0, 4)
            : [];

        return {
            totalPlayersTracked: allProfiles.length,
            allProfiles,
            hotPlayers,
            coldPlayers,
            venueTopBatters,
            venueTopBowlers
        };
    }

    function answerCricketQuery(rawQuery, analysis, allMatches, context) {
        const q = String(rawQuery || '').trim();
        const qLow = q.toLowerCase();
        const pIntel = analysis.playerIntel || buildPlayerIntelligence(allMatches, context);
        const venueName = context.venue || 'Current Filter Ground';
        const teamA = context.teamA || '';
        const teamB = context.teamB || '';

        if (!q) {
            return {
                title: 'AI Cricket Analyst Ready',
                bullets: [
                    'Ask about any player venue record, form (hot/cold), player vs team, ground bowler help (Faster vs Spinner), or match prediction.'
                ]
            };
        }

        // 1. Check if query mentions a specific tracked player
        const matchedPlayer = pIntel.allProfiles.find(p => p.nameLow.length >= 3 && qLow.includes(p.nameLow))
            || pIntel.allProfiles.find(p => {
                const parts = p.nameLow.split(/\s+/).filter(w => w.length >= 4);
                return parts.some(part => qLow.includes(part));
            });

        // Check if query mentions an opponent team
        const allTeamNames = [...new Set(allMatches.flatMap(m => [m.team1, m.team2]).filter(t => t && t !== '-' && t !== 'Team 1' && t !== 'Team 2'))];
        const mentionedTeams = allTeamNames.filter(tm => qLow.includes(tm.toLowerCase()));

        // CASE A: Specific Player Query (Venue + vs Team + Form)
        if (matchedPlayer) {
            const bullets = [];
            bullets.push(`Team: ${matchedPlayer.team || 'N/A'} • Tracked Batting Inns: ${matchedPlayer.totalBat?.inns || 0}, Bowling Spells: ${matchedPlayer.totalBowl?.inns || 0}.`);

            if (matchedPlayer.totalBat) {
                const tb = matchedPlayer.totalBat;
                bullets.push(`Overall Batting: ${tb.runs} runs (${tb.inns} inns, Avg ${tb.avg}, SR ${tb.sr ?? '-'}, HS ${tb.hs}, 30s/50s: ${tb.thirties}/${tb.fifties}).`);
            }
            if (matchedPlayer.totalBowl) {
                const tw = matchedPlayer.totalBowl;
                bullets.push(`Overall Bowling (${tw.role}): ${tw.wkts} wkts in ${tw.inns} spells (${tw.overs} ov, Econ ${tw.econ ?? '-'}).`);
            }

            if (context.venue) {
                if (matchedPlayer.venueBat || matchedPlayer.venueBowl) {
                    if (matchedPlayer.venueBat) {
                        const vb = matchedPlayer.venueBat;
                        bullets.push(`At ${context.venue} (Bat, n=${vb.inns}): ${vb.runs} runs, Avg ${vb.avg}, SR ${vb.sr ?? '-'}, HS ${vb.hs}.`);
                    }
                    if (matchedPlayer.venueBowl) {
                        const vw = matchedPlayer.venueBowl;
                        bullets.push(`At ${context.venue} (Bowl, n=${vw.inns}): ${vw.wkts} wkts (${vw.overs} ov, Econ ${vw.econ ?? '-'}).`);
                    }
                } else {
                    bullets.push(`At ${context.venue}: No recorded player scorecard innings for ${matchedPlayer.name} yet.`);
                }
            }

            // Player vs mentioned team or Team A / Team B
            const targetOpp = mentionedTeams.find(tm => tm.toLowerCase() !== matchedPlayer.team.toLowerCase())
                || (teamA && teamA.toLowerCase() !== matchedPlayer.team.toLowerCase() ? teamA : null)
                || (teamB && teamB.toLowerCase() !== matchedPlayer.team.toLowerCase() ? teamB : null);

            if (targetOpp) {
                const oppLow = targetOpp.toLowerCase();
                const vsBat = summarizeBatLogs(matchedPlayer.rawBat.filter(x => x.opponent.toLowerCase() === oppLow));
                const vsBowl = summarizeBowlLogs(matchedPlayer.rawBowl.filter(x => x.opponent.toLowerCase() === oppLow));
                if (vsBat || vsBowl) {
                    if (vsBat) bullets.push(`Vs ${targetOpp} (Bat, n=${vsBat.inns}): ${vsBat.runs} runs, Avg ${vsBat.avg}, SR ${vsBat.sr ?? '-'}, HS ${vsBat.hs}.`);
                    if (vsBowl) bullets.push(`Vs ${targetOpp} (Bowl, n=${vsBowl.inns}): ${vsBowl.wkts} wkts (${vsBowl.overs} ov, Econ ${vsBowl.econ ?? '-'}).`);
                } else {
                    bullets.push(`Vs ${targetOpp}: No saved scorecard innings against ${targetOpp} yet.`);
                }
            }

            if (matchedPlayer.recBat) {
                bullets.push(`Recent Bat Form (Last ${matchedPlayer.recBat.inns}): [${matchedPlayer.recBat.recentScores.join(', ')}] — Avg ${matchedPlayer.recBat.avg}, SR ${matchedPlayer.recBat.sr ?? '-'}.`);
            }
            if (matchedPlayer.recBowl) {
                bullets.push(`Recent Bowl Form (Last ${matchedPlayer.recBowl.inns}): [${matchedPlayer.recBowl.recentSpells.join(', ')}] — ${matchedPlayer.recBowl.wkts} wkts @ ${matchedPlayer.recBowl.econ ?? '-'} econ.`);
            }

            return {
                title: `Player Report: ${matchedPlayer.name}`,
                bullets
            };
        }

        // CASE B: Ground Bowler Help (Faster vs Spinner)
        if (qLow.includes('bowler') || qLow.includes('faster') || qLow.includes('spinner') || qLow.includes('pace') || qLow.includes('spin') || qLow.includes('help') || qLow.includes('wickets')) {
            const p = analysis.pitch;
            const bullets = [];
            bullets.push(`Sample (${p.sampleSize} matches, ${p.bowlerSampleSize} with bowler splits): ${p.bowlingBiasLabel}.`);
            if (p.pacePct !== null) {
                bullets.push(`Total Wickets Split: Faster ${p.paceWktsTotal} wkts (${p.pacePct}%) vs Spinner ${p.spinWktsTotal} wkts (${p.spinPct}%).`);
                bullets.push(`1st Inns Avg: ${p.paceInn1Avg} Faster / ${p.spinInn1Avg} Spinner • 2nd Inns Avg: ${p.paceInn2Avg} Faster / ${p.spinInn2Avg} Spinner.`);
            }
            if (p.freshVsUsed?.available) {
                bullets.push(`Strip Degradation: ${p.freshVsUsed.label} (${p.freshVsUsed.details}).`);
            }
            if (pIntel.venueTopBowlers.length > 0) {
                const topStr = pIntel.venueTopBowlers.map(b => `${b.name} (${b.venueBowl.role}: ${b.venueBowl.wkts}w @ ${b.venueBowl.econ ?? '-'} econ)`).join(' • ');
                bullets.push(`Top Logged Bowlers at ${venueName}: ${topStr}.`);
            } else {
                bullets.push(`Tip: Add CREX bowler scorecards on matches at ${venueName} to see individual top Faster/Spinner leaders here.`);
            }
            return {
                title: `Bowler Help Report — ${venueName}`,
                bullets
            };
        }

        // CASE C: Player Form (In-Form vs Out-of-Form)
        if (qLow.includes('form') || qLow.includes('hot') || qLow.includes('cold') || qLow.includes('player')) {
            const bullets = [];
            if (pIntel.totalPlayersTracked === 0) {
                bullets.push('Abhi tak kisi match mein CREX Player Scorecard save nahi hua hai. Match card par "🏏 Players" button se batters/bowlers add karein.');
                return { title: 'Player Form & Stats', bullets };
            }
            if (pIntel.hotPlayers.length > 0) {
                pIntel.hotPlayers.forEach(p => {
                    bullets.push(`🔥 IN-FORM: ${p.name} (${p.team || '-'}) — ${p.formReasons.join(' | ')}`);
                });
            } else {
                bullets.push('In-Form Leaders: Need ≥2 logged innings per player in selected teams to rank hot form.');
            }
            if (pIntel.coldPlayers.length > 0) {
                pIntel.coldPlayers.forEach(p => {
                    bullets.push(`❄️ OUT OF FORM: ${p.name} (${p.team || '-'}) — ${p.formReasons.join(' | ')}`);
                });
            } else {
                bullets.push('Out-of-Form Watch: No player with ≥3 low-output innings flagged in current selection.');
            }
            if (pIntel.venueTopBatters.length > 0) {
                bullets.push(`📍 Top Batters at ${venueName}: ` + pIntel.venueTopBatters.map(b => `${b.name} (${b.venueBat.runs}r, Avg ${b.venueBat.avg})`).join(' • '));
            }
            return {
                title: `Player Form Report (${teamA && teamB ? `${teamA} vs ${teamB}` : 'Tracked Players'})`,
                bullets
            };
        }

        // CASE D: Player Battle / Team H2H / Matchup
        if (qLow.includes('battle') || qLow.includes('h2h') || qLow.includes('head') || qLow.includes('matchup') || qLow.includes('vs')) {
            const tc = analysis.teams;
            const bullets = [];
            if (tc && tc.available) {
                bullets.push(`H2H Record (n=${tc.h2h.total}): ${tc.teamA.name} ${tc.h2h.teamAWins} – ${tc.h2h.teamBWins} ${tc.teamB.name}${tc.h2h.ties ? ` (${tc.h2h.ties} Tied)` : ''}.`);
                bullets.push(`Batting Avg & RPO: ${tc.teamA.name} ${tc.teamA.avgBat ?? '-'} (${tc.teamA.avgBatRPO ?? '-'} RPO) vs ${tc.teamB.name} ${tc.teamB.avgBat ?? '-'} (${tc.teamB.avgBatRPO ?? '-'} RPO).`);
                bullets.push(`Bowling Wkts/Match: ${tc.teamA.name} (${tc.teamA.paceSpin.bowlPacePerMatch} Faster / ${tc.teamA.paceSpin.bowlSpinPerMatch} Spinner) vs ${tc.teamB.name} (${tc.teamB.paceSpin.bowlPacePerMatch} Faster / ${tc.teamB.paceSpin.bowlSpinPerMatch} Spinner).`);
                if (tc.advantages.length > 0) {
                    tc.advantages.forEach(a => bullets.push(`Edge: ${a}`));
                }
            } else {
                bullets.push('Select Team A and Team B in the Match Setup bar above to view full H2H & style matchups.');
            }
            bullets.push('Note: PitchStats Pro stores innings-level player scorecards (not ball-by-ball dismissals), so matchups compare player venue/team stats & Faster vs Spinner bowling styles.');
            return {
                title: 'Team H2H & Style Matchups',
                bullets
            };
        }

        // CASE E: Default / Full Match Prediction, Par Score & Chase Summary
        const v = analysis.venue;
        const sp = analysis.scorePrediction;
        const wp = analysis.winProbability;
        const bullets = [];
        if (v.sampleSize > 0) {
            bullets.push(`Ground Baseline (${v.sampleSize}m, ${v.totalInningsCount} inns): 1st Inns Avg ${v.avg1st ?? '-'} (${v.avg1stRPO ?? '-'} RPO) • 2nd Inns Avg ${v.avg2nd ?? '-'} • Par Score: ${v.parScore ?? '-'}.`);
            if (v.decidedCount > 0) {
                bullets.push(`Toss / Innings Bias: Bat 1st won ${v.bat1stWinPct}% (${v.bat1stWins}W) vs Chase ${v.chaseWinPct}% (${v.chaseWins}W).`);
            }
        }
        if (sp?.available) {
            bullets.push(`1st-Inns Projection: ${sp.expected1st} runs (${sp.expectedRPO} RPO) • Range ${sp.range.low}–${sp.range.high} (${sp.vsParLabel}).`);
        }
        if (wp?.available) {
            bullets.push(`Win Probability: ${wp.labelA} ${wp.probA}% vs ${wp.labelB} ${wp.probB}% (${wp.confidence.reliability}).`);
        }
        if (analysis.liveTrading?.enabled) {
            const lt = analysis.liveTrading;
            bullets.push(`LIVE Desk (${lt.runs}/${lt.wkts} in ${lt.overs} ov): Projected ${lt.projectedScore} • Live Bat Win ${lt.liveWinProb.battingTeam}% • ${lt.momentum.label}.`);
        }
        if (pIntel.hotPlayers.length > 0) {
            bullets.push(`Key In-Form Players: ${pIntel.hotPlayers.slice(0, 3).map(p => p.name).join(', ')}.`);
        }
        const cs = analysis.contextSplits;
        if (cs?.day?.count > 0 && cs?.night?.count > 0) {
            bullets.push(`Day vs Night: Day 1st Avg ${cs.day.avg1st ?? '-'} (Chase ${cs.day.chaseWinPct ?? '-'}%, n=${cs.day.count}) vs Night 1st Avg ${cs.night.avg1st ?? '-'} (Chase ${cs.night.chaseWinPct ?? '-'}%, n=${cs.night.count}).`);
        }
        if (cs?.chaseBands?.length > 0) {
            const bandTxt = cs.chaseBands.map(b => `${b.label}: ${b.chased}/${b.total} chased (${b.chasePct}%)`).join(' • ');
            bullets.push(`Target Chase Bands: ${bandTxt}.`);
        }
        if (cs?.wicketPressure?.dropRuns !== null) {
            bullets.push(`Powerplay Wicket Impact (2+ wkts vs 0–1 wkt): Avg 1st total shifts by -${cs.wicketPressure.dropRuns} runs (${cs.wicketPressure.highEarlyWktAvg} vs ${cs.wicketPressure.lowEarlyWktAvg}).`);
        }
        return {
            title: 'AI Match Prediction & Ground Brief',
            bullets: bullets.length ? bullets : ['No matching scorecards found in current filter.']
        };
    }



    function extractPitchReportSignals(m) {
        const txt = String(m?.pitchReport || '').trim().toLowerCase();
        if (!txt) return null;
        return {
            hasReport: true,
            batting: /(flat|batting|good for bat|true surface|high.?scor|run.?fest)/.test(txt),
            bowling: /(bowler|seaming|seam|tricky|two.?paced|sticky|low.?scor|tough to bat)/.test(txt),
            spin: /(spin|spinner|turn|turning|grip|gripping|dry|slow)/.test(txt),
            pace: /(pace|pacer|seam|seamer|bounce|bouncy|carry|fast)/.test(txt),
            chase: /(dew|chase|chasing|second innings|bat second|evening)/.test(txt)
        };
    }

    // =========================================================================
    // FEATURE 12: DAY/NIGHT SPLIT, CHASE TARGET BANDS & WICKET PRESSURE
    // =========================================================================
    function analyzeDayNightAndChaseBands(matches) {
        const dayMatches = matches.filter(m => (m.timeOfDay === 'Day' ? 'Day' : 'Night') === 'Day');
        const nightMatches = matches.filter(m => (m.timeOfDay === 'Day' ? 'Day' : 'Night') !== 'Day');

        const summarizeSplit = (arr) => {
            if (!arr || arr.length === 0) return { count: 0, avg1st: null, avg2nd: null, chaseWinPct: null };
            const r1 = arr.map(m => toNum(m.inn1?.runs, 0)).filter(x => x > 0);
            const r2 = arr.map(m => toNum(m.inn2?.runs, 0)).filter(x => x > 0);
            let chaseW = 0, dec = 0;
            arr.forEach(m => {
                const out = getMatchOutcome(m);
                if (out === 'bat1st' || out === 'chase') {
                    dec++;
                    if (out === 'chase') chaseW++;
                }
            });
            return {
                count: arr.length,
                avg1st: round1(mean(r1)),
                avg2nd: round1(mean(r2)),
                chaseWinPct: dec > 0 ? round1((chaseW / dec) * 100) : null
            };
        };

        const bands = [
            { label: '<150', min: 1, max: 149, chased: 0, defended: 0 },
            { label: '150–169', min: 150, max: 169, chased: 0, defended: 0 },
            { label: '170–189', min: 170, max: 189, chased: 0, defended: 0 },
            { label: '190+', min: 190, max: 9999, chased: 0, defended: 0 }
        ];

        matches.forEach(m => {
            const target = toNum(m.inn1?.runs, 0);
            const out = getMatchOutcome(m);
            if (target <= 0 || (out !== 'chase' && out !== 'bat1st')) return;
            const b = bands.find(x => target >= x.min && target <= x.max);
            if (!b) return;
            if (out === 'chase') b.chased++;
            else b.defended++;
        });

        const chaseBands = bands
            .map(b => {
                const tot = b.chased + b.defended;
                return {
                    ...b,
                    total: tot,
                    chasePct: tot > 0 ? round0((b.chased / tot) * 100) : null
                };
            })
            .filter(b => b.total > 0);

        const earlyWktHigh = [], earlyWktLow = [];
        matches.forEach(m => {
            const r1 = toNum(m.inn1?.runs, 0);
            if (r1 <= 0) return;
            const norm = normalizeInningsPhases(m.inn1);
            const ppW = toNum(norm.w1_6, null);
            if (ppW === null) return;
            if (ppW >= 2) earlyWktHigh.push(r1);
            else earlyWktLow.push(r1);
        });

        const wicketPressure = {
            highEarlyWktAvg: round1(mean(earlyWktHigh)),
            highEarlyWktCount: earlyWktHigh.length,
            lowEarlyWktAvg: round1(mean(earlyWktLow)),
            lowEarlyWktCount: earlyWktLow.length,
            dropRuns: (earlyWktHigh.length > 0 && earlyWktLow.length > 0)
                ? round1(mean(earlyWktLow) - mean(earlyWktHigh))
                : null
        };

        return {
            day: summarizeSplit(dayMatches),
            night: summarizeSplit(nightMatches),
            chaseBands,
            wicketPressure
        };
    }

    // =========================================================================
    // FEATURE 1: AI MATCH INTELLIGENCE (MASTER ORCHESTRATOR)
    // =========================================================================
    function runFullAnalysis({ allMatches = [], scopedMatches = [], context = {}, liveInput = { enabled: false } }) {
        const format = context.format || 'All';
        const effectiveFormat = format === 'All' ? 'T20' : format;
        const baselineMatches = format === 'All'
            ? allMatches
            : allMatches.filter(m => m.format === format);

        const activeSlice = scopedMatches.length > 0 ? scopedMatches : baselineMatches;

        const venue = analyzeVenue(activeSlice);
        const pitch = analyzePitch(activeSlice, baselineMatches);
        const phases = analyzePhases(activeSlice, baselineMatches, effectiveFormat);
        const teams = compareTeams(context.teamA, context.teamB, allMatches, format, pitch);
        const scorePrediction = predictScore(activeSlice, venue, phases, teams, context.tossMode || 'neutral');
        const winProbability = calculateWinProbability(venue, pitch, teams, context.tossMode || 'neutral');
        const liveTrading = analyzeLiveAndTrading(liveInput, venue, phases, scorePrediction, winProbability, effectiveFormat);
        const similarity = findSimilarMatches(allMatches, {
            ...context,
            expectedScore: scorePrediction?.expected1st
        }, liveTrading);
        const playerIntel = buildPlayerIntelligence(allMatches, context);
        const contextSplits = analyzeDayNightAndChaseBands(activeSlice);

        const insights = [];
        if (venue.sampleSize === 0) {
            insights.push({
                type: 'WARNING',
                text: 'No historical matches in current filter. Broaden filters or log match scorecards.'
            });
        } else {
            const sampleTag = `n=${venue.sampleSize} match${venue.sampleSize === 1 ? '' : 'es'}, ${venue.totalInningsCount} inns`;
            if (venue.avg1st !== null) {
                const rpoTxt = venue.avg1stRPO ? ` (${venue.avg1stRPO} RPO)` : '';
                insights.push({
                    type: 'ACTUAL',
                    text: `Observed (${sampleTag}): 1st inns avg ${venue.avg1st}${rpoTxt}, 2nd inns avg ${venue.avg2nd ?? 'N/A'}. ${venue.decidedCount > 0 ? `Chase won ${venue.chaseWins}/${venue.decidedCount} (${venue.chaseWinPct}%).` : ''}`
                });
            }

            // RPO-based fastest/slowest phase summary (never raw runs!)
            const fp = phases.inn1.fastestPhase || phases.inn2.fastestPhase;
            const sp = phases.inn1.slowestPhase || phases.inn2.slowestPhase;
            if (fp) {
                const slowPart = sp ? ` • Slowest rate: ${sp.name} (${sp.rpo} RPO, n=${sp.sampleSize})` : '';
                insights.push({
                    type: 'ACTUAL',
                    text: `Run-Rate Comparison: Fastest scoring rate in ${fp.name} at ${fp.rpo} RPO (${fp.avgRuns} avg in ${fp.overs} ov, n=${fp.sampleSize})${slowPart}.`
                });
            }

            if (pitch.pacePct !== null) {
                insights.push({
                    type: 'ACTUAL',
                    text: `Bowling Wickets (${pitch.bowlerSampleSize}m): ${pitch.bowlingBiasLabel} • ${pitch.inningsAdvantage.label}.`
                });
            }

            if (scorePrediction.available) {
                const confPrefix = scorePrediction.confidence.isLowSample ? `[Low Sample n=${scorePrediction.sampleSize}] ` : `[n=${scorePrediction.sampleSize}] `;
                insights.push({
                    type: 'PROJECTION',
                    text: `${confPrefix}Projected 1st Inns: ${scorePrediction.expected1st} (${scorePrediction.expectedRPO} RPO) • Range ${scorePrediction.range.low}–${scorePrediction.range.high} • ${scorePrediction.vsParLabel}.`
                });
            }

            if (winProbability.available) {
                const fav = winProbability.probA >= winProbability.probB ? winProbability.labelA : winProbability.labelB;
                const favPct = Math.max(winProbability.probA, winProbability.probB);
                insights.push({
                    type: 'PROJECTION',
                    text: `Model Lean (n=${winProbability.sampleSize}): ${fav} ${favPct}% — ${winProbability.confidence.reliability} (${winProbability.confidence.score}%).`
                });
            }

            if (liveTrading.enabled) {
                insights.push({
                    type: 'PROJECTION',
                    text: `LIVE (${liveTrading.runs}/${liveTrading.wkts} in ${liveTrading.overs} ov, CRR ${liveTrading.crr} [${liveTrading.crrClassification}]): Projected ${liveTrading.projectedScore} • ${liveTrading.momentum.label} • ${liveTrading.wicketRisk.label}.`
                });
            }

            if (phases.legacyConvertedCount > 0) {
                insights.push({
                    type: 'ACTUAL',
                    text: `Normalized ${phases.legacyConvertedCount} legacy cumulative innings record(s) into pure phase runs.`
                });
            }
        }

        return {
            generatedAt: new Date().toISOString(),
            sampleSize: activeSlice.length,
            totalDatabaseSize: allMatches.length,
            usingFallbackBaseline: scopedMatches.length === 0 && baselineMatches.length > 0,
            overallConfidence: venue.confidence,
            insights,
            venue,
            pitch,
            phases,
            scorePrediction,
            teams,
            winProbability,
            liveTrading,
            similarity,
            playerIntel,
            contextSplits
        };
    }

    return {
        runFullAnalysis,
        answerCricketQuery,
        buildPlayerIntelligence,
        normalizeInningsPhases,
        parseOversNotation,
        cricketOversToDecimal,
        classifyRunRate,
        classifyScoreVsPar,
        parseMarketOddsToDecimal,
        computeConfidence
    };
})();
