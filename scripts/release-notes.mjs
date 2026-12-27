import { readFile } from 'node:fs/promises';

/**
 * Prints what CHANGELOG.md says about the version of package.json. On GitHub, the tag must be the
 * one of that version.
 */
const read = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
const { version } = JSON.parse(await read('package.json'));
const { GITHUB_REF_TYPE: type, GITHUB_REF_NAME: tag } = process.env;
if (type === 'tag' && tag !== `v${version}`)
  throw new Error(`The tag is ${tag}, and the version is ${version}.`);

const sections = (await read('CHANGELOG.md')).split(/^## /m).slice(1);
const section = sections.find((text) => text.startsWith(`[${version}]`));
const notes = section?.slice(section.indexOf('\n')).trim() ?? '';
if (notes === '') throw new Error(`CHANGELOG.md says nothing about ${version}.`);
console.log(notes);
