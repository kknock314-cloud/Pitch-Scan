/**
 * PitchStats Pro — Pitch Report Understanding & Ground Intelligence UI
 * Allows pasting raw pitch reports + ground/pitch/format metadata, parses surface/bowling/
 * strip/dew/par signals, saves to Firestore `pitchReports` + localStorage cache,
 * compares similarity with past pitch reports, and builds ground characteristics.
 */

import { PitchIntelligenceEngine } from './pitch-intelligence.js';

export function createPitchReportTool({
    containerEl,
    db,
    collection,
    addDoc,
    deleteDoc,
    doc,
    onSnapshot,
    serverTimestamp,
    getIsAdmin,
    getAllMatches,
    showToast,
    onChange
}) {
    if (!containerEl) return { refresh: () => {} };

    const STORAGE_KEY = 'pitchstats_pitch_reports_v1';
    let savedReports = [];
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) savedReports = arr;
        }
    } catch (e) {}

    const draft = {
        venue: '',
        pitchNo: '',
        format: 'T20',
        stripState: '',
        rawText: '',
        currentAnalysis: null,
        selectedGround: ''
    };

    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    function persistLocal() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(savedReports));
        } catch (e) {}
    }

    function getGroundSuggestions() {
        const set = new Set();
        (getAllMatches?.() || []).forEach(m => {
            if (m.venue && m.venue !== '-' && m.venue !== 'Unknown Venue') set.add(String(m.venue).trim());
        });
        savedReports.forEach(r => {
            const v = r.parsed?.venue || r.venue;
            if (v && v !== 'Unspecified Ground') set.add(String(v).trim());
        });
        return [...set].sort((a, b) => a.localeCompare(b));
    }

    function runCurrentParse() {
        const kb = PitchIntelligenceEngine.learnFromReportsAndMatches(savedReports, getAllMatches?.() || []);
        const venueLow = (draft.venue || '').trim().toLowerCase();
        const venueBoosts = kb.learnedWeights || {};
        const parsed = PitchIntelligenceEngine.parsePitchReport(
            draft.rawText,
            {
                venue: draft.venue,
                pitchNo: draft.pitchNo,
                format: draft.format,
                stripState: draft.stripState
            },
            venueBoosts
        );

        // Compare against all saved reports (excluding identical text/id if already saved)
        const similarities = savedReports
            .map(r => {
                const otherParsed = r.parsed || PitchIntelligenceEngine.parsePitchReport(r.rawText, r, venueBoosts);
                const sim = PitchIntelligenceEngine.computePitchSimilarity(parsed, otherParsed);
                return {
                    id: r.id,
                    venue: otherParsed.venue,
                    pitchNo: otherParsed.pitchNo,
                    format: otherParsed.format,
                    summary: otherParsed.summary,
                    ...sim
                };
            })
            .filter(item => item.scorePct >= 15)
            .sort((a, b) => b.scorePct - a.scorePct)
            .slice(0, 5);

        // Find matching ground profile if ground name matches
        const groundProfile = kb.grounds.find(g =>
            venueLow && g.groundName.toLowerCase().includes(venueLow)
        ) || null;

        draft.currentAnalysis = { parsed, similarities, groundProfile, kb };
        return draft.currentAnalysis;
    }

    async function handleSaveReport() {
        const txt = String(draft.rawText || '').trim();
        if (!txt) {
            showToast?.('Paste or enter a pitch report first');
            return;
        }

        const kb = PitchIntelligenceEngine.learnFromReportsAndMatches(savedReports, getAllMatches?.() || []);
        const parsed = PitchIntelligenceEngine.parsePitchReport(
            txt,
            {
                venue: draft.venue,
                pitchNo: draft.pitchNo,
                format: draft.format,
                stripState: draft.stripState
            },
            kb.learnedWeights
        );

        const record = {
            venue: parsed.venue,
            pitchNo: parsed.pitchNo,
            format: parsed.format,
            stripState: parsed.stripState,
            rawText: txt,
            parsed,
            createdAtMs: Date.now()
        };

        try {
            if (db && collection && addDoc) {
                const ref = await addDoc(collection(db, 'pitchReports'), {
                    ...record,
                    createdAt: serverTimestamp ? serverTimestamp() : new Date()
                });
                record.id = ref.id;
            } else {
                record.id = `local_${Date.now()}`;
            }

            if (!savedReports.some(x => x.id && x.id === record.id)) {
                savedReports = [record, ...savedReports];
                persistLocal();
            }
            draft.selectedGround = parsed.venue;
            showToast?.(`Pitch report saved & learned (${parsed.venue})`);
            render();
            onChange?.({ savedReports, kb: PitchIntelligenceEngine.learnFromReportsAndMatches(savedReports, getAllMatches?.() || []) });
        } catch (err) {
            // Fallback to local save if Firestore write fails offline or due to rules
            record.id = `local_${Date.now()}`;
            savedReports = [record, ...savedReports];
            persistLocal();
            showToast?.('Saved locally (will sync when online)');
            render();
        }
    }

    async function handleDeleteReport(id) {
        if (!id) return;
        savedReports = savedReports.filter(r => r.id !== id);
        persistLocal();
        if (db && deleteDoc && doc && !String(id).startsWith('local_')) {
            try {
                await deleteDoc(doc(db, 'pitchReports', id));
            } catch (e) {}
        }
        showToast?.('Pitch report removed');
        render();
        onChange?.({ savedReports, kb: PitchIntelligenceEngine.learnFromReportsAndMatches(savedReports, getAllMatches?.() || []) });
    }

    function renderAnalysisPreview(analysis) {
        if (!analysis || !String(draft.rawText || '').trim()) {
            return `<div class="pr-empty">Paste any pitch report above (e.g. grass cover, moisture, dew, used strip, par score, pace vs spin) to extract surface intelligence, compare similarity with saved reports, and update ground characteristics.</div>`;
        }

        const { parsed, similarities, groundProfile } = analysis;

        const chipsHtml = parsed.activeSignalLabels.length > 0
            ? `<div class="pr-chip-row">${parsed.activeSignalLabels.map(lbl => `<span class="pr-chip">${esc(lbl)}</span>`).join('')}</div>`
            : `<div class="pr-muted">No strong pitch/bowling keywords detected yet — add more surface details for higher confidence.</div>`;

        const phrasesHtml = parsed.keyPhrases.length > 0
            ? `<ul class="pr-phrase-list">${parsed.keyPhrases.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`
            : '';

        const simHtml = similarities.length > 0
            ? `<div class="pr-sim-box">
                <div class="pr-sub-title">🧬 Similarity With Saved Pitch Reports (Top ${similarities.length})</div>
                ${similarities.map(s => `
                    <div class="pr-sim-card">
                        <div class="pr-sim-top">
                            <strong>${esc(s.venue)} ${s.pitchNo ? `(${esc(s.pitchNo)})` : ''} • ${esc(s.format)}</strong>
                            <span class="pr-sim-pct">${s.scorePct}% Match</span>
                        </div>
                        <div class="pr-sim-meta">${esc(s.summary)}</div>
                        ${s.sharedTraits.length ? `<div class="pr-sim-traits">Shared: ${s.sharedTraits.map(t => esc(t)).join(', ')}</div>` : ''}
                    </div>
                `).join('')}
               </div>`
            : `<div class="pr-muted" style="margin-top:8px;">No prior saved pitch reports to compare similarity yet — save this report to build your comparison library.</div>`;

        const groundBoxHtml = groundProfile ? `
            <div class="pr-ground-learned">
                <div class="pr-sub-title">🏟️ Ground Profile: ${esc(groundProfile.groundName)} (${groundProfile.reportCount} report${groundProfile.reportCount === 1 ? '' : 's'}${groundProfile.linkedMatchCount ? `, ${groundProfile.linkedMatchCount} matches` : ''})</div>
                <div class="pr-ground-summary">${esc(groundProfile.characterSummary)}</div>
            </div>
        ` : '';

        return `
        <div class="pr-result-panel">
            <div class="pr-result-top">
                <div>
                    <div class="pr-kicker">UNDERSTOOD PITCH PROFILE</div>
                    <div class="pr-summary-txt">${esc(parsed.summary)}</div>
                </div>
                <span class="pr-conf-pill">${parsed.confidencePct}% Read Conf.</span>
            </div>

            <div class="pr-grid-3">
                <div class="pr-kv"><span>Surface</span><strong>${esc(parsed.surfaceBalance)}</strong></div>
                <div class="pr-kv"><span>Bowling</span><strong>${esc(parsed.bowlingLean)}</strong></div>
                <div class="pr-kv"><span>Strip / Toss</span><strong>${esc(parsed.stripState)} • ${esc(parsed.tossLean)}</strong></div>
            </div>

            ${(parsed.explicit.parMid || parsed.explicit.dayNumber || parsed.explicit.boundaryMinM) ? `
                <div class="pr-grid-3" style="margin-top:6px;">
                    <div class="pr-kv"><span>Extracted Par</span><strong>${parsed.explicit.parMid ? `~${parsed.explicit.parMid}${parsed.explicit.parLow && parsed.explicit.parHigh ? ` (${parsed.explicit.parLow}-${parsed.explicit.parHigh})` : ''}` : 'N/A'}</strong></div>
                    <div class="pr-kv"><span>Day / Strip</span><strong>${parsed.explicit.dayNumber ? `Day ${parsed.explicit.dayNumber}` : (parsed.pitchNo || 'N/A')}</strong></div>
                    <div class="pr-kv"><span>Boundaries</span><strong>${parsed.explicit.boundaryMinM ? `${parsed.explicit.boundaryMinM}m–${parsed.explicit.boundaryMaxM}m` : 'N/A'}</strong></div>
                </div>
            ` : ''}

            <div style="margin-top:9px;">
                <div class="pr-sub-title">Detected Pitch Signals</div>
                ${chipsHtml}
            </div>

            ${phrasesHtml ? `<div style="margin-top:9px;"><div class="pr-sub-title">Key Extracted Statements</div>${phrasesHtml}</div>` : ''}
            ${groundBoxHtml}
            ${simHtml}
        </div>`;
    }

    function renderGroundLibrary(kb) {
        const grounds = kb?.grounds || [];
        const groundsHtml = grounds.length > 0
            ? `<div class="pr-ground-list">${grounds.map(g => `
                <div class="pr-ground-card">
                    <div class="pr-ground-head">
                        <strong>🏟️ ${esc(g.groundName)}</strong>
                        <span class="pr-badge">${g.reportCount} Report${g.reportCount === 1 ? '' : 's'}${g.linkedMatchCount ? ` • ${g.linkedMatchCount}M` : ''}</span>
                    </div>
                    <div class="pr-ground-summary">${esc(g.characterSummary)}</div>
                    ${g.avg1st !== null ? `<div class="pr-ground-stats">DB Avg: <b>${g.avg1st}</b> (1st) / <b>${g.avg2nd ?? '-'}</b> (2nd)${g.chaseWinPct !== null ? ` • Chase Win: <b>${g.chaseWinPct}%</b>` : ''}</div>` : ''}
                </div>
            `).join('')}</div>`
            : `<div class="pr-empty">No ground characteristics learned yet. Save pitch reports with a Ground / Venue name to build profiles automatically.</div>`;

        const reportsHtml = savedReports.length > 0
            ? `<div class="pr-saved-list">${savedReports.slice(0, 12).map(r => {
                const p = r.parsed || PitchIntelligenceEngine.parsePitchReport(r.rawText, r);
                return `
                <div class="pr-saved-item">
                    <div class="pr-saved-top">
                        <span><strong>${esc(p.venue)}</strong> ${p.pitchNo ? `<em class="pr-tag-mini">${esc(p.pitchNo)}</em>` : ''} <em class="pr-tag-mini">${esc(p.format)}</em></span>
                        ${getIsAdmin?.() ? `<button type="button" class="pr-del-btn" data-pr-del="${esc(r.id)}" title="Delete report">&times;</button>` : ''}
                    </div>
                    <div class="pr-saved-sum">${esc(p.summary)}</div>
                    <div class="pr-saved-raw">${esc(r.rawText.length > 150 ? r.rawText.slice(0, 147) + '…' : r.rawText)}</div>
                </div>`;
            }).join('')}</div>`
            : '';

        return `
        <div class="pr-card" style="margin-top:10px;">
            <div class="pr-card-title">🌍 Learned Ground Characteristics (${grounds.length} Ground${grounds.length === 1 ? '' : 's'})</div>
            ${groundsHtml}
        </div>
        ${savedReports.length > 0 ? `
        <div class="pr-card" style="margin-top:10px;">
            <div class="pr-card-title">🗂️ Saved Pitch Reports (${savedReports.length})</div>
            ${reportsHtml}
        </div>` : ''}`;
    }

    function render() {
        const groundOpts = getGroundSuggestions();
        const analysis = runCurrentParse();

        const activeId = document.activeElement?.id || null;
        const selStart = document.activeElement?.selectionStart ?? null;

        containerEl.innerHTML = `
        <div class="pr-card">
            <div class="pr-header-row">
                <div>
                    <div class="pr-kicker">SELF-LEARNING PITCH INTELLIGENCE</div>
                    <div class="pr-title">📋 Pitch Report Reader & Similarity Engine</div>
                </div>
                <span class="pr-badge">${savedReports.length} SAVED</span>
            </div>

            <div class="pr-form-grid-2">
                <div class="pr-field">
                    <label>Ground / Venue</label>
                    <input type="text" id="prVenueInput" list="prGroundDatalist" placeholder="e.g. Abu Dhabi, Wankhede..." value="${esc(draft.venue)}">
                    <datalist id="prGroundDatalist">
                        ${groundOpts.map(g => `<option value="${esc(g)}"></option>`).join('')}
                    </datalist>
                </div>
                <div class="pr-field">
                    <label>Pitch / Strip No.</label>
                    <input type="text" id="prPitchNoInput" placeholder="e.g. Pitch 4 (opt.)" value="${esc(draft.pitchNo)}">
                </div>
            </div>

            <div class="pr-form-grid-2" style="margin-top:8px;">
                <div class="pr-field">
                    <label>Format</label>
                    <select id="prFormatSelect">
                        ${['T20', 'ODI', 'Test'].map(f => `<option value="${f}" ${draft.format === f ? 'selected' : ''}>${f}</option>`).join('')}
                    </select>
                </div>
                <div class="pr-field">
                    <label>Strip State (Auto/Override)</label>
                    <select id="prStripSelect">
                        <option value="" ${draft.stripState === '' ? 'selected' : ''}>Auto-Detect from Text</option>
                        <option value="Fresh Strip" ${draft.stripState === 'Fresh Strip' ? 'selected' : ''}>Fresh Strip</option>
                        <option value="Used / Reused Strip" ${draft.stripState === 'Used / Reused Strip' ? 'selected' : ''}>Used / Reused Strip</option>
                    </select>
                </div>
            </div>

            <div class="pr-field" style="margin-top:8px;">
                <label>Paste Pitch Report / Curating Notes</label>
                <textarea id="prRawTextarea" rows="4" placeholder="Paste pitch report here... e.g. Day-two reused surface with light morning sprinkling, slight green tinge that dries out, low dew chance, good carry early and spin/grip later, par ~170.">${esc(draft.rawText)}</textarea>
            </div>

            <div class="pr-actions-row">
                <button type="button" class="pr-btn-primary" id="prSaveBtn">💾 Save & Learn Report</button>
                <button type="button" class="pr-btn-secondary" id="prClearBtn">Clear</button>
            </div>

            ${renderAnalysisPreview(analysis)}
        </div>

        ${renderGroundLibrary(analysis.kb)}
        `;

        bindEvents();

        if (activeId) {
            const el = document.getElementById(activeId);
            if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
                el.focus();
                try { if (selStart !== null) el.setSelectionRange(selStart, selStart); } catch (e) {}
            }
        }
    }

    function bindEvents() {
        const vInp = containerEl.querySelector('#prVenueInput');
        const pInp = containerEl.querySelector('#prPitchNoInput');
        const fSel = containerEl.querySelector('#prFormatSelect');
        const sSel = containerEl.querySelector('#prStripSelect');
        const tArea = containerEl.querySelector('#prRawTextarea');
        const saveBtn = containerEl.querySelector('#prSaveBtn');
        const clearBtn = containerEl.querySelector('#prClearBtn');

        if (vInp) vInp.addEventListener('input', (e) => { draft.venue = e.target.value; render(); });
        if (pInp) pInp.addEventListener('input', (e) => { draft.pitchNo = e.target.value; render(); });
        if (fSel) fSel.addEventListener('change', (e) => { draft.format = e.target.value; render(); });
        if (sSel) sSel.addEventListener('change', (e) => { draft.stripState = e.target.value; render(); });
        if (tArea) tArea.addEventListener('input', (e) => { draft.rawText = e.target.value; render(); });

        if (saveBtn) saveBtn.addEventListener('click', handleSaveReport);
        if (clearBtn) {
            clearBtn.addEventListener('click', () => {
                draft.rawText = '';
                draft.pitchNo = '';
                draft.stripState = '';
                render();
            });
        }

        containerEl.querySelectorAll('[data-pr-del]').forEach(btn => {
            btn.addEventListener('click', () => handleDeleteReport(btn.getAttribute('data-pr-del')));
        });
    }

    // Subscribe to Firestore `pitchReports` if db is available
    let unsubscribe = null;
    if (db && collection && onSnapshot) {
        try {
            unsubscribe = onSnapshot(collection(db, 'pitchReports'), (snap) => {
                const cloudReports = [];
                snap.forEach(d => cloudReports.push({ id: d.id, ...d.data() }));
                cloudReports.sort((a, b) => (b.createdAtMs || b.createdAt?.seconds * 1000 || 0) - (a.createdAtMs || a.createdAt?.seconds * 1000 || 0));
                if (cloudReports.length > 0 || savedReports.length === 0) {
                    const localOnly = savedReports.filter(r => String(r.id || '').startsWith('local_'));
                    savedReports = [...cloudReports, ...localOnly];
                    persistLocal();
                    render();
                    onChange?.({ savedReports, kb: PitchIntelligenceEngine.learnFromReportsAndMatches(savedReports, getAllMatches?.() || []) });
                }
            }, () => {
                render();
            });
        } catch (e) {
            render();
        }
    } else {
        render();
    }

    return {
        refresh() {
            render();
        },
        getKnowledgeBase() {
            return PitchIntelligenceEngine.learnFromReportsAndMatches(savedReports, getAllMatches?.() || []);
        },
        destroy() {
            if (typeof unsubscribe === 'function') unsubscribe();
        }
    };
}
