/**
 * PitchStats Pro — AI Cricket Analysis & Trading Dashboard UI
 * Displays strictly verified actual statistics, RPO-based phase speed rankings,
 * context-aware run-rate classifications, sample counts, and AI projections.
 */

import { CricketAIEngine } from './ai-engine.js';

export function createAIDashboard(containerEl) {
    if (!containerEl) return { update: () => {} };

    const state = {
        allMatches: [],
        filteredMatches: [],
        activeFilters: {},
        setup: {
            teamA: '',
            teamB: '',
            tossMode: 'neutral' // 'neutral' | 'teamA_bat1' | 'teamB_bat1'
        },
        live: {
            enabled: false,
            innings: 1,
            runs: '',
            wkts: '',
            overs: '',
            target: '',
            recentRuns: '',
            recentWkts: '',
            oddsBat: '',
            oddsBowl: ''
        },
        openSections: {
            chat: true,
            intel: true,
            winProb: true,
            scorePred: true,
            liveTrading: true,
            pitch: false,
            venue: false,
            phases: false,
            splits: false,
            teams: false,
            similarity: false
        },
        phaseViewInn: 1,
        chatMessages: [
            {
                role: 'bot',
                title: 'AI Cricket Analyst (100% Free & Unlimited)',
                bullets: [
                    'Poochhiye: Player venue record, In-Form vs Out-of-Form players, Player vs Team, Ground pe Faster vs Spinner help, ya Match Prediction.'
                ]
            }
        ]
    };

    const esc = (str) => String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const fmtVal = (v, suffix = '') => (v === null || v === undefined || Number.isNaN(v)) ? 'N/A' : `${v}${suffix}`;
    const fmtSign = (v, suffix = '') => (v === null || v === undefined || Number.isNaN(v)) ? 'N/A' : `${v > 0 ? '+' : ''}${v}${suffix}`;

    function getUniqueTeams() {
        const set = new Set();
        const fmt = state.activeFilters.format || 'All';
        const lg = (state.activeFilters.league || '').toLowerCase();
        state.allMatches.forEach(m => {
            if (fmt !== 'All' && m.format !== fmt) return;
            if (lg && !String(m.leagueName || '').toLowerCase().includes(lg)) return;
            [m.team1, m.team2].forEach(t => {
                if (t && t !== '-' && t !== 'Team 1' && t !== 'Team 2') set.add(t.trim());
            });
        });
        return [...set].sort((a, b) => a.localeCompare(b));
    }

    // =========================================================================
    // LIGHTWEIGHT INTERACTIVE SVG CHARTS
    // =========================================================================
    function renderVenueTrendSVG(trendSeries, parScore) {
        if (!trendSeries || trendSeries.length < 2) {
            return `<div class="ai-empty-mini">Need ≥2 matches in current slice to plot scoring trend.</div>`;
        }
        const W = 340, H = 148, padL = 32, padR = 14, padT = 16, padB = 26;
        const vals = [];
        trendSeries.forEach(d => {
            if (d.inn1 !== null) vals.push(d.inn1);
            if (d.inn2 !== null) vals.push(d.inn2);
        });
        if (parScore) vals.push(parScore);
        if (vals.length === 0) return `<div class="ai-empty-mini">No innings scores logged yet.</div>`;

        const minY = Math.max(0, Math.floor((Math.min(...vals) - 15) / 10) * 10);
        const maxY = Math.ceil((Math.max(...vals) + 15) / 10) * 10;
        const spanY = Math.max(20, maxY - minY);
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;

        const xAt = (i) => padL + (trendSeries.length === 1 ? plotW / 2 : (i / (trendSeries.length - 1)) * plotW);
        const yAt = (v) => padT + plotH - ((v - minY) / spanY) * plotH;

        const pts1 = trendSeries.map((d, i) => d.inn1 !== null ? `${xAt(i).toFixed(1)},${yAt(d.inn1).toFixed(1)}` : null).filter(Boolean);
        const pts2 = trendSeries.map((d, i) => d.inn2 !== null ? `${xAt(i).toFixed(1)},${yAt(d.inn2).toFixed(1)}` : null).filter(Boolean);

        const gridLines = [0, 0.5, 1].map(f => {
            const val = Math.round(minY + spanY * f);
            const y = yAt(val).toFixed(1);
            return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
                    <text x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end" fill="#64748b" font-size="9">${val}</text>`;
        }).join('');

        const parLine = parScore ? `
            <line x1="${padL}" y1="${yAt(parScore).toFixed(1)}" x2="${W - padR}" y2="${yAt(parScore).toFixed(1)}" stroke="#22c55e" stroke-dasharray="4 3" stroke-width="1.2" opacity="0.85"/>
            <text x="${W - padR}" y="${(yAt(parScore) - 4).toFixed(1)}" text-anchor="end" fill="#4ade80" font-size="8.5" font-weight="700">PAR ${parScore}</text>
        ` : '';

        const dots1 = trendSeries.map((d, i) => d.inn1 !== null ? `
            <circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.inn1).toFixed(1)}" r="3.2" fill="#facc15" stroke="#050608" stroke-width="1">
                <title>#${esc(d.matchNo)} ${esc(d.label)} • 1st: ${d.inn1}</title>
            </circle>` : '').join('');

        const dots2 = trendSeries.map((d, i) => d.inn2 !== null ? `
            <circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.inn2).toFixed(1)}" r="2.8" fill="#38bdf8" stroke="#050608" stroke-width="1">
                <title>#${esc(d.matchNo)} ${esc(d.label)} • 2nd: ${d.inn2}</title>
            </circle>` : '').join('');

        const xLabels = trendSeries.map((d, i) => {
            if (trendSeries.length > 8 && i % 2 !== 0 && i !== trendSeries.length - 1) return '';
            return `<text x="${xAt(i).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="#64748b" font-size="8.5">#${esc(d.matchNo)}</text>`;
        }).join('');

        return `
        <div class="ai-chart-wrap">
            <div class="ai-chart-legend">
                <span><i style="background:#facc15"></i>1st Inns</span>
                <span><i style="background:#38bdf8"></i>2nd Inns</span>
                ${parScore ? `<span><i style="background:#4ade80"></i>Par (${parScore})</span>` : ''}
            </div>
            <svg viewBox="0 0 ${W} ${H}" class="ai-svg-chart" role="img" aria-label="Venue Scoring Trend">
                ${gridLines}
                ${parLine}
                ${pts1.length > 1 ? `<polyline fill="none" stroke="#facc15" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts1.join(' ')}"/>` : ''}
                ${pts2.length > 1 ? `<polyline fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" opacity="0.88" points="${pts2.join(' ')}"/>` : ''}
                ${dots1}${dots2}${xLabels}
            </svg>
        </div>`;
    }

    function renderPhaseBarSVG(phases) {
        const items = [
            { lbl: '1–6o PP', r1: phases.inn1.powerplay.avgRuns, r2: phases.inn2.powerplay.avgRuns, rr1: phases.inn1.powerplay.runRate, rr2: phases.inn2.powerplay.runRate },
            { lbl: '7–15o Mid', r1: phases.inn1.middle.avgRuns, r2: phases.inn2.middle.avgRuns, rr1: phases.inn1.middle.runRate, rr2: phases.inn2.middle.runRate },
            { lbl: '16–20o Dth', r1: phases.inn1.death.avgRuns, r2: phases.inn2.death.avgRuns, rr1: phases.inn1.death.runRate, rr2: phases.inn2.death.runRate }
        ];
        const allVals = items.flatMap(x => [x.r1, x.r2]).filter(v => v !== null);
        if (allVals.length === 0) {
            return `<div class="ai-empty-mini">No phase run splits (1–6o, 7–10o, 11–15o, 16–20o) recorded in this filter yet.</div>`;
        }

        const maxVal = Math.max(60, Math.ceil((Math.max(...allVals) + 10) / 10) * 10);
        const W = 340, H = 140, padT = 22, padB = 26, barW = 28;
        const plotH = H - padT - padB;
        const groupX = [62, 170, 278];

        const bars = items.map((it, idx) => {
            const cx = groupX[idx];
            const h1 = it.r1 !== null ? (it.r1 / maxVal) * plotH : 0;
            const h2 = it.r2 !== null ? (it.r2 / maxVal) * plotH : 0;
            const y1 = padT + plotH - h1;
            const y2 = padT + plotH - h2;

            return `
                ${it.r1 !== null ? `
                    <rect x="${cx - barW - 3}" y="${y1.toFixed(1)}" width="${barW}" height="${h1.toFixed(1)}" rx="5" fill="url(#aiGoldGrad)"/>
                    <text x="${cx - barW / 2 - 3}" y="${(y1 - 5).toFixed(1)}" text-anchor="middle" fill="#facc15" font-size="9" font-weight="800">${Math.round(it.r1)} (${it.rr1 ?? '-'})</text>
                ` : `<text x="${cx - barW / 2 - 3}" y="${padT + plotH - 6}" text-anchor="middle" fill="#475569" font-size="8.5">N/A</text>`}
                ${it.r2 !== null ? `
                    <rect x="${cx + 3}" y="${y2.toFixed(1)}" width="${barW}" height="${h2.toFixed(1)}" rx="5" fill="url(#aiCyanGrad)"/>
                    <text x="${cx + barW / 2 + 3}" y="${(y2 - 5).toFixed(1)}" text-anchor="middle" fill="#38bdf8" font-size="9" font-weight="800">${Math.round(it.r2)} (${it.rr2 ?? '-'})</text>
                ` : `<text x="${cx + barW / 2 + 3}" y="${padT + plotH - 6}" text-anchor="middle" fill="#475569" font-size="8.5">N/A</text>`}
                <text x="${cx}" y="${H - 8}" text-anchor="middle" fill="#cbd5e1" font-size="9.5" font-weight="700">${it.lbl}</text>
            `;
        }).join('');

        return `
        <div class="ai-chart-wrap">
            <div class="ai-chart-legend">
                <span><i style="background:#facc15"></i>1st Inns Avg (RPO)</span>
                <span><i style="background:#38bdf8"></i>2nd Inns Avg (RPO)</span>
            </div>
            <svg viewBox="0 0 ${W} ${H}" class="ai-svg-chart" role="img" aria-label="Phase Wise Runs and RPO Comparison">
                <defs>
                    <linearGradient id="aiGoldGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="#fde047"/>
                        <stop offset="100%" stop-color="#ca8a04"/>
                    </linearGradient>
                    <linearGradient id="aiCyanGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="#38bdf8"/>
                        <stop offset="100%" stop-color="#0284c7"/>
                    </linearGradient>
                </defs>
                <line x1="16" y1="${padT + plotH}" x2="${W - 16}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
                ${bars}
            </svg>
        </div>`;
    }

    function renderLiveTrajectorySVG(traj) {
        if (!traj || !traj.segments) return '';
        const W = 340, H = 138, padL = 32, padR = 16, padT = 16, padB = 24;
        const maxOv = traj.maxOvers || 20;
        let cumExp = 0;
        const expPts = [{ ov: 0, runs: 0 }];
        traj.segments.forEach(s => {
            cumExp += s.runs;
            expPts.push({ ov: s.end, runs: cumExp });
        });

        const maxY = Math.max(100, Math.ceil((Math.max(cumExp, traj.projectedFinal || 0, traj.currentRuns || 0) + 18) / 20) * 20);
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;
        const xAt = (ov) => padL + (ov / maxOv) * plotW;
        const yAt = (r) => padT + plotH - (r / maxY) * plotH;

        const expPolyline = expPts.map(p => `${xAt(p.ov).toFixed(1)},${yAt(p.runs).toFixed(1)}`).join(' ');
        const actualPath = `${xAt(0).toFixed(1)},${yAt(0).toFixed(1)} ${xAt(traj.currentDecOver).toFixed(1)},${yAt(traj.currentRuns).toFixed(1)}`;
        const projPath = `${xAt(traj.currentDecOver).toFixed(1)},${yAt(traj.currentRuns).toFixed(1)} ${xAt(maxOv).toFixed(1)},${yAt(traj.projectedFinal).toFixed(1)}`;

        const grid = [0, 0.5, 1].map(f => {
            const v = Math.round(maxY * f);
            const y = yAt(v).toFixed(1);
            return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(255,255,255,0.07)"/>
                    <text x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end" fill="#64748b" font-size="8.5">${v}</text>`;
        }).join('');

        const xTicks = maxOv === 20 ? [0, 6, 10, 15, 20] : [0, 10, 25, 40, 50];
        const xLbls = xTicks.map(t => `<text x="${xAt(t).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="#64748b" font-size="8.5">${t}o</text>`).join('');

        return `
        <div class="ai-chart-wrap" style="margin-top:10px;">
            <div class="ai-chart-legend">
                <span><i style="background:#64748b"></i>Expected Curve</span>
                <span><i style="background:#facc15"></i>Actual (${traj.currentRuns})</span>
                <span><i style="background:#22c55e"></i>Projected (${traj.projectedFinal})</span>
            </div>
            <svg viewBox="0 0 ${W} ${H}" class="ai-svg-chart">
                ${grid}
                <polyline fill="none" stroke="#64748b" stroke-width="1.6" stroke-dasharray="4 3" points="${expPolyline}"/>
                <polyline fill="none" stroke="#facc15" stroke-width="2.4" stroke-linecap="round" points="${actualPath}"/>
                <polyline fill="none" stroke="#22c55e" stroke-width="2" stroke-dasharray="3 3" points="${projPath}"/>
                <circle cx="${xAt(traj.currentDecOver).toFixed(1)}" cy="${yAt(traj.currentRuns).toFixed(1)}" r="4" fill="#facc15" stroke="#050608" stroke-width="1.2"/>
                <circle cx="${xAt(maxOv).toFixed(1)}" cy="${yAt(traj.projectedFinal).toFixed(1)}" r="3.5" fill="#22c55e" stroke="#050608" stroke-width="1"/>
                ${xLbls}
            </svg>
        </div>`;
    }

    // =========================================================================
    // SECTION RENDERERS
    // =========================================================================
    function sectionHeader(key, icon, title, badgeText, badgeType = 'actual', confObj = null) {
        const isOpen = !!state.openSections[key];
        const tagHtml = badgeType === 'projection'
            ? `<span class="ai-pill ai-pill-proj">AI PROJECTION</span>`
            : (badgeType === 'hybrid'
                ? `<span class="ai-pill ai-pill-hybrid">ACTUAL + AI</span>`
                : `<span class="ai-pill ai-pill-actual">OBSERVED</span>`);
        const confHtml = confObj ? `<span class="ai-conf-dot ${confObj.badgeClass}" title="${esc(confObj.note)}">${esc(confObj.reliability || confObj.level)}</span>` : '';

        return `
        <button type="button" class="ai-acc-head" data-acc="${key}">
            <div class="ai-acc-left">
                <span class="ai-acc-title">${icon} ${esc(title)}</span>
                <div class="ai-acc-meta">
                    ${tagHtml}
                    ${badgeText ? `<span class="ai-sample-mini">${esc(badgeText)}</span>` : ''}
                    ${confHtml}
                </div>
            </div>
            <span class="ai-acc-chevron">${isOpen ? '▴' : '▾'}</span>
        </button>`;
    }


    function renderChatSection(analysis) {
        const msgsHtml = state.chatMessages.map(m => {
            if (m.role === 'user') {
                return `<div class="ai-chat-msg ai-chat-user">${esc(m.text)}</div>`;
            }
            return `
                <div class="ai-chat-msg ai-chat-bot">
                    ${m.title ? `<div class="ai-chat-title">${esc(m.title)}</div>` : ''}
                    <ul>${(m.bullets || []).map(b => `<li>${esc(b)}</li>`).join('')}</ul>
                </div>`;
        }).join('');

        const body = state.openSections.chat ? `
        <div class="ai-acc-body">
            <div class="ai-chat-chips">
                <button type="button" class="ai-chip-btn" data-chat-q="Aaj ke match ka full prediction, par score aur chase edge batao">🎯 Match Prediction</button>
                <button type="button" class="ai-chip-btn" data-chat-q="Is ground pe Faster ya Spinner bowlers ko zyada help hai?">⚾ Ground Bowlers</button>
                <button type="button" class="ai-chip-btn" data-chat-q="Kaunse players in-form hain aur kaun out-of-form hain?">🔥 Player Form</button>
                <button type="button" class="ai-chip-btn" data-chat-q="Dono teams ka H2H aur style matchup batao">🏏 Team H2H</button>
            </div>
            <div class="ai-chat-box" id="aiChatScrollBox">${msgsHtml}</div>
            <div class="ai-chat-input-row">
                <input type="text" id="aiChatInput" placeholder="Player name, venue record, form, ya prediction poochhein...">
                <button type="button" id="aiChatSendBtn" class="ai-chat-send">Ask</button>
            </div>
        </div>` : '';

        return `<section class="ai-card" style="border-color:rgba(250,204,21,0.32);">${sectionHeader('chat', '💬', 'AI Cricket Analyst Chatbot', 'Unlimited • Local DB', 'hybrid')}${body}</section>`;
    }

    function renderSetupBar(teamsList, data) {
        const opts = (selected) => `<option value="">-- Select Team --</option>` +
            teamsList.map(t => `<option value="${esc(t)}" ${t === selected ? 'selected' : ''}>${esc(t)}</option>`).join('');

        const filterScopeLabel = [
            state.activeFilters.league || 'All Leagues',
            state.activeFilters.venue || 'All Venues',
            state.activeFilters.format || 'All Formats',
            state.activeFilters.pitchTrack ? `Playlist: ${state.activeFilters.pitchTrack}` : (state.activeFilters.pitch ? `Pitch ${state.activeFilters.pitch}` : null)
        ].filter(Boolean).join(' • ');

        return `
        <div class="ai-card ai-setup-card">
            <div class="ai-setup-top">
                <div>
                    <div class="ai-kicker">CRICKET STATISTICIAN & AI ENGINE</div>
                    <div class="ai-scope-txt">${esc(filterScopeLabel)}</div>
                </div>
                <span class="ai-conf-badge ${data.overallConfidence.badgeClass}">
                    ${data.sampleSize}M • ${data.venue.totalInningsCount}INNS • ${esc(data.overallConfidence.level.toUpperCase())}
                </span>
            </div>

            ${data.usingFallbackBaseline ? `<div class="ai-warn-strip">⚠️ Active filter returned 0 matches — using same-format slice (${data.sampleSize} matches).</div>` : ''}
            ${data.overallConfidence.isLowSample && data.sampleSize > 0 ? `<div class="ai-warn-strip">⚠️ ${esc(data.overallConfidence.note)}</div>` : ''}

            <div class="ai-setup-grid">
                <div class="ai-field">
                    <label>Team A</label>
                    <select id="aiTeamA">${opts(state.setup.teamA)}</select>
                </div>
                <div class="ai-field">
                    <label>Team B</label>
                    <select id="aiTeamB">${opts(state.setup.teamB)}</select>
                </div>
            </div>

            <div class="ai-toss-row">
                <span class="ai-toss-lbl">Toss / Innings Order:</span>
                <div class="ai-seg-mini">
                    <button type="button" class="ai-toss-btn ${state.setup.tossMode === 'neutral' ? 'active' : ''}" data-toss="neutral">Pre-Toss</button>
                    <button type="button" class="ai-toss-btn ${state.setup.tossMode === 'teamA_bat1' ? 'active' : ''}" data-toss="teamA_bat1">${esc(state.setup.teamA || 'Team A')} Bat 1st</button>
                    <button type="button" class="ai-toss-btn ${state.setup.tossMode === 'teamB_bat1' ? 'active' : ''}" data-toss="teamB_bat1">${esc(state.setup.teamB || 'Team B')} Bat 1st</button>
                </div>
            </div>
        </div>`;
    }

    function renderIntelSection(data) {
        const body = state.openSections.intel ? `
        <div class="ai-acc-body" id="aiIntelBodySlot">
            <div class="ai-insight-list">
                ${data.insights.map(ins => `
                    <div class="ai-insight-item ai-ins-${ins.type.toLowerCase()}">
                        <span class="ai-ins-tag">${ins.type === 'ACTUAL' ? 'OBSERVED' : (ins.type === 'PROJECTION' ? 'AI MODEL' : 'ALERT')}</span>
                        <span>${esc(ins.text)}</span>
                    </div>
                `).join('')}
            </div>
        </div>` : '';

        return `<section class="ai-card">${sectionHeader('intel', '🧠', 'Match Intelligence Summary', `${data.sampleSize}m / ${data.venue.totalInningsCount} inns`, 'hybrid', data.overallConfidence)}${body}</section>`;
    }

    function renderWinProbSection(wp) {
        let content = `<div class="ai-empty-mini">No decided matches in current slice to estimate win probability.</div>`;
        if (wp.available) {
            content = `
                <div class="ai-prob-head">
                    <div>
                        <div class="ai-prob-team">${esc(wp.labelA)}</div>
                        <div class="ai-prob-pct gold">${wp.probA}%</div>
                    </div>
                    <div style="text-align:right;">
                        <div class="ai-prob-team">${esc(wp.labelB)}</div>
                        <div class="ai-prob-pct cyan">${wp.probB}%</div>
                    </div>
                </div>
                <div class="ai-prob-bar">
                    <div class="ai-prob-fill-a" style="width:${wp.probA}%"></div>
                    <div class="ai-prob-fill-b" style="width:${wp.probB}%"></div>
                </div>
                <div class="ai-kv-row">
                    <div class="ai-kv"><span>Toss Swing</span><strong>±${fmtVal(wp.tossImpactPct, '%')}</strong></div>
                    <div class="ai-kv"><span>Bat 1st Edge</span><strong>${fmtSign(wp.bat1stAdvantagePct, '%')}</strong></div>
                    <div class="ai-kv"><span>Reliability</span><strong>${esc(wp.confidence.level)} (${wp.confidence.score}%)</strong></div>
                </div>
                <div class="ai-reason-box">
                    <div class="ai-sub-h">Statistical Basis (Sample n=${wp.sampleSize})</div>
                    <ul>${wp.reasoning.map(r => `<li>${esc(r)}</li>`).join('')}</ul>
                </div>`;
        }

        const body = state.openSections.winProb ? `<div class="ai-acc-body">${content}</div>` : '';
        return `<section class="ai-card">${sectionHeader('winProb', '⚖️', 'Win Probability & Toss Impact', `n=${wp.sampleSize || 0}`, 'projection', wp.confidence)}${body}</section>`;
    }

    function renderScorePredictionSection(sp) {
        let content = `<div class="ai-empty-mini">Need ≥1 match with a 1st-innings score to compute score projections.</div>`;
        if (sp.available) {
            const minV = sp.scenarios.minimum, highV = sp.scenarios.high, expV = sp.expected1st, parV = sp.parScore;
            const span = Math.max(10, highV - minV);
            const posExp = Math.max(4, Math.min(96, ((expV - minV) / span) * 100));
            const posPar = parV ? Math.max(4, Math.min(96, ((parV - minV) / span) * 100)) : null;

            const phaseProjHtml = sp.phaseProjections?.available ? `
                <div class="ai-sub-h" style="margin-top:11px;">Projected Phase Runs & RPO (Total = ${sp.expected1st})</div>
                <div class="ai-kv-row">
                    <div class="ai-kv"><span>1–6o PP</span><strong class="gold">${sp.phaseProjections.powerplay} <em class="ai-muted">(${sp.phaseProjections.powerplayRPO})</em></strong></div>
                    <div class="ai-kv"><span>7–15o Mid</span><strong class="cyan">${sp.phaseProjections.middle} <em class="ai-muted">(${sp.phaseProjections.middleRPO})</em></strong></div>
                    <div class="ai-kv"><span>16–20o Dth</span><strong class="emerald">${sp.phaseProjections.death} <em class="ai-muted">(${sp.phaseProjections.deathRPO})</em></strong></div>
                </div>
                <div class="ai-footnote">${esc(sp.phaseProjections.source)} (n=${sp.phaseProjections.sampleSize} complete phase records)</div>
            ` : `<div class="ai-footnote" style="margin-top:8px;">ℹ️ ${esc(sp.phaseProjections?.note || '')}</div>`;

            content = `
                <div class="ai-score-hero">
                    <div>
                        <div class="ai-kicker">${esc(sp.battingTeamLabel)} • ${esc(sp.vsParLabel)}</div>
                        <div class="ai-big-score">${sp.expected1st} <span class="ai-range-tag">${sp.expectedRPO} RPO • Range ${sp.range.low}–${sp.range.high}</span></div>
                    </div>
                    <div class="ai-par-chip">
                        <span>PAR SCORE</span>
                        <strong>${fmtVal(sp.parScore)}</strong>
                    </div>
                </div>

                <div class="ai-range-viz">
                    <div class="ai-range-track">
                        <div class="ai-range-pin exp" style="left:${posExp.toFixed(1)}%" title="Projected: ${expV}"></div>
                        ${posPar !== null ? `<div class="ai-range-pin par" style="left:${posPar.toFixed(1)}%" title="Par: ${parV}"></div>` : ''}
                    </div>
                    <div class="ai-range-labels">
                        <span>Low: <b>${sp.scenarios.minimum}</b></span>
                        <span>Projected: <b class="gold">${sp.scenarios.normal}</b></span>
                        <span>High: <b class="emerald">${sp.scenarios.high}</b></span>
                    </div>
                </div>
                ${phaseProjHtml}`;
        }

        const body = state.openSections.scorePred ? `<div class="ai-acc-body">${content}</div>` : '';
        return `<section class="ai-card">${sectionHeader('scorePred', '🎯', '1st-Innings Score & Par Projection', `n=${sp.sampleSize || 0}`, 'projection', sp.confidence)}${body}</section>`;
    }

    function renderLiveResultsOnly(lt) {
        if (!lt || !lt.enabled) return '';
        const momColor = lt.momentum.score >= 12 ? 'emerald' : (lt.momentum.score <= -12 ? 'rose' : 'gold');
        const riskColor = lt.wicketRisk.score >= 70 ? 'rose' : (lt.wicketRisk.score >= 45 ? 'amber' : 'emerald');
        const momBarLeft = Math.max(0, Math.min(100, (lt.momentum.score + 100) / 2));

        return `
            <div class="ai-live-results">
                <div class="ai-kv-row">
                    <div class="ai-kv"><span>Projected Total</span><strong class="gold">${lt.projectedScore} <em class="ai-muted">(${lt.projectedRPO})</em></strong></div>
                    <div class="ai-kv"><span>CRR / Exp RR</span><strong>${lt.crr} <em class="ai-muted">/ ${lt.expRR}</em></strong></div>
                    <div class="ai-kv"><span>${lt.innings === 2 && lt.rrr !== null ? 'Req RR (RRR)' : 'Runs vs Exp'}</span><strong class="${lt.innings === 2 ? 'cyan' : (lt.performanceDelta.runs >= 0 ? 'emerald' : 'rose')}">${lt.innings === 2 && lt.rrr !== null ? lt.rrr : fmtSign(lt.performanceDelta.runs)}</strong></div>
                </div>

                <div class="ai-footnote" style="margin-top:6px;">
                    <strong>Rate Classification:</strong> CRR ${lt.crr} RPO (${esc(lt.crrClassification)}) • ${lt.ballsBowled} balls bowled (${lt.overs} ov), ${lt.ballsRemaining} balls (${lt.oversRemainingFormatted} ov) left.
                    ${lt.innings === 2 && lt.rrr !== null ? `RRR ${lt.rrr} RPO (${esc(lt.rrrClassification)}).` : ''}
                </div>

                ${lt.innings === 2 && lt.runsNeeded !== null ? `
                    <div class="ai-chase-banner">Need <strong>${lt.runsNeeded} runs</strong> from <strong>${lt.ballsRemaining} balls</strong> (${lt.oversRemainingFormatted} ov) • RRR vs Venue Pace: <strong>${fmtSign(lt.chaseDifficulty, ' RPO')}</strong></div>
                ` : ''}

                <div class="ai-sub-h" style="margin-top:10px;">Live Updated Win Probability</div>
                <div class="ai-prob-head">
                    <span class="ai-prob-team">Batting Side: <b class="gold">${lt.liveWinProb.battingTeam}%</b> <em class="ai-muted">(${fmtSign(lt.liveWinProb.shiftFromPreMatch, '%')} vs pre)</em></span>
                    <span class="ai-prob-team">Bowling Side: <b class="cyan">${lt.liveWinProb.bowlingTeam}%</b></span>
                </div>
                <div class="ai-prob-bar">
                    <div class="ai-prob-fill-a" style="width:${lt.liveWinProb.battingTeam}%"></div>
                    <div class="ai-prob-fill-b" style="width:${lt.liveWinProb.bowlingTeam}%"></div>
                </div>

                <div class="ai-sub-h" style="margin-top:11px;">Run Rate Momentum & Wicket Pressure</div>
                <div class="ai-kv-row-2">
                    <div class="ai-mini-panel">
                        <div class="ai-mp-lbl">${esc(lt.currentPhase)}</div>
                        <div class="ai-mp-val ${momColor}">${esc(lt.momentum.label)} (${fmtSign(lt.momentum.score)})</div>
                        <div class="ai-meter"><div class="ai-meter-dot" style="left:${momBarLeft}%"></div></div>
                        <div class="ai-mp-sub">Recent Pace: ${lt.recentRPO} RPO (${fmtSign(lt.momentum.accelDelta)} vs phase) • Norm @ ${lt.overs}o: ${lt.expectedAtOver.runs}r / ${lt.expectedAtOver.wkts}w</div>
                    </div>
                    <div class="ai-mini-panel">
                        <div class="ai-mp-lbl">Wicket Status & Collapse Risk</div>
                        <div class="ai-mp-val ${riskColor}">${esc(lt.wicketRisk.label)} (${lt.wicketRisk.score}/100)</div>
                        <div class="ai-mp-sub">Wickets Lost: ${lt.wkts} (${fmtSign(lt.performanceDelta.wkts)} vs expected)</div>
                    </div>
                </div>

                ${lt.wicketRisk.collapseFlags.length > 0 ? `
                    <div class="ai-collapse-box">
                        <strong>⚠️ Pressure & Collapse Indicators:</strong>
                        <ul>${lt.wicketRisk.collapseFlags.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
                    </div>
                ` : ''}

                ${renderLiveTrajectorySVG(lt.trajectory)}

                ${lt.marketComparison.available ? `
                    <div class="ai-market-box">
                        <div class="ai-sub-h">Model Probability vs Market Implied Probability</div>
                        <div class="ai-kv-row">
                            <div class="ai-kv"><span>Model Fair Odds</span><strong class="gold">${lt.marketComparison.fairOddsBat} / ${lt.marketComparison.fairOddsBowl}</strong></div>
                            <div class="ai-kv"><span>Market Implied</span><strong>${lt.marketComparison.impliedBat}% / ${lt.marketComparison.impliedBowl}%</strong></div>
                            <div class="ai-kv"><span>Model Gap</span><strong class="${Math.abs(lt.marketComparison.edgeBat) >= 5 ? 'emerald' : ''}">${fmtSign(lt.marketComparison.edgeBat, '%')}</strong></div>
                        </div>
                        <div class="ai-market-note">${esc(lt.marketComparison.mispricingSignal)} ${lt.marketComparison.overroundPct !== null ? `(Overround: ${lt.marketComparison.overroundPct}%)` : ''}</div>
                    </div>
                ` : `<div class="ai-footnote" style="margin-top:8px;">Optional: enter Decimal odds (e.g. 1.85) or Bhav/Paise (e.g. 85) to compare implied probability against model output.</div>`}
            </div>`;
    }

    function renderLiveTradingSection(lt) {
        const l = state.live;
        const formHtml = `
            <div class="ai-live-toggle-row">
                <label class="ai-switch-lbl">
                    <input type="checkbox" id="aiLiveToggle" ${l.enabled ? 'checked' : ''}>
                    <span>Enable Live Match & Trading Desk</span>
                </label>
                <div class="ai-seg-mini">
                    <button type="button" class="ai-inn-btn ${l.innings === 1 ? 'active' : ''}" data-live-inn="1">1st Inn</button>
                    <button type="button" class="ai-inn-btn ${l.innings === 2 ? 'active' : ''}" data-live-inn="2">2nd Inn</button>
                </div>
            </div>

            <div class="ai-live-grid ${l.enabled ? '' : 'ai-dimmed'}">
                <div class="ai-field"><label>Runs</label><input type="number" id="aiLiveRuns" min="0" placeholder="e.g. 94" value="${esc(l.runs)}"></div>
                <div class="ai-field"><label>Wickets</label><input type="number" id="aiLiveWkts" min="0" max="10" placeholder="e.g. 2" value="${esc(l.wkts)}"></div>
                <div class="ai-field"><label>Overs</label><input type="number" id="aiLiveOvers" step="0.1" min="0" placeholder="e.g. 11.4" value="${esc(l.overs)}"></div>
                ${l.innings === 2 ? `<div class="ai-field"><label>Target</label><input type="number" id="aiLiveTarget" min="1" placeholder="e.g. 178" value="${esc(l.target)}"></div>` : `<div class="ai-field"><label>Last 3o Runs</label><input type="number" id="aiLiveRecRuns" min="0" placeholder="Opt." value="${esc(l.recentRuns)}"></div>`}
            </div>
            <div class="ai-live-grid-3 ${l.enabled ? '' : 'ai-dimmed'}">
                ${l.innings === 2 ? `<div class="ai-field"><label>Last 3o Runs</label><input type="number" id="aiLiveRecRuns" min="0" placeholder="Opt." value="${esc(l.recentRuns)}"></div>` : ''}
                <div class="ai-field"><label>Last 3o Wkts</label><input type="number" id="aiLiveRecWkts" min="0" max="10" placeholder="Opt." value="${esc(l.recentWkts)}"></div>
                <div class="ai-field"><label>Bat Odds (Dec/Bhav)</label><input type="number" id="aiOddsBat" step="0.01" placeholder="1.85 or 85" value="${esc(l.oddsBat)}"></div>
                <div class="ai-field"><label>Bowl Odds (Dec/Bhav)</label><input type="number" id="aiOddsBowl" step="0.01" placeholder="2.05" value="${esc(l.oddsBowl)}"></div>
            </div>`;

        const outputHtml = renderLiveResultsOnly(lt);
        const body = state.openSections.liveTrading ? `<div class="ai-acc-body">${formHtml}<div id="aiLiveResultsSlot">${outputHtml}</div></div>` : '';
        return `<section class="ai-card">${sectionHeader('liveTrading', '📈', 'Live Match & Trading Desk', lt?.enabled ? `${lt.runs}/${lt.wkts} (${lt.overs} ov, ${lt.crr} RPO)` : 'Standby', 'hybrid')}${body}</section>`;
    }


    function renderContextSplitsSection(cs) {
        if (!cs) return '';
        const bandsHtml = (cs.chaseBands && cs.chaseBands.length > 0)
            ? `<div class="ai-kv-row" style="margin-top:6px;">` + cs.chaseBands.slice(0, 3).map(b =>
                `<div class="ai-kv"><span>Target ${esc(b.label)}</span><strong class="${b.chasePct >= 55 ? 'emerald' : 'gold'}">${b.chasePct}% Chase</strong><em class="ai-muted" style="font-size:9px;">(${b.chased}/${b.total})</em></div>`
            ).join('') + `</div>`
            : `<div class="ai-footnote">No target chase band data in current slice.</div>`;

        const wp = cs.wicketPressure;
        const wktDropHtml = (wp && wp.dropRuns !== null)
            ? `<div class="ai-trend-banner" style="margin-top:8px;">📉 <strong>2+ PP Wkts Impact:</strong> Avg 1st score drops by <strong>${wp.dropRuns} runs</strong> (${wp.highEarlyWktAvg} with 2+ PP wkts [n=${wp.highEarlyWktCount}] vs ${wp.lowEarlyWktAvg} with 0–1 PP wkts [n=${wp.lowEarlyWktCount}]).</div>`
            : '';

        const body = state.openSections.splits ? `
        <div class="ai-acc-body">
            <div class="ai-kv-row-2">
                <div class="ai-mini-panel">
                    <div class="ai-mp-lbl">☀️ Day Matches (n=${cs.day?.count || 0})</div>
                    <div class="ai-mp-val gold">1st Avg ${fmtVal(cs.day?.avg1st)} • 2nd ${fmtVal(cs.day?.avg2nd)}</div>
                    <div class="ai-mp-sub">Chase Win Rate: ${fmtVal(cs.day?.chaseWinPct, '%')}</div>
                </div>
                <div class="ai-mini-panel">
                    <div class="ai-mp-lbl">🌙 Night Matches (n=${cs.night?.count || 0})</div>
                    <div class="ai-mp-val cyan">1st Avg ${fmtVal(cs.night?.avg1st)} • 2nd ${fmtVal(cs.night?.avg2nd)}</div>
                    <div class="ai-mp-sub">Chase Win Rate: ${fmtVal(cs.night?.chaseWinPct, '%')}</div>
                </div>
            </div>
            <div class="ai-sub-h" style="margin-top:10px;">Target Chase Success Bands</div>
            ${bandsHtml}
            ${wktDropHtml}
        </div>` : '';

        return `<section class="ai-card">${sectionHeader('splits', '🌓', 'Day/Night, Chase Bands & Wicket Impact', `${cs.day?.count || 0}D / ${cs.night?.count || 0}N`, 'actual')}${body}</section>`;
    }

    function renderPitchSection(pitch) {
        const body = state.openSections.pitch ? `
        <div class="ai-acc-body">
            <div class="ai-kv-row-2">
                <div class="ai-mini-panel">
                    <div class="ai-mp-lbl">Surface Profile (n=${pitch.sampleSize}m)</div>
                    <div class="ai-mp-val gold">${esc(pitch.advantageLabel)}</div>
                    <div class="ai-mp-sub">Score Index: ${fmtSign(pitch.advantageScore)} vs baseline (${fmtVal(pitch.baselineAvg1)})</div>
                </div>
                <div class="ai-mini-panel">
                    <div class="ai-mp-lbl">Pace vs Spin Wickets (n=${pitch.bowlerSampleSize}m)</div>
                    <div class="ai-mp-val cyan">${pitch.pacePct !== null ? `${pitch.pacePct}% Pace / ${pitch.spinPct}% Spin` : 'Not Logged'}</div>
                    <div class="ai-mp-sub">1st: ${fmtVal(pitch.paceInn1Avg)}P/${fmtVal(pitch.spinInn1Avg)}S • 2nd: ${fmtVal(pitch.paceInn2Avg)}P/${fmtVal(pitch.spinInn2Avg)}S</div>
                </div>
            </div>

            <div class="ai-mini-panel" style="margin-top:8px;">
                <div class="ai-mp-lbl">Fresh vs Used Strip Comparison</div>
                <div class="ai-mp-val">${esc(pitch.freshVsUsed.label)}</div>
                <div class="ai-mp-sub">${esc(pitch.freshVsUsed.details)}</div>
            </div>

            <div class="ai-mini-panel" style="margin-top:8px;">
                <div class="ai-mp-lbl">1st vs 2nd Innings Comparison</div>
                <div class="ai-mp-val emerald">${esc(pitch.inningsAdvantage.label)}</div>
                <div class="ai-mp-sub">Conditions: ${esc(pitch.expectedConditions)} • 2nd vs 1st Diff: ${fmtSign(pitch.inningsAdvantage.scoreDelta)}r • Avg Wkts: ${fmtVal(pitch.inningsAdvantage.avgW1)} vs ${fmtVal(pitch.inningsAdvantage.avgW2)}</div>
            </div>
        </div>` : '';

        return `<section class="ai-card">${sectionHeader('pitch', '🌱', 'Pitch & Surface Analysis', `n=${pitch.sampleSize}m`, 'actual', pitch.confidence)}${body}</section>`;
    }

    function renderVenueSection(venue) {
        const body = state.openSections.venue ? `
        <div class="ai-acc-body">
            <div class="ai-kv-row">
                <div class="ai-kv"><span>1st Inns Avg (n=${venue.innings1Count})</span><strong class="gold">${fmtVal(venue.avg1st)} <em class="ai-muted">(${fmtVal(venue.avg1stRPO)})</em></strong></div>
                <div class="ai-kv"><span>2nd Inns Avg (n=${venue.innings2Count})</span><strong class="cyan">${fmtVal(venue.avg2nd)} <em class="ai-muted">(${fmtVal(venue.avg2ndRPO)})</em></strong></div>
                <div class="ai-kv"><span>Par Estimate</span><strong class="emerald">${fmtVal(venue.parScore)}</strong></div>
            </div>
            <div class="ai-kv-row" style="margin-top:6px;">
                <div class="ai-kv"><span>Bat 1st (n=${venue.decidedCount})</span><strong>${fmtVal(venue.bat1stWinPct, '%')} (${venue.bat1stWins}W)</strong></div>
                <div class="ai-kv"><span>Chase (n=${venue.decidedCount})</span><strong class="cyan">${fmtVal(venue.chaseWinPct, '%')} (${venue.chaseWins}W)</strong></div>
                <div class="ai-kv"><span>1st High / Low</span><strong>${fmtVal(venue.high1st)} / ${fmtVal(venue.low1st)}</strong></div>
            </div>
            <div class="ai-trend-banner">📊 <strong>${esc(venue.recentTrendLabel)}</strong> — ${esc(venue.recentTrendObservation)}</div>
            ${renderVenueTrendSVG(venue.trendSeries, venue.parScore)}
        </div>` : '';

        return `<section class="ai-card">${sectionHeader('venue', '🏟️', 'Venue Intelligence & Trend', `${venue.sampleSize}m / ${venue.totalInningsCount} inns`, 'actual', venue.confidence)}${body}</section>`;
    }

    function renderPhaseSection(phases) {
        const innKey = state.phaseViewInn === 2 ? 'inn2' : 'inn1';
        const p = phases[innKey];
        const deltas = state.phaseViewInn === 2 ? phases.vsBaselineInn2 : phases.vsBaselineInn1;

        const fastestHtml = p.fastestPhase
            ? `⚡ <strong>Fastest RPO:</strong> ${esc(p.fastestPhase.name)} @ <strong>${p.fastestPhase.rpo} RPO</strong> (${p.fastestPhase.avgRuns} avg in ${p.fastestPhase.overs} ov, n=${p.fastestPhase.sampleSize}${p.fastestPhase.isLowSample ? ' [Low n]' : ''})`
            : '⚡ <strong>Fastest RPO:</strong> Insufficient phase records';

        const slowestHtml = p.slowestPhase
            ? ` • 🐢 <strong>Slowest RPO:</strong> ${esc(p.slowestPhase.name)} @ <strong>${p.slowestPhase.rpo} RPO</strong> (n=${p.slowestPhase.sampleSize})`
            : '';

        const accelHtml = p.accelerationRPO !== null
            ? ` • 📈 <strong>Mid→Death RPO Shift:</strong> ${fmtSign(p.accelerationRPO)} RPO`
            : '';

        const row = (name, obj, delta) => `
            <tr>
                <td>
                    <strong>${name}</strong><br>
                    <span class="ai-tbl-sub">n=${obj.runSample} (${obj.totalOversFaced} ov / ${obj.totalBallsFaced}b) • ${esc(obj.rateClassification)}</span>
                </td>
                <td><strong class="gold">${fmtVal(obj.avgRuns)}</strong></td>
                <td>${fmtVal(obj.avgWkts)}</td>
                <td><strong>${fmtVal(obj.runRate)}</strong></td>
                <td class="${delta > 0 ? 'emerald' : (delta < 0 ? 'rose' : '')}">${fmtSign(delta)}</td>
            </tr>`;

        const body = state.openSections.phases ? `
        <div class="ai-acc-body">
            ${renderPhaseBarSVG(phases)}
            <div class="ai-trend-banner" style="margin-bottom:8px;">${fastestHtml}${slowestHtml}${accelHtml}</div>
            <div class="ai-phase-switch">
                <span class="ai-sub-h" style="margin:0;">Phase RPO & Wicket Breakdown</span>
                <div class="ai-seg-mini">
                    <button type="button" class="ai-phase-inn-btn ${state.phaseViewInn === 1 ? 'active' : ''}" data-phase-inn="1">1st Inns</button>
                    <button type="button" class="ai-phase-inn-btn ${state.phaseViewInn === 2 ? 'active' : ''}" data-phase-inn="2">2nd Inns</button>
                </div>
            </div>
            <table class="ai-table">
                <thead>
                    <tr><th>Phase & Rate Band</th><th>Avg R</th><th>Avg W</th><th>RPO</th><th>vs DB</th></tr>
                </thead>
                <tbody>
                    ${row('Powerplay (1–6 ov)', p.powerplay, deltas.powerplayDelta)}
                    ${row('Middle (7–15 ov)', p.middle, deltas.middleDelta)}
                    ${row('↳ Early Mid (7–10 ov)', p.middle7_10, null)}
                    ${row('↳ Late Mid (11–15 ov)', p.middle11_15, null)}
                    ${row('Death (16–20 ov)', p.death, deltas.deathDelta)}
                </tbody>
            </table>
            <div class="ai-footnote">ℹ️ ${esc(phases.metricsNote)}</div>
        </div>` : '';

        return `<section class="ai-card">${sectionHeader('phases', '⏱️', 'Phase-Wise RPO & Pace Analysis', `max n=${phases.phaseSampleSize}`, 'actual', phases.confidence)}${body}</section>`;
    }

    function renderTeamCompSection(tc) {
        let content = `<div class="ai-empty-mini">${esc(tc?.reason || 'Select Team A & Team B above to compare.')}</div>`;
        if (tc && tc.available) {
            const A = tc.teamA, B = tc.teamB;
            const formBadges = (arr) => arr?.length
                ? arr.map(r => `<span class="ai-fbadge ai-fb-${r.toLowerCase()}">${r}</span>`).join('')
                : '<span class="ai-muted">N/A</span>';

            const metricRow = (label, vA, vB) => `
                <div class="ai-cmp-row">
                    <div class="ai-cmp-val left">${vA}</div>
                    <div class="ai-cmp-lbl">${label}</div>
                    <div class="ai-cmp-val right">${vB}</div>
                </div>`;

            content = `
                <div class="ai-cmp-head">
                    <div><strong>${esc(A.name)}</strong><div class="ai-tbl-sub">n=${A.sampleSize}m (${A.wins}W-${A.losses}L)</div></div>
                    <div class="ai-h2h-pill">H2H (n=${tc.h2h.total}): ${tc.h2h.teamAWins}–${tc.h2h.teamBWins}</div>
                    <div style="text-align:right;"><strong>${esc(B.name)}</strong><div class="ai-tbl-sub">n=${B.sampleSize}m (${B.wins}W-${B.losses}L)</div></div>
                </div>
                ${metricRow('Batting Index', fmtVal(A.batRating, '/100'), fmtVal(B.batRating, '/100'))}
                ${metricRow('Bowling Index', fmtVal(A.bowlRating, '/100'), fmtVal(B.bowlRating, '/100'))}
                ${metricRow('Avg Scored (RPO)', `${fmtVal(A.avgBat)} (${fmtVal(A.avgBatRPO)})`, `${fmtVal(B.avgBat)} (${fmtVal(B.avgBatRPO)})`)}
                ${metricRow('Avg Conceded (RPO)', `${fmtVal(A.avgBowlConceded)} (${fmtVal(A.avgBowlRPO)})`, `${fmtVal(B.avgBowlConceded)} (${fmtVal(B.avgBowlRPO)})`)}
                ${metricRow('Runs / Wicket Lost', fmtVal(A.runsPerWkt), fmtVal(B.runsPerWkt))}
                ${metricRow('Pace / Spin Wkts/M', `${fmtVal(A.paceSpin?.bowlPacePerMatch)}P / ${fmtVal(A.paceSpin?.bowlSpinPerMatch)}S`, `${fmtVal(B.paceSpin?.bowlPacePerMatch)}P / ${fmtVal(B.paceSpin?.bowlSpinPerMatch)}S`)}
                ${metricRow('Recent Form (L5)', formBadges(A.recentForm), formBadges(B.recentForm))}
                ${tc.advantages.length ? `
                    <div class="ai-reason-box" style="margin-top:9px;">
                        <div class="ai-sub-h">Observed Matchup Differences</div>
                        <ul>${tc.advantages.map(a => `<li>${esc(a)}</li>`).join('')}</ul>
                    </div>` : ''}`;
        }

        const body = state.openSections.teams ? `<div class="ai-acc-body">${content}</div>` : '';
        return `<section class="ai-card">${sectionHeader('teams', '🏏', 'Team Comparison & H2H', tc?.available ? `n=${tc.teamA.sampleSize} vs n=${tc.teamB.sampleSize}` : 'Select Teams', 'actual', tc?.confidence)}${body}</section>`;
    }

    function renderSimilaritySection(sim) {
        let content = `<div class="ai-empty-mini">Not enough matching historical records to rank similar matches.</div>`;
        if (sim && sim.matches && sim.matches.length > 0) {
            content = `
                <div class="ai-trend-banner">🔎 ${esc(sim.summary.patternNote)}</div>
                <div class="ai-sim-list">
                    ${sim.matches.map(item => {
                        const m = item.match;
                        return `
                        <div class="ai-sim-item">
                            <div class="ai-sim-top">
                                <span><strong>${esc(m.team1)} vs ${esc(m.team2)}</strong> <em class="ai-muted">#${esc(m.matchNo || '-')}</em></span>
                                <span class="ai-sim-badge">${item.similarityPct}% Match</span>
                            </div>
                            <div class="ai-sim-meta">${esc(m.venue || '-')} • 1st: <b>${m.inn1?.runs ?? 0}/${m.inn1?.wkts ?? 0}</b> (${m.inn1?.overs ?? 0} ov) • 2nd: <b>${m.inn2?.runs ?? 0}/${m.inn2?.wkts ?? 0}</b> (${m.inn2?.overs ?? 0} ov)</div>
                            <div class="ai-sim-foot">
                                <span class="ai-sim-reasons">${item.reasons.map(r => esc(r)).join(' · ')}</span>
                                <span class="gold" style="font-weight:700;">${esc(m.winner || '')}</span>
                            </div>
                        </div>`;
                    }).join('')}
                </div>`;
        }

        const body = state.openSections.similarity ? `<div class="ai-acc-body" id="aiSimBodySlot">${content}</div>` : '';
        return `<section class="ai-card">${sectionHeader('similarity', '🧬', 'Historical Match Similarity', `n=${sim?.matches?.length || 0}`, 'actual')}${body}</section>`;
    }

    // =========================================================================
    // RENDER & PARTIAL-DOM LIVE UPDATE (ANDROID KEYBOARD SAFE)
    // =========================================================================
    function computeCurrentAnalysis() {
        const context = {
            format: state.activeFilters.format || 'All',
            league: state.activeFilters.league || '',
            venue: state.activeFilters.venue || '',
            pitchCondition: state.activeFilters.condition || 'All',
            pitchTrack: state.activeFilters.pitchTrack || '',
            teamA: state.setup.teamA,
            teamB: state.setup.teamB,
            tossMode: state.setup.tossMode
        };

        return CricketAIEngine.runFullAnalysis({
            allMatches: state.allMatches,
            scopedMatches: state.filteredMatches,
            context,
            liveInput: state.live
        });
    }

    function patchLiveOutputs() {
        const analysis = computeCurrentAnalysis();
        const liveSlot = containerEl.querySelector('#aiLiveResultsSlot');
        if (liveSlot) liveSlot.innerHTML = renderLiveResultsOnly(analysis.liveTrading);

        const liveHeadBtn = containerEl.querySelector('[data-acc="liveTrading"] .ai-sample-mini');
        if (liveHeadBtn) {
            liveHeadBtn.textContent = analysis.liveTrading?.enabled
                ? `${analysis.liveTrading.runs}/${analysis.liveTrading.wkts} (${analysis.liveTrading.overs} ov, ${analysis.liveTrading.crr} RPO)`
                : 'Standby';
        }

        const intelSlot = containerEl.querySelector('#aiIntelBodySlot');
        if (intelSlot) {
            intelSlot.innerHTML = `<div class="ai-insight-list">${analysis.insights.map(ins => `
                <div class="ai-insight-item ai-ins-${ins.type.toLowerCase()}">
                    <span class="ai-ins-tag">${ins.type === 'ACTUAL' ? 'OBSERVED' : (ins.type === 'PROJECTION' ? 'AI MODEL' : 'ALERT')}</span>
                    <span>${esc(ins.text)}</span>
                </div>
            `).join('')}</div>`;
        }

        const simSlot = containerEl.querySelector('#aiSimBodySlot');
        if (simSlot && analysis.similarity?.matches?.length) {
            simSlot.innerHTML = `
                <div class="ai-trend-banner">🔎 ${esc(analysis.similarity.summary.patternNote)}</div>
                <div class="ai-sim-list">
                    ${analysis.similarity.matches.map(item => {
                        const m = item.match;
                        return `
                        <div class="ai-sim-item">
                            <div class="ai-sim-top">
                                <span><strong>${esc(m.team1)} vs ${esc(m.team2)}</strong> <em class="ai-muted">#${esc(m.matchNo || '-')}</em></span>
                                <span class="ai-sim-badge">${item.similarityPct}% Match</span>
                            </div>
                            <div class="ai-sim-meta">${esc(m.venue || '-')} • 1st: <b>${m.inn1?.runs ?? 0}/${m.inn1?.wkts ?? 0}</b> (${m.inn1?.overs ?? 0} ov) • 2nd: <b>${m.inn2?.runs ?? 0}/${m.inn2?.wkts ?? 0}</b> (${m.inn2?.overs ?? 0} ov)</div>
                            <div class="ai-sim-foot">
                                <span class="ai-sim-reasons">${item.reasons.map(r => esc(r)).join(' · ')}</span>
                                <span class="gold" style="font-weight:700;">${esc(m.winner || '')}</span>
                            </div>
                        </div>`;
                    }).join('')}
                </div>`;
        }
    }

    function render() {
        const teamsList = getUniqueTeams();
        const analysis = computeCurrentAnalysis();

        containerEl.innerHTML = [
            renderSetupBar(teamsList, analysis),
            renderChatSection(analysis),
            renderIntelSection(analysis),
            renderWinProbSection(analysis.winProbability),
            renderScorePredictionSection(analysis.scorePrediction),
            renderLiveTradingSection(analysis.liveTrading),
            renderPitchSection(analysis.pitch),
            renderVenueSection(analysis.venue),
            renderPhaseSection(analysis.phases),
            renderContextSplitsSection(analysis.contextSplits),
            renderTeamCompSection(analysis.teams),
            renderSimilaritySection(analysis.similarity)
        ].join('');

        bindEvents();
    }

    function bindEvents() {
        containerEl.querySelectorAll('[data-acc]').forEach(btn => {
            btn.addEventListener('click', () => {
                const k = btn.getAttribute('data-acc');
                state.openSections[k] = !state.openSections[k];
                render();
            });
        });

        const teamASel = containerEl.querySelector('#aiTeamA');
        const teamBSel = containerEl.querySelector('#aiTeamB');
        if (teamASel) teamASel.addEventListener('change', (e) => { state.setup.teamA = e.target.value; render(); });
        if (teamBSel) teamBSel.addEventListener('change', (e) => { state.setup.teamB = e.target.value; render(); });

        containerEl.querySelectorAll('[data-toss]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.setup.tossMode = btn.getAttribute('data-toss');
                render();
            });
        });

        containerEl.querySelectorAll('[data-phase-inn]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.phaseViewInn = Number(btn.getAttribute('data-phase-inn')) === 2 ? 2 : 1;
                render();
            });
        });


        const askChatQuestion = (qText) => {
            const cleanQ = String(qText || '').trim();
            if (!cleanQ) return;
            state.chatMessages.push({ role: 'user', text: cleanQ });
            const latestAnalysis = computeCurrentAnalysis();
            const ctx = {
                format: state.activeFilters.format || 'All',
                league: state.activeFilters.league || '',
                venue: state.activeFilters.venue || '',
                pitchCondition: state.activeFilters.condition || 'All',
                pitchTrack: state.activeFilters.pitchTrack || '',
                teamA: state.setup.teamA,
                teamB: state.setup.teamB,
                tossMode: state.setup.tossMode
            };
            const reply = CricketAIEngine.answerCricketQuery(cleanQ, latestAnalysis, state.allMatches, ctx);
            state.chatMessages.push({ role: 'bot', title: reply.title, bullets: reply.bullets });
            if (state.chatMessages.length > 16) {
                state.chatMessages = state.chatMessages.slice(-16);
            }
            render();
            const box = containerEl.querySelector('#aiChatScrollBox');
            if (box) box.scrollTop = box.scrollHeight;
        };

        containerEl.querySelectorAll('[data-chat-q]').forEach(btn => {
            btn.addEventListener('click', () => {
                askChatQuestion(btn.getAttribute('data-chat-q'));
            });
        });

        const chatInp = containerEl.querySelector('#aiChatInput');
        const chatSend = containerEl.querySelector('#aiChatSendBtn');
        if (chatSend && chatInp) {
            chatSend.addEventListener('click', () => askChatQuestion(chatInp.value));
            chatInp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    askChatQuestion(chatInp.value);
                }
            });
        }
        const chatScroll = containerEl.querySelector('#aiChatScrollBox');
        if (chatScroll) chatScroll.scrollTop = chatScroll.scrollHeight;

        const liveToggle = containerEl.querySelector('#aiLiveToggle');
        if (liveToggle) {
            liveToggle.addEventListener('change', (e) => {
                state.live.enabled = e.target.checked;
                render();
            });
        }

        containerEl.querySelectorAll('[data-live-inn]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.live.innings = Number(btn.getAttribute('data-live-inn')) === 2 ? 2 : 1;
                render();
            });
        });

        const liveFieldMap = [
            ['#aiLiveRuns', 'runs'],
            ['#aiLiveWkts', 'wkts'],
            ['#aiLiveOvers', 'overs'],
            ['#aiLiveTarget', 'target'],
            ['#aiLiveRecRuns', 'recentRuns'],
            ['#aiLiveRecWkts', 'recentWkts'],
            ['#aiOddsBat', 'oddsBat'],
            ['#aiOddsBowl', 'oddsBowl']
        ];

        liveFieldMap.forEach(([sel, key]) => {
            const el = containerEl.querySelector(sel);
            if (!el) return;
            el.addEventListener('input', (e) => {
                state.live[key] = e.target.value;
                if (!state.live.enabled && e.target.value !== '') {
                    state.live.enabled = true;
                    const chk = containerEl.querySelector('#aiLiveToggle');
                    if (chk) chk.checked = true;
                    containerEl.querySelectorAll('.ai-dimmed').forEach(d => d.classList.remove('ai-dimmed'));
                }
                patchLiveOutputs();
            });
        });
    }

    return {
        update({ allMatches, filteredMatches, activeFilters }) {
            state.allMatches = Array.isArray(allMatches) ? allMatches : [];
            state.filteredMatches = Array.isArray(filteredMatches) ? filteredMatches : [];
            state.activeFilters = activeFilters || {};
            render();
        }
    };
}
