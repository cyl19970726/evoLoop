import { checkFileNames } from './file-names.js';
import { check, build } from './site.js';

const command = process.argv[2];
try {
  if (command === 'check') {
    const names = checkFileNames(process.cwd());
    console.log(names === null ? 'File names were not checked: this is not the root of a git repository.' : `Checked ${names} file names.`);
    const result = await check(process.cwd());
    console.log(`Checked ${result.pages.length} published pages and ${result.assets.length} assets.`);
  } else if (command === 'build') {
    const result = await build(process.cwd());
    console.log(`Built ${result.pages.length} pages in site/.`);
  } else {
    throw new Error('Use "check" or "build".');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
