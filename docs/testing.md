# What is tested

Last full run: December 2026, version 0.1.0-beta.1, on Linux and on Windows Server 2025.

**In short:** every check below passes on Linux, with temporary projects and made-up secrets. The engine and the window are also tested on the Windows machines of GitHub. The installer and the application were also tried by hand on one real Windows computer. **Nobody has used DoublePush for their daily work yet.**

## What was not verified

- **Windows on many computers**: it was tried by hand on a single one. On the machines of GitHub, the installer is installed, used by Git and removed each time packages are made. An update was only tried under Wine. Tests that need a disk that tells capitals apart, a script as a program or execution bits are skipped on Windows, and half as many points of interruption are tried when work is received.
- **GitHub itself**: the tests use a server that imitates it, written from its documentation. Forgejo is tested with the real program.
- **An update from a real release**: tested between two real AppImages, from a local server.
- **The packages for Linux on a real desktop**: tried in containers, on a virtual screen, except the AppImage, tried on a real system.
- **ARM64**: no package.
- **Screen readers**: the rules that a program can check are, and everything works with the keyboard. No one has tried with a real screen reader.

## The scenarios that matter most

| Scenario                                                                                     | Where, in `tests/`                                       |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| A `.env` reaches the private side, and no Git object of the public side holds it, ever       | `integration/privacy`, `send`, `setupMixed`              |
| The same with a missing, empty or wrong `.gitignore`, and with `.ENV`                        | `integration/privacy`                                    |
| A secret added in a commit, then removed in the next one, is blocked                         | `integration/privacy`                                    |
| A value of a `.env` is found in a file, a message and the notes of a version                 | `integration/privacy`, `versions`                        |
| A `git push` typed by hand is checked                                                        | `integration/hook`, `ui/sending`                         |
| Exclusions go nowhere                                                                        | `integration/complete`                                   |
| Names with spaces, accents or brackets, and long paths                                       | `integration/complete`, `platforms`                      |
| Deleting and renaming, private files included                                                | `integration/complete`                                   |
| One server down out of two, both ways, then a new try                                        | `integration/sendFailures`                               |
| Nothing to send on one side                                                                  | `integration/complete`                                   |
| A history that mixes private and public files, then the way back                             | `integration/setupMixed`                                 |
| Windows to Linux and back, without a false change                                            | `integration/platforms`                                  |
| A conflict on a `.env`                                                                       | `integration/conflicts`                                  |
| A private repository that became public receives nothing                                     | `integration/sendFailures`, `real/forgejo`               |
| The local AI receives no private file                                                        | `integration/ai`                                         |
| The export of a database never goes public, and its password is not in the list of processes | `integration/database`, `real/databases`                 |
| A theme or a project file that means harm                                                    | `integration/customization`, `recover`, `serviceProject` |
| Linux without a keyring: no token on the disk                                                | `unit/interface`, `ui/desktop`                           |
| A damaged or interrupted update leaves the old version working                               | `integration/updates`, `packages/update`                 |
| No secret in journals, reports and errors                                                    | `integration/service`, `unit/interface`                  |
| The application is killed at each step of an operation, then starts again                    | `integration/crash*`                                     |

Some protections were also removed on purpose, one at a time, to make sure that a test notices.

## Run them

```sh
npm run check            # types, lint, format and the engine
npm run test:ui          # the real window, with accessibility rules
npm run test:forgejo     # a real Forgejo, in a container
npm run test:databases   # real MariaDB, MySQL and PostgreSQL, in containers
npm run package          # every package
npm run test:packages    # each one installed, used and removed in a clean system
npm run test:update      # one real AppImage replaced by the next
```

On Linux, these tests use a screen and a bus of their own. They never touch your desktop, your keyring, your accounts or your projects.
