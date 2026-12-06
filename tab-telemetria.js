// Aba: Telemetria Multi-Camadas Matrix Neon Precision (Seleção Mouse + Toque Mobile com Ajuste Fino, Zoom Pinça/Scroll, Eixo Tempo+Km, Resolução Dinâmica 5s/15s + Tooltip Pontual + Mapa Leaflet OSM Escuro + Painel Lateral Unificado + Ranking Instantâneo PostGIS)

const TEL_LAYERS_STORAGE_KEY = 'upyou_telemetry_layers_v2';

let telActiveLayers = {
  alt: true,
  pReal: true,
  pEst: true,
  hr: true,
  cad: false,
  spd: false,
  wind: false
};

let currentTelRideIndex = -1;
let telSelection = { startIdx: null, endIdx: null };
let telDragState = { mode: null, anchorIdx: null, dragStartIdx: null, dragStartX: null, origEdgeX: null, origStart: null, origEnd: null, pointerId: null };
let telZoom = { startKm: null, endKm: null };
let telPinchState = { active: false, startDist: 0, startMidX: 0, origStartKm: 0, origEndKm: 0 };
let telRenderMeta = null;
let telTouchSelectMode = false;
let telHoverIdx = null;

// Estado do Mapa Leaflet
let telMapInstance = null;
let telMapRouteLayer = null;
let telMapSelectionLayer = null;
let telMapMarkersLayer = null;
let telMapLastStateKey = '';

// Estado do Ranking Instantâneo
let telRankingFilters = {
  sortBy: 'time',
  period: 'all',
  sex: '',
  ageRange: ''
};
let telRankingReqSeq = 0;

const LAYER_META = [
  { key: 'alt', label: 'Altimetria (m)', color: '#94a3b8' },
  { key: 'pReal', label: 'Potência Real (W)', color: '#10b981' },
  { key: 'pEst', label: 'Potência Simulada (W)', color: '#eab308' },
  { key: 'hr', label: 'Batimentos (bpm)', color: '#ef4444' },
  { key: 'cad', label: 'Cadência (rpm)', color: '#06b6d4' },
  { key: 'spd', label: 'Velocidade (km/h)', color: '#38bdf8' },
  { key: 'wind', label: 'Vento Frontal (km/h)', color: '#a855f7' }
];

function loadSavedTelemetryLayers() {
  try {
    const raw = localStorage.getItem(TEL_LAYERS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      Object.assign(telActiveLayers, parsed);
    }
  } catch (e) {}
}

function saveTelemetryLayers() {
  try {
    localStorage.setItem(TEL_LAYERS_STORAGE_KEY, JSON.stringify(telActiveLayers));
  } catch (e) {}
}

function getStreamStepSecs(stream) {
  if (!Array.isArray(stream) || stream.length < 2) return 15;
  const diffs = [];
  const limit = Math.min(stream.length - 1, 12);
  for (let i = 0; i < limit; i++) {
    if (stream[i + 1].sec !== undefined && stream[i].sec !== undefined) {
      const d = stream[i + 1].sec - stream[i].sec;
      if (d > 0 && d <= 30) diffs.push(d);
    }
  }
  if (diffs.length === 0) return 15;
  diffs.sort((a, b) => a - b);
  return Math.round(diffs[Math.floor(diffs.length / 2)]);
}

function formatDurationShort(totalSecs) {
  const s = Math.max(0, Math.round(totalSecs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`;
  if (m > 0) return sec > 0 ? `${m}m ${String(sec).padStart(2, '0')}s` : `${m}m`;
  return `${sec}s`;
}

function formatAxisTime(totalSecs) {
  const s = Math.max(0, Math.round(totalSecs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}` : `${m}m`;
}

function isTelZoomed() {
  return telZoom.startKm !== null && telZoom.endKm !== null;
}

function resetTelZoomState() {
  telZoom = { startKm: null, endKm: null };
  telPinchState = { active: false, startDist: 0, startMidX: 0, origStartKm: 0, origEndKm: 0 };
}

window.resetTelemetryZoom = function() {
  resetTelZoomState();
  renderTelemetryLayerButtons();
  drawTelemetryFrame();
};

function clearTelSelection() {
  telSelection = { startIdx: null, endIdx: null };
  telDragState = { mode: null, anchorIdx: null, dragStartIdx: null, dragStartX: null, origEdgeX: null, origStart: null, origEnd: null, pointerId: null };
  hideInstantRankingBox();
}

window.clearTelemetrySelection = function() {
  clearTelSelection();
  renderTelemetriaChart();
};

// Abre uma atividade específica diretamente na aba Telemetria (chamado pelo Histórico ou Ranking)
window.openActivityInTelemetry = function(idxOrKey) {
  if (typeof dbActivities === 'undefined' || dbActivities.length === 0) return;

  let targetIdx = -1;
  if (typeof idxOrKey === 'number' && idxOrKey >= 0 && idxOrKey < dbActivities.length) {
    targetIdx = idxOrKey;
  } else if (idxOrKey !== undefined && idxOrKey !== null) {
    const keyStr = String(idxOrKey);
    targetIdx = dbActivities.findIndex(a => {
      const uKey = typeof window.getActivityUniqueKey === 'function'
        ? window.getActivityUniqueKey(a)
        : String(a.garminId || a.file || `${a.date}_${a.name}`);
      return uKey === keyStr || String(a.garminId) === keyStr;
    });
  }

  if (targetIdx === -1) return;

  currentTelRideIndex = targetIdx;
  clearTelSelection();
  resetTelZoomState();
  telHoverIdx = null;
  hideTelemetryTooltip();

  if (typeof window.triggerNavByTab === 'function') {
    window.triggerNavByTab('telemetriaTab');
  } else if (typeof window.switchDashboardTab === 'function') {
    const btn = document.querySelector('.tab-btn[data-tab="telemetriaTab"]');
    window.switchDashboardTab('telemetriaTab', btn);
  } else {
    initTelemetriaTab();
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.onRankingRowClick = function(activityKey, rowUserId, rowUserName) {
  if (!activityKey || !rowUserId) return;
  if (typeof window.openRankingAthleteActivity === 'function') {
    window.openRankingAthleteActivity(rowUserId, rowUserName, activityKey);
    return;
  }
  if (typeof currentUserId !== 'undefined' && String(rowUserId) === String(currentUserId)) {
    window.openActivityInTelemetry(activityKey);
  }
};

window.toggleTelTouchSelectMode = function() {
  telTouchSelectMode = !telTouchSelectMode;
  const canvas = document.getElementById('telemetriaCanvas');
  if (canvas) {
    canvas.style.touchAction = telTouchSelectMode ? 'none' : 'pan-y';
  }
  renderTelemetryLayerButtons();
};

function renderTelemetryLayerButtons() {
  const container = document.getElementById('telLayerButtons');
  if (!container) return;

  const touchBtnBg = telTouchSelectMode ? 'rgba(16, 185, 129, 0.22)' : '#05070b';
  const touchBtnBorder = telTouchSelectMode ? '#34d399' : 'rgba(255,255,255,0.14)';
  const touchBtnColor = telTouchSelectMode ? '#34d399' : '#94a3b8';

  const zoomResetHtml = isTelZoomed()
    ? `
      <button onclick="resetTelemetryZoom()" style="background: rgba(56, 189, 248, 0.16); color: #38bdf8; border: 1px solid #38bdf8; padding: 5px 11px; border-radius: 20px; font-size: 0.74rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 5px;">
        &#128269; Resetar Zoom
      </button>
    `
    : '';

  container.innerHTML = `<span class="pill-label">CAMADAS:</span>` +
    LAYER_META.map(l => {
      const active = Boolean(telActiveLayers[l.key]);
      const bg = active ? 'rgba(21, 29, 46, 0.95)' : '#05070b';
      const border = active ? l.color : 'rgba(255,255,255,0.1)';
      const textCol = active ? '#f1f5f9' : '#64748b';
      const glow = active ? `0 0 10px ${l.color}44` : 'none';
      return `
        <button onclick="toggleTelemetryLayer('${l.key}')" style="background: ${bg}; color: ${textCol}; border: 1px solid ${border}; box-shadow: ${glow}; padding: 5px 11px; border-radius: 20px; font-size: 0.74rem; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; transition: 0.15s;">
          <span style="width: 8px; height: 8px; border-radius: 50%; background: ${active ? l.color : '#475569'}; display: inline-block;"></span>
          ${l.label}
        </button>
      `;
    }).join('') +
    `
      <button onclick="toggleTelTouchSelectMode()" style="background: ${touchBtnBg}; color: ${touchBtnColor}; border: 1px solid ${touchBtnBorder}; padding: 5px 11px; border-radius: 20px; font-size: 0.74rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; margin-left: 6px;">
        &#9986; ${telTouchSelectMode ? 'Seleção Toque: ON' : 'Selecionar (Celular)'}
      </button>
    ` + zoomResetHtml;
}

window.toggleTelemetryLayer = function(key) {
  telActiveLayers[key] = !telActiveLayers[key];
  saveTelemetryLayers();
  renderTelemetryLayerButtons();
  renderTelemetriaChart();
};

function ensureTelStepButtons() {
  const slider = document.getElementById('telRideSlider');
  if (!slider || document.getElementById('telPrevBtn')) return;

  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'display: flex; align-items: center; gap: 10px; width: 100%;';

  const btnStyle = 'background: #0f1522; color: #34d399; border: 1px solid rgba(16,185,129,0.35); padding: 6px 14px; border-radius: 6px; font-family: "JetBrains Mono", monospace; font-weight: 700; font-size: 0.76rem; cursor: pointer; white-space: nowrap; transition: 0.15s;';

  const prevBtn = document.createElement('button');
  prevBtn.id = 'telPrevBtn';
  prevBtn.innerHTML = '&larr; Anterior';
  prevBtn.style.cssText = btnStyle;
  prevBtn.onclick = () => window.stepTelRide(-1);

  const nextBtn = document.createElement('button');
  nextBtn.id = 'telNextBtn';
  nextBtn.innerHTML = 'Próxima &rarr;';
  nextBtn.style.cssText = btnStyle;
  nextBtn.onclick = () => window.stepTelRide(1);

  slider.parentNode.insertBefore(wrapper, slider);
  wrapper.appendChild(prevBtn);
  wrapper.appendChild(slider);
  wrapper.appendChild(nextBtn);
}

window.stepTelRide = function(delta) {
  if (typeof dbActivities === 'undefined' || dbActivities.length === 0) return;
  const nextIdx = Math.max(0, Math.min(dbActivities.length - 1, currentTelRideIndex + delta));
  if (nextIdx === currentTelRideIndex) return;
  currentTelRideIndex = nextIdx;
  clearTelSelection();
  resetTelZoomState();
  renderTelemetryLayerButtons();
  telHoverIdx = null;
  hideTelemetryTooltip();
  const slider = document.getElementById('telRideSlider');
  if (slider) slider.value = currentTelRideIndex;
  renderTelemetriaChart();
};

function updateTelStepButtonsState() {
  const prevBtn = document.getElementById('telPrevBtn');
  const nextBtn = document.getElementById('telNextBtn');
  if (!prevBtn || !nextBtn || typeof dbActivities === 'undefined') return;

  const atStart = currentTelRideIndex <= 0;
  const atEnd = currentTelRideIndex >= dbActivities.length - 1;

  prevBtn.disabled = atStart;
  prevBtn.style.opacity = atStart ? '0.35' : '1';
  nextBtn.disabled = atEnd;
  nextBtn.style.opacity = atEnd ? '0.35' : '1';
}

if (!window._telKeyListenerAdded) {
  window._telKeyListenerAdded = true;
  window.addEventListener('keydown', (e) => {
    const tab = document.getElementById('telemetriaTab');
    if (!tab || tab.style.display === 'none') return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName) && document.activeElement?.id !== 'telRideSlider') return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); window.stepTelRide(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); window.stepTelRide(1); }
    else if (e.key === 'Escape') {
      if (telSelection.startIdx !== null) window.clearTelemetrySelection();
      else if (isTelZoomed()) window.resetTelemetryZoom();
    }
  });
}

