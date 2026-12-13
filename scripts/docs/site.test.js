import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build, check } from './site.js';

async function fixture(t, pages = [{ path: 'README.md', title: 'Home', group: 'Start' }]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'evoloop-docs-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'docs'), { recursive: true });
  await fs.writeFile(path.join(root, 'docs/site.json'), JSON.stringify({ title: 'Test', description: 'Test docs', pages }));
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n');
  return root;
}

test('rewrites published relative Markdown links and heading anchors', async t => {
  const root = await fixture(t, [
    { path: 'README.md', title: 'Home', group: 'Start' },
    { path: 'docs/topic.md', title: 'Topic', group: 'Guide' },
  ]);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n[topic](docs/topic.md#second-heading)\n');
  await fs.writeFile(path.join(root, 'docs/topic.md'), '# Topic\n\n## Second heading\n\n[home](../README.md#home)\n');
  await build(root);
  const home = await fs.readFile(path.join(root, 'site/index.html'), 'utf8');
  const topic = await fs.readFile(path.join(root, 'site/docs/topic.html'), 'utf8');
  assert.match(home, /href="docs\/topic.html#second-heading"/);
  assert.match(topic, /href="..\/index.html#home"/);
  assert.match(topic, /id="second-heading"/);
});

test('long pages link their local outline to the rendered headings', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n## 中文与 **strong**\n\n### `inline` [link](https://example.com)\n\n## 中文与 **strong**\n\n### <script>alert(1)</script>\n');
  await build(root);
  const html = await fs.readFile(path.join(root, 'site/index.html'), 'utf8');
  const outline = html.match(/<nav class="page-toc"[^>]*>(.*?)<\/nav>/s)?.[1];
  assert.ok(outline, 'long page has a local outline');
  assert.match(outline, /^<details><summary>本页目录<\/summary>/);
  for (const id of ['中文与-strong', 'inline-link', '中文与-strong-1', 'alert1']) {
    assert.match(html, new RegExp(`<h[23] id="${id}">`));
    assert.match(outline, new RegExp(`href="#${encodeURIComponent(id)}"`));
  }
  assert.match(outline, /中文与 strong/);
  assert.match(outline, /inline link/);
  assert.match(outline, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(outline, /<script>/);
  assert.match(outline, /class="toc-h3"/);
  assert.ok(html.indexOf('class="page-toc"') > html.indexOf('<h1 id="home">'));
  assert.ok(html.indexOf('class="page-toc"') < html.indexOf('<h2 id="中文与-strong">'));
  assert.ok(html.indexOf('class="page-toc"') > html.indexOf('</aside>'));
});

test('heading slugs stay unique when a title already contains a numeric suffix', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n## Same\n\n## Same-1\n\n## Same\n\n## Same-1\n');
  await build(root);
  const html = await fs.readFile(path.join(root, 'site/index.html'), 'utf8');
  assert.deepEqual([...html.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1]), ['same', 'same-1', 'same-2', 'same-1-1']);
  for (const id of ['same', 'same-1', 'same-2', 'same-1-1']) {
    assert.match(html, new RegExp(`href="#${id}"`));
  }
});

test('short pages do not get an empty or unnecessary local outline', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n## One section\n\n### One detail\n');
  await build(root);
  assert.doesNotMatch(await fs.readFile(path.join(root, 'site/index.html'), 'utf8'), /class="page-toc"/);
});

test('rejects manifest traversal and symlinked sources', async t => {
  const root = await fixture(t, [{ path: '../outside.md', title: 'Bad', group: 'Start' }]);
  await assert.rejects(check(root), /invalid repository-relative path/);
  await fs.writeFile(path.join(root, 'docs/site.json'), JSON.stringify({ title: 'Test', description: '', pages: [{ path: 'docs/link.md', title: 'Link', group: 'Start' }] }));
  await fs.symlink(path.join(root, 'README.md'), path.join(root, 'docs/link.md'));
  await assert.rejects(check(root), /symlinks are not allowed/);
});

test('a root directory named undefined or null fails the check and says why; removing it passes', async t => {
  const root = await fixture(t);
  await check(root);
  for (const name of ['undefined', 'null']) {
    await fs.mkdir(path.join(root, name));
    await assert.rejects(check(root), new RegExp(`${name}/: a root directory named .*undefined path variable`));
    await fs.rm(path.join(root, name), { recursive: true });
    await check(root);
  }
});

test('keeps renamed heading links pointing at the new section', async t => {
  const root = await fixture(t, [
    { path: 'README.md', title: 'Home', group: 'Start', headingAliases: { 'old-section': 'new-section' } },
  ]);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n[old](#old-section) [new](#new-section)\n\n## New section\n');
  await build(root);
  const html = await fs.readFile(path.join(root, 'site/index.html'), 'utf8');
  assert.match(html, /id="old-section" aria-hidden="true"><\/span><h2 id="new-section"/);
  assert.match(html, /href="index.html#old-section"/);
  assert.match(html, /href="index.html#new-section"/);
});

test('rejects ambiguous, unsafe or missing heading alias targets', async t => {
  const root = await fixture(t);
  for (const headingAliases of [{ old: 'missing' }, { home: 'home' }, { '<unsafe>': 'home' }, []]) {
    await fs.writeFile(path.join(root, 'docs/site.json'), JSON.stringify({ title: 'Test', description: 'Test docs', pages: [
      { path: 'README.md', title: 'Home', group: 'Start', headingAliases },
    ] }));
    await assert.rejects(check(root), /headingAliases/);
  }
});

test('rejects links to unpublished pages and missing anchors', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n[secret](docs/private.md)\n');
  await assert.rejects(check(root), /not published/);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n[broken](#missing)\n');
  await assert.rejects(check(root), /missing heading/);
});

test('refuses an existing user directory or symlink as output', async t => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, 'site'));
  await fs.writeFile(path.join(root, 'site/keep.txt'), 'user data');
  await assert.rejects(build(root), /refusing to replace/);
  assert.equal(await fs.readFile(path.join(root, 'site/keep.txt'), 'utf8'), 'user data');
  await fs.rm(path.join(root, 'site'), { recursive: true });
  await fs.symlink(os.tmpdir(), path.join(root, 'site'));
  await assert.rejects(build(root), /regular directory/);
});

