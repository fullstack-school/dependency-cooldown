import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { type Registry, startRegistry } from '../src/registry.ts';
import { npmrc, Project, pnpmWorkspace } from './helpers.ts';

let reg: Registry;
before(async () => {
  reg = await startRegistry();
});
after(() => reg.close());

const WEEK = 'minimumReleaseAge: 10080\n'; // minutes
const project = (settings: string) =>
  new Project(reg.url)
    .write('.npmrc', npmrc(reg.url))
    .write('pnpm-workspace.yaml', pnpmWorkspace(settings));
const thaw = ['--no-frozen-lockfile'];

describe('pnpm 12 with minimumReleaseAge: 10080', () => {
  test('resolves ranges to versions older than 7 days, transitive ones too', async () => {
    const p = project(WEEK).deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' });
    assert.equal((await p.run('pnpm', ['install', ...thaw])).code, 0);
    assert.match(p.read('pnpm-lock.yaml'), /fresh-lib@1\.0\.0:/);
    assert.match(p.read('pnpm-lock.yaml'), /child-lib@1\.0\.0:/);
  });

  test('an exact pin to a too-new version fails', async () => {
    const r = await project(WEEK).run('pnpm', ['add', 'fresh-lib@1.1.0']);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /does not meet the minimumReleaseAge constraint/);
  });

  test('no version old enough: fails by default, falls back with minimumReleaseAgeStrict: false', async () => {
    assert.notEqual((await project(WEEK).run('pnpm', ['add', 'only-new'])).code, 0);
    const p = project(`${WEEK}minimumReleaseAgeStrict: false\n`);
    assert.equal((await p.run('pnpm', ['add', 'only-new'])).code, 0);
    assert.match(p.read('pnpm-lock.yaml'), /only-new@1\.0\.0:/);
  });

  // #region pnpm-lockfile
  test('refuses a lockfile entry younger than the window, frozen or not', async () => {
    const p = project('minimumReleaseAge: 0\n').deps({
      'fresh-lib': '^1.0.0',
      'parent-lib': '^1.0.0',
    });
    await p.run('pnpm', ['install', ...thaw]); // locks 1.1.0 and child 1.0.1
    p.write('pnpm-workspace.yaml', pnpmWorkspace(WEEK));
    for (const args of [['install', '--frozen-lockfile'], ['install', ...thaw], ['update']]) {
      const r = await p.run('pnpm', args);
      assert.notEqual(r.code, 0);
      assert.match(r.out, /The lockfile contains entries that the active policies reject/);
    }
  });
  // #endregion pnpm-lockfile

  test('pnpm dlx follows pnpm-workspace.yaml', async () => {
    const r = await project(WEEK).run('pnpm', ['dlx', 'cli-tool']);
    assert.equal(r.code, 0);
    assert.match(r.out, /cli-tool 1\.0\.0/);
  });

  test('minimumReleaseAgeExclude lets a matching package through', async () => {
    const p = project(`${WEEK}minimumReleaseAgeExclude:\n  - '@acme/*'\n`).deps({
      '@acme/internal': '^2.0.0',
    });
    assert.equal((await p.run('pnpm', ['install', ...thaw])).code, 0);
    assert.equal(p.installed('@acme/internal'), '2.1.0');
  });
});