function getTelemetryTooltipEl(canvas) {
  if (!canvas._telTooltipDiv) {
    const div = document.createElement('div');
    Object.assign(div.style, {
      position: 'absolute',
      background: 'rgba(10, 14, 23, 0.96)',
      border: '1px solid rgba(52, 211, 153, 0.45)',
      padding: '9px 11px',
      borderRadius: '7px',
      color: '#f1f5f9',
      pointerEvents: 'none',
      display: 'none',
      zIndex: '120',
      fontSize: '11.5px',
      fontFamily: '"JetBrains Mono", monospace',
      lineHeight: '1.5',
      boxShadow: '0 10px 25px rgba(0,0,0,0.65)'
    });
    document.body.appendChild(div);
    canvas._telTooltipDiv = div;
  }
  return canvas._telTooltipDiv;
}

function hideTelemetryTooltip() {
  const canvas = document.getElementById('telemetriaCanvas');
  if (canvas && canvas._telTooltipDiv) {
    canvas._telTooltipDiv.style.display = 'none';
  }
}

function placeTooltipSafe(tipEl, clientX, clientY, pageX, pageY) {
  if (typeof window.positionTooltipSmart === 'function') {
    window.positionTooltipSmart(tipEl, clientX, clientY, pageX, pageY);
  } else {
    tipEl.style.display = 'block';
    tipEl.style.left = `${pageX + 14}px`;
    tipEl.style.top = `${pageY + 14}px`;
  }
}

function updateTelemetryPointTooltip(canvas, idx, clientX, clientY, pageX, pageY) {
  if (!telRenderMeta || !telRenderMeta.stream || idx === null || idx < 0 || idx >= telRenderMeta.stream.length) {
    hideTelemetryTooltip();
    return;
  }

  const { act, stream, isIndoor, stepSecs } = telRenderMeta;
  const pt = stream[idx];
  const tipEl = getTelemetryTooltipEl(canvas);

  const kmVal = (pt.km !== undefined && pt.km !== null) ? Number(pt.km).toFixed(2) : '0.00';
  const elapsedSecs = (pt.sec !== undefined && pt.sec !== null) ? pt.sec : idx * stepSecs;
  const timeTxt = formatDurationShort(elapsedSecs);

  const lines = [];
  const hasReal = act && act.realMetrics && act.realMetrics.avgPwr > 15;

  if (telActiveLayers.pReal && hasReal) {
    lines.push(`<span style="color:#10b981;">● Real:</span> <b>${Math.round(pt.pReal || 0)} W</b>`);
  }
  if (telActiveLayers.pEst) {
    lines.push(`<span style="color:#eab308;">● Simulada:</span> <b>${Math.round(pt.pEst || 0)} W</b>`);
  }
  if (telActiveLayers.hr && pt.hr > 40) {
    lines.push(`<span style="color:#ef4444;">● FC:</span> <b>${Math.round(pt.hr)} bpm</b>`);
  }
  if (telActiveLayers.cad && pt.cad > 15) {
    lines.push(`<span style="color:#06b6d4;">● Cadência:</span> <b>${Math.round(pt.cad)} rpm</b>`);
  }
  if (telActiveLayers.spd && pt.spd !== null && pt.spd !== undefined) {
    lines.push(`<span style="color:#38bdf8;">● Velocidade:</span> <b>${Number(pt.spd).toFixed(1)} km/h</b>`);
  }
  if (telActiveLayers.wind && !isIndoor && pt.wind !== null && pt.wind !== undefined) {
    const wNum = Number(pt.wind);
    lines.push(`<span style="color:#a855f7;">● Vento:</span> <b>${wNum > 0 ? '+' : ''}${wNum.toFixed(1)} km/h</b>`);
  }
  if (telActiveLayers.alt && !isIndoor && pt.alt !== null && pt.alt !== undefined && !isNaN(pt.alt)) {
    const gradeTxt = (pt.grade !== null && pt.grade !== undefined && !isNaN(pt.grade))
      ? ` (${Number(pt.grade) >= 0 ? '+' : ''}${Number(pt.grade).toFixed(1)}%)`
      : '';
    lines.push(`<span style="color:#cbd5e1;">● Alt:</span> <b>${Math.round(pt.alt)} m</b>${gradeTxt}`);
  }

  if (lines.length === 0) {
    lines.push(`<span style="color:#94a3b8;">Sem camadas ativas neste ponto</span>`);
  }

  tipEl.innerHTML = `
    <div style="color:#34d399; font-weight:700; margin-bottom:4px;">${kmVal} km &bull; ${timeTxt}</div>
    ${lines.join('<br/>')}
  `;
  placeTooltipSafe(tipEl, clientX, clientY, pageX, pageY);
}

function findNearestStreamIdx(mouseX) {
  if (!telRenderMeta || !telRenderMeta.xPositions || telRenderMeta.xPositions.length === 0) return 0;
  const xs = telRenderMeta.xPositions;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < xs.length; i++) {
    const d = Math.abs(xs[i] - mouseX);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function getCanvasPointerPos(canvas, evt) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: evt.clientX - rect.left,
    y: evt.clientY - rect.top
  };
}

function applyZoomRange(newStartKm, newEndKm, maxKm) {
  const minSpan = Math.min(maxKm, 0.15);
  let s = Math.max(0, newStartKm);
  let e = Math.min(maxKm, newEndKm);
  if (e - s < minSpan) {
    const mid = (s + e) / 2;
    s = Math.max(0, mid - minSpan / 2);
    e = Math.min(maxKm, s + minSpan);
  }
  const wasZoomed = isTelZoomed();
  if ((e - s) >= maxKm * 0.98) {
    telZoom = { startKm: null, endKm: null };
  } else {
    telZoom = { startKm: s, endKm: e };
  }
  if (wasZoomed !== isTelZoomed()) {
    renderTelemetryLayerButtons();
  }
  drawTelemetryFrame();
}

