/**
 * analyze-athlete — Fase 1 do pipeline.
 *
 * Agrega MFit + Treinus ao vivo com identidade do cadastro local → analysis.json rico.
 * Determinístico. Não chama AI.
 *
 * Uso:
 *   node scripts/analyze-athlete.js --profile-id=<uuid> --athlete-id=<uuid>
 *     [--with-execution]       # Treinus execution via HTTP; não abre browser
 *     [--no-browser-relogin]   # compat: mantém Treinus em HTTP-only
 *     [--weeks=8]              # janela da execução (default 8)
 *     [--out=artifacts/analysis-runs/<slug>/<timestamp>.json]
 *     --profile-id=<uuid>      # tenant explícito
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

import { getStatePath } from '../utils/sessionManager.js';
import { fromRoot } from '../utils/projectRoot.js';
import { ensureTreinusHttpSession } from '../utils/treinusHttp.js';
import {
  aggregate,
  executionSessionsFromRows,
  paceHistoryFromRows,
} from '../skills/treinus-athlete-report/lib/aggregate.js';
import { fetchExecutionJsonHttp } from '../skills/treinus-athlete-report/lib/http-execution.js';
import {
  adherenceHistoryWindow,
  buildAdherenceHistory,
} from '../utils/adherenceHistory.js';
import {
  computeLoadMetrics,
  zoneDistributionPct28d,
  weeklyTrend8wk,
} from '../utils/loadEngine.js';

function parseArgs() {
  const out = {
    weeks: 8, withExecution: false,
    profileId: null, source: 'local',
  };
  for (const a of process.argv.slice(2)) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (!m) continue;
    const [, k, v] = m;
    if (k === 'athlete-id') out.athleteId = v;
    else if (k === 'source') out.source = v;
    else if (k === 'athlete-token') out.athleteToken = v;
    else if (k === 'athlete-name') out.athleteName = v;
    else if (k === 'with-execution') out.withExecution = v !== 'false';
    else if (k === 'skip-mfit') out.skipMfit = v !== 'false';
    else if (k === 'no-browser-relogin') out.allowBrowserRelogin = false;
    else if (k === 'weeks') out.weeks = Number(v);
    else if (k === 'out') out.outPath = v;
    else if (k === 'profile-id') out.profileId = v;
  }
  if (!out.profileId) {
    console.error('--profile-id obrigatório');
    process.exit(2);
  }
  if (out.source === 'treinus') {
    console.error('--source=treinus não é aceito em operação real; use o cadastro local');
    process.exit(2);
  }
  if (out.source !== 'local') {
    console.error('--source deve ser local');
    process.exit(2);
  }
  if (!out.athleteId) {
    console.error('--athlete-id obrigatório');
    process.exit(2);
  }
  return out;
}

async function loadIdentityBySource(args) {
  const mod = await import('./lib/analyze-source-pacote.js');
  const { canonical, platforms } = await mod.loadIdentity({
    athleteId: args.athleteId,
    profileId: args.profileId,
  });
  return { canonical, platforms, treinusClient: null };
}

async function loadCyclesBySource(_args, { externalId }) {
  const mod = await import('./lib/analyze-source-pacote.js');
  const [cycles, profile] = await Promise.all([
    mod.loadCycles({ externalId }),
    mod.loadTreinusProfile(externalId),
  ]);
  return { ...cycles, profile };
}

// ─── Derivations (determinísticas) ───────────────────────────────────
function toIso(d) { return d.toISOString().slice(0, 10); }

function parseProva(orientationText) {
  if (!orientationText) return null;
  const mDate = orientationText.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  const mDist = orientationText.match(/(\d+)\s*K/i);
  if (!mDate && !mDist) return null;
  let iso = null;
  if (mDate) {
    const [, d, m, y] = mDate;
    const year = y ? (y.length === 2 ? `20${y}` : y) : String(new Date().getUTCFullYear());
    iso = `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  return { source_text: orientationText, date: iso, distance_km: mDist ? Number(mDist[1]) : null };
}

function currentMicro(micros, today = new Date()) {
  const iso = toIso(today);
  return micros.find((m) => m.start_date <= iso && iso <= m.end_date) || null;
}

function upcomingMicros(micros, today = new Date()) {
  const iso = toIso(today);
  return micros.filter((m) => m.start_date >= iso).map((m) => ({ micro_number: m.micro_number, cycle_type: m.cycle_type, start: m.start_date, end: m.end_date, event_marker: m.event_marker }));
}

function weekdayHistogram(rows) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const r of rows) {
    if (!r.date) continue;
    const d = new Date(`${r.date}T00:00:00Z`);
    counts[d.getUTCDay()] += 1;
  }
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  const labels = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  return labels.reduce((acc, lbl, i) => {
    acc[lbl] = { count: counts[i], pct: Math.round((counts[i] / total) * 100) };
    return acc;
  }, {});
}

// Trail stress score por semana = km + D+/10. Aproxima o custo de uma semana
// de montanha onde km sozinho subestima a carga (terreno + ganho vertical).
function summarizeVert(rows, weekly) {
  const totalM = rows.reduce((sum, r) => sum + (Number(r.elev_gain) || 0), 0);
  const totalKm = rows.reduce((sum, r) => sum + (Number(r.real_km) || 0), 0);
  const last4 = weekly.slice(-4);
  const rolling4wkAvgM = last4.length
    ? Math.round(last4.reduce((sum, w) => sum + (Number(w.elev_gain) || 0), 0) / last4.length)
    : 0;
  return {
    weekly_m: weekly.map((w) => ({ week_start: w.weekStart, m: Math.round(Number(w.elev_gain) || 0) })),
    total_m: Math.round(totalM),
    rolling4wk_avg_m: rolling4wkAvgM,
    per_km: totalKm > 0 ? +(totalM / totalKm).toFixed(1) : 0,
    trail_stress_weekly: weekly.map((w) => ({
      week_start: w.weekStart,
      score: +(((Number(w.km) || 0) + (Number(w.elev_gain) || 0) / 10)).toFixed(1),
    })),
  };
}

function cardioSummary(aggResult) {
  if (!aggResult) return null;
  const weekly = aggResult.weekly || [];
  const rows = aggResult.rows || [];
  const last3 = weekly.slice(-3).map((w) => w.km || 0);
  const intense = rows.filter((r) => r.workout_type === 'intervalado' || r.is_race).slice(-10);
  const longRuns = rows.filter((r) => r.workout_type === 'longo');
  const longRun = longRuns.length ? Math.max(...longRuns.slice(-6).map((r) => r.real_km || 0)) : 0;
  const zonesTime = {};
  for (const r of rows) {
    if (!r.time_in_zones_s) continue;
    for (const [z, s] of Object.entries(r.time_in_zones_s)) zonesTime[z] = (zonesTime[z] || 0) + s;
  }
  const typeCount = rows.reduce((acc, r) => { acc[r.workout_type || 'desconhecido'] = (acc[r.workout_type || 'desconhecido'] || 0) + 1; return acc; }, {});
  const weeklyMapped = weekly.map((w) => ({ week_start: w.weekStart, km: w.km, treinos: w.treinos, min: w.min, vert_m: w.elev_gain ?? 0, hr_avg: w.hr_avg, hr_drift_med: w.hr_drift_med }));
  const vert = summarizeVert(rows, weekly);
  return {
    window: { start: aggResult.window?.start, end: aggResult.window?.end },
    n_workouts: rows.length,
    volume_weekly_km: weeklyMapped,
    volume_ult_3sem_km: last3,
    pace_history: paceHistoryFromRows(rows),
    execution_sessions: executionSessionsFromRows(rows),
    vert,
    long_run_km_recente: +longRun.toFixed(2),
    intense_sessions_count: intense.length,
    intense_sessions_recent: intense.map((r) => ({ date: r.date, workout_type: r.workout_type, real_km: r.real_km, elev_gain: r.elev_gain ?? 0, pace_avg: r.pace_avg, hr_avg: r.hr_avg })),
    workout_type_distribution: typeCount,
    weekday_histogram: weekdayHistogram(rows),
    time_in_zones_s_total: zonesTime,
    zone_distribution_pct_28d: zoneDistributionPct28d(rows),
    weekly_trend_8wk: weeklyTrend8wk(weeklyMapped),
    load: computeLoadMetrics(rows),
    adherence_history: aggResult.adherenceHistory?.observations || [],
    adherence_history_meta: aggResult.adherenceHistory?.meta || null,
    totals: aggResult.totals,
    anomalies: aggResult.anomalies || [],
    last_workout: rows.length ? { date: rows[rows.length - 1].date, workout_type: rows[rows.length - 1].workout_type, real_km: rows[rows.length - 1].real_km, elev_gain: rows[rows.length - 1].elev_gain ?? 0, dominant_zone: rows[rows.length - 1].dominant_zone } : null,
  };
}

function computeFlags({ cardio, prova, macro }) {
  const flags = [];
  const today = new Date();
  if (prova?.date) {
    const d = Math.ceil((new Date(prova.date) - today) / 86400000);
    flags.push({ key: 'race_days', value: d });
    if (d <= 14) flags.push({ key: 'taper_window', value: true });
    if (d <= 7) flags.push({ key: 'race_week', value: true });
  }
  if (cardio?.volume_ult_3sem_km?.length >= 2) {
    const [prev, curr] = cardio.volume_ult_3sem_km.slice(-2);
    if (prev > 0 && curr / prev > 1.1) flags.push({ key: 'volume_spike', value: Number((curr / prev).toFixed(2)) });
  }
  if (cardio && cardio.intense_sessions_count >= 3) flags.push({ key: 'recent_intense_load', value: cardio.intense_sessions_count });
  if (macro?.current_micro?.cycle_type) flags.push({ key: 'micro_cycle_type', value: macro.current_micro.cycle_type });
  return flags;
}

// ─── Main ────────────────────────────────────────────────────────────
async function main() {
  const args = parseArgs();
  console.log(`[analyze-athlete] id=${args.athleteId} weeks=${args.weeks} exec=${args.withExecution}`);

  // 1. canonical + platforms
  const { canonical, platforms, treinusClient } = await loadIdentityBySource(args);
  args.athleteId = canonical.id;
  const mfitPlat = platforms.find((p) => p.platform === 'mfit' && p.status === 'active');
  const treinusPlat = platforms.find((p) => p.platform === 'treinus' && p.status === 'active');

  console.log(`  name=${canonical.full_name}  key=${canonical.id}  level=${canonical.level || '—'}`);
  console.log(`  mfit=${mfitPlat?.external_id || '—'}  treinus=${treinusPlat ? 'ok' : '—'}`);

  // 2. Treinus (ciclos por fonte + execução via HTTP)
  let treinusBlock = null;
  if (treinusPlat) {
    const cycles = await loadCyclesBySource(args, {
      externalId: treinusPlat.external_id,
      profileId: args.profileId,
    });
    const tProfile = cycles.profile;
    const micros = cycles.micros || [];
    const prova = parseProva(cycles.orientationText);
    const curMicro = currentMicro(micros);
    const upcoming = upcomingMicros(micros);

    let cardioAgg = null;
    let treinusHttpClient = treinusClient;
    async function getTreinusHttpClient() {
      if (!treinusHttpClient) {
        const statePath = getStatePath('treinus', args.profileId);
        treinusHttpClient = await ensureTreinusHttpSession({
          profileId: args.profileId,
          statePath,
          allowRelogin: false,
        });
      }
      return treinusHttpClient;
    }

    if (args.withExecution) {
      const today = new Date();
      const historyWindow = adherenceHistoryWindow({ asOf: toIso(today), maxWeeks: args.weeks });
      const startIso = historyWindow.start_iso;
      const outJson = fromRoot('data', 'analysis', args.athleteId, `treinus-execution-${toIso(today)}.json`);
      const client = await getTreinusHttpClient();
      console.log(`  [treinus-http] execução ${startIso} → ${toIso(today)} ...`);
      const payload = await fetchExecutionJsonHttp({
        client,
        athleteExternalId: treinusPlat.external_id,
        athleteMeta: {
          athleteName: tProfile?.name ?? canonical.full_name,
          athleteCategory: tProfile?.level ?? canonical.level,
        },
        startIso,
        endIso: toIso(today),
        outJsonPath: outJson,
      });
      const aggregated = aggregate(payload.packs || []);
      const adherenceHistory = buildAdherenceHistory({
        asOf: toIso(today),
        plannedItems: payload.planned_items || [],
        doneItems: payload.done_items || [],
        executionRows: aggregated.rows,
        coverage: payload.sheet_coverage,
        maxWeeks: 8,
      });
      cardioAgg = {
        ...aggregated,
        adherenceHistory,
        window: { start: startIso, end: toIso(today) },
      };
    }
    const cardio = cardioSummary(cardioAgg);

    treinusBlock = {
      external_id: treinusPlat.external_id,
      profile: tProfile ? {
        name: tProfile.name, level: tProfile.level, category: tProfile.category,
        coach: tProfile.main_trainer, signup_date: tProfile.signup_date,
        current_plan: tProfile.current_plan,
      } : null,
      macro: cycles.macro || null,
      current_micro: curMicro,
      upcoming_micros: upcoming.slice(0, 8),
      prova,
      cardio,
    };
  }

  const mfitBlock = null;
  const strengthBlock = null;

  // 4. Flags agregadas
  const cardioForFlags = treinusBlock?.cardio;
  const provaForFlags = treinusBlock?.prova;
  const macroForFlags = treinusBlock ? { current_micro: treinusBlock.current_micro } : null;
  const flags = computeFlags({ cardio: cardioForFlags, prova: provaForFlags, macro: macroForFlags });

  // 5. Analysis final
  const analysis = {
    generated_at: new Date().toISOString(),
    profile_id: args.profileId,
    athlete: {
      id: canonical.id,
      full_name: canonical.full_name,
      primary_goal: canonical.primary_goal,
      level: canonical.level,
      platforms: Object.fromEntries(platforms.map((platform) => [platform.platform, {
        external_id: platform.external_id,
        status: platform.status,
        link_confidence: platform.link_confidence,
        link_method: platform.link_method,
        last_synced_at: platform.last_synced_at,
      }])),
    },
    treinus: treinusBlock,
    mfit: mfitBlock,
    strength: strengthBlock,
    flags,
    fingerprint: crypto.createHash('sha1').update(JSON.stringify({ a: args.athleteId, t: toIso(new Date()), w: args.weeks })).digest('hex').slice(0, 12),
  };

  const outPath = args.outPath || fromRoot('data', 'analysis', args.athleteId, `${toIso(new Date())}.json`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(analysis, null, 2));

  console.log(`\n[analyze-athlete] → ${outPath}  (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`);
  console.log('Resumo:');
  if (treinusBlock) console.log(`  Treinus: macro ${treinusBlock.macro?.number} (${treinusBlock.macro?.status}) | prova=${treinusBlock.prova?.source_text || '—'} | micro atual=${treinusBlock.current_micro?.cycle_type || '—'}`);
  if (mfitBlock) console.log(`  MFit: rotina "${mfitBlock.active_routine?.nome}" | ${mfitBlock.active_routine?.n_sessions} sessions | adesão últ ${args.weeks} sem: ${mfitBlock.adherence?.done_days}/${mfitBlock.adherence?.window_days} dias (${mfitBlock.adherence?.pct_of_days}%)`);
  console.log(`  Flags: ${flags.map((f) => `${f.key}=${f.value}`).join(', ')}`);
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectRun) {
  main().catch((err) => { console.error('[analyze-athlete] FATAL:', err.message); if (err.stack) console.error(err.stack); process.exit(1); });
}
