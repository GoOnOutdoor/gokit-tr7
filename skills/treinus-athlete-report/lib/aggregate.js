function isoWeekStart(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (dow - 1));
  return d.toISOString().slice(0, 10);
}

function parseDurationMinutes(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Math.round(value / 60);
  const parts = String(value).split(':').map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 3) return Math.round(parts[0] * 60 + parts[1] + parts[2] / 60);
  if (parts.length === 2) return Math.round(parts[0] + parts[1] / 60);
  return null;
}

function paceDecimal(value) {
  if (typeof value === 'number') return value;
  const m = String(value || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) + Number(m[2]) / 60;
}

function median(values) {
  const nums = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function sourcePack(entry) {
  return entry?.pack || entry || {};
}

function splitFromPack(split, index) {
  const output = {
    order: split.order ?? split.km ?? index + 1,
    km: split.km ?? null,
    distance_km: split.distance_km ?? null,
    time_s: split.time_s ?? null,
    pace_min_per_km: paceDecimal(
      split.pace_min_per_km ?? split.pace_avg ?? split.pace_avg_str,
    ),
    hr_avg: split.hr_avg ?? null,
    elev_gain: split.elev_gain ?? null,
    elev_loss: split.elev_loss ?? null,
  };
  for (const field of ['rpe', 'technical_score', 'fueling_tolerated']) {
    if (Object.hasOwn(split, field)) output[field] = split[field];
  }
  return output;
}

function rowFromPack(entry) {
  const pack = sourcePack(entry);
  const summary = pack.summary || {};
  const plannedDate = entry?.item?.plannedDate ?? pack.planned_date ?? pack.plannedDate ?? null;
  const planId = plannedDate
    ? (entry?.item?.idExercise ?? pack.id_exercise_plan ?? pack.idExercisePlan ?? null)
    : null;
  const date = String(pack.data || entry?.date || entry?.item?.date || '').slice(0, 10);
  if (!date) return null;
  const rawRealKm = summary.distance_km ?? pack.real_km;
  const parsedRealKm = rawRealKm == null || rawRealKm === '' ? null : Number(rawRealKm);
  const realKm = Number.isFinite(parsedRealKm) ? parsedRealKm : null;
  const durationMin = pack.duration_real_min ?? parseDurationMinutes(summary.duration);
  return {
    date,
    real_km: realKm == null ? null : +realKm.toFixed(2),
    min: durationMin,
    workout_type: pack.workout_type || 'livre',
    exercise_type_name: pack.exercise_type_name || null,
    exercise_code: pack.exercise_code || null,
    environment: pack.environment || null,
    is_race: Boolean(pack.is_race),
    pace_avg: summary.pace_avg || null,
    pace_avg_decimal: paceDecimal(summary.pace_avg),
    hr_avg: summary.hr_avg ?? null,
    hr_max: summary.hr_max ?? null,
    hr_drift_pct: pack.hr_drift_pct ?? null,
    completion_pct: pack.completion_pct ?? pack.duration_completion_pct ?? null,
    dominant_zone: pack.dominant_zone || null,
    time_in_zones_s: pack.time_in_zones_s || null,
    elev_gain: summary.elev_gain ?? null,
    elev_loss: summary.elev_loss ?? null,
    tsi: summary.tsi ?? null,
    intensity_factor: summary.is_pct ?? null,
    id_exercise_plan: planId == null ? null : String(planId),
    planned_date: plannedDate == null ? null : String(plannedDate).slice(0, 10),
    was_rescheduled: Boolean(entry?.item?.wasRescheduled ?? pack.was_rescheduled),
    exercise_done_id: pack.exercise_done_id == null ? null : String(pack.exercise_done_id),
    athlete_comment: pack.athlete_comment ?? pack.comentario_atleta ?? null,
    recovery_24h: pack.recovery_24h ?? null,
    ...(Array.isArray(pack.splits)
      ? { splits: pack.splits.map(splitFromPack) }
      : {}),
    source: 'treinus-http',
  };
}

export function executionSessionsFromRows(rows = []) {
  return rows.map((row) => ({
    date: row.date ?? null,
    id_exercise_plan: row.id_exercise_plan ?? null,
    planned_date: row.planned_date ?? null,
    was_rescheduled: Boolean(row.was_rescheduled),
    exercise_done_id: row.exercise_done_id ?? null,
    distance_km: row.real_km ?? null,
    duration_min: row.min ?? null,
    pace_min_per_km: row.pace_avg_decimal ?? null,
    elevation_gain_m: row.elev_gain ?? null,
    elevation_loss_m: row.elev_loss ?? null,
    completion_pct: row.completion_pct ?? null,
    hr_drift_pct: row.hr_drift_pct ?? null,
    recovery_24h: row.recovery_24h ?? null,
    athlete_comment: row.athlete_comment ?? null,
  }));
}

function weeklyFromRows(rows) {
  const byWeek = new Map();
  for (const row of rows) {
    const weekStart = isoWeekStart(row.date);
    const current = byWeek.get(weekStart) || {
      weekStart,
      km: 0,
      treinos: 0,
      min: 0,
      elev_gain: 0,
      hrValues: [],
      driftValues: [],
    };
    current.km += row.real_km || 0;
    current.treinos += 1;
    current.min += row.min || 0;
    current.elev_gain += row.elev_gain || 0;
    if (Number.isFinite(row.hr_avg)) current.hrValues.push(row.hr_avg);
    if (Number.isFinite(row.hr_drift_pct)) current.driftValues.push(row.hr_drift_pct);
    byWeek.set(weekStart, current);
  }

  return [...byWeek.values()]
    .sort((a, b) => a.weekStart.localeCompare(b.weekStart))
    .map((week) => ({
      weekStart: week.weekStart,
      km: +week.km.toFixed(2),
      treinos: week.treinos,
      min: week.min,
      elev_gain: Math.round(week.elev_gain),
      hr_avg: median(week.hrValues),
      hr_drift_med: median(week.driftValues),
    }));
}

function modeZone(rows) {
  const counts = new Map();
  for (const row of rows) {
    if (!row.dominant_zone) continue;
    counts.set(row.dominant_zone, (counts.get(row.dominant_zone) || 0) + 1);
  }
  const [zone, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || [];
  return zone ? { zone, count } : null;
}

function anomaliesForRows(rows) {
  const out = [];
  for (const row of rows) {
    if (Number(row.hr_drift_pct) > 8) {
      out.push({ date: row.date, tag: 'drift_alto', value: row.hr_drift_pct });
    }
    if (Number(row.completion_pct) > 0 && Number(row.completion_pct) < 80) {
      out.push({ date: row.date, tag: 'completion_baixo', value: row.completion_pct });
    }
    const highZoneSeconds = Object.entries(row.time_in_zones_s || {})
      .filter(([zone]) => /^A[5-6]/i.test(zone))
      .reduce((sum, [, seconds]) => sum + (Number(seconds) || 0), 0);
    if (highZoneSeconds >= 300) {
      out.push({ date: row.date, tag: 'zona_alta', value: highZoneSeconds });
    }
  }
  return out;
}

export function paceHistoryFromRows(rows = []) {
  return rows
    .filter((row) => Number(row.pace_avg_decimal) > 0)
    .map((row) => ({
      date: row.date,
      exercise_code: row.exercise_code,
      workout_type: row.workout_type,
      environment: row.environment,
      pace_min_per_km: row.pace_avg_decimal,
    }));
}

export function aggregate(packs = []) {
  const rows = packs
    .map(rowFromPack)
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
  const weekly = weeklyFromRows(rows);
  const totalKm = rows.reduce((sum, row) => sum + (row.real_km || 0), 0);
  const totalMin = rows.reduce((sum, row) => sum + (row.min || 0), 0);
  const reference = rows.at(-1) || null;

  return {
    rows,
    weekly,
    reference,
    totals: {
      workouts: rows.length,
      km: +totalKm.toFixed(2),
      min: totalMin,
      dominant_zone_mode: modeZone(rows),
    },
    anomalies: anomaliesForRows(rows),
    generated_at: new Date().toISOString(),
  };
}