function attachTelemetryCanvasInteractions(canvas) {
  if (!canvas || canvas._telSelectionBound) return;
  canvas._telSelectionBound = true;
  canvas.style.touchAction = telTouchSelectMode ? 'none' : 'pan-y';

  // Duplo clique reseta o zoom
  canvas.addEventListener('dblclick', () => {
    if (isTelZoomed()) window.resetTelemetryZoom();
  });

  // Zoom no PC com a roda do mouse
  canvas.addEventListener('wheel', (e) => {
    if (!telRenderMeta || !telRenderMeta.stream || telRenderMeta.stream.length < 2) return;
    const { x, y } = getCanvasPointerPos(canvas, e);
    const { padL, padT, drawW, drawH, maxKm, viewStartKm, viewEndKm } = telRenderMeta;
    if (x < padL || x > padL + drawW || y < padT || y > padT + drawH) return;

    e.preventDefault();
    const span = Math.max(0.05, viewEndKm - viewStartKm);
    const frac = Math.max(0, Math.min(1, (x - padL) / drawW));
    const cursorKm = viewStartKm + frac * span;
    const zoomFactor = e.deltaY < 0 ? 0.78 : 1.28;
    const newSpan = Math.min(maxKm, Math.max(0.15, span * zoomFactor));
    const newStart = cursorKm - frac * newSpan;
    const newEnd = newStart + newSpan;
    applyZoomRange(newStart, newEnd, maxKm);
  }, { passive: false });

  // Zoom por pinça com 2 dedos no celular
  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2 && telRenderMeta && telRenderMeta.maxKm) {
      e.preventDefault();
      telDragState = { mode: null, anchorIdx: null, dragStartIdx: null, dragStartX: null, origEdgeX: null, origStart: null, origEnd: null, pointerId: null };
      const rect = canvas.getBoundingClientRect();
      const x1 = e.touches[0].clientX - rect.left;
      const x2 = e.touches[1].clientX - rect.left;
      const y1 = e.touches[0].clientY - rect.top;
      const y2 = e.touches[1].clientY - rect.top;
      telPinchState = {
        active: true,
        startDist: Math.max(10, Math.hypot(x2 - x1, y2 - y1)),
        startMidX: (x1 + x2) / 2,
        origStartKm: telRenderMeta.viewStartKm,
        origEndKm: telRenderMeta.viewEndKm
      };
    }
  }, { passive: false });

  canvas.addEventListener('touchmove', (e) => {
    if (telPinchState.active && e.touches.length === 2 && telRenderMeta && telRenderMeta.drawW > 0) {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const x1 = e.touches[0].clientX - rect.left;
      const x2 = e.touches[1].clientX - rect.left;
      const y1 = e.touches[0].clientY - rect.top;
      const y2 = e.touches[1].clientY - rect.top;

      const currDist = Math.max(10, Math.hypot(x2 - x1, y2 - y1));
      const currMidX = (x1 + x2) / 2;
      const { padL, drawW, maxKm } = telRenderMeta;

      const origSpan = Math.max(0.15, telPinchState.origEndKm - telPinchState.origStartKm);
      const scale = telPinchState.startDist / currDist;
      const newSpan = Math.min(maxKm, Math.max(0.15, origSpan * scale));

      const startMidFrac = Math.max(0, Math.min(1, (telPinchState.startMidX - padL) / drawW));
      const anchorKm = telPinchState.origStartKm + startMidFrac * origSpan;
      const currMidFrac = Math.max(0, Math.min(1, (currMidX - padL) / drawW));

      let newStart = anchorKm - currMidFrac * newSpan;
      let newEnd = newStart + newSpan;
      if (newStart < 0) { newEnd -= newStart; newStart = 0; }
      if (newEnd > maxKm) { newStart -= (newEnd - maxKm); newEnd = maxKm; }

      applyZoomRange(newStart, newEnd, maxKm);
    }
  }, { passive: false });

  canvas.addEventListener('touchend', (e) => {
    if (telPinchState.active && e.touches.length < 2) {
      telPinchState.active = false;
    }
  });

  canvas.addEventListener('pointerleave', () => {
    telHoverIdx = null;
    hideTelemetryTooltip();
    drawTelemetryFrame();
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (telPinchState.active) return;
    if (!telRenderMeta || !telRenderMeta.stream || telRenderMeta.stream.length < 2) return;
    if (e.pointerType === 'touch' && !telTouchSelectMode) return;

    const { x, y } = getCanvasPointerPos(canvas, e);
    const { padL, padT, drawW, drawH, xPositions } = telRenderMeta;
    if (x < padL || x > padL + drawW || y < padT || y > padT + drawH) return;

    const hitTol = e.pointerType === 'touch' ? 24 : 9;

    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}

    if (telSelection.startIdx !== null && telSelection.endIdx !== null && telSelection.endIdx > telSelection.startIdx) {
      const x1 = xPositions[telSelection.startIdx];
      const x2 = xPositions[telSelection.endIdx];

      if (Math.abs(x - x1) <= hitTol) {
        telDragState = { mode: 'resize-left', anchorIdx: telSelection.endIdx, dragStartX: x, origEdgeX: x1, pointerId: e.pointerId };
        return;
      }
      if (Math.abs(x - x2) <= hitTol) {
        telDragState = { mode: 'resize-right', anchorIdx: telSelection.startIdx, dragStartX: x, origEdgeX: x2, pointerId: e.pointerId };
        return;
      }

      if (x > x1 + hitTol && x < x2 - hitTol) {
        telDragState = {
          mode: 'move',
          dragStartIdx: findNearestStreamIdx(x),
          origStart: telSelection.startIdx,
          origEnd: telSelection.endIdx,
          pointerId: e.pointerId
        };
        canvas.style.cursor = 'grabbing';
        return;
      }
    }

    const idx = findNearestStreamIdx(x);
    telDragState = { mode: 'new', anchorIdx: idx, dragStartX: x, origEdgeX: x, pointerId: e.pointerId };
    telSelection = { startIdx: idx, endIdx: idx };
  });

  canvas.addEventListener('pointermove', (e) => {
    if (telPinchState.active) return;
    if (!telRenderMeta || !telRenderMeta.stream || telRenderMeta.stream.length < 2) return;
    const { x, y } = getCanvasPointerPos(canvas, e);
    const { padL, padT, drawW, drawH, xPositions, stream } = telRenderMeta;

    const insidePlot = x >= padL && x <= padL + drawW && y >= padT && y <= padT + drawH;

    if (!telDragState.mode) {
      if (insidePlot) {
        const nearIdx = findNearestStreamIdx(x);
        telHoverIdx = nearIdx;
        updateTelemetryPointTooltip(canvas, nearIdx, e.clientX, e.clientY, e.pageX, e.pageY);
        drawTelemetryFrame();

        if (e.pointerType === 'mouse') {
          if (telSelection.startIdx !== null && telSelection.endIdx !== null && telSelection.endIdx > telSelection.startIdx) {
            const x1 = xPositions[telSelection.startIdx];
            const x2 = xPositions[telSelection.endIdx];
            if (Math.abs(x - x1) <= 9 || Math.abs(x - x2) <= 9) {
              canvas.style.cursor = 'ew-resize';
              return;
            }
            if (x > x1 + 9 && x < x2 - 9) {
              canvas.style.cursor = 'grab';
              return;
            }
          }
          canvas.style.cursor = 'crosshair';
        }
      } else {
        telHoverIdx = null;
        hideTelemetryTooltip();
        if (e.pointerType === 'mouse') canvas.style.cursor = 'default';
      }
      return;
    }

    if (telDragState.pointerId !== null && e.pointerId !== telDragState.pointerId) return;

    // Ajuste fino de sensibilidade ao redimensionar bordas de uma seleção existente
    let effectiveX = x;
    if (telDragState.mode === 'resize-left' || telDragState.mode === 'resize-right') {
      const fineFactor = e.pointerType === 'touch' ? 0.35 : 0.45;
      effectiveX = telDragState.origEdgeX + (x - telDragState.dragStartX) * fineFactor;
    }

    const clampedX = Math.max(padL, Math.min(padL + drawW, effectiveX));
    const idx = findNearestStreamIdx(clampedX);
    telHoverIdx = idx;
    updateTelemetryPointTooltip(canvas, idx, e.clientX, e.clientY, e.pageX, e.pageY);

    if (telDragState.mode === 'move') {
      canvas.style.cursor = 'grabbing';
      const delta = idx - telDragState.dragStartIdx;
      const span = telDragState.origEnd - telDragState.origStart;
      let newStart = telDragState.origStart + delta;
      if (newStart < 0) newStart = 0;
      if (newStart + span >= stream.length) newStart = stream.length - 1 - span;
      telSelection.startIdx = newStart;
      telSelection.endIdx = newStart + span;
      drawTelemetryFrame();
    } else if (telDragState.mode === 'new' || telDragState.mode === 'resize-left' || telDragState.mode === 'resize-right') {
      const a = telDragState.anchorIdx;
      telSelection.startIdx = Math.min(a, idx);
      telSelection.endIdx = Math.max(a, idx);
      drawTelemetryFrame();
    }
  });

  const finishDrag = (e) => {
    if (!telDragState.mode) return;
    if (telDragState.pointerId !== null && e.pointerId !== telDragState.pointerId) return;

    const mode = telDragState.mode;
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) {}
    telDragState = { mode: null, anchorIdx: null, dragStartIdx: null, dragStartX: null, origEdgeX: null, origStart: null, origEnd: null, pointerId: null };

    if (mode === 'new' && telSelection.startIdx === telSelection.endIdx) {
      clearTelSelection();
    }
    canvas.style.cursor = 'default';
    drawTelemetryFrame();

    if (telSelection.startIdx !== null && telSelection.endIdx !== null && telSelection.endIdx > telSelection.startIdx) {
      window.refreshInstantRanking();
    } else {
      hideInstantRankingBox();
    }
  };

  canvas.addEventListener('pointerup', finishDrag);
  canvas.addEventListener('pointercancel', finishDrag);
}

