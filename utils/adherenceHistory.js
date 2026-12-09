/** Adapter puro da janela Treinus para observações semanais comparáveis de aderência em km. */

function isoDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(String(value || ''));
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function dateValue(iso) {
  const value = isoDate(iso);
  if (!value) return null;
  const [year, month, day] = value.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / 86400000;
}

function isoFromValue(value) {
  return new Date(value * 86400000).toISOString().slice(0, 10);
}

function addDays(iso, days) {
  const value = dateValue(iso);
  return value == null ? null : isoFromValue(value + days);
}

function weekStart(iso) {
  const value = dateValue(iso);
  if (value == null) return null;
  const day = new Date(value * 86400000).getUTCDay() || 7;
  return isoFromValue(value - (day - 1));
}

function positiveNumber(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function finiteNumber(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function overlapsWeek(gap, start, end) {
  const from = isoDate(gap?.from);
  const to = isoDate(gap?.to);
  return Boolean(from && to && from <= end && to >= start);
}

function idOf(value) {
  return value == null || value === '' ? null : String(value);
}

function planKey(id, plannedDate) {
  return `${id}::${plannedDate}`;
}

export function adherenceHistoryWindow({ asOf, maxWeeks = 8 } = {}) {
  const windowWeeks = Math.min(8, Math.max(1, Number(maxWeeks) || 8));
  const currentWeekStart = weekStart(asOf);
  if (!currentWeekStart) throw new Error('asOf precisa ser data ISO válida');
  return {
    start_iso: addDays(currentWeekStart, -7 * windowWeeks),
    end_iso: isoDate(asOf),
    current_week_start: currentWeekStart,
    last_closed_week_end: addDays(currentWeekStart, -1),
    max_weeks: windowWeeks,
  };
}

export function buildAdherenceHistory({
  asOf,
  plannedItems = [],
  doneItems = [],
  executionRows = [],
  coverage = null,
  maxWeeks = 8,
} = {}) {
  const window = adherenceHistoryWindow({ asOf, maxWeeks });
  const windowWeeks = window.max_weeks;
  const currentWeekStart = window.current_week_start;
  const oldestWeekStart = window.start_iso;
  const weekMap = new Map();
  const seenPlans = new Set();
  const openWeeks = new Set();
  let missingPlanId = 0;
  let timeOnlyPlans = 0;

  for (const plan of plannedItems || []) {
    const plannedDate = isoDate(plan?.plannedDate ?? plan?.date);
    if (!plannedDate) continue;
    const start = weekStart(plannedDate);
    if (start >= currentWeekStart) {
      openWeeks.add(start);
      continue;
    }
    if (start < oldestWeekStart) continue;
    const id = idOf(plan?.idExercise ?? plan?.id_exercise_plan);
    if (!id) {
      missingPlanId += 1;
      continue;
    }
    const uniqueKey = planKey(id, plannedDate);
    if (seenPlans.has(uniqueKey)) continue;
    seenPlans.add(uniqueKey);
    const week = weekMap.get(start) || {
      week_start: start,
      week_end: addDays(start, 6),
      distance_plans: [],
      time_only_plan_ids: [],
    };
    const plannedKm = positiveNumber(plan?.plannedKm ?? plan?.planned_km);
    if (plannedKm == null) {
      week.time_only_plan_ids.push(id);
      timeOnlyPlans += 1;
    } else {
      week.distance_plans.push({ id, planned_date: plannedDate, planned_km: plannedKm });
    }
    weekMap.set(start, week);
  }

  const planByKey = new Map();
  for (const week of weekMap.values()) {
    for (const plan of week.distance_plans) planByKey.set(planKey(plan.id, plan.planned_date), week);
  }

  const reconciledDoneByKey = new Map();
  let unplannedDoneExcluded = 0;
  let unmatchedDoneExcluded = 0;
  for (const done of doneItems || []) {
    const id = idOf(done?.idExercise ?? done?.id_exercise_plan);
    const plannedDate = isoDate(done?.plannedDate ?? done?.planned_date);
    if (!id || !plannedDate) {
      unplannedDoneExcluded += 1;
      continue;
    }
    const key = planKey(id, plannedDate);
    if (!planByKey.has(key)) {
      unmatchedDoneExcluded += 1;
      continue;
    }
    const entries = reconciledDoneByKey.get(key) || [];
    entries.push(done);
    reconciledDoneByKey.set(key, entries);
  }

  const rowsByKey = new Map();
  for (const row of executionRows || []) {
    const id = idOf(row?.id_exercise_plan);
    const plannedDate = isoDate(row?.planned_date);
    if (!id || !plannedDate) continue;
    const key = planKey(id, plannedDate);
    if (!planByKey.has(key)) continue;
    const rows = rowsByKey.get(key) || [];
    rows.push(row);
    rowsByKey.set(key, rows);
  }

  const observations = [];
  const unknownWeeks = [];
  for (const week of [...weekMap.values()].sort((left, right) => (
    left.week_start.localeCompare(right.week_start)
  ))) {
    if (!week.distance_plans.length) continue;
    if ((coverage?.gaps || []).some((gap) => overlapsWeek(gap, week.week_start, week.week_end))) {
      unknownWeeks.push({ week_start: week.week_start, reason: 'sheet_coverage_gap', plan_ids: [] });
      continue;
    }
    const missingDoneDistance = [];
    let completedKm = 0;
    const completedPlanIds = [];
    let rescheduledDoneCount = 0;
    for (const plan of week.distance_plans) {
      const key = planKey(plan.id, plan.planned_date);
      const dones = reconciledDoneByKey.get(key) || [];
      if (!dones.length) continue;
      const rows = rowsByKey.get(key) || [];
      const realized = rows.map((row) => finiteNumber(row.real_km));
      if (!realized.length || realized.some((value) => value == null)) {
        missingDoneDistance.push(plan.id);
        continue;
      }
      completedKm += realized.reduce((sum, value) => sum + value, 0);
      completedPlanIds.push(plan.id);
      rescheduledDoneCount += dones.filter((done) => (
        done.wasRescheduled === true
          || (isoDate(done.date) && isoDate(done.date) !== plan.planned_date)
      )).length;
    }
    if (missingDoneDistance.length) {
      unknownWeeks.push({
        week_start: week.week_start,
        reason: 'done_without_realized_distance',
        plan_ids: missingDoneDistance.sort(),
      });
      continue;
    }
    const plannedKm = week.distance_plans.reduce((sum, plan) => sum + plan.planned_km, 0);
    observations.push({
      week_start: week.week_start,
      week_end: week.week_end,
      planned_km: round2(plannedKm),
      completed_km: round2(completedKm),
      planned_plan_ids: week.distance_plans.map(({ id }) => id).sort(),
      completed_plan_ids: completedPlanIds.sort(),
      excluded_time_only_plan_ids: week.time_only_plan_ids.sort(),
      rescheduled_done_count: rescheduledDoneCount,
      source: 'treinus_sheet_window+treinus_execution_done',
    });
  }

  return {
    schema_version: 'adherence-history.v1',
    observations,
    meta: {
      as_of: isoDate(asOf),
      max_weeks: windowWeeks,
      oldest_week_start: oldestWeekStart,
      current_week_start: currentWeekStart,
      last_closed_week_end: window.last_closed_week_end,
      coverage: coverage || null,
      time_only_plans_excluded: timeOnlyPlans,
      missing_plan_id_excluded: missingPlanId,
      unplanned_done_excluded: unplannedDoneExcluded,
      unmatched_done_excluded: unmatchedDoneExcluded,
      current_or_open_weeks_excluded: openWeeks.size,
      unknown_weeks: unknownWeeks,
    },
  };
}
