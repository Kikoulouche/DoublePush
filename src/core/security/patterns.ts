export interface SecretPattern {
  id: string;
  /** The first group, when present, is the secret. Otherwise the whole match is. */
  expression: RegExp;
  accept?: (secret: string) => boolean;
}

/** A password written as a variable or as an obvious example is not a secret. */
const PLACEHOLDER =
  /^(?:[$%{<[].*|x+|\*+|\.+|•+|pass|passwd|password|pwd|motdepasse|mot_de_passe|your[-_]?password)$/i;

const looksRandom = (text: string): boolean => /\d/.test(text) && /[A-Za-z]/.test(text);

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { id: 'private-key', expression: /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'putty-key', expression: /PuTTY-User-Key-File-\d+:/g },
  {
    id: 'github-token',
    expression:
      /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})/g,
  },
  { id: 'gitlab-token', expression: /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/g },
  { id: 'aws-key-id', expression: /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z2-7]{16}(?![A-Za-z0-9])/g },
  {
    id: 'aws-secret-key',
    expression:
      /aws_?(?:secret)?_?(?:access)?_?key["']?\s{0,5}[=:]{1,2}>?\s{0,5}["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/gi,
  },
  {
    id: 'stripe-key',
    expression:
      /(?<![A-Za-z0-9])(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/]{24,})/g,
  },
  {
    // Anthropic keys share the prefix.
    id: 'openai-key',
    expression: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g,
    accept: looksRandom,
  },
  { id: 'google-key', expression: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g },
  { id: 'slack-token', expression: /(?<![A-Za-z0-9])xox[abeoprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'npm-token', expression: /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/g },
  {
    id: 'connection-string',
    expression:
      /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{1,30}:\/\/[^\s:@/'"`<>]{0,200}:([^\s@/'"`]{1,200})@[^\s'"`]/g,
    accept: (password) => !PLACEHOLDER.test(password),
  },
];
