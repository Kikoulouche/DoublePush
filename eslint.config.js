import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const noShell = {
  selector:
    "CallExpression[callee.name=/^(spawn|execFile|spawnSync|execFileSync)$/] Property[key.name='shell']",
  message: 'Never run a command through a shell.',
};

export default tseslint.config(
  { ignores: ['node_modules/', 'out/', 'dist/', 'charte/'] },
  ...tseslint.configs.strictTypeChecked.map((config) => ({ ...config, files: ['**/*.{ts,tsx}'] })),
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      'no-restricted-syntax': ['error', noShell],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    // The page only knows the contract: types, and texts.
    files: ['src/app/renderer/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'no-restricted-imports': [
        'error',
        { paths: ['electron'], patterns: ['node:*', '**/main/**', '**/services/**'] },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'Names and messages may come from anyone.',
        },
      ],
    },
  },
  {
    // The core never depends on Electron, and only run.ts may start a process.
    files: ['src/core/**/*.ts'],
    ignores: ['src/core/git/run.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: ['electron', 'child_process', 'node:child_process'], patterns: ['**/app/**'] },
      ],
    },
  },
);
