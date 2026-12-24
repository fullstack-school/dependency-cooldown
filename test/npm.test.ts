import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { type Registry, startRegistry } from '../src/registry.ts';
import { npmrc, Project } from './helpers.ts';

let reg: Registry;
before(async () => {
  reg = await startRegistry();
});
after(() => reg.close());

const q = ['--no-audit', '--no-fund'];

for (const npm of ['npm11', 'npm12'] as const) {
  const npx = npm === 'npm11' ? 'npx11' : 'npx12';
  describe(`${npm} with min-release-age=7`, () => {
    const cooled = () =>
      new Project(reg.url).write('.npmrc', npmrc(reg.url, 'min-release-age=7\n'));

    test('resolves ranges to the newest version older than 7 days, transitive ones too', async () => {
      const p = cooled().deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' });
      assert.equal((await p.run(npm, ['install', ...q])).code, 0);
      assert.equal(p.installed('fresh-lib'), '1.0.0');
      assert.equal(p.installed('child-lib'), '1.0.0');
    });

    test('an exact pin to a too-new version fails with ETARGET', async () => {
      const r = await cooled().run(npm, ['install', 'fresh-lib@1.1.0', ...q]);
      assert.notEqual(r.code, 0);
      assert.match(r.out, /No matching version found for fresh-lib@1\.1\.0 with a date before/);
    });

    test('a package with no version old enough fails with ENOVERSIONS', async () => {
      const r = await cooled().run(npm, ['install', 'only-new', ...q]);
      assert.notEqual(r.code, 0);
      assert.match(r.out, /ENOVERSIONS/);
    });

    // #region npm-ci
    test('npm ci installs a version from the lockfile published an hour ago', async () => {
      const p = new Project(reg.url).write('.npmrc', npmrc(reg.url)); // no cooldown yet
      await p.deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' }).run(npm, ['install', ...q]);
      assert.match(p.read('package-lock.json'), /fresh-lib-1\.1\.0\.tgz/);

      p.write('.npmrc', npmrc(reg.url, 'min-release-age=7\n')); // now add it
      assert.equal((await p.run(npm, ['ci', ...q])).code, 0);
      assert.equal(p.installed('fresh-lib'), '1.1.0'); // 1 hour old, installed
      assert.equal(p.installed('child-lib'), '1.0.1');
    });
    // #endregion npm-ci

    test('npm install keeps the young locked versions; npm update moves both back', async () => {
      const p = new Project(reg.url).write('.npmrc', npmrc(reg.url));
      await p.deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' }).run(npm, ['install', ...q]);
      p.write('.npmrc', npmrc(reg.url, 'min-release-age=7\n'));
      assert.equal((await p.run(npm, ['install', ...q])).code, 0);
      assert.equal(p.installed('fresh-lib'), '1.1.0');
      assert.equal((await p.run(npm, ['update', ...q])).code, 0);
      assert.equal(p.installed('fresh-lib'), '1.0.0');
      assert.equal(p.installed('child-lib'), '1.0.0');
    });

    test('npx follows the project .npmrc', async () => {
      const r = await cooled().run(npx, ['--yes', 'cli-tool']);
      assert.equal(r.code, 0);
      assert.match(r.out, /cli-tool 1\.0\.0/);
    });

    test('min-release-age-exclude lets a matching package through, under npm ci too', async () => {
      const p = new Project(reg.url).write(
        '.npmrc',
        npmrc(reg.url, 'min-release-age=7\nmin-release-age-exclude=@acme/*\n'),
      );
      assert.equal((await p.run(npm, ['install', '@acme/internal@2.1.0', ...q])).code, 0);
      assert.equal(p.installed('@acme/internal'), '2.1.0');
      assert.equal((await p.run(npm, ['ci', ...q])).code, 0);
      assert.equal(p.installed('@acme/internal'), '2.1.0');
    });
  });
}
