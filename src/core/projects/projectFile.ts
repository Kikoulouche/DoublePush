import { z } from 'zod';
import { assertServerUrl } from '../git/url';
import { isForbiddenPattern } from '../security/denylist';

export const PROJECT_FILE = '.doublepush.json';
const MAXIMUM_LENGTH = 100_000;

const oneLine = (maximum: number): z.ZodString =>
  z
    .string()
    .max(maximum)
    .regex(/^\P{Cc}*$/u);

const isPublicAddress = (url: string): boolean => {
  try {
    assertServerUrl(url);
    return true;
  } catch {
    return false;
  }
};

/** Same rules as Git for the names it accepts, only stricter. */
export const branchSchema = oneLine(200).regex(
  /^(?![-/.])(?!.*(?:\.\.|\/\/|\/\.|@\{|\.lock(?:\/|$)))[^\s~^:?*[\\]+(?<![/.])$/u,
);

export const projectNameSchema = oneLine(100).refine((name) => name.trim() !== '');

/**
 * Travels in the complete repository, so it may have been written by anyone. Unknown fields are
 * refused, and what it holds is only ever a suggestion shown to the user.
 */
export const projectFileSchema = z.strictObject({
  version: z.literal(1),
  name: projectNameSchema,
  publicUrl: oneLine(500).refine(isPublicAddress).nullable(),
  branch: branchSchema,
  exclusions: z.array(oneLine(300).min(1)).max(500),
  /** Added to the forbidden list. It can only make it longer, on the machines that receive it. */
  forbidden: z.array(z.string().refine(isForbiddenPattern)).max(200).default([]),
});

export type ProjectFile = z.infer<typeof projectFileSchema>;

export function parseProjectFile(text: string): ProjectFile | undefined {
  if (text.length > MAXIMUM_LENGTH) return undefined;
  try {
    return projectFileSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}
