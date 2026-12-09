export function decodeHtmlEntities(s) {
  if (!s) return s;
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ');
}

export function parseBrDate(s) {
  if (!s) return null;
  const m = s.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function extractIdFromHref(href) {
  if (!href) return null;
  const m = href.match(/IdUser=([^&]+)/);
  return m ? m[1] : null;
}

export function parseIndexRowCells(cells) {
  const infoCell = (cells[2] || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const [name, email, signupDateBr, planInfo] = infoCell;
  return {
    rowIndex: (cells[1] || '').trim(),
    name: name || null,
    email: email || null,
    signupDate: parseBrDate(signupDateBr),
    planSummary: planInfo || null,
    level: (cells[4] || '').trim() || null,
    category: (cells[5] || '').trim() || null,
    mainTrainer: (cells[6] || '').trim() || null,
  };
}

export function parseGeneralTab(text) {
  const get = (label) => {
    const re = new RegExp(`${label}\\s*:?\\s*([^\\n]+)`, 'i');
    const m = text.match(re);
    return m ? m[1].trim() : null;
  };
  return {
    name: decodeHtmlEntities(get('Nome')),
    nickname: decodeHtmlEntities(get('Apelido')),
    birthDate: parseBrDate(get('Nascimento')),
    sex: decodeHtmlEntities(get('Sexo')),
    email: decodeHtmlEntities(get('Email')),
    addressStreet: decodeHtmlEntities(get('Endereço')),
    addressComplement: decodeHtmlEntities(get('Complemento')),
    addressDistrict: decodeHtmlEntities(get('Bairro')),
    addressCity: decodeHtmlEntities(get('Cidade')),
    addressState: decodeHtmlEntities(get('Estado')),
    addressCountry: decodeHtmlEntities(get('País')),
    addressZip: decodeHtmlEntities(get('CEP')),
    phonePrimary: decodeHtmlEntities(get('Principal')),
    phoneSecondary: decodeHtmlEntities(get('Secundário')),
    identityDoc: decodeHtmlEntities(get('Identidade')),
    cpf: decodeHtmlEntities(get('CPF')),
    height: decodeHtmlEntities(get('Altura')),
    weight: decodeHtmlEntities(get('Peso')),
  };
}

export function parseTrainersTab(text) {
  const out = { mainTrainer: null, auxiliaryTrainers: [] };
  const mainMatch = text.match(/Treinador principal\s*\n+\s*([^\n\t]+)/i);
  if (mainMatch) out.mainTrainer = mainMatch[1].trim();

  const auxSection = text.split(/Treinadores auxiliares/i)[1];
  if (auxSection) {
    const lines = auxSection.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (line === 'Treinador' || line === '+' || line === '-') continue;
      if (/\(Id\b|Treinus/i.test(line)) break;
      out.auxiliaryTrainers.push(line);
    }
  }
  return out;
}

export function parseBrMoney(s) {
  if (!s) return null;
  const m = s.replace(/\s/g, '').match(/^(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})$/);
  if (!m) return null;
  return parseFloat(`${m[1].replace(/\./g, '')}.${m[2]}`);
}

const BILLING_STATUSES = new Set(['Pago', 'Pendente', 'Cancelado', 'Aberto', 'Vencido', 'Em análise', 'Estornado']);

/**
 * Linhas de moldura do grid DevExpress (cabeçalho e menu de coluna) vêm com recuo profundo de
 * tabs; as linhas de registro começam com espaço e no máximo um tab.
 */
function isBillingFurniture(line) {
  if (/^\t{3,}/.test(line)) return true;
  const text = line.trim();
  return !text
    || text === 'No data to display'
    || /^Page \d+ of/.test(text)
    || /^Tamanho da página/.test(text);
}

function billingCells(line) {
  return String(line || '').split('\t').map((cell) => cell.trim()).filter(Boolean);
}

/**
 * Cada registro ocupa cinco linhas depois da situação: número (com Tipo, quando a grade tem essa
 * coluna), vencimento, valor e desconto, valor líquido, e a linha de pagamento. Registro em aberto
 * não tem a linha de pagamento, então os campos finais ficam nulos.
 */
function billingEntryFrom(status, record) {
  const [idLine, dueLine, valueLine, netLine, paymentLine] = record;
  const idCells = billingCells(idLine);
  const valueCells = billingCells(valueLine);
  const paymentCells = billingCells(paymentLine);
  const payment = parseBrDate(paymentCells[0]) ? paymentCells : [null, ...paymentCells];

  return {
    status,
    number: idCells[0] || null,
    due_date: parseBrDate(billingCells(dueLine)[0]),
    value: parseBrMoney(valueCells[0]),
    discount: parseBrMoney(valueCells[1]) ?? 0,
    net_value: parseBrMoney(billingCells(netLine)[0]),
    payment_date: parseBrDate(payment[0]),
    paid_value: parseBrMoney(payment[1]),
    payment_type: payment[2] || null,
    note: payment[3] || null,
  };
}

export function parseBillingEntries(chunk) {
  if (!chunk) return [];
  const lines = String(chunk).split('\n');
  const out = [];

  for (let i = 0; i < lines.length; i++) {
    if (!BILLING_STATUSES.has(lines[i].trim())) continue;

    const record = [];
    let j = i + 1;
    while (j < lines.length && record.length < 5) {
      if (BILLING_STATUSES.has(lines[j].trim()) || isBillingFurniture(lines[j])) break;
      record.push(lines[j]);
      j += 1;
    }

    out.push(billingEntryFrom(lines[i].trim(), record));
    i = j - 1;
  }

  return out;
}

const FINANCE_SECTIONS = [
  'Valores a pagar',
  'Valores pagos nos ultimos 90 dias',
  'Plano em andamento',
  'Plano vencido',
  'Exibir planos',
  ' (Id',
];

function paymentOrder(entry) {
  return entry.payment_date || entry.due_date || '';
}

const EXPIRED_PLAN = /((?:\[[^\]]*\]\s*)+)(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})/g;

