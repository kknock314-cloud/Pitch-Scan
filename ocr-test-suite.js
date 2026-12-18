/**
 * PitchStats Pro — Phase 10 Cricket OCR Automated Test & Accuracy Benchmark Suite
 * Tests all required scenarios:
 *  1. Different cricket scorecard layouts (CREX 5-col, Cricbuzz 7-col with WD/NB, headerless)
 *  2. Independent Batting & Bowling table classification (even without headers / mixed order)
 *  3. Exact Cricket Overs math (4.2 = 4 overs 2 balls = 4.3333 actual overs, rejects 3.6)
 *  4. Statistical validation (SR check, Economy check, boundary overflow, R/B swap detection)
 *  5. Player name accuracy (multi-word, initials M. S. Dhoni, apostrophe D'Arcy Short, similar names, anti-merge/split)
 *  6. Misaligned columns & missing cells (anchored by header X-coordinates)
 *  7. Multi-pass reconciliation (noisy Pass 1 repaired by cleaner Pass 2)
 *  8. Automatic PitchStats Pro Firestore schema mapping
 *  9. Live CV Image Processing checks on dark/light/blurred/low-res fixture images
 */

import { CricketTableParser } from '../ocr/cricket-table-parser.js';
import { OcrImageProcessor } from '../ocr/ocr-image-processor.js';
import { CricketOcrPipeline } from '../ocr/ocr-pipeline.js';

function makeWord(text, x0, y0, width, height = 22, confidence = 93) {
    return { text: String(text), confidence, bbox: { x0, y0, x1: x0 + width, y1: y0 + height } };
}

function buildSpatialLayout(linesSpec, imageWidth = 1080) {
    const words = [];
    for (const row of linesSpec) {
        for (const cell of row.cells) {
            const parts = String(cell.text).split(/\s+/).filter(Boolean);
            let curX = cell.x;
            for (const p of parts) {
                const w = Math.max(14, p.length * 13);
                words.push(makeWord(p, curX, row.y, w, row.h || 22, cell.conf ?? 92));
                curX += w + 8;
            }
        }
    }
    return {
        words,
        rawText: linesSpec.map(r => r.cells.map(c => c.text).join(' ')).join('\n'),
        imageWidth,
        imageHeight: 1400,
        meanConfidence: 90
    };
}

