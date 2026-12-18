/**
 * PitchStats Pro — Cricket-Aware OCR Table Layout, Semantic Parser, Validator & Mapper
 *
 * Implements Phases 2, 3, 5, 6, 8, and 9:
 * - Spatial word-bbox row clustering & column X-anchor alignment (Batting & Bowling independently)
 * - Independent cricket-semantic batter vs bowler classification (never relies on text position alone)
 * - Multi-word & initial-safe player name reconstruction (anti-merge, anti-split, uncertain-name flagging)
 * - Strict cricket statistical validation (exact 4.2 -> 4 + 2/6 overs math, SR, Economy, boundaries, R/B swap detection)
 * - Per-field confidence scoring (high / medium / low) & multi-pass consensus reconciliation
 * - Direct automatic mapping to PitchStats Pro's existing Firebase/Firestore schema
 */

export const CricketTableParser = (() => {
    const CONF_HIGH = 85;
    const CONF_MED = 60;

    function tierFromScore(score, hasError = false) {
        if (hasError || score < CONF_MED) return 'low';
        if (score < CONF_HIGH) return 'medium';
        return 'high';
    }

    function makeField(value, confidence, rawOcr = '', issues = [], hasError = false) {
        const score = Math.max(0, Math.min(100, Math.round(confidence)));
        return {
            value,
            confidence: score,
            tier: tierFromScore(score, hasError),
            rawOcr: String(rawOcr ?? ''),
            issues: Array.isArray(issues) ? issues : []
        };
    }

    function parseCricketOvers(rawVal) {
        if (rawVal === null || rawVal === undefined || rawVal === '') {
            return { valid: false, reason: 'Missing overs value', raw: rawVal };
        }
        const str = String(rawVal).trim();
        const m = str.match(/^(\d{1,2})(?:\.(\d))?$/);
        if (!m) return { valid: false, reason: `Invalid overs format "${str}"`, raw: rawVal };
        const whole = parseInt(m[1], 10);
        const balls = m[2] !== undefined ? parseInt(m[2], 10) : 0;
        if (balls < 0 || balls > 5) {
            return {
                valid: false,
                reason: `Invalid cricket overs "${str}": balls part (.${balls}) must be 0–5`,
                whole,
                balls,
                raw: rawVal
            };
        }
        const totalBalls = whole * 6 + balls;
        return {
            valid: true,
            whole,
            balls,
            totalBalls,
            actualOvers: totalBalls / 6,
            notation: Number(balls > 0 ? `${whole}.${balls}` : `${whole}`),
            display: `${whole}.${balls}`,
            raw: rawVal
        };
    }

    function computeExpectedSR(runs, balls) {
        if (!Number.isFinite(runs) || !Number.isFinite(balls) || balls <= 0) return 0;
        return +((runs / balls) * 100).toFixed(2);
    }

    function computeExpectedEconomy(runsConceded, oversRaw) {
        const ov = parseCricketOvers(oversRaw);
        if (!ov.valid || ov.actualOvers <= 0 || !Number.isFinite(runsConceded)) return null;
        return +(runsConceded / ov.actualOvers).toFixed(2);
    }

    function parseNumericCellToken(rawToken, allowDecimal = false) {
        const raw = String(rawToken || '').trim();
        if (!raw) return null;
        if (raw === '-' || raw === '—' || raw === '–') {
            return { value: 0, isDash: true, raw, repaired: false };
        }
        if (/^[A-Za-z]{2,}$/.test(raw) && !/^[oOlI]+$/.test(raw)) return null;

        let cleaned = raw.replace(/,/g, '.').replace(/[oO]/g, '0').replace(/[lI|!]/g, '1');
        if (/^[0-9.SB]+$/.test(cleaned) && /[0-9]/.test(cleaned)) {
            cleaned = cleaned.replace(/S/g, '5').replace(/B/g, '8');
        }
        cleaned = cleaned.replace(/[^0-9.]/g, '');
        if (!cleaned) return null;

        const dotParts = cleaned.split('.');
        if (dotParts.length > 2) return null;
        const hasDot = dotParts.length === 2;
        if (hasDot && !allowDecimal) return null;

        const num = hasDot ? parseFloat(cleaned) : parseInt(cleaned, 10);
        if (!Number.isFinite(num)) return null;
        return { value: num, str: cleaned, hasDot, isDash: false, raw, repaired: cleaned !== raw };
    }

    function normalizePlayerKey(name) {
        return String(name || '')
            .toLowerCase()
            .replace(/\((c|wk|c\s*&\s*wk|c\/wk|sub|imp|rp)\)/gi, '')
            .replace(/[†*•→←›>]/g, '')
            .replace(/[^a-z]/g, '')
            .trim();
    }

    function levenshtein(a, b) {
        const s1 = String(a || ''), s2 = String(b || '');
        const m = s1.length, n = s2.length;
        if (m === 0) return n;
        if (n === 0) return m;
        const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
        for (let i = 0; i <= m; i++) dp[i][0] = i;
        for (let j = 0; j <= n; j++) dp[0][j] = j;
        for (let i = 1; i <= m; i++) {
            for (let j = 1; j <= n; j++) {
                const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
                dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
            }
        }
        return dp[m][n];
    }

    function clusterWordsIntoRows(words, imageWidth = 1000) {
        if (!Array.isArray(words) || words.length === 0) return [];
        const normalized = words.map(w => {
            const text = String(w?.text || '').trim();
            if (!text) return null;
            const b = w.bbox || { x0: 0, y0: 0, x1: 10, y1: 14 };
            const h = Math.max(4, (b.y1 || 0) - (b.y0 || 0));
            const wid = Math.max(2, (b.x1 || 0) - (b.x0 || 0));
            return {
                text,
                confidence: Number.isFinite(w.confidence) ? w.confidence : 75,
                x0: b.x0 || 0, y0: b.y0 || 0,
                x1: b.x1 || (b.x0 || 0) + wid, y1: b.y1 || (b.y0 || 0) + h,
                cx: ((b.x0 || 0) + (b.x1 || (b.x0 || 0) + wid)) * 0.5,
                cy: ((b.y0 || 0) + (b.y1 || (b.y0 || 0) + h)) * 0.5,
                h, w: wid
            };
        }).filter(Boolean);

        if (normalized.length === 0) return [];
        const heights = normalized.map(w => w.h).sort((a, b) => a - b);
        const medianH = Math.max(10, heights[Math.floor(heights.length * 0.5)] || 18);
        normalized.sort((a, b) => a.cy - b.cy || a.x0 - b.x0);

        const rows = [];
        for (const word of normalized) {
            let bestRow = null, bestScore = Infinity;
            for (let i = rows.length - 1; i >= Math.max(0, rows.length - 6); i--) {
                const row = rows[i];
                const yOverlap = Math.min(row.y1, word.y1) - Math.max(row.y0, word.y0);
                const minH = Math.min(row.medianH, word.h);
                const cyDiff = Math.abs(row.cy - word.cy);
                if ((yOverlap >= minH * 0.35 || cyDiff <= Math.max(medianH * 0.52, minH * 0.65)) && cyDiff < bestScore) {
                    bestScore = cyDiff;
                    bestRow = row;
                }
            }
            if (bestRow) {
                bestRow.words.push(word);
                bestRow.y0 = Math.min(bestRow.y0, word.y0);
                bestRow.y1 = Math.max(bestRow.y1, word.y1);
                bestRow.x0 = Math.min(bestRow.x0, word.x0);
                bestRow.x1 = Math.max(bestRow.x1, word.x1);
                bestRow.cy = bestRow.words.reduce((s, x) => s + x.cy, 0) / bestRow.words.length;
            } else {
                rows.push({ words: [word], x0: word.x0, y0: word.y0, x1: word.x1, y1: word.y1, cy: word.cy, medianH });
            }
        }

        rows.sort((a, b) => a.cy - b.cy);
        return rows.map((row, idx) => {
            row.words.sort((a, b) => a.x0 - b.x0);
            const meanConf = Math.round(row.words.reduce((s, w) => s + w.confidence, 0) / Math.max(1, row.words.length));
            return {
                index: idx,
                words: row.words,
                text: row.words.map(w => w.text).join(' '),
                meanConfidence: meanConf,
                bbox: { x0: row.x0, y0: row.y0, x1: row.x1, y1: row.y1 },
                cy: row.cy,
                height: Math.max(1, row.y1 - row.y0),
                imageWidth
            };
        });
    }

    function textLinesToPseudoRows(rawText, charWidth = 14, lineHeight = 28) {
        const lines = String(rawText || '').split(/\r?\n/);
        const words = [];
        lines.forEach((line, li) => {
            const regex = /\S+/g;
            let match;
            while ((match = regex.exec(line)) !== null) {
                const txt = match[0];
                const x0 = match.index * charWidth;
                const x1 = x0 + txt.length * charWidth;
                const y0 = li * lineHeight;
                words.push({ text: txt, confidence: 84, bbox: { x0, y0, x1, y1: y0 + Math.round(lineHeight * 0.72) } });
            }
        });
        const maxX = words.reduce((m, w) => Math.max(m, w.bbox.x1), 900);
        return clusterWordsIntoRows(words, Math.max(900, maxX + 40));
    }

    function normalizeHeaderTok(t) {
        return String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    }

    function detectBattingHeader(row) {
        const toks = row.words.map(w => ({ norm: normalizeHeaderTok(w.text), word: w }));
        const anchors = {};
        let hits = 0;
        for (const { norm, word } of toks) {
            if (/^(batter|batters|batsman|batsmen|batting)$/.test(norm)) { anchors.nameLabelX = word.x0; hits += 1.5; }
            else if ((norm === 'r' || norm === 'runs') && !anchors.r) { anchors.r = word.cx; hits += 1; }
            else if ((norm === 'b' || norm === 'balls') && !anchors.b) { anchors.b = word.cx; hits += 1; }
            else if ((norm === '4s' || norm === '4') && !anchors.fours) { anchors.fours = word.cx; hits += 1.3; }
            else if ((norm === '6s' || norm === '6') && !anchors.sixes) { anchors.sixes = word.cx; hits += 1.3; }
            else if (/^(sr|str|strikerate)$/.test(norm) && !anchors.sr) { anchors.sr = word.cx; hits += 1.5; }
        }
        const statCols = ['r', 'b', 'fours', 'sixes', 'sr'].filter(k => anchors[k] !== undefined);
        const ordered = statCols.every((k, i) => i === 0 || anchors[k] > anchors[statCols[i - 1]]);
        const hasBowlCols = toks.some(t => /^(bowler|bowlers|bowling|er|econ|eco|wd|nb|ov|overs)$/.test(t.norm));
        if (hasBowlCols) return null;
        if (statCols.length >= 3 && ordered && hits >= 3.3) {
            const firstStatX = Math.min(...statCols.map(k => anchors[k]));
            return {
                type: 'batting', rowIndex: row.index, anchors, statCols,
                nameBoundaryX: firstStatX - Math.max(18, row.imageWidth * 0.035),
                rawText: row.text
            };
        }
        return null;
    }

    function detectBowlingHeader(row) {
        const toks = row.words.map(w => ({ norm: normalizeHeaderTok(w.text), word: w }));
        const anchors = {};
        let hits = 0;
        for (const { norm, word } of toks) {
            if (/^(bowler|bowlers|bowling)$/.test(norm)) { anchors.nameLabelX = word.x0; hits += 1.5; }
            else if ((norm === 'o' || norm === 'ov' || norm === 'overs' || norm === '0') && !anchors.o && word.cx > row.imageWidth * 0.25) { anchors.o = word.cx; hits += 1.2; }
            else if ((norm === 'm' || norm === 'mdn' || norm === 'maidens') && !anchors.m && anchors.o !== undefined) { anchors.m = word.cx; hits += 1.1; }
            else if ((norm === 'r' || norm === 'runs') && !anchors.r && anchors.o !== undefined) { anchors.r = word.cx; hits += 1.0; }
            else if ((norm === 'w' || norm === 'wkts' || norm === 'wickets') && !anchors.w && anchors.o !== undefined) { anchors.w = word.cx; hits += 1.3; }
            else if (/^(er|econ|eco|economy|ec)$/.test(norm) && !anchors.er) { anchors.er = word.cx; hits += 1.6; }
            else if (/^(wd|wds|wides)$/.test(norm) && !anchors.wd) { anchors.wd = word.cx; hits += 1.1; }
            else if (/^(nb|nbs|noballs)$/.test(norm) && !anchors.nb) { anchors.nb = word.cx; hits += 1.1; }
            else if (/^(0s|dots)$/.test(norm) && !anchors.dots) { anchors.dots = word.cx; hits += 0.6; }
        }
        const hasBatCols = toks.some(t => /^(batter|batters|batsman|4s|6s|sr)$/.test(t.norm));
        if (hasBatCols) return null;
        const coreCols = ['o', 'm', 'r', 'w', 'er', 'wd', 'nb'].filter(k => anchors[k] !== undefined);
        const ordered = coreCols.every((k, i) => i === 0 || anchors[k] > anchors[coreCols[i - 1]]);
        if (coreCols.length >= 3 && ordered && (anchors.o !== undefined || anchors.er !== undefined || anchors.nameLabelX !== undefined) && hits >= 3.2) {
            const firstStatX = Math.min(...coreCols.map(k => anchors[k]));
            return {
                type: 'bowling', rowIndex: row.index, anchors, statCols: coreCols,
                nameBoundaryX: firstStatX - Math.max(18, row.imageWidth * 0.035),
                rawText: row.text
            };
        }
        return null;
    }

    function classifyNonPlayerLine(text) {
        const t = String(text || '').trim();
        const low = t.toLowerCase();
        if (!low) return { kind: 'noise' };
        if (/^(did not bat|yet to bat|dnb)\b/i.test(low)) return { kind: 'did_not_bat' };
        if (/^(fall of wickets|fow)\b/i.test(low)) return { kind: 'fow' };
        if (/^powerplay\b|^partnerships?\b/i.test(low)) return { kind: 'section_break' };
        if (/^extras\b/i.test(low)) {
            const m = t.match(/extras[^0-9]*(\d{1,3})/i);
            return { kind: 'extras', extrasRuns: m ? parseInt(m[1], 10) : null };
        }
        if (/^total\b/i.test(low)) {
            const m = t.match(/(\d{1,3})\s*[-\/]\s*(\d{1,2})(?:\s*\(\s*(\d{1,2}(?:\.[0-5])?))?/i);
            const mNoWkt = !m ? t.match(/total[^0-9]*(\d{1,3})\b/i) : null;
            return {
                kind: 'total',
                totalRuns: m ? parseInt(m[1], 10) : (mNoWkt ? parseInt(mNoWkt[1], 10) : null),
                totalWkts: m ? parseInt(m[2], 10) : null,
                totalOvers: m && m[3] ? parseFloat(m[3]) : null
            };
        }
        if (/^\d{1,3}\s*[-/]\s*\d{1,2}\s*\(/.test(low)) return { kind: 'fow_entry' };
        if (/^\(?\s*(?:b|lb|w|nb|wd|p)\s+\d+/i.test(low)) return { kind: 'extras_detail' };
        if (/^(scorecard|summary|commentary|info|live|squads|highlights|overs|graphs|fantasy|stats|won by|match tied|super over|no result|innings break)$/i.test(low)) return { kind: 'noise' };
        if (/^(?:ind|aus|eng|pak|nz|sa|wi|sl|ban|afg|mi|csk|rcb|kkr|srh|dc|rr|pbks|lsg|gt)\s+\d{1,3}[/-]\d{1,2}/i.test(low)) return { kind: 'scoreboard_banner' };
        return null;
    }

    function isDismissalText(text) {
        const low = String(text || '').trim().toLowerCase();
        if (!low) return false;
        return /^(not\s*out|retired\s*(hurt|out|not\s*out)|run\s*out|hit\s*wicket|handled\s*the\s*ball|obstructing|timed\s*out|absent\s*hurt|lbw\b|st\s+|c\s*&\s*b\b|c\s+[^0-9]+?\s+b\s+|c\s+[a-z]|b\s+[a-z])/i.test(low);
    }

    function parseDismissalLine(rawLine) {
        const raw = String(rawLine || '').trim();
        const low = raw.toLowerCase();
        if (!low) return null;
        if (/\bnot\s*out\b|\bbatting\b/i.test(low)) return { dismissalMode: 'not_out', status: 'not_out', bowler: '', dismissalText: 'not out' };
        if (/\bretired\s*hurt\b/i.test(low)) return { dismissalMode: 'retired_hurt', status: 'retired_hurt', bowler: '', dismissalText: 'retired hurt' };
        if (/\brun\s*out\b/i.test(low)) return { dismissalMode: 'run_out', status: 'out', runOut: true, bowler: '', dismissalText: raw };

        const cleanBowler = (s) => String(s || '').replace(/[†*•→←›>()]/g, '').replace(/[^A-Za-z .'-]/g, ' ').replace(/\s+/g, ' ').trim();
        let m = raw.match(/\bc\s*(?:&|and)\s*b\s+([A-Za-z][A-Za-z .'-]{1,34})/i);
        if (m) return { dismissalMode: 'out', status: 'out', bowler: cleanBowler(m[1]), dismissalText: raw };
        m = raw.match(/\bc\s+[A-Za-z† .'-]{1,34}?\s+b\s+([A-Za-z][A-Za-z .'-]{1,34})/i);
        if (m) return { dismissalMode: 'out', status: 'out', bowler: cleanBowler(m[1]), dismissalText: raw };
        m = raw.match(/\bst\s+[A-Za-z† .'-]{1,34}?\s+b\s+([A-Za-z][A-Za-z .'-]{1,34})/i);
        if (m) return { dismissalMode: 'out', status: 'out', bowler: cleanBowler(m[1]), dismissalText: raw };
        m = raw.match(/\b(?:lbw\s+|hit\s*wicket\s+)?b\s+([A-Za-z][A-Za-z .'-]{1,34})/i);
        if (m) return { dismissalMode: 'out', status: 'out', bowler: cleanBowler(m[1]), dismissalText: raw };
        if (isDismissalText(raw)) return { dismissalMode: 'out', status: 'out', bowler: '', dismissalText: raw };
        return null;
    }

    function extractAndValidatePlayerName(nameWords, knownRoster = []) {
        if (!Array.isArray(nameWords) || nameWords.length === 0) {
            return {
                name: '', rawName: '', confidence: 0, tier: 'low', uncertainName: true,
                isCaptain: false, isKeeper: false, hasNotOutStar: false, suggestions: [], issues: ['Player name missing']
            };
        }

        const keptWords = [];
        for (let i = 0; i < nameWords.length; i++) {
            const w = nameWords[i];
            if (i > 0) {
                const prev = nameWords[i - 1];
                const gap = w.x0 - prev.x1;
                const avgH = Math.max(10, (w.h + prev.h) * 0.5);
                if (gap > avgH * 3.2 && /^(c|b|lbw|st|not|out|run|sub|imp|\d+)$/i.test(w.text)) break;
            }
            keptWords.push(w);
        }

        const rawJoined = keptWords.map(w => w.text).join(' ').trim();
        const meanOcrConf = keptWords.reduce((s, w) => s + w.confidence, 0) / Math.max(1, keptWords.length);

        const isCaptain = /\(\s*c\s*(?:&|\/)?\s*(?:wk)?\s*\)/i.test(rawJoined);
        const isKeeper = /\(\s*(?:c\s*(?:&|\/)\s*)?wk\s*\)|†/i.test(rawJoined);
        const hasNotOutStar = /\*$/.test(rawJoined);

        let cleaned = rawJoined
            .replace(/\(\s*(?:c\s*&\s*wk|c\/wk|c|wk|sub|imp|impact|rp)\s*\)/gi, ' ')
            .replace(/[†*•→←›<>|]+/g, ' ')
            .replace(/\s+(?:il|li|l|i)$/i, (m) => (rawJoined.length > 8 ? '' : m))
            .replace(/[^A-Za-z .'-]/g, ' ')
            .replace(/\s+/g, ' ')
            .replace(/^[\s.'-]+|[\s-]+$/g, '')
            .trim();

        cleaned = cleaned.replace(/\b([A-Za-z])\s*\.\s*/g, '$1. ').replace(/\s+/g, ' ').trim();

        const issues = [];
        let conf = meanOcrConf;

        const rawWithoutTags = rawJoined.replace(/\([^)]*\)/g, '').trim();
        if (/[0-9]/.test(rawWithoutTags)) {
            issues.push(`Digits detected inside name text ("${rawWithoutTags}")`);
            conf -= 28;
        }
        if (/^(c\s+|b\s+|lbw\b|st\s+|run\s*out\b|not\s*out\b)/i.test(cleaned)) {
            issues.push('Possible dismissal text merged into player name');
            conf -= 35;
        }
        const alphaOnly = cleaned.replace(/[^A-Za-z]/g, '');
        if (alphaOnly.length < 3) {
            issues.push('Name is too short or fragmented');
            conf -= 35;
        } else if (cleaned.length > 36) {
            issues.push('Unusually long name — check for merged players');
            conf -= 22;
        }

        if (/^(batter|batters|batsman|bowler|bowlers|bowling|extras|total|did not bat|fall of wickets|fow|powerplay|overs|scorecard)$/i.test(cleaned)) {
            return {
                name: '', rawName: rawJoined, confidence: 0, tier: 'low', uncertainName: true,
                isCaptain, isKeeper, hasNotOutStar, suggestions: [], issues: ['Header/metadata word rejected']
            };
        }

        const suggestions = [];
        const cleanKey = normalizePlayerKey(cleaned);
        if (Array.isArray(knownRoster) && knownRoster.length > 0 && cleanKey.length >= 3) {
            const scoredRoster = knownRoster.map(rName => {
                const rKey = normalizePlayerKey(rName);
                if (!rKey) return null;
                const dist = levenshtein(cleanKey, rKey);
                const sim = 1 - (dist / Math.max(cleanKey.length, rKey.length));
                return { name: rName, dist, sim };
            }).filter(Boolean).sort((a, b) => b.sim - a.sim || a.dist - b.dist);

            if (scoredRoster.some(x => x.dist === 0)) {
                conf = Math.min(99, conf + 8);
            } else {
                const closeMatches = scoredRoster.filter(x => x.sim >= 0.72 && x.dist <= 3).slice(0, 3);
                if (closeMatches.length >= 2 && closeMatches[0].sim - closeMatches[1].sim < 0.08) {
                    issues.push(`Similar players in roster (${closeMatches.map(c => c.name).join(' / ')}) — verify exact player`);
                    conf = Math.min(conf, 74);
                } else if (closeMatches.length === 1 && conf < 82) {
                    issues.push(`Verify spelling (closest known: ${closeMatches[0].name})`);
                }
                closeMatches.forEach(c => suggestions.push(c.name));
            }
        }

        conf = Math.max(0, Math.min(100, Math.round(conf)));
        const uncertainName = conf < 72 || issues.some(msg => /merged|too short|Digits|Similar/i.test(msg));
        return {
            name: cleaned, rawName: rawJoined, confidence: conf,
            tier: tierFromScore(conf, uncertainName && conf < CONF_MED),
            uncertainName, isCaptain, isKeeper, hasNotOutStar, suggestions, issues
        };
    }

    function extractNumericTokensFromRow(row, minStatX = 0) {
        const out = [];
        for (let i = 0; i < row.words.length; i++) {
            const w = row.words[i];
            if (w.cx < minStatX) continue;
            const parsed = parseNumericCellToken(w.text, true);
            if (parsed) out.push({ wordIndex: i, word: w, ...parsed });
        }
        return out;
    }

    function mapTokensByHeaderAnchors(numTokens, header) {
        const slots = {};
        const anchors = header.anchors;
        const colNames = header.statCols;
        if (!colNames || colNames.length === 0) return { slots, alignmentScore: 0 };

        const xs = colNames.map(c => anchors[c]).sort((a, b) => a - b);
        const diffs = [];
        for (let i = 1; i < xs.length; i++) diffs.push(xs[i] - xs[i - 1]);
        const avgPitch = diffs.length ? (diffs.reduce((a, b) => a + b, 0) / diffs.length) : 70;
        const maxSnapDist = Math.max(28, avgPitch * 0.62);

        for (const tok of numTokens) {
            let bestCol = null, bestDist = Infinity;
            for (const col of colNames) {
                const dist = Math.abs(tok.word.cx - anchors[col]);
                if (dist < bestDist && dist <= maxSnapDist) {
                    bestDist = dist;
                    bestCol = col;
                }
            }
            if (bestCol && (!slots[bestCol] || bestDist < slots[bestCol]._dist)) {
                slots[bestCol] = { ...tok, _dist: bestDist };
            }
        }

        const matched = Object.values(slots);
        const distRatioSum = matched.reduce((s, m) => s + Math.max(0, 1 - (m._dist / maxSnapDist)), 0);
        return { slots, alignmentScore: matched.length ? Math.round((distRatioSum / matched.length) * 100) : 0 };
    }

    function extractTrailingNumericCluster(row) {
        const words = row.words;
        const cluster = [];
        let cutIndex = words.length;
        for (let i = words.length - 1; i >= 0; i--) {
            const raw = words[i].text;
            if (/^[<>→←•*›]+$/.test(raw)) { cutIndex = i; continue; }
            const parsed = parseNumericCellToken(raw, true);
            if (parsed) {
                cluster.unshift({ wordIndex: i, word: words[i], ...parsed });
                cutIndex = i;
                if (cluster.length >= 8) break;
            } else if (cluster.length > 0) {
                break;
            }
        }
        return { cluster, nameWords: words.slice(0, cutIndex) };
    }

    function validateBatterCandidate(cand) {
        const issues = [];
        let mathBonus = 0, hasCriticalError = false;
        const r = cand.r?.value, b = cand.b?.value, f4 = cand.fours?.value, s6 = cand.sixes?.value, srOcr = cand.sr?.value;
        const rOk = Number.isInteger(r) && r >= 0 && r <= 400;
        const bOk = Number.isInteger(b) && b >= 0 && b <= 400;
        const f4Ok = f4 === null || f4 === undefined || (Number.isInteger(f4) && f4 >= 0 && f4 <= 70);
        const s6Ok = s6 === null || s6 === undefined || (Number.isInteger(s6) && s6 >= 0 && s6 <= 50);

        if (!rOk) { issues.push(`Invalid batter runs (${r})`); hasCriticalError = true; }
        if (!bOk) { issues.push(`Invalid balls faced (${b})`); hasCriticalError = true; }
        if (!f4Ok) { issues.push(`Invalid 4s (${f4})`); hasCriticalError = true; }
        if (!s6Ok) { issues.push(`Invalid 6s (${s6})`); hasCriticalError = true; }

        let boundaryValid = true;
        if (rOk && Number.isInteger(f4) && Number.isInteger(s6)) {
            const bRuns = f4 * 4 + s6 * 6;
            if (bRuns > r) {
                boundaryValid = false; hasCriticalError = true;
                issues.push(`Boundary overflow: ${f4}x4 + ${s6}x6 = ${bRuns} > ${r} runs`);
            } else mathBonus += 6;
        }
        if (bOk && b > 0 && Number.isInteger(f4) && Number.isInteger(s6) && (f4 + s6 > b)) {
            boundaryValid = false; hasCriticalError = true;
            issues.push(`Boundaries (${f4 + s6}) exceed balls faced (${b})`);
        }

        let srValid = null, possibleSwapRB = false;
        const expectedSR = (rOk && bOk && b > 0) ? computeExpectedSR(r, b) : 0;
        if (rOk && bOk && srOcr !== null && srOcr !== undefined && Number.isFinite(srOcr)) {
            const tol = Math.max(0.7, expectedSR * 0.008);
            srValid = b === 0 ? Math.abs(srOcr) <= 0.5 : Math.abs(expectedSR - srOcr) <= tol;
            if (srValid) {
                mathBonus += 16;
            } else {
                if (r > 0) {
                    const swappedSR = computeExpectedSR(b, r);
                    if (Math.abs(swappedSR - srOcr) <= Math.max(0.7, swappedSR * 0.008)) {
                        possibleSwapRB = true; hasCriticalError = true;
                        issues.push(`Possible Runs/Balls swap: OCR R=${r}, B=${b}, SR=${srOcr} matches (${b}/${r})×100 = ${swappedSR}`);
                    }
                }
                if (!possibleSwapRB) {
                    hasCriticalError = true;
                    issues.push(`SR mismatch: (${r}/${b})×100 = ${expectedSR.toFixed(2)}, OCR read ${srOcr}`);
                }
            }
        }

        return { valid: !hasCriticalError, srValid, boundaryValid, possibleSwapRB, expectedSR, mathBonus, issues };
    }

    function validateBowlerCandidate(cand, format = 'T20') {
        const issues = [];
        let mathBonus = 0, hasCriticalError = false;
        const oRaw = cand.o?.value, m = cand.m?.value, r = cand.r?.value, w = cand.w?.value;
        const erOcr = cand.er?.value, wd = cand.wd?.value, nb = cand.nb?.value;

        const ovParsed = parseCricketOvers(oRaw);
        if (!ovParsed.valid || ovParsed.totalBalls <= 0) {
            hasCriticalError = true; issues.push(ovParsed.reason || `Invalid overs (${oRaw})`);
        } else if (ovParsed.whole > 50) {
            hasCriticalError = true; issues.push(`Overs (${ovParsed.display}) exceed realistic limit`);
        } else if (format === 'T20' && ovParsed.actualOvers > 4.001) {
            issues.push(`Overs (${ovParsed.display}) exceed 4-over T20 spell limit — verify format/value`);
        } else {
            mathBonus += 6;
        }

        const rOk = Number.isInteger(r) && r >= 0 && r <= 200;
        const wOk = Number.isInteger(w) && w >= 0 && w <= 10;
        const mOk = m === null || m === undefined || (Number.isInteger(m) && m >= 0 && m <= 20);

        if (!rOk) { hasCriticalError = true; issues.push(`Invalid runs conceded (${r})`); }
        if (!wOk) { hasCriticalError = true; issues.push(`Invalid wickets (${w})`); }
        if (!mOk) { hasCriticalError = true; issues.push(`Invalid maidens (${m})`); }
        if (ovParsed.valid && mOk && Number.isInteger(m) && m > ovParsed.whole) {
            hasCriticalError = true; issues.push(`Maidens (${m}) cannot exceed completed overs (${ovParsed.whole})`);
        }
        if (wd !== null && wd !== undefined && (!Number.isInteger(wd) || wd < 0 || wd > 30)) issues.push(`Check wides (${wd})`);
        if (nb !== null && nb !== undefined && (!Number.isInteger(nb) || nb < 0 || nb > 20)) issues.push(`Check no-balls (${nb})`);
        if (rOk && Number.isInteger(wd) && Number.isInteger(nb) && (wd + nb) > r) {
            hasCriticalError = true; issues.push(`Wides + No-balls (${wd + nb}) exceed runs conceded (${r})`);
        }

        let erValid = null;
        const expectedER = (ovParsed.valid && ovParsed.actualOvers > 0 && rOk) ? +(r / ovParsed.actualOvers).toFixed(2) : null;
        if (expectedER !== null && erOcr !== null && erOcr !== undefined && Number.isFinite(erOcr)) {
            erValid = Math.abs(expectedER - erOcr) <= 0.18;
            if (erValid) mathBonus += 18;
            else {
                hasCriticalError = true;
                issues.push(`Economy mismatch: ${r} / ${ovParsed.display} ov (${ovParsed.actualOvers.toFixed(2)} actual) = ${expectedER.toFixed(2)}, OCR read ${erOcr}`);
            }
        }
        return { valid: !hasCriticalError, erValid, oversParsed: ovParsed, expectedER, mathBonus, issues };
    }

    function buildBattingCandidate(row, header, knownBatRoster) {
        let slots = {}, alignmentScore = 70, nameWords = [];
        if (header && header.type === 'batting') {
            const mapped = mapTokensByHeaderAnchors(extractNumericTokensFromRow(row, header.nameBoundaryX), header);
            slots = mapped.slots; alignmentScore = mapped.alignmentScore;
            nameWords = row.words.filter(w => w.cx < header.nameBoundaryX);
        } else {
            const { cluster, nameWords: nw } = extractTrailingNumericCluster(row);
            nameWords = nw;
            if (cluster.length >= 4) {
                const lastIsRate = cluster.length >= 5 && cluster[cluster.length - 1].hasDot;
                const core = lastIsRate ? cluster.slice(0, -1) : cluster.slice(0, 4);
                if (core.length >= 4) { slots.r = core[0]; slots.b = core[1]; slots.fours = core[2]; slots.sixes = core[3]; }
                if (lastIsRate) slots.sr = cluster[cluster.length - 1];
                else if (cluster.length >= 5) slots.sr = cluster[4];
                alignmentScore = 66;
            }
        }
        if (!slots.r || !slots.b || slots.r.hasDot || slots.b.hasDot) return null;

        const nameInfo = extractAndValidatePlayerName(nameWords, knownBatRoster);
        const toInt = (s) => (s && Number.isFinite(s.value) ? Math.round(s.value) : null);
        const toFloat = (s) => (s && Number.isFinite(s.value) ? +s.value.toFixed(2) : null);
        const cellConf = (s, base = 75) => {
            if (!s) return 45;
            let c = s.word ? s.word.confidence : base;
            if (s.repaired) c -= 10;
            return Math.max(0, Math.min(100, Math.round(c * 0.72 + alignmentScore * 0.28)));
        };

        const cand = {
            role: 'batter', rowIndex: row.index, bbox: row.bbox, rawRowText: row.text, alignmentScore, nameInfo,
            r: makeField(toInt(slots.r), cellConf(slots.r), slots.r?.raw),
            b: makeField(toInt(slots.b), cellConf(slots.b), slots.b?.raw),
            fours: makeField(slots.fours ? toInt(slots.fours) : 0, slots.fours ? cellConf(slots.fours) : 55, slots.fours?.raw),
            sixes: makeField(slots.sixes ? toInt(slots.sixes) : 0, slots.sixes ? cellConf(slots.sixes) : 55, slots.sixes?.raw),
            sr: makeField(slots.sr ? toFloat(slots.sr) : null, slots.sr ? cellConf(slots.sr) : 65, slots.sr?.raw),
            dismissal: {
                dismissalMode: nameInfo.hasNotOutStar ? 'not_out' : 'out',
                status: nameInfo.hasNotOutStar ? 'not_out' : 'out',
                dismissedBy: '',
                dismissalText: nameInfo.hasNotOutStar ? 'not out' : '',
                confidence: nameInfo.hasNotOutStar ? 88 : 70
            }
        };

        const validation = validateBatterCandidate(cand);
        cand.validation = validation;

        if (validation.srValid === true) {
            cand.r = makeField(cand.r.value, Math.min(99, cand.r.confidence + 12), cand.r.rawOcr);
            cand.b = makeField(cand.b.value, Math.min(99, cand.b.confidence + 12), cand.b.rawOcr);
            if (cand.sr.value !== null) cand.sr = makeField(cand.sr.value, Math.min(99, cand.sr.confidence + 12), cand.sr.rawOcr);
        } else if (validation.srValid === false) {
            cand.r = makeField(cand.r.value, Math.min(54, cand.r.confidence), cand.r.rawOcr, validation.issues, true);
            cand.b = makeField(cand.b.value, Math.min(54, cand.b.confidence), cand.b.rawOcr, validation.issues, true);
            if (cand.sr.value !== null) cand.sr = makeField(cand.sr.value, Math.min(52, cand.sr.confidence), cand.sr.rawOcr, validation.issues, true);
        }
        if (!validation.boundaryValid) {
            cand.fours = makeField(cand.fours.value, Math.min(50, cand.fours.confidence), cand.fours.rawOcr, validation.issues, true);
            cand.sixes = makeField(cand.sixes.value, Math.min(50, cand.sixes.confidence), cand.sixes.rawOcr, validation.issues, true);
        }
        if (cand.sr.value === null && cand.r.value !== null && cand.b.value !== null) {
            cand.sr = makeField(validation.expectedSR, Math.min(cand.r.confidence, cand.b.confidence), 'calculated');
        }

        const fieldConfs = [nameInfo.confidence, cand.r.confidence, cand.b.confidence, cand.fours.confidence, cand.sixes.confidence];
        cand.overallConfidence = Math.round(fieldConfs.reduce((a, b2) => a + b2, 0) / fieldConfs.length);
        cand.tier = tierFromScore(Math.min(cand.overallConfidence, nameInfo.uncertainName ? 58 : 100), !validation.valid || nameInfo.uncertainName);

        let hypScore = 0;
        if (header?.type === 'batting') hypScore += 35;
        if (validation.srValid === true) hypScore += 38;
        if (validation.srValid === false) hypScore -= 20;
        if (validation.boundaryValid && validation.valid) hypScore += 14;
        if (!validation.valid) hypScore -= 25;
        if (cand.sr.value !== null && cand.sr.value >= 25) hypScore += 8;
        cand.hypothesisScore = hypScore;
        return cand;
    }

    function buildBowlingCandidate(row, header, knownBowlRoster, format = 'T20') {
        let slots = {}, alignmentScore = 70, nameWords = [];
        if (header && header.type === 'bowling') {
            const mapped = mapTokensByHeaderAnchors(extractNumericTokensFromRow(row, header.nameBoundaryX), header);
            slots = mapped.slots; alignmentScore = mapped.alignmentScore;
            nameWords = row.words.filter(w => w.cx < header.nameBoundaryX);
        } else {
            const { cluster, nameWords: nw } = extractTrailingNumericCluster(row);
            nameWords = nw;
            if (cluster.length >= 4) {
                slots.o = cluster[0]; slots.m = cluster[1]; slots.r = cluster[2]; slots.w = cluster[3];
                if (cluster.length >= 5) slots.er = cluster[4];
                if (cluster.length >= 6) slots.wd = cluster[5];
                if (cluster.length >= 7) slots.nb = cluster[6];
                alignmentScore = 66;
            }
        }
        if (!slots.o || !slots.r || !slots.w || slots.r.hasDot || slots.w.hasDot) return null;

        const nameInfo = extractAndValidatePlayerName(nameWords, knownBowlRoster);
        const toInt = (s) => (s && Number.isFinite(s.value) ? Math.round(s.value) : null);
        const toFloat = (s) => (s && Number.isFinite(s.value) ? +s.value.toFixed(2) : null);
        const cellConf = (s, base = 75) => {
            if (!s) return 45;
            let c = s.word ? s.word.confidence : base;
            if (s.repaired) c -= 10;
            return Math.max(0, Math.min(100, Math.round(c * 0.72 + alignmentScore * 0.28)));
        };

        const cand = {
            role: 'bowler', rowIndex: row.index, bbox: row.bbox, rawRowText: row.text, alignmentScore, nameInfo,
            o: makeField(slots.o.str || String(slots.o.value), cellConf(slots.o), slots.o?.raw),
            m: makeField(slots.m ? toInt(slots.m) : 0, slots.m ? cellConf(slots.m) : 60, slots.m?.raw),
            r: makeField(toInt(slots.r), cellConf(slots.r), slots.r?.raw),
            w: makeField(toInt(slots.w), cellConf(slots.w), slots.w?.raw),
            er: makeField(slots.er ? toFloat(slots.er) : null, slots.er ? cellConf(slots.er) : 65, slots.er?.raw),
            wd: slots.wd ? makeField(toInt(slots.wd), cellConf(slots.wd), slots.wd?.raw) : null,
            nb: slots.nb ? makeField(toInt(slots.nb), cellConf(slots.nb), slots.nb?.raw) : null,
            dismissals: []
        };

        const validation = validateBowlerCandidate(cand, format);
        cand.validation = validation;

        if (validation.oversParsed.valid) {
            cand.o = makeField(validation.oversParsed.notation, validation.erValid === true ? Math.min(99, cand.o.confidence + 12) : cand.o.confidence, cand.o.rawOcr);
        } else {
            cand.o = makeField(cand.o.value, Math.min(45, cand.o.confidence), cand.o.rawOcr, validation.issues, true);
        }
        if (validation.erValid === true) {
            cand.r = makeField(cand.r.value, Math.min(99, cand.r.confidence + 12), cand.r.rawOcr);
            if (cand.er.value !== null) cand.er = makeField(cand.er.value, Math.min(99, cand.er.confidence + 12), cand.er.rawOcr);
        } else if (validation.erValid === false) {
            cand.o = makeField(cand.o.value, Math.min(54, cand.o.confidence), cand.o.rawOcr, validation.issues, true);
            cand.r = makeField(cand.r.value, Math.min(54, cand.r.confidence), cand.r.rawOcr, validation.issues, true);
            if (cand.er.value !== null) cand.er = makeField(cand.er.value, Math.min(52, cand.er.confidence), cand.er.rawOcr, validation.issues, true);
        }
        if (!validation.valid && validation.issues.some(msg => /wickets/i.test(msg))) {
            cand.w = makeField(cand.w.value, Math.min(45, cand.w.confidence), cand.w.rawOcr, validation.issues, true);
        }
        if (cand.er.value === null && validation.expectedER !== null) {
            cand.er = makeField(validation.expectedER, Math.min(cand.o.confidence, cand.r.confidence), 'calculated');
        }

        const fieldConfs = [nameInfo.confidence, cand.o.confidence, cand.m.confidence, cand.r.confidence, cand.w.confidence];
        cand.overallConfidence = Math.round(fieldConfs.reduce((a, b2) => a + b2, 0) / fieldConfs.length);
        cand.tier = tierFromScore(Math.min(cand.overallConfidence, nameInfo.uncertainName ? 58 : 100), !validation.valid || nameInfo.uncertainName);

        let hypScore = 0;
        if (header?.type === 'bowling') hypScore += 35;
        if (validation.erValid === true) hypScore += 42;
        if (validation.erValid === false) hypScore -= 22;
        if (slots.o.hasDot && validation.oversParsed.valid) hypScore += 22;
        if (validation.oversParsed.valid && validation.oversParsed.actualOvers <= (format === 'T20' ? 4 : 10)) hypScore += 8;
        if (cand.er.value !== null && cand.er.value <= 24) hypScore += 8;
        if (cand.wd || cand.nb) hypScore += 10;
        if (!validation.valid) hypScore -= 28;
        cand.hypothesisScore = hypScore;
        return cand;
    }

    function parseLayoutToScorecard(ocrLayout, options = {}) {
        const { scanMode = 'auto', format = 'T20', knownBatRoster = [], knownBowlRoster = [] } = options;
        const rows = (Array.isArray(ocrLayout?.words) && ocrLayout.words.length > 0)
            ? clusterWordsIntoRows(ocrLayout.words, ocrLayout.imageWidth || 1000)
            : textLinesToPseudoRows(ocrLayout?.rawText || '');

        const batters = [], bowlers = [], headersDetected = [];
        const dismissalByBowler = new Map();
        const metadata = { extrasRuns: null, totalRuns: null, totalWkts: null, totalOvers: null, didNotBatDetected: false, fowDetected: false };

        let activeHeader = null;
        let activeSection = scanMode === 'bowl' ? 'bowling' : (scanMode === 'bat' ? 'batting' : 'unknown');
        let inFooterIgnore = false, lastBatter = null, awaitingDismissalTail = false;

        const rowGaps = [];
        for (let i = 1; i < rows.length; i++) {
            const g = rows[i].bbox.y0 - rows[i - 1].bbox.y1;
            if (g > 0 && g < rows[i].height * 3) rowGaps.push(g);
        }
        rowGaps.sort((a, b) => a - b);
        const medianRowGap = rowGaps.length ? rowGaps[Math.floor(rowGaps.length * 0.5)] : 12;

        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];

            const batHdr = detectBattingHeader(row);
            if (batHdr) {
                activeHeader = batHdr; activeSection = 'batting'; inFooterIgnore = false;
                lastBatter = null; awaitingDismissalTail = false; headersDetected.push(batHdr);
                continue;
            }
            const bowlHdr = detectBowlingHeader(row);
            if (bowlHdr) {
                activeHeader = bowlHdr; activeSection = 'bowling'; inFooterIgnore = false;
                lastBatter = null; awaitingDismissalTail = false; headersDetected.push(bowlHdr);
                continue;
            }

            const nonPlayer = classifyNonPlayerLine(row.text);
            if (nonPlayer) {
                if (nonPlayer.kind === 'extras') { if (nonPlayer.extrasRuns !== null) metadata.extrasRuns = nonPlayer.extrasRuns; lastBatter = null; awaitingDismissalTail = false; continue; }
                if (nonPlayer.kind === 'total') {
                    if (nonPlayer.totalRuns !== null) metadata.totalRuns = nonPlayer.totalRuns;
                    if (nonPlayer.totalWkts !== null) metadata.totalWkts = nonPlayer.totalWkts;
                    if (nonPlayer.totalOvers !== null) metadata.totalOvers = nonPlayer.totalOvers;
                    lastBatter = null; awaitingDismissalTail = false; continue;
                }
                if (nonPlayer.kind === 'did_not_bat' || nonPlayer.kind === 'fow' || nonPlayer.kind === 'section_break') {
                    if (nonPlayer.kind === 'did_not_bat') metadata.didNotBatDetected = true;
                    if (nonPlayer.kind === 'fow') metadata.fowDetected = true;
                    inFooterIgnore = true; lastBatter = null; awaitingDismissalTail = false; continue;
                }
                continue;
            }

            if (inFooterIgnore) {
                if (scanMode !== 'bat') {
                    const rescueBowl = buildBowlingCandidate(row, null, knownBowlRoster, format);
                    if (rescueBowl && rescueBowl.validation.valid && rescueBowl.validation.erValid === true && rescueBowl.nameInfo.name) {
                        inFooterIgnore = false; activeSection = 'bowling'; bowlers.push(rescueBowl);
                    }
                }
                continue;
            }

            if (lastBatter && (isDismissalText(row.text) || (awaitingDismissalTail && /^[A-Za-z .'-]{2,28}$/.test(row.text.trim())))) {
                const combined = awaitingDismissalTail ? `${lastBatter.dismissal.dismissalText} ${row.text}`.trim() : row.text;
                const dInfo = parseDismissalLine(combined);
                if (dInfo) {
                    lastBatter.dismissal = {
                        dismissalMode: dInfo.dismissalMode, status: dInfo.status,
                        runOut: !!dInfo.runOut, retiredHurt: dInfo.dismissalMode === 'retired_hurt',
                        dismissedBy: dInfo.bowler || lastBatter.dismissal.dismissedBy || '',
                        dismissalText: dInfo.dismissalText || combined, confidence: row.meanConfidence
                    };
                    if (dInfo.bowler) {
                        const bk = normalizePlayerKey(dInfo.bowler);
                        if (bk) {
                            if (!dismissalByBowler.has(bk)) dismissalByBowler.set(bk, []);
                            if (!dismissalByBowler.get(bk).includes(lastBatter.nameInfo.name)) dismissalByBowler.get(bk).push(lastBatter.nameInfo.name);
                        }
                    }
                    awaitingDismissalTail = /\bb\s+[A-Za-z]+$/i.test(combined) && !/\)/.test(combined);
                    continue;
                }
            }
            awaitingDismissalTail = false;

            const batCand = scanMode === 'bowl' ? null : buildBattingCandidate(row, activeHeader?.type === 'batting' ? activeHeader : null, knownBatRoster);
            const bowlCand = scanMode === 'bat' ? null : buildBowlingCandidate(row, activeHeader?.type === 'bowling' ? activeHeader : null, knownBowlRoster, format);

            const tryAttachSplitNameAbove = (cand) => {
                if (!cand || cand.nameInfo.name || i === 0) return;
                const prevRow = rows[i - 1];
                const prevGap = row.bbox.y0 - prevRow.bbox.y1;
                if (prevGap > Math.max(24, medianRowGap * 1.9)) return;
                if (isDismissalText(prevRow.text) || classifyNonPlayerLine(prevRow.text) || detectBattingHeader(prevRow) || detectBowlingHeader(prevRow)) return;
                if (extractNumericTokensFromRow(prevRow, 0).length >= 2) return;
                const recovered = extractAndValidatePlayerName(prevRow.words, cand.role === 'bowler' ? knownBowlRoster : knownBatRoster);
                if (recovered.name) {
                    cand.nameInfo = recovered;
                    cand.nameInfo.issues.push('Recovered name from line above — verify');
                    cand.nameInfo.confidence = Math.min(cand.nameInfo.confidence, 78);
                    cand.nameInfo.tier = tierFromScore(cand.nameInfo.confidence, cand.nameInfo.uncertainName);
                }
            };
            tryAttachSplitNameAbove(batCand);
            tryAttachSplitNameAbove(bowlCand);

            if (batCand && i + 1 < rows.length && isDismissalText(rows[i + 1].text)) batCand.hypothesisScore += 28;

            let chosen = null;
            if (batCand && bowlCand) {
                if (scanMode === 'bat') chosen = batCand;
                else if (scanMode === 'bowl') chosen = bowlCand;
                else {
                    const batTotal = batCand.hypothesisScore + (activeSection === 'batting' ? 12 : 0);
                    const bowlTotal = bowlCand.hypothesisScore + (activeSection === 'bowling' ? 12 : 0);
                    chosen = bowlTotal > batTotal ? bowlCand : batCand;
                }
            } else {
                chosen = batCand || bowlCand;
            }

            if (!chosen) {
                const hasStats = extractNumericTokensFromRow(row, 0).length >= 2;
                const prevPlayer = activeSection === 'bowling' ? bowlers[bowlers.length - 1] : batters[batters.length - 1];
                if (!hasStats && prevPlayer && !isDismissalText(row.text)) {
                    const yGap = row.bbox.y0 - prevPlayer.bbox.y1;
                    const xAligned = Math.abs(row.bbox.x0 - prevPlayer.bbox.x0) <= Math.max(45, row.imageWidth * 0.08);
                    const cleanTail = row.text.replace(/[^A-Za-z .'-]/g, '').trim();
                    if (yGap >= -4 && yGap <= Math.max(16, medianRowGap * 1.15) && xAligned && /^[A-Za-z][A-Za-z'-]{1,18}$/.test(cleanTail) && prevPlayer.nameInfo.name.split(/\s+/).length <= 2) {
                        prevPlayer.nameInfo.name = `${prevPlayer.nameInfo.name} ${cleanTail}`.trim();
                        prevPlayer.nameInfo.rawName = `${prevPlayer.nameInfo.rawName} ${row.text}`.trim();
                        prevPlayer.bbox.y1 = Math.max(prevPlayer.bbox.y1, row.bbox.y1);
                        continue;
                    }
                }
                continue;
            }

            if (!chosen.nameInfo.name) continue;
            if (chosen.role === 'batter') {
                batters.push(chosen);
                lastBatter = chosen;
                if (activeSection === 'unknown') activeSection = 'batting';
            } else {
                bowlers.push(chosen);
                lastBatter = null;
                if (activeSection === 'unknown') activeSection = 'bowling';
            }
        }

        const inningsWarnings = [];
        bowlers.forEach(bw => {
            const bk = normalizePlayerKey(bw.nameInfo.name);
            let linked = dismissalByBowler.get(bk) || [];
            if (linked.length === 0 && bk.length >= 4) {
                const parts = bw.nameInfo.name.toLowerCase().split(/\s+/).filter(Boolean);
                const surname = parts[parts.length - 1] || '';
                const sameSurnameCount = bowlers.filter(o => (o.nameInfo.name.toLowerCase().split(/\s+/).filter(Boolean).pop() || '') === surname).length;
                if (surname.length >= 4 && sameSurnameCount === 1) {
                    for (const [dk, vList] of dismissalByBowler.entries()) {
                        if (dk.endsWith(surname)) { linked = vList; break; }
                    }
                }
            }
            if (linked.length > 0) {
                bw.dismissals = [...new Set(linked)];
                if (Number.isInteger(bw.w.value) && linked.length > bw.w.value) {
                    inningsWarnings.push(`Bowler "${bw.nameInfo.name}" has W=${bw.w.value} but ${linked.length} batting dismissals list them.`);
                }
            }
        });

        if (metadata.totalRuns !== null && batters.length >= 2 && metadata.extrasRuns !== null) {
            const batSum = batters.reduce((s, b) => s + (Number(b.r.value) || 0), 0);
            const diff = metadata.totalRuns - (batSum + metadata.extrasRuns);
            if (Math.abs(diff) > 0) {
                inningsWarnings.push(`Runs sum check: Batters (${batSum}) + Extras (${metadata.extrasRuns}) = ${batSum + metadata.extrasRuns}, detected Total = ${metadata.totalRuns} (diff ${diff > 0 ? '+' : ''}${diff}).`);
            }
        }

        return { batters, bowlers, headersDetected, metadata, inningsWarnings, rowCount: rows.length, rawText: ocrLayout?.rawText || '' };
    }

    function scoreRecordQuality(rec) {
        if (!rec) return -999;
        let score = rec.overallConfidence || 0;
        if (rec.validation?.valid) score += 28;
        if (rec.role === 'batter' && rec.validation?.srValid === true) score += 26;
        if (rec.role === 'bowler' && rec.validation?.erValid === true) score += 28;
        if (!rec.nameInfo?.uncertainName) score += 14;
        if (rec.alignmentScore >= 80) score += 8;
        return score;
    }

    function reconcileRoleList(listsByPass) {
        const merged = [];
        for (const list of listsByPass) {
            if (!Array.isArray(list)) continue;
            for (const cand of list) {
                const key = normalizePlayerKey(cand.nameInfo?.name);
                if (!key) continue;
                const matchIdx = merged.findIndex(existing => {
                    const eKey = normalizePlayerKey(existing.nameInfo?.name);
                    if (eKey === key) return true;
                    const maxLen = Math.max(eKey.length, key.length);
                    const similarName = maxLen >= 5 && levenshtein(eKey, key) <= 2;
                    const closeY = existing.bbox && cand.bbox && Math.abs(existing.bbox.y0 - cand.bbox.y0) <= Math.max(32, (existing.bbox.y1 - existing.bbox.y0) * 1.4);
                    return similarName && closeY;
                });
                if (matchIdx === -1) {
                    merged.push({ ...cand, passCount: 1, agreedPasses: 1 });
                } else {
                    const prev = merged[matchIdx];
                    const nextBetter = scoreRecordQuality(cand) > scoreRecordQuality(prev);
                    const statsAgree = cand.role === 'batter'
                        ? (prev.r.value === cand.r.value && prev.b.value === cand.b.value && prev.fours.value === cand.fours.value && prev.sixes.value === cand.sixes.value)
                        : (String(prev.o.value) === String(cand.o.value) && prev.m.value === cand.m.value && prev.r.value === cand.r.value && prev.w.value === cand.w.value);
                    const winner = nextBetter ? { ...cand } : { ...prev };
                    const other = nextBetter ? prev : cand;
                    if (winner.role === 'batter' && !winner.dismissal?.dismissalText && other.dismissal?.dismissalText) winner.dismissal = other.dismissal;
                    if (winner.role === 'bowler' && (!winner.dismissals || !winner.dismissals.length) && other.dismissals?.length) winner.dismissals = other.dismissals;
                    winner.passCount = (prev.passCount || 1) + 1;
                    winner.agreedPasses = (prev.agreedPasses || 1) + (statsAgree ? 1 : 0);
                    if (statsAgree && winner.validation?.valid) {
                        winner.overallConfidence = Math.min(99, winner.overallConfidence + 6);
                        if (!winner.nameInfo.uncertainName && winner.overallConfidence >= CONF_HIGH) winner.tier = 'high';
                    }
                    merged[matchIdx] = winner;
                }
            }
        }
        merged.sort((a, b) => (a.bbox?.y0 || 0) - (b.bbox?.y0 || 0));
        return merged;
    }

    function reconcileMultiPassResults(passOutputs) {
        if (!Array.isArray(passOutputs) || passOutputs.length === 0) {
            return { batters: [], bowlers: [], headersDetected: [], metadata: {}, inningsWarnings: [], passCount: 0, debugPasses: [] };
        }
        const batters = reconcileRoleList(passOutputs.map(p => p.batters || []));
        const bowlers = reconcileRoleList(passOutputs.map(p => p.bowlers || []));
        const headersDetected = passOutputs.flatMap(p => p.headersDetected || []);
        const metadata = { extrasRuns: null, totalRuns: null, totalWkts: null, totalOvers: null, didNotBatDetected: false, fowDetected: false };
        for (const p of passOutputs) {
            if (!p.metadata) continue;
            if (metadata.extrasRuns === null && p.metadata.extrasRuns !== null) metadata.extrasRuns = p.metadata.extrasRuns;
            if (metadata.totalRuns === null && p.metadata.totalRuns !== null) metadata.totalRuns = p.metadata.totalRuns;
            if (metadata.totalWkts === null && p.metadata.totalWkts !== null) metadata.totalWkts = p.metadata.totalWkts;
            if (metadata.totalOvers === null && p.metadata.totalOvers !== null) metadata.totalOvers = p.metadata.totalOvers;
            if (p.metadata.didNotBatDetected) metadata.didNotBatDetected = true;
            if (p.metadata.fowDetected) metadata.fowDetected = true;
        }
        return {
            batters, bowlers, headersDetected, metadata,
            inningsWarnings: [...new Set(passOutputs.flatMap(p => p.inningsWarnings || []))],
            passCount: passOutputs.length,
            debugPasses: passOutputs.map((p, i) => ({
                passIndex: i + 1, preset: p.preset || `pass_${i + 1}`,
                batCount: (p.batters || []).length, bowlCount: (p.bowlers || []).length, rawText: p.rawText || ''
            }))
        };
    }

    function mapToPitchStatsSchema(parsedResult, options = {}) {
        const { findBowlerRole = () => 'pace', onlyIncludeSelected = false } = options;
        const batters = (parsedResult?.batters || [])
            .filter(item => !onlyIncludeSelected || item.selected !== false)
            .map(item => {
                const d = item.dismissal || {};
                const dMode = d.dismissalMode || 'out';
                const status = d.status || (dMode === 'not_out' ? 'not_out' : (dMode === 'retired_hurt' ? 'retired_hurt' : 'out'));
                const entry = {
                    name: String(item.nameInfo?.name || '').trim(),
                    r: item.r?.value ?? 0, b: item.b?.value ?? 0,
                    fours: item.fours?.value ?? 0, sixes: item.sixes?.value ?? 0,
                    dismissalMode: dMode, status
                };
                if (d.dismissedBy) entry.dismissedBy = d.dismissedBy;
                if (d.dismissalText) entry.dismissalText = d.dismissalText;
                if (dMode === 'run_out' || d.runOut) entry.runOut = true;
                if (dMode === 'retired_hurt' || d.retiredHurt) entry.retiredHurt = true;
                return entry;
            }).filter(b => b.name.length > 0);

        const bowlers = (parsedResult?.bowlers || [])
            .filter(item => !onlyIncludeSelected || item.selected !== false)
            .map(item => {
                const name = String(item.nameInfo?.name || '').trim();
                const ov = parseCricketOvers(item.o?.value);
                const entry = {
                    name,
                    o: ov.valid ? ov.notation : (parseFloat(item.o?.value) || 0),
                    m: item.m?.value ?? 0, r: item.r?.value ?? 0, w: item.w?.value ?? 0,
                    bowlType: findBowlerRole(name) === 'spin' ? 'spin' : 'pace'
                };
                if (Array.isArray(item.dismissals) && item.dismissals.length > 0) entry.dismissals = [...item.dismissals];
                if (item.wd && Number.isInteger(item.wd.value)) entry.wd = item.wd.value;
                if (item.nb && Number.isInteger(item.nb.value)) entry.nb = item.nb.value;
                return entry;
            }).filter(bw => bw.name.length > 0);

        return { batters, bowlers };
    }

    return {
        CONF_HIGH, CONF_MED,
        parseCricketOvers, computeExpectedSR, computeExpectedEconomy,
        normalizePlayerKey, levenshtein,
        clusterWordsIntoRows, textLinesToPseudoRows,
        detectBattingHeader, detectBowlingHeader, parseDismissalLine,
        extractAndValidatePlayerName, validateBatterCandidate, validateBowlerCandidate,
        parseLayoutToScorecard, reconcileMultiPassResults, mapToPitchStatsSchema
    };
})();
