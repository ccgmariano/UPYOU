// Módulo de sincronização em nuvem do UpYou via Supabase (PostgreSQL + PostGIS) + Cloudflare R2 (Telemetria)
const SUPABASE_URL = "https://aigyyfjaclbsofqfbzhy.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_K0x2DfxGmWNObCkGODdtDw_MNLd2GKI";
const SUPABASE_ACTIVITIES_TABLE = "upyou_activities";
const SUPABASE_TELEMETRY_BUCKET = "telemetry-streams";
const SUPABASE_PROFILES_TABLE = "upyou_profiles";
const SUPABASE_ROUTE_INDEX_TABLE = "upyou_route_index";

// Cloudflare R2 (Leitura pública zero-egress + Worker para upload/delete)
const R2_PUBLIC_URL = "https://pub-b4543846b9ef4bef8aa055be8b573346.r2.dev";
const R2_WORKER_URL = "https://upyou-r2-upload.cristiano14053.workers.dev";

function getSupabaseHeaders(extra = {}) {
  return {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    "Content-Type": "application/json",
    ...extra
  };
}

function getTelemetryStoragePath(googleId, activityKey) {
  const safeUser = encodeURIComponent(String(googleId || "default"));
  const safeKey = encodeURIComponent(String(activityKey || "unknown")).replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${safeUser}/${safeKey}.json`;
}

function serializeActivityForCloud(act) {
  const { telemetry15s, dateObj, ...rest } = act;
  return {
    ...rest,
    dateIso: dateObj instanceof Date ? dateObj.toISOString() : (act.dateIso || new Date().toISOString())
  };
}

function deserializeActivityFromCloud(row) {
  const payload = row?.payload || {};
  const parsedDate = payload.dateIso
    ? new Date(payload.dateIso)
    : (row?.date_obj ? new Date(row.date_obj) : new Date());

  return {
    ...payload,
    garminId: payload.garminId || (row.source === "garmin" ? row.activity_key : undefined),
    source: payload.source || row.source || "strava",
    hasSavedTelemetry: Boolean(row.has_telemetry || payload.hasSavedTelemetry),
    dateObj: isNaN(parsedDate.getTime()) ? new Date() : parsedDate
  };
}

function buildRouteLineStringZM(stream, maxPoints = 450) {
  if (!Array.isArray(stream) || stream.length < 2) return null;
  if (stream[0]?.indoor) return null;

  const valid = [];
  let prevLat = null, prevLng = null;

  for (let i = 0; i < stream.length; i++) {
    const p = stream[i];
    const lat = p.lat ?? p.latitude;
    const lng = p.lng ?? p.lon ?? p.longitude;
    if (typeof lat !== "number" || typeof lng !== "number" || isNaN(lat) || isNaN(lng)) continue;
    if (Math.abs(lat) <= 0.01 && Math.abs(lng) <= 0.01) continue;

    const rLat = parseFloat(lat.toFixed(5));
    const rLng = parseFloat(lng.toFixed(5));
    if (rLat === prevLat && rLng === prevLng) continue;

    const pwr = Math.max(0, Math.round(p.pReal > 0 ? p.pReal : (p.pEst || 0)));
    const sec = (typeof p.sec === "number" && !isNaN(p.sec)) ? p.sec : i * 5;

    valid.push({ lng: rLng, lat: rLat, pwr, sec });
    prevLat = rLat;
    prevLng = rLng;
  }

  if (valid.length < 2) return null;

  let sampled = valid;
  if (valid.length > maxPoints) {
    sampled = [];
    const step = (valid.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i++) {
      sampled.push(valid[Math.round(i * step)]);
    }
  }

  const coords = sampled.map(pt => `${pt.lng} ${pt.lat} ${pt.pwr} ${pt.sec}`).join(",");
  return `SRID=4326;LINESTRINGZM(${coords})`;
}

function getCurrentUserDemographics() {
  const ageEl = document.getElementById("userAgeInput");
  const rawAge = ageEl ? ageEl.value : localStorage.getItem("upyou_user_age_v1");
  const parsedAge = parseInt(rawAge, 10);
  const age = (parsedAge >= 10 && parsedAge <= 100) ? parsedAge : null;

  const sexEl = document.getElementById("userSexSelect");
  const rawSex = sexEl ? sexEl.value : localStorage.getItem("upyou_user_sex_v1");
  const sex = (rawSex === "M" || rawSex === "F") ? rawSex : null;

  return { age, sex };
}

window.upsertRouteIndexToSupabase = async function(act, stream, actKeyOverride = null) {
  if (!currentUserId || !act || !Array.isArray(stream) || stream.length < 2) return false;
  if (act.estMetrics?.isIndoorTrainer || stream[0]?.indoor) return false;

  const geomEwkt = buildRouteLineStringZM(stream, 450);
  if (!geomEwkt) return false;

  const actKey = actKeyOverride || (typeof window.getActivityUniqueKey === "function"
    ? window.getActivityUniqueKey(act)
    : String(act.garminId || act.file || `${act.date}_${act.name}`));

  const dObj = act.dateObj instanceof Date ? act.dateObj : new Date(act.dateObj || Date.now());
  const { age, sex } = getCurrentUserDemographics();

  const row = {
    activity_key: String(actKey),
    user_id: String(currentUserId),
    user_name: (typeof currentUserName === "string" && currentUserName) ? currentUserName : "Ciclista",
    user_sex: sex,
    user_age: age,
    activity_name: act.name || "Pedalada",
    activity_date: isNaN(dObj.getTime()) ? new Date().toISOString() : dObj.toISOString(),
    has_real_power: Boolean(act.realMetrics && act.realMetrics.avgPwr > 15),
    geom: geomEwkt,
    updated_at: new Date().toISOString()
  };

  try {
    const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_ROUTE_INDEX_TABLE}?on_conflict=activity_key`;
    const res = await fetch(url, {
      method: "POST",
      headers: getSupabaseHeaders({ Prefer: "resolution=merge-duplicates,return=minimal" }),
      body: JSON.stringify([row])
    });
    return res.ok;
  } catch (e) {
    console.warn("Falha ao indexar rota no PostGIS:", e);
    return false;
  }
};