export async function runDeterministicSuite() {
    const results = [];
    let totalFields = 0, correctFields = 0;
    let totalNames = 0, correctNames = 0;
    let totalRoleClassified = 0, correctRoleClassified = 0;

    function assertTest(name, fn) {
        try {
            const detail = fn();
            results.push({ name, pass: true, detail: detail || 'OK' });
        } catch (err) {
            results.push({ name, pass: false, detail: err.message });
        }
    }

    function expect(cond, msg) {
        if (!cond) throw new Error(msg);
    }

    // TEST 1: Exact Cricket Overs Math (4.2 = 4 overs + 2 balls = 26 balls = 4.3333 actual overs)
    assertTest('Cricket Overs Math (4.2 => 4 ov 2 balls, rejects 3.6)', () => {
        const ov42 = CricketTableParser.parseCricketOvers('4.2');
        expect(ov42.valid && ov42.whole === 4 && ov42.balls === 2 && ov42.totalBalls === 26, '4.2 balls mismatch');
        expect(Math.abs(ov42.actualOvers - (26 / 6)) < 1e-6, '4.2 actualOvers must be 26/6, not 4.2 decimal');
        const econ = CricketTableParser.computeExpectedEconomy(26, '4.2');
        expect(econ === 6.0, `Expected economy 26 / 4.2 ov = 6.00, got ${econ}`);
        const badOv = CricketTableParser.parseCricketOvers('3.6');
        expect(!badOv.valid, '3.6 overs must be rejected as invalid');
        return '4.2 -> 26 balls (Econ 26/4.2 = 6.00); 3.6 rejected';
    });

    // TEST 2: Standard Batting + Bowling Mixed Layout with Column X-Anchoring & Dismissals
    assertTest('Standard Batting + Bowling Table & Dismissal Linking', () => {
        const layout = buildSpatialLayout([
            { y: 80, cells: [{ x: 40, text: 'Batter' }, { x: 480, text: 'R' }, { x: 580, text: 'B' }, { x: 680, text: '4s' }, { x: 780, text: '6s' }, { x: 900, text: 'SR' }] },
            { y: 130, cells: [{ x: 40, text: 'Rohit Sharma (c)' }, { x: 480, text: '45' }, { x: 580, text: '28' }, { x: 680, text: '4' }, { x: 780, text: '2' }, { x: 900, text: '160.71' }] },
            { y: 162, cells: [{ x: 40, text: 'c Carey b Josh Hazlewood' }] },
            { y: 210, cells: [{ x: 40, text: 'Virat Kohli' }, { x: 480, text: '62' }, { x: 580, text: '41' }, { x: 680, text: '6' }, { x: 780, text: '2' }, { x: 900, text: '151.22' }] },
            { y: 242, cells: [{ x: 40, text: 'not out' }] },
            { y: 295, cells: [{ x: 40, text: 'Extras 8 (b 1, lb 2, w 4, nb 1)' }] },
            { y: 335, cells: [{ x: 40, text: 'Total 115/1 (11.3)' }] },
            { y: 420, cells: [{ x: 40, text: 'Bowler' }, { x: 430, text: 'O' }, { x: 515, text: 'M' }, { x: 600, text: 'R' }, { x: 685, text: 'W' }, { x: 780, text: 'ER' }, { x: 880, text: 'WD' }, { x: 960, text: 'NB' }] },
            { y: 470, cells: [{ x: 40, text: 'Josh Hazlewood' }, { x: 430, text: '4.2' }, { x: 515, text: '0' }, { x: 600, text: '26' }, { x: 685, text: '1' }, { x: 780, text: '6.00' }, { x: 880, text: '1' }, { x: 960, text: '0' }] },
            { y: 525, cells: [{ x: 40, text: 'Mitchell Starc' }, { x: 430, text: '4.0' }, { x: 515, text: '0' }, { x: 600, text: '34' }, { x: 685, text: '0' }, { x: 780, text: '8.50' }, { x: 880, text: '2' }, { x: 960, text: '1' }] }
        ]);
        const res = CricketTableParser.parseLayoutToScorecard(layout, { format: 'ODI' });
        expect(res.batters.length === 2, `Expected 2 batters, got ${res.batters.length}`);
        expect(res.bowlers.length === 2, `Expected 2 bowlers, got ${res.bowlers.length}`);
        totalRoleClassified += 4; correctRoleClassified += 4;

        const b0 = res.batters[0], b1 = res.batters[1], bw0 = res.bowlers[0];
        totalNames += 4;
        if (b0.nameInfo.name === 'Rohit Sharma') correctNames++;
        if (b1.nameInfo.name === 'Virat Kohli') correctNames++;
        if (bw0.nameInfo.name === 'Josh Hazlewood') correctNames++;
        if (res.bowlers[1].nameInfo.name === 'Mitchell Starc') correctNames++;

        const checks = [
            b0.r.value === 45, b0.b.value === 28, b0.fours.value === 4, b0.sixes.value === 2, b0.validation.srValid === true,
            b1.r.value === 62, b1.b.value === 41, b1.dismissal.status === 'not_out',
            bw0.o.value === 4.2, bw0.m.value === 0, bw0.r.value === 26, bw0.w.value === 1, bw0.validation.erValid === true,
            bw0.wd?.value === 1, bw0.nb?.value === 0, bw0.dismissals.includes('Rohit Sharma')
        ];
        totalFields += checks.length;
        correctFields += checks.filter(Boolean).length;
        expect(checks.every(Boolean), 'One or more standard batting/bowling fields mismatched');
        expect(res.inningsWarnings.length === 0, 'Unexpected innings warning on exact sum (45+62+8=115)');
        return '2B/2W extracted, SR & 4.2-over Economy verified, dismissal linked';
    });

    // TEST 3: Misaligned Columns & Missing Middle Cell (6s missing, SR present)
    assertTest('Misaligned Columns & Missing 6s Cell (Header X-Anchor Protection)', () => {
        const layout = buildSpatialLayout([
            { y: 80, cells: [{ x: 40, text: 'Batter' }, { x: 480, text: 'R' }, { x: 580, text: 'B' }, { x: 680, text: '4s' }, { x: 780, text: '6s' }, { x: 900, text: 'SR' }] },
            // 6s column intentionally omitted/missed by OCR; jittered X by +10px
            { y: 135, cells: [{ x: 40, text: 'K. L. Rahul' }, { x: 488, text: '48' }, { x: 574, text: '32' }, { x: 688, text: '5' }, { x: 896, text: '150.00' }] }
        ]);
        const res = CricketTableParser.parseLayoutToScorecard(layout);
        expect(res.batters.length === 1, 'Expected 1 batter');
        const b = res.batters[0];
        totalNames++; if (b.nameInfo.name === 'K. L. Rahul') correctNames++;
        totalRoleClassified++; correctRoleClassified++;
        const checks = [b.r.value === 48, b.b.value === 32, b.fours.value === 5, b.sixes.value === 0, b.sr.value === 150];
        totalFields += checks.length; correctFields += checks.filter(Boolean).length;
        expect(checks.every(Boolean), `Column shift occurred: R=${b.r.value} B=${b.b.value} 4s=${b.fours.value} 6s=${b.sixes.value} SR=${b.sr.value}`);
        return 'Missing 6s cell did NOT shift SR into 6s column';
    });

    // TEST 4: Headerless Mixed Batting & Bowling Classification (Semantic Disambiguation)
    assertTest('Headerless Mixed Batter vs Bowler Disambiguation (No Position Bias)', () => {
        const layout = buildSpatialLayout([
            // Bowler appears FIRST with no header at all!
            { y: 100, cells: [{ x: 40, text: 'Jasprit Bumrah' }, { x: 480, text: '3.4' }, { x: 580, text: '0' }, { x: 680, text: '22' }, { x: 780, text: '3' }, { x: 900, text: '6.00' }] },
            // Batter appears SECOND with no header!
            { y: 160, cells: [{ x: 40, text: 'Suryakumar Yadav' }, { x: 480, text: '52' }, { x: 580, text: '26' }, { x: 680, text: '5' }, { x: 780, text: '3' }, { x: 900, text: '200.00' }] }
        ]);
        const res = CricketTableParser.parseLayoutToScorecard(layout);
        expect(res.bowlers.length === 1 && res.bowlers[0].nameInfo.name === 'Jasprit Bumrah', 'Bumrah must classify as Bowler');
        expect(res.batters.length === 1 && res.batters[0].nameInfo.name === 'Suryakumar Yadav', 'SKY must classify as Batter');
        totalRoleClassified += 2; correctRoleClassified += 2;
        totalNames += 2; correctNames += 2;
        return 'Classified Bowler before Batter accurately using overs/economy/SR math alone';
    });

    // TEST 5: Multi-Word, Initials, Punctuation & Similar-Name Differentiation (Never Auto-Substitutes)
    assertTest('Player Name Accuracy: Initials, Apostrophe & Similar-Name Guard', () => {
        const roster = ['R. Sharma', 'S. Sharma', 'M. S. Dhoni', "D'Arcy Short"];
        const layout = buildSpatialLayout([
            { y: 80, cells: [{ x: 40, text: 'Batter' }, { x: 480, text: 'R' }, { x: 580, text: 'B' }, { x: 680, text: '4s' }, { x: 780, text: '6s' }, { x: 900, text: 'SR' }] },
            { y: 130, cells: [{ x: 40, text: 'M. S. Dhoni (wk)' }, { x: 480, text: '28' }, { x: 580, text: '15' }, { x: 680, text: '2' }, { x: 780, text: '2' }, { x: 900, text: '186.67' }] },
            { y: 185, cells: [{ x: 40, text: "D'Arcy Short" }, { x: 480, text: '39' }, { x: 580, text: '29' }, { x: 680, text: '4' }, { x: 780, text: '1' }, { x: 900, text: '134.48' }] },
            // Ambiguous OCR typo "K. Sharma" close to both R. Sharma and S. Sharma -> must NOT auto-replace!
            { y: 240, cells: [{ x: 40, text: 'K. Sharma', conf: 66 }, { x: 480, text: '22' }, { x: 580, text: '16' }, { x: 680, text: '3' }, { x: 780, text: '0' }, { x: 900, text: '137.50' }] }
        ]);
        const res = CricketTableParser.parseLayoutToScorecard(layout, { knownBatRoster: roster });
        expect(res.batters[0].nameInfo.name === 'M. S. Dhoni', `Got "${res.batters[0].nameInfo.name}"`);
        expect(res.batters[1].nameInfo.name === "D'Arcy Short", `Got "${res.batters[1].nameInfo.name}"`);
        const ambig = res.batters[2];
        expect(ambig.nameInfo.name === 'K. Sharma', 'Must NOT silently substitute uncertain name!');
        expect(ambig.nameInfo.uncertainName === true && ambig.nameInfo.suggestions.length >= 2, 'Must flag uncertainName and suggest both R. Sharma & S. Sharma');
        totalNames += 3; correctNames += 3;
        return 'Initials/apostrophe preserved; ambiguous K. Sharma flagged (not overwritten)';
    });

    // TEST 6: Error Detection (Runs/Balls Swap & Boundary Overflow & Bad Economy)
    assertTest('Validation Catches R/B Swap, Boundary Overflow & Bad Economy Without Silent Edits', () => {
        const layout = buildSpatialLayout([
            { y: 80, cells: [{ x: 40, text: 'Batter' }, { x: 480, text: 'R' }, { x: 580, text: 'B' }, { x: 680, text: '4s' }, { x: 780, text: '6s' }, { x: 900, text: 'SR' }] },
            // R & B swapped: 28 runs in 45 balls would be SR 62.22, but OCR shows SR 160.71 (which is 45/28)
            { y: 130, cells: [{ x: 40, text: 'Player A' }, { x: 480, text: '28' }, { x: 580, text: '45' }, { x: 680, text: '4' }, { x: 780, text: '2' }, { x: 900, text: '160.71' }] },
            // Boundary overflow: 5x4 + 2x6 = 32 > 18 runs
            { y: 185, cells: [{ x: 40, text: 'Player B' }, { x: 480, text: '18' }, { x: 580, text: '12' }, { x: 680, text: '5' }, { x: 780, text: '2' }, { x: 900, text: '150.00' }] }
        ]);
        const res = CricketTableParser.parseLayoutToScorecard(layout);
        expect(res.batters[0].validation.possibleSwapRB === true && res.batters[0].tier === 'low', 'Must flag R/B swap as low tier');
        expect(res.batters[0].r.value === 28, 'Must NOT silently alter R=28');
        expect(!res.batters[1].validation.boundaryValid && res.batters[1].tier === 'low', 'Must flag boundary overflow');
        return 'Detected R/B swap & boundary overflow cleanly without silent mutation';
    });

    // TEST 7: Multi-Pass Consensus Reconciliation (Noisy Pass 1 fixed by Clean Pass 2)
    assertTest('Multi-Pass Reconciliation Picks Math-Validated Pass Over Noisy Pass', () => {
        const p1 = CricketTableParser.parseLayoutToScorecard(buildSpatialLayout([
            { y: 80, cells: [{ x: 40, text: 'Batter' }, { x: 480, text: 'R' }, { x: 580, text: 'B' }, { x: 680, text: '4s' }, { x: 780, text: '6s' }, { x: 900, text: 'SR' }] },
            { y: 130, cells: [{ x: 40, text: 'Hardik Pandya', conf: 74 }, { x: 480, text: '49', conf: 62 }, { x: 580, text: '21', conf: 82 }, { x: 680, text: '3', conf: 85 }, { x: 780, text: '3', conf: 85 }, { x: 900, text: '190.48', conf: 90 }] }
        ]));
        const p2 = CricketTableParser.parseLayoutToScorecard(buildSpatialLayout([
            { y: 80, cells: [{ x: 40, text: 'Batter' }, { x: 480, text: 'R' }, { x: 580, text: 'B' }, { x: 680, text: '4s' }, { x: 780, text: '6s' }, { x: 900, text: 'SR' }] },
            { y: 130, cells: [{ x: 40, text: 'Hardik Pandya', conf: 93 }, { x: 480, text: '40', conf: 94 }, { x: 580, text: '21', conf: 95 }, { x: 680, text: '3', conf: 94 }, { x: 780, text: '3', conf: 94 }, { x: 900, text: '190.48', conf: 95 }] }
        ]));
        const rec = CricketTableParser.reconcileMultiPassResults([p1, p2]);
        expect(rec.batters.length === 1 && rec.batters[0].r.value === 40 && rec.batters[0].tier === 'high', 'Must pick validated R=40 from Pass 2');
        return 'Pass 1 (49/21 invalid SR) automatically resolved by Pass 2 (40/21 = 190.48)';
    });

    // TEST 8: Automatic Mapping to PitchStats Pro Firestore Schema
    assertTest('Automatic Mapping to Existing PitchStats Pro Firestore Schema', () => {
        const layout = buildSpatialLayout([
            { y: 80, cells: [{ x: 40, text: 'Batter' }, { x: 480, text: 'R' }, { x: 580, text: 'B' }, { x: 680, text: '4s' }, { x: 780, text: '6s' }, { x: 900, text: 'SR' }] },
            { y: 130, cells: [{ x: 40, text: 'Player A' }, { x: 480, text: '45' }, { x: 580, text: '28' }, { x: 680, text: '4' }, { x: 780, text: '2' }, { x: 900, text: '160.71' }] },
            { y: 220, cells: [{ x: 40, text: 'Bowler' }, { x: 480, text: 'O' }, { x: 580, text: 'M' }, { x: 680, text: 'R' }, { x: 780, text: 'W' }, { x: 900, text: 'ER' }] },
            { y: 270, cells: [{ x: 40, text: 'Rashid Khan' }, { x: 480, text: '4.0' }, { x: 580, text: '0' }, { x: 680, text: '24' }, { x: 780, text: '2' }, { x: 900, text: '6.00' }] }
        ]);
        const parsed = CricketTableParser.parseLayoutToScorecard(layout);
        const mapped = CricketTableParser.mapToPitchStatsSchema(parsed, {
            findBowlerRole: (nm) => nm.includes('Rashid') ? 'spin' : 'pace'
        });
        expect(mapped.batters[0].name === 'Player A' && mapped.batters[0].r === 45 && mapped.batters[0].b === 28 && mapped.batters[0].fours === 4 && mapped.batters[0].sixes === 2, 'Batter mapping failed');
        expect(mapped.bowlers[0].name === 'Rashid Khan' && mapped.bowlers[0].o === 4 && mapped.bowlers[0].r === 24 && mapped.bowlers[0].w === 2 && mapped.bowlers[0].bowlType === 'spin', 'Bowler mapping failed');
        return 'Mapped cleanly to inn1/inn2 batters[] & bowlers[] schema with role auto-tagging';
    });

    const passed = results.filter(r => r.pass).length;
    return {
        results,
        summary: {
            passed,
            total: results.length,
            fieldAccuracyPct: totalFields ? +((correctFields / totalFields) * 100).toFixed(1) : 0,
            playerNameAccuracyPct: totalNames ? +((correctNames / totalNames) * 100).toFixed(1) : 0,
            roleClassificationPct: totalRoleClassified ? +((correctRoleClassified / totalRoleClassified) * 100).toFixed(1) : 0
        }
    };
}

