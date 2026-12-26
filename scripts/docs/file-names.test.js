import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
// Run from within git (`git rebase --exec`), these would have the names below written into the repository that is being worked on.
const { GIT_DIR, GIT_INDEX_FILE, GIT_WORK_TREE, ...env } = process.env;

/** A repository whose one page passes the check, with these names in git's index: a Mac's disk could not hold two that differ only in case. */
async function repository(t, names) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'evoloop-file-names-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'docs'));
  await fs.writeFile(path.join(root, 'docs/site.json'), JSON.stringify({ title: 'Test', description: 'Test docs', pages: [{ path: 'README.md', title: 'Home', group: 'Start' }] }));
  await fs.writeFile(path.join(root, 'README.md'), '# Home\n');
  if (!names) return root;
  const git = (args, input = '') => execFileSync('git', ['-C', root, ...args], { input, encoding: 'utf8', env }).trim();
  git(['init', '-q']);
  const blob = git(['hash-object', '-w', '--stdin'], 'x\n');
  git(['update-index', '--index-info'], names.map(([name, stage = 0]) => `100644 ${blob} ${stage}\t${name}\n`).join(''));
  return root;
}
const check = root => { const { status, stdout, stderr } = spawnSync(process.execPath, [cli, 'check'], { cwd: root, encoding: 'utf8', env }); return { status, stdout, stderr }; };

test('files whose paths differ only in case fail the check, which names each of them', async t => {
  const { status, stdout, stderr } = check(await repository(t, [['src/Page.ts'], ['src/page.ts'], ['Docs/图/A.png'], ['docs/图/a.png'], ['src/other.ts']]));
  assert.equal(status, 1, stdout);
  assert.equal(stderr, 'These files differ only in case, and a Mac or Windows disk keeps one of them:\n  Docs/图/A.png and docs/图/a.png\n  src/Page.ts and src/page.ts\n');
});

test('the same name in two directories, and one file in conflict, are not two that differ in case', async t => {
  const { status, stdout, stderr } = check(await repository(t, [['src/Page.ts'], ['test/page.ts'], ['both.ts', 1], ['both.ts', 2], ['both.ts', 3]]));
  assert.equal(status, 0, stderr);
  assert.equal(stdout, 'Checked 3 file names.\nChecked 1 published pages and 0 assets.\n');
});

test('a copy that is not a repository says its file names were not checked', async t => {
  const { status, stdout, stderr } = check(await repository(t, null));
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^File names were not checked: this is not the root of a git repository\.\n/);
});
