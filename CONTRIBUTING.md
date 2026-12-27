# Contributing

Thank you for your help. You can write in English or in French. Code, comments and commits are in English.

## The one rule

**No private file may ever reach the public repository**, even after a bug, a mistake of the user, or a push from another program. In doubt, the public side is blocked, and the private one goes on. A change that weakens this is refused, and so is a setting that turns the protections off.

Any change to `src/core/security` comes with a test that fails without it.

## Start

You need Node.js 22.15 or newer and Git 2.40 or newer.

```sh
npm ci --ignore-scripts
node node_modules/electron/install.js
npm start
```

No dependency needs its installation script, except Electron: the second line downloads it.

To try your version without touching the projects you really use, give it other folders:

```sh
XDG_DATA_HOME=/tmp/dp/data XDG_CONFIG_HOME=/tmp/dp/config npm start
```

## Check

```sh
npm run check      # types, lint, format and engine tests
npm run test:ui    # the real window, on a virtual screen (Linux)
```

On Linux, the interface tests need KWin or `xvfb`, `dbus-run-session` and `gnome-keyring`. They reach neither your desktop nor your keyring. On Windows, use `node node_modules/vitest/vitest.mjs run --config vitest.ui.config.ts`.

[docs/testing.md](docs/testing.md) describes the tests that need containers.

## Where things are

| Folder             | What it holds                                                                 |
| ------------------ | ----------------------------------------------------------------------------- |
| `src/core`         | The engine: Git, protections, projects, sends. Knows nothing about the window |
| `src/services`     | Forgejo, GitHub, Ollama, updates                                              |
| `src/platform`     | What differs between Windows and Linux                                        |
| `src/app/main`     | The Electron program                                                          |
| `src/app/renderer` | The page. It has no rights: it only uses the functions of `src/app/shared`    |
| `src/i18n`         | Every text                                                                    |
| `charte`           | Logo, colours and fonts (in French)                                           |

[DECISIONS.md](DECISIONS.md) gives the reason of each technical choice, in French.

Guides: [add a language](docs/languages.md), [add a service](docs/services.md), [make a version](docs/releasing.md).

## A few habits

- Git is only started from `src/core/git/run.ts`, without a shell. ESLint checks it.
- Everything that comes from a file, a server or the page is validated with zod.
- Tests use temporary folders and made-up secrets, put together at run time so that no scanner mistakes them for real ones. Never use a real project or account.
- No name of a real project, path, address or e-mail, even in a picture.
- A new dependency needs a good reason, and a licence that `scripts/licenses.mjs` accepts.

## Send a change

For anything big, open an issue first. Keep one subject for each pull request, and say why the change is needed. Your contribution is published under the [MIT licence](LICENSE).
