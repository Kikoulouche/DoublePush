/** The kinds of change of Conventional Commits, with the usual ones first. */
export const COMMIT_TYPES = [
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
] as const;
export type CommitType = (typeof COMMIT_TYPES)[number];

export const isScope = (scope: string): boolean => /^[\p{L}\p{N}_./-]{0,40}$/u.test(scope);

/** "feat(cart)!: add a discount" */
export function conventional(options: {
  type: CommitType;
  scope: string;
  breaking: boolean;
  text: string;
}): string {
  const { type, scope, breaking, text } = options;
  return `${type}${scope === '' ? '' : `(${scope})`}${breaking ? '!' : ''}: ${text}`;
}

export const isConventional = (message: string): boolean =>
  new RegExp(`^(?:${COMMIT_TYPES.join('|')})(?:\\([^()\\r\\n]+\\))?!?: \\S`).test(message);

export const TEMPLATE_FIELDS = ['date', 'time', 'project', 'branch', 'files'] as const;

/** Fills in {date}, {project}… What is not known stays as it was typed. */
export function fillTemplate(
  template: string,
  values: { project: string; branch: string; files: number },
  now = new Date(),
): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  const known: Record<(typeof TEMPLATE_FIELDS)[number], string> = {
    date: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`,
    time: `${two(now.getHours())}:${two(now.getMinutes())}`,
    project: values.project,
    branch: values.branch,
    files: String(values.files),
  };
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(known, name) ? known[name as keyof typeof known] : whole,
  );
}
