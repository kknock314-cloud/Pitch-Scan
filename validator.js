/**
 * PitchStats Scanner — Multi-Layer Accuracy & Confidence Validation Engine
 *
 * Implements all 10 validation layers:
 *  1. OCR Confidence
 *  2. Player-Name Recognition Confidence
 *  3. Table Classification Confidence
 *  4. Column Alignment & Numeric Sanity Validation
 *  5. Batting-Order Validation
 *  6. Bowling-Order & Exact Overs Arithmetic Validation
 *  7. Duplicate Detection (same innings + role forbidden; dual-role batter+bowler permitted)
 *  8. Innings Identification Validation
 *  9. Team Identification Validation
 * 10. Cricket Score, Extras, Strike Rate & Economy Reconciliation
 *
 * CRITICAL RULE: Never silently modifies extracted values to force math to match.
 * Assigns HIGH / MEDIUM / LOW tier strictly from configurable thresholds + validation checks.
 */

import { computeStrikeRate, computeEconomy, parseCricketOvers, normalizePlayerKey } from './cricket-parser.js';
import { DEFAULT_CONFIG } from './config.js';

function round3(n) {
    return Math.round(n * 1000) / 1000;
}

function scoreNameQuality(name) {
    const clean = String(name || '').trim();
    if (!clean || clean.length < 2) return 0;
    if (/[^A-Za-z .'-]/.test(clean)) return 0.35;
    if (/^(batter|bowler|extras|total|unknown|player)$/i.test(clean)) return 0.2;
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && clean.length >= 5) return 0.98;
    if (clean.length >= 4) return 0.88;
    return 0.72;
}

export function validateExtraction(parsed, customThresholds = {}) {
    const th = { ...DEFAULT_CONFIG.thresholds, ...(customThresholds || {}) };

    const errors = [];   // Hard failures -> forces LOW confidence (blocks auto-sync)
    const warnings = []; // Soft issues -> caps at MEDIUM confidence (holds for review)
    const checks = [];   // Detailed per-layer checklist for UI & test reporting

    const batters = Array.isArray(parsed?.batters) ? parsed.batters : [];
    const bowlers = Array.isArray(parsed?.bowlers) ? parsed.bowlers : [];
    const meta = parsed?.metadata || {};
    const total = parsed?.totalScore || null;
    const extras = parsed?.extras || { total: 0, breakdown: {} };

    // Reset per-row fieldFlags without mutating stats
    batters.forEach((b) => { b.fieldFlags = []; });
    bowlers.forEach((bw) => { bw.fieldFlags = []; });

    const totalPlayers = batters.length + bowlers.length;
    if (totalPlayers === 0) {
        errors.push({ layer: 'extraction', code: 'NO_PLAYERS', message: 'No batters or bowlers could be extracted from screenshot(s).' });
    }

    // -------------------------------------------------------------------------
    // LAYER 1: OCR Confidence
    // -------------------------------------------------------------------------
    const rowConfs = [
        ...batters.map((b) => Number(b.ocrConfidence ?? 0)),
        ...bowlers.map((bw) => Number(bw.ocrConfidence ?? 0))
    ];
    const avgOcrConf = rowConfs.length > 0
        ? rowConfs.reduce((a, b) => a + b, 0) / rowConfs.length
        : Number(parsed?.diagnostics?.ocrOverallConfidence ?? 0);
    const minRowConf = rowConfs.length > 0 ? Math.min(...rowConfs) : 0;

    let ocrLayerStatus = 'pass';
    if (avgOcrConf < th.mediumConfidenceMin) {
        ocrLayerStatus = 'fail';
        errors.push({ layer: 'ocr_confidence', code: 'LOW_OCR_CONF', message: `Overall OCR confidence ${(avgOcrConf * 100).toFixed(1)}% is below ${(th.mediumConfidenceMin * 100).toFixed(0)}%.` });
    } else if (minRowConf < th.minRowConfidenceForHigh) {
        ocrLayerStatus = 'warn';
        warnings.push({ layer: 'ocr_confidence', code: 'WEAK_ROW_OCR', message: `Lowest player row OCR confidence is ${(minRowConf * 100).toFixed(1)}% (below ${(th.minRowConfidenceForHigh * 100).toFixed(0)}%).` });
    }
    checks.push({ layer: '1. OCR Confidence', status: ocrLayerStatus, score: round3(avgOcrConf), detail: `Avg ${(avgOcrConf * 100).toFixed(1)}%, Min row ${(minRowConf * 100).toFixed(1)}%` });

    // -------------------------------------------------------------------------
    // LAYER 2: Player-Name Recognition Confidence
    // -------------------------------------------------------------------------
    const nameScores = [];
    let weakNames = 0;
    for (const b of batters) {
        const nq = scoreNameQuality(b.playerName);
        const combined = Math.min(nq, Number(b.nameConfidence ?? nq));
        nameScores.push(combined);
        if (combined < th.minPlayerNameConfidence) {
            weakNames++;
            b.fieldFlags.push({ field: 'playerName', severity: 'warn', reason: `Uncertain name (${Math.round(combined * 100)}%)` });
        }
    }
    for (const bw of bowlers) {
        const nq = scoreNameQuality(bw.playerName);
        const combined = Math.min(nq, Number(bw.nameConfidence ?? nq));
        nameScores.push(combined);
        if (combined < th.minPlayerNameConfidence) {
            weakNames++;
            bw.fieldFlags.push({ field: 'playerName', severity: 'warn', reason: `Uncertain name (${Math.round(combined * 100)}%)` });
        }
    }
    const avgNameConf = nameScores.length ? nameScores.reduce((a, b) => a + b, 0) / nameScores.length : 0;
    let nameLayerStatus = 'pass';
    if (avgNameConf < 0.65) {
        nameLayerStatus = 'fail';
        errors.push({ layer: 'player_names', code: 'POOR_NAME_RECOGNITION', message: 'Player names have low recognition confidence.' });
    } else if (weakNames > 0) {
        nameLayerStatus = 'warn';
        warnings.push({ layer: 'player_names', code: 'UNCERTAIN_NAMES', message: `${weakNames} player name(s) flagged for review.` });
    }
    checks.push({ layer: '2. Player Name Recognition', status: nameLayerStatus, score: round3(avgNameConf), detail: `${weakNames} flagged of ${nameScores.length}` });

    // -------------------------------------------------------------------------
    // LAYER 3: Table Classification Confidence
    // -------------------------------------------------------------------------
    const tableConf = Number(parsed?.diagnostics?.tableClassificationConfidence ?? 0);
    let tableLayerStatus = 'pass';
    if (tableConf < th.minTableClassificationConfidence) {
        tableLayerStatus = totalPlayers > 0 && tableConf >= 0.65 ? 'warn' : 'fail';
        const item = { layer: 'table_classification', code: 'TABLE_CLASS_UNCERTAIN', message: `Table classification confidence ${(tableConf * 100).toFixed(1)}% (headers: bat=${!!parsed?.diagnostics?.sawBattingHeader}, bowl=${!!parsed?.diagnostics?.sawBowlingHeader}).` };
        if (tableLayerStatus === 'fail') errors.push(item);
        else warnings.push(item);
    }
    checks.push({ layer: '3. Table Classification', status: tableLayerStatus, score: round3(tableConf), detail: `Bat header: ${parsed?.diagnostics?.sawBattingHeader ? 'Yes' : 'No'}, Bowl header: ${parsed?.diagnostics?.sawBowlingHeader ? 'Yes' : 'No'}` });

    // -------------------------------------------------------------------------
    // LAYER 4: Column Alignment & Stat Math Per Row (SR, Boundaries, Economy)
    // -------------------------------------------------------------------------
    let colErrors = 0;
    let colWarnings = 0;

    for (const b of batters) {
        // Boundary runs cannot exceed total runs
        const boundaryRuns = (Number(b.fours) || 0) * 4 + (Number(b.sixes) || 0) * 6;
        if (boundaryRuns > (Number(b.runs) || 0)) {
            colErrors++;
            b.fieldFlags.push({ field: 'runs', severity: 'error', reason: `4s/6s (${boundaryRuns}r) exceed runs (${b.runs})` });
            errors.push({ layer: 'column_alignment', code: 'BOUNDARY_EXCEEDS_RUNS', message: `${b.playerName}: boundary runs (${boundaryRuns}) > total runs (${b.runs}).` });
        }
        // Strike rate verification (do NOT alter extracted SR!)
        const expectedSr = computeStrikeRate(b.runs, b.balls);
        if (b.strikeRate !== null && b.strikeRate !== undefined && expectedSr !== null) {
            const srDiff = Math.abs(Number(b.strikeRate) - expectedSr);
            if (srDiff > th.strikeRateTolerance) {
                colErrors++;
                b.fieldFlags.push({ field: 'strikeRate', severity: 'error', reason: `Extracted SR ${b.strikeRate} != calc ${expectedSr.toFixed(2)}` });
                errors.push({ layer: 'column_alignment', code: 'STRIKE_RATE_MISMATCH', message: `${b.playerName}: SR ${b.strikeRate} does not match ${b.runs} off ${b.balls} (${expectedSr.toFixed(2)}).` });
            }
        } else if (b.balls === 0 && b.runs > 0) {
            // Rare legal case (e.g., wide/no-ball doesn't count as ball? Actually runs off bat require >=1 ball on no-ball; flag as warning)
            colWarnings++;
            b.fieldFlags.push({ field: 'balls', severity: 'warn', reason: 'Runs > 0 with 0 balls faced' });
            warnings.push({ layer: 'column_alignment', code: 'ZERO_BALL_RUNS', message: `${b.playerName}: ${b.runs} runs with 0 balls faced — verify.` });
        }
    }

    for (const bw of bowlers) {
        const ov = parseCricketOvers(bw.oversRaw ?? bw.overs);
        if (!ov.valid) {
            colErrors++;
            bw.fieldFlags.push({ field: 'overs', severity: 'error', reason: `Invalid cricket overs "${bw.oversRaw ?? bw.overs}" (${ov.reason})` });
            errors.push({ layer: 'column_alignment', code: 'INVALID_OVERS', message: `${bw.playerName}: invalid overs "${bw.oversRaw ?? bw.overs}" (balls must be .0–.5).` });
        }
        if (ov.valid && bw.maidens > ov.completedOvers) {
            colErrors++;
            bw.fieldFlags.push({ field: 'maidens', severity: 'error', reason: `Maidens (${bw.maidens}) > completed overs (${ov.completedOvers})` });
            errors.push({ layer: 'column_alignment', code: 'MAIDENS_EXCEED_OVERS', message: `${bw.playerName}: maidens (${bw.maidens}) exceed completed overs (${ov.completedOvers}).` });
        }
        const expectedEcon = ov.valid ? computeEconomy(bw.runsConceded, ov.display) : null;
        if (bw.economy !== null && bw.economy !== undefined && expectedEcon !== null) {
            const econDiff = Math.abs(Number(bw.economy) - expectedEcon);
            if (econDiff > th.economyTolerance) {
                colErrors++;
                bw.fieldFlags.push({ field: 'economy', severity: 'error', reason: `Extracted Econ ${bw.economy} != calc ${expectedEcon.toFixed(2)}` });
                errors.push({ layer: 'column_alignment', code: 'ECONOMY_MISMATCH', message: `${bw.playerName}: economy ${bw.economy} does not match ${bw.runsConceded} in ${ov.display} ov (${expectedEcon.toFixed(2)}).` });
            }
        }
    }

    const colScore = totalPlayers > 0 ? Math.max(0, 1 - (colErrors * 0.25 + colWarnings * 0.08)) : 0;
    checks.push({
        layer: '4. Column Alignment & Row Math',
        status: colErrors > 0 ? 'fail' : (colWarnings > 0 ? 'warn' : 'pass'),
        score: round3(colScore),
        detail: `${colErrors} math/column error(s), ${colWarnings} warning(s)`
    });

    // -------------------------------------------------------------------------
    // LAYER 5: Batting-Order Validation
    // -------------------------------------------------------------------------
    let batOrderStatus = 'pass';
    if (batters.length > 11) {
        batOrderStatus = 'fail';
        errors.push({ layer: 'batting_order', code: 'TOO_MANY_BATTERS', message: `Extracted ${batters.length} batters (maximum 11 per innings).` });
    }
    const notOutCount = batters.filter((b) => b.isNotOut && b.dismissalMode !== 'retired_hurt').length;
    if (notOutCount > 2) {
        batOrderStatus = 'fail';
        errors.push({ layer: 'batting_order', code: 'TOO_MANY_NOT_OUT', message: `${notOutCount} not-out batters detected (maximum 2).` });
    }
    const batPosValid = batters.every((b, idx) => Number(b.battingPosition) === idx + 1);
    if (!batPosValid) {
        batOrderStatus = 'fail';
        errors.push({ layer: 'batting_order', code: 'BROKEN_BAT_ORDER', message: 'Batting positions are not contiguous 1..N.' });
    }
    checks.push({
        layer: '5. Batting Order',
        status: batOrderStatus,
        score: batOrderStatus === 'pass' ? 1 : 0.3,
        detail: `${batters.length} batters ordered 1..${batters.length}, ${notOutCount} not out`
    });

    // -------------------------------------------------------------------------
    // LAYER 6: Bowling-Order & Overs Sum Validation
    // -------------------------------------------------------------------------
    let bowlOrderStatus = 'pass';
    if (bowlers.length > 11) {
        bowlOrderStatus = 'fail';
        errors.push({ layer: 'bowling_order', code: 'TOO_MANY_BOWLERS', message: `Extracted ${bowlers.length} bowlers (maximum 11 per innings).` });
    }
    const bowlPosValid = bowlers.every((bw, idx) => Number(bw.bowlingPosition) === idx + 1);
    if (!bowlPosValid) {
        bowlOrderStatus = 'fail';
        errors.push({ layer: 'bowling_order', code: 'BROKEN_BOWL_ORDER', message: 'Bowling positions are not contiguous 1..N.' });
    }
    const allBowlerOversValid = bowlers.every((bw) => parseCricketOvers(bw.oversRaw ?? bw.overs).valid);
    const sumBowlerBalls = bowlers.reduce((s, bw) => {
        const ov = parseCricketOvers(bw.oversRaw ?? bw.overs);
        return s + (ov.valid ? ov.totalBalls : 0);
    }, 0);

    if (bowlers.length > 0 && allBowlerOversValid && total?.oversBalls && !parsed?.isPartial) {
        if (Math.abs(sumBowlerBalls - total.oversBalls) > 1) {
            bowlOrderStatus = 'fail';
            errors.push({
                layer: 'bowling_order',
                code: 'OVERS_SUM_MISMATCH',
                message: `Sum of bowler overs (${Math.floor(sumBowlerBalls / 6)}.${sumBowlerBalls % 6}) != innings total overs (${Math.floor(total.oversBalls / 6)}.${total.oversBalls % 6}).`
            });
        }
    }
    checks.push({
        layer: '6. Bowling Order & Overs',
        status: bowlOrderStatus,
        score: bowlOrderStatus === 'pass' ? 1 : 0.3,
        detail: `${bowlers.length} bowlers, total ${Math.floor(sumBowlerBalls / 6)}.${sumBowlerBalls % 6} ov`
    });

    // -------------------------------------------------------------------------
    // LAYER 7: Duplicate Detection (Same innings + same role forbidden; dual-role allowed!)
    // -------------------------------------------------------------------------
    const batKeys = new Set();
    const bowlKeys = new Set();
    let dupCount = (parsed?.duplicateFlags || []).length;

    for (const b of batters) {
        const k = normalizePlayerKey(b.playerName);
        if (batKeys.has(k)) {
            dupCount++;
            b.fieldFlags.push({ field: 'playerName', severity: 'error', reason: 'Duplicate batter in same innings' });
            errors.push({ layer: 'duplicates', code: 'DUP_BATTER', message: `Duplicate batter "${b.playerName}" in same innings.` });
        }
        batKeys.add(k);
    }
    for (const bw of bowlers) {
        const k = normalizePlayerKey(bw.playerName);
        if (bowlKeys.has(k)) {
            dupCount++;
            bw.fieldFlags.push({ field: 'playerName', severity: 'error', reason: 'Duplicate bowler in same innings' });
            errors.push({ layer: 'duplicates', code: 'DUP_BOWLER', message: `Duplicate bowler "${bw.playerName}" in same innings.` });
        }
        bowlKeys.add(k);
    }
    // Check dual-role players (informational only — strictly VALID in cricket!)
    const dualRolePlayers = [...batKeys].filter((k) => bowlKeys.has(k));
    const dupStatus = dupCount > 0 ? 'fail' : 'pass';
    if ((parsed?.duplicateFlags || []).length > 0) {
        errors.push({ layer: 'duplicates', code: 'DUP_WITHIN_SCREENSHOT', message: `${parsed.duplicateFlags.length} duplicate entry inside same screenshot.` });
    }
    checks.push({
        layer: '7. Duplicate Detection',
        status: dupStatus,
        score: dupStatus === 'pass' ? 1 : 0,
        detail: dupCount > 0
            ? `${dupCount} same-role duplicate(s) blocked`
            : `Zero same-role duplicates${dualRolePlayers.length ? ` (${dualRolePlayers.length} dual-role player(s) allowed)` : ''}`
    });

    // -------------------------------------------------------------------------
    // LAYER 8: Innings Identification
    // -------------------------------------------------------------------------
    const validInnings = meta.inningsNumber === 1 || meta.inningsNumber === 2;
    if (!validInnings) {
        errors.push({ layer: 'innings_id', code: 'MISSING_INNINGS', message: 'Innings number (1st or 2nd) not identified — select before syncing.' });
    }
    checks.push({
        layer: '8. Innings Identification',
        status: validInnings ? 'pass' : 'fail',
        score: validInnings ? 1 : 0,
        detail: validInnings ? `Innings ${meta.inningsNumber}` : 'Not detected'
    });

    // -------------------------------------------------------------------------
    // LAYER 9: Team Identification
    // -------------------------------------------------------------------------
    const hasBatTeam = Boolean(String(meta.battingTeam || '').trim());
    const hasBowlTeam = Boolean(String(meta.bowlingTeam || '').trim());
    const teamsDistinct = hasBatTeam && hasBowlTeam && meta.battingTeam.trim().toLowerCase() !== meta.bowlingTeam.trim().toLowerCase();
    let teamStatus = 'pass';
    if (!hasBatTeam || !hasBowlTeam) {
        teamStatus = 'warn';
        warnings.push({ layer: 'team_id', code: 'MISSING_TEAM', message: 'Batting or bowling team name not fully detected — verify before sync.' });
    } else if (!teamsDistinct) {
        teamStatus = 'fail';
        errors.push({ layer: 'team_id', code: 'IDENTICAL_TEAMS', message: 'Batting team and bowling team cannot be the same.' });
    }
    checks.push({
        layer: '9. Team Identification',
        status: teamStatus,
        score: teamStatus === 'pass' ? 1 : (teamStatus === 'warn' ? 0.65 : 0),
        detail: `${meta.battingTeam || '?'} (Bat) vs ${meta.bowlingTeam || '?'} (Bowl)`
    });

    // -------------------------------------------------------------------------
    // LAYER 10: Score & Extras Reconciliation (Never silently altered!)
    // -------------------------------------------------------------------------
    let reconStatus = 'pass';
    let reconDetail = 'Partial scorecard — totals reconciliation skipped';
    let reconScore = 0.85;

    const sumBatterRuns = batters.reduce((s, b) => s + (Number(b.runs) || 0), 0);
    const extrasTotal = Number(extras?.total) || 0;
    const sumBowlerWkts = bowlers.reduce((s, bw) => s + (Number(bw.wickets) || 0), 0);
    const runOutCount = batters.filter((b) => b.dismissalMode === 'run_out').length;
    const dismissedCount = batters.filter((b) => !b.isNotOut && b.dismissalMode !== 'retired_hurt').length;

    if (total && total.runs !== null && batters.length > 0) {
        const expectedRuns = sumBatterRuns + extrasTotal;
        if (!parsed?.isPartial) {
            if (expectedRuns !== total.runs) {
                reconStatus = 'fail';
                reconScore = 0.1;
                errors.push({
                    layer: 'reconciliation',
                    code: 'TOTAL_RUNS_MISMATCH',
                    message: `Batter runs (${sumBatterRuns}) + Extras (${extrasTotal}) = ${expectedRuns}, but Total Score is ${total.runs}.`
                });
            } else {
                reconScore = 1.0;
            }

            if (total.wickets !== null && dismissedCount !== total.wickets) {
                reconStatus = 'fail';
                reconScore = Math.min(reconScore, 0.2);
                errors.push({
                    layer: 'reconciliation',
                    code: 'WICKETS_COUNT_MISMATCH',
                    message: `Dismissed batters (${dismissedCount}) != Total wickets (${total.wickets}).`
                });
            }

            if (bowlers.length > 0 && total.wickets !== null && (sumBowlerWkts + runOutCount) > total.wickets) {
                reconStatus = 'fail';
                reconScore = Math.min(reconScore, 0.2);
                errors.push({
                    layer: 'reconciliation',
                    code: 'BOWLER_WKTS_EXCEED_TOTAL',
                    message: `Bowler wickets (${sumBowlerWkts}) + run-outs (${runOutCount}) exceed total wickets (${total.wickets}).`
                });
            }

            reconDetail = `Batters ${sumBatterRuns} + Extras ${extrasTotal} = ${expectedRuns} vs Total ${total.runs}/${total.wickets ?? '?'}`;
        } else {
            // Partial scorecard: sum of captured batters + extras must not exceed total
            if (expectedRuns > total.runs) {
                reconStatus = 'fail';
                reconScore = 0.2;
                errors.push({
                    layer: 'reconciliation',
                    code: 'PARTIAL_EXCEEDS_TOTAL',
                    message: `Partial batter runs (${sumBatterRuns}) + extras (${extrasTotal}) exceed total (${total.runs}).`
                });
            } else {
                reconStatus = 'warn';
                reconScore = 0.78;
                warnings.push({
                    layer: 'reconciliation',
                    code: 'PARTIAL_SCORECARD',
                    message: 'Partial/cropped scorecard detected — upload remaining screenshot(s) or verify manually.'
                });
            }
            reconDetail = `Partial: ${sumBatterRuns} + ${extrasTotal} <= Total ${total.runs}`;
        }
    } else if (totalPlayers > 0) {
        reconStatus = 'warn';
        reconScore = 0.72;
        warnings.push({ layer: 'reconciliation', code: 'NO_TOTAL_LINE', message: 'Innings total line not found — verify before syncing.' });
    }

    // Extras breakdown internal check (if breakdown components are present)
    const bd = extras?.breakdown || {};
    const bdSum = (bd.b || 0) + (bd.lb || 0) + (bd.w || 0) + (bd.nb || 0) + (bd.p || 0);
    if (bdSum > 0 && extrasTotal > 0 && bdSum !== extrasTotal) {
        reconStatus = 'fail';
        reconScore = Math.min(reconScore, 0.25);
        errors.push({ layer: 'reconciliation', code: 'EXTRAS_BREAKDOWN_MISMATCH', message: `Extras breakdown sum (${bdSum}) != Extras total (${extrasTotal}).` });
    }

    checks.push({ layer: '10. Score & Extras Reconciliation', status: reconStatus, score: round3(reconScore), detail: reconDetail });

    // -------------------------------------------------------------------------
    // FINAL WEIGHTED CONFIDENCE & TIER DECISION (Configurable Thresholds)
    // -------------------------------------------------------------------------
    const weightedConfidence = round3(
        (avgOcrConf * 0.25) +
        (avgNameConf * 0.15) +
        (tableConf * 0.15) +
        (colScore * 0.15) +
        (reconScore * 0.20) +
        ((validInnings ? 1 : 0) * 0.05) +
        ((teamStatus === 'pass' ? 1 : (teamStatus === 'warn' ? 0.6 : 0)) * 0.05)
    );

    let tier = 'LOW';
    let autoSyncEligible = false;

    if (
        errors.length === 0 &&
        warnings.length === 0 &&
        weightedConfidence >= th.highConfidenceMin &&
        minRowConf >= th.minRowConfidenceForHigh &&
        tableConf >= th.minTableClassificationConfidence
    ) {
        tier = 'HIGH';
        autoSyncEligible = true;
    } else if (errors.length === 0 && weightedConfidence >= th.mediumConfidenceMin) {
        tier = 'MEDIUM';
        autoSyncEligible = false;
    } else {
        tier = 'LOW';
        autoSyncEligible = false;
    }

    return {
        tier,
        overallConfidence: weightedConfidence,
        autoSyncEligible,
        canManualApproveSync: errors.length === 0 && totalPlayers > 0 && validInnings,
        errors,
        warnings,
        checks,
        metrics: {
            battersCount: batters.length,
            bowlersCount: bowlers.length,
            sumBatterRuns,
            extrasTotal,
            totalRuns: total?.runs ?? null,
            totalWickets: total?.wickets ?? null,
            sumBowlerWkts,
            sumBowlerOversBalls: sumBowlerBalls,
            dualRolePlayersCount: dualRolePlayers.length
        }
    };
}
