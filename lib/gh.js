// Thin wrapper over the gh CLI. Every GitHub call in hack-setup goes through `gh api`.
import { spawnSync } from 'node:child_process';

export class GhError extends Error {
  constructor(args, res) {
    super(`gh ${args.join(' ')} failed: ${(res.stderr || res.stdout || '').trim().split('\n')[0]}`);
    this.stderr = res.stderr;
    this.status = res.status;
  }
}

export function gh(args, { input } = {}) {
  const res = spawnSync(process.env.HACK_GH || 'gh', args, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.error) throw new Error(`cannot run gh: ${res.error.message}. Install it from https://cli.github.com`);
  return res;
}

export function api(path, { method, body, jq, paginate } = {}) {
  const args = ['api'];
  if (method) args.push('-X', method);
  if (paginate) args.push('--paginate');
  args.push(path);
  if (jq) args.push('--jq', jq);
  if (body !== undefined) args.push('--input', '-');
  const res = gh(args, { input: body !== undefined ? JSON.stringify(body) : undefined });
  if (res.status !== 0) throw new GhError(args, res);
  if (jq) return res.stdout;
  const out = res.stdout.trim();
  return out ? JSON.parse(out) : null;
}

// Paginated list as an array of objects (one compact JSON object per line from gh's jq).
export function list(path, jq = '.[]') {
  const sep = path.includes('?') ? '&' : '?';
  const out = api(`${path}${/per_page=/.test(path) ? '' : sep + 'per_page=100'}`, { paginate: true, jq: `${jq} | tojson` });
  return out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

export function graphql(query, vars = {}) {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [k, v] of Object.entries(vars)) args.push(typeof v === 'number' ? '-F' : '-f', `${k}=${v}`);
  const res = gh(args);
  if (res.status !== 0) throw new GhError(args, res);
  return JSON.parse(res.stdout);
}
