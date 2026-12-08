const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { provisionHeaders, validateEntry, download, makeBeforeBuild, PINNED } = require('../scripts/electron-headers.cjs');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture() {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'trackpad-header-test-'));
  const headers = Buffer.from('fixture header archive');
  const library = Buffer.from('fixture node.lib');
  const pins = { headers: hash(headers), library: hash(library) };
  const checksum = `${pins.headers}  node-v45.3.2-headers.tar.gz\n${pins.library}  win-x64/node.lib\n`;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    const body = url.endsWith('SHASUMS256.txt') ? checksum : url.endsWith('.tar.gz') ? headers : library;
    return new Response(body);
  };
  const extract = async options => {
    assert.equal(calls.length, 3, 'both downloads must verify before extraction');
    assert.equal(options.strip, 1);
    assert.equal(options.strict, true);
    await fs.mkdir(path.join(options.cwd, 'include/node'), { recursive: true });
    for (const name of ['config.gypi', 'common.gypi', 'node.h']) {
      await fs.writeFile(path.join(options.cwd, 'include/node', name), name);
    }
  };
  return { parent, headers, library, pins, calls, fetchImpl, extract };
}

test('verified artifacts produce node-gyp header and Release library layout', async () => {
  const f = await fixture();
  const result = await provisionHeaders({ cacheParent: f.parent, fetchImpl: f.fetchImpl, extract: f.extract, pins: f.pins });
  assert.equal(await fs.readFile(path.join(result, 'Release/node.lib'), 'utf8'), f.library.toString());
  assert.equal(await fs.readFile(path.join(result, 'include/node/config.gypi'), 'utf8'), 'config.gypi');
  assert.ok(result.startsWith(f.parent + path.sep));
  assert.ok(f.calls.every(url => url.startsWith('https://artifacts.electronjs.org/headers/dist/v45.3.2/')));
});

test('unknown checksum or corrupted artifact fails before extraction', async () => {
  for (const corrupt of ['checksum', 'archive', 'library']) {
    const f = await fixture();
    let extracted = false;
    await assert.rejects(provisionHeaders({ cacheParent: f.parent, pins: f.pins,
      fetchImpl: async (url, options) => {
        if ((corrupt === 'checksum' && url.endsWith('.txt')) ||
            (corrupt === 'archive' && url.endsWith('.tar.gz')) ||
            (corrupt === 'library' && url.endsWith('node.lib'))) return new Response('untrusted');
        return f.fetchImpl(url, options);
      }, extract: async () => { extracted = true; },
    }), /checksum|SHA256/i);
    assert.equal(extracted, false);
  }
});

test('patched extractor accepts a real fixture and refuses an unexpected archive root', async () => {
  const tar = require('tar');
  for (const prefix of ['node_headers', 'unexpected']) {
    const f = await fixture();
    const source = path.join(f.parent, 'source');
    await fs.mkdir(path.join(source, 'include/node'), { recursive: true });
    for (const name of ['config.gypi', 'common.gypi', 'node.h']) {
      await fs.writeFile(path.join(source, 'include/node', name), name);
    }
    const file = path.join(f.parent, 'fixture.tar.gz');
    await tar.create({ file, cwd: source, gzip: true, prefix }, ['include']);
    const bytes = await fs.readFile(file);
    const pins = { ...f.pins, headers: hash(bytes) };
    const fetchImpl = async url => new Response(url.endsWith('.txt')
      ? `${pins.headers}  node-v45.3.2-headers.tar.gz\n${pins.library}  win-x64/node.lib\n`
      : url.endsWith('.tar.gz') ? bytes : f.library);
    const operation = provisionHeaders({ cacheParent: f.parent, pins, fetchImpl });
    if (prefix === 'unexpected') await assert.rejects(operation, /Unsafe.*archive/i);
    else assert.ok(await operation);
  }
});

test('download rejects redirects, failed responses and oversized bodies', async () => {
  for (const response of [new Response('redirect', { status: 302 }), new Response('bad', { status: 500 }), new Response('too large')]) {
    await assert.rejects(download('SHASUMS256.txt', 3, async () => response), /HTTP|size/i);
  }
  await assert.rejects(download('../other', 100, async () => { throw Error('should not fetch'); }), /artifact/i);
});

test('archive paths and types cannot escape or create links', () => {
  assert.equal(validateEntry('node_headers/include/node/node.h', { type: 'File', size: 10 }), true);
  for (const name of ['/absolute', '../escape', 'node_headers/../escape', 'node_headers/a\\b', 'node_headers/a:stream', 'other/include/node.h']) {
    assert.throws(() => validateEntry(name, { type: 'File', size: 10 }), /archive/i);
  }
  for (const type of ['SymbolicLink', 'Link', 'FIFO']) {
    assert.throws(() => validateEntry('node_headers/link', { type, size: 0 }), /archive/i);
  }
  assert.throws(() => validateEntry('node_headers/large', { type: 'File', size: Infinity }), /archive/i);
});

test('production pins identify the exact reviewed Electron version and artifacts', () => {
  assert.equal(PINNED.version, '45.3.2');
  assert.match(PINNED.headers, /^[a-f0-9]{64}$/);
  assert.match(PINNED.library, /^[a-f0-9]{64}$/);
});

test('Windows build hook passes verified nodedir to inherited rebuild environment and rejects unreviewed targets', async () => {
  const key = 'npm_package_config_node_gyp_nodedir';
  const saved = process.env[key];
  try {
    let calls = 0;
    const hook = makeBeforeBuild(async () => { calls++; return '/verified/headers'; });
    assert.equal(await hook({ platform: { nodeName: 'win32' }, arch: 'x64', electronVersion: '45.3.2' }), true);
    assert.equal(process.env[key], '/verified/headers');
    await assert.rejects(hook({ platform: { nodeName: 'win32' }, arch: 'arm64' }), /target/i);
    await assert.rejects(hook({ platform: { nodeName: 'win32' }, arch: 'x64', electronVersion: '45.3.3' }), /version/i);
    assert.equal(await hook({ platform: { nodeName: 'darwin' }, arch: 'arm64' }), true);
    assert.equal(calls, 1);
  } finally {
    if (saved === undefined) delete process.env[key]; else process.env[key] = saved;
  }
});