window.fetchInstantRankingFromSupabase = async function(params = {}) {
  const {
    startLat, startLng, endLat, endLng,
    midLat = null, midLng = null,
    segDistKm = 0, toleranceM = 70,
    sinceDate = null, sex = null,
    ageMin = null, ageMax = null,
    sortBy = "time", userId = null
  } = params;

  if (typeof startLat !== "number" || typeof endLat !== "number") return [];

  try {
    const url = `${SUPABASE_URL}/rest/v1/rpc/match_instant_ranking`;
    const res = await fetch(url, {
      method: "POST",
      headers: getSupabaseHeaders(),
      body: JSON.stringify({
        p_start_lat: startLat,
        p_start_lng: startLng,
        p_end_lat: endLat,
        p_end_lng: endLng,
        p_mid_lat: midLat,
        p_mid_lng: midLng,
        p_seg_dist_km: segDistKm,
        p_tolerance_m: toleranceM,
        p_since_date: sinceDate,
        p_sex: sex || null,
        p_age_min: ageMin || null,
        p_age_max: ageMax || null,
        p_sort_by: sortBy === "power" ? "power" : "time",
        p_user_id: userId || (typeof currentUserId !== "undefined" && currentUserId ? String(currentUserId) : null)
      })
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => "");
      console.warn("Erro ao consultar Ranking Instantâneo:", res.status, errTxt);
      return [];
    }
    const rows = await res.json();
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    console.warn("Falha na consulta do Ranking Instantâneo:", e);
    return [];
  }
};

window.indexLocalRoutesToSupabase = async function(onProgress = null) {
  if (!currentUserId || typeof initDB !== "function" || typeof dbActivities === "undefined") return 0;

  const db = await initDB();
  const tx = db.transaction(TELEMETRY_STORE, "readonly");
  const store = tx.objectStore(TELEMETRY_STORE);

  const allRecords = await new Promise((resolve) => {
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });

  const prefix = `${currentUserId}_`;
  const byKey = new Map();
  dbActivities.forEach(a => {
    const k = typeof window.getActivityUniqueKey === "function"
      ? window.getActivityUniqueKey(a)
      : String(a.garminId || a.file || `${a.date}_${a.name}`);
    byKey.set(k, a);
  });

  const candidates = allRecords.filter(r => r.id && r.id.startsWith(prefix) && Array.isArray(r.stream) && r.stream.length > 1);
  let indexed = 0;

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    const actKey = item.id.slice(prefix.length);
    const act = byKey.get(actKey);
    if (act) {
      const ok = await window.upsertRouteIndexToSupabase(act, item.stream, actKey);
      if (ok) indexed++;
    }
    if (typeof onProgress === "function") onProgress(i + 1, candidates.length, indexed);
  }
  return indexed;
};

