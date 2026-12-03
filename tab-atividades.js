// Módulo da Aba "Histórico" (Cards com Miniatura SVG da Rota, Acesso Direto à Telemetria e Paginação Rápida)

let tableVisibleLimit = 60;

window.getActivityUniqueKey = function(act) {
  if (!act) return '';
  if (act.garminId) return `garmin_${act.garminId}`;
  if (act.file) return String(act.file);
  const t = act.dateObj instanceof Date && !isNaN(act.dateObj.getTime()) ? act.dateObj.getTime() : 0;
  return `${act.date}_${act.name}_${t}`;
};

function formatHistoryDuration(totalSecs) {
  const s = Math.max(0, Math.round(totalSecs || 0));
  if (s === 0) return '--';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

function extractMiniRouteFromStream(stream, maxPoints = 36) {
  if (!Array.isArray(stream) || stream.length < 2) return null;
  if (stream[0]?.indoor) return [];

  const valid = [];
  for (let i = 0; i < stream.length; i++) {
    const p = stream[i];
    const lat = p.lat ?? p.latitude;
    const lng = p.lng ?? p.lon ?? p.longitude;
    if (typeof lat === 'number' && typeof lng === 'number' && !isNaN(lat) && !isNaN(lng) && (Math.abs(lat) > 0.01 || Math.abs(lng) > 0.01)) {
      valid.push([lat, lng]);
    }
  }
  if (valid.length < 2) return null;
  if (valid.length <= maxPoints) return valid;

  const sampled = [];
  const step = (valid.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    sampled.push(valid[Math.round(i * step)]);
  }
  return sampled;
}

function buildMiniRouteSvg(coords, isIndoor = false, strokeColor = '#38bdf8') {
  if (isIndoor) {
    return `<div class="history-thumb-placeholder"><span>INDOOR</span></div>`;
  }
  if (!Array.isArray(coords) || coords.length < 2) {
    return `<div class="history-thumb-placeholder"><span>SEM GPS</span></div>`;
  }

  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  coords.forEach(([lat, lng]) => {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  });

  const w = 84, h = 58, pad = 7;
  const midLatRad = ((minLat + maxLat) / 2) * (Math.PI / 180);
  const cosLat = Math.max(0.2, Math.cos(midLatRad));

  const spanLng = Math.max(1e-5, (maxLng - minLng) * cosLat);
  const spanLat = Math.max(1e-5, maxLat - minLat);
  const scale = Math.min((w - pad * 2) / spanLng, (h - pad * 2) / spanLat);

  const offsetX = (w - spanLng * scale) / 2;
  const offsetY = (h - spanLat * scale) / 2;

  const pts = coords.map(([lat, lng]) => {
    const x = offsetX + ((lng - minLng) * cosLat) * scale;
    const y = h - offsetY - (lat - minLat) * scale;
    return [x.toFixed(1), y.toFixed(1)];
  });

  const polyStr = pts.map(p => `${p[0]},${p[1]}`).join(' ');
  const start = pts[0];
  const end = pts[pts.length - 1];

  return `
    <svg viewBox="0 0 ${w} ${h}" class="history-route-svg" aria-hidden="true">
      <polyline points="${polyStr}" fill="none" stroke="${strokeColor}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />
      <circle cx="${start[0]}" cy="${start[1]}" r="2.6" fill="#10b981" />
      <circle cx="${end[0]}" cy="${end[1]}" r="2.6" fill="#ef4444" />
    </svg>
  `;
}

async function hydrateVisibleMiniRoutesFromLocalDB(visibleActs) {
  if (typeof initDB !== 'function' || typeof currentUserId === 'undefined' || !currentUserId) return;
  const pending = visibleActs.filter(a => !Array.isArray(a.miniRoute) && !a.estMetrics?.isIndoorTrainer);
  if (pending.length === 0) return;

  try {
    const db = await initDB();
    if (!db.objectStoreNames.contains('telemetryStore')) return;
    const tx = db.transaction('telemetryStore', 'readonly');
    const store = tx.objectStore('telemetryStore');

    pending.forEach(act => {
      const uKey = window.getActivityUniqueKey(act);
      const req = store.get(`${currentUserId}_${uKey}`);
      req.onsuccess = () => {
        const stream = req.result && Array.isArray(req.result.stream) ? req.result.stream : null;
        if (!stream || stream.length < 2) return;

        const isIndoor = Boolean(stream[0]?.indoor);
        const coords = extractMiniRouteFromStream(stream);
        if (isIndoor) {
          act.miniRoute = [];
        } else if (coords && coords.length >= 2) {
          act.miniRoute = coords;
        } else {
          return;
        }

        const safeAttr = uKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const thumbEl = document.querySelector(`.history-thumb[data-ukey="${safeAttr}"]`);
        if (thumbEl) {
          const isStruct = act.metrics && act.metrics.avgPwr > 0 && act.metrics.vi > 0 && act.metrics.vi <= 1.10;
          thumbEl.innerHTML = buildMiniRouteSvg(act.miniRoute, isIndoor, isStruct ? '#34d399' : '#38bdf8');
        }
      };
    });
  } catch (e) {}
}

function ensureHistoryCardsContainer() {
  const tableTab = document.getElementById('tableTab');
  if (!tableTab) return null;

  const oldWrapper = tableTab.querySelector('.table-wrapper');
  if (oldWrapper) oldWrapper.style.display = 'none';

  let listEl = document.getElementById('historyCardsList');
  if (!listEl) {
    listEl = document.createElement('div');
    listEl.id = 'historyCardsList';
    listEl.className = 'history-cards-list';
    const pagBox = document.getElementById('tablePaginationBox');
    if (pagBox && pagBox.parentNode === tableTab) {
      tableTab.insertBefore(listEl, pagBox);
    } else {
      tableTab.appendChild(listEl);
    }
  }
  return listEl;
}

window.renderSummaryTable = function() {
  const summaryArea = document.getElementById('summaryArea');
  const pagBox = document.getElementById('tablePaginationBox');
  const listEl = ensureHistoryCardsContainer();
  if (!listEl || !summaryArea) return;

  summaryArea.style.display = 'block';
  listEl.innerHTML = '';

  if (typeof dbActivities === 'undefined' || dbActivities.length === 0) {
    listEl.innerHTML = '<div class="history-empty">Nenhuma pedalada encontrada.</div>';
    if (pagBox) pagBox.innerHTML = '';
    return;
  }

  const sorted = [...dbActivities].sort((a, b) => (b.dateObj || 0) - (a.dateObj || 0));
  const slice = sorted.slice(0, tableVisibleLimit);

  const fragment = document.createDocumentFragment();

  slice.forEach((act) => {
    const m = act.metrics || {};
    const uKey = window.getActivityUniqueKey(act);
    const safeKey = uKey.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

    const isGarmin = act.source === 'garmin' || String(act.file || '').startsWith('garmin_') || Boolean(act.garminId);
    const garminBadge = isGarmin ? `<span class="history-badge garmin">GARMIN</span>` : '';

    const isEst = Boolean(m.isEstimated);
    const estBadge = (isEst && m.avgPwr > 0)
      ? `<span class="history-est-tag" title="Potência reconstruída pelo Motor Físico">~est</span>`
      : '';

    const pwrHtml = (m.avgPwr && m.avgPwr > 0)
      ? `${m.avgPwr} W <span class="history-np">/ ${m.np || m.avgPwr} W</span>${estBadge}`
      : `<span class="history-muted">--</span>`;

    const hrHtml = (m.avgHr && m.avgHr > 0)
      ? `${m.avgHr} <small>bpm</small>`
      : `<span class="history-muted">--</span>`;

    const durSecs = m.movingSecs || m.totalSecs || 0;
    const isStruct = m.avgPwr > 0 && m.vi > 0 && m.vi <= 1.10;

    let profileBadge = '';
    if (m.avgPwr > 0 && m.vi > 0) {
      profileBadge = isStruct
        ? `<span class="history-badge structured">Estruturado</span>`
        : `<span class="history-badge free">Livre</span>`;
    }

    const isIndoor = Boolean(act.estMetrics?.isIndoorTrainer) || (Array.isArray(act.telemetry15s) && act.telemetry15s[0]?.indoor);
    if (!Array.isArray(act.miniRoute) && Array.isArray(act.telemetry15s) && act.telemetry15s.length > 1) {
      const extracted = extractMiniRouteFromStream(act.telemetry15s);
      if (extracted) act.miniRoute = extracted;
    }

    const thumbHtml = buildMiniRouteSvg(act.miniRoute, isIndoor, isStruct ? '#34d399' : '#38bdf8');

    const card = document.createElement('div');
    card.className = `history-card${isStruct ? ' is-structured' : ''}`;
    card.onclick = () => window.openActivityFromHistory(uKey);

    card.innerHTML = `
      <div class="history-thumb" data-ukey="${uKey.replace(/"/g, '&quot;')}">
        ${thumbHtml}
      </div>

      <div class="history-info">
        <div class="history-date mono">${act.date || '--'}</div>
        <div class="history-title-row">
          <span class="history-name">${act.name || 'Pedalada'}</span>
          ${garminBadge}
          ${profileBadge}
        </div>
      </div>

      <div class="history-metrics">
        <div class="history-metric">
          <span class="history-metric-label">DISTÂNCIA</span>
          <span class="history-metric-val mono">${m.distKm || '0.00'} <small>km</small></span>
        </div>
        <div class="history-metric">
          <span class="history-metric-label">TEMPO</span>
          <span class="history-metric-val mono">${formatHistoryDuration(durSecs)}</span>
        </div>
        <div class="history-metric">
          <span class="history-metric-label">POTÊNCIA (MÉD/NP)</span>
          <span class="history-metric-val mono">${pwrHtml}</span>
        </div>
        <div class="history-metric">
          <span class="history-metric-label">FC MÉDIA</span>
          <span class="history-metric-val mono history-hr">${hrHtml}</span>
        </div>
      </div>

      <div class="history-actions">
        <button type="button" class="btn-telemetry" onclick="event.stopPropagation(); openActivityFromHistory('${safeKey}')">Telemetria</button>
        <button type="button" class="btn-delete-icon" title="Excluir atividade" onclick="event.stopPropagation(); deleteActivityByKey('${safeKey}')">&#128465;</button>
      </div>
    `;

    fragment.appendChild(card);
  });

  listEl.appendChild(fragment);

  // Carrega miniaturas SVG das atividades visíveis usando apenas o cache local (zero Egress)
  hydrateVisibleMiniRoutesFromLocalDB(slice);

  if (pagBox) {
    if (sorted.length > tableVisibleLimit) {
      pagBox.innerHTML = `
        <span style="font-size: 0.78rem; color: #94a3b8;">Exibindo ${slice.length} de ${sorted.length} pedaladas</span>
        <div>
          <button type="button" class="btn-cockpit outline" onclick="loadMoreTableRows(100)">+ Mostrar mais 100</button>
          <button type="button" class="btn-cockpit ghost" style="margin-left: 6px;" onclick="loadMoreTableRows(99999)">Mostrar Todas</button>
        </div>
      `;
    } else {
      pagBox.innerHTML = `<span style="font-size: 0.76rem; color: #64748b;">Total de ${sorted.length} pedaladas exibidas</span>`;
    }
  }
};

window.loadMoreTableRows = function(increment) {
  tableVisibleLimit += increment;
  window.renderSummaryTable();
};

window.openActivityFromHistory = function(uKey) {
  if (typeof window.openActivityInTelemetry === 'function') {
    window.openActivityInTelemetry(uKey);
  }
};

// Compatibilidade com chamadas legadas: redireciona diretamente para a aba Telemetria
window.showActivityDetailByKey = function(uKey) {
  window.openActivityFromHistory(uKey);
};

window.showActivityDetail = function(idx) {
  if (typeof window.openActivityInTelemetry === 'function') {
    window.openActivityInTelemetry(idx);
  }
};

window.showSummary = function() {
  const detailArea = document.getElementById('detailArea');
  const summaryArea = document.getElementById('summaryArea');
  if (detailArea) detailArea.style.display = 'none';
  if (summaryArea) summaryArea.style.display = 'block';
};