test('escapes raw HTML and blocks private local addresses', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n<script>alert(1)</script>\n');
  await build(root);
  assert.doesNotMatch(await fs.readFile(path.join(root, 'site/index.html'), 'utf8'), /<script>/);
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\nfile://local/private\n');
  await assert.rejects(check(root), /private local address/);
});

test('copies only referenced assets from docs/assets and builds repeatably', async t => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, 'docs/assets'), { recursive: true });
  await fs.writeFile(path.join(root, 'docs/assets/picture.svg'), '<svg/>');
  await fs.writeFile(path.join(root, 'docs/assets/unused.svg'), '<svg id="unused"/>');
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n![picture](docs/assets/picture.svg)\n');
  await build(root);
  const first = await fs.readFile(path.join(root, 'site/index.html'), 'utf8');
  await build(root);
  assert.equal(await fs.readFile(path.join(root, 'site/index.html'), 'utf8'), first);
  await assert.rejects(fs.stat(path.join(root, 'site/docs/assets/unused.svg')), { code: 'ENOENT' });
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n![bad](docs/research/private.svg)\n');
  await assert.rejects(check(root), /local asset must be under docs\/assets/);
});

test('preserves interactive asset hash parameters and encoded values', async t => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, 'docs/assets'), { recursive: true });
  await fs.writeFile(path.join(root, 'docs/assets/map.html'), '<!doctype html><title>Map</title>');
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n\n[revision](docs/assets/map.html#read=revision)\n\n[modules](docs/assets/map.html?style=minimal#view=modules&node=core&query=a%26b%3Dc)\n');
  await build(root);
  const html = await fs.readFile(path.join(root, 'site/index.html'), 'utf8');
  assert.match(html, /href="docs\/assets\/map.html#read=revision"/);
  assert.match(html, /href="docs\/assets\/map.html\?style=minimal#view=modules&amp;node=core&amp;query=a%26b%3Dc"/);
});

test('bundles Mermaid locally only for diagram pages and escapes source', async t => {
  const root = await fixture(t, [
    { path: 'README.md', title: 'Home', group: 'Start' },
    { path: 'docs/chart.md', title: 'Chart', group: 'Guide' },
  ]);
  await fs.writeFile(path.join(root, 'docs/chart.md'), '# Chart\n\n```mermaid\nflowchart LR\n  A["<script>alert(1)</script>"] --> B[Done]\n```\n');
  await build(root);
  const chart = await fs.readFile(path.join(root, 'site/docs/chart.html'), 'utf8');
  const home = await fs.readFile(path.join(root, 'site/index.html'), 'utf8');
  const browserBundle = await fs.readFile(path.join(root, 'site/assets/mermaid.js'), 'utf8');
  assert.match(chart, /src="\.\.\/assets\/mermaid\.js"/);
  assert.match(chart, /class="diagram-source"/);
  assert.match(chart, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(chart, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(home, /mermaid\.js/);
  assert.ok(browserBundle.length > 100_000);
  assert.doesNotMatch(browserBundle, /import\s*\(/);
  assert.doesNotMatch(chart, /https?:\/\//);
});

test('sidebar nests sections under a group and opens only the current group', async t => {
  const root = await fixture(t, [
    { path: 'README.md', title: 'Home', group: 'Start' },
    { path: 'docs/a.md', title: 'A', group: 'Guide', section: 'First' },
    { path: 'docs/b.md', title: 'B', group: 'Guide · Second' },
    { path: 'docs/c.md', title: 'C', group: 'Other' },
  ]);
  await fs.writeFile(path.join(root, 'docs/a.md'), '# A\n\n## One\n\n## Two\n\n## Three\n');
  await fs.writeFile(path.join(root, 'docs/b.md'), '# B\n');
  await fs.writeFile(path.join(root, 'docs/c.md'), '# C\n');
  await build(root);
  const html = await fs.readFile(path.join(root, 'site/docs/a.html'), 'utf8');
  const nav = html.slice(html.indexOf('<nav class="desktop-nav">'), html.indexOf('</aside>'));
  assert.match(nav, /<details class="nav-group" open><summary><span>Guide<\/span><small>2<\/small><\/summary><h3>First<\/h3>.*<h3>Second<\/h3>/s);
  assert.match(nav, /<details class="nav-group"><summary><span>Other<\/span>/);
  assert.match(nav, /aria-current="page">A<\/a><ol class="nav-here"><li><a href="#one">One<\/a>/);
});
