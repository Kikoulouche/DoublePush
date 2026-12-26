/** Where the exports go: in the complete repository only, never on the public side. */
export const EXPORT_FOLDER = '.doublepush/base';

/** The name of a database becomes the name of a file, on every system. */
const FILE_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,80}\.sql$/u;

export const isExport = (file: string): boolean =>
  file.startsWith(`${EXPORT_FOLDER}/`) && FILE_NAME.test(file.slice(EXPORT_FOLDER.length + 1));

export function exportPath(database: string): string {
  const name = database.replace(/[^\p{L}\p{N}_-]/gu, '_');
  return `${EXPORT_FOLDER}/${name}.sql`;
}
