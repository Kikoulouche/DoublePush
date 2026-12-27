# Installation

[English](../en/install.md)

DoublePush utilise le Git de ton système, **2.40 ou plus récent** : `git --version` donne la tienne. Seuls les ordinateurs Intel et AMD 64 bits (x64) sont pris en charge.

Télécharge le fichier de ton système sur la [page des versions](https://github.com/Kikoulouche/DoublePush/releases).

## Vérifier le fichier

C'est facultatif, mais cela vaut une minute : DoublePush va manipuler tes fichiers privés.

`SHA256SUMS`, sur la même page, donne l'empreinte de chaque fichier. La tienne doit être identique :

```sh
# Linux
sha256sum --check --ignore-missing SHA256SUMS

# Windows, dans PowerShell
Get-FileHash .\DoublePush-*-setup.exe
```

GitHub signe aussi l'origine de chaque fichier. Avec [son outil en ligne de commande](https://cli.github.com) :

```sh
gh attestation verify <fichier> --repo Kikoulouche/DoublePush
```

## Windows

Installe d'abord [Git pour Windows](https://git-scm.com/downloads/win).

- **Installateur**, `…-setup.exe` : installe pour ton compte seulement, sans droits d'administrateur.
- **Portable**, `…-portable.zip` : extrais le dossier, puis lance `DoublePush.exe`. Ne déplace plus ce dossier ensuite : les projets ajoutés en ont besoin pour contrôler ce qui part.

Windows peut dire qu'il **a protégé ton ordinateur**. SmartScreen avertit pour toute application nouvelle et non signée, et DoublePush est les deux. Vérifie le fichier comme expliqué plus haut. Si l'empreinte est la bonne, choisis _Informations complémentaires_, puis _Exécuter quand même_.

## Debian, Ubuntu, Mint, Pop!OS

```sh
sudo apt install ./DoublePush-*-amd64.deb
```

Git 2.40 est dans Debian 13, Ubuntu 24.04 et leurs dérivés. Les systèmes plus anciens refusent le paquet.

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

## Autres Linux

```sh
chmod +x DoublePush-*-x86_64.AppImage
./DoublePush-*-x86_64.AppImage
```

Mets le fichier à sa place définitive avant d'ajouter un projet : les projets en ont besoin pour contrôler ce qui part.

S'il répond qu'il **ne peut pas démarrer sans son bac à sable**, ton système refuse cette protection aux programmes qu'il ne connaît pas. C'est le cas des Ubuntu récents. Utilise plutôt le paquet `.deb`, `.rpm` ou pacman. DoublePush ne fonctionne jamais sans cette protection.

## Le trousseau, sous Linux

Les jetons sont chiffrés par KWallet, GNOME Keyring ou KeePassXC. Si aucun n'est là, DoublePush garde les jetons en mémoire et les redemande à chaque démarrage, plutôt que de les écrire sans vraie protection.

## Mises à jour

DoublePush te prévient quand une version sort. L'installateur Windows et l'AppImage peuvent la télécharger, la vérifier, et l'installer quand tu fermes l'application. Avec les autres paquets, la commande à taper est affichée. Voir _Paramètres_, _Mises à jour_.

## Désinstaller

**Retire d'abord tes projets de DoublePush**, dans l'onglet _Réglages_ de chacun. Sinon, son hook reste dans leur dossier, ne trouve plus l'application, et bloque tous les `git push`.

Utilise ensuite l'outil habituel de ton système. Tes réglages et les dépôts privés complets restent dans ces dossiers :

|          | Linux                       | Windows                            |
| -------- | --------------------------- | ---------------------------------- |
| Projets  | `~/.local/share/doublepush` | `%LOCALAPPDATA%\DoublePush`        |
| Réglages | `~/.config/doublepush`      | `%LOCALAPPDATA%\DoublePush\config` |

Ils contiennent des copies de tes fichiers privés. Ne les supprime qu'une fois tout arrivé sur ton serveur privé.
