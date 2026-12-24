// Fails when any registry package in a lockfile was published less than --days ago.
// Usage: node src/check-lockfile-age.ts [--days 7] [--registry URL] [--base old-lockfile]
//        [--exclude '@acme/*'] <lockfile>
// Reads package-lock.json, pnpm-lock.yaml, yarn.lock (Yarn 2+) and bun.lock.
import { appendFileSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';

export type Entry = { name: string; version: string };
export type Skipped = { spec: string; reason: string };
export type Parsed = { entries: Entry[]; skipped: Skipped[] };

// Anything that isn't name@version from a registry: git, a tarball URL, a path, a workspace.
const NOT_REGISTRY =
  /^(git\+|git:|github:|gitlab:|bitbucket:|https?:|file:|link:|workspace:|portal:|patch:|exec:)/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function splitSpec(spec: string): [string, string] {
  const at = spec.indexOf('@', 1);
  return at === -1 ? [spec, ''] : [spec.slice(0, at), spec.slice(at + 1)];
}

function add(out: Parsed, spec: string, name: string, version: string) {
  if (NOT_REGISTRY.test(version)) out.skipped.push({ spec, reason: version.split(':')[0] });
  else if (!SEMVER.test(version)) out.skipped.push({ spec, reason: 'not a registry version' });
  else out.entries.push({ name, version });
}

function npmLock(text: string): Parsed {
  const out: Parsed = { entries: [], skipped: [] };
  const lock = JSON.parse(text) as { packages?: Record<string, Record<string, unknown>> };
  for (const [path, pkg] of Object.entries(lock.packages ?? {})) {
    if (path === '' || pkg.link) continue;
    const name = (pkg.name as string) ?? path.slice(path.lastIndexOf('node_modules/') + 13);
    const resolved = String(pkg.resolved ?? '');
    if (resolved && !resolved.includes('/-/')) {
      out.skipped.push({ spec: `${name}@${resolved}`, reason: resolved.split(':')[0] });
      continue;
    }
    add(out, `${name}@${pkg.version}`, name, String(pkg.version ?? ''));
  }
  return out;
}

function pnpmLock(text: string): Parsed {
  const out: Parsed = { entries: [], skipped: [] };
  const section = text.split(/^packages:\s*$/m)[1]?.split(/^\S/m)[0] ?? '';
  for (const line of section.split('\n')) {
    const key = line.match(/^ {2}(\S.*):$/)?.[1];
    if (!key) continue;
    const spec = key.replace(/^'|'$/g, '').replace(/\(.*$/, '');
    const [name, version] = splitSpec(spec);
    add(out, spec, name, version);
  }
  return out;
}

function yarnLock(text: string): Parsed {
  const out: Parsed = { entries: [], skipped: [] };
  for (const m of text.matchAll(/^ {2}resolution: "(.+)"$/gm)) {
    const [name, rest] = splitSpec(m[1]);
    if (rest.startsWith('npm:'))
      add(out, m[1], name, rest.slice(4).split('::')[0]); // ::__archiveUrl=…
    else if (!rest.startsWith('workspace:'))
      out.skipped.push({ spec: m[1], reason: rest.split(':')[0] });
  }
  return out;
}

function bunLock(text: string): Parsed {
  const out: Parsed = { entries: [], skipped: [] };
  const lock = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1')) as {
    packages?: Record<string, unknown[]>;
  };
  for (const value of Object.values(lock.packages ?? {})) {
    const spec = String(value[0]);
    const [name, version] = splitSpec(spec);
    if (version.startsWith('workspace:')) continue;
    add(out, spec, name, version);
  }
  return out;
}

export function parseLockfile(file: string, text: string): Parsed {
  const name = basename(file);
  if (name === 'package-lock.json' || name === 'npm-shrinkwrap.json') return npmLock(text);
  if (name === 'pnpm-lock.yaml') return pnpmLock(text);
  if (name === 'yarn.lock') return yarnLock(text);
  if (name === 'bun.lock') return bunLock(text);
  throw new Error(`Unknown lockfile: ${file}`);
}

const glob = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

// #region check
export type Young = Entry & { published: string; hours: number };

export async function findYoung(
  entries: Entry[],
  {
    days,
    registry,
    exclude = [],
    now = Date.now(),
  }: { days: number; registry: string; exclude?: string[]; now?: number },
): Promise<{ young: Young[]; checked: number }> {
  const skip = exclude.map(glob);
  const todo = entries.filter((e) => !skip.some((re) => re.test(e.name)));
  const names = [...new Set(todo.map((e) => e.name))];
  const times = new Map<string, Record<string, string>>();
  for (let i = 0; i < names.length; i += 16) {
    await Promise.all(
      names.slice(i, i + 16).map(async (name) => {
        const res = await fetch(`${registry.replace(/\/$/, '')}/${name.replace('/', '%2f')}`);
        if (!res.ok) throw new Error(`${name}: registry answered ${res.status}`);
        times.set(name, ((await res.json()) as { time?: Record<string, string> }).time ?? {});
      }),
    );
  }
  const young: Young[] = [];
  for (const e of todo) {
    const published = times.get(e.name)?.[e.version];
    if (!published) throw new Error(`${e.name}@${e.version}: no publish time in the registry`);
    const age = now - Date.parse(published);
    if (age < days * 86_400_000)
      young.push({ ...e, published, hours: Math.floor(age / 3_600_000) });
  }
  return { young, checked: todo.length };
}
// #endregion check

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      days: { type: 'string', default: '7' },
      registry: {
        type: 'string',
        default: process.env.npm_config_registry || 'https://registry.npmjs.org',
      },
      base: { type: 'string' },
      exclude: { type: 'string', multiple: true, default: [] },
    },
  });
  const file = positionals[0] ?? 'package-lock.json';
  const days = Number(values.days);
  const { entries, skipped } = parseLockfile(file, readFileSync(file, 'utf8'));
  let todo = entries;
  if (values.base) {
    // Only what this change adds: a Dependabot bump, a new dependency.
    let baseText = '';
    try {
      baseText = readFileSync(values.base, 'utf8');
    } catch {}
    const old = new Set(
      baseText ? parseLockfile(file, baseText).entries.map((e) => `${e.name}@${e.version}`) : [],
    );
    todo = entries.filter((e) => !old.has(`${e.name}@${e.version}`));
  }
  const { young, checked } = await findYoung(todo, {
    days,
    registry: values.registry,
    exclude: values.exclude,
  });
  for (const s of skipped) console.log(`skip  ${s.spec} (${s.reason}: no publish time to check)`);
  for (const y of young)
    console.log(`young ${y.name}@${y.version} published ${y.published} (${y.hours} h ago)`);
  console.log(
    `${file}: ${checked} checked, ${young.length} younger than ${days} days, ${skipped.length} skipped`,
  );
  if (process.env.GITHUB_ACTIONS) report(file, days, young, checked);
  if (young.length) process.exitCode = 1;
}

// On GitHub, annotations and the job summary show on the run page, even signed out.
function report(file: string, days: number, young: Young[], checked: number) {
  for (const y of young.slice(0, 10))
    console.log(
      `::error file=${file},title=Younger than ${days} days::${y.name}@${y.version} published ${y.hours} h ago`,
    );
  const rows = young.map((y) => `| \`${y.name}@${y.version}\` | ${y.published} | ${y.hours} h |`);
  const summary = young.length
    ? [
        `### ${young.length} of ${checked} checked lockfile entries are younger than ${days} days`,
        '',
        '| Entry | Published | Age |',
        '|---|---|---|',
        ...rows,
      ]
    : [`### ${checked} lockfile entries checked, none younger than ${days} days`];
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
}

if (import.meta.main) await main();
