// Private build-tool bridge for asar3 and rimraf2/3. No glob7 source is used.
const modern = require('glob-modern');
const { braceExpand } = require('minimatch-modern');

function optionsFor(options = {}) {
  if (options.sync || options.withFileTypes || options.noprocess || options.nounique) {
    throw new Error('Unsupported legacy glob mode in Trackpad tooling');
  }
  return { ...options, windowsPathsNoEscape: options.windowsPathsNoEscape ?? process.platform === 'win32' };
}

function patternsFor(pattern, options) {
  if (typeof pattern !== 'string') throw new TypeError('Legacy glob pattern must be a string');
  return options.nonull ? braceExpand(pattern, options) : [pattern];
}

function finish(groups, patterns, options) {
  const matches = [...new Set(groups.flatMap((matches, i) =>
    matches.length || !options.nonull ? matches : fallback(patterns[i], options)))];
  return options.nosort ? matches : matches.sort((a, b) => a.localeCompare(b, 'en'));
}

function fallback(pattern, options) {
  if (!options.ignore) return [pattern];
  const normalized = optionsFor(options);
  const walker = new modern.Glob(pattern, normalized);
  const ignored = new modern.Ignore([].concat(options.ignore), normalized, walker.scurry.cwd);
  return ignored.ignored(walker.scurry.cwd.resolve(pattern)) ? [] : [pattern];
}

function glob(pattern, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  options ||= {};
  if (typeof callback !== 'function') throw new TypeError('Trackpad legacy glob requires a callback');
  // Keep both errors and results asynchronous, and do not call a throwing callback twice.
  Promise.resolve().then(async () => {
    const normalized = optionsFor(options); const patterns = patternsFor(pattern, options);
    return finish(await Promise.all(patterns.map(p => modern.glob(p, normalized))), patterns, options);
  }).then(matches => callback(null, matches), callback);
}

glob.glob = glob;
glob.sync = (pattern, options = {}) => {
  const normalized = optionsFor(options); const patterns = patternsFor(pattern, options);
  return finish(patterns.map(p => modern.globSync(p, normalized)), patterns, options);
};
glob.hasMagic = (pattern, options = {}) => modern.hasMagic(pattern,
  { ...optionsFor(options), magicalBraces: !options.nobrace });
module.exports = glob;
