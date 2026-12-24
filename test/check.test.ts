import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { parseLockfile } from '../src/check-lockfile-age.ts';
import { type Registry, startRegistry } from '../src/registry.ts';
import { bunfig, npmrc, Project, pnpmWorkspace, type Tool, yarnrc } from './helpers.ts';

let reg: Registry;
before(async () => {
  reg = await startRegistry();
});
after(() => reg.close());

const CHECK = resolve(import.meta.dirname, '../src/check-lockfile-age.ts');
const DEPS = { 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0', '@acme/internal': '^2.0.0' };

// Each manager writes its lockfile with no cooldown, as a laptop or a bot would.
const makers: Record<
  string,
  {
    file: string;
    tool: Tool;
    args: string[];
    setup: (p: Project) => void;
    env?: Record<string, string>;
  }
> = {
  npm: {
    file: 'package-lock.json',
    tool: 'npm12',
    args: ['install', '--no-audit', '--no-fund'],
    setup: (p) => p.write('.npmrc', npmrc(reg.url)),
  },
  pnpm: {
    file: 'pnpm-lock.yaml',
    tool: 'pnpm',
    args: ['install', '--no-frozen-lockfile'],
    setup: (p) =>
      p
        .write('.npmrc', npmrc(reg.url))
        .write('pnpm-workspace.yaml', pnpmWorkspace('minimumReleaseAge: 0\n')),
  },
  yarn: {
    file: 'yarn.lock',
    tool: 'yarn',
    args: ['install'],
    setup: (p) =>
      p.write('.yarnrc.yml', yarnrc(reg.url, 'npmMinimalAgeGate: 0\n')).write('yarn.lock', ''),
    env: { YARN_ENABLE_IMMUTABLE_INSTALLS: 'false' },
  },
  bun: {
    file: 'bun.lock',
    tool: 'bun',
    args: ['install'],
    setup: (p) => p.write('bunfig.toml', bunfig(reg.url)),
  },
};

describe('check-lockfile-age', () => {
  for (const [manager, m] of Object.entries(makers)) {
    test(`fails on the young entries in a ${m.file}`, async () => {
      const p = new Project(reg.url);
      m.setup(p);
      assert.equal((await p.deps(DEPS).run(m.tool, m.args, m.env)).code, 0, manager);
      const r = await p.run('node', [
        CHECK,
        '--days',
        '7',
        '--registry',
        reg.url,
        '--exclude',
        '@acme/*',
        m.file,
      ]);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /young fresh-lib@1\.1\.0 published .* \(1 h ago\)/);
      assert.match(r.out, /young child-lib@1\.0\.1/);
      assert.doesNotMatch(r.out, /@acme\/internal/);
      assert.match(r.out, /3 checked, 2 younger than 7 days/);
    });
  }

  test('--base checks only what the change added', async () => {
    const p = new Project(reg.url).write('.npmrc', npmrc(reg.url));
    await p.deps({ 'parent-lib': '^1.0.0' }).run('npm12', ['install', '--no-audit', '--no-fund']);
    p.write('base.json', p.read('package-lock.json'));
    await p.run('npm12', ['install', 'fresh-lib@^1.0.0', '--no-audit', '--no-fund']);
    const r = await p.run('node', [
      CHECK,
      '--registry',
      reg.url,
      '--base',
      'base.json',
      'package-lock.json',
    ]);
    assert.equal(r.code, 1);
    assert.match(r.out, /1 checked, 1 younger than 7 days/);
    assert.match(r.out, /young fresh-lib@1\.1\.0/);
  });

  test('passes when every entry is older than the window', async () => {
    const p = new Project(reg.url).write('.npmrc', npmrc(reg.url, 'min-release-age=7\n'));
    await p
      .deps({ 'fresh-lib': '^1.0.0', 'parent-lib': '^1.0.0' })
      .run('npm12', ['install', '--no-audit', '--no-fund']);
    const r = await p.run('node', [CHECK, '--registry', reg.url, 'package-lock.json']);
    assert.equal(r.code, 0, r.out);
  });

  // #region skipped
  test('git, tarball, file and workspace entries are skipped and listed, never fetched', () => {
    const npm = parseLockfile(
      'package-lock.json',
      JSON.stringify({
        packages: {
          '': { name: 'app' },
          'node_modules/left-pad': {
            version: '1.3.0',
            resolved: 'https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz',
          },
          'node_modules/from-git': {
            version: '1.0.0',
            resolved: 'git+ssh://git@github.com/acme/from-git.git#4f2a1c9',
          },
          'node_modules/from-url': {
            version: '2.0.0',
            resolved: 'https://example.com/from-url-2.0.0.tar',
          },
          'node_modules/local': { resolved: 'packages/local', link: true },
        },
      }),
    );
    assert.deepEqual(npm.entries, [{ name: 'left-pad', version: '1.3.0' }]);
    assert.deepEqual(
      npm.skipped.map((s) => s.reason),
      ['git+ssh', 'https'],
    );

    const pnpm = parseLockfile(
      'pnpm-lock.yaml',
      "lockfileVersion: '9.0'\n\npackages:\n\n  left-pad@1.3.0:\n    resolution: {integrity: sha512-x}\n\n  react-dom@19.0.0(react@19.0.0):\n    resolution: {integrity: sha512-y}\n\n  from-git@git+https://github.com/acme/from-git.git#4f2a1c9:\n    resolution: {commit: 4f2a1c9, repo: https://github.com/acme/from-git.git, type: git}\n\n  from-url@https://example.com/from-url-2.0.0.tgz:\n    resolution: {tarball: https://example.com/from-url-2.0.0.tgz}\n\nsnapshots:\n\n  left-pad@1.3.0: {}\n",
    );
    assert.deepEqual(
      pnpm.entries.map((e) => `${e.name}@${e.version}`),
      ['left-pad@1.3.0', 'react-dom@19.0.0'],
    );
    assert.equal(pnpm.skipped.length, 2);

    const yarn = parseLockfile(
      'yarn.lock',
      '"app@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "app@workspace:."\n\n"left-pad@npm:^1.3.0":\n  version: 1.3.0\n  resolution: "left-pad@npm:1.3.0"\n\n"from-git@https://github.com/acme/from-git.git":\n  version: 1.0.0\n  resolution: "from-git@https://github.com/acme/from-git.git#commit=4f2a1c9"\n\n"tool@file:./vendor/tool.tgz":\n  version: 0.1.0\n  resolution: "tool@file:./vendor/tool.tgz#./vendor/tool.tgz::hash=1a2b3c"\n',
    );
    assert.deepEqual(yarn.entries, [{ name: 'left-pad', version: '1.3.0' }]);
    assert.deepEqual(
      yarn.skipped.map((s) => s.reason),
      ['https', 'file'],
    );

    const bun = parseLockfile(
      'bun.lock',
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "left-pad": ["left-pad@1.3.0", "", {}, "sha512-x"],\n    "from-git": ["from-git@github:acme/from-git#4f2a1c9", {}, "acme-from-git-4f2a1c9"],\n    "local": ["local@workspace:packages/local"],\n  },\n}\n',
    );
    assert.deepEqual(bun.entries, [{ name: 'left-pad', version: '1.3.0' }]);
    assert.deepEqual(
      bun.skipped.map((s) => s.reason),
      ['github'],
    );
  });
  // #endregion skipped
});
