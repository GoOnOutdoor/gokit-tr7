const ROOT_HELP = `CLI operacional

Uso:
  kit athletes list [--query=<nome>] [--limit=<n>] [--profile-id=<uuid>] [--json]
  kit query --text="pedido em português" [--plan-only] [--profile-id=<uuid>] [--json]
  kit query catalog
  kit validate <running|strength> <artefato> [--json]
  kit doctor [--platform=all|treinus|mfit] [--profile-id=<uuid>] [--json]
  kit api serve

Prescrição:
  npm run motor:corrida -- <contexto|validar|publicar>
  npm run motor:forca -- <contexto|validar|publicar|apagar-rotinas>

Ajuda por grupo:
  kit <grupo> --help`;

const GROUP_HELP = Object.freeze({
  query: 'Uso: kit query --text="pedido" [--plan-only] [--profile-id=<uuid>] [--json]\nCatálogo: kit query catalog\nSomente leitura. Datas explícitas: YYYY-MM-DD. Filtro de status usa o cadastro central.',
  athletes: `Uso: kit athletes list [--query=<nome>] [--limit=<n>] [--profile-id=<uuid>] [--json]`,
  validate: `Uso:
  kit validate running <artefato> [--publication]
  kit validate strength <artefato> [--publication]`,
  doctor: 'Uso: kit doctor [--platform=all|treinus|mfit] [--profile-id=<uuid>] [--json]',
  api: 'Uso: kit api serve',
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export class CliError extends Error {
  constructor(code, message, { nextAction } = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.nextAction = nextAction || null;
  }
}

function optionValue(argv, name) {
  const prefix = `--${name}=`;
  const inline = argv.find((argument) => argument.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

function hasFlag(argv, name) {
  return argv.includes(`--${name}`)
    || argv.some((argument) => argument.startsWith(`--${name}=`));
}

function withoutFlag(argv, name) {
  const output = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === `--${name}`) continue;
    if (argument.startsWith(`--${name}=`)) continue;
    output.push(argument);
  }
  return output;
}

function isHelp(argv) {
  return argv.includes('--help') || argv.includes('-h');
}

export function resolveProfileId(argv, env = process.env, { required = true } = {}) {
  const explicit = optionValue(argv, 'profile-id');
  if (explicit) {
    if (!UUID_RE.test(explicit)) {
      throw new CliError('invalid_profile_id', '--profile-id deve ser um UUID válido.');
    }
    return explicit;
  }

  const mfit = String(env.MFIT_PROFILE_ID || '').trim();
  const treinus = String(env.TREINUS_PROFILE_ID || '').trim();
  if (mfit && treinus && mfit !== treinus) {
    throw new CliError(
      'profile_id_conflict',
      'MFIT_PROFILE_ID e TREINUS_PROFILE_ID são diferentes. Informe --profile-id explicitamente.',
      { nextAction: 'kit doctor --profile-id=<uuid>' },
    );
  }
  const resolved = mfit || treinus;
  if (resolved) {
    if (!UUID_RE.test(resolved)) {
      throw new CliError(
        'invalid_profile_id',
        'MFIT_PROFILE_ID/TREINUS_PROFILE_ID deve ser um UUID válido.',
      );
    }
    return resolved;
  }
  if (!required) return null;
  throw new CliError(
    'profile_id_required',
    'Informe --profile-id=<uuid> ou configure MFIT_PROFILE_ID/TREINUS_PROFILE_ID no .env.',
    { nextAction: 'kit doctor --profile-id=<uuid>' },
  );
}

function commandResult(command, data, nextAction = null) {
  return { ok: true, command, data, next_action: nextAction };
}

function positiveLimit(value) {
  if (value == null) return 50;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new CliError('invalid_limit', '--limit deve ser um inteiro entre 1 e 100.');
  }
  return parsed;
}

function platformValue(argv) {
  const platform = optionValue(argv, 'platform') || 'all';
  if (!['all', 'treinus', 'mfit'].includes(platform)) {
    throw new CliError('invalid_platform', '--platform deve ser all, treinus ou mfit.');
  }
  return platform;
}

async function executeQuery(action, rest, env, adapters) {
  if (action === 'catalog') return commandResult('query catalog', await adapters.queryCatalog());
  const args = [action, ...rest].filter(Boolean);
  const prompt = optionValue(args, 'text');
  if (!prompt?.trim()) throw new CliError('query_input_required', 'Informe --text="pedido de consulta".');
  const data = await adapters.queryData({
    prompt, profileId: resolveProfileId(args, env), planOnly: hasFlag(args, 'plan-only'),
  });
  return { ...commandResult('query', data), ok: data.status !== 'partial' };
}

export async function executeCli(argv, { env = process.env, adapters }) {
  const json = hasFlag(argv, 'json');
  const clean = withoutFlag(argv, 'json');
  const [group, action, ...rest] = clean;

  if (!group || group === 'help' || isHelp(clean)) {
    const requestedGroup = group === 'help' ? action : group;
    const help = GROUP_HELP[requestedGroup] || ROOT_HELP;
    return { json, result: commandResult('help', { help }) };
  }

  let result;
  if (group === 'query') {
    result = await executeQuery(action, rest, env, adapters);
  } else if (group === 'athletes') {
    if (action !== 'list') {
      throw new CliError('unknown_action', 'Use: kit athletes list.');
    }
    const profileId = resolveProfileId(rest, env);
    const data = await adapters.athletesList({
      profileId,
      query: optionValue(rest, 'query') || optionValue(rest, 'search') || '',
      limit: positiveLimit(optionValue(rest, 'limit')),
    });
    result = commandResult('athletes list', data);
  } else if (group === 'validate') {
    if (!['running', 'strength'].includes(action)) {
      throw new CliError('unknown_action', 'Use: kit validate running|strength <artefato>.');
    }
    if (!rest.some((argument) => !argument.startsWith('--'))) {
      throw new CliError('artifact_required', 'Informe o caminho do artefato para validar.');
    }
    const data = await adapters.validate(action, rest);
    result = commandResult(`validate ${action}`, data);
  } else if (group === 'doctor') {
    const doctorArgs = [action, ...rest].filter(Boolean);
    const profileId = resolveProfileId(doctorArgs, env, { required: false });
    const data = await adapters.doctor({
      profileId,
      platform: platformValue(doctorArgs),
      env,
    });
    result = {
      ...commandResult('doctor', data, data.next_action || null),
      ok: data.ok,
    };
  } else if (group === 'api' && action === 'serve') {
    const data = await adapters.apiServe();
    result = commandResult('api serve', data);
  } else {
    throw new CliError(
      'unknown_command',
      `Comando desconhecido: ${[group, action].filter(Boolean).join(' ')}.`,
      { nextAction: 'kit --help' },
    );
  }

  return { json, result };
}

export { GROUP_HELP, ROOT_HELP };