// Envia o JSON de telemetria para o Cloudflare R2 via Worker
window.uploadTelemetryStreamToSupabase = async function(activityKey, stream) {
  if (!currentUserId || !activityKey || !Array.isArray(stream) || stream.length === 0) return false;
  try {
    const path = getTelemetryStoragePath(currentUserId, activityKey);
    const url = `${R2_WORKER_URL}/${path}`;
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(stream)
    });
    return res.ok;
  } catch (e) {
    console.warn("Falha ao enviar telemetria ao Cloudflare R2:", e);
    return false;
  }
};

// Baixa o JSON de telemetria primeiro do Cloudflare R2; se ainda não estiver lá, busca no Supabase e migra para o R2
window.downloadTelemetryStreamFromSupabase = async function(activityKey) {
  if (!currentUserId || !activityKey) return null;
  const path = getTelemetryStoragePath(currentUserId, activityKey);

  // 1. Tenta ler do Cloudflare R2 (zero egress)
  try {
    const r2Res = await fetch(`${R2_PUBLIC_URL}/${path}`, { method: "GET" });
    if (r2Res.ok) {
      const data = await r2Res.json();
      if (Array.isArray(data)) return data;
    }
  } catch (e) {
    console.warn("Falha ao ler telemetria do Cloudflare R2:", e);
  }

  // 2. Fallback: se a atividade ainda estiver só no Supabase Storage antigo, baixa de lá e copia para o R2
  try {
    const supaUrl = `${SUPABASE_URL}/storage/v1/object/${SUPABASE_TELEMETRY_BUCKET}/${path}`;
    const res = await fetch(supaUrl, {
      method: "GET",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`
      }
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (Array.isArray(data)) {
      window.uploadTelemetryStreamToSupabase(activityKey, data).catch(() => {});
      return data;
    }
    return null;
  } catch (e) {
    console.warn("Falha ao baixar telemetria do fallback Supabase Storage:", e);
    return null;
  }
};

window.fetchActivitiesFromSupabase = async function(options = {}) {
  if (!currentUserId) return { activities: [], maxUpdatedAt: null };
  const { sinceIso = null, onBatch = null, pageSize = 50 } = options;
  let from = 0;
  let allActs = [];
  let maxUpdatedAt = sinceIso || null;
  const msgEl = document.getElementById("statusMsg");

  while (true) {
    if (msgEl) {
      msgEl.style.color = "#38bdf8";
      msgEl.innerText = sinceIso
        ? `Verificando novidades na nuvem...`
        : `Baixando histórico em segundo plano: ${allActs.length} atividades...`;
    }

    const sinceFilter = sinceIso ? `&updated_at=gt.${encodeURIComponent(sinceIso)}` : "";
    const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_ACTIVITIES_TABLE}?google_id=eq.${encodeURIComponent(String(currentUserId))}${sinceFilter}&order=date_obj.desc&select=activity_key,date_obj,source,has_telemetry,payload,updated_at`;
    const res = await fetch(url, {
      method: "GET",
      headers: getSupabaseHeaders({
        Range: `${from}-${from + pageSize - 1}`
      })
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Supabase fetch falhou (${res.status}): ${errText}`);
    }

    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) break;

    rows.forEach(r => {
      if (r.updated_at && (!maxUpdatedAt || r.updated_at > maxUpdatedAt)) {
        maxUpdatedAt = r.updated_at;
      }
    });

    const batchActs = rows.map(deserializeActivityFromCloud);
    allActs = allActs.concat(batchActs);

    if (typeof onBatch === "function") {
      onBatch(batchActs, allActs.length);
    }

    if (rows.length < pageSize) break;
    from += pageSize;
  }

  return { activities: allActs, maxUpdatedAt };
};

window.upsertActivitiesToSupabase = async function(activities, onProgress = null) {
  if (!currentUserId || !Array.isArray(activities) || activities.length === 0) return;

  const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_ACTIVITIES_TABLE}?on_conflict=google_id,activity_key`;
  const headers = getSupabaseHeaders({ Prefer: "resolution=merge-duplicates,return=minimal" });
  const batchSize = 5;

  for (let i = 0; i < activities.length; i += batchSize) {
    const chunk = activities.slice(i, i + batchSize);
    const rows = chunk.map(act => {
      const actKey = typeof window.getActivityUniqueKey === "function"
        ? window.getActivityUniqueKey(act)
        : String(act.garminId || act.file || `${act.date}_${act.name}`);

      const stream = Array.isArray(act.telemetry15s) && act.telemetry15s.length > 0 ? act.telemetry15s : null;
      const hasTel = Boolean(stream || act.hasSavedTelemetry);

      if (stream) {
        window.uploadTelemetryStreamToSupabase(actKey, stream).catch(() => {});
        window.upsertRouteIndexToSupabase(act, stream, actKey).catch(() => {});
      }

      const dObj = act.dateObj instanceof Date ? act.dateObj : new Date(act.dateObj || Date.now());
      const cleanPayload = JSON.parse(JSON.stringify(serializeActivityForCloud({ ...act, hasSavedTelemetry: hasTel })));

      return {
        google_id: String(currentUserId),
        activity_key: String(actKey),
        date_obj: isNaN(dObj.getTime()) ? new Date().toISOString() : dObj.toISOString(),
        source: act.source || (act.garminId ? "garmin" : "strava"),
        has_telemetry: hasTel,
        payload: cleanPayload,
        updated_at: new Date().toISOString()
      };
    });

    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(rows)
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.warn(`Lote ${i} falhou (${res.status}), tentando individualmente:`, errText);
      for (const singleRow of rows) {
        const singleRes = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify([singleRow])
        });
        if (!singleRes.ok) {
          const singleErr = await singleRes.text().catch(() => "");
          console.error(`Falha na atividade ${singleRow.activity_key} (${singleRes.status}):`, singleErr);
        }
      }
    }

    if (typeof onProgress === "function") {
      onProgress(Math.min(i + chunk.length, activities.length), activities.length);
    }
  }
};

window.deleteActivityFromSupabase = async function(activityKey) {
  if (!currentUserId || !activityKey) return;
  const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_ACTIVITIES_TABLE}?google_id=eq.${encodeURIComponent(String(currentUserId))}&activity_key=eq.${encodeURIComponent(String(activityKey))}`;
  await fetch(url, {
    method: "DELETE",
    headers: getSupabaseHeaders({ Prefer: "return=minimal" })
  }).catch(() => {});

  const routeUrl = `${SUPABASE_URL}/rest/v1/${SUPABASE_ROUTE_INDEX_TABLE}?user_id=eq.${encodeURIComponent(String(currentUserId))}&activity_key=eq.${encodeURIComponent(String(activityKey))}`;
  await fetch(routeUrl, {
    method: "DELETE",
    headers: getSupabaseHeaders({ Prefer: "return=minimal" })
  }).catch(() => {});

  const path = getTelemetryStoragePath(currentUserId, activityKey);

  // Remove do Cloudflare R2
  await fetch(`${R2_WORKER_URL}/${path}`, {
    method: "DELETE"
  }).catch(() => {});

  // Remove também do Supabase Storage legado (se existir)
  await fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_TELEMETRY_BUCKET}/${path}`, {
    method: "DELETE",
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`
    }
  }).catch(() => {});
};

window.syncLocalTelemetryToSupabase = async function(onProgress = null) {
  if (!currentUserId || typeof initDB !== "function") return 0;
  const db = await initDB();
  const tx = db.transaction(TELEMETRY_STORE, "readonly");
  const store = tx.objectStore(TELEMETRY_STORE);

  const allRecords = await new Promise((resolve) => {
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });

  const prefix = `${currentUserId}_`;
  const userStreams = allRecords.filter((r) => r.id && r.id.startsWith(prefix) && Array.isArray(r.stream) && r.stream.length > 0);

  let uploaded = 0;
  for (let i = 0; i < userStreams.length; i++) {
    const item = userStreams[i];
    const actKey = item.id.slice(prefix.length);
    const ok = await window.uploadTelemetryStreamToSupabase(actKey, item.stream);
    if (ok) uploaded++;
    if (typeof onProgress === "function") onProgress(i + 1, userStreams.length);
  }
  return uploaded;
};

window.fetchUserProfileFromSupabase = async function() {
  if (!currentUserId) return null;
  try {
    const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_PROFILES_TABLE}?google_id=eq.${encodeURIComponent(String(currentUserId))}&select=settings,updated_at`;
    const res = await fetch(url, {
      method: "GET",
      headers: getSupabaseHeaders()
    });
    if (!res.ok) return null;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  } catch (e) {
    console.warn("Falha ao buscar perfil do Supabase:", e);
    return null;
  }
};

window.saveUserProfileToSupabase = async function(settingsObj) {
  if (!currentUserId || !settingsObj || typeof settingsObj !== "object") return false;
  try {
    const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_PROFILES_TABLE}?on_conflict=google_id`;
    const res = await fetch(url, {
      method: "POST",
      headers: getSupabaseHeaders({ Prefer: "resolution=merge-duplicates,return=minimal" }),
      body: JSON.stringify([{
        google_id: String(currentUserId),
        settings: settingsObj,
        updated_at: new Date().toISOString()
      }])
    });
    return res.ok;
  } catch (e) {
    console.warn("Falha ao salvar perfil no Supabase:", e);
    return false;
  }
};
