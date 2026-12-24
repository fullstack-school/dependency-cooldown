# dependency-cooldown

[![ci](https://github.com/fullstack-school/dependency-cooldown/actions/workflows/ci.yml/badge.svg)](https://github.com/fullstack-school/dependency-cooldown/actions/workflows/ci.yml) [![Node 24.7+](https://img.shields.io/badge/node-24.7%2B-2f6f4f)](https://nodejs.org) [![Article](https://img.shields.io/badge/article-fullstack.school-2f6f4f)](https://fullstack.school/npm-minimum-release-age/) [![Open in Codespaces](https://img.shields.io/badge/open_in-Codespaces-24292f?logo=github&logoColor=white)](https://codespaces.new/fullstack-school/dependency-cooldown)

A local npm registry with publish times set per test, which shows what npm, pnpm, Yarn and Bun still install under a 7-day minimum release age, plus a CI check that fails on young lockfile entries.

<!-- run exit=1 -->
```console
$ npm run demo --silent
npm ci with min-release-age=7 installed fresh-lib 1.1.0, published 1 h ago
young fresh-lib@1.1.0 published … (1 h ago)
package-lock.json: 1 checked, 1 younger than 7 days, 0 skipped
```

## What it shows

From the article [Set a minimum release age in npm, then test what it lets through](https://fullstack.school/npm-minimum-release-age/):

- The cooldown filters what gets resolved, not what gets installed. `npm ci` (npm 11.21.3 and 12.2.3), `yarn install --immutable` (Yarn 4.19.0) and `bun install --frozen-lockfile` (Bun 1.5.0) all install a locked version published 1 hour earlier under a 7-day window. pnpm 12.30.0 refuses the lockfile.
- `bunx` ignores the project's `bunfig.toml` and runs the 1-hour-old CLI. The `--minimum-release-age` flag and `~/.bunfig.toml` both hold it back.
- This repo's own lockfile failed its own check on 24 Dec 2026: 13 of its 357 entries (Bun 1.5.0 and its platform packages) were under 7 days old.

## Run it

```bash
git clone https://github.com/fullstack-school/dependency-cooldown.git && cd dependency-cooldown
npm install
npm test
```

`npm test` runs all four package managers from `node_modules` against the local registry: no network, about 10 seconds.

## Use it in your project

Copy `src/check-lockfile-age.ts` (no dependencies) and run it on pull requests. `--base` checks only the entries the change adds, so a 5-day-old package already on `main` doesn't fail every PR:

<!-- include: .github/workflows/lockfile-age.yml#workflow -->
```yaml
lockfile-age:
  runs-on: ubuntu-24.04
  steps:
    - uses: actions/checkout@v4
      with:
        fetch-depth: 0
        persist-credentials: false
    - uses: actions/setup-node@v4
      with:
        node-version-file: .nvmrc
    - name: The lockfile before this change
      env:
        BASE: ${{ github.base_ref }}
      run: git show "origin/$BASE:package-lock.json" > "$RUNNER_TEMP/base-lock.json" || true
    - name: No entry younger than 7 days
      run: node src/check-lockfile-age.ts --days 7 --base "$RUNNER_TEMP/base-lock.json" package-lock.json
```

It reads `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` (Yarn 2 and later) and `bun.lock`. Git, tarball-URL, `file:` and workspace entries have no publish time, so it lists them as skipped instead of failing. `--exclude '@acme/*'` matches your own scope.

## How it works

| File | What it does |
|---|---|
| `src/registry.ts` | An npm registry on a random port: packuments whose `time` field is set relative to now, tarballs built in memory |
| `src/check-lockfile-age.ts` | Parses a lockfile, fetches each package's publish times, fails on any entry younger than `--days` |
| `src/demo.ts` | The output above: a lockfile written before the cooldown, `npm ci` with it, then the check |
| `test/npm.test.ts`, `pnpm.test.ts`, `yarn.test.ts`, `bun.test.ts` | Each install path per package manager, with a clean `HOME` and no CI variables |
| `test/check.test.ts` | The check on lockfiles each manager wrote, `--base`, and skipped git and tarball entries |

The registry's packages:

<!-- include: src/registry.ts#packages -->
```ts
export const PACKAGES: Record<string, Release[]> = {
  // a direct dependency with a release from an hour ago
  'fresh-lib': [
    { version: '1.0.0', age: 30 * DAY },
    { version: '1.1.0', age: 1 * HOUR },
  ],
  // the same, one level down
  'parent-lib': [{ version: '1.0.0', age: 30 * DAY, deps: { 'child-lib': '^1.0.0' } }],
  'child-lib': [
    { version: '1.0.0', age: 30 * DAY },
    { version: '1.0.1', age: 1 * HOUR },
  ],
  // nothing old enough at all
  'only-new': [{ version: '1.0.0', age: 1 * HOUR }],
  // a CLI for npx, pnpm dlx, yarn dlx and bunx
  'cli-tool': [
    { version: '1.0.0', age: 30 * DAY, bin: true },
    { version: '1.1.0', age: 1 * HOUR, bin: true },
  ],
  // your own scope, on the exclude list
  '@acme/internal': [
    { version: '2.0.0', age: 30 * DAY },
    { version: '2.1.0', age: 1 * HOUR },
  ],
};
```

## What the tests prove

- With a 7-day window, all four resolve `^1.0.0` to the 30-day-old 1.0.0, for a direct and a transitive dependency.
- An exact pin to the 1-hour-old version fails in all four. npm's error says ETARGET, "No matching version found".
- With nothing old enough, npm, Yarn and Bun fail; pnpm fails too unless `minimumReleaseAgeStrict: false`, which falls back to the young version.
- A lockfile written before the cooldown installs as written under `npm ci`, `yarn install --immutable` and `bun install --frozen-lockfile`. pnpm fails `install`, `install --frozen-lockfile` and `update` on it.
- `npm update` moves both young versions back to 1.0.0; `yarn up` and `bun update` move only the direct one.
- `npx`, `pnpm dlx` and `yarn dlx` run the 30-day-old CLI; `bunx` runs the 1-hour-old one unless given the flag or `~/.bunfig.toml`.
- Yarn 4.19.0 with no setting at all skips the 1-hour-old version (its default gate is one day).
- Each exclude setting lets `@acme/internal@2.1.0` through, and npm keeps it under `npm ci`.

## Limits

The registry serves full packuments to every request, like registry.npmjs.org does for `Accept: application/json`. Behaviour is pinned to the versions in `package.json`; newer releases may change it, and the tests will say so. The check trusts the registry's `time` field, which the registry sets, not the publisher.

MIT licence. Questions and corrections: [open an issue](https://github.com/fullstack-school/dependency-cooldown/issues).
