import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { type Registry, startRegistry } from '../src/registry.ts';
import { Project, yarnrc } from './helpers.ts';

let reg: Registry;
before(async () => {
  reg = await startRegistry();
});
after(() => reg.close());

const WEEK = 'npmMinimalAgeGate: 7d\n';
const project = (settings: string) =>
  new Project(reg.url).write('.yarnrc.yml', yarnrc(reg.url, settings)).write('yarn.lock', '');
const locked = (p: Project, name: string) =>
  p.read('yarn.lock').match(new RegExp(`"${name}@npm:[^"]*":\\n {2}version: (\\S+)`))?.[1];
const thaw = { YARN_ENABLE_IMMUTABLE_INSTALLS: 'false' };

describe('Yarn 4 with npmMinimalAgeGate: 7d', () => {
  test('resolves ranges to versions older than 7 days, transitive ones too', async () => {
    const p = project(WEEK).deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' });
    assert.equal((await p.run('yarn', ['install'], thaw)).code, 0);
    assert.equal(locked(p, 'fresh-lib'), '1.0.0');
    assert.equal(locked(p, 'child-lib'), '1.0.0');
  });

  test('with no setting at all, Yarn 4.19 still skips a version published an hour ago', async () => {
    const p = project('').deps({ 'fresh-lib': '^1.0.0' });
    assert.equal((await p.run('yarn', ['install'], thaw)).code, 0);
    assert.equal(locked(p, 'fresh-lib'), '1.0.0');
  });

  test('an exact pin to a too-new version fails as quarantined', async () => {
    const r = await project(WEEK).run('yarn', ['add', 'fresh-lib@1.1.0'], thaw);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /All versions satisfying "1\.1\.0" are quarantined/);
  });

  test('a package with no version old enough fails', async () => {
    const r = await project(WEEK).run('yarn', ['add', 'only-new'], thaw);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /quarantined, and no lower version is available/);
  });

  // #region yarn-immutable
  test('yarn install --immutable installs a locked version published an hour ago', async () => {
    const p = project('npmMinimalAgeGate: 0\n').deps({
      'fresh-lib': '^1.0.0',
      'parent-lib': '^1.0.0',
    });
    await p.run('yarn', ['install'], thaw);
    p.write('.yarnrc.yml', yarnrc(reg.url, WEEK));
    assert.equal((await p.run('yarn', ['install', '--immutable'])).code, 0);
    assert.equal(p.installed('fresh-lib'), '1.1.0');
    assert.equal(p.installed('child-lib'), '1.0.1');
  });
  // #endregion yarn-immutable

  test('yarn up moves the direct dependency back and leaves the transitive one', async () => {
    const p = project('npmMinimalAgeGate: 0\n').deps({
      'fresh-lib': '^1.0.0',
      'parent-lib': '^1.0.0',
    });
    await p.run('yarn', ['install'], thaw);
    p.write('.yarnrc.yml', yarnrc(reg.url, WEEK));
    assert.equal((await p.run('yarn', ['up', 'fresh-lib'], thaw)).code, 0);
    assert.equal(locked(p, 'fresh-lib'), '1.0.0');
    assert.equal(locked(p, 'child-lib'), '1.0.1');
  });

  test('yarn dlx gets the older CLI', async () => {
    const r = await project(WEEK).run('yarn', ['dlx', 'cli-tool'], thaw);
    assert.equal(r.code, 0);
    assert.match(r.out, /cli-tool 1\.0\.0/);
  });

  test('npmPreapprovedPackages lets a matching package through', async () => {
    const p = project(`${WEEK}npmPreapprovedPackages: ['@acme/*']\n`).deps({
      '@acme/internal': '^2.0.0',
    });
    assert.equal((await p.run('yarn', ['install'], thaw)).code, 0);
    assert.equal(locked(p, '@acme/internal'), '2.1.0');
  });
});
