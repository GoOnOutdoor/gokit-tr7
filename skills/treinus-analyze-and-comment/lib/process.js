/**
 * Pure transform: raw Treinus ExerciseAnalysis JSON → normalized workout pack.
 * No I/O, no side effects — easy to test against samples/.
 */

export function normalizeAthleteComment(value) {
  const text = String(value ?? '').trim();
  return text || null;
}

export function resolveAthleteComment(raw, meta = {}) {
  const fromMeta = normalizeAthleteComment(meta.athleteComment);
  if (fromMeta) return fromMeta;
  return normalizeAthleteComment(raw?.data?.Analysis?.Comment);
}

/**
 * @param {object} raw - the full payload returned by /Athlete/ExerciseSheet/Done/ExerciseAnalysis
 * @param {object} [meta]
 * @param {string} [meta.athleteName]
 * @param {string} [meta.athleteCategory]
 * @param {string} [meta.exerciseDoneId]
 */
/**
 * Parse Treinus ExerciseTypeName into a normalized code.
 *
 * Typical shape: "CI - Contínuo Intensivo" → "CI".
 * Codeless specialties (tests) return synthetic codes: COOPER, VO2MAX_1600,
 * VO2MAX_2400, VO2MAX_3000, V5.
 *
 * TR is ambiguous (Tempo Run vs Trail Running) — disambiguated via GenreName
 * when possible: Trail courses surface as "Trail Running" genre or full name;
 * falls back to "TR_TEMPO" when unclear.
 *
 * @param {string|null|undefined} exerciseTypeName
 * @param {string|null|undefined} genreName
 * @returns {string|null}
 */
function parseExerciseCode(exerciseTypeName, genreName) {
  if (!exerciseTypeName) return null;
  const raw = String(exerciseTypeName).trim();
  const lower = raw.toLowerCase();

  if (/cooper/i.test(raw)) return 'COOPER';
  if (/vo2\s*max/i.test(raw) || /\bvo2\b/i.test(raw)) {
    if (/1600/.test(raw)) return 'VO2MAX_1600';
    if (/2400/.test(raw)) return 'VO2MAX_2400';
    if (/3000/.test(raw)) return 'VO2MAX_3000';
    return 'VO2MAX';
  }
  if (/teste\s*v5|^v5\b|\bv5\s*-/i.test(raw)) return 'V5';
  if (/race\s*day/i.test(raw) || /race\s*day/i.test(genreName || '')) return 'R';

  const dash = raw.match(/^([A-Z]{1,4})\s*[-–]/);
  if (dash) {
    const code = dash[1].toUpperCase();
    if (code === 'TR') {
      if (/trail/i.test(lower) || /trail/i.test(genreName || '')) return 'TR_TRAIL';
      return 'TR_TEMPO';
    }
    return code;
  }

  if (/trail\s*running/i.test(lower)) return 'TR_TRAIL';
  if (/tempo\s*run/i.test(lower)) return 'TR_TEMPO';

  return null;
}

/**
 * Infer exercise_code from briefing + plan shape when Treinus has no
 * ExerciseTypeName (e.g. coach wrote workout manually, not from template).
 *
 * Only returns a code when confident — otherwise returns null so the router
 * falls through to the generic fallback.
 *
 * Heuristics (in priority order):
 *   - "race day" anywhere → R
 *   - explicit keyword match (regenerativo, fartlek, ladeira, etc.)
 *   - distance >= 25km + easy/A1-A2 phrasing → LR
 *   - PSE-only plan with easy phrasing + short distance → CL or REG
 *
 * @param {object} input
 * @param {string|null} input.briefing
 * @param {string|null} input.genreName
 * @param {number|null} input.totalPlanKm
 * @param {number|null} input.totalPlanDurationS
 * @param {boolean} input.isInterval
 * @param {boolean} input.isPseOrTime
 * @returns {string|null}
 */
