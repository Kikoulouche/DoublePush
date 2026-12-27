<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="charte/logo/logo-horizontal-fond-sombre.svg">
    <img src="charte/logo/logo-horizontal-fond-clair.svg" alt="DoublePush" width="320">
  </picture>
</p>

<p align="center">One click, two sends.<br><a href="README.fr.md">Français</a></p>

DoublePush sends a project **in full to a private repository**, `.env` and ignored files included, and **a clean version of it to a public one**. It is a desktop application for Windows and Linux, free and open source.

> [!WARNING]
> **This is a beta.** It has only been used with test projects so far, and tried on a single real Windows computer. Keep another backup of your projects. [What was tested, and what was not](docs/testing.md).

![The preview of a send: the private repository receives everything, the public one only the clean files](docs/images/preview.en.png)

## Why

A project often holds files that must be saved but never published: keys, passwords, local settings. With a single repository, you must choose between losing them and leaking them. DoublePush keeps two repositories apart in the same folder, and sends both with one button.

## What it does

- **Sends everything** to your Forgejo, Gitea or other private Git server, and the clean version to GitHub or another public one, with the same message
- **Shows what goes where** before it leaves
- **Blocks secrets**, even when the push comes from a terminal or an editor
- **Gets a project back** on another computer, private files included, and joins the work of both
- **Publishes versions**, with their notes and files, after the same checks
- **Saves the database** of the project with the private side, if you want
- Adapts to you: themes, shortcuts, message templates, settings for each project

## How it protects you

A single one of these checks is enough to close the public side. The private side goes on.

1. `.gitignore` is respected, and nothing is ever forced in.
2. A built-in list of names never goes out, whatever `.gitignore` says: `.env`, `*.pem`, `*.key`, `id_rsa*`, `*.sqlite` and others. You can add to it, never remove from it.
3. A file that is tracked although it is ignored is found.
4. The content of **every** commit about to leave is read: known kinds of keys, and the values of your own `.env` files.
5. A Git hook does the same for a push made by any other program. If the check cannot run, nothing leaves.
6. Each repository can only talk to its own server.
7. Before each send, the server is asked whether the private repository is still private.

![A send blocked by a key in a file](docs/images/blocked.en.png)

**It has limits.** `git push --no-verify` skips every hook, and no program on your computer can prevent it. A secret of an unknown kind that is not in a `.env` file will not be recognised. Inside a commit, archives are not opened. DoublePush helps you, it does not replace your attention.

## Install

Packages for each system are on the [releases page](https://github.com/Kikoulouche/DoublePush/releases). Git 2.40 or newer is needed.

| System                       | File                                                    |
| ---------------------------- | ------------------------------------------------------- |
| Windows 10 and 11            | `…-setup.exe`, or `…-portable.zip` without installation |
| Debian, Ubuntu, Mint, Pop!OS | `….deb`                                                 |
| Fedora, openSUSE             | `….rpm`                                                 |
| Arch and its relatives       | `….pkg.tar.zst`                                         |
| Other Linux systems          | `….AppImage`                                            |

DoublePush is not signed: **Windows may show a SmartScreen warning**. [How to install it, and check the file first](docs/en/install.md).

## Guides

- [Installation](docs/en/install.md)
- [First steps](docs/en/first-steps.md)
- [Forgejo, GitHub and other servers](docs/en/services.md)
- [Make a theme](docs/en/themes.md)

## Privacy

No usage data is collected. DoublePush only contacts the servers you set up, and GitHub to look for its own updates, which you can turn off. Tokens are encrypted by the keyring of your system, or kept in memory when there is none.

## Take part

Ideas, defects, translations and code are welcome: [how to contribute](CONTRIBUTING.md). A security problem is [reported in private](SECURITY.md). See also what is [planned](ROADMAP.md) and what [changed](CHANGELOG.md).

## Licence

[MIT](LICENSE). The licences of the software it includes come with each package. The IBM Plex fonts are under the [SIL Open Font License](charte/polices/LICENSE-OFL.txt).

DoublePush is an independent project. It is not affiliated with GitHub, Forgejo, Gitea or Git.
