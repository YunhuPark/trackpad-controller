// node-gyp12 expects a Writable. tar8 deliberately provides a file/Promise API.
// Spool with backpressure and hard bounds, then use the actual patched extractor.
const { Writable } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const modern = require('tar-modern');

const INPUT_LIMIT = 32 * 1024 * 1024;
const OUTPUT_LIMIT = 256 * 1024 * 1024;
const ENTRY_LIMIT = 20_000;

function boundedOptions(options) {
  let bytes = 0; let entries = 0;
  return { ...options, strict: true, preservePaths: false, filter(name, entry) {
    entries++; bytes += entry.size;
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entries > ENTRY_LIMIT || bytes > OUTPUT_LIMIT) {
      throw new Error('Header archive expansion limit');
    }
    return options.filter ? options.filter(name, entry) : true;
  } };
}

class HeaderExtractor extends Writable {
  constructor(options) {
    super();
    this.options = { ...options }; this.bytes = 0; this.temporaryDirectory = null;
    this.limit = options.maxInputBytes ?? INPUT_LIMIT;
    const timeout = options.maxInputMilliseconds ?? 120_000;
    if (!Number.isSafeInteger(this.limit) || this.limit < 1 || this.limit > INPUT_LIMIT ||
        !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) throw new Error('Invalid header archive limit');
    this.timer = setTimeout(() => this.destroy(new Error('Header archive input time limit')), timeout);
    this.timer.unref();
  }
  _construct(callback) {
    (async () => {
      this.temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'trackpad-tar-'));
      await fs.chmod(this.temporaryDirectory, 0o700);
      this.archive = path.join(this.temporaryDirectory, 'headers.tar');
      this.file = await fs.open(this.archive, 'wx', 0o600);
    })().then(() => callback(), callback);
  }
  _write(chunk, encoding, callback) {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) return callback(new Error('Header archive input limit'));
    this.file.writeFile(chunk).then(() => callback(), callback);
  }
  _final(callback) {
    clearTimeout(this.timer);
    this.operation = (async () => {
      await this.file.close(); this.file = null;
      await modern.extract(boundedOptions({ ...this.options, file: this.archive }));
    })();
    this.operation.then(() => callback(), callback);
  }
  _destroy(error, callback) {
    clearTimeout(this.timer);
    (async () => {
      // Wait for in-flight extraction before removing its input (including Windows).
      if (this.operation) await this.operation.catch(() => {});
      if (this.file) await this.file.close();
      if (this.archive) await fs.rm(this.archive, { force: true });
      if (this.temporaryDirectory) await fs.rmdir(this.temporaryDirectory);
      this.temporaryDirectory = null;
    })().then(() => callback(error), cleanupError => callback(error || cleanupError));
  }
}

function extract(options = {}) {
  if (options.sync) throw new Error('Synchronous header extraction is unsupported');
  if (!options.file) return new HeaderExtractor(options);
  return (async () => {
    const stat = await fs.stat(options.file);
    if (stat.size > INPUT_LIMIT) throw new Error('Header archive input limit');
    await modern.extract(boundedOptions(options));
  })();
}
module.exports = { extract, x: extract };
