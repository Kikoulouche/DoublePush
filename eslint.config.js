import tseslint from 'typescript-eslint';

const noShell = {
  selector:
    "CallExpression[callee.name=/^(spawn|execFile|spawnSync|execFileSync)$/] Property[key.name='shell']",
  message: 'Never run a command through a shell.',
};

export default tseslint.config(
  { ignores: ['node_modules/', 'out/', 'dist/', 'charte/'] },
  ...tseslint.configs.strictTypeChecked.map((config) => ({ ...config, files: ['**/*.ts'] })),
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      'no-restricted-syntax': ['error', noShell],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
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
