/**
 * PitchStats Scanner — Main Application Controller
 * Connects Camera/Gallery Upload, Crop/Rotate/Enhance Editor, Word-BBox OCR,
 * Cricket Parser, 10-Layer Validator, Automatic Supabase Sync & Conflict Resolution.
 */

import { loadConfig, saveConfig, hasSupabaseConfig } from './config.js';
import { decodeImageFile, renderProcessedCanvas, freeCanvas } from './image-processor.js';
import { recognizeScorecardCanvas } from './ocr-engine.js';
import { parseSingleScreenshot, mergeScreenshotExtractions, normalizePlayerKey, computeStrikeRate, computeEconomy, parseCricketOvers } from './cricket-parser.js';
import { validateExtraction } from './validator.js';
import {
    getSupabaseClient,
    getCurrentSession,
    signInEmail,
    signUpEmail,
    signOutUser,
    onAuthChanged,
    fetchKnownMatches,
    fetchRemoteScanHistory,
    fetchOpenConflicts
} from './supabase-client.js';
import {
    syncVerifiedScorecard,
    flushPendingSyncQueue,
    getPendingQueue,
    getLocalHistory,
    getErrorLog,
    getLastSyncTimestamp,
    resolveSyncConflict
} from './sync-engine.js';

const state = {
    screenshots: [], // [{ id, file, thumbUrl, bitmap, rotation, crop: {top,bottom,left,right}, preset, contrast }]
    activeSsIndex: -1,
    currentParsed: null,
    currentValidation: null,
    currentSyncResult: null,
    session: null,
    knownMatches: [],
    openConflicts: []
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

let toastTimer = null;
function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function switchTab(panelId) {
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === panelId));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === panelId));
    if (panelId === 'panelHistory') renderHistoryTab();
    if (panelId === 'panelReview') renderReviewTab();
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
});

$('headerSyncPill')?.addEventListener('click', () => switchTab('panelHistory'));

// =========================================================================
// HEADER SYNC STATUS PILL
// =========================================================================
function refreshSyncPill() {
    const pill = $('headerSyncPill');
    const lbl = $('headerSyncLabel');
    if (!pill || !lbl) return;

    const queueLen = getPendingQueue().length;
    const conflictLen = state.openConflicts.length;
    pill.className = 'sync-pill';

    if (!hasSupabaseConfig()) {
        lbl.textContent = 'Setup Needed';
        return;
    }
    if (!state.session?.user) {
        pill.classList.add('queued');
        lbl.textContent = 'Sign In';
        return;
    }
    if (conflictLen > 0) {
        pill.classList.add('error');
        lbl.textContent = `${conflictLen} Conflict${conflictLen > 1 ? 's' : ''}`;
        return;
    }
    if (queueLen > 0) {
        pill.classList.add('queued');
        lbl.textContent = `${queueLen} Pending`;
        return;
    }
    pill.classList.add('synced');
    lbl.textContent = navigator.onLine ? 'Auto-Sync Ready' : 'Offline';
}

