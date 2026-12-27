# Add a language

1. Copy `src/i18n/en.json` under the code of the language, such as `src/i18n/de.json`, and translate the values. Keep the keys.
2. In `src/i18n/languages.ts`, add its name:

   ```ts
   de: { name: 'Deutsch', inEnglish: 'German' },
   ```

3. In `src/i18n/index.ts`, import the file and add it to `FILES`.
4. Run `npm run check`. A test compares all the files: same keys, same values to fill in, nothing empty.
5. Run `npm start`, and look at the main pages in a small window: a longer text must not hide a button.

The language then shows up in the settings, and is chosen by itself on a system that uses it.

## Rules

- Words between braces, such as `{count}`, are replaced by a value. Keep them as they are.
- A text that depends on a number has several keys: `.one` and `.other`. If the language needs another form, such as `.few`, the test must learn about it: say so in the pull request.
- Speak plainly, to one person. Say what happens, then what to do. French uses _tu_.
- “Private” and “public” must never be mistaken for each other. Use the same word everywhere.
- Markdown and HTML are shown as they are.

Two things are translated elsewhere, and can wait: the menu of Linux systems (`electron-builder.yml`, `packaging/linux`) and the guides in `docs`.
