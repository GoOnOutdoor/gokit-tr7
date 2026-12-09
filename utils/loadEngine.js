/**
 * load-engine — métricas de carga de treino determinísticas (CTL/ATL/TSB).
 *
 * Funções puras, sem I/O. Importadas por scripts/analyze-athlete.js para popular telemetria.
 *
 * Modelo: TRIMP-like daily load → EWMA com τ=42d (CTL) e τ=7d (ATL).
 * TSB = CTL - ATL. Quando rows têm time_in_zones_s, usa Banister 5-zona;
 * quando não, fallback proporcional a real_km × intensity_factor.
 */
'use strict';

const ZONE_WEIGHT = {
  Z1: 1,
  Z2: 2,
  Z3: 3,
  Z4: 4,
  Z5: 5,
  A1: 1,
  A2: 1,
  A3: 2,
  A4: 3,
  A5: 4,
  A6: 5,
};

const LEGACY_TO_Z = { A1: 'Z1', A2: 'Z1', A3: 'Z2', A4: 'Z3', A5: 'Z4', A6: 'Z5' };

const WORKOUT_INTENSITY_FACTOR = {
  intervalado: 1.7,
  fartlek: 1.5,
  tempo: 1.4,
  progressivo: 1.3,
  treino_plano: 1.2,
  longo: 1.1,
  corrida: 1.0,
  livre: 1.0,
  easy: 1.0,
};

function normalizeZoneKey(rawKey) {
  const m = String(rawKey || '').match(/^([AZ][1-6])/i);
  return m ? m[1].toUpperCase() : null;
}

function canonicalZoneKey(rawKey) {
  const key = normalizeZoneKey(rawKey);
  return LEGACY_TO_Z[key] || key;
}

function intensityFactorForRow(row) {
  if (row?.is_race) return 1.6;
  const wt = String(row?.workout_type || '').toLowerCase();
  if (WORKOUT_INTENSITY_FACTOR[wt] != null) return WORKOUT_INTENSITY_FACTOR[wt];
  return 1.0;
}

function zoneTrimpForRow(row) {
  const tz = row?.time_in_zones_s;
  if (!tz || typeof tz !== 'object') return 0;
  let trimp = 0;
  for (const [k, secsRaw] of Object.entries(tz)) {
    const z = normalizeZoneKey(k);
    if (!z) continue;
    const w = ZONE_WEIGHT[z];
    if (!w) continue;
    const secs = Number(secsRaw) || 0;
    trimp += (secs / 60) * w;
  }
  return trimp;
}

function simpleTrimpForRow(row) {
  const km = Number(row?.real_km) || 0;
  if (km <= 0) return 0;
  return km * intensityFactorForRow(row);
}

/**
 * dailyTrimp(rows, { from, to }) → array de { date, trimp, sessions } com 1 entry/dia preenchendo
 *   gaps com trimp=0. Cada row em rows é um treino com {date, real_km, workout_type, time_in_zones_s, is_race}.
 *   from/to são ISO YYYY-MM-DD. Default: pega o range completo disponível (capado em 84d antes do
 *   último row) para que EWMA tenha warmup suficiente.
 */
