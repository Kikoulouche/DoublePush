<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="charte/logo/logo-horizontal-fond-sombre.svg">
    <img src="charte/logo/logo-horizontal-fond-clair.svg" alt="DoublePush" width="320">
  </picture>
</p>

<p align="center">Un clic, deux envois.<br><a href="README.md">English</a></p>

DoublePush envoie un projet **en entier vers un dépôt privé**, `.env` et fichiers ignorés compris, et **une version propre vers un dépôt public**. C'est une application de bureau pour Windows et Linux, libre et gratuite.

> [!WARNING]
> **C'est une bêta.** Elle n'a servi pour l'instant qu'avec des projets de test, et n'a été essayée que sur un seul vrai ordinateur Windows. Garde une autre sauvegarde de tes projets. [Ce qui a été testé, et ce qui ne l'a pas été](docs/testing.md) (en anglais).

![L'aperçu d'un envoi : le dépôt privé reçoit tout, le dépôt public seulement les fichiers propres](docs/images/preview.fr.png)

## Pourquoi

Un projet contient souvent des fichiers à sauvegarder, mais à ne jamais publier : clés, mots de passe, réglages locaux. Avec un seul dépôt, il faut choisir entre les perdre et les divulguer. DoublePush garde deux dépôts séparés dans le même dossier, et envoie les deux avec un seul bouton.

## Ce qu'il fait

- **Envoie tout** vers ton Forgejo, ton Gitea ou un autre serveur Git privé, et la version propre vers GitHub ou un autre serveur public, avec le même message
- **Montre ce qui part, et où**, avant l'envoi
- **Bloque les secrets**, même quand l'envoi vient d'un terminal ou d'un éditeur
- **Récupère un projet** sur un autre ordinateur, fichiers privés compris, et réunit le travail des deux
- **Publie des versions**, avec leurs notes et leurs fichiers, après les mêmes contrôles
- **Sauvegarde la base de données** du projet du côté privé, si tu le veux
- S'adapte à toi : thèmes, raccourcis, modèles de messages, réglages par projet

## Comment il te protège

Un seul de ces contrôles suffit à fermer le côté public. Le côté privé, lui, continue.

1. Le `.gitignore` est respecté, et rien n'est jamais ajouté de force.
2. Une liste de noms ne part jamais, quoi que dise le `.gitignore` : `.env`, `*.pem`, `*.key`, `id_rsa*`, `*.sqlite` et d'autres. Tu peux l'allonger, jamais la raccourcir.
3. Un fichier suivi alors qu'il est ignoré est repéré.
4. Le contenu de **tous** les commits à envoyer est lu : types de clés connus, et valeurs de tes propres `.env`.
5. Un hook Git fait de même pour l'envoi d'un autre logiciel. Si le contrôle ne peut pas se faire, rien ne part.
6. Chaque dépôt ne peut parler qu'à son propre serveur.
7. Avant chaque envoi, DoublePush demande au serveur si le dépôt privé l'est toujours.

![Un envoi bloqué par une clé dans un fichier](docs/images/blocked.fr.png)

**Il a des limites.** `git push --no-verify` ignore tous les hooks, et aucun programme de ton ordinateur ne peut l'empêcher. Un secret d'un type inconnu, absent de tes `.env`, ne sera pas reconnu. Dans un commit, les archives ne sont pas ouvertes. DoublePush t'aide, il ne remplace pas ton attention.

## Installer

Les paquets sont sur la [page des versions](https://github.com/Kikoulouche/DoublePush/releases). Il faut Git 2.40 ou plus récent.

| Système                      | Fichier                                              |
| ---------------------------- | ---------------------------------------------------- |
| Windows 10 et 11             | `…-setup.exe`, ou `…-portable.zip` sans installation |
| Debian, Ubuntu, Mint, Pop!OS | `….deb`                                              |
| Fedora, openSUSE             | `….rpm`                                              |
| Arch et ses dérivés          | `….pkg.tar.zst`                                      |
| Autres Linux                 | `….AppImage`                                         |

DoublePush n'est pas signé : **Windows peut afficher un avertissement SmartScreen**. [Comment l'installer, et vérifier le fichier avant](docs/fr/installation.md).

## Guides

- [Installation](docs/fr/installation.md)
- [Premiers pas](docs/fr/premiers-pas.md)
- [Forgejo, GitHub et autres serveurs](docs/fr/services.md)
- [Créer un thème](docs/fr/themes.md)

## Vie privée

Aucune donnée d'utilisation n'est collectée. DoublePush ne contacte que les serveurs que tu as réglés, et GitHub pour chercher ses propres mises à jour, ce que tu peux couper. Les jetons sont chiffrés par le trousseau de ton système, ou gardés en mémoire s'il n'y en a pas.

## Participer

Idées, défauts, traductions et code sont les bienvenus : [comment contribuer](CONTRIBUTING.md). Un problème de sécurité se [signale en privé](SECURITY.md). Voir aussi ce qui est [prévu](ROADMAP.md) et ce qui a [changé](CHANGELOG.md). Ces pages sont en anglais, mais tu peux écrire en français.

## Licence

[MIT](LICENSE). Les licences des logiciels inclus accompagnent chaque paquet. Les polices IBM Plex sont sous [SIL Open Font License](charte/polices/LICENSE-OFL.txt).

DoublePush est un projet indépendant. Il n'est pas affilié à GitHub, Forgejo, Gitea ou Git.
