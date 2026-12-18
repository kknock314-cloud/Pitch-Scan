/**
 * PitchStats Scanner — Cricket-Specific Scorecard Parser & Multi-Screenshot Merger
 *
 * Strictly enforces cricket rules:
 * - Classifies batting vs bowling tables via headers, column structure, and X-coordinates
 *   (never confuses batting table with bowling table).
 * - Preserves exact batting order (1..11) and bowling order (1..11).
 * - Preserves zero-run players (e.g. 0 off 3 balls) and not-out players (* / not out).
 * - Keeps batting and bowling records completely separate (a player can appear in both).
 * - Prevents duplicate entries within the same innings and role.
 * - Uses exact cricket overs arithmetic (3.4 overs = 3 overs + 4 balls = 22 balls, never 3.4 decimal).
 * - Never invents missing names/numbers and never silently alters extracted figures.
 * - Merges multiple overlapping/cropped screenshots of the same match & innings cleanly.
 */

export function normalizePlayerKey(name) {
    return String(name || '')
        .toLowerCase()
        .replace(/\((c|wk|c&wk|c & wk|sub|imp|vc)\)/gi, '')
        .replace(/[†*•→←]/g, '')
        .replace(/[^a-z]/g, '')
        .trim();
}

export function cleanPlayerName(raw) {
    return String(raw || '')
        .replace(/\((c|wk|c&wk|c & wk|sub|imp|vc)\)/gi, '')
        .replace(/[†*•→←|>]/g, ' ')
        .replace(/[^A-Za-z .'-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Exact cricket overs parser.
 * Example: "3.4" -> 3 completed overs + 4 legal balls = 22 balls = 3.6667 decimal overs.
 * Rejects invalid ball counts like "3.7" (valid = false, never silently coerced).
 */
export function parseCricketOvers(rawVal) {
    if (rawVal === null || rawVal === undefined || String(rawVal).trim() === '') {
        return { valid: false, overs: null, completedOvers: null, ballsInOver: null, totalBalls: null, decimalOvers: null, reason: 'missing' };
    }
    const str = String(rawVal).trim();
    const match = str.match(/^(\d{1,3})(?:\.(\d))?$/);
    if (!match) {
        return { valid: false, overs: Number(str), completedOvers: null, ballsInOver: null, totalBalls: null, decimalOvers: null, reason: 'invalid_format' };
    }
    const completedOvers = parseInt(match[1], 10);
    const ballsInOver = match[2] !== undefined ? parseInt(match[2], 10) : 0;
    if (ballsInOver > 5) {
        return {
            valid: false,
            overs: Number(`${completedOvers}.${ballsInOver}`),
            completedOvers,
            ballsInOver,
            totalBalls: null,
            decimalOvers: null,
            reason: `invalid_balls_${ballsInOver}_in_over`
        };
    }
    const totalBalls = completedOvers * 6 + ballsInOver;
    const decimalOvers = completedOvers + (ballsInOver / 6);
    const overs = Number(`${completedOvers}.${ballsInOver}`);
    return {
        valid: true,
        overs,
        completedOvers,
        ballsInOver,
        totalBalls,
        decimalOvers,
        display: `${completedOvers}.${ballsInOver}`,
        reason: null
    };
}

export function formatBallsToOvers(totalBalls) {
    const b = Math.max(0, Math.round(Number(totalBalls) || 0));
    return Number(`${Math.floor(b / 6)}.${b % 6}`);
}

export function computeStrikeRate(runs, balls) {
    const r = Number(runs);
    const b = Number(balls);
    if (!Number.isFinite(r) || !Number.isFinite(b) || b <= 0) return null;
    return Math.round(((r / b) * 100) * 100) / 100;
}

export function computeEconomy(runsConceded, oversRaw) {
    const r = Number(runsConceded);
    const ov = parseCricketOvers(oversRaw);
    if (!Number.isFinite(r) || !ov.valid || !ov.decimalOvers || ov.decimalOvers <= 0) return null;
    return Math.round((r / ov.decimalOvers) * 100) / 100;
}

/**
 * Cleans OCR digit-lookalikes ONLY inside tokens that are clearly numeric columns.
 */
function parseNumericToken(tok) {
    const raw = String(tok || '').trim();
    if (!raw) return null;
    if (raw === '-' || raw === '—' || raw === '–') return { value: 0, raw, isDash: true, isDecimal: false };
    // Reject tokens that are clearly words (2+ alphabetic chars excluding single O/l/I)
    if (/[a-zA-Z]{2,}/.test(raw)) return null;
    const fixed = raw
        .replace(/[oO]/g, '0')
        .replace(/[lI|!]/g, '1')
        .replace(/,/g, '.')
        .replace(/[^0-9.]/g, '');
    if (!/^\d+(?:\.\d+)?$/.test(fixed)) return null;
    return {
        value: Number(fixed),
        str: fixed,
        raw,
        isDash: false,
        isDecimal: fixed.includes('.')
    };
}

/**
 * Classifies a header row into BATTING or BOWLING table along with detected column labels & X-centers.
 */
export function detectTableHeader(row) {
    const text = String(row?.text || '').trim();
    const low = text.toLowerCase();

    // Bowling header patterns: Bowler/Bowling + O, M, R, W (+ optional ER/Econ/WD/NB)
    const hasBowlWord = /\b(bowler|bowlers|bowling)\b/i.test(low);
    const bowlCols = {
        o: /\b(o|ov|overs)\b/i.test(low),
        m: /\b(m|md|maidens?)\b/i.test(low),
        r: /\b(r|runs)\b/i.test(low),
        w: /\b(w|wkts?|wickets?)\b/i.test(low),
        er: /\b(er|eco|econ|economy)\b/i.test(low),
        wd: /\b(wd|wides?)\b/i.test(low),
        nb: /\b(nb|no[\s-]*balls?)\b/i.test(low)
    };
    const bowlColCount = [bowlCols.o, bowlCols.m, bowlCols.r, bowlCols.w, bowlCols.er].filter(Boolean).length;

    if ((hasBowlWord && bowlColCount >= 2) || (bowlCols.o && bowlCols.m && bowlCols.r && bowlCols.w)) {
        const colOrder = [];
        const words = Array.isArray(row?.words) ? row.words : [];
        const colPositions = {};
        for (const w of words) {
            const t = w.text.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (t === 'o' || t === 'ov' || t === 'overs') { colOrder.push('overs'); colPositions.overs = w.cx; }
            else if (t === 'm' || t === 'md' || t === 'maidens') { colOrder.push('maidens'); colPositions.maidens = w.cx; }
            else if (t === 'r' || t === 'runs') { colOrder.push('runsConceded'); colPositions.runsConceded = w.cx; }
            else if (t === 'w' || t === 'wkt' || t === 'wkts') { colOrder.push('wickets'); colPositions.wickets = w.cx; }
            else if (t === 'er' || t === 'eco' || t === 'econ' || t === 'economy') { colOrder.push('economy'); colPositions.economy = w.cx; }
            else if (t === 'wd' || t === 'wides') { colOrder.push('wides'); colPositions.wides = w.cx; }
            else if (t === 'nb' || t === 'noballs') { colOrder.push('noBalls'); colPositions.noBalls = w.cx; }
        }
        return {
            table: 'bowling',
            confidence: hasBowlWord && bowlColCount >= 3 ? 0.98 : 0.90,
            colOrder,
            colPositions,
            hasWidesCol: bowlCols.wd,
            hasNoBallsCol: bowlCols.nb
        };
    }

    // Batting header patterns: Batter/Batsman/Batting + R, B, 4s, 6s, SR
    const hasBatWord = /\b(batter|batters|batsman|batsmen|batting)\b/i.test(low);
    const batCols = {
        r: /\b(r|runs)\b/i.test(low),
        b: /\b(b|balls)\b/i.test(low),
        f4: /\b(4s|4)\b/i.test(low),
        s6: /\b(6s|6)\b/i.test(low),
        sr: /\b(sr|s\/r|strike)\b/i.test(low)
    };
    const batColCount = [batCols.r, batCols.b, batCols.f4, batCols.s6, batCols.sr].filter(Boolean).length;

    if ((hasBatWord && batColCount >= 2) || (batCols.r && batCols.b && (batCols.f4 || batCols.s6) && batCols.sr)) {
        const colPositions = {};
        const words = Array.isArray(row?.words) ? row.words : [];
        for (const w of words) {
            const t = w.text.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (t === 'r' || t === 'runs') colPositions.runs = w.cx;
            else if (t === 'b' || t === 'balls') colPositions.balls = w.cx;
            else if (t === '4s' || t === '4') colPositions.fours = w.cx;
            else if (t === '6s' || t === '6') colPositions.sixes = w.cx;
            else if (t === 'sr') colPositions.strikeRate = w.cx;
        }
        return {
            table: 'batting',
            confidence: hasBatWord && batColCount >= 3 ? 0.98 : 0.90,
            colPositions
        };
    }

    // Section terminator headers (Fall of Wickets / Did Not Bat / Partnerships)
    if (/^(fall\s+of\s+wickets|fow|did\s+not\s+bat|yet\s+to\s+bat|partnerships?)\b/i.test(low)) {
        return { table: 'ignore', confidence: 0.95 };
    }

    return null;
}

export function isDismissalOnlyLine(text) {
    const low = String(text || '').trim().toLowerCase();
    if (!low) return false;
    return /^(not\s*out|batting|retired\s*hurt|retired\s*out|run\s*out|b\s+[a-z]|c\s+[a-z]|c\s*&\s*b|lbw\b|st\s+[a-z]|hit\s*wicket|handled|obstructing)/i.test(low);
}

export function parseDismissalText(line) {
    const raw = String(line || '').trim();
    const low = raw.toLowerCase();
    if (!raw) return null;

    if (/\b(not\s*out|batting)\b/i.test(low)) {
        return { dismissalMode: 'not_out', isNotOut: true, dismissedBy: '', dismissalText: 'not out' };
    }
    if (/\bretired\s*hurt\b/i.test(low)) {
        return { dismissalMode: 'retired_hurt', isNotOut: true, dismissedBy: '', dismissalText: 'retired hurt' };
    }
    if (/\brun\s*out\b/i.test(low)) {
        return { dismissalMode: 'run_out', isNotOut: false, dismissedBy: '', dismissalText: raw };
    }

    // c & b Bowler
    const cnb = raw.match(/\bc\s*(?:&|and)\s*b\s+([A-Za-z .'-]{2,36})/i);
    if (cnb) {
        return { dismissalMode: 'out', isNotOut: false, dismissedBy: cleanPlayerName(cnb[1]), dismissalText: raw };
    }
    // c Fielder b Bowler
    const cb = raw.match(/\bc\s+[A-Za-z .'-†()]{1,36}?\s+b\s+([A-Za-z .'-]{2,36})/i);
    if (cb) {
        return { dismissalMode: 'out', isNotOut: false, dismissedBy: cleanPlayerName(cb[1]), dismissalText: raw };
    }
    // st Keeper b Bowler / lbw b Bowler / hit wicket b Bowler / b Bowler
    const bw = raw.match(/\b(?:lbw\s+|hit\s*wicket\s+|st\s+[A-Za-z .'-†()]{1,36}?\s+)?b\s+([A-Za-z .'-]{2,36})/i);
    if (bw) {
        return { dismissalMode: 'out', isNotOut: false, dismissedBy: cleanPlayerName(bw[1]), dismissalText: raw };
    }

    return { dismissalMode: 'out', isNotOut: false, dismissedBy: '', dismissalText: raw };
}

/**
 * Parses Extras line e.g.:
 *   "Extras 12 (b 1, lb 4, w 6, nb 1, p 0)"
 *   "Extras (w 5, lb 2) 7"
 */
export function parseExtrasLine(text) {
    const raw = String(text || '').trim();
    if (!/\bextras?\b/i.test(raw)) return null;

    const breakdown = { b: 0, lb: 0, w: 0, nb: 0, p: 0 };
    const bM = raw.match(/\bb\s*[:=]?\s*(\d+)/i);
    const lbM = raw.match(/\blb\s*[:=]?\s*(\d+)/i);
    const wM = raw.match(/\b(?:w|wd)\s*[:=]?\s*(\d+)/i);
    const nbM = raw.match(/\bnb\s*[:=]?\s*(\d+)/i);
    const pM = raw.match(/\bp\s*[:=]?\s*(\d+)/i);

    if (bM) breakdown.b = parseInt(bM[1], 10);
    if (lbM) breakdown.lb = parseInt(lbM[1], 10);
    if (wM) breakdown.w = parseInt(wM[1], 10);
    if (nbM) breakdown.nb = parseInt(nbM[1], 10);
    if (pM) breakdown.p = parseInt(pM[1], 10);

    // Strip parenthetical to find headline total extras number
    const outsideParens = raw.replace(/\([^)]*\)/g, ' ');
    const numM = outsideParens.match(/\b(\d{1,3})\b/);
    const breakdownSum = breakdown.b + breakdown.lb + breakdown.w + breakdown.nb + breakdown.p;
    const total = numM ? parseInt(numM[1], 10) : breakdownSum;

    return { total, breakdown, rawText: raw };
}

/**
 * Parses Total line e.g.:
 *   "Total 186/6 (20.0 Ov)" or "Total 186-6 (19.4)" or "MI 178/4 (20 Ov)"
 */
export function parseTotalScoreLine(text) {
    const raw = String(text || '').trim();
    const m = raw.match(/(?:total\s*)?(\d{1,3})\s*[\/-]\s*(\d{1,2})\s*(?:\(\s*(\d{1,3}(?:\.\d)?)\s*(?:ov|overs?)?\s*\))?/i);
    if (!m) return null;
    const runs = parseInt(m[1], 10);
    const wickets = parseInt(m[2], 10);
    if (wickets > 10 || runs > 999) return null;
    const oversParsed = m[3] ? parseCricketOvers(m[3]) : null;
    return {
        runs,
        wickets,
        oversCompleted: oversParsed?.valid ? oversParsed.overs : (m[3] ? Number(m[3]) : null),
        oversBalls: oversParsed?.valid ? oversParsed.totalBalls : null,
        oversValid: oversParsed ? oversParsed.valid : null,
        rawText: raw
    };
}

/**
 * Extracts match metadata (matchName, teams, inningsNumber, battingTeam, bowlingTeam)
 * from top header lines of the screenshot.
 */
export function extractMatchMetadata(rows = []) {
    const meta = {
        matchName: '',
        teams: [],
        inningsNumber: null,
        battingTeam: '',
        bowlingTeam: ''
    };

    const topText = rows.slice(0, 12).map((r) => r.text).join('\n');

    // Detect "Team A vs Team B" or "Team A v Team B"
    const vsMatch = topText.match(/\b([A-Za-z][A-Za-z0-9 '&.-]{1,28}?)\s+(?:vs\.?|v)\s+([A-Za-z][A-Za-z0-9 '&.-]{1,28}?)(?:\s*[,|\-\n]|$)/i);
    if (vsMatch) {
        const t1 = vsMatch[1].trim();
        const t2 = vsMatch[2].trim();
        meta.teams = [t1, t2];
        meta.matchName = `${t1} vs ${t2}`;
    }

    // Detect innings indicator: "1st Innings", "2nd Innings", "Innings 1", "Innings 2"
    if (/\b(2nd|second)\s*(inn(?:ings?)?)|\binn(?:ings?)?\s*2\b/i.test(topText)) {
        meta.inningsNumber = 2;
    } else if (/\b(1st|first)\s*(inn(?:ings?)?)|\binn(?:ings?)?\s*1\b/i.test(topText)) {
        meta.inningsNumber = 1;
    }

    // Detect batting team from "MI Innings" or "India 186/6 (20.0)"
    for (const r of rows.slice(0, 10)) {
        const innTeam = r.text.match(/^([A-Za-z][A-Za-z0-9 '&.-]{1,26}?)\s+(?:1st|2nd)?\s*inn(?:ings?)?\b/i);
        if (innTeam && !meta.battingTeam) {
            meta.battingTeam = innTeam[1].trim();
            break;
        }
        const scoreTeam = r.text.match(/^([A-Za-z][A-Za-z0-9 '&.-]{1,26}?)\s+\d{1,3}\s*[\/-]\s*\d{1,2}\s*\(/);
        if (scoreTeam && !/^(total|extras|score)$/i.test(scoreTeam[1].trim()) && !meta.battingTeam) {
            meta.battingTeam = scoreTeam[1].trim();
            break;
        }
    }

    if (meta.teams.length === 2 && meta.battingTeam) {
        const btLow = meta.battingTeam.toLowerCase();
        if (meta.teams[0].toLowerCase().includes(btLow) || btLow.includes(meta.teams[0].toLowerCase())) {
            meta.battingTeam = meta.teams[0];
            meta.bowlingTeam = meta.teams[1];
        } else if (meta.teams[1].toLowerCase().includes(btLow) || btLow.includes(meta.teams[1].toLowerCase())) {
            meta.battingTeam = meta.teams[1];
            meta.bowlingTeam = meta.teams[0];
        }
    } else if (meta.teams.length === 2 && !meta.battingTeam) {
        if (meta.inningsNumber === 2) {
            meta.battingTeam = meta.teams[1];
            meta.bowlingTeam = meta.teams[0];
        } else if (meta.inningsNumber === 1) {
            meta.battingTeam = meta.teams[0];
            meta.bowlingTeam = meta.teams[1];
        }
    }

    return meta;
}

/**
 * Classifies an unheaded numeric player row structurally (used ONLY for cropped/headerless screenshots
 * or cross-checking against active table section so tables are never confused).
 */
function inferRowTableSignature(numTokens) {
    if (numTokens.length < 4) return { table: 'unknown', confidence: 0 };

    // Check Bowling signature: O (<=50, optional .0-.5), M (0..10), R (0..150), W (0..10), optional ER (decimal), optional WD, NB
    const t0 = numTokens[0];
    const t1 = numTokens[1];
    const t2 = numTokens[2];
    const t3 = numTokens[3];
    const t4 = numTokens[4];

    const ovCheck = parseCricketOvers(t0.str);
    const bowlChecks = [
        ovCheck.valid && ovCheck.completedOvers <= 50,
        !t1.isDecimal && t1.value <= 15,
        !t2.isDecimal && t2.value <= 200,
        !t3.isDecimal && t3.value <= 10
    ];

    let bowlScore = 0;
    if (bowlChecks.every(Boolean)) {
        bowlScore = 0.55;
        if (t0.isDecimal && ovCheck.ballsInOver <= 5) bowlScore += 0.22; // e.g., 3.4 overs is unmistakable!
        if (t4 && t4.isDecimal) {
            const expectedEcon = computeEconomy(t2.value, t0.str);
            if (expectedEcon !== null && Math.abs(expectedEcon - t4.value) <= 0.35) {
                bowlScore += 0.22; // Economy math confirms bowling row!
            }
        }
        if (t1.value === 0 && t3.value <= 6 && t2.value >= t0.value * 2) bowlScore += 0.08;
    }

    // Check Batting signature: R (int), B (int), 4s (int), 6s (int), optional SR (decimal or int matching R/B*100)
    const batChecks = [
        !t0.isDecimal && t0.value <= 400,
        !t1.isDecimal && t1.value <= 500,
        !t2.isDecimal && t2.value <= 70,
        !t3.isDecimal && t3.value <= 40,
        (t2.value * 4 + t3.value * 6) <= t0.value
    ];

    let batScore = 0;
    if (batChecks.every(Boolean)) {
        batScore = 0.55;
        if (t4) {
            const expectedSr = computeStrikeRate(t0.value, t1.value);
            if (expectedSr !== null && Math.abs(expectedSr - t4.value) <= 1.2) {
                batScore += 0.35; // Strike Rate math confirms batting row!
            } else if (t1.value === 0 && t4.value === 0) {
                batScore += 0.20;
            }
        }
        // In batting, balls faced >= fours + sixes almost always
        if (t1.value >= (t2.value + t3.value)) batScore += 0.08;
    }

    if (bowlScore > batScore && bowlScore >= 0.72) {
        return { table: 'bowling', confidence: Math.min(0.96, bowlScore) };
    }
    if (batScore > bowlScore && batScore >= 0.72) {
        return { table: 'batting', confidence: Math.min(0.96, batScore) };
    }
    return { table: 'ambiguous', confidence: Math.max(batScore, bowlScore) };
}

/**
 * Splits a single visual OCR row into leading player name words and trailing numeric stat tokens.
 */
function splitNameAndStats(row) {
    const words = Array.isArray(row?.words) ? row.words : [];
    if (words.length < 4) return null;

    const numTokens = [];
    let splitIdx = words.length;

    for (let i = words.length - 1; i >= 0; i--) {
        const rawText = words[i].text;
        // Skip visual chevrons / bullets / asterisks attached at end
        if (/^[<>→←•†|]+$/.test(rawText)) {
            splitIdx = i;
            continue;
        }
        const parsed = parseNumericToken(rawText);
        if (parsed) {
            numTokens.unshift({ ...parsed, word: words[i] });
            splitIdx = i;
            if (numTokens.length >= 7) break;
        } else if (numTokens.length >= 4) {
            break;
        } else if (numTokens.length > 0) {
            // Non-numeric token broke trailing numeric columns prematurely -> not a clean stat row
            return null;
        }
    }

    if (numTokens.length < 4) return null;

    const nameWords = words.slice(0, splitIdx);
    const rawNameStr = nameWords.map((w) => w.text).join(' ').trim();
    const hasNotOutStar = /\*/.test(rawNameStr);
    const name = cleanPlayerName(rawNameStr);

    const nameConf = nameWords.length > 0
        ? nameWords.reduce((s, w) => s + (w.confidence ?? 0.8), 0) / nameWords.length
        : 0;
    const statsConf = numTokens.reduce((s, t) => s + (t.word?.confidence ?? 0.8), 0) / numTokens.length;

    return {
        name,
        rawNameStr,
        hasNotOutStar,
        numTokens,
        nameConfidence: Math.round(nameConf * 1000) / 1000,
        statsConfidence: Math.round(statsConf * 1000) / 1000,
        rowConfidence: row.confidence ?? Math.round(((nameConf + statsConf) / 2) * 1000) / 1000
    };
}

/**
 * Parses a single OCR result (structured rows) into batting table, bowling table,
 * match metadata, extras, total score, and classification diagnostics.
 */
export function parseSingleScreenshot(ocrResult, options = {}) {
    const rows = Array.isArray(ocrResult?.rows) ? ocrResult.rows : [];
    const metadata = extractMatchMetadata(rows);

    const batters = [];
    const bowlers = [];
    const seenBatterKeys = new Set();
    const seenBowlerKeys = new Set();
    const duplicateFlags = [];
    const dismissalLinks = new Map(); // bowlerKey -> Set<batterName>

    let activeTable = 'unknown'; // 'batting' | 'bowling' | 'ignore' | 'unknown'
    let headerConf = 0;
    let activeBowlHeader = null;
    let pendingBatter = null;
    let extras = null;
    let totalScore = null;
    let sawBattingHeader = false;
    let sawBowlingHeader = false;
    let tableClassConfSum = 0;
    let tableClassCount = 0;

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const text = String(row.text || '').trim();
        if (!text) continue;

        // 1. Check explicit table header transitions
        const hdr = detectTableHeader(row);
        if (hdr) {
            activeTable = hdr.table;
            headerConf = hdr.confidence;
            pendingBatter = null;
            if (hdr.table === 'batting') sawBattingHeader = true;
            if (hdr.table === 'bowling') {
                sawBowlingHeader = true;
                activeBowlHeader = hdr;
            }
            continue;
        }

        // 2. Check Extras & Total rows
        if (/\bextras?\b/i.test(text)) {
            const ex = parseExtrasLine(text);
            if (ex) extras = ex;
            pendingBatter = null;
            continue;
        }
        if (/^total\b/i.test(text)) {
            const tot = parseTotalScoreLine(text);
            if (tot) totalScore = tot;
            pendingBatter = null;
            continue;
        }

        // Capture score header near top if Total line hasn't been seen yet
        if (!totalScore && i < 6 && /\d{1,3}\s*[\/-]\s*\d{1,2}\s*\(\s*\d/.test(text)) {
            const topTot = parseTotalScoreLine(text);
            if (topTot) totalScore = topTot;
        }

        // 3. Skip FOW / noise lines
        if (activeTable === 'ignore') continue;
        if (/^\d+\s*-\s*\d+\s*\(\d+\.\d+\)/.test(text)) continue; // FOW e.g. "42-1 (5.3)"

        // 4. Dismissal sub-line belonging to the immediately preceding batter
        if (pendingBatter && (activeTable === 'batting' || activeTable === 'unknown') && isDismissalOnlyLine(text)) {
            const dInfo = parseDismissalText(text);
            if (dInfo) {
                pendingBatter.dismissalText = dInfo.dismissalText;
                pendingBatter.dismissalMode = dInfo.dismissalMode;
                pendingBatter.isNotOut = dInfo.isNotOut;
                pendingBatter.dismissedBy = dInfo.dismissedBy;
                if (dInfo.dismissedBy) {
                    const bKey = normalizePlayerKey(dInfo.dismissedBy);
                    if (bKey) {
                        if (!dismissalLinks.has(bKey)) dismissalLinks.set(bKey, new Set());
                        dismissalLinks.get(bKey).add(pendingBatter.playerName);
                    }
                }
            }
            continue;
        }

        // 5. Try parsing as a player statistics row
        const split = splitNameAndStats(row);
        if (!split) continue;

        let playerName = split.name;
        let nameConf = split.nameConfidence;
        // Handle wrapped two-line mobile layout where name is on row i-1 and stats on row i
        if (playerName.length < 2 && i > 0) {
            const prevClean = cleanPlayerName(rows[i - 1].text);
            if (/^[A-Za-z][A-Za-z .'-]{2,34}$/.test(prevClean) && !isDismissalOnlyLine(prevClean) && !detectTableHeader(rows[i - 1])) {
                playerName = prevClean;
                nameConf = rows[i - 1].confidence ?? 0.8;
            }
        }
        if (!/^[A-Za-z][A-Za-z .'-]{1,36}$/.test(playerName)) continue;

        // Determine whether this row belongs to BATTING or BOWLING — never confuse them!
        const structural = inferRowTableSignature(split.numTokens);
        let assignedTable = activeTable;
        let rowTableConf = headerConf;

        if (activeTable === 'unknown') {
            if (structural.table === 'batting' || structural.table === 'bowling') {
                assignedTable = structural.table;
                rowTableConf = structural.confidence;
            } else {
                continue; // Ambiguous unheaded row — do not guess blindly
            }
        } else if (activeTable === 'batting' && structural.table === 'bowling' && structural.confidence >= 0.90) {
            // Strong structural evidence of bowling row (e.g. cropped screenshot missing Bowler header)
            assignedTable = 'bowling';
            activeTable = 'bowling';
            rowTableConf = structural.confidence;
        } else {
            // Combine header confidence with structural agreement
            rowTableConf = structural.table === activeTable
                ? Math.min(0.99, (headerConf + structural.confidence) / 2 + 0.05)
                : Math.max(0.65, headerConf - 0.12);
        }

        tableClassConfSum += rowTableConf;
        tableClassCount++;

        const pKey = normalizePlayerKey(playerName);
        if (!pKey) continue;

        if (assignedTable === 'batting') {
            if (seenBatterKeys.has(pKey)) {
                duplicateFlags.push({ role: 'batting', playerName, playerKey: pKey, reason: 'Duplicate batter detected in same screenshot' });
                continue;
            }
            seenBatterKeys.add(pKey);

            // Check if inline dismissal appears inside name portion (e.g., "V Kohli not out 54 38 6 1 142.1")
            let inlineDismissal = null;
            const inlineNotOut = split.hasNotOutStar || /\bnot\s*out\b/i.test(split.rawNameStr);
            if (inlineNotOut) {
                playerName = playerName.replace(/\bnot\s*out\b/gi, '').trim();
                inlineDismissal = { dismissalMode: 'not_out', isNotOut: true, dismissedBy: '', dismissalText: 'not out' };
            }

            const runs = Math.round(split.numTokens[0].value);
            const balls = Math.round(split.numTokens[1].value);
            const fours = Math.round(split.numTokens[2].value);
            const sixes = Math.round(split.numTokens[3].value);
            const extractedSr = split.numTokens[4] ? split.numTokens[4].value : null;

            const batterObj = {
                battingPosition: batters.length + 1,
                playerName,
                playerKey: normalizePlayerKey(playerName),
                runs,
                balls,
                fours,
                sixes,
                strikeRate: extractedSr, // Preserve EXACT extracted value (never silently overwritten!)
                computedStrikeRate: computeStrikeRate(runs, balls),
                dismissalText: inlineDismissal?.dismissalText || '',
                dismissalMode: inlineDismissal?.dismissalMode || 'out',
                dismissedBy: inlineDismissal?.dismissedBy || '',
                isNotOut: Boolean(inlineDismissal?.isNotOut),
                ocrConfidence: split.rowConfidence,
                nameConfidence: nameConf,
                statsConfidence: split.statsConfidence,
                tableConfidence: Math.round(rowTableConf * 1000) / 1000,
                fieldFlags: []
            };
            batters.push(batterObj);
            pendingBatter = batterObj;
        } else if (assignedTable === 'bowling') {
            pendingBatter = null;
            if (seenBowlerKeys.has(pKey)) {
                duplicateFlags.push({ role: 'bowling', playerName, playerKey: pKey, reason: 'Duplicate bowler detected in same screenshot' });
                continue;
            }
            seenBowlerKeys.add(pKey);

            // Map columns according to header order if detected, else standard O, M, R, W, ER, WD, NB
            const cols = split.numTokens;
            const ovRaw = cols[0].str;
            const ovParsed = parseCricketOvers(ovRaw);
            const maidens = Math.round(cols[1].value);
            const runsConceded = Math.round(cols[2].value);
            const wickets = Math.round(cols[3].value);

            let extractedEcon = null;
            let wides = 0;
            let noBalls = 0;

            if (activeBowlHeader?.colOrder?.length >= 5) {
                const order = activeBowlHeader.colOrder;
                for (let c = 4; c < Math.min(cols.length, order.length); c++) {
                    if (order[c] === 'economy') extractedEcon = cols[c].value;
                    else if (order[c] === 'wides') wides = Math.round(cols[c].value);
                    else if (order[c] === 'noBalls') noBalls = Math.round(cols[c].value);
                }
            } else {
                // Default mapping: col4 = Econ (if decimal or >10 or 5+ cols), col5 = WD, col6 = NB
                if (cols.length >= 5) extractedEcon = cols[4].value;
                if (cols.length >= 6) wides = Math.round(cols[5].value);
                if (cols.length >= 7) noBalls = Math.round(cols[6].value);
            }

            const victims = dismissalLinks.has(pKey) ? [...dismissalLinks.get(pKey)] : [];

            bowlers.push({
                bowlingPosition: bowlers.length + 1,
                playerName,
                playerKey: pKey,
                oversRaw: ovRaw,
                overs: ovParsed.overs,
                oversBalls: ovParsed.totalBalls,
                oversValid: ovParsed.valid,
                oversError: ovParsed.reason,
                maidens,
                runsConceded,
                wickets,
                economy: extractedEcon, // Preserve exact extracted economy
                computedEconomy: computeEconomy(runsConceded, ovRaw),
                wides,
                noBalls,
                bowlType: options.lookupBowlerType ? (options.lookupBowlerType(playerName) || 'pace') : 'pace',
                dismissals: victims,
                ocrConfidence: split.rowConfidence,
                nameConfidence: nameConf,
                statsConfidence: split.statsConfidence,
                tableConfidence: Math.round(rowTableConf * 1000) / 1000,
                fieldFlags: []
            });
        }
    }

    // Back-link dismissals onto bowlers if dismissal lines appeared before or after
    for (const bw of bowlers) {
        const v = dismissalLinks.get(bw.playerKey);
        if (v && v.size > 0) {
            bw.dismissals = [...new Set([...(bw.dismissals || []), ...v])];
        }
    }

    const avgTableClassConf = tableClassCount > 0 ? Math.round((tableClassConfSum / tableClassCount) * 1000) / 1000 : 0;

    return {
        metadata,
        batters,
        bowlers,
        extras,
        totalScore,
        duplicateFlags,
        diagnostics: {
            sawBattingHeader,
            sawBowlingHeader,
            tableClassificationConfidence: avgTableClassConf,
            ocrOverallConfidence: ocrResult?.overallConfidence ?? 0,
            rowCount: rows.length
        }
    };
}

/**
 * Merges multiple screenshots belonging to the same match & innings in upload order.
 * - Preserves exact batting order and bowling order across scrolled/cropped captures.
 * - Deduplicates overlapping rows by playerKey, keeping the higher-confidence / more complete entry
 *   while maintaining the player's original order position.
 * - Keeps batting and bowling lists completely separate (dual-role players allowed!).
 * - Reconciles dismissals across screenshots (e.g. batter on SS1 dismissed by bowler on SS2).
 */
export function mergeScreenshotExtractions(extractions = [], overrides = {}) {
    const mergedBatters = [];
    const batterIdxByKey = new Map();
    const mergedBowlers = [];
    const bowlerIdxByKey = new Map();

    const meta = {
        matchName: '',
        teams: [],
        inningsNumber: null,
        battingTeam: '',
        bowlingTeam: ''
    };
    let extras = null;
    let totalScore = null;
    const duplicateFlags = [];
    const mergedOverlaps = [];
    let sawBattingHeader = false;
    let sawBowlingHeader = false;
    const tableConfs = [];
    const ocrConfs = [];

    for (let sIdx = 0; sIdx < extractions.length; sIdx++) {
        const ext = extractions[sIdx];
        if (!ext) continue;

        if (!meta.matchName && ext.metadata?.matchName) meta.matchName = ext.metadata.matchName;
        if (meta.teams.length < 2 && ext.metadata?.teams?.length === 2) meta.teams = [...ext.metadata.teams];
        if (!meta.inningsNumber && ext.metadata?.inningsNumber) meta.inningsNumber = ext.metadata.inningsNumber;
        if (!meta.battingTeam && ext.metadata?.battingTeam) meta.battingTeam = ext.metadata.battingTeam;
        if (!meta.bowlingTeam && ext.metadata?.bowlingTeam) meta.bowlingTeam = ext.metadata.bowlingTeam;

        if (ext.extras && (!extras || Object.values(ext.extras.breakdown || {}).some((v) => v > 0))) {
            extras = ext.extras;
        }
        if (ext.totalScore && (!totalScore || (ext.totalScore.oversCompleted && !totalScore.oversCompleted))) {
            totalScore = ext.totalScore;
        }
        if (ext.diagnostics?.sawBattingHeader) sawBattingHeader = true;
        if (ext.diagnostics?.sawBowlingHeader) sawBowlingHeader = true;
        if (ext.diagnostics?.tableClassificationConfidence > 0) tableConfs.push(ext.diagnostics.tableClassificationConfidence);
        if (ext.diagnostics?.ocrOverallConfidence > 0) ocrConfs.push(ext.diagnostics.ocrOverallConfidence);
        if (Array.isArray(ext.duplicateFlags)) duplicateFlags.push(...ext.duplicateFlags);

        // Merge batters in exact appearance order
        for (const b of (ext.batters || [])) {
            const key = b.playerKey || normalizePlayerKey(b.playerName);
            if (!key) continue;
            if (batterIdxByKey.has(key)) {
                const idx = batterIdxByKey.get(key);
                const prev = mergedBatters[idx];
                // Overlap across consecutive screenshots: keep richer dismissal info + higher OCR confidence
                const useNew = (b.ocrConfidence || 0) > (prev.ocrConfidence || 0);
                mergedBatters[idx] = {
                    ...(useNew ? b : prev),
                    battingPosition: prev.battingPosition,
                    dismissalText: prev.dismissalText || b.dismissalText,
                    dismissalMode: prev.dismissalText ? prev.dismissalMode : b.dismissalMode,
                    dismissedBy: prev.dismissedBy || b.dismissedBy,
                    isNotOut: prev.isNotOut || b.isNotOut
                };
                mergedOverlaps.push({ role: 'batting', playerName: prev.playerName, screenshotIndex: sIdx + 1 });
            } else {
                batterIdxByKey.set(key, mergedBatters.length);
                mergedBatters.push({ ...b, battingPosition: mergedBatters.length + 1 });
            }
        }

        // Merge bowlers in exact appearance order
        for (const bw of (ext.bowlers || [])) {
            const key = bw.playerKey || normalizePlayerKey(bw.playerName);
            if (!key) continue;
            if (bowlerIdxByKey.has(key)) {
                const idx = bowlerIdxByKey.get(key);
                const prev = mergedBowlers[idx];
                const useNew = (bw.ocrConfidence || 0) > (prev.ocrConfidence || 0);
                mergedBowlers[idx] = {
                    ...(useNew ? bw : prev),
                    bowlingPosition: prev.bowlingPosition,
                    dismissals: [...new Set([...(prev.dismissals || []), ...(bw.dismissals || [])])]
                };
                mergedOverlaps.push({ role: 'bowling', playerName: prev.playerName, screenshotIndex: sIdx + 1 });
            } else {
                bowlerIdxByKey.set(key, mergedBowlers.length);
                mergedBowlers.push({ ...bw, bowlingPosition: mergedBowlers.length + 1 });
            }
        }
    }

    // Re-link dismissals across merged batters -> merged bowlers
    const globalDismissals = new Map();
    for (const b of mergedBatters) {
        if (b.dismissedBy) {
            const bk = normalizePlayerKey(b.dismissedBy);
            if (bk) {
                if (!globalDismissals.has(bk)) globalDismissals.set(bk, new Set());
                globalDismissals.get(bk).add(b.playerName);
            }
        }
    }
    for (const bw of mergedBowlers) {
        const vic = globalDismissals.get(bw.playerKey);
        if (vic && vic.size > 0) {
            bw.dismissals = [...new Set([...(bw.dismissals || []), ...vic])];
        }
    }

    // Apply explicit user overrides (match / innings / teams chosen in UI)
    const finalMeta = {
        matchName: overrides.matchName || meta.matchName || (overrides.team1 && overrides.team2 ? `${overrides.team1} vs ${overrides.team2}` : ''),
        leagueName: overrides.leagueName || '',
        format: overrides.format || 'T20',
        matchNo: overrides.matchNo || '-',
        venue: overrides.venue || '',
        firestoreMatchId: overrides.firestoreMatchId || '',
        teams: (overrides.team1 && overrides.team2) ? [overrides.team1, overrides.team2] : meta.teams,
        inningsNumber: Number(overrides.inningsNumber) || meta.inningsNumber || null,
        battingTeam: overrides.battingTeam || meta.battingTeam || '',
        bowlingTeam: overrides.bowlingTeam || meta.bowlingTeam || ''
    };

    // Detect if scorecard appears partial/cropped (e.g., missing total or missing bowling or batters < wickets + 1)
    const isPartial = Boolean(
        !totalScore ||
        (mergedBatters.length === 0 && mergedBowlers.length > 0) ||
        (mergedBowlers.length === 0 && mergedBatters.length > 0) ||
        (totalScore && mergedBatters.length > 0 && mergedBatters.length < Math.min(11, (totalScore.wickets || 0) + 1))
    );

    const avgTableConf = tableConfs.length ? tableConfs.reduce((a, b) => a + b, 0) / tableConfs.length : 0;
    const avgOcrConf = ocrConfs.length ? ocrConfs.reduce((a, b) => a + b, 0) / ocrConfs.length : 0;

    return {
        metadata: finalMeta,
        batters: mergedBatters,
        bowlers: mergedBowlers,
        extras: extras || { total: 0, breakdown: { b: 0, lb: 0, w: 0, nb: 0, p: 0 }, inferredMissing: true },
        totalScore,
        isPartial,
        duplicateFlags,
        mergedOverlaps,
        screenshotCount: extractions.length,
        diagnostics: {
            sawBattingHeader,
            sawBowlingHeader,
            tableClassificationConfidence: Math.round(avgTableConf * 1000) / 1000,
            ocrOverallConfidence: Math.round(avgOcrConf * 1000) / 1000
        }
    };
}
