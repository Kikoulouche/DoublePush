import type { Finding } from './findings';

type Language = 'fr' | 'en';

const RULES: Record<string, Record<Language, string>> = {
  'private-key': { fr: 'clé privée', en: 'private key' },
  'putty-key': { fr: 'clé privée PuTTY', en: 'PuTTY private key' },
  'github-token': { fr: 'jeton GitHub', en: 'GitHub token' },
  'gitlab-token': { fr: 'jeton GitLab', en: 'GitLab token' },
  'aws-key-id': { fr: 'identifiant de clé AWS', en: 'AWS key ID' },
  'aws-secret-key': { fr: 'clé secrète AWS', en: 'AWS secret key' },
  'stripe-key': { fr: 'clé Stripe', en: 'Stripe key' },
  'openai-key': { fr: 'clé OpenAI ou Anthropic', en: 'OpenAI or Anthropic key' },
  'google-key': { fr: 'clé Google', en: 'Google key' },
  'slack-token': { fr: 'jeton Slack', en: 'Slack token' },
  'npm-token': { fr: 'jeton npm', en: 'npm token' },
  'connection-string': {
    fr: 'adresse de connexion avec mot de passe',
    en: 'connection string with a password',
  },
  'env-value': { fr: 'valeur d’un fichier .env', en: 'value from a .env file' },
  'too-large': { fr: 'trop volumineux pour être vérifié', en: 'too large to be checked' },
};

const TEXT = {
  fr: {
    title: 'DoublePush a trouvé des éléments privés dans ce qui allait être publié :',
    forbidden: 'fichier interdit côté public',
    ignored: 'fichier suivi alors que .gitignore l’exclut',
    message: 'message de commit',
    notes: 'notes de version',
    tag: 'étiquette',
    ref: 'nom de branche ou d’étiquette',
    name: 'nom de fichier',
    line: 'ligne',
    failed: 'DoublePush n’a pas pu vérifier cet envoi, il est donc bloqué :',
  },
  en: {
    title: 'DoublePush found private content in what was about to be published:',
    forbidden: 'file forbidden on the public side',
    ignored: 'tracked file although .gitignore excludes it',
    message: 'commit message',
    notes: 'release notes',
    tag: 'tag',
    ref: 'branch or tag name',
    name: 'file name',
    line: 'line',
    failed: 'DoublePush could not check this push, so it is blocked:',
  },
} as const;

function where({ place }: Finding, language: Language): string {
  const text = TEXT[language];
  switch (place.kind) {
    case 'file':
      return place.path + (place.line === undefined ? '' : `, ${text.line} ${place.line}`);
    case 'path':
      return `${text.name} ${place.path}`;
    case 'commit-message':
      return `${text.message}, ${text.line} ${place.line}`;
    case 'release-notes':
      return `${text.notes}, ${text.line} ${place.line}`;
    case 'tag':
      return `${text.tag} ${place.name}, ${text.line} ${place.line}`;
    case 'ref':
      return `${text.ref} ${place.name}`;
  }
}

function why(finding: Finding, language: Language): string {
  if (finding.barrier === 'forbidden-file') return `${TEXT[language].forbidden} (${finding.rule})`;
  if (finding.barrier === 'tracked-but-ignored') return TEXT[language].ignored;
  const rule = RULES[finding.rule]?.[language] ?? finding.rule;
  return finding.source === undefined ? rule : `${rule} : ${finding.source}`;
}

/** Control characters of a file name must not reach the terminal. */
const printable = (text: string): string => text.replace(/\p{Cc}/gu, '?');

export function formatFindings(findings: readonly Finding[], language: Language): string {
  const lines = findings.map((finding) => {
    const { place } = finding;
    const commit = 'commit' in place && place.commit ? ` [${place.commit.slice(0, 7)}]` : '';
    return printable(`  - ${where(finding, language)}${commit} — ${why(finding, language)}`);
  });
  return [TEXT[language].title, ...lines].join('\n');
}

export const formatFailure = (reason: string, language: Language): string =>
  `${TEXT[language].failed}\n  ${printable(reason)}`;

/** The online history holds secrets, and the user has not dealt with them yet. */
export const formatHold = (language: Language): string =>
  language === 'fr'
    ? 'DoublePush : l’historique public contient déjà des éléments privés. Changez les clés concernées, puis confirmez-le dans DoublePush.'
    : 'DoublePush: the public history already holds private content. Change the keys concerned, then confirm it in DoublePush.';