// =========================================================================
// SCREENSHOT CAPTURE, GALLERY UPLOAD & IMAGE EDITOR
// =========================================================================
async function addImageFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;

    const cfg = loadConfig();
    for (const file of files) {
        try {
            const bitmap = await decodeImageFile(file);
            const thumbUrl = URL.createObjectURL(file);
            state.screenshots.push({
                id: `ss_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                file,
                thumbUrl,
                bitmap,
                rotation: 0,
                crop: { top: cfg.imageDefaults.autoTrimHeaderPct || 0, bottom: 0, left: 0, right: 0 },
                preset: cfg.imageDefaults.preset || 'auto',
                contrast: 28
            });
        } catch (err) {
            showToast(`Skipped unreadable image: ${err.message}`);
        }
    }

    if (state.activeSsIndex < 0 && state.screenshots.length > 0) {
        state.activeSsIndex = 0;
    } else if (state.screenshots.length > 0) {
        state.activeSsIndex = state.screenshots.length - 1;
    }

    renderImageWorkspace();
}

$('btnCameraCapture').addEventListener('click', () => $('cameraInput').click());
$('btnGalleryUpload').addEventListener('click', () => $('galleryInput').click());
$('cameraInput').addEventListener('change', (e) => { addImageFiles(e.target.files); e.target.value = ''; });
$('galleryInput').addEventListener('change', (e) => { addImageFiles(e.target.files); e.target.value = ''; });

function renderImageWorkspace() {
    const count = state.screenshots.length;
    $('ssCountBadge').textContent = `${count} image${count === 1 ? '' : 's'}`;
    $('imageWorkspace').style.display = count > 0 ? 'block' : 'none';
    $('btnRunScan').disabled = count === 0;

    if (count === 0) {
        state.activeSsIndex = -1;
        return;
    }
    if (state.activeSsIndex >= count) state.activeSsIndex = count - 1;

    const strip = $('ssStrip');
    strip.innerHTML = state.screenshots.map((ss, idx) => `
        <div class="ss-thumb ${idx === state.activeSsIndex ? 'active' : ''}" data-ss-idx="${idx}">
            <img src="${ss.thumbUrl}" alt="Screenshot ${idx + 1}">
            <span class="ss-num">#${idx + 1}</span>
            <button type="button" class="ss-del" data-ss-del="${idx}" title="Remove">&times;</button>
        </div>
    `).join('');

    strip.querySelectorAll('[data-ss-idx]').forEach((el) => {
        el.addEventListener('click', () => {
            state.activeSsIndex = Number(el.getAttribute('data-ss-idx'));
            renderImageWorkspace();
        });
    });

    strip.querySelectorAll('[data-ss-del]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = Number(btn.getAttribute('data-ss-del'));
            const removed = state.screenshots.splice(idx, 1)[0];
            if (removed?.thumbUrl) URL.revokeObjectURL(removed.thumbUrl);
            if (removed?.bitmap?.close) removed.bitmap.close();
            if (state.activeSsIndex >= state.screenshots.length) {
                state.activeSsIndex = state.screenshots.length - 1;
            }
            renderImageWorkspace();
        });
    });

    const active = state.screenshots[state.activeSsIndex];
    if (!active) return;

    $('cropTop').value = active.crop.top;
    $('cropBottom').value = active.crop.bottom;
    $('cropLeft').value = active.crop.left;
    $('cropRight').value = active.crop.right;
    $('contrastSlider').value = active.contrast;

    $('lblCropTop').textContent = `${active.crop.top}%`;
    $('lblCropBottom').textContent = `${active.crop.bottom}%`;
    $('lblCropLeft').textContent = `${active.crop.left}%`;
    $('lblCropRight').textContent = `${active.crop.right}%`;
    $('lblContrast').textContent = `${active.contrast}`;

    document.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-preset') === active.preset);
    });

    updatePreviewCanvas();
}

function updatePreviewCanvas() {
    const active = state.screenshots[state.activeSsIndex];
    if (!active) return;
    const previewCanvas = $('previewCanvas');
    const res = renderProcessedCanvas(active.bitmap, {
        rotation: active.rotation,
        crop: active.crop,
        preset: active.preset,
        contrast: active.contrast,
        forOcr: false
    });
    previewCanvas.width = res.canvas.width;
    previewCanvas.height = res.canvas.height;
    previewCanvas.getContext('2d').drawImage(res.canvas, 0, 0);
    freeCanvas(res.canvas);
}

$('btnRotateLeft').addEventListener('click', () => {
    const active = state.screenshots[state.activeSsIndex];
    if (!active) return;
    active.rotation = (active.rotation + 270) % 360;
    updatePreviewCanvas();
});

$('btnRotateRight').addEventListener('click', () => {
    const active = state.screenshots[state.activeSsIndex];
    if (!active) return;
    active.rotation = (active.rotation + 90) % 360;
    updatePreviewCanvas();
});

document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const active = state.screenshots[state.activeSsIndex];
        if (!active) return;
        active.preset = btn.getAttribute('data-preset');
        renderImageWorkspace();
    });
});

$('btnResetImage').addEventListener('click', () => {
    const active = state.screenshots[state.activeSsIndex];
    if (!active) return;
    active.rotation = 0;
    active.crop = { top: 0, bottom: 0, left: 0, right: 0 };
    active.preset = 'auto';
    active.contrast = 28;
    renderImageWorkspace();
});

[['cropTop', 'top', 'lblCropTop', '%'], ['cropBottom', 'bottom', 'lblCropBottom', '%'], ['cropLeft', 'left', 'lblCropLeft', '%'], ['cropRight', 'right', 'lblCropRight', '%']].forEach(([id, key, lblId, suf]) => {
    $(id).addEventListener('input', (e) => {
        const active = state.screenshots[state.activeSsIndex];
        if (!active) return;
        active.crop[key] = Number(e.target.value);
        $(lblId).textContent = `${active.crop[key]}${suf}`;
        updatePreviewCanvas();
    });
});

$('contrastSlider').addEventListener('input', (e) => {
    const active = state.screenshots[state.activeSsIndex];
    if (!active) return;
    active.contrast = Number(e.target.value);
    $('lblContrast').textContent = `${active.contrast}`;
    updatePreviewCanvas();
});

// =========================================================================
// LIVE PIPELINE RUNNER: PREPROCESS -> OCR -> PARSE -> VALIDATE -> AUTO-SYNC
// =========================================================================
function setPipelineSteps(steps, overallText = 'Running', overallClass = 'tier-MANUAL') {
    $('processingCard').style.display = 'block';
    const badge = $('pipelineOverallBadge');
    badge.textContent = overallText;
    badge.className = `tier-badge ${overallClass}`;
    $('pipelineSteps').innerHTML = steps.map((s) => `
        <div class="pipe-step ${s.state || ''}">
            <span>${esc(s.label)}</span>
            <strong>${esc(s.detail || '')}</strong>
        </div>
    `).join('');
}

$('btnRunScan').addEventListener('click', async () => {
    if (!state.screenshots.length) return;
    const btn = $('btnRunScan');
    btn.disabled = true;
    btn.textContent = 'Scanning Scorecard...';

    const steps = [
        { label: '1. Image Enhancement (Crop / Invert / Contrast)', state: 'running', detail: 'Preparing...' },
        { label: '2. Word-BBox OCR Extraction', state: '', detail: 'Waiting' },
        { label: '3. Cricket Table Parser & Multi-SS Merge', state: '', detail: 'Waiting' },
        { label: '4. 10-Layer Accuracy Validation', state: '', detail: 'Waiting' },
        { label: '5. Automatic Supabase Synchronization', state: '', detail: 'Waiting' }
    ];
    setPipelineSteps(steps, 'Scanning...', 'tier-MANUAL');

    try {
        const extractions = [];
        for (let i = 0; i < state.screenshots.length; i++) {
            const ss = state.screenshots[i];
            steps[0] = { label: steps[0].label, state: 'running', detail: `Image ${i + 1}/${state.screenshots.length}` };
            setPipelineSteps(steps, 'Enhancing...', 'tier-MANUAL');

            const processed = renderProcessedCanvas(ss.bitmap, {
                rotation: ss.rotation,
                crop: ss.crop,
                preset: ss.preset,
                contrast: ss.contrast,
                forOcr: true
            });

            steps[0] = { label: steps[0].label, state: 'done', detail: `${processed.width}×${processed.height}${processed.isDarkDetected ? ' (Dark Invert)' : ''}` };
            steps[1] = { label: steps[1].label, state: 'running', detail: `SS ${i + 1}/${state.screenshots.length} • 0%` };
            setPipelineSteps(steps, 'Running OCR...', 'tier-MANUAL');

            const ocrRes = await recognizeScorecardCanvas(processed.canvas, (pct) => {
                steps[1].detail = `SS ${i + 1}/${state.screenshots.length} • ${pct}%`;
                setPipelineSteps(steps, `OCR ${pct}%`, 'tier-MANUAL');
            });
            freeCanvas(processed.canvas);

            const singleParsed = parseSingleScreenshot(ocrRes);
            extractions.push(singleParsed);
        }
        steps[1] = { label: steps[1].label, state: 'done', detail: `${state.screenshots.length} SS read` };

        // Step 3: Merge screenshots + apply user match context overrides
        steps[2] = { label: steps[2].label, state: 'running', detail: 'Classifying tables...' };
        setPipelineSteps(steps, 'Parsing...', 'tier-MANUAL');

        const existingMatchSel = $('ctxExistingMatch').value;
        const linkedMatch = state.knownMatches.find((m) => m.id === existingMatchSel) || null;
        const ctxInnings = $('ctxInnings').value ? Number($('ctxInnings').value) : null;
        const batTeamIn = $('ctxBattingTeam').value.trim();
        const bowlTeamIn = $('ctxBowlingTeam').value.trim();

        const overrides = {
            inningsNumber: ctxInnings,
            format: $('ctxFormat').value || linkedMatch?.format || 'T20',
            leagueName: $('ctxLeague').value.trim() || linkedMatch?.league_name || '',
            matchNo: $('ctxMatchNo').value.trim() || linkedMatch?.match_no || '-',
            firestoreMatchId: linkedMatch?.firestore_match_id || '',
            venue: linkedMatch?.venue || '',
            team1: linkedMatch?.team1 || (ctxInnings === 2 ? bowlTeamIn : batTeamIn),
            team2: linkedMatch?.team2 || (ctxInnings === 2 ? batTeamIn : bowlTeamIn),
            battingTeam: batTeamIn || (linkedMatch ? (ctxInnings === 2 ? linkedMatch.team2 : linkedMatch.team1) : ''),
            bowlingTeam: bowlTeamIn || (linkedMatch ? (ctxInnings === 2 ? linkedMatch.team1 : linkedMatch.team2) : '')
        };

        const merged = mergeScreenshotExtractions(extractions, overrides);
        state.currentParsed = merged;
        steps[2] = { label: steps[2].label, state: 'done', detail: `${merged.batters.length}B • ${merged.bowlers.length}W` };

        // Step 4: 10-Layer Validation
        steps[3] = { label: steps[3].label, state: 'running', detail: 'Validating cricket rules...' };
        setPipelineSteps(steps, 'Validating...', 'tier-MANUAL');

        const cfg = loadConfig();
        const validation = validateExtraction(merged, cfg.thresholds);
        state.currentValidation = validation;
        state.currentSyncResult = null;

        steps[3] = {
            label: steps[3].label,
            state: validation.tier === 'HIGH' ? 'done' : (validation.tier === 'MEDIUM' ? 'warn' : 'fail'),
            detail: `${validation.tier} (${Math.round(validation.overallConfidence * 100)}%)`
        };

        // Step 5: Automatic Sync ONLY if HIGH confidence & auto-sync enabled
        if (validation.autoSyncEligible && cfg.autoSyncHighConfidence) {
            steps[4] = { label: steps[4].label, state: 'running', detail: 'Auto-syncing to Supabase...' };
            setPipelineSteps(steps, 'Auto-Syncing...', 'tier-HIGH');

            const syncRes = await syncVerifiedScorecard(merged, validation, { manuallyVerified: false });
            state.currentSyncResult = syncRes;

            if (syncRes.ok && syncRes.status === 'conflict') {
                steps[4] = { label: steps[4].label, state: 'warn', detail: 'Conflict held (manually locked)' };
                setPipelineSteps(steps, 'CONFLICT', 'tier-MEDIUM');
                showToast('Sync conflict detected — resolve in History tab');
            } else if (syncRes.ok) {
                steps[4] = { label: steps[4].label, state: 'done', detail: syncRes.status === 'already_synced' ? 'Already synced' : 'Synced ✓' };
                setPipelineSteps(steps, 'AUTO-SYNCED ✓', 'tier-HIGH');
                showToast('HIGH confidence — automatically synced to PitchStats Pro!');
            } else {
                steps[4] = { label: steps[4].label, state: 'warn', detail: 'Queued for auto-retry' };
                setPipelineSteps(steps, 'QUEUED', 'tier-MEDIUM');
                showToast(`Queued for retry: ${syncRes.error}`);
            }
            await refreshRemoteData();
        } else if (validation.tier === 'MEDIUM') {
            steps[4] = { label: steps[4].label, state: 'warn', detail: 'Held for manual verification' };
            setPipelineSteps(steps, 'HOLD • VERIFY', 'tier-MEDIUM');
            showToast('MEDIUM confidence — review warnings before syncing');
            switchTab('panelReview');
        } else {
            steps[4] = { label: steps[4].label, state: 'fail', detail: 'Blocked (uncertain fields)' };
            setPipelineSteps(steps, 'BLOCKED • LOW', 'tier-LOW');
            showToast('LOW confidence — fix highlighted fields before syncing');
            switchTab('panelReview');
        }

        renderReviewTab();
        refreshSyncPill();
    } catch (err) {
        steps[4] = { label: 'Pipeline Error', state: 'fail', detail: err.message };
        setPipelineSteps(steps, 'FAILED', 'tier-LOW');
        showToast(`Scan failed: ${err.message}`);
    } finally {
        btn.disabled = false;
        btn.textContent = '⚡ Scan, Validate & Auto-Sync';
    }
});

// =========================================================================
// REVIEW & VERIFICATION TAB (WITH LIVE RE-VALIDATION & FIELD HIGHLIGHTS)
// =========================================================================
function revalidateCurrent() {
    if (!state.currentParsed) return;
    const cfg = loadConfig();
    state.currentValidation = validateExtraction(state.currentParsed, cfg.thresholds);
    renderReviewTab();
}

function getFieldFlagClass(flags, fieldName) {
    const f = (flags || []).find((x) => x.field === fieldName);
    if (!f) return '';
    return f.severity === 'error' ? 'cell-flag-error' : 'cell-flag-warn';
}

function renderReviewTab() {
    const parsed = state.currentParsed;
    const val = state.currentValidation;

    if (!parsed || !val) {
        $('reviewEmptyCard').style.display = 'block';
        $('reviewContent').style.display = 'none';
        return;
    }

    $('reviewEmptyCard').style.display = 'none';
    $('reviewContent').style.display = 'flex';

    const meta = parsed.metadata || {};
    $('revMatchHeadline').textContent = `${meta.battingTeam || 'Batting Team'} vs ${meta.bowlingTeam || 'Bowling Team'} (Inn ${meta.inningsNumber || '?'})`;
    $('revTierBadge').textContent = `${val.tier} CONFIDENCE`;
    $('revTierBadge').className = `tier-badge tier-${val.tier}`;
    $('revConfPct').textContent = `${Math.round(val.overallConfidence * 100)}%`;

    if (state.currentSyncResult?.ok && state.currentSyncResult.status !== 'conflict') {
        $('revSyncLabel').textContent = `SYNCED TO SUPABASE • ${new Date(state.currentSyncResult.syncedAt).toLocaleTimeString()}`;
    } else if (state.currentSyncResult?.status === 'queued_retry') {
        $('revSyncLabel').textContent = 'QUEUED FOR AUTOMATIC RETRY';
    } else if (val.tier === 'MEDIUM') {
        $('revSyncLabel').textContent = 'HELD FOR MANUAL VERIFICATION';
    } else if (val.tier === 'LOW') {
        $('revSyncLabel').textContent = 'SYNC BLOCKED — FIX HIGHLIGHTED FIELDS';
    } else {
        $('revSyncLabel').textContent = 'VALIDATION PASSED';
    }

    $('revSummaryMeta').innerHTML = `
        <div class="history-item"><small style="color:var(--muted);">Total</small><strong>${parsed.totalScore?.runs ?? '-'} / ${parsed.totalScore?.wickets ?? '-'} (${parsed.totalScore?.oversCompleted ?? '-'} ov)</strong></div>
        <div class="history-item"><small style="color:var(--muted);">Batters / Extras</small><strong>${val.metrics.sumBatterRuns} + ${val.metrics.extrasTotal}</strong></div>
        <div class="history-item"><small style="color:var(--muted);">Extracted</small><strong>${parsed.batters.length}B • ${parsed.bowlers.length}W</strong></div>
    `;

    // Action buttons: Approve & Sync only shown if not yet synced
    const actionBar = $('revActionBar');
    if (state.currentSyncResult?.ok && state.currentSyncResult.status !== 'conflict') {
        actionBar.innerHTML = `<span class="tier-badge tier-HIGH">✓ Synced automatically to Supabase &amp; PitchStats Pro</span>`;
    } else {
        actionBar.innerHTML = `
            <button type="button" class="btn-primary" id="btnManualApproveSync" ${val.canManualApproveSync ? '' : 'disabled'}>
                ${val.canManualApproveSync ? '✓ Verify &amp; Sync to PitchStats Pro' : 'Fix Validation Errors to Enable Sync'}
            </button>
        `;
        $('btnManualApproveSync')?.addEventListener('click', async () => {
            const b = $('btnManualApproveSync');
            b.disabled = true;
            b.textContent = 'Syncing...';
            const res = await syncVerifiedScorecard(state.currentParsed, state.currentValidation, { manuallyVerified: true });
            state.currentSyncResult = res;
            if (res.ok && res.status === 'conflict') {
                showToast('Conflict with locked record — resolve in History tab');
            } else if (res.ok) {
                showToast('Verified scorecard synced to PitchStats Pro!');
            } else {
                showToast(`Queued for retry: ${res.error}`);
            }
            await refreshRemoteData();
            renderReviewTab();
            refreshSyncPill();
        });
    }

    // 10-layer validation report
    $('revChecksList').innerHTML = val.checks.map((c) => `
        <div class="check-item ${c.status === 'pass' ? '' : c.status}">
            <div>
                <strong>${esc(c.layer)}</strong>
                <small>${esc(c.detail)}</small>
            </div>
            <span class="tier-badge ${c.status === 'pass' ? 'tier-HIGH' : (c.status === 'warn' ? 'tier-MEDIUM' : 'tier-LOW')}">${c.status.toUpperCase()}</span>
        </div>
    `).join('') + (val.errors.length ? `
        <div style="margin-top:6px; padding:8px 10px; border-radius:9px; background:rgba(239,68,68,0.12); border:1px solid rgba(248,113,113,0.3); font-size:11px; color:var(--rose);">
            <strong>Errors blocking sync:</strong><br>${val.errors.map((e) => `• ${esc(e.message)}`).join('<br>')}
        </div>
    ` : '') + (val.warnings.length ? `
        <div style="margin-top:6px; padding:8px 10px; border-radius:9px; background:rgba(245,158,11,0.12); border:1px solid rgba(251,191,36,0.3); font-size:11px; color:var(--amber);">
            <strong>Warnings:</strong><br>${val.warnings.map((w) => `• ${esc(w.message)}`).join('<br>')}
        </div>
    ` : '');

    // Populate metadata editors
    $('edBatTeam').value = meta.battingTeam || '';
    $('edBowlTeam').value = meta.bowlingTeam || '';
    $('edInningsNum').value = String(meta.inningsNumber || 1);
    $('edTotalRuns').value = parsed.totalScore?.runs ?? '';
    $('edTotalWkts').value = parsed.totalScore?.wickets ?? '';
    $('edTotalOvers').value = parsed.totalScore?.oversCompleted ?? '';
    $('edExtrasTotal').value = parsed.extras?.total ?? 0;
    $('edMatchNo').value = meta.matchNo || '-';

    // Batters editable table
    $('revBatCount').textContent = String(parsed.batters.length);
    $('revBattersBody').innerHTML = parsed.batters.map((b, i) => {
        const hasErr = (b.fieldFlags || []).some((f) => f.severity === 'error');
        const hasWarn = (b.fieldFlags || []).some((f) => f.severity === 'warn');
        const rowCls = hasErr ? 'row-error' : (hasWarn ? 'row-warn' : '');
        const flagsNote = (b.fieldFlags || []).map((f) => f.reason).join(' • ');
        return `
        <tr class="${rowCls}" data-bat-i="${i}">
            <td><strong>#${i + 1}</strong></td>
            <td>
                <input type="text" class="name-cell ${getFieldFlagClass(b.fieldFlags, 'playerName')}" data-bf="playerName" value="${esc(b.playerName)}">
                ${flagsNote ? `<div class="flag-note">${esc(flagsNote)}</div>` : ''}
            </td>
            <td><input type="number" class="num-cell ${getFieldFlagClass(b.fieldFlags, 'runs')}" data-bf="runs" min="0" value="${b.runs}"></td>
            <td><input type="number" class="num-cell ${getFieldFlagClass(b.fieldFlags, 'balls')}" data-bf="balls" min="0" value="${b.balls}"></td>
            <td><input type="number" class="num-cell" data-bf="fours" min="0" value="${b.fours}"></td>
            <td><input type="number" class="num-cell" data-bf="sixes" min="0" value="${b.sixes}"></td>
            <td><input type="number" step="0.01" class="num-cell ${getFieldFlagClass(b.fieldFlags, 'strikeRate')}" data-bf="strikeRate" value="${b.strikeRate ?? ''}" placeholder="${b.computedStrikeRate ?? '-'}"></td>
            <td>
                <select data-bf="dismissalMode">
                    <option value="out" ${b.dismissalMode === 'out' ? 'selected' : ''}>Out</option>
                    <option value="not_out" ${b.dismissalMode === 'not_out' ? 'selected' : ''}>Not Out*</option>
                    <option value="run_out" ${b.dismissalMode === 'run_out' ? 'selected' : ''}>Run Out</option>
                    <option value="retired_hurt" ${b.dismissalMode === 'retired_hurt' ? 'selected' : ''}>Ret. Hurt</option>
                </select>
            </td>
            <td><input type="text" style="min-width:110px;" data-bf="dismissalText" value="${esc(b.dismissalText)}" placeholder="c X b Y"></td>
            <td><button type="button" class="btn-danger" style="padding:4px 7px;" data-del-bat="${i}">&times;</button></td>
        </tr>`;
    }).join('');

    // Bowlers editable table
    $('revBowlCount').textContent = String(parsed.bowlers.length);
    $('revBowlersBody').innerHTML = parsed.bowlers.map((bw, i) => {
        const hasErr = (bw.fieldFlags || []).some((f) => f.severity === 'error');
        const hasWarn = (bw.fieldFlags || []).some((f) => f.severity === 'warn');
        const rowCls = hasErr ? 'row-error' : (hasWarn ? 'row-warn' : '');
        const flagsNote = (bw.fieldFlags || []).map((f) => f.reason).join(' • ');
        return `
        <tr class="${rowCls}" data-bowl-i="${i}">
            <td><strong>#${i + 1}</strong></td>
            <td>
                <input type="text" class="name-cell ${getFieldFlagClass(bw.fieldFlags, 'playerName')}" data-wf="playerName" value="${esc(bw.playerName)}">
                ${flagsNote ? `<div class="flag-note">${esc(flagsNote)}</div>` : ''}
            </td>
            <td><input type="text" class="num-cell ${getFieldFlagClass(bw.fieldFlags, 'overs')}" data-wf="oversRaw" value="${esc(bw.oversRaw ?? bw.overs ?? '')}"></td>
            <td><input type="number" class="num-cell ${getFieldFlagClass(bw.fieldFlags, 'maidens')}" data-wf="maidens" min="0" value="${bw.maidens}"></td>
            <td><input type="number" class="num-cell" data-wf="runsConceded" min="0" value="${bw.runsConceded}"></td>
            <td><input type="number" class="num-cell" data-wf="wickets" min="0" max="10" value="${bw.wickets}"></td>
            <td><input type="number" step="0.01" class="num-cell ${getFieldFlagClass(bw.fieldFlags, 'economy')}" data-wf="economy" value="${bw.economy ?? ''}" placeholder="${bw.computedEconomy ?? '-'}"></td>
            <td><input type="number" class="num-cell" data-wf="wides" min="0" value="${bw.wides || 0}"></td>
            <td><input type="number" class="num-cell" data-wf="noBalls" min="0" value="${bw.noBalls || 0}"></td>
            <td>
                <select data-wf="bowlType">
                    <option value="pace" ${bw.bowlType !== 'spin' ? 'selected' : ''}>Faster</option>
                    <option value="spin" ${bw.bowlType === 'spin' ? 'selected' : ''}>Spinner</option>
                </select>
            </td>
            <td><button type="button" class="btn-danger" style="padding:4px 7px;" data-del-bowl="${i}">&times;</button></td>
        </tr>`;
    }).join('');

    bindReviewTableEvents();
}

function bindReviewTableEvents() {
    $('revBattersBody').querySelectorAll('input, select').forEach((el) => {
        el.addEventListener('change', () => {
            const tr = el.closest('tr');
            const idx = Number(tr.getAttribute('data-bat-i'));
            const b = state.currentParsed.batters[idx];
            if (!b) return;
            const field = el.getAttribute('data-bf');
            if (['runs', 'balls', 'fours', 'sixes'].includes(field)) {
                b[field] = Math.max(0, parseInt(el.value, 10) || 0);
                b.computedStrikeRate = computeStrikeRate(b.runs, b.balls);
            } else if (field === 'strikeRate') {
                b.strikeRate = el.value.trim() === '' ? null : Number(el.value);
            } else if (field === 'dismissalMode') {
                b.dismissalMode = el.value;
                b.isNotOut = el.value === 'not_out' || el.value === 'retired_hurt';
            } else if (field === 'playerName') {
                b.playerName = el.value.trim();
                b.playerKey = normalizePlayerKey(b.playerName);
                b.nameConfidence = 0.99;
                b.ocrConfidence = Math.max(b.ocrConfidence || 0, 0.95);
            } else {
                b[field] = el.value.trim();
            }
            state.currentSyncResult = null;
            revalidateCurrent();
        });
    });

    $('revBattersBody').querySelectorAll('[data-del-bat]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const idx = Number(btn.getAttribute('data-del-bat'));
            state.currentParsed.batters.splice(idx, 1);
            state.currentParsed.batters.forEach((b, i) => { b.battingPosition = i + 1; });
            state.currentSyncResult = null;
            revalidateCurrent();
        });
    });

    $('revBowlersBody').querySelectorAll('input, select').forEach((el) => {
        el.addEventListener('change', () => {
            const tr = el.closest('tr');
            const idx = Number(tr.getAttribute('data-bowl-i'));
            const bw = state.currentParsed.bowlers[idx];
            if (!bw) return;
            const field = el.getAttribute('data-wf');
            if (['maidens', 'runsConceded', 'wickets', 'wides', 'noBalls'].includes(field)) {
                bw[field] = Math.max(0, parseInt(el.value, 10) || 0);
                bw.computedEconomy = computeEconomy(bw.runsConceded, bw.oversRaw ?? bw.overs);
            } else if (field === 'oversRaw') {
                bw.oversRaw = el.value.trim();
                const ov = parseCricketOvers(bw.oversRaw);
                bw.overs = ov.overs;
                bw.oversBalls = ov.totalBalls;
                bw.oversValid = ov.valid;
                bw.computedEconomy = computeEconomy(bw.runsConceded, bw.oversRaw);
            } else if (field === 'economy') {
                bw.economy = el.value.trim() === '' ? null : Number(el.value);
            } else if (field === 'playerName') {
                bw.playerName = el.value.trim();
                bw.playerKey = normalizePlayerKey(bw.playerName);
                bw.nameConfidence = 0.99;
                bw.ocrConfidence = Math.max(bw.ocrConfidence || 0, 0.95);
            } else {
                bw[field] = el.value;
            }
            state.currentSyncResult = null;
            revalidateCurrent();
        });
    });

    $('revBowlersBody').querySelectorAll('[data-del-bowl]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const idx = Number(btn.getAttribute('data-del-bowl'));
            state.currentParsed.bowlers.splice(idx, 1);
            state.currentParsed.bowlers.forEach((bw, i) => { bw.bowlingPosition = i + 1; });
            state.currentSyncResult = null;
            revalidateCurrent();
        });
    });
}

// Metadata editor bindings
['edBatTeam', 'edBowlTeam', 'edInningsNum', 'edTotalRuns', 'edTotalWkts', 'edTotalOvers', 'edExtrasTotal', 'edMatchNo'].forEach((id) => {
    $(id).addEventListener('change', () => {
        if (!state.currentParsed) return;
        const p = state.currentParsed;
        p.metadata.battingTeam = $('edBatTeam').value.trim();
        p.metadata.bowlingTeam = $('edBowlTeam').value.trim();
        p.metadata.inningsNumber = Number($('edInningsNum').value) || 1;
        p.metadata.matchNo = $('edMatchNo').value.trim() || '-';
        if (!p.metadata.teams?.length && p.metadata.battingTeam && p.metadata.bowlingTeam) {
            p.metadata.teams = p.metadata.inningsNumber === 1
                ? [p.metadata.battingTeam, p.metadata.bowlingTeam]
                : [p.metadata.bowlingTeam, p.metadata.battingTeam];
        }
        const ovParsed = parseCricketOvers($('edTotalOvers').value.trim());
        p.totalScore = {
            runs: $('edTotalRuns').value === '' ? null : Math.max(0, parseInt($('edTotalRuns').value, 10) || 0),
            wickets: $('edTotalWkts').value === '' ? null : Math.min(10, Math.max(0, parseInt($('edTotalWkts').value, 10) || 0)),
            oversCompleted: ovParsed.valid ? ovParsed.overs : null,
            oversBalls: ovParsed.valid ? ovParsed.totalBalls : null
        };
        p.extras = { ...(p.extras || { breakdown: {} }), total: Math.max(0, parseInt($('edExtrasTotal').value, 10) || 0) };
        p.isPartial = false;
        state.currentSyncResult = null;
        revalidateCurrent();
    });
});

$('btnAddReviewBatter').addEventListener('click', () => {
    if (!state.currentParsed) return;
    state.currentParsed.batters.push({
        battingPosition: state.currentParsed.batters.length + 1,
        playerName: '',
        playerKey: '',
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: null,
        computedStrikeRate: null,
        dismissalText: '',
        dismissalMode: 'out',
        dismissedBy: '',
        isNotOut: false,
        ocrConfidence: 0.99,
        nameConfidence: 0.99,
        tableConfidence: 0.99,
        fieldFlags: []
    });
    revalidateCurrent();
});

$('btnAddReviewBowler').addEventListener('click', () => {
    if (!state.currentParsed) return;
    state.currentParsed.bowlers.push({
        bowlingPosition: state.currentParsed.bowlers.length + 1,
        playerName: '',
        playerKey: '',
        oversRaw: '0.0',
        overs: 0,
        oversBalls: 0,
        oversValid: true,
        maidens: 0,
        runsConceded: 0,
        wickets: 0,
        economy: null,
        computedEconomy: null,
        wides: 0,
        noBalls: 0,
        bowlType: 'pace',
        dismissals: [],
        ocrConfidence: 0.99,
        nameConfidence: 0.99,
        tableConfidence: 0.99,
        fieldFlags: []
    });
    revalidateCurrent();
});

// =========================================================================
// HISTORY, PENDING QUEUE & CONFLICT RESOLUTION TAB
// =========================================================================
async function renderHistoryTab() {
    const lastSync = getLastSyncTimestamp();
    $('lblLastSync').textContent = `Last sync: ${lastSync ? new Date(lastSync).toLocaleString() : 'Never'}`;

    const queue = getPendingQueue();
    $('lblQueueCount').textContent = `Pending: ${queue.length}`;
    $('pendingQueueList').innerHTML = queue.length === 0
        ? `<div class="empty-msg">No pending items — all verified records are synchronized.</div>`
        : queue.map((q) => `
            <div class="history-item">
                <div class="history-top">
                    <span>${esc(q.payload.match.match_name || q.dedupKey)} (Inn ${q.payload.innings.innings_number})</span>
                    <span class="tier-badge tier-MEDIUM">Retry #${q.attempts}</span>
                </div>
                <div class="history-meta">
                    <span>${q.payload.batters.length}B • ${q.payload.bowlers.length}W</span>
                    <span style="color:var(--rose);">${esc(q.lastError)}</span>
                </div>
            </div>
        `).join('');

    // Open Conflicts
    const conflicts = state.openConflicts;
    $('conflictsCard').style.display = conflicts.length > 0 ? 'block' : 'none';
    $('conflictsList').innerHTML = conflicts.map((c) => `
        <div class="history-item">
            <div class="history-top">
                <span>${esc(c.scanner_matches?.match_name || 'Match')} • Innings ${c.innings_number}</span>
                <span class="tier-badge tier-LOW">CONFLICT</span>
            </div>
            <div class="history-meta"><span>${esc(c.reason)}</span></div>
            <div class="grid-2" style="margin-top:6px;">
                <button type="button" class="btn-primary" data-resolve-accept="${c.id}">Accept New Scan</button>
                <button type="button" class="btn-secondary" data-resolve-keep="${c.id}">Keep Existing</button>
            </div>
        </div>
    `).join('');

    $('conflictsList').querySelectorAll('[data-resolve-accept]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const conf = conflicts.find((x) => x.id === btn.getAttribute('data-resolve-accept'));
            if (!conf) return;
            await resolveSyncConflict(conf, 'accept_incoming');
            showToast('Conflict resolved: new scan accepted');
            await refreshRemoteData();
            renderHistoryTab();
        });
    });

    $('conflictsList').querySelectorAll('[data-resolve-keep]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const conf = conflicts.find((x) => x.id === btn.getAttribute('data-resolve-keep'));
            if (!conf) return;
            await resolveSyncConflict(conf, 'keep_existing');
            showToast('Conflict resolved: kept manually verified stats');
            await refreshRemoteData();
            renderHistoryTab();
        });
    });

    // Scan History (merge remote + local)
    let remoteHist = [];
    if (state.session?.user) {
        try { remoteHist = await fetchRemoteScanHistory(25); } catch {}
    }
    const localHist = getLocalHistory();
    const combined = remoteHist.length > 0
        ? remoteHist.map((r) => ({
            title: `${r.match_key} (Inn ${r.innings_number || '?'})`,
            bat: r.batters_count,
            bowl: r.bowlers_count,
            conf: Math.round((Number(r.overall_confidence) || 0) * 100),
            tier: r.confidence_tier,
            status: r.sync_status,
            time: r.created_at
        }))
        : localHist.map((l) => ({
            title: `${l.matchName || l.matchKey} (Inn ${l.inningsNumber || '?'})`,
            bat: l.battersCount,
            bowl: l.bowlersCount,
            conf: Math.round((Number(l.confidence) || 0) * 100),
            tier: l.tier,
            status: l.syncStatus,
            time: l.timestamp
        }));

    $('scanHistoryList').innerHTML = combined.length === 0
        ? `<div class="empty-msg">No scans recorded yet.</div>`
        : combined.map((h) => `
            <div class="history-item">
                <div class="history-top">
                    <span>${esc(h.title)}</span>
                    <span class="tier-badge tier-${esc(h.tier || 'MANUAL')}">${esc(h.status)}</span>
                </div>
                <div class="history-meta">
                    <span>${h.bat}B • ${h.bowl}W • ${h.conf}% conf</span>
                    <span>${h.time ? new Date(h.time).toLocaleString() : ''}</span>
                </div>
            </div>
        `).join('');

    // Error log
    const errs = getErrorLog();
    $('errorLogList').innerHTML = errs.length === 0
        ? `<div class="empty-msg">Zero errors logged.</div>`
        : errs.slice(0, 15).map((e) => `
            <div class="history-item">
                <div class="history-meta"><strong>${esc(e.context)}</strong><span>${new Date(e.timestamp).toLocaleTimeString()}</span></div>
                <div style="font-size:11px; color:var(--rose);">${esc(e.message)}</div>
            </div>
        `).join('');
}

$('btnRetryQueue').addEventListener('click', async () => {
    const res = await flushPendingSyncQueue();
    showToast(`Flushed ${res.flushed} queued item(s). Remaining: ${res.remaining}`);
    await refreshRemoteData();
    renderHistoryTab();
    refreshSyncPill();
});

$('btnRefreshHistory').addEventListener('click', async () => {
    await refreshRemoteData();
    renderHistoryTab();
});

// =========================================================================
// SETTINGS & SUPABASE AUTH
// =========================================================================
function hydrateSettingsUI() {
    const cfg = loadConfig();
    $('cfgSupabaseUrl').value = cfg.supabaseUrl || '';
    $('cfgSupabaseAnonKey').value = cfg.supabaseAnonKey || '';
    $('cfgAutoSync').checked = cfg.autoSyncHighConfidence !== false;
    $('cfgUseEdgeFn').checked = Boolean(cfg.useEdgeFunction);

    $('thHighMin').value = cfg.thresholds.highConfidenceMin;
    $('thMedMin').value = cfg.thresholds.mediumConfidenceMin;
    $('thMinRow').value = cfg.thresholds.minRowConfidenceForHigh;
    $('thSrTol').value = cfg.thresholds.strikeRateTolerance;
}

$('btnSaveConfig').addEventListener('click', async () => {
    const cur = loadConfig();
    const url = $('cfgSupabaseUrl').value.trim();
    const key = $('cfgSupabaseAnonKey').value.trim();
    if (key.includes('service_role')) {
        showToast('Blocked: NEVER enter a service_role key in the frontend!');
        return;
    }
    saveConfig({
        ...cur,
        supabaseUrl: url,
        supabaseAnonKey: key,
        autoSyncHighConfidence: $('cfgAutoSync').checked,
        useEdgeFunction: $('cfgUseEdgeFn').checked
    });
    getSupabaseClient(true);
    await initAuthAndSync();
    showToast('Backend configuration saved');
});

$('btnSaveThresholds').addEventListener('click', () => {
    const cur = loadConfig();
    saveConfig({
        ...cur,
        thresholds: {
            ...cur.thresholds,
            highConfidenceMin: Math.max(0.7, Math.min(0.99, Number($('thHighMin').value) || 0.88)),
            mediumConfidenceMin: Math.max(0.5, Math.min(0.9, Number($('thMedMin').value) || 0.68)),
            minRowConfidenceForHigh: Math.max(0.5, Math.min(0.98, Number($('thMinRow').value) || 0.78)),
            strikeRateTolerance: Math.max(0.05, Math.min(2.0, Number($('thSrTol').value) || 0.35))
        }
    });
    showToast('Validation thresholds updated');
});

$('btnSignIn').addEventListener('click', async () => {
    try {
        await signInEmail($('authEmail').value.trim(), $('authPassword').value);
        showToast('Signed in to Supabase');
        await initAuthAndSync();
    } catch (err) {
        showToast(`Sign in failed: ${err.message}`);
    }
});

$('btnSignUp').addEventListener('click', async () => {
    try {
        await signUpEmail($('authEmail').value.trim(), $('authPassword').value);
        showToast('Account created — check email if confirmation is enabled');
    } catch (err) {
        showToast(`Sign up failed: ${err.message}`);
    }
});

$('btnSignOut').addEventListener('click', async () => {
    await signOutUser();
    state.session = null;
    updateAuthUI();
    refreshSyncPill();
    showToast('Signed out');
});

function updateAuthUI() {
    const signedIn = Boolean(state.session?.user);
    $('authSignedOutView').style.display = signedIn ? 'none' : 'block';
    $('authSignedInView').style.display = signedIn ? 'block' : 'none';
    if (signedIn) {
        $('signedInEmailLabel').textContent = `Signed in as ${state.session.user.email}`;
        $('authStatusText').textContent = `Synced account: ${state.session.user.email}`;
    } else {
        $('authStatusText').textContent = 'Personal Cricket OCR & Auto-Sync';
    }
}

async function refreshRemoteData() {
    if (!state.session?.user) return;
    try {
        state.knownMatches = await fetchKnownMatches(40);
        const sel = $('ctxExistingMatch');
        const prevVal = sel.value;
        sel.innerHTML = `<option value="">Create / Match Automatically by Teams &amp; Match #</option>` +
            state.knownMatches.map((m) => `<option value="${esc(m.id)}">${esc(m.match_name || `${m.team1} vs ${m.team2}`)} (#${esc(m.match_no)} • ${esc(m.format)})</option>`).join('');
        sel.value = prevVal;
    } catch {}

    try {
        state.openConflicts = await fetchOpenConflicts();
    } catch {
        state.openConflicts = [];
    }
    refreshSyncPill();
}

async function initAuthAndSync() {
    hydrateSettingsUI();
    state.session = await getCurrentSession();
    updateAuthUI();
    onAuthChanged(async (sess) => {
        state.session = sess;
        updateAuthUI();
        if (sess?.user) {
            await flushPendingSyncQueue();
            await refreshRemoteData();
        }
        refreshSyncPill();
    });
    if (state.session?.user) {
        await flushPendingSyncQueue();
        await refreshRemoteData();
    }
    refreshSyncPill();
}

window.addEventListener('online', async () => {
    if (state.session?.user && getPendingQueue().length > 0) {
        const res = await flushPendingSyncQueue();
        if (res.flushed > 0) showToast(`Back online — auto-synced ${res.flushed} queued scan(s)!`);
        await refreshRemoteData();
    }
    refreshSyncPill();
});

window.addEventListener('offline', refreshSyncPill);

initAuthAndSync();
