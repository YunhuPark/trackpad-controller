const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { createRequire } = require('node:module');
const fromGyp = createRequire(require.resolve('node-gyp/package.json'));

test('actual node-gyp installer streams verified synthetic headers and rejects checksum mismatch', async () => {
  const http = require('node:http'); const { createHash } = require('node:crypto');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trackpad-gyp-install-'));
  const source = path.join(root, 'src'); await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'node.h'), 'fixture');
  const file = path.join(root, 'headers.tgz');
  await require('tar').create({ file, cwd: source, gzip: true, prefix: 'node-v24.23.0' }, ['node.h']);
  const archive = await fs.readFile(file); const library = Buffer.from('synthetic import library');
  const sha = b => createHash('sha256').update(b).digest('hex');
  let corrupt = false;
  const server = http.createServer((request, response) => {
    if (request.url.endsWith('headers.tar.gz')) response.end(archive);
    else if (request.url.endsWith('node.lib')) response.end(library);
    else if (request.url.endsWith('SHASUMS256.txt')) response.end(
      `${corrupt ? '0'.repeat(64) : sha(archive)}  node-v24.23.0-headers.tar.gz\n${sha(library)}  win-x64/node.lib\n`);
    else { response.statusCode = 404; response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    for (const mode of ['remote', 'file', 'bad']) {
      const invalid = mode === 'bad';
      corrupt = invalid;
      const gyp = require('node-gyp')();
      gyp.devDir = path.join(root, mode);
      gyp.opts = { target: '24.23.0', arch: 'x64', disturl: `http://127.0.0.1:${server.address().port}`, noproxy: '*' };
      if (mode === 'file') gyp.opts.tarball = file;
      const install = require('node-gyp/lib/install');
      if (invalid) await assert.rejects(install(gyp, []), /checksum/);
      else {
        await install(gyp, []);
        assert.equal(await fs.readFile(path.join(gyp.devDir, '24.23.0', 'node.h'), 'utf8'), 'fixture');
      }
    }
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('every locked legacy consumer runs the reviewed adapter and no vulnerable backend remains', async () => {
  const requests = [
    ['node-gyp', 'tar', 'tar-compat'],
    ['@electron/asar', 'glob', 'glob-compat'],
    ['rimraf', 'glob', 'glob-compat'],
  ];
  const fromTemp = createRequire(require.resolve('temp/package.json'));
  const oldRimraf = fromTemp.resolve('rimraf/package.json');
  requests.push([oldRimraf, 'glob', 'glob-compat']);
  for (const [consumer, name, directory] of requests) {
    const req = createRequire(consumer.endsWith('.json') ? consumer : require.resolve(consumer + '/package.json'));
    const entry = req.resolve(name);
    const canonical = text => text.replaceAll('\r\n', '\n');
    assert.equal(canonical(await fs.readFile(entry, 'utf8')), canonical(await fs.readFile(path.join(__dirname, '..', 'vendor', directory, 'index.cjs'), 'utf8')));
    const pkg = JSON.parse(await fs.readFile(path.join(path.dirname(entry), 'package.json'), 'utf8'));
    assert.equal(pkg.name, '@trackpad/' + directory);
    assert.deepEqual(pkg, JSON.parse(await fs.readFile(path.join(__dirname, '..', 'vendor', directory, 'package.json'), 'utf8')));
  }
  const lock = require('../package-lock.json');
  for (const [where, record] of Object.entries(lock.packages)) {
    const name = record.name || where.split('/node_modules/').at(-1).replace(/^node_modules\//, '');
    if (name === 'glob') assert.equal(record.version, '14.0.6', where);
    if (name === 'tar') assert.ok(Number(record.version.split('.')[0]) >= 8, where);
  }
});

test('node-gyp tar resolves to patched extractor behind a bounded Writable adapter', async () => {
  const tar = fromGyp('tar');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trackpad-compat-'));
  const src = path.join(root, 'src'); const dst = path.join(root, 'dst');
  await fs.mkdir(src); await fs.mkdir(dst);
  await fs.writeFile(path.join(src, 'node.h'), 'synthetic header');
  const archive = path.join(root, 'headers.tgz');
  await require('tar').create({ file: archive, cwd: src, gzip: true, prefix: 'headers' }, ['node.h']);
  const bytes = await fs.readFile(archive);
  const extractor = tar.extract({ cwd: dst, strip: 1 });
  await pipeline(Readable.from([bytes.subarray(0, 11), bytes.subarray(11)]), extractor);
  assert.equal(await fs.readFile(path.join(dst, 'node.h'), 'utf8'), 'synthetic header');
  assert.equal(extractor.temporaryDirectory, null);
  const oversized = tar.extract({ cwd: dst, maxInputBytes: 4 });
  await assert.rejects(pipeline(Readable.from([bytes]), oversized), /limit/);
  assert.equal(oversized.temporaryDirectory, null);
  const aborted = tar.extract({ cwd: dst });
  await assert.rejects(pipeline(Readable.from((async function* () { yield bytes.subarray(0, 10); throw Error('source failed'); })()), aborted), /source failed/);
  assert.equal(aborted.temporaryDirectory, null);
  const stalled = tar.extract({ cwd: dst, maxInputMilliseconds: 25 });
  await assert.rejects(pipeline(new Readable({ read() {} }), stalled), /time limit/);
  assert.equal(stalled.temporaryDirectory, null);
});

function header(name, size) {
  const b = Buffer.alloc(512); b.write(name);
  b.write('0000644\0', 100); b.write('0000000\0', 108); b.write('0000000\0', 116);
  b.write(size.toString(8).padStart(11, '0') + '\0', 124); b.write('00000000000\0', 136);
  b.fill(32, 148, 156); b[156] = 48; b.write('ustar\0', 257); b.write('00', 263);
  b.write(b.reduce((a, n) => a + n, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  return b;
}

test('patched header extraction refuses traversal and excessive expansion', async () => {
  const tar = fromGyp('tar'); const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trackpad-archive-'));
  const dst = path.join(root, 'dst'); await fs.mkdir(dst);
  for (const [name, size, error] of [['../escaped.h', 1, /path|entry|travers|\.\./i], ['large.h', 300 * 1024 * 1024, /limit/]]) {
    const archive = Buffer.concat([header(name, size), Buffer.from('x'), Buffer.alloc(511 + 1024)]);
    const extractor = tar.extract({ cwd: dst });
    await assert.rejects(pipeline(Readable.from([archive]), extractor), error);
    assert.equal(extractor.temporaryDirectory, null);
  }
  await assert.rejects(fs.stat(path.join(root, 'escaped.h')), { code: 'ENOENT' });
  assert.throws(() => tar.extract({ maxInputBytes: NaN }), /limit/);
});

test('glob adapter preserves callback, promisify, sync and patched absolute-ignore braces behavior', async () => {
  const glob = createRequire(require.resolve('@electron/asar/package.json'))('glob');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trackpad-{private}-'));
  await fs.mkdir(path.join(root, 'hidden')); await fs.writeFile(path.join(root, 'hidden', 'secret.txt'), 'private');
  await fs.writeFile(path.join(root, 'b.txt'), 'b'); await fs.writeFile(path.join(root, 'a.txt'), 'a');
  const opts = { cwd: root, nodir: true, dot: true, ignore: [path.join(root, 'hidden', '**').replaceAll('\\', '/')] };
  const expected = ['a.txt', 'b.txt'];
  assert.deepEqual(await promisify(glob)('**/*', opts), expected);
  assert.deepEqual(glob.sync('**/*', opts), expected);
  assert.deepEqual(await promisify(glob.glob)('missing-*.txt', opts), []);
  assert.deepEqual(glob.sync('missing-*.txt', { ...opts, nonull: true }), ['missing-*.txt']);
  assert.deepEqual(glob.sync('{a.txt,missing-{one,two}.txt}', { ...opts, nonull: true }), ['a.txt', 'missing-one.txt', 'missing-two.txt']);
  assert.deepEqual(glob.sync('hidden/secret.txt', { ...opts, nonull: true }), []);
  assert.deepEqual(await promisify(glob)('hidden/secret.txt', { ...opts, nonull: true }), []);
  assert.equal(glob.hasMagic('*.txt'), true); assert.equal(glob.hasMagic('a.txt'), false);
  assert.equal(glob.hasMagic('{a,b}.txt'), true);
  assert.equal(glob.hasMagic('{a,b}.txt', { nobrace: true }), false);
});

test('actual asar, both rimraf generations, flat-cache and temp retain functional contracts', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trackpad-consumers-'));
  const source = path.join(root, 'src'); await fs.mkdir(source);
  await fs.writeFile(path.join(source, '.hidden'), 'hidden'); await fs.writeFile(path.join(source, 'a.txt'), 'asar fixture');
  const asar = require('@electron/asar'); const archive = path.join(root, 'app.asar');
  await asar.createPackage(source, archive);
  assert.equal(asar.extractFile(archive, 'a.txt').toString(), 'asar fixture');
  assert.ok(asar.listPackage(archive).some(p => p.endsWith('.hidden')));
  const modernRimraf = require('rimraf');
  for (const n of ['one.tmp', 'two.tmp']) await fs.writeFile(path.join(root, n), 'x');
  await promisify(modernRimraf)(path.join(root, '*.tmp').replaceAll('\\', '/'));
  assert.equal((await fs.readdir(root)).some(p => p.endsWith('.tmp')), false);
  const oldRimraf = createRequire(require.resolve('temp/package.json'))('rimraf');
  for (const rimraf of [modernRimraf, oldRimraf]) {
    for (const n of ['one.tmp', 'two.tmp']) await fs.writeFile(path.join(root, n), 'x');
    await promisify(rimraf)(path.join(root, '{one,two}.tmp').replaceAll('\\', '/'));
    assert.equal((await fs.readdir(root)).some(p => p.endsWith('.tmp')), false);
    for (const n of ['one.tmp', 'two.tmp']) await fs.writeFile(path.join(root, n), 'x');
    rimraf.sync(path.join(root, '{one,two}.tmp').replaceAll('\\', '/'));
    assert.equal((await fs.readdir(root)).some(p => p.endsWith('.tmp')), false);
  }
  const temp = require('temp').track(); const tmp = await temp.mkdir('trackpad-owned-');
  await fs.writeFile(path.join(tmp, 'a'), 'x'); await promisify(temp.cleanup)();
  await assert.rejects(fs.stat(tmp), { code: 'ENOENT' });
  const cache = require('flat-cache').load('fixture', path.join(root, 'cache'));
  cache.setKey('a', 1); cache.save(); cache.destroy();
  await assert.rejects(fs.stat(path.join(root, 'cache', 'fixture')), { code: 'ENOENT' });
});