// parsePlanLines devolve só o primeiro plano do layout atual; o histórico e o desligamento precisam de todos os vencidos.
export function parseExpiredPlans(text) {
  const inicio = text.indexOf('Plano vencido');
  if (inicio === -1) return [];
  let secao = text.slice(inicio + 'Plano vencido'.length);
  for (const fim of ['Exibir planos', ' (Id']) {
    const i = secao.indexOf(fim);
    if (i > -1) secao = secao.slice(0, i);
  }
  return [...secao.replace(/\s+/g, ' ').matchAll(EXPIRED_PLAN)].map((m) => ({
    plano: m[1].trim().replace(/^\[Vencido\]\s*/i, ''),
    inicio: parseBrDate(m[2]),
    fim: parseBrDate(m[3]),
  }));
}

export function parseFinancePlans(text) {
  const section = (label) => {
    const start = text.indexOf(label);
    if (start === -1) return null;
    const rest = text.slice(start + label.length);
    let end = rest.length;
    for (const other of FINANCE_SECTIONS) {
      if (other === label) continue;
      const i = rest.indexOf(other);
      if (i > -1 && i < end) end = i;
    }
    return rest.slice(0, end);
  };
  const parsePlanLines = (chunk) => {
    if (!chunk) return [];
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    const out = [];
    for (const line of lines) {
      if (/^(Plano|Início do Plano|Término do Plano|Opção de pagto\.|Cupom de desconto|Situação|Número|Vencimento|Valor|Desconto|Valor líquido|Data do Pagto\.|Valor Pago|Tipo de Pagto\.|Boleto|No data to display|Exibir|Page \d+ of \d+|Tamanho da página)\s*$/i.test(line)) continue;
      if (!/\d{2}\/\d{2}\/\d{4}/.test(line)) continue;
      if (/^(Pago|Pendente|Cancelado|Aberto|Vencido(?!])|Em análise|Estornado)\b/i.test(line)) continue;
      const parts = line.split(/\t+/).map((s) => s.trim());
      if (parts.length < 2) continue;
      const [plan, startDate, endDate, paymentOption, coupon] = parts;
      out.push({
        plan: plan || null,
        start_date: parseBrDate(startDate),
        end_date: parseBrDate(endDate),
        payment_option: paymentOption || null,
        coupon: coupon || null,
      });
    }

    if (!out.length || /^\d{2}\/\d{2}\/\d{4}$/.test(out[0].plan || '')) {
      const compact = chunk.replace(/\s+/g, ' ').trim();
      const modern = compact.match(
        /((?:\[[^\]]+\])+?)\s+(\d{2}\/\d{2}\/\d{4})(?:\s+(\d{2}\/\d{2}\/\d{4}))?\s*(.*?)(?=\s+Situação\b|$)/i,
      );
      if (modern) {
        return [{
          plan: modern[1],
          start_date: parseBrDate(modern[2]),
          end_date: parseBrDate(modern[3]),
          payment_option: modern[4].trim() || null,
          coupon: null,
        }];
      }
    }
    return out;
  };

  const currentChunk = section('Plano em andamento');
  const current = parsePlanLines(currentChunk);
  const vencidos = parseExpiredPlans(text);
  const expired = vencidos.length
    ? vencidos.map((p) => ({ plan: p.plano, start_date: p.inicio, end_date: p.fim, payment_option: null, coupon: null }))
    : parsePlanLines(section('Plano vencido'));

  const billing = parseBillingEntries(currentChunk);
  const paid = parseBillingEntries(section('Valores pagos nos ultimos 90 dias'));
  const due = parseBillingEntries(section('Valores a pagar'));

  const lastPayment = [...paid, ...billing]
    .filter((entry) => entry.status === 'Pago')
    .sort((a, b) => paymentOrder(b).localeCompare(paymentOrder(a)))[0] || null;
  const planValue = lastPayment
    ? lastPayment.net_value ?? lastPayment.paid_value ?? lastPayment.value
    : null;

  const currentPlan = current[0]
    ? { ...current[0], value: planValue, billing_entries: billing }
    : null;

  return {
    currentPlan,
    additionalCurrentPlans: current.slice(1),
    expiredPlans: expired,
    planValue,
    lastPayment,
    hasBilling: Boolean(paid.length || billing.length || due.length),
  };
}

