// A tiny npm registry for tests: every version's publish time is set relative to now,
// so "published an hour ago" stays true whenever the tests run.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export type Release = {
  version: string;
  age: number;
  deps?: Record<string, string>;
  bin?: boolean;
};

// #region packages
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
// #endregion packages

// A gzipped tar with files under package/, which is all an npm tarball is.
function tarball(files: Record<string, string>, mtime: number): Buffer {
  const parts: Buffer[] = [];
  for (const [name, body] of Object.entries(files)) {
    const data = Buffer.from(body);
    const header = Buffer.alloc(512);
    header.write(`package/${name}`, 0);
    header.write('0000755\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write(
      `${Math.floor(mtime / 1000)
        .toString(8)
        .padStart(11, '0')}\0`,
      136,
    );
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    parts.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

export type Registry = {
  url: string;
  publishedAt: (name: string, version: string) => string;
  close: () => Promise<void>;
};

// #region packument
export async function startRegistry(packages = PACKAGES, now = Date.now()): Promise<Registry> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;
  const docs = new Map<string, object>();
  const files = new Map<string, Buffer>();
  const times = new Map<string, string>();

  for (const [name, releases] of Object.entries(packages)) {
    const versions: Record<string, object> = {};
    const time: Record<string, string> = { created: new Date(now - 60 * DAY).toISOString() };
    for (const r of releases) {
      const manifest: Record<string, unknown> = {
        name,
        version: r.version,
        dependencies: r.deps ?? {},
      };
      if (r.bin) manifest.bin = { [name]: 'cli.js' };
      const content: Record<string, string> = {
        'package.json': JSON.stringify(manifest),
        'index.js': `module.exports = ${JSON.stringify(r.version)};\n`,
      };
      if (r.bin) content['cli.js'] = `#!/usr/bin/env node\nconsole.log('${name} ${r.version}');\n`;
      const tgz = tarball(content, now);
      const path = `/${name}/-/${name.split('/').pop()}-${r.version}.tgz`; // npm's own layout
      files.set(path, tgz);
      versions[r.version] = {
        ...manifest,
        dist: {
          tarball: url + path,
          shasum: createHash('sha1').update(tgz).digest('hex'),
          integrity: `sha512-${createHash('sha512').update(tgz).digest('base64')}`,
        },
      };
      time[r.version] = new Date(now - r.age).toISOString(); // what every cooldown reads
      times.set(`${name}@${r.version}`, time[r.version]);
    }
    const latest = releases[releases.length - 1].version;
    time.modified = time[latest];
    docs.set(name, { name, 'dist-tags': { latest }, versions, time });
  }
  // #endregion packument

  server.on('request', (req, res) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
    const file = files.get(path);
    if (file) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(file);
      return;
    }
    const doc = docs.get(path.slice(1));
    if (doc) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(doc));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"Not found"}');
  });

  return {
    url,
    publishedAt: (name, version) => times.get(`${name}@${version}`) ?? '',
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
