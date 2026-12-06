// Tests of magic-r-flowr.mjs: node --test tests/node/*.test.mjs
// A fake flowR (fake-flowr.mjs) stands in for the real one; with MAGIC_R_FLOWR
// set, the last tests also run against a real flowR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as m from '../../magic-r-flowr.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fake = path.join(here, 'fake-flowr.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'magic-r-test-'));
const opts = extra => ({ backend: 'node', flowr: fake, noCache: true, rscript: undefined, ...extra });
function withEnv(env, f) {
	const old = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
	Object.assign(process.env, env);
	try {
		return f();
	} finally {
		for(const [k, v] of Object.entries(old)) {
			if(v === undefined) {
				delete process.env[k];
			} else {
				process.env[k] = v;
			}
		}
	}
}
async function document(code, extra = {}) {
	const dir = tmp();
	fs.writeFileSync(path.join(dir, 'doc.mr.R'), code);
	await m.documentCommand(opts(extra), [path.join(dir, 'doc.mr.R'), path.join(dir, 'doc.mr.cfg')]);
	return fs.readFileSync(path.join(dir, 'doc.mr.cfg'), 'utf8');
}

test('names magic-r can link', () => {
	for(const n of ['paste', 'paste0', 'as.numeric', '.libPaths', 'is_tibble', '%in%', '%>%', '%||%', '%%', 'x2']) {
		assert.ok(m.linkable(n), n);
	}
	for(const n of ['+', '[[', '[.data.frame', '$<-', '1x', '.1', '%a,b%', '%{%', '%<~%', 'a b', '']) {
		assert.ok(!m.linkable(n), n);
	}
});

test('TeX escapes', () => {
	assert.equal(m.tex('%in%'), '\\%in\\%');
	assert.equal(m.tex('a#b_c$d&e'), 'a\\#b_c\\$d\\&e');
	assert.equal(m.texMessage('a {b} \\c %d\nx\u00e4'), 'a b c d x');
});

test('a package entry groups names by topic', () => {
	const text = m.packageEntry('base', '4.5.3', [
		{ name: 'paste', docUrl: 'https://stat.ethz.ch/R-manual/R-devel/library/base/html/paste.html' },
		{ name: 'paste0', docUrl: 'https://stat.ethz.ch/R-manual/R-devel/library/base/html/paste.html' },
		{ name: '%in%', topic: 'match' },
		{ name: 'odd', docUrl: 'https://example.org/odd#x' },
		{ name: 'nodoc' },
		{ name: '[[', topic: 'Extract' },
		{ name: 'paste', topic: 'twice' }
	]);
	assert.equal(text, [
		'\\mrPackage[rman]{base}{4.5.3}{%', '\\N{paste,}%', '\\T{match}{\\%in\\%,}%', '\\T{paste}{paste0,}%',
		'\\U{https://example.org/odd\\#x}{odd,}%', '}'
	].join('\n'));
	assert.match(m.packageEntry('dplyr', '1', [{ name: 'filter', docUrl: 'https://rdrr.io/cran/dplyr/man/filter.html' }]), /^\\mrPackage\[cran\]\{dplyr\}/);
});

test('long lists wrap, and the URLs of a database are those of magic-r', () => {
	const names = Array.from({ length: 80 }, (_, i) => `name${i}`);
	const text = m.packageEntry('pkg', '1.0', [...names.map(name => ({ name, topic: name })), { name: '%op%', topic: 'ops' }]);
	assert.ok(text.split('\n').length > 4);
	assert.ok(text.split('\n').every(l => l.length < m.LINE_WIDTH + 20));
	const urls = m.databaseUrls(text);
	assert.equal(urls.get('https://rdrr.io/cran/pkg/man/name7.html')[0], 'pkg::name7');
	assert.deepEqual(urls.get('https://rdrr.io/cran/pkg/man/ops.html'), ['pkg::%op%']);
	assert.equal(urls.size, 81);
	assert.deepEqual(m.operators([text]), ['\\%op\\%']);
});

test('the help index decides topics', () => {
	const help = new Map([['%>%', 'pipe'], ['extract', 'aliases']]);
	const fns = [
		{ name: '%>%' },
		{ name: 'extract', docUrl: 'https://rdrr.io/cran/magrittr/man/extract.html' },
		{ name: 'f', docUrl: 'https://rdrr.io/cran/magrittr/man/f.html' },          // a guessed, dead link
		{ name: 'g', docUrl: 'https://rdrr.io/cran/magrittr/man/aliases.html' }     // a real topic
	];
	assert.deepEqual(m.withHelp(fns, help), [{ name: '%>%', topic: 'pipe' }, { name: 'extract', topic: 'aliases' }, fns[3]]);
	assert.equal(m.withHelp(fns, undefined), fns);
});

test('aliases of the help index that the package exports', () => {
	const help = new Map([['is.na', 'NA'], ['anyNA', 'NA'], ['internal', 'NA']]);
	const exported = [{ name: 'is.na' }, { name: 'anyNA' }];
	assert.deepEqual(m.helpAliases(help, [{ name: 'is.na' }], exported), [{ name: 'anyNA' }]);
	assert.deepEqual(m.helpAliases(help, [], undefined), []);
	assert.deepEqual(m.helpAliases(undefined, [], exported), []);
});

test('command lines and options', () => {
	assert.deepEqual(m.splitCommand(`docker run "a b" 'c' d\\e ""`), ['docker', 'run', 'a b', 'c', 'd\\e', '']);
	const { opts, rest } = m.parseArgs(['--backend', 'web', '--no-cache', 'in.R', '--timeout', '5', 'out.cfg', '--rscript', '-']);
	assert.deepEqual(rest, ['in.R', 'out.cfg']);
	assert.equal(opts.backend, 'web');
	assert.equal(opts.timeout, 5);
	assert.equal(opts.noCache, true);
	assert.equal(opts.rscript, undefined);
	assert.throws(() => m.parseArgs(['--flowr']), /needs a value/);
});

test('the configuration of flowR: the config lines merged, handed flowR, and part of the cache key', () => {
	const { config } = m.parseCode('## magic-r config {"notebook":{"runsPerCell":{"code":"any"}}}\n## magic-r config {"notebook":{"moves":"blocks","runsPerCell":{"inline":"once"}}}\nx');
	assert.deepEqual(config, { notebook: { runsPerCell: { code: 'any', inline: 'once' }, moves: 'blocks' } });
	const repl = new m.Repl('node', ['flowr'], { engine: 'default' });
	repl.answerKey = 'k';
	assert.deepEqual(repl.command(['x'], '/tmp'), ['flowr', '--no-ansi', '-e', 'x']);
	repl.configure(config);
	assert.deepEqual(repl.command(['x'], '/tmp'), ['flowr', '--config-json', JSON.stringify(config), '--no-ansi', '-e', 'x']);
	assert.notEqual(repl.answerKey, 'k');
});

test('blocks of the code', () => {
	const blocks = m.parseCode('x\n## magic-r block 3\na\n\nb\n## magic-r block 7\nc').blocks;
	assert.deepEqual(blocks, [{ id: '0', lines: ['x'] }, { id: '3', lines: ['a', '', 'b'] }, { id: '7', lines: ['c'] }]);
});

test('scopes split the blocks into programs', () => {
	const blocks = m.parseCode('## magic-r block 1\na\n## magic-r block 2\n## magic-r scope s\nb\n## magic-r block 3\nc\n## magic-r block 4\n## magic-r scope s\nd').blocks;
	assert.deepEqual(blocks.map(b => [b.id, b.scope]), [['1', undefined], ['2', 's'], ['3', undefined], ['4', 's']]);
	assert.deepEqual(m.scopesOf(blocks).map(g => g.map(b => b.id)), [['1', '3'], ['2', '4']]);
});

test('each scope is analyzed as a program of its own', async() => {
	const out = await document('## magic-r block 1\nlibrary(dplyr)\n## magic-r block 2\n## magic-r scope other\nrequire(magrittr)\n## magic-r block 3\nx <- 1\n');
	assert.match(out, /\\mrLoad\{1\}\{1\}\{dplyr\}/);
	assert.match(out, /\\mrLoad\{2\}\{1\}\{magrittr\}/);
	assert.match(out, /\\mrFlowBlocks\{1,3,2\}/);
});

/** what a link into the playground carries: its code, its other files, and its marks */
function playground(text) {
	const hash = /\\mrFlowrPlayground\{[^}]*\}\{([^}]*)\}/.exec(text)[1];
	const fields = Object.fromEntries(hash.split('&').map(f => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)]));
	const unpack = f => f === undefined ? undefined : (assert.equal(f[0], 't'), Buffer.from(f.slice(1), 'base64url').toString());
	const files = unpack(fields.o);
	return { code: unpack(fields.c), files: files && JSON.parse(files), marks: fields.h && decodeURIComponent(fields.h), ...fields.p ? { at: fields.p } : {} };
}

test('a playground link starts with the packages of mrlibrary', () => {
	const code = (lib, body) => `## magic-r request {"kind":"playground", "name":"pg-1", "block":"1", "marks":["2@x"], "library":${lib}}\n## magic-r block 1\n${body}`;
	const decode = t => {
		const m = /\\mrFlowrPlayground\{pg-1\}\{c=t([^&}]*)(?:&h=([^&}]*))?(?:&p=[^}]*)?\}/.exec(t);
		return [Buffer.from(m[1], 'base64url').toString(), m[2]];
	};
	assert.deepEqual(decode(m.playgroundTexts(code('["dplyr"]', 'y <- 1\nx <- y'))[0]), ['library(dplyr)\ny <- 1\nx <- y', '3@x']);
	// the cursor is on the first criterion, moved down with it, so the page opens on its slice
	assert.match(m.playgroundTexts(code('["dplyr"]', 'y <- 1\nx <- y'))[0], /&p=3:1\}$/);
	assert.match(m.playgroundTexts(code('["dplyr"]', 'y <- 1\nz <- 2; x <- y'))[0], /&p=3:9\}$/);
	assert.deepEqual(decode(m.playgroundTexts(code('["dplyr"]', 'library(dplyr)\nx <- 1'))[0])[0], 'library(dplyr)\nx <- 1');
	assert.deepEqual(decode(m.playgroundTexts(code('[]', 'y <- 1\nx <- y'))[0]), ['y <- 1\nx <- y', '2@x']);
});

test('a playground link without a listing: code, a file, a notebook, a project', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-play-'));
	fs.mkdirSync(path.join(dir, 'p'));
	fs.writeFileSync(path.join(dir, 'p', 'util.R'), 'double <- function(x) 2 * x\n');
	fs.writeFileSync(path.join(dir, 'p', 'main.R'), 'source("util.R")\n');
	fs.writeFileSync(path.join(dir, 'nb.Rmd'), '```{r}\nx <- 1\n```\n');
	const link = extra => m.playgroundTexts(`## magic-r request {"kind":"playground", "name":"pu-1", "marks":[], ${extra}}`)[0];
	assert.deepEqual(playground(link('"prefix":"x <- 1; mean(x)"')), { code: 'x <- 1\nmean(x)', files: undefined, marks: undefined });
	assert.match(link(`"paths":["${path.join(dir, 'nb.Rmd')}"]`), /&n=nb\.Rmd\}$/);
	const project = playground(link(`"paths":["${path.join(dir, 'p')}"]`));
	assert.deepEqual([project.code, project.files], ['source("util.R")', [['util.R', 'double <- function(x) 2 * x']]]);
	assert.match(link(`"paths":["${path.join(dir, 'p')}"]`), /&n=main\.R\}$/);
	assert.deepEqual(m.playgroundTexts('## magic-r request {"kind":"playground", "name":"pu-1", "paths":["missing.R"]}'), []);
	fs.rmSync(dir, { recursive: true });
});

test('the plain scan finds loads', () => {
	const { entries } = m.detectByScan(m.parseCode([
		'## magic-r block 1', 'library(dplyr); require("tidyr") # library(no)',
		'pacman::p_load(purrr, "glue")', 'x <- stats::sd(y) + base:::f', 'z$a::b # z$(a::b)'
	].join('\n')).blocks);
	assert.deepEqual(entries.map(e => [e.pkg, e.attach, e.at[1]]), [
		['dplyr', true, 1], ['tidyr', true, 1], ['purrr', true, 2], ['glue', true, 2], ['pacman', false, 2],
		['stats', false, 3], ['base', false, 3], ['a', false, 4]
	]);
});

test('prefixes split what a search would truncate', () => {
	assert.deepEqual(m.planPrefixes(['a', 'b'], 5), ['']);
	assert.deepEqual(m.planPrefixes(['aa', 'ab', 'ba', 'a'], 2).sort(), ['a\0', 'aa', 'ab', 'b']);
	assert.equal(m.globOf(''), '?*');
	assert.equal(m.globOf('a'), 'a*');
	assert.equal(m.globOf('%*'), '%?*');
	assert.equal(m.globOf('a\0'), 'a');
});

test('the answers of flowR', () => {
	assert.deepEqual(m.answers('{"a":1}\nnoise\nInvalid query\n{"b":2}\n{broken'), [{ a: 1 }, undefined, { b: 2 }, undefined]);
	assert.throws(() => m.libraryEntries({}), /no library entries/);
	const entries = m.libraryEntries({
		dependencies: { library: [
			{ nodeId: 3, functionName: 'library', value: 'dplyr', derivedRange: { raw: '=1.2.1' } },
			{ nodeId: 4, functionName: ['p_load', 'pacman', false], value: 'purrr' },
			{ nodeId: 5, functionName: '::', value: 'stats' },
			{ nodeId: 6, functionName: 'library', value: 'unknown package name' }
		] },
		'location-map': { map: { ids: { 3: [0, [2, 1, 2, 7]], 4: [0, [5, 1, 5, 9]] } } }
	});
	assert.deepEqual(entries.map(e => [e.pkg, e.attach, e.line, e.version]),
		[['dplyr', true, 2, '1.2.1'], ['purrr', true, 5, undefined], ['stats', false, undefined, undefined]]);
});

