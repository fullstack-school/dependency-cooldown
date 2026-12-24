// Runs each package manager in a fresh folder against the local registry,
// with a clean environment: no user config, no CI variables, a private cache.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const bin = (p: string) => resolve(import.meta.dirname, '..', 'node_modules', p);
const NODE = process.execPath;
export const TOOLS = {
  npm11: [NODE, bin('npm11/bin/npm-cli.js')],
  npx11: [NODE, bin('npm11/bin/npx-cli.js')],
  npm12: [NODE, bin('npm12/bin/npm-cli.js')],
  npx12: [NODE, bin('npm12/bin/npx-cli.js')],
  pnpm: [NODE, bin('pnpm/bin/pnpm.mjs')],
  yarn: [NODE, bin('@yarnpkg/cli-dist/bin/yarn.js')],
  node: [NODE],
  bun: [bin('.bin/bun')],
  bunx: [bin('.bin/bun'), 'x'],
} as const;
export type Tool = keyof typeof TOOLS;

export type Result = { code: number; out: string };

export class Project {
  dir: string;
  home: string;
  registry: string;
  constructor(registry: string) {
    this.registry = registry;
    const root = mkdtempSync(join(tmpdir(), 'cooldown-'));
    this.dir = join(root, 'app');
    this.home = join(root, 'home');
    mkdirSync(this.dir);
    mkdirSync(this.home);
    this.write('package.json', JSON.stringify({ name: 'app', version: '1.0.0', private: true }));
  }
  write(file: string, text: string) {
    writeFileSync(join(this.dir, file), text);
    return this;
  }
  deps(deps: Record<string, string>) {
    return this.write(
      'package.json',
      JSON.stringify({ name: 'app', version: '1.0.0', private: true, dependencies: deps }),
    );
  }
  // async: the registry answers from this same process
  run(tool: Tool, args: string[], env: Record<string, string> = {}): Promise<Result> {
    const [cmd, ...pre] = TOOLS[tool];
    const child = spawn(cmd, [...pre, ...args], {
      cwd: this.dir,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: this.home,
        npm_config_cache: join(this.home, 'npm-cache'),
        npm_config_update_notifier: 'false',
        BUN_INSTALL_CACHE_DIR: join(this.home, 'bun-cache'),
        YARN_ENABLE_TELEMETRY: '0',
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    return new Promise((done) => child.on('close', (code) => done({ code: code ?? 1, out })));
  }
  // the version that actually landed in node_modules
  installed(name: string): string | undefined {
    const file = join(this.dir, 'node_modules', name, 'package.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).version : undefined;
  }
  read(file: string) {
    return readFileSync(join(this.dir, file), 'utf8');
  }
}

// The four ways to say "nothing younger than this", one per manager.
export const npmrc = (registry: string, extra = '') => `registry=${registry}/\n${extra}`;
export const pnpmWorkspace = (extra = '') => `packages: []\n${extra}`;
export const yarnrc = (registry: string, extra = '') =>
  `npmRegistryServer: "${registry}"\nunsafeHttpWhitelist: ["localhost"]\nnodeLinker: node-modules\nenableGlobalCache: false\n${extra}`;
export const bunfig = (registry: string | null, extra = '') =>
  `[install]\n${registry ? `registry = "${registry}/"\n` : ''}${extra}`;
