// The article's opening result, start to finish: a lockfile written before the cooldown,
// then npm ci with min-release-age=7, then the lockfile check.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { startRegistry } from './registry.ts';

const run = promisify(execFile);
const npm = resolve(import.meta.dirname, '../node_modules/npm12/bin/npm-cli.js');
const check = resolve(import.meta.dirname, 'check-lockfile-age.ts');
const reg = await startRegistry();
const dir = mkdtempSync(join(tmpdir(), 'demo-'));
const env = { PATH: process.env.PATH ?? '', HOME: dir, npm_config_cache: join(dir, '.cache') };
const sh = (file: string, args: string[]) => run(file, args, { cwd: dir, env }).catch((e) => e);

writeFileSync(
  join(dir, 'package.json'),
  '{"name":"app","version":"1.0.0","dependencies":{"fresh-lib":"^1.0.0"}}',
);
writeFileSync(join(dir, '.npmrc'), `registry=${reg.url}/\n`);
await sh(process.execPath, [npm, 'install', '--no-audit', '--no-fund']);
writeFileSync(join(dir, '.npmrc'), `registry=${reg.url}/\nmin-release-age=7\n`);
await sh(process.execPath, [npm, 'ci', '--no-audit', '--no-fund']);
const got = JSON.parse(
  readFileSync(join(dir, 'node_modules/fresh-lib/package.json'), 'utf8'),
).version;
console.log(`npm ci with min-release-age=7 installed fresh-lib ${got}, published 1 h ago`);
const r = await sh(process.execPath, [
  check,
  '--days',
  '7',
  '--registry',
  reg.url,
  join(dir, 'package-lock.json'),
]);
process.stdout.write(r.stdout.replace(`${dir}/`, ''));
process.exitCode = r.code ?? 0;
await reg.close();