function inferExerciseCode({
  briefing,
  genreName,
  totalPlanKm,
  totalPlanDurationS,
  isInterval,
  isPseOrTime,
}) {
  const text = `${briefing || ''}`.toLowerCase();
  const km = totalPlanKm || 0;
  const durMin = totalPlanDurationS ? totalPlanDurationS / 60 : 0;

  if (/regenerativ|trote\s*leve|soltur/.test(text)) return 'REG';
  if (/race\s*day|prova\s+alvo|dia\s+de\s+prova|competi[cç][aã]o|\bboa\s+prova\b/.test(text)) return 'R';
  if (/trail|trilha/.test(text) || /trail/i.test(genreName || '')) return 'TR_TRAIL';

  if (/\bfartlek\b|\bftk\b/.test(text)) return 'FTK';
  if (/ladeir|subid.*(repet|x\d)/.test(text)) return 'LAD';
  if (/progressiv|prog\b|acelera/.test(text)) return 'P';
  if (/tempo\s*run/.test(text)) return 'TR_TEMPO';
  if (/limiar\b|\blim\b/.test(text)) return 'LIM';
  if (/ritmo\s*de\s*prova|\brit\b|pace\s*alvo/.test(text)) return 'RIT';
  if (/trekking|caminhada|marcha/.test(text)) return 'TK';
  if (/resist[eê]ncia\s*de\s*for[cç]a|\brf\b|passadas?/.test(text)) return 'RF';
  if (/cont[ií]nuo\s*extensivo|\bce\b/.test(text)) return 'CE';
  if (/cont[ií]nuo\s*intensivo|\bci\b/.test(text)) return 'CI';

  // Intervalado by duration: short = II, long = IE.
  if (isInterval || /tiros?|intervalad|repeti[cç][oõ]es?|\d+\s*x\s*\d/.test(text)) {
    if (/\b(400|500|600|800)\s*m\b/.test(text)) return 'II';
    if (/\b(1|1\.5|2|3|1000|1500|2000|3000)\s*k?m\b/.test(text)) return 'IE';
    return 'IE';
  }

  const easyPhrasing = /(\ba1\b|\ba2\b|muito\s*f[aá]cil|f[aá]cil|leve|rodagem|z2|zona\s*2)/.test(
    text,
  );

  // Long run: big distance or long duration in easy zone.
  if ((km >= 15 || durMin >= 90) && easyPhrasing) return 'LR';
  if (km >= 20) return 'LR';

  // REG: very short + easy keywords.
  if (easyPhrasing && (km > 0 && km <= 6) && durMin > 0 && durMin <= 45) return 'REG';

  // CL: light mid-distance free runs.
  if (easyPhrasing && km > 0 && km < 15) return 'CL';
  if (isPseOrTime && easyPhrasing) return 'CL';

  return null;
}

function paceDecimalToMinSec(p) {
  if (p == null) return null;
  const min = Math.floor(p);
  const sec = Math.round((p - min) * 60);
  return `${min}:${String(sec).padStart(2, '0')}`;
}

