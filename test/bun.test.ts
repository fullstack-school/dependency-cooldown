import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { type Registry, startRegistry } from '../src/registry.ts';
import { bunfig, Project } from './helpers.ts';

let reg: Registry;
before(async () => {
  reg = await startRegistry();
});
after(() => reg.close());

const WEEK = 'minimumReleaseAge = 604800\n'; // seconds
const project = (settings: string) =>
  new Project(reg.url).write('bunfig.toml', bunfig(reg.url, settings));
const locked = (p: Project, name: string) =>
  p.read('bun.lock').match(new RegExp(`"${name}@([0-9.]+)"`))?.[1];

describe('Bun 1.5 with minimumReleaseAge = 604800', () => {
  test('resolves ranges to versions older than 7 days, transitive ones too', async () => {
    const p = project(WEEK).deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' });
    assert.equal((await p.run('bun', ['install'])).code, 0);
    assert.equal(p.installed('fresh-lib'), '1.0.0');
    assert.equal(p.installed('child-lib'), '1.0.0');
  });

  test('an exact pin or a package with nothing old enough fails', async () => {
    const pin = await project(WEEK).run('bun', ['add', 'fresh-lib@1.1.0']);
    assert.notEqual(pin.code, 0);
    assert.match(pin.out, /blocked by minimum-release-age/);
    const none = await project(WEEK).run('bun', ['add', 'only-new']);
    assert.notEqual(none.code, 0);
    assert.match(none.out, /all versions blocked by minimum-release-age/);
  });

  // #region bun-frozen
  test('bun install --frozen-lockfile installs a locked version published an hour ago', async () => {
    const p = project('').deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' });
    await p.run('bun', ['install']);
    p.write('bunfig.toml', bunfig(reg.url, WEEK));
    assert.equal((await p.run('bun', ['install', '--frozen-lockfile'])).code, 0);
    assert.equal(p.installed('fresh-lib'), '1.1.0');
    assert.equal(p.installed('child-lib'), '1.0.1');
  });
  // #endregion bun-frozen

  test('bun update moves the direct dependency back and leaves the transitive one', async () => {
    const p = project('').deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' });
    await p.run('bun', ['install']);
    p.write('bunfig.toml', bunfig(reg.url, WEEK));
    assert.equal((await p.run('bun', ['update'])).code, 0);
    assert.equal(locked(p, 'fresh-lib'), '1.0.0');
    assert.equal(locked(p, 'child-lib'), '1.0.1');
  });

  // #region bunx
  test("bunx ignores the project's bunfig.toml; the flag and ~/.bunfig.toml work", async () => {
    const env = { NPM_CONFIG_REGISTRY: `${reg.url}/` }; // bunx skips the project's registry setting too
    const p = new Project(reg.url).write('bunfig.toml', bunfig(null, WEEK));
    assert.match((await p.run('bunx', ['cli-tool'], env)).out, /cli-tool 1\.1\.0/);

    const flag = new Project(reg.url);
    assert.match(
      (await flag.run('bunx', ['--minimum-release-age', '604800', 'cli-tool'], env)).out,
      /cli-tool 1\.0\.0/,
    );

    const global = new Project(reg.url);
    writeFileSync(join(global.home, '.bunfig.toml'), bunfig(null, WEEK));
    assert.match((await global.run('bunx', ['cli-tool'], env)).out, /cli-tool 1\.0\.0/);
  });
  // #endregion bunx

  test('minimumReleaseAgeExcludes lets a named package through', async () => {
    const p = project(`${WEEK}minimumReleaseAgeExcludes = ["@acme/internal"]\n`).deps({
      '@acme/internal': '^2.0.0',
    });
    assert.equal((await p.run('bun', ['install'])).code, 0);
    assert.equal(p.installed('@acme/internal'), '2.1.0');
  });
});