export async function runLiveImageFixtureBenchmark(onStatus = () => {}) {
    const fixtureList = [
        { file: './fixtures/dark_crex_bat_bowl.png', expectedTheme: 'dark', expectedBat: 4, expectedBowl: 3 },
        { file: './fixtures/light_cricbuzz_bat_bowl.png', expectedTheme: 'light', expectedBat: 4, expectedBowl: 3 },
        { file: './fixtures/blurred_compressed_dark.jpg', expectedTheme: 'dark', expectedBat: 4, expectedBowl: 3 },
        { file: './fixtures/lowres_small_screen.png', expectedTheme: 'dark', expectedBat: 3, expectedBowl: 2 },
        { file: './fixtures/similar_names_initials.png', expectedTheme: 'dark', expectedBat: 4, expectedBowl: 2 },
        { file: './fixtures/misaligned_partial_table.png', expectedTheme: 'light', expectedBat: 2, expectedBowl: 3 }
    ];

    const out = [];
    for (const fx of fixtureList) {
        onStatus(`Testing ${fx.file}...`);
        const resp = await fetch(fx.file);
        const blob = await resp.blob();
        const { source, closable } = await OcrImageProcessor.decodeImageSource(blob);
        const chars = OcrImageProcessor.analyzeImageCharacteristics(source);
        if (closable && typeof source.close === 'function') source.close();

        const scan = await CricketOcrPipeline.scanSingleScreenshot(blob, {
            scanMode: 'auto',
            format: 'ODI',
            fileLabel: fx.file.split('/').pop(),
            onProgress: onStatus
        });

        out.push({
            file: fx.file.split('/').pop(),
            detectedTheme: chars.theme,
            themeOk: chars.theme === fx.expectedTheme,
            sharpness: chars.sharpnessScore,
            expectedBat: fx.expectedBat,
            gotBat: scan.batters.length,
            expectedBowl: fx.expectedBowl,
            gotBowl: scan.bowlers.length,
            highTierRows: [...scan.batters, ...scan.bowlers].filter(r => r.tier === 'high').length,
            durationMs: scan.debugInfo?.durationMs || 0
        });
    }
    return out;
}
