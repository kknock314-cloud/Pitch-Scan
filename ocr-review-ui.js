/**
 * PitchStats Pro — OCR Confidence Verification, Manual Correction & Debug UI
 */

import { CricketTableParser } from './cricket-table-parser.js';

export function createOcrReviewController({
    drawerEl, offlineBadgeEl, offlineDownloadBtnEl, statusEl,
    onApplyMappedRows, findBowlerRole, showToast
}) {
    let lastScanResult = null;
    let showDebugRaw = false;

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const tierClass = (t) => (t === 'high' ? 'ocr-tier-high' : (t === 'medium' ? 'ocr-tier-med' : 'ocr-tier-low'));
    const tierLabel = (t) => (t === 'high' ? 'HIGH' : (t === 'medium' ? 'CHECK' : 'FIX'));

    function updateOfflineBadge(status) {
        if (!offlineBadgeEl || !status) return;
        offlineBadgeEl.textContent = status.label;
        offlineBadgeEl.className = `ocr-offline-pill ${status.readyOffline ? 'is-ready' : 'is-needed'}`;
        if (offlineDownloadBtnEl) offlineDownloadBtnEl.style.display = status.readyOffline ? 'none' : 'inline-flex';
    }

    function openReview(scanResult, autoPopulatedHighOnly = false) {
        lastScanResult = scanResult;
        if (!drawerEl) return;
        if (!scanResult) { drawerEl.style.display = 'none'; drawerEl.innerHTML = ''; return; }
        (scanResult.batters || []).forEach(b => { if (b.selected === undefined) b.selected = true; });
        (scanResult.bowlers || []).forEach(bw => { if (bw.selected === undefined) bw.selected = true; });
        drawerEl.style.display = 'block';
        render(autoPopulatedHighOnly);
    }

    function closeReview() {
        if (drawerEl) drawerEl.style.display = 'none';
    }

    function revalidateRowInPlace(role, idx) {
        if (!lastScanResult) return;
        const item = (role === 'batter' ? lastScanResult.batters : lastScanResult.bowlers)[idx];
        if (!item) return;
        if (role === 'batter') {
            item.validation = CricketTableParser.validateBatterCandidate(item);
            item.sr.value = item.validation.expectedSR;
            const ok = item.validation.valid && !item.nameInfo.uncertainName && item.nameInfo.name.length >= 2;
            item.tier = ok ? 'high' : (item.validation.valid ? 'medium' : 'low');
        } else {
            item.validation = CricketTableParser.validateBowlerCandidate(item);
            item.er.value = item.validation.expectedER ?? item.er.value;
            const ok = item.validation.valid && !item.nameInfo.uncertainName && item.nameInfo.name.length >= 2;
            item.tier = ok ? 'high' : (item.validation.valid ? 'medium' : 'low');
        }
    }

    function renderBatterCard(b, idx) {
        const allIssues = [...(b.nameInfo?.issues || []), ...(b.validation?.issues || [])];
        const suggs = Array.isArray(b.nameInfo?.suggestions) ? b.nameInfo.suggestions : [];
        const mode = b.dismissal?.dismissalMode || 'out';
        return `
        <div class="ocr-rev-card ${tierClass(b.tier)}" data-role="batter" data-idx="${idx}">
            <div class="ocr-rev-top">
                <label class="ocr-rev-chk">
                    <input type="checkbox" class="ocr-row-sel" ${b.selected !== false ? 'checked' : ''}>
                    <span class="ocr-tier-badge ${tierClass(b.tier)}">${tierLabel(b.tier)} ${b.overallConfidence}%</span>
                </label>
                <span class="ocr-rev-sr">SR: <strong>${b.sr?.value ?? '-'}</strong>${b.validation?.srValid === true ? ' ✓' : (b.validation?.srValid === false ? ' ⚠' : '')}</span>
                <select class="ocr-rev-dism" title="Dismissal status">
                    <option value="out" ${mode === 'out' ? 'selected' : ''}>Out</option>
                    <option value="not_out" ${mode === 'not_out' ? 'selected' : ''}>Not Out*</option>
                    <option value="run_out" ${mode === 'run_out' ? 'selected' : ''}>Run Out</option>
                    <option value="retired_hurt" ${mode === 'retired_hurt' ? 'selected' : ''}>Ret. Hurt</option>
                </select>
            </div>
            <div class="ocr-rev-name-row">
                <input type="text" class="ocr-inp-name ${tierClass(b.nameInfo?.tier)}" value="${esc(b.nameInfo?.name)}" placeholder="Batter name">
            </div>
            ${suggs.length > 0 ? `<div class="ocr-sugg-row"><span>Suggestions (manual pick):</span>${suggs.map(s => `<button type="button" class="ocr-sugg-chip" data-sugg="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : ''}
            <div class="ocr-rev-grid-4">
                <label><span>R</span><input type="number" min="0" class="ocr-inp-r ${tierClass(b.r?.tier)}" value="${esc(b.r?.value)}"></label>
                <label><span>B</span><input type="number" min="0" class="ocr-inp-b ${tierClass(b.b?.tier)}" value="${esc(b.b?.value)}"></label>
                <label><span>4s</span><input type="number" min="0" class="ocr-inp-4s ${tierClass(b.fours?.tier)}" value="${esc(b.fours?.value)}"></label>
                <label><span>6s</span><input type="number" min="0" class="ocr-inp-6s ${tierClass(b.sixes?.tier)}" value="${esc(b.sixes?.value)}"></label>
            </div>
            ${b.dismissal?.dismissalText ? `<div class="ocr-rev-sub">Dismissal: ${esc(b.dismissal.dismissalText)}${b.dismissal.dismissedBy ? ` → <b>b ${esc(b.dismissal.dismissedBy)}</b>` : ''}</div>` : ''}
            ${allIssues.length > 0 ? `<div class="ocr-rev-warn">${allIssues.map(msg => `<div>⚠ ${esc(msg)}</div>`).join('')}</div>` : ''}
        </div>`;
    }

    function renderBowlerCard(bw, idx) {
        const allIssues = [...(bw.nameInfo?.issues || []), ...(bw.validation?.issues || [])];
        const suggs = Array.isArray(bw.nameInfo?.suggestions) ? bw.nameInfo.suggestions : [];
        return `
        <div class="ocr-rev-card ${tierClass(bw.tier)}" data-role="bowler" data-idx="${idx}">
            <div class="ocr-rev-top">
                <label class="ocr-rev-chk">
                    <input type="checkbox" class="ocr-row-sel" ${bw.selected !== false ? 'checked' : ''}>
                    <span class="ocr-tier-badge ${tierClass(bw.tier)}">${tierLabel(bw.tier)} ${bw.overallConfidence}%</span>
                </label>
                <span class="ocr-rev-sr">Econ: <strong>${bw.er?.value ?? '-'}</strong>${bw.validation?.erValid === true ? ' ✓' : (bw.validation?.erValid === false ? ' ⚠' : '')}</span>
                ${bw.dismissals?.length ? `<span class="ocr-rev-vics">Wkts: ${esc(bw.dismissals.join(', '))}</span>` : ''}
            </div>
            <div class="ocr-rev-name-row">
                <input type="text" class="ocr-inp-name ${tierClass(bw.nameInfo?.tier)}" value="${esc(bw.nameInfo?.name)}" placeholder="Bowler name">
            </div>
            ${suggs.length > 0 ? `<div class="ocr-sugg-row"><span>Suggestions (manual pick):</span>${suggs.map(s => `<button type="button" class="ocr-sugg-chip" data-sugg="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : ''}
            <div class="ocr-rev-grid-6">
                <label><span>O</span><input type="text" class="ocr-inp-o ${tierClass(bw.o?.tier)}" value="${esc(bw.o?.value)}"></label>
                <label><span>M</span><input type="number" min="0" class="ocr-inp-m ${tierClass(bw.m?.tier)}" value="${esc(bw.m?.value)}"></label>
                <label><span>R</span><input type="number" min="0" class="ocr-inp-r ${tierClass(bw.r?.tier)}" value="${esc(bw.r?.value)}"></label>
                <label><span>W</span><input type="number" min="0" max="10" class="ocr-inp-w ${tierClass(bw.w?.tier)}" value="${esc(bw.w?.value)}"></label>
                <label><span>WD</span><input type="number" min="0" class="ocr-inp-wd" value="${bw.wd ? esc(bw.wd.value) : ''}" placeholder="-"></label>
                <label><span>NB</span><input type="number" min="0" class="ocr-inp-nb" value="${bw.nb ? esc(bw.nb.value) : ''}" placeholder="-"></label>
            </div>
            ${allIssues.length > 0 ? `<div class="ocr-rev-warn">${allIssues.map(msg => `<div>⚠ ${esc(msg)}</div>`).join('')}</div>` : ''}
        </div>`;
    }

    function renderDebugBlock(res) {
        if (!showDebugRaw) return '';
        const filesHtml = (res.debugFiles || []).map(df => `
            <div class="ocr-dbg-file">
                <div class="ocr-dbg-meta">
                    <strong>${esc(df.fileLabel)}</strong> • ${df.characteristics?.width}×${df.characteristics?.height} •
                    Theme: <b>${esc(df.characteristics?.theme)}</b> • Sharpness: ${df.characteristics?.sharpnessScore} •
                    Row Retries: ${df.rowRetriesImproved}/${df.rowRetriesAttempted} • ${df.durationMs}ms
                </div>
                ${(df.passesRun || []).map((p, i) => `
                    <div class="ocr-dbg-pass">
                        <div class="ocr-dbg-pass-h">Pass ${i + 1} (${esc(p.preset)}) • Conf ${p.meanConfidence}% • ${p.wordCount} words • ${p.batCount}B/${p.bowlCount}W • Headers: ${esc((p.headers || []).join(' | ') || 'none')}</div>
                        <pre>${esc(p.rawText || '(empty)')}</pre>
                    </div>
                `).join('')}
            </div>
        `).join('');
        return `<div class="ocr-dbg-wrap">${filesHtml}</div>`;
    }

    function render(autoPopulatedNotice = false) {
        if (!drawerEl || !lastScanResult) return;
        const res = lastScanResult;
        const s = res.summary || { highCount: 0, mediumCount: 0, lowCount: 0 };
        const metaBits = [];
        if (res.metadata?.totalRuns !== null && res.metadata?.totalRuns !== undefined) {
            metaBits.push(`Total: ${res.metadata.totalRuns}${res.metadata.totalWkts !== null ? '/' + res.metadata.totalWkts : ''}${res.metadata.totalOvers ? ` (${res.metadata.totalOvers} ov)` : ''}`);
        }
        if (res.metadata?.extrasRuns !== null && res.metadata?.extrasRuns !== undefined) metaBits.push(`Extras: ${res.metadata.extrasRuns}`);

        drawerEl.innerHTML = `
        <div class="ocr-rev-panel">
            <div class="ocr-rev-header">
                <div>
                    <div class="ocr-rev-title">🔍 OCR Verification & Confidence Review</div>
                    <div class="ocr-rev-counts">
                        <span class="ocr-cnt-chip is-high">${s.highCount} High</span>
                        <span class="ocr-cnt-chip is-med">${s.mediumCount} Check</span>
                        <span class="ocr-cnt-chip is-low">${s.lowCount} Fix</span>
                        ${metaBits.length ? `<span class="ocr-cnt-chip is-meta">${esc(metaBits.join(' • '))}</span>` : ''}
                    </div>
                </div>
                <button type="button" class="ocr-rev-close" id="ocrRevCloseBtn" title="Close review">&times;</button>
            </div>
            ${autoPopulatedNotice
                ? `<div class="ocr-rev-info">✓ All high-confidence validated rows were populated automatically. Raw OCR debug remains available below.</div>`
                : `<div class="ocr-rev-info">Edit any amber/red fields below, then tap <strong>Apply Verified Rows</strong>. Uncertain values are never silently changed.</div>`}
            ${res.inningsWarnings?.length ? `<div class="ocr-rev-warn" style="margin-bottom:8px;">${res.inningsWarnings.map(w => `<div>⚠ ${esc(w)}</div>`).join('')}</div>` : ''}
            ${res.batters.length > 0 ? `<div class="ocr-rev-sec-h">🏏 Detected Batters (${res.batters.length})</div><div class="ocr-rev-list">${res.batters.map((b, i) => renderBatterCard(b, i)).join('')}</div>` : ''}
            ${res.bowlers.length > 0 ? `<div class="ocr-rev-sec-h" style="margin-top:8px;">⚾ Detected Bowlers (${res.bowlers.length})</div><div class="ocr-rev-list">${res.bowlers.map((bw, i) => renderBowlerCard(bw, i)).join('')}</div>` : ''}
            <div class="ocr-rev-actions">
                ${!autoPopulatedNotice && (res.batters.length + res.bowlers.length > 0) ? `<button type="button" class="ocr-scan-btn" id="ocrApplyVerifiedBtn">✓ Apply Verified Rows</button>` : ''}
                <button type="button" class="pr-btn-secondary" id="ocrToggleDebugBtn" style="padding:6px 10px;font-size:10.5px;">${showDebugRaw ? 'Hide Raw OCR' : 'Raw OCR Debug'}</button>
            </div>
            ${renderDebugBlock(res)}
        </div>`;

        bindReviewEvents();
    }

    function bindReviewEvents() {
        drawerEl.querySelector('#ocrRevCloseBtn')?.addEventListener('click', closeReview);
        drawerEl.querySelector('#ocrToggleDebugBtn')?.addEventListener('click', () => { showDebugRaw = !showDebugRaw; render(false); });

        drawerEl.querySelectorAll('.ocr-rev-card').forEach(card => {
            const role = card.getAttribute('data-role');
            const idx = Number(card.getAttribute('data-idx'));
            const item = (role === 'batter' ? lastScanResult.batters : lastScanResult.bowlers)[idx];
            if (!item) return;

            card.querySelector('.ocr-row-sel')?.addEventListener('change', (e) => { item.selected = e.target.checked; });
            card.querySelector('.ocr-inp-name')?.addEventListener('input', (e) => {
                item.nameInfo.name = e.target.value.trim();
                item.nameInfo.uncertainName = item.nameInfo.name.length < 2;
                item.nameInfo.tier = item.nameInfo.uncertainName ? 'low' : 'high';
                item.nameInfo.issues = [];
            });
            card.querySelectorAll('.ocr-sugg-chip').forEach(btn => {
                btn.addEventListener('click', () => {
                    item.nameInfo.name = btn.getAttribute('data-sugg') || '';
                    item.nameInfo.uncertainName = false;
                    item.nameInfo.confidence = 96;
                    item.nameInfo.tier = 'high';
                    item.nameInfo.issues = [];
                    revalidateRowInPlace(role, idx);
                    render(false);
                });
            });

            if (role === 'batter') {
                card.querySelector('.ocr-rev-dism')?.addEventListener('change', (e) => {
                    const m = e.target.value;
                    item.dismissal.dismissalMode = m;
                    item.dismissal.status = m === 'not_out' ? 'not_out' : (m === 'retired_hurt' ? 'retired_hurt' : 'out');
                    item.dismissal.runOut = m === 'run_out';
                    item.dismissal.retiredHurt = m === 'retired_hurt';
                });
                const syncBat = () => {
                    item.r.value = parseInt(card.querySelector('.ocr-inp-r').value, 10) || 0;
                    item.b.value = parseInt(card.querySelector('.ocr-inp-b').value, 10) || 0;
                    item.fours.value = parseInt(card.querySelector('.ocr-inp-4s').value, 10) || 0;
                    item.sixes.value = parseInt(card.querySelector('.ocr-inp-6s').value, 10) || 0;
                    revalidateRowInPlace('batter', idx);
                    const srEl = card.querySelector('.ocr-rev-sr strong');
                    if (srEl) srEl.textContent = item.sr.value ?? '-';
                };
                card.querySelectorAll('.ocr-inp-r, .ocr-inp-b, .ocr-inp-4s, .ocr-inp-6s').forEach(inp => inp.addEventListener('input', syncBat));
            } else {
                const syncBowl = () => {
                    item.o.value = card.querySelector('.ocr-inp-o').value.trim();
                    item.m.value = parseInt(card.querySelector('.ocr-inp-m').value, 10) || 0;
                    item.r.value = parseInt(card.querySelector('.ocr-inp-r').value, 10) || 0;
                    item.w.value = parseInt(card.querySelector('.ocr-inp-w').value, 10) || 0;
                    const wdRaw = card.querySelector('.ocr-inp-wd').value.trim();
                    const nbRaw = card.querySelector('.ocr-inp-nb').value.trim();
                    item.wd = wdRaw !== '' ? { value: parseInt(wdRaw, 10) || 0, confidence: 95, tier: 'high' } : null;
                    item.nb = nbRaw !== '' ? { value: parseInt(nbRaw, 10) || 0, confidence: 95, tier: 'high' } : null;
                    revalidateRowInPlace('bowler', idx);
                    const ecEl = card.querySelector('.ocr-rev-sr strong');
                    if (ecEl) ecEl.textContent = item.er.value ?? '-';
                };
                card.querySelectorAll('.ocr-inp-o, .ocr-inp-m, .ocr-inp-r, .ocr-inp-w, .ocr-inp-wd, .ocr-inp-nb').forEach(inp => inp.addEventListener('input', syncBowl));
            }
        });

        drawerEl.querySelector('#ocrApplyVerifiedBtn')?.addEventListener('click', () => {
            const mapped = CricketTableParser.mapToPitchStatsSchema(lastScanResult, { findBowlerRole, onlyIncludeSelected: true });
            if (mapped.batters.length === 0 && mapped.bowlers.length === 0) {
                showToast?.('Select at least one row to apply');
                return;
            }
            onApplyMappedRows?.(mapped, lastScanResult);
            if (statusEl) statusEl.textContent = `Applied ${mapped.batters.length} batters & ${mapped.bowlers.length} bowlers (SS discarded from memory).`;
            closeReview();
        });
    }

    return { updateOfflineBadge, openReview, closeReview, getLastScanResult: () => lastScanResult };
}