function extractDurationRangeFromBriefing(briefing) {
  if (!briefing) return null;
  const m = briefing.match(/(\d+)\s*['min]*\s*(?:a|e|-|–|ate|até)\s*(\d+)\s*['min]*/i);
  if (m) {
    return { min_min: Number(m[1]), max_min: Number(m[2]) };
  }
  const single = briefing.match(/(?:correr|rodar|fazer)[^0-9]*(\d+)\s*(?:min|minutos|')/i);
  if (single) {
    return { min_min: Number(single[1]), max_min: Number(single[1]) };
  }
  return null;
}

function extractPlan(plan) {
  if (!plan) return null;
  const briefing = plan.Briefing || null;
  const segments = (plan.ExercisePlanSegments || []).map((s) => {
    const pMin = s.PaceBoundary?.MinValue ?? null;
    const pMax = s.PaceBoundary?.MaxValue ?? null;
    // PaceBoundary in Treinus: MinValue is SLOWER pace (higher number), MaxValue is FASTER pace (lower).
    const paceFast = pMin != null && pMax != null ? Math.min(pMin, pMax) : null;
    const paceSlow = pMin != null && pMax != null ? Math.max(pMin, pMax) : null;
    const durMin = s.DurationBoundary?.MinValue ?? null;
    const durMax = s.DurationBoundary?.MaxValue ?? null;
    return {
      tipo: s.SegmentTypeName,
      descricao: s.Description,
      duration_type: s.DurationTypeName,
      dist_km: s.DistanceBoundary?.Estimate ?? null,
      pace_alvo: paceFast != null ? `${paceDecimalToMinSec(paceFast)} a ${paceDecimalToMinSec(paceSlow)}` : null,
      pace_fast_decimal: paceFast,
      pace_slow_decimal: paceSlow,
      duration_min_s: durMin,
      duration_max_s: durMax,
      hr_min: s.HeartRateBoundary?.MinValue ?? null,
      hr_max: s.HeartRateBoundary?.MaxValue ?? null,
      zona: s.TrainingZoneTarget ?? null,
    };
  });
  const briefingLower = (briefing || '').toLowerCase();
  const is_interval =
    /repetir|repeti[çc][ãa]o|x\s*\d+|\d+\s*x\b/.test(briefingLower) ||
    segments.filter((s) => /correr|tiro|série/i.test(s.tipo || '')).length > 1;
  const mentionsPSE =
    /percep[çc][ãa]o\s+de\s+esfor[çc]o|\bpse\b|esfor[çc]o\s+(leve|moderado|forte)|percurso\s+livre/i.test(
      briefing || '',
    );
  const mainSegs = segments.filter(
    (s) => !/recuperar|desaquecer|aquecer/i.test(s.tipo || ''),
  );
  const all_time_no_pace =
    mainSegs.length > 0 &&
    mainSegs.every((s) => s.duration_type === 'Time' && s.pace_fast_decimal == null);
  const is_pse_or_time = mentionsPSE || all_time_no_pace;
  const total_plan_km = segments.reduce((sum, s) => sum + (s.dist_km || 0), 0);
  const total_plan_duration_s = segments.reduce(
    (sum, s) => sum + (s.duration_max_s || s.duration_min_s || 0),
    0,
  );
  const duration_range = extractDurationRangeFromBriefing(briefing);
  return {
    briefing,
    segments,
    is_interval,
    is_pse_or_time,
    total_plan_km,
    total_plan_duration_s,
    duration_range_min: duration_range,
  };
}

/**
 * Walks the laps in order and assigns each one to the next plan segment by
 * accumulating distance until the segment's target is hit. "Recuperar" segments
 * (Duration=Time) are matched by a heuristic: the next short+slow lap.
 *
 * Returns { segmentos: [...], extras: [...] } where each segmento has the
 * planned target plus what actually happened (real distance, real pace, real HR
 * and a verdict).
 */
function alignLapsToPlan(laps, segments) {
  if (!segments?.length || !laps?.length) return null;

  const out = [];
  let li = 0;

  function aggregate(usedLaps) {
    let totDistKm = 0;
    let totTimeS = 0;
    let hrSum = 0;
    let hrW = 0;
    for (const l of usedLaps) {
      const dist = l.distance_km || 0;
      const t = l.time_s ?? dist * (l.pace_avg ?? 0) * 60;
      totDistKm += dist;
      totTimeS += t;
      if (l.hr_avg) {
        hrSum += l.hr_avg * dist;
        hrW += dist;
      }
    }
    const paceRealMin = totDistKm > 0 ? totTimeS / 60 / totDistKm : null;
    const hrReal = hrW > 0 ? Math.round(hrSum / hrW) : null;
    return {
      dist_real_km: Number(totDistKm.toFixed(2)),
      time_real_s: Math.round(totTimeS),
      pace_real_decimal: paceRealMin,
      pace_real: paceRealMin != null ? paceDecimalToMinSec(paceRealMin) : null,
      hr_real: hrReal,
      num_laps: usedLaps.length,
    };
  }

  function isRecoveryLap(l) {
    return (l?.distance_km ?? 0) < 0.5 && (l?.pace_avg ?? 0) > 8;
  }

  for (const seg of segments) {
    const used = [];

    if (seg.duration_type === 'Time' || /recuperar/i.test(seg.tipo || '')) {
      const next = laps[li];
      if (next && isRecoveryLap(next)) {
        used.push(next);
        li += 1;
      }
    } else {
      const target = seg.dist_km || 0;
      let acc = 0;
      while (li < laps.length && acc < target * 0.7) {
        const next = laps[li];
        if (isRecoveryLap(next)) break;
        used.push(next);
        acc += next.distance_km || 0;
        li += 1;
      }
      if (li < laps.length) {
        const next = laps[li];
        if (!isRecoveryLap(next)) {
          const wouldBe = acc + (next.distance_km || 0);
          if (Math.abs(wouldBe - target) < Math.abs(acc - target) && wouldBe <= target * 1.4) {
            used.push(next);
            acc += next.distance_km || 0;
            li += 1;
          }
        }
      }
    }

    const agg = aggregate(used);
    let verdict = 'sem_dados';
    if (used.length > 0 && seg.pace_fast_decimal != null && agg.pace_real_decimal != null) {
      const tol = 0.15; // 0:09/km tolerance
      if (agg.pace_real_decimal < seg.pace_fast_decimal - tol) verdict = 'rapido';
      else if (agg.pace_real_decimal <= seg.pace_slow_decimal + tol) verdict = 'dentro';
      else if (agg.pace_real_decimal <= seg.pace_slow_decimal + 0.5) verdict = 'pouco_lento';
      else verdict = 'muito_lento';
    } else if (used.length > 0 && (seg.duration_type === 'Time' || /recuperar/i.test(seg.tipo || ''))) {
      verdict = 'recuperou';
    }

    out.push({
      tipo: seg.tipo,
      descricao: seg.descricao,
      pace_alvo: seg.pace_alvo,
      dist_alvo_km: seg.dist_km,
      ...agg,
      verdict,
    });
  }

  // Anything left over = extra/unplanned laps (warmup overflow, broken laps, etc.)
  const extras = [];
  while (li < laps.length) {
    const l = laps[li];
    extras.push({
      km: l.km,
      distance_km: Number((l.distance_km || 0).toFixed(2)),
      pace_real: l.pace_avg_str,
      hr_avg: l.hr_avg,
      provavel_recuperacao_extra: isRecoveryLap(l),
    });
    li += 1;
  }

  return { segmentos: out, laps_extras: extras };
}

export function processWorkout(raw, meta = {}) {
  const a = raw?.data?.Analysis;
  if (!a) throw new Error('processWorkout: missing data.Analysis');
  const comentario_atleta = resolveAthleteComment(raw, meta);

  const records = Array.isArray(a.Records) ? a.Records : [];
  const hasRoute = records.some((r) => r.PositionLat != null);

  const attr = (name) => a.Attributes?.find((x) => x.Name === name);

  const distanceUnit = String(a.DistanceUnit || 'km').toLowerCase();
  const distance_km = distanceUnit === 'm' ? (a.Distance ?? 0) / 1000 : (a.Distance ?? 0);
  const totalElapsed = a.TotalElapsedTime ?? null;
  const totalMovement = a.TotalMovementTime ?? null;
  const pause_time_s =
    totalElapsed != null && totalMovement != null
      ? Math.max(0, Math.round(totalElapsed - totalMovement))
      : null;

  const summary = {
    distance_km,
    duration: a.TotalTimeAsString,
    pace_avg: attr('PaceAvg')?.DisplayValue ?? null,
    pace_max: attr('PaceMax')?.DisplayValue ?? null,
    speed_avg: attr('SpeedAvg')?.DisplayValue ?? null,
    hr_avg: a.HeartRateAvg ?? null,
    hr_max: a.HeartRateMax ?? null,
    cal: a.CAL ?? null,
    elev_gain: a.ElevationGain ?? 0,
    elev_loss: a.ElevationLoss ?? 0,
    alt_max: a.AltitudeMax ?? null,
    tsi: a.TrainingStressScore ?? null,
    is_pct: a.IntensityFactor ?? null,
    cadence_avg: a.CadenceAvg ?? null,
    pause_time_s,
  };

  const laps = (a.Laps || []).map((l) => {
    const unit = (l.DistanceUnit || 'km').toLowerCase();
    const distance_km = unit === 'm' ? (l.Distance || 0) / 1000 : (l.Distance || 0);
    return {
      km: l.IdLap,
      distance_km,
      time_s: l.TotalTime ?? null,
      pace_avg: l.PaceAvg,
      pace_avg_str: paceDecimalToMinSec(l.PaceAvg),
      hr_avg: l.HeartRateAvg,
      elev_gain: l.ElevationGain,
      elev_loss: l.ElevationLoss,
    };
  });

  const plan = extractPlan(a.ExercisePlan);
  const plan_vs_real = plan ? alignLapsToPlan(laps, plan.segments) : null;
  const environmentSignal = [
    a.DeviceSource,
    a.ActivityTypeName,
    a.Source,
    plan?.briefing,
  ].filter(Boolean).join(' ');
  const environment = /treadmill|esteira/i.test(environmentSignal)
    ? 'treadmill'
    : hasRoute ? 'outdoor' : 'unknown';
  const indoor = environment === 'treadmill' ? true : environment === 'outdoor' ? false : null;

  // Treinus exposes workout specialty in ExerciseTypeName, format: "CI - Contínuo Intensivo".
  // Race Day has its own GenreName; cooper/vo2max/v5 appear as ExerciseTypeName without dash.
  // When coach writes workout manually (no template), ExerciseTypeName is null —
  // inferExerciseCode reads the briefing + plan shape to pick a specialist.
  const exercise_type_name = a.ExerciseTypeName || null;
  const parsedCode = parseExerciseCode(a.ExerciseTypeName, a.GenreName);
  const exercise_code =
    parsedCode ??
    inferExerciseCode({
      briefing: plan?.briefing,
      genreName: a.GenreName,
      totalPlanKm: plan?.total_plan_km,
      totalPlanDurationS: plan?.total_plan_duration_s,
      isInterval: !!plan?.is_interval,
      isPseOrTime: !!plan?.is_pse_or_time,
    });
  const exercise_code_source = parsedCode ? 'treinus' : exercise_code ? 'inferred' : null;

  // is_race comes from workout genre (Race Day), NOT from briefing keywords —
  // coaches often write "ritmo de prova" as metaphor in non-race workouts.
  const is_race = /race\s*day/i.test(a.GenreName || '') || exercise_code === 'R';

  // HR drift: avg(2nd half) vs avg(1st half) in %
  let hr_drift_pct = null;
  const hrs = records.filter((r) => r.HeartRate != null).map((r) => r.HeartRate);
  if (hrs.length >= 4) {
    const half = Math.floor(hrs.length / 2);
    const hr_first = Math.round(hrs.slice(0, half).reduce((s, v) => s + v, 0) / half);
    const hr_second = Math.round(
      hrs.slice(half).reduce((s, v) => s + v, 0) / (hrs.length - half),
    );
    if (hr_first > 0) {
      hr_drift_pct = Number((((hr_second - hr_first) / hr_first) * 100).toFixed(1));
    }
  }

  const elev_gain_per_km =
    distance_km > 0 ? Math.round(summary.elev_gain / distance_km) : 0;

  // Time in HR zones (seconds)
  const zones = (a.TrainingZones || []).map((z) => ({
    name: z.IntensityName,
    hr_range: [z.HeartRateMin, z.HeartRateMax],
  }));
  const time_in_zones_s = Object.fromEntries(zones.map((z) => [z.name, 0]));
  let lastTs = null;
  for (const r of records) {
    if (r.HeartRate == null || !r.Timestamp) continue;
    const ts = new Date(r.Timestamp.replace(' ', 'T') + 'Z').getTime();
    const dt = lastTs ? (ts - lastTs) / 1000 : 1;
    lastTs = ts;
    const zone = zones.find(
      (z) => r.HeartRate >= z.hr_range[0] && r.HeartRate <= z.hr_range[1],
    );
    if (zone) time_in_zones_s[zone.name] += dt;
  }
  for (const k of Object.keys(time_in_zones_s)) {
    time_in_zones_s[k] = Math.round(time_in_zones_s[k]);
  }
  const dominant_zone =
    Object.entries(time_in_zones_s).sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;

  // Classify workout kind for prompt context.
  let workout_type = 'livre';
  if (is_race) workout_type = 'prova';
  else if (plan?.is_interval) workout_type = 'intervalado';
  else if (plan?.is_pse_or_time) workout_type = 'livre_por_tempo';
  else if ((plan?.total_plan_km || 0) >= 20) workout_type = 'longo';
  else if (plan) workout_type = 'treino_plano';

  // Only use distance as target when plan is actually distance-based.
  const plan_target_km =
    plan && !plan.is_pse_or_time ? plan.total_plan_km || null : null;
  const completion_pct =
    plan_target_km && plan_target_km > 0
      ? Math.round((distance_km / plan_target_km) * 100)
      : null;

  // Duration target (minutes) when plan is time-based.
  const duration_real_min =
    totalElapsed != null ? Math.round(totalElapsed / 60) : null;
  let plan_target_duration_min = null;
  let duration_completion_pct = null;
  if (plan?.is_pse_or_time) {
    if (plan.duration_range_min) {
      plan_target_duration_min = plan.duration_range_min;
    } else if (plan.total_plan_duration_s > 0) {
      const m = Math.round(plan.total_plan_duration_s / 60);
      plan_target_duration_min = { min_min: m, max_min: m };
    }
    if (plan_target_duration_min && duration_real_min != null) {
      const { min_min, max_min } = plan_target_duration_min;
      if (duration_real_min >= min_min && duration_real_min <= max_min) {
        duration_completion_pct = 100;
      } else if (duration_real_min > max_min) {
        duration_completion_pct = Math.round((max_min / duration_real_min) * 100 + 100);
      } else {
        duration_completion_pct = Math.round((duration_real_min / min_min) * 100);
      }
    }
  }

  return {
    atleta: meta.athleteName ?? null,
    categoria: meta.athleteCategory ?? null,
    comentario_atleta,
    tem_comentario_atleta: Boolean(comentario_atleta),
    exercise_done_id: meta.exerciseDoneId ?? null,
    data: a.Start,
    tipo: a.GenreName,
    exercise_type_name,
    exercise_code,
    exercise_code_source,
    workout_type,
    is_race,
    is_pse_or_time: !!plan?.is_pse_or_time,
    plan_target_km,
    completion_pct,
    plan_target_duration_min,
    duration_real_min,
    duration_completion_pct,
    environment,
    indoor,
    has_plan: !!a.ExercisePlan,
    plan,
    plan_vs_real,
    summary,
    hr_drift_pct,
    elev_gain_per_km,
    time_in_zones_s,
    dominant_zone,
    splits: laps,
  };
}
