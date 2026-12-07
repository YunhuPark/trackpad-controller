const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');

// Reviewed against the official versioned SHASUMS256.txt. Update these pins
// deliberately alongside Electron; never trust a newly downloaded checksum alone.
const PINNED = Object.freeze({
  version: '45.3.2',
  headers: '34a9cbe0cb9851b657b676fef9ce3913d0bf9ff8fe29a84f405ad3836e612493',
  library: 'c4ba898a42b8e5e37eeecae6e89c9831d59e0e2d9a279b4189fc2b349ac63156',
});
const HEADER_FILE = `node-v${PINNED.version}-headers.tar.gz`;
const BASE = `https://artifacts.electronjs.org/headers/dist/v${PINNED.version}/`;
const ALLOWED = new Set(['SHASUMS256.txt', HEADER_FILE, 'win-x64/node.lib']);

async function download(file, maxBytes, fetchImpl = fetch) {
  if (!ALLOWED.has(file)) throw new Error('Unknown Electron header artifact');
  const response = await fetchImpl(BASE + file, {
    redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 200) throw new Error(`Header download HTTP ${response.status}`);
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Header download size limit');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error('Header download size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function verify(bytes, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected) || createHash('sha256').update(bytes).digest('hex') !== expected) {
    throw new Error('Electron header SHA256 mismatch');
  }
}

function validateEntry(name, entry) {
  const prefix = 'node_headers/';
  if (!name.startsWith(prefix) || name.includes('\\') || name.includes(':') ||
      name.split('/').some(part => part === '..' || part === '.') ||
      !['File', 'Directory'].includes(entry.type) || !Number.isSafeInteger(entry.size) || entry.size < 0) {
    throw new Error(`Unsafe Electron header archive entry: ${name}`);
  }
  return true;
}

async function provisionHeaders({ cacheParent = os.tmpdir(), fetchImpl = fetch,
  extract = options => require('tar').extract(options), pins = PINNED } = {}) {
  const sums = (await download('SHASUMS256.txt', 256 * 1024, fetchImpl)).toString('utf8');
  for (const [file, expected] of [[HEADER_FILE, pins.headers], ['win-x64/node.lib', pins.library]]) {
    const matches = sums.split(/\r?\n/).filter(line => line.slice(66) === file);
    if (matches.length !== 1 || matches[0].slice(0, 64) !== expected) {
      throw new Error(`Unknown Electron header checksum: ${file}`);
    }
  }
  const headers = await download(HEADER_FILE, 16 * 1024 * 1024, fetchImpl);
  verify(headers, pins.headers);
  const library = await download('win-x64/node.lib', 64 * 1024 * 1024, fetchImpl);
  verify(library, pins.library);

  // Fresh private per-run storage: never reuse potentially modified headers.
  const cache = await fs.mkdtemp(path.join(cacheParent, 'trackpad-electron-headers-'));
  await fs.chmod(cache, 0o700);
  const archive = path.join(cache, HEADER_FILE);
  const directory = path.join(cache, 'headers');
  await fs.mkdir(directory, { mode: 0o700 });
  await fs.writeFile(archive, headers, { flag: 'wx', mode: 0o600 });
  let count = 0;
  let totalSize = 0;
  await extract({ file: archive, cwd: directory, strip: 1, strict: true,
    filter: (name, entry) => {
      validateEntry(name, entry);
      count++;
      totalSize += entry.size;
      if (count > 20_000 || totalSize > 256 * 1024 * 1024) throw new Error('Header archive size limit');
      return true;
    },
  });
  for (const file of ['config.gypi', 'common.gypi', 'node.h']) {
    const stat = await fs.lstat(path.join(directory, 'include/node', file));
    if (!stat.isFile() || stat.size === 0) throw new Error(`Missing verified Electron header ${file}`);
  }
  // node-gyp's supported --nodedir layout resolves node.lib under $(Configuration).
  await fs.mkdir(path.join(directory, 'Release'));
  await fs.mkdir(path.join(directory, 'Debug'));
  for (const config of ['Release', 'Debug']) {
    await fs.writeFile(path.join(directory, config, 'node.lib'), library, { flag: 'wx', mode: 0o600 });
  }
  console.log(`Verified Electron ${PINNED.version}/win-x64 headers: ${directory}`);
  return directory;
}

function assertElectronVersion(version) {
  if (version !== PINNED.version) throw new Error(`Unreviewed Electron header version: ${version}`);
}

function makeBeforeBuild(provision = provisionHeaders) {
  return async context => {
    if (context.platform.nodeName !== 'win32') return true;
    if (context.arch !== 'x64') throw new Error('Unreviewed Electron header target');
    assertElectronVersion(context.electronVersion || require('electron/package.json').version);
    process.env.npm_package_config_node_gyp_nodedir = await provision();
    return true;
  };
}

module.exports = { PINNED, download, validateEntry, provisionHeaders, makeBeforeBuild, assertElectronVersion };