test('a document: packages, loads, and operators', async() => {
	const out = await document('## magic-r block 2\nx <- 1\nlibrary(dplyr)\n## magic-r block 5\nrequire(magrittr)\nnothing::f\n');
	assert.match(out, /^% magic-r: the packages of the document, found by node flowR 2\.16\.1\n\\mrFlowrStatus\{ok\}\{node flowR 2\.16\.1\}\n/);
	assert.match(out, /\\mrPackage\[cran\]\{dplyr\}\{1\.2\.1\}\{%\n/);
	assert.match(out, /\\T\{reexports\}\{\\%>\\%,\}%/);
	assert.match(out, /\\mrPackage\[cran\]\{magrittr\}\{2\.0\.5\}/);
	assert.match(out, /\\mrOperators\{\\%<>\\%,\\%>\\%\}/);
	assert.match(out, /\\mrUses\{dplyr\}\n\\mrUses\{magrittr\}\n\\mrLoad\{2\}\{2\}\{dplyr\}\n\\mrLoad\{5\}\{1\}\{magrittr\}\n\\mrFlowBlocks\{2,5\}\n$/);
	assert.doesNotMatch(out, /\\mrPackage[^\n]*nothing/);
});

test('truncated searches split until they are complete', async() => {
	const out = await withEnv({ FAKE_MAX: '2' }, () => document('## magic-r block 1\nlibrary(dplyr)\n'));
	for(const n of ['filter', 'mutate', 'across', 'arrange', 'n']) {
		assert.match(out, new RegExp(`(?<=[{,\\n])${n},`), n);
	}
});

test('a block that does not parse is skipped, the others count', async() => {
	const out = await document('## magic-r block 1\nlibrary(dplyr)\n## magic-r block 2\nf(((\n## magic-r block 3\nlibrary(magrittr)\n');
	assert.match(out, /\\mrFlowrSkipped\{2\}/);
	assert.match(out, /\\mrLoad\{1\}\{1\}\{dplyr\}/);
	assert.match(out, /\\mrLoad\{3\}\{1\}\{magrittr\}/);
});

test('flowR\'s errors in an answer are told as such', () => {
	assert.equal(m.answerError({ dataflow: { graph: {} }, 'location-map': {} }), undefined);
	assert.equal(m.answerError(null), undefined);
	assert.equal(m.answerError({ 'static-slice': { results: {}, error: 'the slicing criteria \'9@zz\' match no element of the program' } }),
		'static-slice: the slicing criteria \'9@zz\' match no element of the program');
	assert.match(m.answerError({ dataflow: { error: 'At least one request must be set to run the analysis pipeline\n Report a Bug: https://x' } }),
		/^dataflow: flowR found no R code in the file it was given/);
	// in a batch of slices, the error belongs to the slices without a result
	const b = { slices: 2, queries: [{ type: 'static-slice', criteria: ['2@y'] }, { type: 'static-slice', criteria: ['9@zz'] }] };
	const a = { 'static-slice': { results: { '2@y': { slice: { result: [1] } } }, error: 'the slicing criteria \'9@zz\' match no element of the program' } };
	assert.equal(m.answerError(m.memberAnswer(b, { slice: 0 }, a)), undefined);
	assert.deepEqual(m.memberAnswer(b, { slice: 0 }, a)['static-slice'].results, { '2@y': { slice: { result: [1] } } });
	// the slice without a result runs alone, where flowR tells its own error
	assert.equal(m.memberAnswer(b, { slice: 1 }, a), undefined);
});

test('failures become a status, never a missing file', async() => {
	for(const [mode, why] of [['crash', /no answers from flowR: TypeError: boom/], ['notflowr', /node: not flowR/], ['old', /answered none of the analyses/],
		['nofile', /node: dependencies: flowR found no R code in the file it was given \(the file is missing/]]) {
		const out = await withEnv({ FAKE_MODE: mode }, () => document('## magic-r block 1\nlibrary(dplyr)\n'));
		assert.match(out, /^\\mrFlowrStatus\{failed\}\{/, mode);
		assert.match(out, why, mode);
	}
	const none = await document('library(x)\n', { flowr: path.join(here, 'does-not-exist') });
	assert.match(none, /^\\mrFlowrStatus\{failed\}\{cannot run/);
	assert.match(await document('library(x)\n', { backend: 'nothing' }), /unknown backend nothing/);
});

test('packages are cached per flowR and package version', async() => {
	const cache = tmp();
	const first = await document('library(dplyr)\n', { noCache: false, cache });
	const file = path.join(cache, 'flowr-2.16.1-f4', 'dplyr@1.2.1.cfg');
	assert.ok(fs.existsSync(file));
	fs.writeFileSync(file, '\\mrPackage{dplyr}{1.2.1}{\\N{cached,}}\n');
	const second = await document('library(dplyr)\n', { noCache: false, cache });
	assert.match(second, /\\N\{cached,\}/);
	assert.notEqual(first, second);
});

test('the web backend reads the table of the signature browser', async() => {
	const names = ['%>%\t1::::', 'filter\t0:t:2,2:t:3', 'n\t0::0:context', 'hidden\t0:u', 'method\t0:m', '[[.x\t0'].join('\n');
	const packages = ['dplyr\t1.2.1\t0', 'magrittr\t2.0.5\t0', 'stats\t4.5.3\t1'].join('\n');
	const table = m.parseTable(`${names}\n\n${packages}`);
	assert.deepEqual(table.byName.get('dplyr'), { version: '1.2.1', fns: [{ name: 'filter', topic: 'filter' }, { name: 'n', topic: 'context' }] });
	assert.deepEqual(table.byName.get('magrittr').fns, [{ name: '%>%', topic: '%>%' }]);
	// served from a local page, cached
	const cache = tmp();
	const page = path.join(cache, 'page.html');
	const data = zlib.gzipSync(Buffer.from(`${names}\n\n${packages}`)).toString('base64');
	fs.writeFileSync(page, `<html><script type="text/plain" id="data">${data}</script></html>`);
	const web = new m.Web({ cache, page: 'file://' + page });
	web.load = async function() {
		const html = fs.readFileSync(page, 'utf8');
		this.table = m.parseTable(zlib.gunzipSync(Buffer.from(/id="data">([^<]*)</.exec(html)[1], 'base64')).toString());
		return this.table;
	};
	const text = await m.documentText(web, '## magic-r block 1\nlibrary(dplyr)\nx %>% stats::sd()\n', { noCache: true }, tmp());
	assert.match(text, /\\mrFlowrStatus\{ok\}\{web sigdb\}/);
	assert.match(text, /\\mrPackage\[cran\]\{dplyr\}\{1\.2\.1\}\{%\n\\N\{filter,\}%\n\\T\{context\}\{n,\}%/);
	assert.match(text, /\\mrUses\{stats\}/);
	assert.match(text, /\\mrLoad\{1\}\{1\}\{dplyr\}/);
});

test('backends: an explicit one, and auto without anything', () => {
	assert.deepEqual(m.backends({ backend: 'node', flowr: 'x y' }).map(b => [b.name, b.argv]), [['node', ['x', 'y']]]);
	const auto = withEnv({ PATH: '', MAGIC_R_FLOWR: '' }, () => m.backends({}));
	assert.deepEqual(auto.map(b => b.name), ['web']);
	const docker = new m.Repl('docker', dir => ['docker', 'run', dir], { mount: '/work' });
	assert.equal(docker.query([{ type: 'x' }], '/tmp/a', 'doc.R'), ':query* "[{\\"type\\":\\"x\\"}]" file:///work/doc.R');
	assert.deepEqual(docker.prefix('/tmp/a'), ['docker', 'run', '/tmp/a']);
});

// the pages of the link check, without the network: `pages` answer 200, `other` its status, all others 404
function stubFetch(t, pages = null, other = new Map()) {
	t.mock.method(globalThis, 'fetch', async url => ({ status: !pages || pages.has(url) ? 200 : other.get(url) ?? 404 }));
}

test('generate writes a database for a list of packages', async t => {
	stubFetch(t);
	const dir = tmp();
	fs.writeFileSync(path.join(dir, 'list.txt'), '# comment\nbase dplyr\nmagrittr\n');
	await m.generateCommand(opts({ output: path.join(dir, 'out.cfg') }), [path.join(dir, 'list.txt')]);
	const text = fs.readFileSync(path.join(dir, 'out.cfg'), 'utf8');
	assert.deepEqual([...text.matchAll(/\\mrPackage\[(\w+)\]\{(\w+)\}/g)].map(x => x[1] + ':' + x[2]), ['rman:base', 'cran:dplyr', 'cran:magrittr']);
	assert.match(text, /\n\\mrOperators\{\\%<>\\%,\\%>\\%,\\%in\\%\}\n$/);
	fs.writeFileSync(path.join(dir, 'list.txt'), 'nosuchpackage\n');
	await assert.rejects(m.generateCommand(opts({ output: path.join(dir, 'out.cfg') }), [path.join(dir, 'list.txt')]), /no package nosuchpackage/);
});

const real = process.env.MAGIC_R_FLOWR;
test('a real flowR', { skip: !real && 'MAGIC_R_FLOWR is not set' }, async() => {
	const out = await document('## magic-r block 1\npkgs <- c("dplyr")\nfor (p in pkgs) library(p, character.only = TRUE)\nx <- magrittr::`%>%`\n', { flowr: real });
	assert.match(out, /\\mrFlowrStatus\{ok\}\{node flowR \d+\.\d+\.\d+\}/);
	assert.match(out, /\\mrLoad\{1\}\{2\}\{dplyr\}/);
	assert.match(out, /\\mrPackage\[cran\]\{dplyr\}/);
	assert.match(out, /\\mrUses\{magrittr\}/);
});

// flowR has the cell-order query since 2.17.14
test('a real flowR orders the cells of a notebook', { skip: !real && 'MAGIC_R_FLOWR is not set' }, async() => {
	const code = '## magic-r block 1\n## magic-r label a\nx <- 1\n## magic-r block 2\n## magic-r label b\nx\n'
		+ '## magic-r request {"kind":"notebook","name":"n","block":"a,b","session":"b,a"}\n'
		+ '## magic-r request {"kind":"cell-graph","name":"g","block":"a,b"}\n'
		+ '## magic-r request {"kind":"cell-orders","name":"o","block":"a,b"}\n';
	const out = await document(code, { flowr: real });
	assert.doesNotMatch(out, /mrFlowrLacks|mrFlowrRequestsFailed/);
	assert.match(out, /\\mrNotebookCell\{n\}\{a\}/);
	assert.match(out, /\\mrNotebookCell\{n\}\{b\}/);
	assert.match(out, /\\mrFlowrGraph\{g\}\{.*\\mrGraphGroup\{a\}/);
	assert.match(out, /\\mrFlowrGraph\{o\}\{.*nbstart/);
});

test('pruning drops the names of dead pages', () => {
	const text = m.packageEntry('pkg', '1.0', [
		{ name: 'alive', topic: 'alive' }, { name: 'gone', topic: 'gone' },
		{ name: 'a', topic: 'shared' }, { name: 'b', topic: 'shared' }, { name: '%op%', topic: 'dead' }
	]) + '\n\\mrOperators{\\%op\\%}\n';
	const pruned = m.prune(text, new Set(['https://rdrr.io/cran/pkg/man/gone.html', 'https://rdrr.io/cran/pkg/man/dead.html']));
	assert.deepEqual([...m.databaseUrls(pruned).values()].flat(), ['pkg::alive', 'pkg::a', 'pkg::b']);
	assert.match(pruned, /\\mrOperators\{\}\n$/);
	assert.equal(m.prune(text, new Set()), text);
});

test('pruning moves names to their fallback page', () => {
	const text = m.packageEntry('pkg', '1.0', [{ name: 'a', topic: 'gone' }, { name: 'b', topic: 'gone' }]) + '\n\\mrOperators{}\n';
	const pruned = m.prune(text, new Set(['https://rdrr.io/cran/pkg/man/gone.html']), new Map([['pkg::a', 'https://example.org/a.html']]));
	assert.deepEqual([...m.databaseUrls(pruned)], [['https://example.org/a.html', ['pkg::a']]]);
	assert.match(pruned, /\\U\{https:\/\/example\.org\/a\.html\}\{a,\}%/);
});

test('fallback pages of a dead page', () => {
	assert.deepEqual(m.fallbackUrls('cran', 'pkg', 'https://rdrr.io/cran/pkg/man/topic.html', 'f'), [
		'https://rdrr.io/cran/pkg/man/f.html',
		'https://search.r-project.org/CRAN/refmans/pkg/html/topic.html',
		'https://search.r-project.org/CRAN/refmans/pkg/html/f.html'
	]);
	assert.deepEqual(m.fallbackUrls('rman', 'stats', 'https://stat.ethz.ch/R-manual/R-devel/library/stats/html/f.html', 'f'),
		['https://search.r-project.org/R/refmans/stats/html/f.html']);
});

test('the link check moves or drops the names of dead pages', async t => {
	stubFetch(t, new Set(['https://rdrr.io/cran/pkg/man/ok.html', 'https://search.r-project.org/CRAN/refmans/pkg/html/gone.html']));
	const text = m.packageEntry('pkg', '1.0', [{ name: 'ok', topic: 'ok' }, { name: 'a', topic: 'gone' }, { name: 'lost', topic: 'lost' }]) + '\n\\mrOperators{}\n';
	const r = await m.checkLinks(text, () => {});
	assert.deepEqual([r.checked, r.failed, r.moved], [3, 2, 1]);
	assert.deepEqual([...m.databaseUrls(r.text)], [
		['https://rdrr.io/cran/pkg/man/ok.html', ['pkg::ok']],
		['https://search.r-project.org/CRAN/refmans/pkg/html/gone.html', ['pkg::a']]
	]);
});

// a dataflow answer of flowR for: f <- function(x) x / p <- "a" / library(p, character.only = TRUE) / f(p)
const flowAnswer = {
	dataflow: { graph: {
		vertexInformation: [
			[0, { tag: 'vdef' }], [1, { tag: 'vdef' }], [2, { tag: 'use' }], [3, { tag: 'fdef', params: { 1: true } }],
			[4, { tag: 'vdef' }], [5, { tag: 'use' }], [6, { tag: 'use' }], [7, { tag: 'fcall', name: 'library' }],
			[8, { tag: 'fcall', name: 'f' }], [9, { tag: 'use' }], [10, { tag: 'value' }]
		],
		edgeInformation: [
			[0, [[3, { types: 2 }]]], [2, [[1, { types: 1 }]]], [5, [[4, { types: 1 }]]], [6, [[10, { types: 1 }]]],
			[8, [[0, { types: 1 }], ['built-in:f', { types: 4 }]]], [9, [[4, { types: 1 }]]]
		]
	} },
	'location-map': { map: { ids: {
		0: [0, [1, 1, 1, 1]], 1: [0, [1, 15, 1, 15]], 2: [0, [1, 18, 1, 18]], 3: [0, [1, 6, 1, 18]],
		4: [0, [2, 1, 2, 1]], 5: [0, [3, 9, 3, 9]], 6: [0, [3, 12, 3, 25]], 7: [0, [3, 1, 3, 7]],
		8: [0, [4, 1, 4, 1]], 9: [0, [4, 3, 4, 3]], 10: [0, [3, 29, 3, 32]]
	} } },
	dependencies: { read: [{ nodeId: 7, value: 'x.csv' }], write: [{ nodeId: 8, value: 'stdout' }] }
};
const flowSource = ['f <- function(x) x', 'p <- "a"', 'library(p, character.only = TRUE)', 'f(p)'];
const flowUnit = { answer: flowAnswer, at: l => ['5', l], source: l => flowSource[l - 1], ids: ['5'] };

test('flowR decides definitions, uses, arguments, and names of packages', () => {
	assert.deepEqual(m.flowFacts(flowUnit), [
		'\\mrFlowDef{5@1@1}{fun}', '\\mrFlowDef{5@1@15}{param}', '\\mrFlowRef{5@1@18}{param}{5@1@15}',
		'\\mrFlowDef{5@2@1}{var}', '\\mrFlowRef{5@3@9}{var}{5@2@1}', '\\mrFlowArg{5@3@12}', '\\mrFlowExt{5@3@1}',
		'\\mrFlowRef{5@4@1}{fun}{5@1@1}', '\\mrFlowRef{5@4@3}{var}{5@2@1}'
	]);
	assert.deepEqual(m.dependencyLines(flowUnit), ['\\mrFlowLine{5@3}{read}', '\\mrFlowLine{5@4}{output}']);
	assert.deepEqual(m.flowFacts({ ...flowUnit, answer: {} }), []);
});

test('code, labels, and requests', () => {
	const { blocks, requests } = m.parseCode([
		'## magic-r block 1', '## magic-r label demo', 'x', '## magic-r request {"kind":"slice","name":"s"}', 'y',
		'## magic-r request {broken'
	].join('\n'));
	assert.deepEqual(blocks, [{ id: '1', label: 'demo', lines: ['x', 'y', '## magic-r request {broken'] }]);
	assert.deepEqual(requests, [{ kind: 'slice', name: 's' }]);
});

test('graphs are laid out in layers, requests answer', () => {
	const nodes = [{ id: 'a', label: ['a'], pos: 1 }, { id: 'b', label: ['b'], pos: 2 }, { id: 'c', label: ['c'], pos: 3 }];
	const placed = m.layout(nodes, [{ from: 'b', to: 'a' }, { from: 'c', to: 'b' }, { from: 'a', to: 'c' }]);
	assert.equal(new Set(placed.map(n => n.y)).size, 3); // the cycle is broken, a chain remains
	assert.ok(placed.every(n => Number.isFinite(n.x)));
	// a deep graph whose long edges put thousands of points into each layer (the dataflow graph of a
	// long script): in about linear time, and the nodes of a layer do not overlap
	const deep = Array.from({ length: 1200 }, (_, i) => ({ id: `n${i}`, label: [`name${i}`], pos: i }));
	const reads = deep.flatMap((n, i) => i < 8 ? [] : [{ from: n.id, to: `n${i - 8}` }, { from: n.id, to: `n${i % 8}` }]);
	const start = Date.now();
	const laid = m.layout(deep, reads);
	assert.ok(Date.now() - start < 20000, `took ${Date.now() - start} ms`);
	for(const row of Map.groupBy(laid, n => n.y).values()) {
		row.sort((p, q) => p.x - q.x).forEach((n, i) => i && assert.ok(n.x - row[i - 1].x >= (n.w + row[i - 1].w) / 2 - 0.02, `${row[i - 1].id} and ${n.id} overlap`));
	}
	const graph = m.dataflowGraph('g', flowAnswer, flowSource);
	assert.match(graph, /^\\mrFlowrGraph\{g\}\{\\mrGraphNode\[[\d.]+\]\{v0\}/);
	assert.match(graph, /\\mrGraphPath\{reads\}\{\(mr-v2\.north\) -- \(mr-v1\.south\)\}/);
	assert.equal(m.texText('a{b}%'), 'a{\\char123}b{\\char125}{\\char37}');
	assert.deepEqual(m.sliceLines({ 'static-slice': { results: { '2@y': { slice: { result: [4, 9] } } } }, ...flowAnswer }), [2, 4]);
	assert.equal(m.pointer({ a: [{ b: 'x' }] }, '/a/0/b'), 'x');
	assert.equal(m.pointer({ a: [1, 2] }, '/a'), '1, 2');
	assert.equal(m.pointer({ a: 1 }, '/b'), '??');
	const dir = tmp();
	const repl = { file: (d, f) => f, query: (q, d, f) => JSON.stringify(q) + f, exec: cmds => cmds.map(c => c.includes('static-slice') ? { ...flowAnswer, 'static-slice': { results: { '4:3': {} } } } : flowAnswer) };
	const blocks = [{ id: '1', label: 'demo', lines: flowSource }];
	assert.deepEqual(m.requestTexts(repl, [
		{ kind: 'slice', name: 's', block: 'demo', criterion: '4@p' }, { kind: 'query', name: 'q', query: [{ type: 'x' }], path: '/dependencies/read/0/value' },
		{ kind: 'slice', name: 'bad name' }, { kind: 'slice', name: 'missing', block: 'nowhere' }
	], blocks, dir), ['\\mrFlowrRequestsFailed{slice s: its criteria match nothing}', '\\mrFlowrResult{q}{x.csv}']);
});

test('versions of flowR can be required', async() => {
	assert.ok(m.satisfies('2.15.10', '2.15.10'));
	assert.ok(m.satisfies('2.15.10', '>=2.15'));
	assert.ok(!m.satisfies('2.15.10', '>2.15.10'));
	assert.ok(m.satisfies('2.15.10', '<3'));
	assert.ok(!m.satisfies(undefined, '>=1'));
	assert.throws(() => m.satisfies('1', 'newest'), /cannot read/);
	assert.match(await document('library(dplyr)\n', { requireVersion: '>=3' }), /failed\}\{node: flowR 2\.16\.1 does not satisfy >=3/);
	assert.match(await document('library(dplyr)\n', { requireVersion: '>=2.15' }), /\\mrFlowrStatus\{ok\}/);
});

test('the linter marks the columns of its findings, backtick names link at their words', () => {
	const answer = { linter: { results: {
		'unused-definitions': { results: [{ certainty: 'uncertain', loc: [1, 1, 1, 6] }] },
		'absolute-file-paths': { results: [{ certainty: 'certain', loc: [1, 20, 2, 3] }] },
		'dead-code': { results: [] }
	} } };
	assert.deepEqual(m.lintTexts('4', answer, ['unused <- read.csv("/tmp/x.csv")', 'abc']), [
		'\\mrFlowLint{4@1}{1}{6}{uncertain}', '\\mrFlowLint{4@1}{20}{32}{certain}', '\\mrFlowLint{4@2}{1}{3}{certain}',
		'\\mrFlowLintNote{4@1}{\\mrLintRule{unused-definitions}{Unused-Definitions}, \\mrLintRule{absolute-file-paths}{Absolute-File-Paths}}',
		'\\mrFlowLintPlay{4@1}{lint:unused-definitions,lint:absolute-file-paths}{1}', '\\mrFlowLintPlay{4@2}{lint:absolute-file-paths}{1}'
	]);
	// the cells of a notebook: C3 used the data of C4 when it ran again, C2 reads what only C3 provides
	const nb = { name: 'run', files: [{ name: 'C1' }, { name: 'C2' }, { name: 'C3' }, { name: 'C4' }], session: 'C1,C3,C2,C4,C3' };
	const nbAnswer = { 'cell-order': { results: [{
		failures: [{ cell: 1, missing: [{ name: 'x', resource: 'variable', providers: [2] }] }],
		orders:   [[0, 2, 1, 3]],
		states:   [{ cell: 0, state: 'up to date' }, { cell: 1, state: 'up to date' }, { cell: 2, state: 'out of order', below: { name: 'data', resource: 'variable', providers: [1, 3] } }, { cell: 3, state: 'stale', because: 0 }]
	}] } };
	assert.deepEqual(m.notebookTexts(nb, nbAnswer), [
		'\\mrNotebookCell{run}{C1}{up to date}{}{}{1}', '\\mrNotebookCell{run}{C2}{up to date}{reads x of C3}{}{3}',
		'\\mrNotebookCell{run}{C3}{out of order}{}{used data of C4}{2,5}', '\\mrNotebookCell{run}{C4}{stale}{}{C1 changed or ran again}{4}',
		'\\mrNotebookRun{run}{C1}{up to date}', '\\mrNotebookRun{run}{C3}{}', '\\mrNotebookRun{run}{C2}{up to date}', '\\mrNotebookRun{run}{C4}{stale}', '\\mrNotebookRun{run}{C3}{out of order}',
		'\\mrNotebookTop{run}{C2}{C1,C3,C2,C4}'
	]);
	// the next steps of the session (flowR 2.17.21 or later): a mark for each cell and why, the cells by name
	const pkg = { name: 'ggplot', resource: 'package', anyOf: [{ name: 'ggplot2' }, { name: 'ggplot2' }], providers: [0] };
	const data = { name: 'data', resource: 'variable', anyOf: [], providers: [1, 3] };
	const nextAnswer = { 'cell-order': { results: [{ ...nbAnswer['cell-order'].results[0], nextSteps: [
		{ cell: 0, mark: 'safe' },
		{ cell: 1, mark: 'ran', unblocks: [3] },
		{ cell: 2, mark: 'blocked', missing: [pkg, data] },
		{ cell: 3, mark: 'strands', stranded: [1, 2], stuck: [data, data] }
	] }] } };
	const next = m.notebookTexts(nb, nextAnswer).filter(t => t.startsWith('\\mrNotebookNext'));
	assert.deepEqual(next, [
		'\\mrNotebookNext{run}{C1}{safe}{}',
		'\\mrNotebookNext{run}{C2}{ran}{running it again unblocks \\mrCellName{C4}}',
		'\\mrNotebookNext{run}{C3}{blocked}{needs \\mrNextCode{ggplot2}, which \\mrCellName{C1} attaches; \\mrNextCode{data}, which either \\mrCellName{C2} or \\mrCellName{C4} provides}',
		'\\mrNotebookNext{run}{C4}{strands}{strands the notebook, as \\mrCellName{C2} and \\mrCellName{C3} still need \\mrNextCode{data}}'
	]);
	assert.equal(m.nextNote({ cell: 0, mark: 'safe', changes: [{ symbol: { name: 'data' }, seenBy: [2] }] }, i => `C${i + 1}`),
		'redefines \\mrNextCode{data}, which \\mrCellName{C3} reads');
	// cells edited since their last run go along with the session
	assert.deepEqual(m.REQUESTS.notebook({ ...nb, edited: 'C2' }, {})[0].edited, [1]);
	assert.equal(m.REQUESTS.notebook(nb, {})[0].edited, undefined);
	// the key counts: one more cell-order query per assumption on how cells run, and its count
	const counted = { ...nb, counts: true };
	assert.equal(m.REQUESTS.notebook(counted, { countsOrders: false }).length, 1);
	const asked = m.REQUESTS.notebook(counted, { countsOrders: true });
	assert.equal(asked.length, 1 + m.ASSUMPTIONS.length);
	assert.deepEqual(asked[2], { type: 'cell-order', cells: asked[0].cells, runs: 'once', moves: 'never-jump-back' });
	const countAnswer = { 'cell-order': { results: [nbAnswer['cell-order'].results[0], ...m.ASSUMPTIONS.map((_, k) => ({ count: k, possible: k < 4 ? 24 : undefined }))] } };
	const texts = m.notebookTexts(counted, countAnswer);
	assert.ok(texts.includes('\\mrNotebookCount{run}{once}{any}{0}{24}'));
	assert.ok(texts.includes('\\mrNotebookCount{run}{any}{blocks}{15}{}'));
	// the arrows of a notebook: from the read of a cell to where another cell binds the name, beside the code
	const facts = { cells: [
		{ needs: [{ name: 'total', range: [1, 7, 1, 11], providers: [1] }, { name: 'n', range: [1, 13, 1, 13], providers: [0], soft: true }], effects: [] },
		{ needs: [], effects: [{ binds: { name: 'total' }, range: [2, 1, 2, 5] }] }
	] };
	assert.deepEqual(m.notebookArrows({ name: 'o', files: [{ name: 'show', from: 1 }, { name: 'make', from: 2 }] }, facts, ['print(total, n)', 'total <- 1']), [
		'\\mrNotebookCellStart{o}{show}{1}', '\\mrNotebookCellStart{o}{make}{2}', '\\mrFlowArrow{nb-o}{1}{7}{2}{1}{1}{0}{0}{0/1/1/1/1/15}'
	]);
	const unit = {
		answer: {
			dataflow: { graph: { vertexInformation: [[0, { tag: 'vdef' }], [1, { tag: 'use' }]], edgeInformation: [[1, [[0, { types: 1 }]]]] } },
			'location-map': { map: { ids: { 0: [0, [1, 1, 1, 8]], 1: [0, [2, 1, 2, 8]] } } }
		},
		at: l => ['2', l], source: l => ['`my var` <- 1', '`my var`'][l - 1]
	};
	assert.deepEqual(m.flowFacts(unit), [
		'\\mrFlowDef{2@1@2}{var}', '\\mrFlowRef{2@1@5}{var}{2@1@2}', '\\mrFlowRef{2@2@2}{var}{2@1@2}', '\\mrFlowRef{2@2@5}{var}{2@1@2}'
	]);
});

test('a call over several lines marks all of them, a string or comment does not close it', () => {
	const src = ['plot(x,', '  main = "a (b",  # )', '  col = "blue")', 'y'];
	assert.equal(m.callEnd(l => src[l - 1], 1, 4), 3);
	assert.equal(m.callEnd(l => src[l - 1], 4, 1), 4);
	const unit = {
		answer: { dependencies: { visualize: [{ nodeId: 1 }] }, 'location-map': { map: { ids: { 1: [0, [1, 1, 1, 4]] } } } },
		at: l => ['3', l], source: l => src[l - 1]
	};
	assert.deepEqual(m.dependencyLines(unit), ['\\mrFlowLine{3@1}{visualize}', '\\mrFlowLine{3@2}{visualize}', '\\mrFlowLine{3@3}{visualize}']);
});

test('arrows start only at the names of the criteria, in their colors', () => {
	assert.deepEqual(m.arrowTexts('5', flowAnswer, flowSource, ['4@p']), [
		'\\mrFlowArrow{5}{4}{3}{2}{1}{1}{0}{0}{0/1/1/1/1/33}', '\\mrFlowArrowCriterion{5}{4}{3}{1}'
	]);
	assert.deepEqual(m.arrowTexts('5', flowAnswer, flowSource, ['4@f', ' 4:3']), [
		'\\mrFlowArrow{5}{4}{1}{1}{1}{1}{1}{0}{1/1/1/1/1/33}', '\\mrFlowArrow{5}{4}{3}{2}{1}{2}{0}{0}{0/1/1/1/1/33}',
		'\\mrFlowArrowCriterion{5}{4}{1}{1}', '\\mrFlowArrowCriterion{5}{4}{3}{2}'
	]);
	assert.deepEqual(m.place('3@[1]p', flowSource), [3, 9]);
	// a use in the line of its definition stays below it, apart from the arrows that leave the line
	assert.deepEqual(m.arrowTracks([{ lu: 3, cu: 32, ld: 1, cd: 1 }, { lu: 3, cu: 32, ld: 3, cd: 23 }], [], 'side')
		.map(a => [a.ut, a.dt, a.lane]), [[1, 0, 0], [0, 0, 0]]);
});

test('criteria can name the nth occurrence of a name in a line', () => {
	const lines = ['total <- 0', 'for (v in c(1, 4, 9)) total <- total + v'];
	assert.equal(m.criterion('2@[2]v', lines), '2:40');
	assert.equal(m.criterion(' 2@[2]total', lines), '2:32');
	assert.equal(m.criterion('2@[3]v', lines), '2@v');
	assert.equal(m.criterion(' 5@x ', lines), '5@x');
});

// a small random number generator, so that the random graphs are the same in every run
const random = seed => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

/** checks a laid out graph: nodes apart, edges orthogonal, ends on their nodes, lanes beside nodes */
function checkGraph(placed, text) {
	const at = new Map(placed.map(n => [n.id, n]));
	for(const a of placed) {
		for(const b of placed) {
			if(a !== b && a.y === b.y) {
				assert.ok(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 - 1e-6, `${a.id} and ${b.id} overlap`);
			}
		}
	}
	for(const [, spec] of text.matchAll(/\\mrGraphPath\{\w+\}\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g)) {
		const pts = spec.split(' -- ').map(p => p.replace(/node\[[^\]]*\]\{.*\}\} /, '').trim()).map(p => {
			const q = /^\(([-\d.]+),([-\d.]+)\)$/.exec(p);
			if(q) {
				return { x: +q[1], y: +q[2] };
			}
			const a = /^\((?:\[xshift=([-\d.]+)cm\])?mr-([^.]+)\.(\w+)\)$/.exec(p);
			assert.ok(a, `an end at a node: ${p}`);
			const n = at.get(a[2]), dx = +(a[1] ?? 0);
			assert.ok(Math.abs(dx) <= n.w / 2 + 1e-6, `${p} ends beside its node`);
			return { x: n.x + dx, node: n, side: a[3] };
		});
		for(let k = 0; k + 1 < pts.length; k++) {
			const [p, q] = [pts[k], pts[k + 1]];
			if(p.side === 'east' || q.side === 'east') {
				continue;
			}
			// with a node at one end the segment is vertical, between two points it is axis-parallel
			if(p.node || q.node) {
				assert.ok(Math.abs(p.x - q.x) < 0.006, `a leaning segment in ${spec}`);
			} else {
				assert.ok(Math.abs(p.x - q.x) < 0.006 || Math.abs(p.y - q.y) < 0.006, `a leaning segment in ${spec}`);
				if(Math.abs(p.x - q.x) < 0.006) {
					const [lo, hi] = [Math.min(p.y, q.y), Math.max(p.y, q.y)];
					for(const n of placed) {
						assert.ok(!(Math.abs(n.x - p.x) < n.w / 2 - 0.01 && n.y > lo && n.y < hi), `a lane through ${n.id} in ${spec}`);
					}
				}
			}
		}
	}
}

test('random dataflow graphs: nodes apart, edges orthogonal and on their nodes, lanes beside nodes', () => {
	const kinds = ['vdef', 'use', 'value', 'fcall'];
	for(let seed = 1; seed <= 60; seed++) {
		const r = random(seed), n = 3 + Math.floor(r() * 18);
		const nodes = Array.from({ length: n }, (_, i) => ({
			id: `v${i}`, kind: kinds[Math.floor(r() * 4)], label: ['x'.repeat(1 + Math.floor(r() * 9))], note: i, pos: i
		}));
		const edges = [];
		for(let i = 1; i < n; i++) {
			for(let k = 0; k < 1 + Math.floor(r() * 3); k++) {
				edges.push({ from: `v${i}`, to: `v${Math.floor(r() * i)}`, kind: r() < 0.7 ? 'reads' : 'argument' });
			}
		}
		const placed = m.layout(nodes, edges);
		checkGraph(placed, m.graphText('g', placed, edges));
	}
});

test('the row distance of a graph is the one asked for where no edge runs sideways', () => {
	const nodes = [{ id: 'a', label: ['a'], pos: 1 }, { id: 'b', label: ['b'], pos: 2 }];
	const ys = vgap => m.layout(nodes, [{ from: 'b', to: 'a' }], { vgap }).map(n => n.y);
	const [a1, b1] = ys(0.2), [a2, b2] = ys(0.5);
	assert.ok(Math.abs((a2 - b2) - (a1 - b1) - 0.3) < 1e-9);
});

test('arrows: one per definition read, none for other names, tracks apart in many listings', () => {
	// two definitions read by one use, the same use requested twice, a criterion that is no name
	assert.deepEqual(m.arrowTexts('5', flowAnswer, flowSource, ['4@p', '4@p', '9@nothing', '$3']).filter(t => t.includes('Criterion')).length, 2);
	assert.deepEqual(m.arrowTexts('5', {}, flowSource, ['4@p']), []);
	for(let seed = 1; seed <= 40; seed++) {
		const r = random(seed);
		const arrows = Array.from({ length: 1 + Math.floor(r() * 8) }, () => {
			const lu = 1 + Math.floor(r() * 8), ld = 1 + Math.floor(r() * 8);
			return { lu, cu: 1 + Math.floor(r() * 30), ld, cd: 1 + Math.floor(r() * 30) };
		});
		const placed = m.arrowTracks(arrows.map(a => ({ ...a })), [], 'side');
		// segments below one line that overlap are on different tracks, lanes that overlap differ
		const segs = placed.flatMap(a => a.lu === a.ld ? [[a.lu, Math.min(a.cu, a.cd), Math.max(a.cu, a.cd), a.ut]]
			: [[a.lu, 0, a.cu, a.ut], [a.ld, 0, a.cd, a.dt]]);
		for(const s of segs) {
			for(const t of segs) {
				if(s !== t && s[0] === t[0] && s[1] <= t[2] && t[1] <= s[2]) {
					assert.notEqual(s[3], t[3]);
				}
			}
		}
		const lanes = placed.filter(a => a.lu !== a.ld);
		for(const a of lanes) {
			for(const b of lanes) {
				if(a !== b && Math.min(a.lu, a.ld) <= Math.max(b.lu, b.ld) && Math.min(b.lu, b.ld) <= Math.max(a.lu, a.ld)) {
					assert.notEqual(a.lane, b.lane);
				}
			}
		}
	}
});

test('criteria point at places', () => {
	const lines = ['x <- 1', 'count <- count + 1 # count', 'y <- x.count + count'];
	assert.deepEqual(m.place('2@count', lines), [2, 1]);
	assert.deepEqual(m.place('2@[2]count', lines), [2, 10]);
	assert.deepEqual(m.place('3@count', lines), [3, 16]); // not the count of x.count
	assert.deepEqual(m.place(' 1:6 ', lines), [1, 6]);
	assert.equal(m.place('$4', lines), undefined);
	assert.equal(m.place('7@x', lines), undefined);
	assert.equal(m.criterion('2@[2]count', lines), '2:10');
	assert.equal(m.criterion('2@[9]count', lines), '2@count');
});

test('links into flowR\'s playground carry the code, marks, and a cursor', () => {
	const lines = ['x <- "ä"', 'count <- count + 1'];
	const hash = m.playgroundHash(lines, ['2@count', 'lint:absolute-file-paths'], '2:10');
	const params = new URLSearchParams(hash);
	assert.equal(Buffer.from(params.get('c').slice(1), 'base64url').toString('utf8'), lines.join('\n'));
	assert.equal(params.get('h'), '2@count,lint:absolute-file-paths');
	assert.equal(params.get('p'), '2:10');
	assert.match(hash, /^[A-Za-z0-9\-._~!$'()*,;:@/?=&%]+$/);
	const code = ['## magic-r block 3', ...lines,
		'## magic-r request {"kind":"playground","name":"pg-3","block":"3","marks":["2@[2]count", "$7"]}'].join('\n');
	assert.deepEqual(m.playgroundTexts(code), [`\\mrFlowrPlayground{pg-3}{${m.playgroundHash(lines, ['2:10'], '2:10')}}`]);
	assert.deepEqual(m.playgroundTexts(code.replace('"block":"3"', '"block":"9"')), []);
});

test('a session opens in the playground as its transcript, named session.Rout', () => {
	const lines = ['> f <- function(v)', '+   v * 2', '> f(1:3)', '[1] 2 4 6'];
	const params = new URLSearchParams(m.playgroundHash(lines, [], undefined, [], 'session.Rout'));
	assert.equal(params.get('n'), 'session.Rout');
	assert.equal(Buffer.from(params.get('c').slice(1), 'base64url').toString('utf8'), lines.join('\n'));
	assert.equal(new URLSearchParams(m.playgroundHash(lines)).get('n'), null);
	const code = ['## magic-r block 3', ...lines,
		'## magic-r request {"kind":"playground","name":"pg-3","block":"3","main":"session.Rout"}'].join('\n');
	assert.deepEqual(m.playgroundTexts(code), [`\\mrFlowrPlayground{pg-3}{${m.playgroundHash(lines, [], undefined, [], 'session.Rout')}}`]);
	// a name that is no plain file name is left out
	assert.doesNotMatch(m.playgroundTexts(code.replace('session.Rout"', 'a b"'))[0], /n=/);
});

test('the playground gets the code with its indentation from its part of the file of the document', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-r-play-'));
	const cwd = process.cwd();
	try {
		process.chdir(dir);
		// one file for all listings, a part for each
		fs.writeFileSync('doc.mr-play.R', '## magic-r part 2\nx <- 1\n## magic-r part 3\nfor (v in x)\n  total <- total + v\n\n');
		assert.deepEqual(m.sideLines({ file: 'doc.mr-play.R', part: 2 }), ['x <- 1']);
		assert.equal(m.sideLines({ file: 'doc.mr-play.R', part: 9 }), undefined);
		const code = ['## magic-r block 3', 'for (v in x)', 'total <- total + v',
			'## magic-r request {"kind":"playground","name":"pg-3","block":"3","file":"doc.mr-play.R","part":"3","marks":["2@[2]total"]}'].join('\n');
		const [text] = m.playgroundTexts(code);
		const hash = new URLSearchParams(/\{pg-3\}\{(.*)\}$/.exec(text)[1]);
		assert.equal(Buffer.from(hash.get('c').slice(1), 'base64url').toString(), 'for (v in x)\n  total <- total + v');
		assert.equal(hash.get('h'), '2:12');
	} finally {
		process.chdir(cwd);
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('interactive arrows: every variable a group of its own, the criteria first', () => {
	const texts = m.arrowTexts('5', flowAnswer, flowSource, ['4@p'], true);
	// p (the criterion) is group 1, x (a parameter read in f) another one
	assert.ok(texts.includes('\\mrFlowArrowCriterion{5}{4}{3}{1}'));
	assert.ok(texts.some(t => /^\\mrFlowArrow\{5\}\{4\}\{3\}\{2\}\{1\}\{1\}/.test(t)));
	assert.ok(texts.some(t => /^\\mrFlowArrow\{5\}\{3\}\{9\}\{2\}\{1\}\{1\}/.test(t)));
	const groups = new Set(texts.filter(t => t.startsWith('\\mrFlowArrow{')).map(t => t.split('}{')[5]));
	assert.ok(groups.size >= 2);
});

test('the call graph: the top level, the functions of the code, and those of R', () => {
	const answer = JSON.parse(fs.readFileSync(path.join(here, 'call-graph.json'), 'utf8'));
	const lines = ['f <- function(x) g(x) + 1', 'g <- function(y) y * 2', 'h <- function() f(1) + g(2)', 'print(h())'];
	const text = m.callGraph('cg', answer, lines);
	const label = id => new RegExp(`\\\\mrGraphNode\\[[\\d.]+\\]\\{${id}\\}\\{[-\\d.]+\\}\\{[-\\d.]+\\}\\{(\\w+)\\}\\{([^}]*)\\}`).exec(text);
	assert.deepEqual(['main', 'f10', 'f19', 'f32'].map(id => label(id)?.slice(1)),
		[['cgmain', 'top level'], ['cgfun', 'f'], ['cgfun', 'g'], ['cgfun', 'h']]);
	const edge = (a, b) => new RegExp(`mr-${a}\\.[^}]*mr-${b}\\.`).test(text);
	assert.ok(edge('main', 'f32') && edge('f32', 'f10') && edge('f32', 'f19') && edge('f10', 'f19'));
	assert.ok(!edge('main', 'f10') && !edge('main', 'f19'));
});

test('mermaid links and answers of other flowR', () => {
	assert.deepEqual(m.answers('https://mermaid.live/view#base64:abc\n   ╰ [Call Graph](https://mermaid.live/view#base64:def)\n{"a":1}'),
		[{ url: 'https://mermaid.live/view#base64:abc' }, { url: 'https://mermaid.live/view#base64:def' }, { a: 1 }]);
	assert.throws(() => m.instanceRepl('podman:flowr'), /docker:<image> or node:<command>/);
	assert.throws(() => m.instanceRepl('node:/no/such/flowr'), /cannot run|not flowR/);
});

test('the call graph of one function: only what it calls', () => {
	const answer = JSON.parse(fs.readFileSync(path.join(here, 'call-graph.json'), 'utf8'));
	const lines = ['f <- function(x) g(x) + 1', 'g <- function(y) y * 2', 'h <- function() f(1) + g(2)', 'print(h())'];
	const text = m.callGraph('cg', answer, lines, { function: 'f' });
	const ids = [...text.matchAll(/\\mrGraphNode\[[\d.]+\]\{(\w+)\}/g)].map(x => x[1]);
	assert.ok(ids.includes('f10') && ids.includes('f19'));
	assert.ok(!ids.includes('main') && !ids.includes('f32'));
});

test('a graph of several listings frames each file, side by side', () => {
	const files = [{ name: 'a', from: 1, to: 2 }, { name: 'b', from: 3, to: 4 }];
	const text = m.dataflowGraph('g', flowAnswer, flowSource, { files });
	assert.match(text, /\\mrGraphGroup\{a\}\{\(mr-v\d+\)/);
	assert.match(text, /\\mrGraphGroup\{b\}\{\(mr-v\d+\)/);
	// the centers of the vertices of a file
	const x = id => +new RegExp(`\\\\mrGraphNode\\[[\\d.]+\\]\\{${id}\\}\\{([-\\d.]+)\\}`).exec(text)[1];
	const xs = name => new RegExp(`\\\\mrGraphGroup\\{${name}\\}\\{([^}]*)\\}`).exec(text)[1].match(/v\d+/g).map(x);
	assert.ok(Math.max(...xs('a')) < Math.min(...xs('b')));
});

test('flowR of npm install -g, which has no command flowr', () => {
	const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-npm-'));
	const node = path.join(prefix, 'bin', 'node');
	assert.equal(m.npmFlowr({}, node), undefined);
	const root = path.join(prefix, process.platform === 'win32' ? 'node_modules' : 'lib/node_modules');
	const cli = path.join(root, '@eagleoutice', 'flowr', 'cli', 'flowr.js');
	fs.mkdirSync(path.dirname(cli), { recursive: true });
	fs.writeFileSync(cli, '');
	assert.deepEqual(m.npmFlowr({}, process.platform === 'win32' ? path.join(prefix, 'node.exe') : node), [process.platform === 'win32' ? path.join(prefix, 'node.exe') : node, cli]);
	assert.deepEqual(m.npmFlowr({ NPM_CONFIG_PREFIX: prefix }, '/elsewhere/bin/node'), ['/elsewhere/bin/node', cli]);
	fs.rmSync(prefix, { recursive: true });
});

test('a page that does not answer is kept, not dropped', async t => {
	stubFetch(t, new Set(), new Map([['https://rdrr.io/cran/pkg/man/busy.html', 503]]));
	const text = m.packageEntry('pkg', '1.0', [{ name: 'busy', topic: 'busy' }, { name: 'gone', topic: 'gone' }]) + '\n\\mrOperators{}\n';
	const r = await m.checkLinks(text, () => {}, [0, 0]);
	assert.deepEqual([r.checked, r.failed, r.unreachable], [2, 1, 1]);
	assert.deepEqual([...m.databaseUrls(r.text).values()].flat(), ['pkg::busy']);
	assert.equal(fetch.mock.calls.filter(c => c.arguments[0].endsWith('busy.html')).length, 3);
});

test('call arrows: from a call to the name of the function it calls', () => {
	const answer = structuredClone(flowAnswer);
	answer.dataflow.graph.edgeInformation.find(([id]) => id === 8)[1].push([3, { types: 4 }]);
	// a call that cannot go over the top runs along the lane left of the code, as no dataflow is there
	// and that way is shorter
	const call = '\\mrFlowCallArrow{5}{4}{1}{1}{1}{1}{0}{0}{0/1/1/1/1/33}';
	assert.deepEqual(m.arrowTexts('5', answer, flowSource, [], false, ['4@f']), [call, '\\mrFlowArrowCriterion{5}{4}{1}{1}']);
	// the name of the function: all of its calls
	assert.deepEqual(m.arrowTexts('5', answer, flowSource, [], false, ['1@f']), [call, '\\mrFlowArrowCriterion{5}{1}{1}{1}']);
	assert.deepEqual(m.arrowTexts('5', answer, flowSource, [], false, ['all']), [call]);
	// a call of a function of a package has no arrow
	assert.deepEqual(m.arrowTexts('5', flowAnswer, flowSource, [], false, ['all']), []);
});

test('arrows over the top: only to a definition above, and only where no letter is in the way', () => {
	const lines = ['total <- 0', '', 'x <- total', '  y <- total', 'zz <- 1', 'yy <- 2', '    total'];
	// line 2 is empty: straight up out of the use, below line 1 into the definition
	const [up] = m.arrowTracks([{ lu: 3, cu: 6, nu: 5, ld: 1, cd: 1, nd: 5 }], lines);
	assert.deepEqual([up.lane, up.ut], [-2, 0]);
	// letters above the use but not above the definition: below line 6, then up into it
	const [late] = m.arrowTracks([{ lu: 7, cu: 5, nu: 5, ld: 4, cd: 8, nd: 1 }], [...lines.slice(0, 4), 'zzzzzzz', 'yyyyyyy', '    total']);
	assert.deepEqual([late.lane, late.ut], [-1, 0]);
	// 'x' and 'total' of line 3 are in both ways of the arrow from line 4: around the side
	const [side] = m.arrowTracks([{ lu: 4, cu: 8, nu: 5, ld: 1, cd: 1, nd: 1 }], lines);
	assert.ok(side.lane >= 0);
	// a definition below, and the route 'side': around the side
	assert.ok(m.arrowTracks([{ lu: 1, cu: 1, nu: 5, ld: 3, cd: 6, nd: 5 }], lines)[0].lane >= 0);
	assert.ok(m.arrowTracks([{ lu: 3, cu: 6, nu: 5, ld: 1, cd: 1, nd: 5 }], lines, 'side')[0].lane >= 0);
	// two arrows into one name, each straight up, below the line of the definition on tracks of their own
	const two = m.arrowTracks([{ lu: 3, cu: 6, nu: 5, ld: 1, cd: 1, nd: 5 }, { lu: 3, cu: 1, nu: 1, ld: 1, cd: 1, nd: 5 }], lines);
	assert.deepEqual(two.map(a => a.lane), [-2, -2]);
	assert.notEqual(two[0].ut, two[1].ut);
});

test('the control flow graph of functions: statements, bodies, calls, exits, and returns', () => {
	// flowR 2.15.10 on the code below: each body is a graph of its own, return() ends h before "h end"
	const answer = JSON.parse(fs.readFileSync(path.join(here, 'control-flow-calls.json'), 'utf8'));
	const lines = ['g <- function(a) {', '  a', '  "g end"', '}', 'h <- function() {', '  g(return("h early"))', '  "h end"', '}', 'h() # -> "h early"'];
	const text = m.controlFlowGraph('cf', answer, lines);
	const nodes = [...text.matchAll(/\\mrGraphNode\[[^\]]*\]\{(\w+)\}\{[^}]*\}\{[^}]*\}\{(\w+)\}\{([^}]*)\}/g)].map(x => [x[2], x[3]]);
	// a statement each, not one block of the three of the top level
	assert.deepEqual(nodes.filter(([k]) => k !== 'exit' && k !== 'dead').map(([, l]) => l).sort(), ['"g end"', 'a', 'g <- function(a)', 'g(return("h early"))',
		'h <- function()', 'h()', 'return("h early")'].sort());
	assert.deepEqual(nodes.filter(([k]) => k === 'exit').map(([, l]) => l).sort(), ['end', 'end of g', 'end of h']);
	// "h end" follows the return, flowR never reaches it: dimmed
	assert.deepEqual(nodes.filter(([k]) => k === 'dead').map(([, l]) => l), ['"h end"']);
	const kinds = [...text.matchAll(/\\mrGraphPath\{(\w+)\}/g)].map(x => x[1]);
	assert.deepEqual(['body', 'calls', 'returns', 'unreach', 'forces'].map(k => kinds.filter(x => x === k).length), [2, 2, 1, 1, 1]);
	// R calls g before it needs its argument: the body of h starts at the call, h() calls it, and the
	// call goes on into its argument (flowR puts the argument first)
	const label = new Map([...text.matchAll(/\\mrGraphNode\[[^\]]*\]\{(\w+)\}\{[^}]*\}\{[^}]*\}\{\w+\}\{([^}]*)\}/g)].map(x => [x[1], x[2]]));
	const edges = text.split('\\mrGraphPath').slice(1).map(e => {
		const ids = [...e.matchAll(/mr-(\w+)\./g)].map(x => label.get(x[1]));
		return `${e.match(/^\{(\w+)\}/)[1]}: ${ids[0]} -> ${ids.at(-1)}`;
	});
	// g forces its argument where it uses a: the return in the promise leaves g and h from there
	for(const e of ['body: h <- function() -> g(return("h early"))', 'calls: h() -> g(return("h early"))',
		'forces: a -> return("h early")', 'returns: return("h early") -> end of h']) {
		assert.ok(edges.includes(e), `${e} in ${edges.join('; ')}`);
	}
	assert.doesNotMatch(text, /#/);
	assert.equal(m.withoutComment('x <- "a # b" # c'), 'x <- "a # b"');
});

test('the shipped pages: a name links to the page of its topic, not one named after it', () => {
	// flowR names a page after the function (rdrr.io/r/base/return.html, which does not exist)
	assert.equal(m.shippedPages().get('base::return'), 'https://stat.ethz.ch/R-manual/R-devel/library/base/html/function.html');
	assert.equal(m.shippedPages(path.join(os.tmpdir(), 'no-such-database.cfg')).size, 0);
});

test('a use links to what flowR defines it with, also under another name (assign)', () => {
	// f <- function() assign(var_name, 42); print(x): flowR places the definition of x at var_name
	const source = ['f <- function() {', '  assign(var_name, 42)', '}', 'print(x)'];
	const answer = {
		dataflow: { graph: {
			vertexInformation: [[1, { tag: 'vdef' }], [2, { tag: 'use' }], [3, { tag: 'fcall', name: 'print' }]],
			edgeInformation: [[2, [[1, { types: 1 }]]], [3, [[2, { types: 64 }]]]]
		} },
		'location-map': { map: { ids: { 1: [0, [2, 10, 2, 17]], 2: [0, [4, 7, 4, 7]], 3: [0, [4, 1, 4, 5]] } } }
	};
	assert.deepEqual(m.flowFacts({ answer, at: l => ['5', l], source: l => source[l - 1] }).filter(f => f.includes('5@4@7')),
		['\\mrFlowRef{5@4@7}{var}{5@2@10}']);
});

test('a replacement keeps the kind of the definition before (body(f) <- v), a call flowR resolves links', () => {
	// f <- function(x) x; body(f) <- quote(1); f(); g(return(1)) with g <- function(a) a, as flowR 2.15.10
	// answers: the call g reads no definition but calls its function
	const source = ['f <- function(x) x', 'body(f) <- quote(1)', 'f()', 'g <- function(a) a', 'g(return(1))'];
	const answer = {
		dataflow: { graph: {
			vertexInformation: [[1, { tag: 'vdef' }], [2, { tag: 'fdef' }], [3, { tag: 'vdef' }], [4, { tag: 'fcall', name: 'body<-' }],
				[5, { tag: 'fcall', name: 'f' }], [6, { tag: 'vdef' }], [7, { tag: 'fdef' }], [8, { tag: 'fcall', name: 'g' }]],
			edgeInformation: [[1, [[2, { types: 2 }]]], [3, [[4, { types: 3 }]]], [5, [[3, { types: 1 }]]],
				[6, [[7, { types: 2 }]]], [8, [[7, { types: 4 }]]]]
		} },
		'location-map': { map: { ids: { 1: [0, [1, 1, 1, 1]], 2: [0, [1, 6, 1, 13]], 3: [0, [2, 6, 2, 6]], 4: [0, [2, 1, 2, 4]],
			5: [0, [3, 1, 3, 1]], 6: [0, [4, 1, 4, 1]], 7: [0, [4, 6, 4, 13]], 8: [0, [5, 1, 5, 1]] } } }
	};
	const facts = m.flowFacts({ answer, at: l => ['5', l], source: l => source[l - 1] });
	assert.ok(facts.includes('\\mrFlowDef{5@2@6}{fun}'));
	assert.ok(facts.includes('\\mrFlowRef{5@5@1}{fun}{5@4@1}'));
});

test('the side files of older versions go, unless --no-cleanup', async t => {
	// no network: the web backend fails, the document command still writes a status and cleans up
	t.mock.method(globalThis, 'fetch', async() => {
		throw new Error('offline');
	});
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-r-clean-'));
	try {
		const keep = ['doc.mr.R', 'doc.mr-play.R', 'doc.mr-slice.R', 'other.mr-play-1.R', 'doc.mr-play-x.R'];
		const old = ['doc.mr-play-1.R', 'doc.mr-play-12.R', 'doc.mr-slice-3.R'];
		[...keep, ...old].forEach(f => fs.writeFileSync(path.join(dir, f), ''));
		assert.deepEqual(m.staleSideFiles(path.join(dir, 'doc.mr.R')).map(f => path.basename(f)).sort(), [...old].sort());
		assert.deepEqual(m.staleSideFiles(path.join(dir, 'doc.R')), []);
		assert.equal(m.parseArgs(['--no-cleanup']).opts.cleanup, false);
		const run = cleanup => m.documentCommand({ backend: 'web', noCache: true, ...cleanup }, [path.join(dir, 'doc.mr.R'), path.join(dir, 'doc.mr.cfg')]);
		await run({ cleanup: false });
		assert.ok(old.every(f => fs.existsSync(path.join(dir, f))));
		await run({});
		assert.deepEqual(old.filter(f => fs.existsSync(path.join(dir, f))), []);
		assert.ok(keep.every(f => fs.existsSync(path.join(dir, f))));
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('arrows that share a name spread over it, in the order of their sides', () => {
	const lines = ['square <- 1', 'a_long_name_in_the_way <- 2', 'x <- square + square'];
	// two uses of line 3 read square of line 1, along two lanes: the outer lane enters further left
	const placed = m.arrowTracks([{ lu: 3, cu: 15, nu: 6, ld: 1, cd: 1, nd: 6 }, { lu: 3, cu: 6, nu: 6, ld: 1, cd: 1, nd: 6 }], lines);
	assert.deepEqual(placed.map(a => [a.lane, a.ei, a.en]), [[1, 1, 2], [0, 2, 2]]);
	assert.ok(placed.every(a => a.lane >= 0 && a.rc === 27));
	// a call runs right of the code, so it enters after an arrow from the left lane
	const mixed = m.arrowTracks([{ lu: 3, cu: 6, nu: 6, ld: 1, cd: 1, nd: 6, call: true }, { lu: 3, cu: 15, nu: 6, ld: 1, cd: 1, nd: 6 }], lines);
	assert.deepEqual(mixed.map(a => [a.lane >= m.RIGHT, a.ei]), [[true, 2], [false, 1]]);
});

test('the script runs when called through a symlink (a linked TEXMF tree or checkout)', async() => {
	const { spawnSync } = await import('node:child_process');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-r-link-'));
	try {
		const real = path.resolve(here, '..', '..');
		fs.symlinkSync(real, path.join(dir, 'linked-dir'), 'dir');
		fs.symlinkSync(path.join(real, 'magic-r-flowr.mjs'), path.join(dir, 'linked.mjs'));
		for(const script of [path.join(dir, 'linked-dir', 'magic-r-flowr.mjs'), path.join(dir, 'linked.mjs')]) {
			const res = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
			assert.equal(res.status, 0);
			assert.match(res.stdout, /magic-r-flowr\.mjs document/);
		}
		assert.equal(m.isMain(path.join(dir, 'linked.mjs'), new URL(`file://${path.join(real, 'magic-r-flowr.mjs')}`).href), true);
		assert.equal(m.isMain(path.join(real, 'README.md')), false);
		assert.equal(m.isMain(undefined), false);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('a use never links to a definition of a later listing, even of its name', () => {
	// listing 5: f defines x through assign, print(x) reads it; listing 6: x <- 2 (flowR reads it too)
	const source = ['f <- function() {', '  assign(var_name, 42)', '}', 'print(x)', 'x <- 2'];
	const answer = {
		dataflow: { graph: {
			vertexInformation: [[1, { tag: 'vdef' }], [2, { tag: 'use' }], [4, { tag: 'vdef' }]],
			edgeInformation: [[2, [[4, { types: 1 }], [1, { types: 1 }]]]]
		} },
		'location-map': { map: { ids: { 1: [0, [2, 10, 2, 17]], 2: [0, [4, 7, 4, 7]], 4: [0, [5, 1, 5, 1]] } } }
	};
	const at = l => l === 5 ? ['6', 1] : ['5', l];
	const facts = m.flowFacts({ answer, at, source: l => source[l - 1] });
	assert.deepEqual(facts.filter(f => f.includes('{5@4@7}')), ['\\mrFlowRef{5@4@7}{var}{5@2@10}']);
});

test('graphs with the key lines: the line of the code in each node', () => {
	const plain = m.dataflowGraph('df', flowAnswer, flowSource);
	const lined = m.dataflowGraph('df', flowAnswer, flowSource, { lines: true });
	assert.doesNotMatch(plain, /mrGraphLine/);
	// p <- "a" is in line 2, f(p) in line 4
	assert.match(lined, /\{p\\mrGraphId\{4\}\\mrGraphLine\{2\}\}/);
	assert.match(lined, /\\mrGraphLine\{4\}/);
	const answer = JSON.parse(fs.readFileSync(path.join(here, 'control-flow-calls.json'), 'utf8'));
	const lines = ['g <- function(a) {', '  a', '  "g end"', '}', 'h <- function() {', '  g(return("h early"))', '  "h end"', '}', 'h()'];
	const cf = m.controlFlowGraph('cf', answer, lines, { lines: true });
	assert.match(cf, /\{h\(\)\\mrGraphLine\{9\}\}/);
	assert.match(cf, /\{end of h\}/);
});

test('names that are no functions (data sets) are marked, so they are styled as variables', () => {
	const text = m.packageEntry('tidyr', '1.3', [{ name: 'pivot_longer', topic: 'pivot_longer' }, { name: 'relig_income', topic: 'relig_income' }], [], ['relig_income', 'gone']);
	assert.match(text, /\\D\{relig_income,\}%/);
	assert.doesNotMatch(m.packageEntry('tidyr', '1.3', [{ name: 'pivot_longer', topic: 'pivot_longer' }]), /\\D/);
});

test('arrows into one name from one side do not cross below it', () => {
	const lines = ['square <- 1', 'a_long_name_in_the_way <- 2', 'x <- square(3) + square(4)'];
	// two calls from the right lane into square (the dataflow takes the left one): the one entering
	// further right runs closer to line 1
	const flow = { lu: 3, cu: 1, nu: 1, ld: 1, cd: 1, nd: 1 };
	const calls = m.arrowTracks([{ lu: 3, cu: 6, nu: 6, ld: 1, cd: 1, nd: 6, call: true }, { lu: 3, cu: 17, nu: 6, ld: 1, cd: 1, nd: 6, call: true }, flow], lines)
		.filter(a => a.call);
	assert.ok(calls.every(a => a.lane >= m.RIGHT));
	const [right, left] = [...calls].sort((x, y) => y.ei - x.ei);
	assert.ok(right.dt < left.dt);
	// without dataflow at the left, the calls take the shorter way there
	assert.ok(m.arrowTracks([{ lu: 3, cu: 6, nu: 6, ld: 1, cd: 1, nd: 6, call: true }], lines).every(a => a.lane === 0));
	// a call near the end of long lines takes the right lane
	const far = ['xxxxxxxxxxxxxxxxxx f <- 1', 'xxxxxxxxxxxxxxxxxxxxxx', 'xxxxxxxxxxxxxxxxxxx f()'];
	assert.ok(m.arrowTracks([{ lu: 3, cu: 21, nu: 1, ld: 1, cd: 20, nd: 1, call: true }], far).every(a => a.lane >= m.RIGHT));
	// two from the left lane: the one entering further left runs closer
	const data = m.arrowTracks([{ lu: 3, cu: 6, nu: 6, ld: 1, cd: 1, nd: 6 }, { lu: 3, cu: 17, nu: 6, ld: 1, cd: 1, nd: 6 }], lines);
	const [l1, l2] = [...data].sort((x, y) => x.ei - y.ei);
	assert.ok(l1.dt < l2.dt);
});

test('every kind of node and edge of the graphs has a TikZ style and a name in the legend of magic-r.sty', () => {
	// a kind without a style is a pgfkeys error ('I do not know the key /tikz/mr unreach') in the document
	const sty = fs.readFileSync(path.join(here, '..', '..', 'magic-r.sty'), 'utf8')
		.split('\n').map(l => l.replace(/(^|[^\\])%.*$/, '$1')).join('\n');
	const styles = new Set([...sty.matchAll(/mr ([\w-]+)\/\.style=/g)].map(x => x[1]));
	const listed = new Set([...sty.matchAll(/\\def\\mr@gl(?:kinds|edges)\{([^}]*)\}/g)].flatMap(x => x[1].split(',')));
	const names = new Set([...sty.matchAll(/\\def\\mr@glname@(\w+)\{/g)].map(x => x[1]));
	for(const kind of Object.keys(m.LEGEND_NAMES)) {
		assert.ok(styles.has(kind), `no TikZ style 'mr ${kind}'`);
		assert.ok(listed.has(kind), `'${kind}' is not in \\mr@glkinds or \\mr@gledges`);
		assert.ok(names.has(kind), `no legend name \\mr@glname@${kind}`);
	}
});

test('the orders of a notebook as a tree, and its cell graph as a dataflow graph framed by cell', () => {
	const files = [{ name: 'A', from: 1, to: 1 }, { name: 'B', from: 2, to: 2 }];
	const tree = m.cellOrderTree('t', { 'cell-order': { results: [{ cells: [{}, {}], orders: [[0, 1], [1]], more: false }] } }, { files });
	for(const kind of ['nbstart', 'nbcell', 'nbdone', 'nbstuck']) {
		assert.match(tree, new RegExp(`\\{${kind}\\}`), kind);
	}
	// the start is a dot, the cells go by their names
	assert.match(tree, /\{run\}\{[\d.-]+\}\{[\d.-]+\}\{nbstart\}\{\}/);
	assert.match(tree, /\{nbcell\}\{\\mrCellName\{A\}\}/);
	assert.equal(m.cellOrderTree('t', {}), undefined);
	// compact: the running example of the paper, its 12 complete orders and the dead ends after 5
	const ex = [[0, 1, 2, 3, 4], [0, 1, 3, 2, 4], [0, 4, 1, 2, 3], [0, 4, 1, 3, 2], [1, 3, 0, 2, 4], [1, 0, 2, 3, 4], [1, 0, 3, 2, 4],
		[4, 0, 1, 2, 3], [4, 0, 1, 3, 2], [4, 1, 0, 2, 3], [4, 1, 0, 3, 2], [4, 1, 3, 0, 2], [1, 4], [1, 0, 4]];
	const small = m.cellOrderTree('t', { 'cell-order': { results: [{ cells: [{}, {}, {}, {}, {}], orders: ex, more: false }] } }, { compact: true });
	assert.match(small, /\{run\}\{[\d.-]+\}\{[\d.-]+\}\{nbroot\}\{\\mrOrderRoot\}/);
	for(const seq of ['2, \\mrOrderAny{3, 4}, 5', '5, 2, \\mrOrderAny{3, 4}', '\\mrOrderAny{1, 2}, \\mrOrderAny{3, 4}', '2, 4, 1, 3', '4, 1, 3, 5', '1, \\mrOrderAny{3, 4}, 5']) {
		assert.ok(small.includes(`\\mrOrderSeq{${seq}}}`), seq);
	}
	assert.equal(small.match(/\{nbdead\}\{5\}/g)?.length, 1);
	assert.equal(small.match(/\{nbcell\}/g)?.length, 3);
	assert.deepEqual(m.orderPatterns([[2, 3], [3, 2], [1]]), [[[2, 3]], [[1]]]);
	// C3 needs data of C2 or C4: after C4 it runs out of order; the nodes of 1 2 3 4 5 have the mark top to bottom
	const needs = [{}, {}, { needs: [{ name: 'data', providers: [1, 3] }] }, {}, {}];
	const marked = m.cellOrderTree('t', { 'cell-order': { results: [{ cells: needs, orders: ex, more: false }] } }, { compact: true });
	assert.ok(marked.includes('{nbseq}{\\mrOrderSeq{4, 1, \\mrOrderLate{3}, 5}}'));
	assert.ok(marked.includes('{nbseq}{\\mrOrderTop\\mrOrderSeq{2, \\mrOrderAny{\\mrOrderLate{3}, 4}, 5}}'));
	assert.ok(marked.includes('{nbcell}{\\mrOrderTop1}'));
	assert.equal(marked.match(/mrOrderTop/g).length, 2);
	const graph = { vertexInformation: [[0, { tag: 'vdef' }], [1, { tag: 'use' }]], edgeInformation: [[1, [[0, { types: 1 }]]]] };
	const cells = m.cellGraph('g', { 'cell-order': { results: [{ graph }] }, 'location-map': { map: { ids: { 0: [0, [1, 1, 1, 1]], 1: [0, [2, 1, 2, 1]] } } } }, ['x <- 1', 'x'], { files });
	assert.match(cells, /\\mrGraphGroup\{A\}/);
	assert.match(cells, /\\mrGraphGroup\{B\}/);
	const loop = { vertexInformation: [[0, { tag: 'use' }], [1, { tag: 'vdef' }]], edgeInformation: [[0, [[1, { types: 1 }]]]] };
	const hazards = [{ kind: 'accumulates', cell: 0, need: { id: 0 } }];
	const rebuilt = m.cellGraph('g', { 'cell-order': { results: [{ graph: loop, hazards, cells: [{ effects: [{ binds: { name: 'x' }, id: 1 }] }] }] }, 'location-map': { map: { ids: { 0: [0, [1, 6, 1, 6]], 1: [0, [1, 1, 1, 1]] } } } }, ['x <- x + 1'], { files: [files[0]] });
	assert.match(rebuilt, /\\mrGraphPath\{rebuilds\}/);
});

test('a session of flowR\'s REPL: each input with what flowR prints for it', () => {
	const calls = [];
	// what flowR prints: the message of each separator, then the answer of the input after it
	const repl = { raw: (cmds, dir, rcode) => {
		calls.push({ cmds, rcode });
		return ['the command \'mrstep0\' is unknown, try :help for more information', '', '\x1b[1mflowchart\x1b[0m TD',
			'    n0(["x"])', 'Copied mermaid url to clipboard (dataflow: 1ms).',
			'the command \'mrstep1\' is unknown, try :help for more information', 'You are not allowed to execute arbitrary R code. ', ''].join('\n');
	} };
	const texts = m.sessionTexts(repl, [{ kind: 'session', name: 'fsession-1', inputs: [':dataflow x', 'x + 1', ''] }], '/tmp');
	assert.deepEqual(calls, [{ cmds: [':mrstep0', ':dataflow x', ':mrstep1', ':execute x + 1'], rcode: false }]);
	const hex = s => Buffer.from(s, 'utf8').toString('hex');
	assert.deepEqual(texts, ['\\mrFlowrSession{fsession-1}{2}',
		`\\mrFlowrSessionLine{fsession-1}{1}{${hex('flowchart TD')}}`, `\\mrFlowrSessionLine{fsession-1}{1}{${hex('    n0(["x"])')}}`,
		`\\mrFlowrSessionLine{fsession-1}{2}{${hex('You are not allowed to execute arbitrary R code.')}}`]);
	// a flowR that cannot run is a status, not an error
	assert.match(m.sessionTexts({ raw: () => { throw new Error('no flowR'); } }, [{ kind: 'session', name: 's', inputs: [':version'] }], '/tmp')[0],
		/^\\mrFlowrSessionFailed\{s\}\{no flowR\}$/);
});

test('the output of a session is ASCII, which listings reads', () => {
	assert.equal(m.ascii('   ╰ Unused (≈3 ms) → x ü'), '   + Unused (~3 ms) -> x ?');
});

test('the shell scripts write backslashes with printf, not echo (dash, sh on Ubuntu, reads \\b as a backspace)', () => {
	const root = path.join(here, '..', '..');
	for(const file of ['bench/run.sh', 'tools/layout-test.sh']) {
		fs.readFileSync(path.join(root, file), 'utf8').split('\n').forEach((line, i) => {
			const code = line.replace(/^\s*#.*$/, '');
			assert.ok(!/\becho\b[^|;]*\\/.test(code), `${file}:${i + 1} gives echo a backslash: ${line.trim()}`);
		});
	}
});

test('the indentation of the lines of a block, which flowR does not get, is kept for the routes of arrows', () => {
	const { blocks } = m.parseCode('## magic-r block 1\nf <- 1\nf\n## magic-r indent 0,20\n## magic-r block 2\nx\n');
	assert.deepEqual(blocks.map(b => [b.lines, b.indent]), [[['f <- 1', 'f'], [0, 20]], [['x', ''], undefined]]);
});

test('a name defined by a call that returns a function, or by the name of one, is a function', () => {
	// adder <- function(n) function(x) x; add1 <- adder(1); h <- adder; y <- 1
	const v = (tag, l, c, e) => [tag, l, c, e];
	const parts = { 0: v('vdef', 1, 1, 5), 9: v('fdef', 1, 22, 29), 11: v('fdef', 1, 10, 17), 17: v('fcall', 2, 9, 13),
		13: v('vdef', 2, 1, 4), 20: v('use', 3, 6, 10), 19: v('vdef', 3, 1, 1), 30: v('vdef', 4, 1, 1), 31: v('value', 4, 6, 6) };
	const unit = {
		answer: {
			dataflow: { graph: {
				vertexInformation: Object.entries(parts).map(([id, [tag]]) => [Number(id), tag === 'fcall' ? { tag, name: 'adder' } : { tag }]),
				edgeInformation: [[0, [[11, { types: 2 }]]], [17, [[0, { types: 1 }], [9, { types: 8 }]]], [13, [[17, { types: 2 }]]],
					[20, [[0, { types: 1 }]]], [19, [[20, { types: 2 }]]], [30, [[31, { types: 2 }]]]]
			} },
			'location-map': { map: { ids: Object.fromEntries(Object.entries(parts).map(([id, [, l, c, e]]) => [id, [0, [l, c, l, e]]])) } }
		},
		at: l => ['1', l], source: l => ['adder <- function(n) function(x) x', 'add1 <- adder(1)', 'h <- adder', 'y <- 1'][l - 1]
	};
	const defs = m.flowFacts(unit).filter(f => f.startsWith('\\mrFlowDef'));
	assert.deepEqual(defs.sort(), ['\\mrFlowDef{1@1@1}{fun}', '\\mrFlowDef{1@2@1}{fun}', '\\mrFlowDef{1@3@1}{fun}', '\\mrFlowDef{1@4@1}{var}']);
});

test('a playground link has the listings of mrinclude as files of their own, the code of mrprefix first', () => {
	const code = extra => `## magic-r block 1\n## magic-r label adder\nadder <- function(n) function(x) x + n\n## magic-r request {"kind":"playground", "name":"pg-2", "block":"2", "marks":["1@y"]${extra}}\n## magic-r block 2\ny <- add1(2)`;
	assert.deepEqual(playground(m.playgroundTexts(code(', "include":["adder"], "prefix":"add1 <- adder(1); z <- c(\\"a;b\\", 1)"'))[0]), {
		code: 'add1 <- adder(1)\nz <- c("a;b", 1)\ny <- add1(2)', files: [['adder.R', 'adder <- function(n) function(x) x + n']], marks: '3@y', at: '3:1' });
	// without any, the link has no other files
	assert.deepEqual(playground(m.playgroundTexts(code(''))[0]), { code: 'y <- add1(2)', files: undefined, marks: '1@y', at: '1:1' });
	assert.deepEqual(m.prefixLines('f <- function(x) { a; b }; x \\% 2'), ['f <- function(x) { a; b }', 'x % 2']);
});

test('mrinclude skips unknown names and the empty lines at the end of a listing, after the packages of mrlibrary', () => {
	const code = `## magic-r block 1\n## magic-r label a\nx <- 1\n\n\n## magic-r request {"kind":"playground", "name":"pg-2", "block":"2", "marks":["1@y"], "library":["dplyr"], "include":["nope","a"]}\n## magic-r block 2\ny <- x`;
	assert.deepEqual(playground(m.playgroundTexts(code)[0]), { code: 'library(dplyr)\ny <- x', files: [['a.R', 'x <- 1']], marks: '2@y', at: '2:1' });
});

test('mrprefix splits only at top-level semicolons and unescapes TeX specials', () => {
	assert.deepEqual(m.prefixLines(''), []);
	assert.deepEqual(m.prefixLines(undefined), []);
	assert.deepEqual(m.prefixLines('k <- "\\{\\}"; x \\# 1 \\& \\$'), ['k <- "{}"', 'x # 1 & $']);
	assert.deepEqual(m.prefixLines("a <- 'x;y'; b <- `c;d`;; f(1;2)"), ["a <- 'x;y'", 'b <- `c;d`', 'f(1;2)']);
	assert.deepEqual(m.prefixLines('s <- "a\\";b"; \\#x'), ['s <- "a\\";b"', '#x']);
});

test('flowR answers only what the document needs: the other kinds of dependencies only for listings that mark lines', async() => {
	const repl = { version: () => '2.15.10' };
	assert.deepEqual(m.analysis(repl, [{ id: '1' }])[0], { type: 'dependencies', enabledCategories: ['library'] });
	assert.deepEqual(m.analysis(repl, [{ id: '1' }, { id: '2', dependencies: true }])[0], { type: 'dependencies' });
	// flowR before 2.4.8 knows no categories, nor does a backend without a version
	assert.deepEqual(m.analysis({ version: () => '2.3.0' }, [{ id: '1' }])[0], { type: 'dependencies' });
	assert.deepEqual(m.analysis({}, [{ id: '1' }])[0], { type: 'dependencies' });
	// the graph without the environments of its nodes from flowR 2.16 on, else (and if unknown) as it is
	assert.deepEqual(m.analysis({ version: () => '2.16.0' }, [{ id: '1' }])[2], { type: 'dataflow', environments: false });
	assert.deepEqual(m.analysis(repl, [{ id: '1' }])[2], { type: 'dataflow' });
	assert.deepEqual(m.analysis({ version: () => { throw new Error('no'); } }, [{ id: '1' }])[2], { type: 'dataflow' });
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-'));
	const todo = m.planRequests([{ kind: 'dataflow', name: 'df', block: '1' }, { kind: 'query', name: 'q', block: '1', query: { type: 'dataflow' } }],
		[{ id: '1', lines: ['x <- 1'] }], dir);
	const flowr = v => ({ version: () => v, file: (d, f) => f, query: q => JSON.stringify(q) });
	assert.deepEqual(m.requestCommands(flowr('2.16.1'), todo, dir), ['[{"type":"dataflow","environments":false},{"type":"location-map"}]', '[{"type":"dataflow"}]']);
	assert.deepEqual(m.requestCommands(flowr('2.15.10'), todo, dir), ['[{"type":"dataflow"},{"type":"location-map"}]', '[{"type":"dataflow"}]']);
	// a slice is its ids, flowR need not rebuild its code
	const sliced = m.planRequests([{ kind: 'slice', name: 's', block: '1', criterion: '1@x' }], [{ id: '1', lines: ['x <- 1'] }], dir);
	assert.deepEqual(JSON.parse(m.requestCommands(flowr('2.2.16'), sliced, dir)[0])[0], { type: 'static-slice', criteria: ['1@x'], noReconstruction: true });
	assert.equal(m.parseCode('## magic-r block 1\n## magic-r dependencies\nx <- 1\n').blocks[0].dependencies, true);
	// \mrFlowLine only for the listings that mark them
	const unit = { at: l => ['3', l], source: () => 'read.csv("a")', answer: { dependencies: { read: [{ nodeId: 1 }] }, 'location-map': { map: { ids: { 1: [0, [1, 1, 1, 8]] } } } } };
	assert.deepEqual(m.dependencyLines(unit), ['\\mrFlowLine{3@1}{read}']);
	// statistical tests are marked as well, after the other kinds of a line
	const tests = { dependencies: { statistics: [{ nodeId: 1 }], read: [{ nodeId: 2 }] }, 'location-map': { map: { ids: { 1: [0, [1, 1, 1, 9]], 2: [0, [2, 1, 2, 8]] } } } };
	assert.deepEqual(m.dependencyLines({ ...unit, answer: tests }), ['\\mrFlowLine{3@2}{read}', '\\mrFlowLine{3@1}{statistics}']);
	assert.deepEqual(m.dependencyLines({ ...unit, answer: { ...tests, dependencies: { statistics: [{ nodeId: 1 }], read: [{ nodeId: 1 }] } } }), ['\\mrFlowLine{3@1}{read}']);
});

test('the requests of the document run along with the analysis, in one start of flowR', async() => {
	const runs = [];
	const repl = {
		version: () => '2.15.10', file: (dir, f) => f, query: (q, dir, f) => `:query* ${JSON.stringify(q)} file://${f}`,
		exec(cmds) {
			runs.push(cmds.length);
			return cmds.map(c => c.includes('static-slice') ? { 'static-slice': { results: { '1:1': { slice: { result: [] } } } } }
				: { dependencies: { library: [{ nodeId: 0, functionName: 'library', value: m.SENTINEL }] }, 'location-map': { map: { ids: { 0: [0, [2, 1, 2, 10]] } } } });
		},
		describe: () => 'fake flowR'
	};
	const text = await m.documentText(repl, '## magic-r block 1\nx <- 1\n## magic-r request {"kind":"slice","name":"s","block":"1","criterion":"1@x"}\n', { noCache: true }, tmp());
	assert.deepEqual(runs, [2]);
	assert.match(text, /\\mrFlowrRequestsFailed\{slice s: its criteria match nothing\}/);
	// a request flowR cannot answer runs alone, so that the analysis does not fail with it
	runs.length = 0;
	const failing = { ...repl, exec(cmds) {
		runs.push(cmds.length);
		if(cmds.some(c => c.includes('static-slice'))) {
			throw new Error('no slice');
		}
		return repl.exec(cmds);
	} };
	const text2 = await m.documentText(failing, '## magic-r block 1\nx <- 1\n## magic-r request {"kind":"slice","name":"s","block":"1","criterion":"1@x"}\n', { noCache: true }, tmp());
	assert.match(text2, /\\mrFlowrStatus\{ok\}/);
	assert.doesNotMatch(text2, /mrFlowrSlice/);
	assert.match(text2, /\\mrFlowrRequestsFailed\{slice s: flowR gave no answer\}/);
	// an error of flowR is told, a slice it could not compute keeps all lines, and no error is cached
	const cache = tmp();
	runs.length = 0;
	const erring = { ...repl, answerKey: 'erring', exec(cmds) {
		runs.push(cmds.length);
		return cmds.map(c => c.includes('static-slice') ? { 'static-slice': { results: {}, error: 'the slicing criteria \'9@zz\' match no element of the program' } } : repl.exec([c])[0]);
	} };
	const code = '## magic-r block 1\nx <- 1\n## magic-r request {"kind":"slice","name":"s","block":"1","criterion":"9@zz"}\n';
	for(let i = 0; i < 2; i++) {
		const text3 = await m.documentText(erring, code, { cache }, tmp());
		assert.match(text3, /\\mrFlowrRequestsFailed\{slice s: static-slice: the slicing criteria '9@zz' match no element of the program\}/);
		assert.doesNotMatch(text3, /mrFlowrSlice/);
	}
	assert.ok(runs.length >= 2, 'the error was asked again');
});

test('the version of a flowR is kept in the cache while its files stay the same', () => {
	const cache = tmp(), dir = tmp(), cli = path.join(dir, 'flowr.js');
	const count = path.join(dir, 'count');
	fs.writeFileSync(cli, `require('fs').appendFileSync(${JSON.stringify(count)}, 'x'); console.log('flowR: 2.15.10')`);
	const asked = () => fs.existsSync(count) ? fs.readFileSync(count, 'utf8').length : 0;
	assert.equal(new m.Repl('node', [process.execPath, cli], { cache, engine: 'default' }).version(), '2.15.10');
	assert.equal(new m.Repl('node', [process.execPath, cli], { cache, engine: 'default' }).version(), '2.15.10');
	assert.equal(asked(), 1);
	// a new build of flowR
	fs.writeFileSync(cli, `require('fs').appendFileSync(${JSON.stringify(count)}, 'x'); console.log('flowR: 2.16.0') `);
	assert.equal(new m.Repl('node', [process.execPath, cli], { cache, engine: 'default' }).version(), '2.16.0');
	assert.equal(asked(), 2);
	// what names no file has no identity, so its version is asked every time
	assert.equal(m.commandIdentity(['npx', 'flowr']), undefined);
	assert.deepEqual(m.commandIdentity([process.execPath, cli]).length, 1);
});

test('an exact version switches flowR: docker image of that tag, else npm of that version', () => {
	assert.equal(m.exactVersion('2.15.9'), '2.15.9');
	assert.equal(m.exactVersion('=2.15.9'), '2.15.9');
	assert.equal(m.exactVersion('>=2.15'), undefined);
	const cache = tmp();
	const names = opts => withEnv({ PATH: '', MAGIC_R_FLOWR: '' }, () => m.backends({ cache, ...opts })).map(b => `${b.name}${b.wanted ? `@${b.wanted}` : ''}`);
	assert.deepEqual(names({ requireVersion: '2.15.9' }), ['node@2.15.9', 'web']);
	assert.deepEqual(names({ requireVersion: '2.15.9', install: false }), ['web']);
	assert.deepEqual(names({ requireVersion: '>=2.15' }), ['web']);
	// installed before: first, running where older flowR finds tree-sitter
	const pkg = path.join(cache, 'flowr', '2.15.9', 'node_modules');
	for(const f of ['@eagleoutice/flowr/cli/flowr.js', '@davisvaughan/tree-sitter-r/tree-sitter-r.wasm', 'web-tree-sitter/tree-sitter.wasm']) {
		fs.mkdirSync(path.dirname(path.join(pkg, f)), { recursive: true });
		fs.writeFileSync(path.join(pkg, f), '');
	}
	const [first] = withEnv({ PATH: '', MAGIC_R_FLOWR: '' }, () => m.backends({ cache, requireVersion: '2.15.9' }));
	assert.equal(first.argv[1], path.join(pkg, '@eagleoutice/flowr/cli/flowr.js'));
	assert.equal(first.home(tmp()), path.join(cache, 'flowr', '2.15.9'));
	assert.deepEqual(names({ requireVersion: '2.15.9' }), ['node', 'web']);
	// a bound takes the installed versions that satisfy it, the newest first
	const cli = v => path.join(cache, 'flowr', v, 'node_modules', '@eagleoutice', 'flowr', 'cli', 'flowr.js');
	for(const v of ['2.17.14', '2.9.1']) {
		fs.mkdirSync(path.dirname(cli(v)), { recursive: true });
		fs.writeFileSync(cli(v), '');
	}
	assert.deepEqual(m.npmVersions(cache), ['2.17.14', '2.15.9', '2.9.1']);
	const bound = req => withEnv({ PATH: '', MAGIC_R_FLOWR: '' }, () => m.backends({ cache, requireVersion: req })).map(b => b.argv?.[1] ?? b.name);
	assert.deepEqual(bound('>=2.15'), [cli('2.17.14'), cli('2.15.9'), 'web']);
	assert.deepEqual(bound('<2.16'), [cli('2.15.9'), cli('2.9.1'), 'web']);
	// flowR parsing with tree-sitter runs in its secure mode (no R, no network, no clipboard), with R not
	assert.equal(new m.Repl('node', ['flowr'], { engine: 'lax' }).env().FLOWR_SECURE_MODE, '1');
	assert.equal(new m.Repl('node', ['flowr'], { engine: 'tree-sitter' }).env().FLOWR_SECURE_MODE, '1');
	assert.equal(new m.Repl('node', ['flowr'], { engine: 'r-shell' }).env(), undefined);
	assert.equal(new m.Repl('node', ['flowr'], { engine: 'default' }).env(), undefined);
	assert.equal(new m.Repl('node', ['flowr'], { engine: 'lax' }).env(m.ENGINES['r-shell']), undefined);
	assert.equal(new m.RRepl('Rscript', { engine: 'lax' }).env(), undefined);
	// --no-cache leaves out cached answers, not installed versions of flowR
	const [lone] = withEnv({ PATH: '', MAGIC_R_FLOWR: '', MAGIC_R_CACHE: cache }, () => m.backends({ noCache: true, requireVersion: '2.15.9' }));
	assert.equal(lone.argv[1], path.join(pkg, '@eagleoutice/flowr/cli/flowr.js'));
	assert.equal(lone.cache, undefined);
});

test('every version of flowR\'s REPL reads the queries: older ones split like a shell, newer ones unquote', () => {
	const queries = [{ type: 'call-context', callName: '^read\\.csv$|it\'s "x"' }];
	const cmd = m.queryCommand(queries, '/tmp/a b.R');
	const arg = cmd.slice(':query* '.length, cmd.lastIndexOf(' file://'));
	// flowR before 2.13: quotes toggle and go, a backslash takes the next character
	let old = '', quoted = false;
	for(let i = 0; i < arg.length; i++) {
		if(arg[i] === '\\') {
			old += arg[++i];
		} else if(arg[i] === '"' || arg[i] === '\'') {
			quoted = !quoted;
		} else {
			old += arg[i];
		}
	}
	assert.deepEqual(JSON.parse(old), queries);
	// flowR 2.13.26 and later: the part in the first quotes, unescaped
	assert.deepEqual(JSON.parse(/^"((?:[^"\\]|\\.)*)"$/.exec(arg)[1].replace(/\\(.)/g, '$1')), queries);
	assert.ok(cmd.endsWith(' file:///tmp/a b.R'));
	// a version printed as a link of the terminal (2.12)
	assert.equal(m.versionIn('flowR:  \x1b]8;;https://x/v2.12.3\x072.12.3\x1b]8;;\x07 \x1b[2m(2026)\x1b[0m'), '2.12.3');
	assert.equal(m.versionIn('Engine: r-shell\n flowR: 2.2.16'), '2.2.16');
});

test('answers of older flowR: the dependencies of 2.2, the long tags and missing parameters before 2.8', () => {
	assert.deepEqual(m.dependenciesOf({ dependencies: { libraries: [{ nodeId: 3, functionName: 'library', libraryName: 'dplyr' }], readData: [{ nodeId: 8, source: 'a' }] } }).library,
		[{ nodeId: 3, functionName: 'library', libraryName: 'dplyr', value: 'dplyr' }]);
	const lines = ['f <- function(y) y + 1'];
	const ids = { 0: [0, [1, 1, 1, 1]], 1: [0, [1, 6, 1, 13]], 2: [0, [1, 15, 1, 15]], 3: [0, [1, 18, 1, 18]] };
	const answer = tags => ({ 'location-map': { map: { ids } }, dataflow: { graph: {
		vertexInformation: [[0, { tag: tags.vdef, id: 0 }], [1, { tag: tags.fdef, id: 1, ...tags.params ? { params: { 2: true } } : { subflow: { graph: [2, 3] } } }],
			[2, { tag: tags.vdef, id: 2 }], [3, { tag: 'use', id: 3 }]],
		edgeInformation: [[0, [[1, { types: 2 }]]], [3, [[2, { types: 1 }]]]] } } });
	const unit = a => ({ answer: a, at: l => ['1', l], source: l => lines[l - 1] });
	const now = m.flowFacts(unit(answer({ vdef: 'vdef', fdef: 'fdef', params: true })));
	assert.ok(now.includes('\\mrFlowDef{1@1@15}{param}'));
	assert.deepEqual(m.flowFacts(unit(answer({ vdef: 'variable-definition', fdef: 'function-definition' }))), now);
});

test('requests on the same code share a file, one after another, so that flowR analyzes it once', () => {
	const blocks = [{ id: '1', lines: ['x <- 1'] }, { id: '2', lines: ['y <- 2'] }];
	const todo = m.planRequests([{ kind: 'slice', name: 'a', block: '1', criterion: '1@x' }, { kind: 'slice', name: 'b', block: '2', criterion: '1@y' },
		{ kind: 'lint', name: 'c', block: '1' }], blocks, tmp());
	assert.deepEqual(todo.map(t => [t.r.name, t.file]), [['a', 'r0.R'], ['c', 'r0.R'], ['b', 'r1.R']]);
});

test('requests on one code go to flowR as one query, each gets its own slice back', () => {
	const repl = new m.Repl('fake', ['flowr'], { engine: 'default' }), dir = tmp();
	const blocks = [{ id: '1', lines: ['x <- 1', 'y <- x'] }];
	const todo = m.planRequests([{ kind: 'slice', name: 'a', block: '1', criterion: '2@y' }, { kind: 'slice', name: 'b', block: '1', criterion: '1@x' },
		{ kind: 'slice', name: 'c', block: '1', criterion: '2@y' }, { kind: 'dataflow', name: 'g', block: '1' }, { kind: 'mermaid', name: 'mm', block: '1' }], blocks, dir);
	const batches = m.batchRequests(repl, todo, dir);
	assert.deepEqual(batches.map(b => b.members.map(x => x.t.r.name)), [['a', 'b', 'c', 'g'], ['mm']]);
	assert.equal(batches[0].slices, 2);
	assert.deepEqual(batches[0].queries.map(q => q.type), ['static-slice', 'location-map', 'static-slice', 'dataflow']);
	const [a, b, c] = batches[0].members;
	// flowR keys a slice by its criteria (older ones by its query); one without a result runs alone
	const answer = { 'static-slice': { results: { '2@y': { slice: 1 }, '1@x': { slice: 2 } } }, dataflow: {} };
	assert.deepEqual(m.memberAnswer(batches[0], a, answer)['static-slice'].results, { '2@y': { slice: 1 } });
	assert.deepEqual(m.memberAnswer(batches[0], c, answer)['static-slice'].results, { '2@y': { slice: 1 } });
	assert.equal(m.memberAnswer(batches[0], b, { 'static-slice': { results: { '2@y': {} } } }), undefined);
	const old = { 'static-slice': { results: { [JSON.stringify(batches[0].queries[2])]: { slice: 3 } } } };
	assert.deepEqual(m.memberAnswer(batches[0], b, old)['static-slice'].results, { [JSON.stringify(batches[0].queries[2])]: { slice: 3 } });
	// keys of another form: by their order if all are there, else the answer does not tell
	assert.deepEqual(m.memberAnswer(batches[0], b, { 'static-slice': { results: { s1: 1, s2: 2 } } })['static-slice'].results, { s2: 2 });
	assert.equal(m.memberAnswer(batches[0], b, { 'static-slice': { results: { s1: 1 } } }), undefined);
	assert.equal(m.memberAnswer(batches[0], b, undefined), undefined);
});

test('answers are cached by flowR and code: what did not change does not start flowR', async() => {
	const cache = new m.AnswerCache(path.join(tmp(), 'answers'), 'flowr 2.15.10');
	const runs = [];
	const repl = { version: () => '2.15.10', answerKey: 'x', file: (dir, f) => path.join(dir, f), query: (q, d, f) => `:query* ${JSON.stringify(q)} file://${path.join(d, f)}`,
		exec(cmds) {
			runs.push(cmds.length);
			return cmds.map(() => ({ dataflow: { graph: { _idMap: [1], vertexInformation: [[1, { tag: 'use', id: 1, environment: { big: true } }]] } } }));
		} };
	const dir = tmp();
	fs.writeFileSync(path.join(dir, 'a.R'), 'x\n');
	const cmd = repl.query([{ type: 'dataflow' }], dir, 'a.R');
	const first = m.execCached(repl, [cmd], dir, cache).answers[0];
	assert.equal(first.dataflow.graph.vertexInformation[0][1].environment.big, true);
	// the same code in another directory: from the cache, without what magic-r does not read
	const dir2 = tmp();
	fs.writeFileSync(path.join(dir2, 'a.R'), 'x\n');
	const again = m.execCached(repl, [repl.query([{ type: 'dataflow' }], dir2, 'a.R')], dir2, cache).answers[0];
	assert.deepEqual(runs, [1]);
	assert.deepEqual(again.dataflow.graph, { vertexInformation: [[1, { tag: 'use', id: 1 }]] });
	// other code, another flowR: asked again
	fs.writeFileSync(path.join(dir2, 'a.R'), 'y\n');
	m.execCached(repl, [repl.query([{ type: 'dataflow' }], dir2, 'a.R')], dir2, cache);
	m.execCached(repl, [cmd], dir, new m.AnswerCache(cache.dir, 'flowr 2.16.0'));
	assert.deepEqual(runs, [1, 1, 1]);
	// requests: each by its own query and code
	const todo = m.planRequests([{ kind: 'slice', name: 's', block: '1', criterion: '1@x' }], [{ id: '1', lines: ['x <- 1'] }], dir);
	const plan = m.requestPlan(repl, todo, dir, cache);
	assert.equal(plan.cmds.length, 1);
	plan.finish([{ 'static-slice': { results: { '1@x': { slice: 1 } } } }]);
	assert.equal(m.requestPlan(repl, todo, dir, cache).cmds.length, 0);
});

test('a command flowR cannot answer takes no other along, whatever flowR prints for it', () => {
	const v = 'flowR:  2.15.10 (fake)';
	// an unknown query (older flowR prints its help), a crash after the second command
	const out = [v, 'Unknown query type "nope"', '- {help}', v, '{"a":1}', v, 'https://mermaid.live/view#base64:x', v, '{"b":', v].join('\n');
	assert.deepEqual(m.separatedAnswers(out, 4).answers, [null, { a: 1 }, { url: 'https://mermaid.live/view#base64:x' }, null]);
	assert.deepEqual(m.separatedAnswers([v, '{"a":1}', v, '{"b"'].join('\n'), 3).answers, [{ a: 1 }, undefined, undefined]);
	// only a line that starts with the version separates, not one that mentions it
	assert.deepEqual(m.separatedAnswers([v, 'note: flowR: 1.0.0 is old', '{"a":1}', v].join('\n'), 1).answers, [{ a: 1 }]);
	assert.equal(m.separatedAnswers('TypeError: boom', 1).parts, 0);
	// the version line of older flowR (2.2) and the link of a terminal (2.12) separate as well
	assert.equal(m.separatedAnswers(['Engine: tree-sitter', ' flowR: 2.2.16', ' R: none', '{"a":1}', ' flowR: 2.2.16'].join('\n'), 1).answers[0].a, 1);
});

test('a batch with one slice keeps its answer, a slice without a result in a batch runs alone', () => {
	const repl = new m.Repl('fake', ['flowr'], { engine: 'default' }), dir = tmp();
	const blocks = [{ id: '1', lines: ['x <- 1', 'y <- x'] }];
	const one = m.batchRequests(repl, m.planRequests([{ kind: 'slice', name: 'a', block: '1', criterion: '9@q' }], blocks, dir), dir)[0];
	const error = { 'static-slice': { error: 'the slicing criteria \'9@q\' match no element of the program' } };
	assert.deepEqual(m.memberAnswer(one, one.members[0], error), error);
	const two = m.batchRequests(repl, m.planRequests([{ kind: 'slice', name: 'a', block: '1', criterion: '9@q' },
		{ kind: 'slice', name: 'b', block: '1', criterion: '8@q' }], blocks, dir), dir)[0];
	assert.equal(m.memberAnswer(two, two.members[1], error), undefined);
	// a query of the document goes alone: it may be one flowR does not know
	const q = m.batchRequests(repl, m.planRequests([{ kind: 'slice', name: 'a', block: '1', criterion: '2@y' },
		{ kind: 'query', name: 'q', block: '1', query: [{ type: 'nope' }] }], blocks, dir), dir);
	assert.deepEqual(q.map(b => b.members.map(x => x.t.r.name)), [['a'], ['q']]);
});

test('each scope is a program of its own, also when its answer comes from the cache', async() => {
	const code = '## magic-r block 1\nx <- 1\n## magic-r block 2\n## magic-r scope s\nx\n## magic-r block 3\nx\n';
	const cache = tmp();
	const first = await document(code, { noCache: false, cache });
	const again = await document(code, { noCache: false, cache });
	assert.equal(first, again);
	// another scope changed: the first comes from the cache, still apart from the other
	const changed = await document(code.replace('## magic-r scope s\nx\n', '## magic-r scope s\nx <- 2\nx\n'), { noCache: false, cache });
	assert.match(changed, /\\mrLoad|\\mrFlowrStatus\{ok\}/);
});

test('files a listing sources (mrsource): analyzed before it, not shown, and first in its playground', async() => {
	const code = '## magic-r block 1\n## magic-r source helpers.R\nlibrary(dplyr)\n## magic-r block 9\nf <- 1\n\n## magic-r source-end\ny <- f(2)\n'
		+ '## magic-r request {"kind":"playground","name":"pg-1","block":"1","marks":["1@y"]}\n';
	const { blocks } = m.parseCode(code);
	assert.deepEqual(blocks.map(b => b.id), ['1']);
	assert.deepEqual(blocks[0].sources, [{ name: 'helpers.R', lines: ['library(dplyr)', '## magic-r block 9', 'f <- 1', ''] }]);
	assert.deepEqual(blocks[0].lines, ['y <- f(2)', '']);
	// the loads of a file count from the first line of the listing
	const out = await document(code);
	assert.match(out, /\\mrLoad\{1\}\{1\}\{dplyr\}/);
	assert.deepEqual(playground(m.playgroundTexts(code)[0]),
		{ code: 'y <- f(2)', files: [['helpers.R', 'library(dplyr)\n## magic-r block 9\nf <- 1']], marks: '1@y', at: '1:1' });
	// a file sourced by the listing and by one it includes is there once; another of the same name apart
	const both = '## magic-r block 1\n## magic-r label a\n## magic-r source h.R\nf <- 1\n## magic-r source-end\nz <- 1\n'
		+ '## magic-r block 2\n## magic-r source h.R\nf <- 1\n## magic-r source-end\n## magic-r source h.R\ng <- 2\n## magic-r source-end\ny <- f(z)\n'
		+ '## magic-r request {"kind":"playground","name":"pg-1","block":"2","include":["a"]}\n';
	assert.deepEqual(playground(m.playgroundTexts(both)[0]).files, [['h.R', 'f <- 1'], ['h-2.R', 'g <- 2'], ['a.R', 'z <- 1']]);
	// a name the listing reads from the file: styled by its kind, no link
	const lines = ['f <- function(x) x', 'f(2)'];
	const answer = { 'location-map': { map: { ids: { 0: [0, [1, 1, 1, 1]], 1: [0, [1, 6, 1, 13]], 2: [0, [2, 1, 2, 1]] } } }, dataflow: { graph: {
		vertexInformation: [[0, { tag: 'vdef', id: 0 }], [1, { tag: 'fdef', id: 1, params: {} }], [2, { tag: 'fcall', id: 2, name: 'f' }]],
		edgeInformation: [[0, [[1, { types: 2 }]]], [2, [[0, { types: 1 }], [1, { types: 4 }]]]] } } };
	assert.deepEqual(m.flowFacts({ answer, at: l => l === 2 ? ['1', 1] : undefined, source: l => lines[l - 1], sourced: l => l === 1 }), ['\\mrFlowFile{1@1@1}{fun}']);
});

test('the same code asked the same twice in one run (beamer overlays) runs once', () => {
	const runs = [];
	const repl = { file: (dir, f) => path.join(dir, f), query: (q, d, f) => `:query* ${JSON.stringify(q)} file://${path.join(d, f)}`,
		exec(cmds) {
			runs.push(cmds.length);
			return cmds.map((_, i) => ({ n: i }));
		} };
	const dir = tmp();
	fs.writeFileSync(path.join(dir, 'a.R'), 'x\n');
	fs.writeFileSync(path.join(dir, 'b.R'), 'x\n');
	fs.writeFileSync(path.join(dir, 'c.R'), 'y\n');
	const cmds = ['a.R', 'b.R', 'c.R'].map(f => repl.query([{ type: 'dataflow' }], dir, f));
	assert.deepEqual(m.execCached(repl, cmds, dir).answers, [{ n: 0 }, { n: 0 }, { n: 1 }]);
	assert.deepEqual(runs, [2]);
	const todo = m.planRequests([{ kind: 'slice', name: 's', block: '1', criterion: '1@x' }, { kind: 'slice', name: 't', block: '2', criterion: '1@x' }],
		[{ id: '1', lines: ['x <- 1'] }, { id: '2', lines: ['x <- 1'] }], dir);
	const plan = m.requestPlan(repl, todo, dir);
	assert.equal(plan.cmds.length, 1);
	plan.keep(todo[0], { slice: 1 });
	assert.deepEqual(plan.got.get(todo[1]), { slice: 1 });
});

test('a flowR without the cell-order query says so once, and the notebooks stay unknown', async() => {
	const code = '## magic-r block 1\n## magic-r label a\nx <- 1\n## magic-r block 2\n## magic-r label b\nx\n'
		+ '## magic-r request {"kind":"notebook","name":"n","block":"a,b","session":"a,b"}\n'
		+ '## magic-r request {"kind":"cell-graph","name":"g","block":"a,b"}\n';
	const out = await document(code);
	assert.equal(out.match(/\\mrFlowrLacks\{cell-order\}\{node flowR 2\.16\.1\}/g)?.length, 1);
	assert.doesNotMatch(out, /mrFlowrRequestsFailed|mrNotebookCell/);
});

test('the cells of a notebook as one Rmd, qmd, or Jupyter file for the playground', () => {
	const cells = [{ name: 'load', lines: ['x <- 1', ''] }, { name: 'show', lines: ['print(x)'] }];
	assert.equal(m.notebookFile(cells, 'rmd'), '```{r load}\nx <- 1\n```\n\n```{r show}\nprint(x)\n```\n');
	assert.equal(m.notebookFile(cells, 'qmd'), '```{r}\n#| label: load\nx <- 1\n```\n\n```{r}\n#| label: show\nprint(x)\n```\n');
	// the execution counts are the last runs of the session, a cell that did not run has none
	const nb = JSON.parse(m.notebookFile(cells, 'ipynb', [0, 0]));
	assert.deepEqual(nb.cells.map(c => [c.execution_count, c.source]), [[2, ['x <- 1']], [null, ['print(x)']]]);
	const code = '## magic-r block 1\n## magic-r label load\nx <- 1\n## magic-r block 2\n## magic-r label show\nprint(x)\n'
		+ '## magic-r request {"kind":"notebook","name":"nb","block":"load,show","session":"show","play":"qmd"}\n';
	const [link] = m.playgroundTexts(code);
	assert.match(link, /^\\mrFlowrPlayground\{nb-nb\}\{c=t[\w-]+&n=nb\.qmd\}$/);
	assert.equal(Buffer.from(/c=t([\w-]+)/.exec(link)[1], 'base64url').toString(), m.notebookFile([{ name: 'load', lines: ['x <- 1'] }, { name: 'show', lines: ['print(x)'] }], 'qmd').trimEnd());
	assert.deepEqual(m.playgroundTexts(code.replace(',"play":"qmd"', '')), []);
});

test('a notebook file: its R chunks or code cells, and the text between them', () => {
	const rmd = '---\ntitle: x\n---\n# Data\n\nLoad `x`.\n\n```{r load, echo=FALSE}\nx <- 1\n```\n\n```{python}\nprint(1)\n```\n\n```{r}\n#| label: show:me\nprint(x)\n```\n';
	assert.deepEqual(m.readNotebook(rmd, 'a.Rmd'), [{ text: '# Data\n\nLoad `x`.\n' }, { name: 'load', lines: ['x <- 1'], line: 9 },
		{ text: '\n```{python}\nprint(1)\n```\n' }, { name: 'show-me', lines: ['print(x)'], line: 18 }]);
	// the title is that of the front matter, the heading stays; the lines of a cell are those of the file
	assert.match(m.notebookTex({ name: 'nb', path: 'a.Rmd', env: 'mr' }, rmd), /^\\mrNameCell\{nb-load\}\{load\}\n\\mrNameCell\{nb-show-me\}\{show-me\}\n\\mrNotebookFileHead\{x\}\{\}\n\\mrNotebookHeading\{Data\}\n[^]*\\mrCellLine\{9\}\n\\begin\{mrcell\}\{nb-load\}[^]*\\mrNotebookFileEnd\n$/);
	const ipynb = JSON.stringify({ cells: [{ cell_type: 'markdown', source: ['# Title'] }, { cell_type: 'code', execution_count: 3, source: ['x <- 1\n', 'y <- 2'] },
		{ cell_type: 'code', execution_count: 1, source: 'x' }, { cell_type: 'code', execution_count: null, source: 'z' }] });
	assert.deepEqual(m.readNotebook(ipynb, 'b.ipynb'), [{ text: '# Title' }, { name: 'cell1', lines: ['x <- 1', 'y <- 2'], count: 3 },
		{ name: 'cell2', lines: ['x'], count: 1 }, { name: 'cell3', lines: ['z'] }]);
	const tex = m.notebookTex({ name: 'nb', path: 'b.ipynb', env: 'mr' }, ipynb);
	assert.match(tex, /\\mrNameCell\{nb-cell1\}\{cell1\}\n[^]*\\mrNotebookFileHead\{Title\}\{nb-cell2,nb-cell1\}\n\\begin\{mrcell\}\{nb-cell1\}\n\\begin\{mr\}\nx <- 1\ny <- 2\n\\end\{mr\}\n\\end\{mrcell\}\n/);
	assert.match(m.notebookTex({ name: 'nb', path: 'a.Rmd', env: 'mr' }, '100% of `a_b`\n'), /^\\mrNotebookFileHead\{\}\{\}\n100\{\\char37\} of \\texttt\{a\{\\char95\}b\}\n/);
});
