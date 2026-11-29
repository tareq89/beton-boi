// Checks the sops files against what a DEPLOY needs, before you push. `yarn config:check` only
// checks what the app needs to boot; the deploy preflight (infra/ansible/tasks/preflight.yml)
// also demands smoke, cockpit, edge and ops keys. This reads those lists from preflight.yml itself
// (so they cannot drift) plus the `${VAR:?}` keys of deploy/compose.*.yml, and prints key NAMES only.
//   node scripts/check-deploy-secrets.mjs [prod staging demo edge ops]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const yaml = createRequire(import.meta.url)('js-yaml');
const stacks = process.argv.length > 2 ? process.argv.slice(2) : ['prod', 'staging', 'demo', 'edge', 'ops'];

const tasks = yaml.load(readFileSync(join(root, 'infra/ansible/tasks/preflight.yml'), 'utf8'));
const vars = (name) => {
  const t = tasks.find((x) => x.name === name);
  if (!t?.vars) throw new Error(`preflight.yml: task "${name}" with vars not found`);
  return t.vars;
};
const s = vars('Step is the settings of this stack');
const e = vars('Check the edge settings');
// The Jinja in required_by_stack is mirrored below; fail loudly if someone changes its shape.
const expectKeys = ['smoke_keys', 'staging_smoke_keys', 'cockpit_keys', 'required_by_stack'];
for (const k of expectKeys) if (!s[k]) throw new Error(`preflight.yml: ${k} missing`);
const tmpl = s.required_by_stack;
// Whole-expression match: an extra term (e.g. `+ extra_keys`) would be silently ignored below.
const shapeOk =
  /^\{\{ smoke_keys \+ cockpit_keys \+ \['ROOT_DOMAIN'\] \}\}$/.test(tmpl.prod.trim()) &&
  /^\{\{ smoke_keys \+ staging_smoke_keys \+ cockpit_keys \+ \['BACKUP_AGE_PRIVATE_KEY', 'ROOT_DOMAIN'\] \}\}$/.test(tmpl.staging.trim());
if (!shapeOk) throw new Error('preflight.yml required_by_stack changed shape: update scripts/check-deploy-secrets.mjs');
const lit = (str) => [...str.matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]);
const required = {
  prod: [...s.smoke_keys, ...s.cockpit_keys, ...lit(tmpl.prod)],
  staging: [...s.smoke_keys, ...s.staging_smoke_keys, ...s.cockpit_keys, ...lit(tmpl.staging)],
  demo: tmpl.demo,
  edge: [...e.edge_domain_keys, 'GHCR_PULL_USER', 'GHCR_PULL_TOKEN'],
  ops: tmpl.ops,
};
// `${VAR:?}` in compose stops `docker compose`. Deploy-derived values are written by the deploy.
const derived = new Set(['APP_VERSION', 'ENV_NAME', 'PG_TLS_DIR', 'EDGE_DIR', 'OPS_DIR', 'LANDING_VERSION']);
const composeKeys = (f) =>
  [...readFileSync(join(root, 'deploy', f), 'utf8').matchAll(/\$\{([A-Z0-9_]+):\?/g)].map((m) => m[1]).filter((k) => !derived.has(k));
for (const st of ['prod', 'staging', 'demo']) required[st].push(...composeKeys('compose.stack.yml'));
required.edge.push(...composeKeys('compose.edge.yml'));

let bad = 0;
for (const st of stacks) {
  let env;
  try {
    env = JSON.parse(execFileSync('sops', ['-d', '--input-type', 'dotenv', '--output-type', 'json', join(root, `infra/secrets/${st}.enc.env`)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch {
    console.log(`${st}: cannot decrypt`);
    bad++;
    continue;
  }
  // Like preflight: no EDGE_MODE means tunnel; an explicit value must be tunnel or direct.
  const mode = String(env.EDGE_MODE ?? '').trim() || 'tunnel';
  const badMode = st === 'edge' && !['tunnel', 'direct'].includes(mode);
  const modeKeys = st !== 'edge' ? [] : mode === 'direct' ? ['BASIC_AUTH_HTPASSWD', 'LETSENCRYPT_EMAIL'] : e.edge_tunnel_keys;
  const missing = [...new Set([...required[st], ...modeKeys])].filter((k) => !String(env[k] ?? '').trim());
  if (badMode) console.log(`${st}: EDGE_MODE must be tunnel or direct`);
  console.log(`${st}: ${missing.length ? 'MISSING ' + missing.join(' ') : 'ok'}`);
  bad += missing.length + (badMode ? 1 : 0);
}
process.exit(bad ? 1 : 0);