function getSanitizedStream(act) {
  if (!Array.isArray(act.telemetry15s) || act.telemetry15s.length < 2) return [];
  const raw = act.telemetry15s;

  let minAlt = Infinity, maxAlt = -Infinity, sumSpd = 0, sumPReal = 0;
  raw.forEach(p => {
    if (p.alt !== null && p.alt !== undefined) {
      if (p.alt < minAlt) minAlt = p.alt;
      if (p.alt > maxAlt) maxAlt = p.alt;
    }
    sumSpd += (p.spd || 0);
    sumPReal += (p.pReal || 0);
  });

  const avgSpd = sumSpd / raw.length;
  const avgPReal = sumPReal / raw.length;
  const altRange = isFinite(minAlt) ? (maxAlt - minAlt) : 0;

  const isIndoorDetected = Boolean(raw[0].indoor) || Boolean(act.estMetrics?.isIndoorTrainer) || (altRange <= 9 && avgSpd < 20.5 && avgPReal > 125);
  const altOffset = (isFinite(minAlt) && minAlt < 0) ? (-minAlt + 4) : 0;

  return raw.map((pt, idx) => {
    let pEst = pt.pEst || 0;
    let wind = pt.wind || 0;
    let alt = (pt.alt !== null && pt.alt !== undefined) ? (pt.alt + altOffset) : null;

    if (isIndoorDetected) {
      wind = 0;
      pEst = pt.pReal > 0 ? pt.pReal : (pt.hr > 95 ? Math.round((pt.hr - 75) * 2.1) : pEst);
    } else {
      if (idx > 0 && idx < raw.length - 1) {
        const neighborAvg = ((raw[idx - 1].pEst || 0) + (raw[idx + 1].pEst || 0)) / 2;
        if (pEst > 360 && pEst > neighborAvg * 1.65) {
          pEst = Math.round(neighborAvg * 1.15);
        }
        wind = parseFloat((((raw[idx - 1].wind || 0) + wind * 2 + (raw[idx + 1].wind || 0)) / 4).toFixed(1));
      }
    }

    return { ...pt, alt, pEst, wind, cad: pt.cad || 0, indoor: isIndoorDetected };
  });
}