function dailyTrimp(rows, opts = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const validRows = rows.filter((r) => r?.date);
  if (validRows.length === 0) return [];

  const sortedDates = validRows.map((r) => r.date).sort();
  const lastIso = opts.to || sortedDates[sortedDates.length - 1];
  const firstIso = opts.from || (() => {
    const earliest = sortedDates[0];
    const cap = new Date(`${lastIso}T00:00:00Z`);
    cap.setUTCDate(cap.getUTCDate() - 83);
    const capIso = cap.toISOString().slice(0, 10);
    return earliest > capIso ? earliest : capIso;
  })();

  const byDate = new Map();
  for (const row of validRows) {
    if (row.date < firstIso || row.date > lastIso) continue;
    const zone = zoneTrimpForRow(row);
    const simple = simpleTrimpForRow(row);
    const t = Math.max(zone, simple);
    const cur = byDate.get(row.date) || { trimp: 0, sessions: 0 };
    cur.trimp += t;
    cur.sessions += 1;
    byDate.set(row.date, cur);
  }

  const out = [];
  const cursor = new Date(`${firstIso}T00:00:00Z`);
  const end = new Date(`${lastIso}T00:00:00Z`);
  while (cursor <= end) {
    const iso = cursor.toISOString().slice(0, 10);
    const v = byDate.get(iso) || { trimp: 0, sessions: 0 };
    out.push({ date: iso, trimp: +v.trimp.toFixed(2), sessions: v.sessions });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/**
 * computeCtlAtlTsb(dailyTrimps) → { ctl, atl, tsb, daily: [...] }.
 * EWMA recursivo. Inicializa CTL e ATL em 0 (warmup ~28d para CTL convergir).
 */
function computeCtlAtlTsb(daily) {
  if (!Array.isArray(daily) || daily.length === 0) {
    return { ctl: 0, atl: 0, tsb: 0, daily: [] };
  }
  const ctlTau = 42;
  const atlTau = 7;
  let ctl = 0;
  let atl = 0;
  const series = [];
  for (const d of daily) {
    ctl = ctl + (d.trimp - ctl) / ctlTau;
    atl = atl + (d.trimp - atl) / atlTau;
    series.push({ date: d.date, trimp: d.trimp, ctl: +ctl.toFixed(2), atl: +atl.toFixed(2), tsb: +(ctl - atl).toFixed(2) });
  }
  const last = series[series.length - 1];
  return { ctl: last.ctl, atl: last.atl, tsb: last.tsb, daily: series };
}

/**
 * avgIntensityFactor(rows, daysWindow=28) → média ponderada (por km) do IF dos últimos N dias.
 * Usado para converter TRIMP → km equivalentes (apresentação ao coach).
 */
function avgIntensityFactor(rows, daysWindow = 28) {
  if (!Array.isArray(rows) || rows.length === 0) return 1.0;
  const sorted = rows.filter((r) => r?.date).sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return 1.0;
  const lastIso = sorted[sorted.length - 1].date;
  const cutoff = new Date(`${lastIso}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - daysWindow + 1);
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  let weightedIfSum = 0;
  let kmSum = 0;
  for (const r of sorted) {
    if (r.date < cutoffIso) continue;
    const km = Number(r.real_km) || 0;
    if (km <= 0) continue;
    weightedIfSum += km * intensityFactorForRow(r);
    kmSum += km;
  }
  if (kmSum <= 0) return 1.0;
  return +(weightedIfSum / kmSum).toFixed(3);
}

/**
 * computeLoadMetrics(rows) → bloco pronto para analysis.cardio.load.
 * Inclui ctl, atl, tsb, daily_trimp_28d (últimos 28 valores), ctl_km_eq, ramp_rate_4wk_pct.
 */
function computeLoadMetrics(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const daily = dailyTrimp(rows);
  if (daily.length === 0) return null;
  const { ctl, atl, tsb, daily: series } = computeCtlAtlTsb(daily);
  const last28 = series.slice(-28).map((s) => s.trimp);
  const avgIf = avgIntensityFactor(rows, 28);
  const ctlKmEq = avgIf > 0 ? +(ctl / avgIf).toFixed(2) : null;
  // ramp rate: comparação CTL atual vs CTL de 28d atrás. Confiável apenas com warmup ≥ 56d
  // (caso contrário, CTL inicial é viciado pela inicialização em zero).
  const ctlAhora = ctl;
  let rampPct = null;
  if (series.length >= 56) {
    const ctl28dAtras = series[series.length - 29].ctl;
    if (ctl28dAtras > 0) rampPct = +(((ctlAhora - ctl28dAtras) / ctl28dAtras) * 100).toFixed(2);
  }
  return {
    ctl: +ctl.toFixed(2),
    atl: +atl.toFixed(2),
    tsb: +tsb.toFixed(2),
    ctl_km_eq: ctlKmEq,
    avg_intensity_factor_28d: avgIf,
    daily_trimp_28d: last28,
    ramp_rate_4wk_pct: rampPct,
    series_length: series.length,
    warmup_sufficient: series.length >= 56,
  };
}

/**
 * zoneDistributionPct28d(rows) → distribuição percentual de tempo em zonas nos últimos 28 dias.
 *   { Z1, Z2, Z3, Z4, Z5, total_seconds }. Histórico A é agregado no equivalente Z.
 */
function zoneDistributionPct28d(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const sorted = rows.filter((r) => r?.date).sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return null;
  const lastIso = sorted[sorted.length - 1].date;
  const cutoff = new Date(`${lastIso}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - 27);
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  const totals = { Z1: 0, Z2: 0, Z3: 0, Z4: 0, Z5: 0 };
  let any = false;
  for (const r of sorted) {
    if (r.date < cutoffIso) continue;
    const tz = r.time_in_zones_s;
    if (!tz || typeof tz !== 'object') continue;
    for (const [k, secsRaw] of Object.entries(tz)) {
      const z = canonicalZoneKey(k);
      if (!z) continue;
      const secs = Number(secsRaw) || 0;
      if (secs > 0) {
        totals[z] = (totals[z] || 0) + secs;
        any = true;
      }
    }
  }
  if (!any) return null;
  const total = Object.values(totals).reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const out = { total_seconds: total };
  for (const z of Object.keys(totals)) out[z] = +((totals[z] / total) * 100).toFixed(2);
  return out;
}

/**
 * weeklyTrend8wk(weekly) → slope linear (km/semana por semana) sobre últimas 8 semanas.
 *   weekly: array de { week_start, km }.
 */
function weeklyTrend8wk(weekly) {
  if (!Array.isArray(weekly) || weekly.length < 2) return null;
  const last = weekly.slice(-8).map((w) => Number(w.km) || 0);
  const n = last.length;
  if (n < 2) return null;
  const xs = last.map((_, i) => i);
  const xMean = xs.reduce((a, b) => a + b, 0) / n;
  const yMean = last.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    num += (xs[i] - xMean) * (last[i] - yMean);
    den += (xs[i] - xMean) ** 2;
  }
  const slope = den > 0 ? num / den : 0;
  return { weeks: n, slope_km_per_week: +slope.toFixed(2), values: last, mean_km: +yMean.toFixed(2) };
}

export {
  ZONE_WEIGHT,
  WORKOUT_INTENSITY_FACTOR,
  intensityFactorForRow,
  zoneTrimpForRow,
  simpleTrimpForRow,
  dailyTrimp,
  computeCtlAtlTsb,
  avgIntensityFactor,
  computeLoadMetrics,
  zoneDistributionPct28d,
  weeklyTrend8wk,
};
