import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * How many files git has here; null where this is not the root of a repository, as in a copy made to be checked. Fails where the paths of some differ
 * only in case: on a Mac or Windows disk they are one file, so a checkout there keeps one of them and shows the other as changed. Read from
 * git's index, since such a disk cannot show both.
 */
export function checkFileNames(root) {
  if (!existsSync(path.join(root, '.git'))) return null;
  const listed = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  // A file in conflict is listed once for each side.
  const names = [...new Set(listed.split('\0').filter(Boolean))];
  const same = Object.values(Object.groupBy(names, name => name.toLowerCase())).filter(group => group.length > 1);
  if (same.length) throw new Error(`These files differ only in case, and a Mac or Windows disk keeps one of them:\n${same.map(group => `  ${group.join(' and ')}`).join('\n')}`);
  return names.length;
}