// --- MÓDULO DE MAPA LEAFLET (OSM ESCURO) ---
function ensureLeafletLoaded() {
  if (!document.getElementById('telLeafletDarkStyle')) {
    const style = document.createElement('style');
    style.id = 'telLeafletDarkStyle';
    style.textContent = `
      #telLeafletMap { background: #0a0e17; }
      #telLeafletMap .leaflet-tile-pane {
        filter: invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%);
      }
    `;
    document.head.appendChild(style);
  }

  return new Promise((resolve) => {
    if (window.L) return resolve(true);

    if (!document.getElementById('leafletCss')) {
      const link = document.createElement('link');
      link.id = 'leafletCss';
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
    }

    const existingScript = document.getElementById('leafletJs');
    if (existingScript) {
      existingScript.addEventListener('load', () => resolve(Boolean(window.L)));
      return;
    }

    const script = document.createElement('script');
    script.id = 'leafletJs';
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.onload = () => resolve(Boolean(window.L));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

function ensureTelemetryMapContainer() {
  const canvas = document.getElementById('telemetriaCanvas');
  if (!canvas) return null;

  let box = document.getElementById('telMapContainer');
  if (!box) {
    box = document.createElement('div');
    box.id = 'telMapContainer';
    box.style.cssText = 'margin-top: 14px; background: #0a0e17; border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; overflow: hidden; height: 290px; position: relative;';
    const anchor = document.getElementById('telAuditCard') || canvas.parentNode;
    if (anchor === canvas.parentNode) {
      canvas.parentNode.insertBefore(box, canvas.nextSibling);
    } else {
      anchor.parentNode.insertBefore(box, anchor.nextSibling);
    }
  }
  return box;
}

function extractLatLngPoints(stream) {
  if (!Array.isArray(stream)) return [];
  const pts = [];
  for (let i = 0; i < stream.length; i++) {
    const p = stream[i];
    const lat = p.lat ?? p.latitude;
    const lng = p.lng ?? p.lon ?? p.longitude;
    if (typeof lat === "number" && typeof lng === "number" && !isNaN(lat) && !isNaN(lng) && (Math.abs(lat) > 0.01 || Math.abs(lng) > 0.01)) {
      pts.push({ idx: i, lat, lng });
    }
  }
  return pts;
}

window.updateTelemetryMap = async function() {
  const box = ensureTelemetryMapContainer();
  if (!box || !telRenderMeta) return;

  const { act, stream, isIndoor } = telRenderMeta;
  const actKey = act ? (act.garminId || act.file || `${act.date}_${act.name}`) : 'none';
  const stateKey = `${actKey}|${telSelection.startIdx}|${telSelection.endIdx}|${stream ? stream.length : 0}`;
  if (stateKey === telMapLastStateKey) return;
  telMapLastStateKey = stateKey;

  const gpsPts = isIndoor ? [] : extractLatLngPoints(stream);

  if (gpsPts.length < 2) {
    if (telMapInstance) {
      telMapInstance.remove();
      telMapInstance = null;
      telMapRouteLayer = null;
      telMapSelectionLayer = null;
      telMapMarkersLayer = null;
    }
    box.innerHTML = `<div style="height:100%; display:flex; align-items:center; justify-content:center; color:#64748b; font-size:0.8rem;">${isIndoor ? 'Rolo indoor: sem rota GPS.' : 'Coordenadas GPS não disponíveis nesta atividade.'}</div>`;
    return;
  }

  const ok = await ensureLeafletLoaded();
  if (!ok || !window.L) {
    box.innerHTML = `<div style="height:100%; display:flex; align-items:center; justify-content:center; color:#94a3b8; font-size:0.8rem;">Não foi possível carregar o mapa.</div>`;
    return;
  }

  if (!telMapInstance || !box.contains(telMapInstance.getContainer())) {
    box.innerHTML = '<div id="telLeafletMap" style="width:100%; height:100%;"></div>';
    telMapInstance = L.map('telLeafletMap', { zoomControl: true, attributionControl: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(telMapInstance);
    telMapRouteLayer = L.polyline([], { color: '#38bdf8', weight: 3, opacity: 0.9 }).addTo(telMapInstance);
    telMapSelectionLayer = L.polyline([], { color: '#22c55e', weight: 10, opacity: 1 }).addTo(telMapInstance);
    telMapMarkersLayer = L.layerGroup().addTo(telMapInstance);
  }

  const latLngs = gpsPts.map(p => [p.lat, p.lng]);
  telMapRouteLayer.setLatLngs(latLngs);
  telMapMarkersLayer.clearLayers();

  L.circleMarker(latLngs[0], { radius: 5, color: '#10b981', fillColor: '#10b981', fillOpacity: 1 }).addTo(telMapMarkersLayer);
  L.circleMarker(latLngs[latLngs.length - 1], { radius: 5, color: '#ef4444', fillColor: '#ef4444', fillOpacity: 1 }).addTo(telMapMarkersLayer);

  const hasSel = telSelection.startIdx !== null && telSelection.endIdx !== null && telSelection.endIdx > telSelection.startIdx;
  if (hasSel) {
    const selCoords = gpsPts
      .filter(p => p.idx >= telSelection.startIdx && p.idx <= telSelection.endIdx)
      .map(p => [p.lat, p.lng]);
    telMapRouteLayer.setStyle({ opacity: 0.35 });
    telMapSelectionLayer.setLatLngs(selCoords);
    telMapSelectionLayer.bringToFront();
    if (selCoords.length > 1) {
      telMapInstance.fitBounds(L.latLngBounds(selCoords), { padding: [20, 20] });
    }
  } else {
    telMapRouteLayer.setStyle({ opacity: 0.9 });
    telMapSelectionLayer.setLatLngs([]);
    telMapInstance.fitBounds(L.latLngBounds(latLngs), { padding: [18, 18] });
  }

  setTimeout(() => telMapInstance && telMapInstance.invalidateSize(), 60);
};

// --- MÓDULO DE RANKING INSTANTÂNEO (POSTGIS) ---
function ensureInstantRankingContainer() {
  const mapBox = ensureTelemetryMapContainer();
  if (!mapBox) return null;

  let box = document.getElementById('telInstantRankingBox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'telInstantRankingBox';
    box.style.cssText = 'display:none; margin-top:12px; background:#0a0e17; border:1px solid rgba(16,185,129,0.35); border-radius:8px; padding:12px;';
    mapBox.parentNode.insertBefore(box, mapBox.nextSibling);
  }
  return box;
}

function hideInstantRankingBox() {
  const box = document.getElementById('telInstantRankingBox');
  if (box) box.style.display = 'none';
}

function getPeriodSinceIso(period) {
  const now = new Date();
  if (period === '1y') { now.setFullYear(now.getFullYear() - 1); return now.toISOString(); }
  if (period === '6m') { now.setMonth(now.getMonth() - 6); return now.toISOString(); }
  if (period === '1m') { now.setMonth(now.getMonth() - 1); return now.toISOString(); }
  return null;
}

function parseAgeRange(rangeKey) {
  if (rangeKey === 'u30') return { min: null, max: 29 };
  if (rangeKey === '30_39') return { min: 30, max: 39 };
  if (rangeKey === '40_49') return { min: 40, max: 49 };
  if (rangeKey === '50_59') return { min: 50, max: 59 };
  if (rangeKey === '60p') return { min: 60, max: null };
  return { min: null, max: null };
}

window.onInstantRankingFilterChange = function(field, value) {
  telRankingFilters[field] = value;
  window.refreshInstantRanking();
};

window.runLocalHistoryRouteIndexing = async function() {
  if (typeof window.indexLocalRoutesToSupabase !== 'function') return;
  const statusEl = document.getElementById('telIndexStatus');
  if (statusEl) statusEl.innerText = 'Indexando histórico local...';

  const count = await window.indexLocalRoutesToSupabase((done, total, indexed) => {
    if (statusEl) statusEl.innerText = `Indexando ${done}/${total} (${indexed} com GPS)...`;
  });

  if (statusEl) statusEl.innerText = `${count} rota(s) indexada(s)!`;
  window.refreshInstantRanking();
};

function renderRankingRowHtml(r, displayPos, isMe, isUserExtraRow = false) {
  const safeKey = String(r.activity_key || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const safeUid = String(r.user_id || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const displayName = r.user_name || 'Ciclista';
  const safeName = String(displayName).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const dStr = r.activity_date
    ? new Date(r.activity_date).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: '2-digit' })
    : '--';
  const pwrTxt = r.avg_power_w > 0 ? `${r.avg_power_w} W${r.has_real_power ? '' : ' ~'}` : '--';

  const rowBg = isUserExtraRow
    ? 'background:rgba(56,189,248,0.08); border-top:1px dashed rgba(56,189,248,0.35);'
    : (isMe ? 'background:rgba(16,185,129,0.1);' : '');
  const tipTitle = isMe
    ? 'Clique para abrir na Telemetria'
    : `Clique para abrir a atividade de ${displayName} (ou enviar pedido para seguir)`;
  const clickAttr = `onclick="onRankingRowClick('${safeKey}', '${safeUid}', '${safeName}')" style="${rowBg} border-bottom:1px solid rgba(255,255,255,0.05); cursor:pointer;" title="${tipTitle.replace(/"/g, '&quot;')}"`;

  const posColor = isUserExtraRow ? '#38bdf8' : '#94a3b8';
  const nameColor = isMe ? '#34d399' : '#f1f5f9';

  return `
    <tr ${clickAttr}>
      <td class="mono" style="padding:6px 8px; color:${posColor}; font-weight:${isUserExtraRow ? '700' : '500'};">#${displayPos}</td>
      <td style="padding:6px 8px; font-weight:${isMe ? '700' : '500'}; color:${nameColor};">${displayName}${isMe ? ' (Você)' : ''}</td>
      <td class="mono" style="padding:6px 8px; color:#94a3b8; font-size:0.72rem;">${dStr}</td>
      <td class="mono" style="padding:6px 8px; font-weight:700; color:#34d399;">${formatDurationShort(r.elapsed_sec)}</td>
      <td class="mono" style="padding:6px 8px; color:#38bdf8;">${r.avg_speed_kmh ? `${Number(r.avg_speed_kmh).toFixed(1)} km/h` : '--'}</td>
      <td class="mono" style="padding:6px 8px; font-weight:700; color:#eab308;">${pwrTxt}</td>
    </tr>
  `;
}

window.refreshInstantRanking = async function() {
  const box = ensureInstantRankingContainer();
  if (!box || !telRenderMeta) return;

  const { stream, isIndoor } = telRenderMeta;
  const hasSel = Array.isArray(stream) &&
    telSelection.startIdx !== null &&
    telSelection.endIdx !== null &&
    telSelection.endIdx > telSelection.startIdx &&
    telSelection.endIdx < stream.length;

  if (!hasSel || isIndoor || typeof window.fetchInstantRankingFromSupabase !== 'function') {
    box.style.display = 'none';
    return;
  }

  const slice = stream.slice(telSelection.startIdx, telSelection.endIdx + 1);
  const gpsPts = extractLatLngPoints(slice);
  if (gpsPts.length < 2) {
    box.style.display = 'none';
    return;
  }

  const startPt = gpsPts[0];
  const endPt = gpsPts[gpsPts.length - 1];
  const midPt = gpsPts[Math.floor(gpsPts.length / 2)];
  const segDistKm = Math.max(0, (slice[slice.length - 1].km || 0) - (slice[0].km || 0));

  const reqId = ++telRankingReqSeq;
  box.style.display = 'block';

  const renderShell = (bodyHtml) => {
    const f = telRankingFilters;
    const selStyle = 'background:#0f1522; border:1px solid rgba(255,255,255,0.12); color:#e2e8f0; border-radius:6px; padding:4px 8px; font-size:0.72rem; outline:none;';
    box.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="mono" style="color:#34d399; font-weight:700; font-size:0.78rem;">&#127942; RANKING INSTANTÂNEO (${segDistKm.toFixed(2)} km)</span>
          <span id="telIndexStatus" style="font-size:0.68rem; color:#94a3b8;"></span>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
          <select style="${selStyle}" onchange="onInstantRankingFilterChange('sortBy', this.value)">
            <option value="time" ${f.sortBy === 'time' ? 'selected' : ''}>Por Tempo</option>
            <option value="power" ${f.sortBy === 'power' ? 'selected' : ''}>Por Potência (W)</option>
          </select>
          <select style="${selStyle}" onchange="onInstantRankingFilterChange('period', this.value)">
            <option value="all" ${f.period === 'all' ? 'selected' : ''}>Todo histórico</option>
            <option value="1y" ${f.period === '1y' ? 'selected' : ''}>Último ano</option>
            <option value="6m" ${f.period === '6m' ? 'selected' : ''}>Últimos 6 meses</option>
            <option value="1m" ${f.period === '1m' ? 'selected' : ''}>Último mês</option>
          </select>
          <select style="${selStyle}" onchange="onInstantRankingFilterChange('sex', this.value)">
            <option value="" ${f.sex === '' ? 'selected' : ''}>Sexo: Todos</option>
            <option value="M" ${f.sex === 'M' ? 'selected' : ''}>Masculino</option>
            <option value="F" ${f.sex === 'F' ? 'selected' : ''}>Feminino</option>
          </select>
          <select style="${selStyle}" onchange="onInstantRankingFilterChange('ageRange', this.value)">
            <option value="" ${f.ageRange === '' ? 'selected' : ''}>Idade: Todas</option>
            <option value="u30" ${f.ageRange === 'u30' ? 'selected' : ''}>&lt; 30 anos</option>
            <option value="30_39" ${f.ageRange === '30_39' ? 'selected' : ''}>30–39</option>
            <option value="40_49" ${f.ageRange === '40_49' ? 'selected' : ''}>40–49</option>
            <option value="50_59" ${f.ageRange === '50_59' ? 'selected' : ''}>50–59</option>
            <option value="60p" ${f.ageRange === '60p' ? 'selected' : ''}>60+</option>
          </select>
          <button type="button" onclick="runLocalHistoryRouteIndexing()" style="background:rgba(56,189,248,0.12); border:1px solid rgba(56,189,248,0.35); color:#38bdf8; border-radius:6px; padding:4px 9px; font-size:0.7rem; font-weight:700; cursor:pointer;" title="Envia as rotas com GPS do seu cache local para o ranking PostGIS">Indexar Histórico</button>
        </div>
      </div>
      ${bodyHtml}
    `;
  };

  renderShell(`<div style="color:#94a3b8; font-size:0.76rem; padding:8px 0;">Buscando passagens neste trecho...</div>`);

  const myUid = typeof currentUserId !== 'undefined' && currentUserId ? String(currentUserId) : '';
  const ageBounds = parseAgeRange(telRankingFilters.ageRange);
  const rows = await window.fetchInstantRankingFromSupabase({
    startLat: startPt.lat,
    startLng: startPt.lng,
    endLat: endPt.lat,
    endLng: endPt.lng,
    midLat: midPt.lat,
    midLng: midPt.lng,
    segDistKm,
    toleranceM: 70,
    sinceDate: getPeriodSinceIso(telRankingFilters.period),
    sex: telRankingFilters.sex || null,
    ageMin: ageBounds.min,
    ageMax: ageBounds.max,
    sortBy: telRankingFilters.sortBy,
    userId: myUid
  });

  if (reqId !== telRankingReqSeq) return;

  if (!rows || rows.length === 0) {
    renderShell(`<div style="color:#64748b; font-size:0.76rem; padding:6px 0;">Nenhuma passagem indexada encontrada neste trecho. Clique em <strong style="color:#38bdf8;">Indexar Histórico</strong> para incluir seus pedais antigos com GPS.</div>`);
    return;
  }

  const rowsHtml = rows.map((r, idx) => {
    const pos = Number(r.rank_pos) || (idx + 1);
    const isMe = Boolean(myUid && String(r.user_id) === myUid);
    const isExtraRow = pos > 10;
    return renderRankingRowHtml(r, pos, isMe, isExtraRow);
  }).join('');

  renderShell(`
    <div style="overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse; font-size:0.76rem; text-align:left;">
        <thead>
          <tr style="color:#64748b; font-size:0.65rem; border-bottom:1px solid rgba(255,255,255,0.08);">
            <th style="padding:5px 8px;">#</th>
            <th style="padding:5px 8px;">CICLISTA</th>
            <th style="padding:5px 8px;">DATA</th>
            <th style="padding:5px 8px;">TEMPO</th>
            <th style="padding:5px 8px;">VEL. MÉD</th>
            <th style="padding:5px 8px;">POTÊNCIA</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `);
};

window.initTelemetriaTab = function() {
  loadSavedTelemetryLayers();
  renderTelemetryLayerButtons();
  ensureTelStepButtons();

  if (typeof dbActivities === 'undefined' || dbActivities.length === 0) return;

  const slider = document.getElementById('telRideSlider');
  if (slider) {
    slider.min = 0;
    slider.max = Math.max(0, dbActivities.length - 1);
    if (currentTelRideIndex < 0 || currentTelRideIndex >= dbActivities.length) {
      currentTelRideIndex = dbActivities.length - 1;
    }
    slider.value = currentTelRideIndex;
  }

  renderTelemetriaChart();
};

window.onTelSliderInput = function(val) {
  currentTelRideIndex = parseInt(val, 10) || 0;
  clearTelSelection();
  resetTelZoomState();
  renderTelemetryLayerButtons();
  telHoverIdx = null;
  hideTelemetryTooltip();
  renderTelemetriaChart();
};

window.renderTelemetriaChart = async function() {
  ensureTelStepButtons();
  const canvas = document.getElementById('telemetriaCanvas');
  if (!canvas) return;
  attachTelemetryCanvasInteractions(canvas);

  if (typeof dbActivities === 'undefined' || dbActivities.length === 0) return;

  if (currentTelRideIndex < 0 || currentTelRideIndex >= dbActivities.length) {
    currentTelRideIndex = dbActivities.length - 1;
  }

  updateTelStepButtonsState();

  const act = dbActivities[currentTelRideIndex];

  if (!act.telemetry15s && typeof window.loadTelemetryForActivityOnDemand === 'function') {
    await window.loadTelemetryForActivityOnDemand(act);
  }

  const stream = getSanitizedStream(act);
  const isIndoor = stream.length > 0 && stream[0].indoor;
  const stepSecs = getStreamStepSecs(stream);

  const labelEl = document.getElementById('telSliderLabel');
  if (labelEl) {
    const distTxt = (act.metrics && act.metrics.distKm) ? `${act.metrics.distKm} km` : '';
    const modeTag = isIndoor ? ' [ROLO INDOOR]' : ' [ESTRADA]';
    labelEl.innerText = `[#${currentTelRideIndex + 1}/${dbActivities.length}] ${act.date} — ${act.name} (${distTxt})${modeTag}`;
  }

  telRenderMeta = { act, stream, isIndoor, stepSecs };
  drawTelemetryFrame();
};

function drawTelemetryFrame() {
  if (!telRenderMeta) return;
  const { act, stream, isIndoor, stepSecs } = telRenderMeta;

  const canvas = document.getElementById('telemetriaCanvas');
  if (!canvas) return;

  updateTelemetryAuditAndNeonCards(act, stream, isIndoor, stepSecs);

  const ctx = canvas.getContext('2d');
  const containerW = canvas.parentElement ? (canvas.parentElement.clientWidth - 24) : 860;
  const w = Math.max(320, containerW), h = 420;
  const padL = 56, padR = 64, padT = 28, padB = 50;
  canvas.width = w;
  canvas.height = h;
  ctx.clearRect(0, 0, w, h);

  if (!stream || stream.length < 2) {
    ctx.fillStyle = '#64748b';
    ctx.font = '13px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Telemetria detalhada não disponível para esta atividade.', w / 2, h / 2);
    if (typeof window.updateTelemetryMap === 'function') window.updateTelemetryMap();
    return;
  }

  const drawW = w - padL - padR;
  const drawH = h - padT - padB;

  const maxKm = Math.max(0.5, stream[stream.length - 1].km || parseFloat(act.metrics?.distKm) || 10);
  const viewStartKm = (telZoom.startKm !== null && telZoom.startKm >= 0 && telZoom.startKm < maxKm) ? telZoom.startKm : 0;
  const viewEndKm = (telZoom.endKm !== null && telZoom.endKm > viewStartKm && telZoom.endKm <= maxKm) ? telZoom.endKm : maxKm;
  const viewSpanKm = Math.max(0.05, viewEndKm - viewStartKm);

  const getX = (km, idx) => {
    const xKm = (km !== undefined && km > 0) ? km : (idx / Math.max(1, stream.length - 1)) * maxKm;
    return padL + ((xKm - viewStartKm) / viewSpanKm) * drawW;
  };

  const xPositions = stream.map((pt, idx) => getX(pt.km, idx));
  telRenderMeta.padL = padL;
  telRenderMeta.padR = padR;
  telRenderMeta.padT = padT;
  telRenderMeta.padB = padB;
  telRenderMeta.drawW = drawW;
  telRenderMeta.drawH = drawH;
  telRenderMeta.maxKm = maxKm;
  telRenderMeta.viewStartKm = viewStartKm;
  telRenderMeta.viewEndKm = viewEndKm;
  telRenderMeta.xPositions = xPositions;

  let maxPwr = 300;
  let minAlt = Infinity, maxAlt = -Infinity;
  let validAltPts = 0;

  stream.forEach(p => {
    if (p.pReal > maxPwr) maxPwr = p.pReal;
    if (p.pEst > maxPwr) maxPwr = p.pEst;
    if (p.alt !== null && p.alt !== undefined && !isNaN(p.alt)) {
      if (p.alt < minAlt) minAlt = p.alt;
      if (p.alt > maxAlt) maxAlt = p.alt;
      validAltPts++;
    }
  });

  maxPwr = Math.min(750, Math.ceil((maxPwr * 1.12) / 50) * 50);
  if (!isFinite(minAlt)) { minAlt = 0; maxAlt = 100; }
  const altDiff = Math.max(12, maxAlt - minAlt);

  const getYPwr = (pwr) => padT + drawH - (Math.max(0, Math.min(maxPwr, pwr)) / maxPwr) * drawH;
  const getYHr = (hr) => padT + drawH - ((Math.max(80, Math.min(205, hr)) - 80) / (205 - 80)) * drawH;
  const getYCad = (cad) => padT + drawH - (Math.max(0, Math.min(130, cad)) / 130) * drawH;
  const getYAlt = (alt) => padT + drawH - ((alt - minAlt) / altDiff) * (drawH * 0.62);
  const getYSpd = (spd) => padT + drawH - (Math.max(0, Math.min(60, spd)) / 60) * drawH;
  const getYWind = (wnd) => (padT + drawH * 0.5) - (Math.max(-30, Math.min(30, wnd)) / 60) * drawH;

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.lineWidth = 1;
  ctx.font = '10px "JetBrains Mono", monospace';

  for (let i = 0; i <= 5; i++) {
    const frac = i / 5;
    const y = padT + drawH - frac * drawH;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();

    const wVal = Math.round(frac * maxPwr);
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(`${wVal}W`, padL - 7, y + 3);

    ctx.textAlign = 'left';
    if (telActiveLayers.hr) {
      const hrVal = Math.round(80 + frac * (205 - 80));
      ctx.fillStyle = '#ef4444';
      ctx.fillText(`${hrVal}bpm`, w - padR + 7, y + 3);
    } else if (telActiveLayers.cad) {
      const cadVal = Math.round(frac * 130);
      ctx.fillStyle = '#06b6d4';
      ctx.fillText(`${cadVal}rpm`, w - padR + 7, y + 3);
    } else if (telActiveLayers.spd) {
      const spdVal = Math.round(frac * 60);
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(`${spdVal}km/h`, w - padR + 7, y + 3);
    } else if (telActiveLayers.wind) {
      const wndVal = Math.round(-30 + frac * 60);
      ctx.fillStyle = '#a855f7';
      ctx.fillText(`${wndVal > 0 ? '+' : ''}${wndVal}km/h`, w - padR + 7, y + 3);
    }
  }

  const kmStep = viewSpanKm <= 1 ? 0.2 : (viewSpanKm <= 3 ? 0.5 : (viewSpanKm <= 8 ? 1 : (viewSpanKm <= 15 ? 2 : (viewSpanKm <= 40 ? 5 : (viewSpanKm <= 90 ? 10 : 20)))));
  const firstTickKm = Math.ceil(viewStartKm / kmStep) * kmStep;
  ctx.textAlign = 'center';
  for (let k = firstTickKm; k <= viewEndKm + 0.0001; k += kmStep) {
    const x = padL + ((k - viewStartKm) / viewSpanKm) * drawW;
    if (x < padL - 1 || x > padL + drawW + 1) continue;
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + drawH);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px "JetBrains Mono", monospace';
    const kmLabel = kmStep < 1 ? k.toFixed(1) : Math.round(k);
    ctx.fillText(`${kmLabel} km`, x, padT + drawH + 16);

    const nearIdx = findNearestStreamIdx(x);
    const pt = stream[nearIdx];
    const elapsedSecs = (pt && pt.sec !== undefined) ? pt.sec : nearIdx * stepSecs;
    ctx.fillStyle = '#64748b';
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillText(formatAxisTime(elapsedSecs), x, padT + drawH + 30);
  }

  // Área recortada do gráfico para suportar zoom limpo
  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT, drawW, drawH);
  ctx.clip();

  if (telActiveLayers.alt && !isIndoor && validAltPts > 3 && (maxAlt - minAlt) >= 4) {
    ctx.save();
    const grad = ctx.createLinearGradient(0, padT + drawH * 0.35, 0, padT + drawH);
    grad.addColorStop(0, 'rgba(148, 163, 184, 0.35)');
    grad.addColorStop(1, 'rgba(10, 14, 23, 0.04)');

    ctx.beginPath();
    ctx.moveTo(xPositions[0], padT + drawH);
    stream.forEach((pt, idx) => {
      const a = (pt.alt !== null && pt.alt !== undefined) ? pt.alt : minAlt;
      ctx.lineTo(xPositions[idx], getYAlt(a));
    });
    ctx.lineTo(xPositions[stream.length - 1], padT + drawH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    stream.forEach((pt, idx) => {
      const a = (pt.alt !== null && pt.alt !== undefined) ? pt.alt : minAlt;
      const x = xPositions[idx], y = getYAlt(a);
      if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.65)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`ALT: ${Math.round(minAlt)}m -> ${Math.round(maxAlt)}m (+${Math.round(maxAlt - minAlt)}m)`, padL + 8, padT + 14);
    ctx.restore();
  }

  const drawMetricCurve = (getterY, color, lineWidth = 1.8, dashed = false) => {
    ctx.save();
    ctx.beginPath();
    if (dashed) ctx.setLineDash([4, 3]);
    let started = false;
    stream.forEach((pt, idx) => {
      const val = getterY(pt);
      if (val === null || isNaN(val)) return;
      const x = xPositions[idx];
      if (!started) { ctx.moveTo(x, val); started = true; }
      else ctx.lineTo(x, val);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.shadowColor = color;
    ctx.shadowBlur = 6;
    ctx.stroke();
    ctx.restore();
  };

  if (telActiveLayers.wind && !isIndoor) {
    const yZeroWind = padT + drawH * 0.5;
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([2, 4]);
    ctx.moveTo(padL, yZeroWind);
    ctx.lineTo(w - padR, yZeroWind);
    ctx.strokeStyle = 'rgba(168, 85, 247, 0.35)';
    ctx.stroke();
    ctx.fillStyle = '#a855f7';
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText('VENTO 0 km/h (+CONTRA / -FAVOR)', w - padR - 6, yZeroWind - 4);
    ctx.restore();

    drawMetricCurve(pt => pt.wind !== null ? getYWind(pt.wind) : null, '#a855f7', 1.6, true);
  }

  if (telActiveLayers.spd) {
    drawMetricCurve(pt => pt.spd !== null ? getYSpd(pt.spd) : null, '#38bdf8', 1.6, false);
  }

  if (telActiveLayers.cad) {
    drawMetricCurve(pt => pt.cad > 15 ? getYCad(pt.cad) : null, '#06b6d4', 1.7, false);
  }

  if (telActiveLayers.hr) {
    drawMetricCurve(pt => pt.hr > 40 ? getYHr(pt.hr) : null, '#ef4444', 1.6, false);
  }

  if (telActiveLayers.pReal && act.realMetrics && act.realMetrics.avgPwr > 15) {
    drawMetricCurve(pt => getYPwr(pt.pReal || 0), '#10b981', 2.0, false);
  }

  if (telActiveLayers.pEst) {
    drawMetricCurve(pt => getYPwr(pt.pEst || 0), '#eab308', 2.0, false);
  }

  // Sobreposição visual do trecho selecionado
  if (telSelection.startIdx !== null && telSelection.endIdx !== null && telSelection.endIdx > telSelection.startIdx) {
    const x1 = xPositions[telSelection.startIdx];
    const x2 = xPositions[telSelection.endIdx];
    const selW = Math.max(2, x2 - x1);

    ctx.save();
    ctx.fillStyle = 'rgba(16, 185, 129, 0.14)';
    ctx.fillRect(x1, padT, selW, drawH);

    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x1, padT); ctx.lineTo(x1, padT + drawH);
    ctx.moveTo(x2, padT); ctx.lineTo(x2, padT + drawH);
    ctx.stroke();

    ctx.fillStyle = '#34d399';
    const midY = padT + drawH / 2;
    ctx.fillRect(x1 - 3, midY - 14, 6, 28);
    ctx.fillRect(x2 - 3, midY - 14, 6, 28);

    const pStart = stream[telSelection.startIdx];
    const pEnd = stream[telSelection.endIdx];
    const segSecs = (pStart.sec !== undefined && pEnd.sec !== undefined && pEnd.sec > pStart.sec)
      ? (pEnd.sec - pStart.sec)
      : (telSelection.endIdx - telSelection.startIdx) * stepSecs;

    const km1 = (pStart.km || 0).toFixed(1);
    const km2 = (pEnd.km || 0).toFixed(1);
    const tag = `${km1}–${km2} km (${formatDurationShort(segSecs)})`;
    ctx.font = 'bold 10px "JetBrains Mono", monospace';
    const tw = ctx.measureText(tag).width + 12;
    const tx = Math.max(padL + 2, Math.min(w - padR - tw - 2, x1 + selW / 2 - tw / 2));
    ctx.fillStyle = 'rgba(10, 14, 23, 0.92)';
    ctx.fillRect(tx, padT + 4, tw, 18);
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.6)';
    ctx.lineWidth = 1;
    ctx.strokeRect(tx, padT + 4, tw, 18);
    ctx.fillStyle = '#34d399';
    ctx.textAlign = 'center';
    ctx.fillText(tag, tx + tw / 2, padT + 16);
    ctx.restore();
  }

  // Linha guia vertical do cursor (tooltip pontual)
  if (telHoverIdx !== null && telHoverIdx >= 0 && telHoverIdx < xPositions.length) {
    const hx = xPositions[telHoverIdx];
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([3, 3]);
    ctx.moveTo(hx, padT);
    ctx.lineTo(hx, padT + drawH);
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore(); // Fim do clip da área do gráfico

  // Atualiza o mapa Leaflet apenas quando muda a atividade ou a seleção
  if (typeof window.updateTelemetryMap === 'function') window.updateTelemetryMap();
}

function updateTelemetryAuditAndNeonCards(act, stream, isIndoor, stepSecs = 15) {
  const auditBox = document.getElementById('telAuditCard');
  const kpiCol = document.getElementById('telNeonSidebarCards');
  const gridEl = kpiCol ? kpiCol.closest('.telemetry-cockpit-grid') : null;

  const hasSelection = Array.isArray(stream) &&
    telSelection.startIdx !== null &&
    telSelection.endIdx !== null &&
    telSelection.endIdx > telSelection.startIdx &&
    telSelection.endIdx < stream.length;

  const slice = hasSelection
    ? stream.slice(telSelection.startIdx, telSelection.endIdx + 1)
    : (Array.isArray(stream) ? stream : []);

  const rm = act.realMetrics;
  const em = act.estMetrics || act.metrics;
  const m = rm || em || act.metrics || {};
  const hasReal = rm && rm.avgPwr > 15;

  let sumReal = 0, sumEst = 0, cntPwr = 0, sumPwr4 = 0, sumAbsErr = 0;
  let sumHr = 0, cntHr = 0, maxHrSeg = 0;
  let sumSpd = 0, cntSpd = 0, sumWind = 0, cntWind = 0;
  let sumCad = 0, cntCad = 0;
  let climbDiffSum = 0, climbCnt = 0, flatDiffSum = 0, flatCnt = 0;
  let altGain = 0, minAltSeg = Infinity, maxAltSeg = -Infinity;

  slice.forEach((pt, idx) => {
    if (pt.pReal > 20 || pt.pEst > 20) {
      sumReal += (pt.pReal || 0);
      sumEst += (pt.pEst || 0);
      const pRef = hasReal ? (pt.pReal || 0) : (pt.pEst || 0);
      sumPwr4 += Math.pow(pRef, 4);
      cntPwr++;
      sumAbsErr += Math.abs((pt.pEst || 0) - (pt.pReal || 0));
      if (pt.grade >= 2.5) { climbDiffSum += ((pt.pEst || 0) - (pt.pReal || 0)); climbCnt++; }
      else if (Math.abs(pt.grade) <= 1.5) { flatDiffSum += ((pt.pEst || 0) - (pt.pReal || 0)); flatCnt++; }
    }
    if (pt.hr > 40) {
      sumHr += pt.hr;
      cntHr++;
      if (pt.hr > maxHrSeg) maxHrSeg = pt.hr;
    }
    if (pt.spd !== null && pt.spd !== undefined && pt.spd > 0) { sumSpd += pt.spd; cntSpd++; }
    if (!isIndoor && pt.wind !== null && pt.wind !== undefined) { sumWind += pt.wind; cntWind++; }
    if (pt.cad > 20) { sumCad += pt.cad; cntCad++; }
    if (pt.alt !== null && pt.alt !== undefined) {
      if (pt.alt < minAltSeg) minAltSeg = pt.alt;
      if (pt.alt > maxAltSeg) maxAltSeg = pt.alt;
      if (idx > 0 && slice[idx - 1].alt !== null && slice[idx - 1].alt !== undefined) {
        const diff = pt.alt - slice[idx - 1].alt;
        if (diff > 0) altGain += diff;
      }
    }
  });

  const realAvg = hasSelection
    ? (cntPwr > 0 ? Math.round(sumReal / cntPwr) : 0)
    : (hasReal ? rm.avgPwr : 0);
  const estAvg = cntPwr > 0 ? Math.round(sumEst / cntPwr) : (em?.avgPwr || 0);
  const displayPwr = hasReal ? realAvg : estAvg;
  const displayNp = hasSelection
    ? (cntPwr > 0 ? Math.round(Math.pow(sumPwr4 / cntPwr, 0.25)) : displayPwr)
    : (hasReal ? (rm.np || realAvg) : (em?.np || estAvg));
  const displayVi = hasSelection
    ? (displayPwr > 0 ? (displayNp / displayPwr).toFixed(2) : '--')
    : (m.vi ? m.vi.toFixed(2) : '--');
  const displayHr = hasSelection
    ? (cntHr > 0 ? Math.round(sumHr / cntHr) : 0)
    : (m.avgHr || 0);
  const displayDrift = (!hasSelection && m.drift !== null && m.drift !== undefined)
    ? `${m.drift.toFixed(1)}%`
    : 'N/A';
  const displaySpd = hasSelection
    ? (cntSpd > 0 ? (sumSpd / cntSpd).toFixed(1) : '0.0')
    : (m.avgSpeed || '0.0');
  const displayCad = cntCad > 0 ? Math.round(sumCad / cntCad) : (hasSelection ? 0 : (m.avgCad || 0));
  const avgWind = cntWind > 0 ? (sumWind / cntWind).toFixed(1) : '0.0';

  const segDist = hasSelection
    ? Math.max(0, (slice[slice.length - 1].km || 0) - (slice[0].km || 0)).toFixed(2)
    : (m.distKm || '0.00');
  const segSecs = hasSelection
    ? ((slice[0].sec !== undefined && slice[slice.length - 1].sec !== undefined && slice[slice.length - 1].sec > slice[0].sec)
      ? (slice[slice.length - 1].sec - slice[0].sec)
      : (telSelection.endIdx - telSelection.startIdx) * stepSecs)
    : (m.movingSecs || m.totalSecs || (stream.length > 0 && stream[stream.length - 1].sec ? stream[stream.length - 1].sec : stream.length * stepSecs));

  if (kpiCol) {
    const cards = [];

    if (hasSelection) {
      cards.push(`
        <div class="neon-kpi-card" style="border-left-color:#34d399; background:rgba(16,185,129,0.08);">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="neon-kpi-label" style="color:#34d399;">TRECHO SELECIONADO</span>
            <button onclick="clearTelemetrySelection()" style="background:transparent; border:none; color:#94a3b8; font-size:0.7rem; cursor:pointer; font-weight:700;" title="Limpar seleção">✕</button>
          </div>
          <div class="neon-kpi-sub" style="color:#e2e8f0; font-weight:700; margin-top:2px;">${segDist} km &bull; ${formatDurationShort(segSecs)}</div>
        </div>
      `);
    }

    cards.push(`
      <div class="neon-kpi-card green">
        <div class="neon-kpi-label">${hasReal ? 'POTÊNCIA MÉD / NP' : 'POTÊNCIA SIMULADA'}</div>
        <div class="neon-kpi-main neon-green">${displayPwr} <span>W</span> <span style="font-size:0.85rem; color:#38bdf8; font-weight:600;">/ ${displayNp}W</span></div>
        <div class="neon-kpi-sub">${hasReal && estAvg > 0 ? `Simulada: ${estAvg}W` : 'Estimativa aerodinâmica'}</div>
      </div>
    `);

    cards.push(`
      <div class="neon-kpi-card yellow">
        <div class="neon-kpi-label">VARIABILIDADE (VI)</div>
        <div class="neon-kpi-main neon-yellow">${displayVi}</div>
        <div class="neon-kpi-sub">Cardiac Drift: <strong style="color:#34d399;">${displayDrift}</strong></div>
      </div>
    `);

    cards.push(`
      <div class="neon-kpi-card red">
        <div class="neon-kpi-label">FREQ. CARDÍACA</div>
        <div class="neon-kpi-main neon-red">${displayHr > 0 ? displayHr : '--'} <span>bpm</span></div>
        <div class="neon-kpi-sub">${maxHrSeg > 0 ? `Máx: ${maxHrSeg} bpm` : 'Sem sensor de FC'}</div>
      </div>
    `);

    cards.push(`
      <div class="neon-kpi-card cyan">
        <div class="neon-kpi-label">DISTÂNCIA / VELOCIDADE</div>
        <div class="neon-kpi-main neon-cyan">${segDist} <span>km</span></div>
        <div class="neon-kpi-sub">${displaySpd} km/h${!isIndoor ? ` &bull; Vento ${avgWind > 0 ? '+' : ''}${avgWind} km/h` : ''}</div>
      </div>
    `);

    cards.push(`
      <div class="neon-kpi-card" style="border-left-color:#a855f7;">
        <div class="neon-kpi-label">TEMPO / CADÊNCIA</div>
        <div class="neon-kpi-main" style="color:#e2e8f0; font-size:1.15rem;">${formatDurationShort(segSecs)}</div>
        <div class="neon-kpi-sub">${displayCad > 0 ? `${displayCad} rpm` : 'Sem sensor de cadência'}</div>
      </div>
    `);

    if (!isIndoor && isFinite(minAltSeg)) {
      cards.push(`
        <div class="neon-kpi-card" style="border-left-color:#94a3b8;">
          <div class="neon-kpi-label">ALTIMETRIA</div>
          <div class="neon-kpi-main" style="color:#e2e8f0;">+${Math.round(altGain)} <span>m</span></div>
          <div class="neon-kpi-sub">${Math.round(minAltSeg)}m &rarr; ${Math.round(maxAltSeg)}m</div>
        </div>
      `);
    }

    kpiCol.innerHTML = cards.join('');
    if (gridEl) {
      gridEl.classList.toggle('no-sidebar', cards.length === 0);
    }
  }

  if (!auditBox) return;

  if (isIndoor) {
    auditBox.innerHTML = `<span style="color:#34d399; font-weight:600;">&#127968; ROLO INDOOR DETECTADO:</span> Altimetria e vento desativados automaticamente (GPS estacionário).`;
    return;
  }

  if (!hasReal) {
    auditBox.innerHTML = `<span style="color:#eab308; font-weight:600;">&#128225; RECONSTRUÇÃO FÍSICA (ERA5):</span> Atividade sem sensor de potência real. Curva estimada pelo motor aerodinâmico.`;
    return;
  }

  const diffW = estAvg - realAvg;
  const diffPct = realAvg > 0 ? ((diffW / realAvg) * 100).toFixed(1) : '0.0';
  const mae = cntPwr > 0 ? Math.round(sumAbsErr / cntPwr) : Math.abs(diffW);
  const climbBias = climbCnt > 0 ? `${climbDiffSum >= 0 ? '+' : ''}${Math.round(climbDiffSum / climbCnt)}W` : 's/ rampa';
  const flatBias = flatCnt > 0 ? `${flatDiffSum >= 0 ? '+' : ''}${Math.round(flatDiffSum / flatCnt)}W` : `${diffW >= 0 ? '+' : ''}${diffW}W`;
  const biasColor = Math.abs(diffW) <= 12 ? '#10b981' : (Math.abs(diffW) <= 25 ? '#eab308' : '#ef4444');
  const scopeLabel = hasSelection ? '<strong style="color:#34d399;">[TRECHO]</strong> ' : '';

  auditBox.innerHTML = `
    <span class="mono">
      ${scopeLabel}<strong>BIAS:</strong> <span style="color:${biasColor}; font-weight:700;">${diffW >= 0 ? '+' : ''}${diffW}W (${diffW >= 0 ? '+' : ''}${diffPct}%)</span> &bull;
      <strong>MAE (${stepSecs}s):</strong> &plusmn;${mae}W &bull;
      <strong>SUBIDAS:</strong> ${climbBias} &bull;
      <strong>PLANOS:</strong> ${flatBias}
    </span>
  `;
}