export function normalizeCommercialPlan(planName) {
  if (!planName) return null;
  const lower = planName.toLowerCase();
  if (lower.includes('explorer')) return 'Explorer';
  if (lower.includes('summit')) return 'Summit';
  if (lower.includes('elite')) return 'Elite';
  if (lower.includes('essential')) return 'Essential';
  if (lower.includes('advance')) return 'Advance';
  return planName.trim();
}

export function computeAge(birthDateIso) {
  if (!birthDateIso) return null;
  const birth = new Date(`${birthDateIso}T12:00:00`);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age -= 1;
  return age;
}

export function parseFormPage(html) {
  const text = htmlToInnerText(html);
  const filled = !/não preenchido|nao preenchido|pendente de preenchimento/i.test(text)
    && !/formul[aá]rio.*(n[aã]o|ainda n[aã]o)/i.test(text);

  const fields = {};
  const pairs = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < pairs.length - 1; i++) {
    const line = pairs[i];
    if (line.length > 80 || line.length < 3) continue;
    if (/^(Sim|Não|Nao|Sim,|Não,)$/i.test(pairs[i + 1])) {
      fields[line] = pairs[i + 1];
      i += 1;
    }
  }

  const hasContent = Object.keys(fields).length > 3
    || /prova|objetivo|les[aã]o|volume|trilha|esteira|disponib/i.test(text);

  return {
    filled: filled && hasContent,
    fields,
    rawText: text.slice(0, 12000),
  };
}

function htmlToInnerText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export function slugifyName(name) {
  if (!name) return 'atleta-sem-nome';
  const decoded = decodeHtmlEntities(name);
  return decoded
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'atleta-sem-nome';
}
