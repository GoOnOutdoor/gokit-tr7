import { getStatePath } from './sessionManager.js';
import {
  detectZoneModel,
  encodeTreinusTokenOnce,
  ensureTreinusHttpSession,
  fetchAthleteThresholdsHttp,
  fetchAthleteZonesHttp,
  fetchSheetDataHttp,
  resolveSheetTokenHttp,
} from './treinusHttp.js';

const MACRO_ROUTE = '/Private/Coach/AthleteMacroGrid.aspx';

function decodeHtml(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function plainCell(value) {
  return decodeHtml(
    String(value || '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/\s+/g, ' ').trim();
}

function cellsFromRow(rowHtml) {
  return [...String(rowHtml || '').matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
    .map((match) => plainCell(match[1]));
}

function parseBrDate(value) {
  const match = String(value || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : null;
}

function headerValue(html, labelNumber) {
  const pattern = new RegExp(
    `id="[^"]*FormMacroEdit_ASPxLabel${labelNumber}"[^>]*>([\\s\\S]*?)<\\/span>`,
    'i',
  );
  return plainCell(html.match(pattern)?.[1] || '');
}

function hiddenValue(html, idSuffix) {
  const pattern = new RegExp(`id="[^"]*${idSuffix}"[^>]*value="([^"]*)"`, 'i');
  return decodeHtml(html.match(pattern)?.[1] || '').trim() || null;
}

export function parseMacroGridHtml(html) {
  if (!String(html || '').includes('gridMacro_DXMainTable')) {
    throw new Error('Treinus live sem grid de macrociclos');
  }

  const macroRows = [...html.matchAll(/id="[^"]*gridMacro_DXDataRow\d+"[^>]*>([\s\S]*?)<\/tr>/gi)];
  const macros = macroRows.map((match) => {
    const cells = cellsFromRow(match[1]);
    return {
      macro_number: Number(cells[0]),
      start_date: parseBrDate(cells[1]),
      end_date: parseBrDate(cells[2]),
    };
  }).filter((macro) => macro.macro_number && macro.start_date && macro.end_date);

  const currentNumber = Number(headerValue(html, 1));
  const current = {
    macro_number: currentNumber,
    start_date: parseBrDate(headerValue(html, 2)),
    end_date: parseBrDate(headerValue(html, 3)),
    status: headerValue(html, 4) || null,
    orientation: headerValue(html, 5) || null,
  };

  const microRows = [...html.matchAll(/id="[^"]*gridMicro_DXDataRow\d+"[^>]*>([\s\S]*?)<\/tr>/gi)];
  const micros = microRows.map((match, position) => {
    const cells = cellsFromRow(match[1]);
    return {
      micro_number: Number(cells[1]),
      cycle_type: cells[2] || null,
      start_date: parseBrDate(cells[3]),
      end_date: parseBrDate(cells[4]),
      sheet_status: cells[5] || null,
      event_marker: null,
      position,
    };
  }).filter((micro) => micro.micro_number && micro.start_date && micro.end_date);

  if (!current.macro_number || !current.start_date || !current.end_date) {
    throw new Error('Treinus live retornou cabeçalho de macro incompleto');
  }
  if (!micros.length) throw new Error(`Macrociclo ${current.macro_number} sem microciclos legíveis`);

  return {
    athlete_name: hiddenValue(html, 'hfCurrentUserName'),
    id_athlete_numeric: hiddenValue(html, 'hfCurrentIdAthlete'),
    macros,
    current_macro: current,
    micros,
  };
}

export function findLiveMicro(snapshot, weekStart) {
  return (snapshot?.cycles?.micros || []).find(
    (micro) => micro.start_date <= weekStart && weekStart <= micro.end_date,
  ) || null;
}

function isoDateOf(value) {
  if (value == null || value === '') return null;
  const raw = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
}

/**
 * O grid de macrociclos não aceita período: ele devolve o macro que o Treinus considera corrente,
 * que pode estar encerrado. Quando isso acontece, nenhum micro da grade cobre hoje e o motor
 * ficava com `current_micro: null` — sem saber se o atleta não tem microciclo ou se a leitura
 * pegou o bloco errado. A planilha é lida ancorada em hoje, então ela tem a resposta.
 */
export function microFromSheetData(sheetData, iso) {
  const pv = sheetData?.PeriodizationView || {};
  for (const row of [...(pv.Micros || []), ...(pv.Weeks || [])]) {
    if (!row || typeof row !== 'object') continue;
    const start = isoDateOf(row.StartDate ?? row.Start ?? row.DataInicio);
    const end = isoDateOf(row.EndDate ?? row.Finish ?? row.End ?? row.DataFim);
    if (!start || !end || start > iso || iso > end) continue;
    const cycleType = row.CycleType ?? row.Type ?? row.MicroType ?? null;
    const microNumber = row.MicroNumber ?? row.Number ?? null;
    return {
      micro_number: microNumber != null ? Number(microNumber) : null,
      cycle_type: cycleType && String(cycleType).trim() ? String(cycleType).trim() : null,
      start_date: start,
      end_date: end,
      sheet_status: null,
      event_marker: null,
      position: null,
    };
  }
  return null;
}

/** Micro corrente com procedência declarada. Ausência vira `microcycle_unknown`, nunca `null` mudo. */
export function resolveCurrentMicro({ micros, sheetData, todayIso }) {
  const fromGrid = (micros || []).find(
    (micro) => micro.start_date <= todayIso && todayIso <= micro.end_date,
  );
  if (fromGrid) return { micro: fromGrid, source: 'macro_grid', microcycle_unknown: false };
  const fromSheet = microFromSheetData(sheetData, todayIso);
  if (fromSheet) return { micro: fromSheet, source: 'sheet_periodization', microcycle_unknown: false };
  return { micro: null, source: null, microcycle_unknown: true };
}

export async function fetchLiveTreinusSnapshot({
  profileId,
  userToken,
  date,
  includeZones = true,
  allowMissingMacro = false,
}) {
  if (!userToken) throw new Error('Atleta sem token Treinus canônico');
  const statePath = getStatePath('treinus', profileId);
  const client = await ensureTreinusHttpSession({
    profileId,
    statePath,
  });
  const sheetToken = await resolveSheetTokenHttp(client, userToken);
  const encoded = encodeTreinusTokenOnce(sheetToken);
  let cycles;
  try {
    const macroResponse = await client.getHtml(`${MACRO_ROUTE}?IdAthlete=${encoded}`);
    if (macroResponse.status !== 200) throw new Error(`AthleteMacroGrid HTTP ${macroResponse.status}`);
    cycles = parseMacroGridHtml(macroResponse.text);
  } catch (error) {
    if (!allowMissingMacro || error.code !== 'TREINUS_MACRO_ABSENT') throw error;
    cycles = { macros: [], current_macro: null, micros: [], macro_absent: true };
  }

  const sheetData = await fetchSheetDataHttp(client, {
    sheetToken,
    date: date || new Date().toISOString().slice(0, 10),
  });
  const idAthleteNumeric = Number(sheetData.Athlete?.IdAthlete || cycles.id_athlete_numeric);
  if (!idAthleteNumeric) throw new Error('Treinus live sem IdAthlete numérico');

  let zonesByName = {};
  let thresholds = null;
  let zoneModel = null;
  let zoneMethod = null;
  if (includeZones) {
    const [zoneResponse, thresholdResponse] = await Promise.all([
      fetchAthleteZonesHttp(client, idAthleteNumeric, 1),
      fetchAthleteThresholdsHttp(client, idAthleteNumeric),
    ]);
    zonesByName = zoneResponse.zonesByName;
    thresholds = thresholdResponse.thresholds;
    zoneModel = detectZoneModel(zonesByName);
    const zoneCatalog = (zoneResponse.profileDto?.TrainingZones || []).find(
      (item) => Number(item.IdTrainingZone)
        === Number(zoneResponse.athleteZoneSet?.IdTrainingZone),
    );
    zoneMethod = zoneCatalog?.Name || null;
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  const resolvedMicro = resolveCurrentMicro({ micros: cycles.micros, sheetData, todayIso });

  return {
    captured_at: new Date().toISOString(),
    source: 'treinus-live-http',
    profile_id: profileId,
    user_token: userToken,
    sheet_token: sheetToken,
    id_athlete_numeric: idAthleteNumeric,
    athlete_name: sheetData.Athlete?.Name || cycles.athlete_name,
    zone_model: zoneModel,
    zone_method: zoneMethod,
    zones: Object.fromEntries(Object.entries(zonesByName).map(([name, zone]) => [name, {
      id: zone.Id,
      name: zone.Name,
      speed_percent_min: zone.SpeedPercentMin,
      speed_percent_max: zone.SpeedPercentMax,
      hr_percent_min: zone.HRPercentMin,
      hr_percent_max: zone.HRPercentMax,
    }])),
    thresholds,
    cycles: {
      ...cycles,
      current_micro: resolvedMicro.micro,
      current_micro_source: resolvedMicro.source,
      microcycle_unknown: resolvedMicro.microcycle_unknown,
    },
  };
}
