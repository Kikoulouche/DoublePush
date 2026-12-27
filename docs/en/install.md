# Installation

[Français](../fr/installation.md)

DoublePush uses the Git of your system, **2.40 or newer**: `git --version` tells which one you have. Only 64-bit Intel and AMD computers (x64) are supported.

Download the file for your system from the [releases page](https://github.com/Kikoulouche/DoublePush/releases).

## Check the file

This is optional, and worth a minute: DoublePush will handle your private files.

`SHA256SUMS`, on the same page, gives the sum of each file. Yours must be the same:

```sh
# Linux
sha256sum --check --ignore-missing SHA256SUMS

# Windows, in PowerShell
Get-FileHash .\DoublePush-*-setup.exe
```

GitHub also signs where each file comes from. With [its command-line tool](https://cli.github.com):

```sh
gh attestation verify <file> --repo Kikoulouche/DoublePush
```

## Windows

Install [Git for Windows](https://git-scm.com/downloads/win) first.

- **Installer**, `…-setup.exe`: installs for your account only, without administrator rights.
- **Portable**, `…-portable.zip`: extract the folder, and start `DoublePush.exe`. Do not move the folder afterwards: the projects you added need it to check what leaves.

Windows may say that it **protected your PC**. SmartScreen warns about any application that is new and not signed, and DoublePush is both. Check the file as explained above. If its sum is right, choose _More info_, then _Run anyway_.

## Debian, Ubuntu, Mint, Pop!OS

```sh
sudo apt install ./DoublePush-*-amd64.deb
```

Git 2.40 is in Debian 13, Ubuntu 24.04 and what is based on them. Older systems refuse the package.

## Fedora

```sh
sudo dnf install ./DoublePush-*-x86_64.rpm
```

## openSUSE

```sh
sudo zypper install --allow-unsigned-rpm ./DoublePush-*-x86_64.rpm
```

## Arch, CachyOS, EndeavourOS, Manjaro

```sh
sudo pacman -U ./DoublePush-*-x64.pkg.tar.zst
```

## Other Linux systems

```sh
chmod +x DoublePush-*-x86_64.AppImage
./DoublePush-*-x86_64.AppImage
```

Put it in its final place before you add a project: the projects need it to check what leaves.

If it answers that it **cannot start without its sandbox**, your system refuses this protection to programs it does not know. Recent versions of Ubuntu do. Use the `.deb`, `.rpm` or pacman package instead. DoublePush never runs without it.

## The keyring, on Linux

Tokens are encrypted by KWallet, GNOME Keyring or KeePassXC. Without any of them, DoublePush keeps tokens in memory and asks for them at each start, rather than writing them without real protection.

## Updates

DoublePush tells you when a version comes out. The Windows installer and the AppImage can download it, check it, and install it when you close the application. With the other packages, it shows the command to type. See _Settings_, _Updates_.

## Uninstall

**First remove your projects from DoublePush**, in the _Settings_ tab of each one. Otherwise its hook stays in their folder, no longer finds the application, and blocks every `git push`.

Then use the usual tool of your system. Your settings, and the complete private repositories, stay in these folders:

|          | Linux                       | Windows                            |
| -------- | --------------------------- | ---------------------------------- |
| Projects | `~/.local/share/doublepush` | `%LOCALAPPDATA%\DoublePush`        |
| Settings | `~/.config/doublepush`      | `%LOCALAPPDATA%\DoublePush\config` |

They hold copies of your private files. Only delete them once everything is on your private server.
