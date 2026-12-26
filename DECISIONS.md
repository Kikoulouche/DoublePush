# Décisions techniques

Chaque choix non imposé par le cahier des charges est noté ici, avec sa raison.

## Général

- **Code et commits en anglais**, interface en français et en anglais : plus simple pour les contributeurs.
- **Réglages en JSON**, écrits de façon atomique et validés par zod, plutôt que SQLite : aucun module natif à compiler. Un fichier abîmé est une erreur, jamais un retour silencieux aux valeurs par défaut.
- **`src/core/git/run.ts` est le seul fichier du cœur qui lance un programme**, sans shell. Il refuse `push --force`, `--mirror`, `--delete`, `--no-verify`, `reset --hard`, `clean` et `rm` sans `--cached`. ESLint interdit `child_process` et `electron` ailleurs dans le cœur.
- **Les variables `GIT_*` héritées sont retirées**, sauf celles de configuration, SSH et certificats : un hook transmet `GIT_DIR`, qui dirigerait nos commandes vers un autre dépôt.

## Dépôt public

- **Deux contrôles par commit** : avant `git add`, pour que rien de privé n'entre dans `.git`, puis sur l'index, au cas où un fichier a changé entre-temps. En cas de blocage, l'index est remis dans son état d'origine.
- **La liste interdite est vérifiée par notre code**, et pas seulement par `.git/info/exclude` : un `.gitignore` contenant `!.env` annule ce dernier.
- **`origin/main` ne prouve pas qu'un commit est en ligne** : il peut dater d'une époque où ce remote était un autre serveur. On utilise ce que le serveur annonce. Sans réponse, tout l'historique est analysé.
- **Valeurs des `.env`** : cherchées aussi en base64, encodées pour une URL ou du JSON, et en UTF-16. Les fichiers en `*.env` et les anciennes valeurs commentées comptent.
- **Plus de types de secrets que demandé** : GitLab, Google, Slack, npm, Anthropic, PuTTY.
- **Une fausse alerte est liée à une règle, un emplacement et un contenu**, sous forme d'empreinte à clé locale. Il n'existe aucun moyen d'ignorer une règle entière.
- **Un fichier de plus de 100 Mo est bloqué** : il ne peut pas être analysé, et GitHub le refuse.

## Hook `pre-push`

- **Il n'autorise que sur une réponse précise du contrôleur.** Un programme absent, en panne ou muet bloque l'envoi.
- **Sans `core.hooksPath`** : il est placé dans `.git/hooks`, et l'ancien hook est renommé puis appelé.
- **Avec `core.hooksPath`** (Husky, par exemple) : notre dossier, dans `.git/doublepush/hooks`, relaie tous les hooks d'origine sans modifier le leur.
- **Lancement par Electron** : prototype réussi sous Linux avec Electron 45, avec et sans affichage. À confirmer sous Windows avec l'application réelle.

## Dépôt complet

- **Fichiers privés gardés à l'octet près** (`-text`). Les fichiers publics suivent les mêmes règles de fins de ligne que `.git`.
- **Git LFS et les autres filtres sont désactivés de ce côté** : un pointeur n'est pas une sauvegarde.
- **Un fichier qui devient exclu n'est plus suivi**, mais reste sur le disque et dans l'historique. La phase 5 devra éviter qu'une autre machine le supprime en récupérant.
- **Un hook y refuse aussi toute autre adresse**, même pour un `git push` tapé à la main.
- **Les redirections HTTP sont refusées** : elles mèneraient à un dépôt dont la visibilité n'a pas été vérifiée.
- **Commits non signés de ce côté**, pour ne pas demander deux fois une phrase secrète.

## Ajout d'un projet

- **L'analyse ne modifie rien et ne lance aucun programme configuré dans le dossier** (hooks, filtres, commande SSH). Le serveur public est interrogé depuis un dossier neutre.
- **Cas A ou B** : un projet est « mélangé » si `.git` contient des éléments privés qui ne sont pas déjà en ligne. S'ils y sont déjà, reconstruire `.git` depuis le dépôt public n'apporterait rien : l'alerte demande de changer les clés.
- **Cas B, copier puis échanger**, plutôt que déplacer : la sauvegarde et le dépôt complet sont des copies vérifiées fichier par fichier, et le nouveau `.git` est prêt avant de toucher à l'ancien. L'échange tient en deux renommages.
- **Une étape ratée ou une coupure remet le dossier dans son état d'origine**, grâce à un journal écrit avant chaque changement.
- **Historique public qui contient déjà des secrets** : l'envoi public reste fermé, hook compris, jusqu'à la confirmation de l'utilisateur.
- **Dépôt public en avance ou sans lien avec le dossier** : confirmation demandée, car le prochain envoi annulerait ces commits.
- **Le dépôt complet reçoit une configuration neuve** : aucun ancien remote ni réglage ne peut détourner un envoi. Un remote de `.git` qui mène au serveur privé est retiré, et remis si le projet est retiré.
- **Retirer un projet ne supprime rien** : le dépôt complet et le `.git` remplacé sont gardés dans `sauvegardes/`.
- **Pas encore pris en charge**, avec une explication : sous-modules dans un historique mélangé, copies de travail liées (`git worktree`), historique partiel (`--depth`), `.git` situé ailleurs.
- **Les fichiers temporaires vont dans `.doublepush/`**, interdit côté public, pour qu'une coupure n'en laisse pas dans le projet.

## Envoi

- **Les deux serveurs sont contactés en même temps**, puis le côté privé part en premier.
- **Serveur en avance** : rien n'est envoyé de ce côté. Côté public, aucun commit n'est créé, pour ne pas fabriquer un conflit. Côté privé, le travail est enregistré sur la machine.
- **« Réessayer » ne fait que pousser** ce qui a échoué, même après un redémarrage. Il ne crée aucun commit.
- **Seuls les côtés en échec sont mémorisés**, pas les fichiers bloqués ni les messages.
- **Verrou `index.lock` laissé par une coupure** : supprimé dans le dépôt complet si aucun Git n'y travaille. Hors Linux, il doit avoir plus de dix minutes. Celui de `.git` n'est jamais supprimé, car il peut appartenir à l'éditeur.

## Comptes et jetons

- **Git reçoit le jeton par une connexion locale**, ouverte le temps d'une opération et protégée par une clé propre à cette opération. Le jeton n'est ni dans un argument, ni dans une variable, ni dans un fichier. Il n'est donné que pour le dépôt prévu.
- **Un jeton ne part que vers le serveur pour lequel il a été créé.**
- **Les messages d'erreur des serveurs sont nettoyés** : Forgejo répète un jeton refusé.
- **Droits à demander** : Forgejo, `read:user`, `write:user` (pour créer un dépôt) et `write:repository`. GitHub (jeton classique), `repo` et `workflow`.
- **Visibilité** : la réponse doit porter sur le dépôt qui recevra vraiment les fichiers. Sans compte, la parole de l'utilisateur est vérifiée : un dépôt lisible sans mot de passe est refusé, sauf s'il a accepté une adresse locale.
- **Certificat interne** : ajouté aux autorités reconnues. La vérification est forcée, même si Git est réglé pour l'ignorer.
- **Version de l'API GitHub** : `2026-03-10`.
- **Création de dépôts** : dans le compte personnel seulement, pas encore dans une organisation.

## Interface

- **La page n'a aucun droit** : elle ne parle au programme que par une liste fermée de demandes, toutes vérifiées. Elle ne nomme jamais un dossier : c'est la fenêtre du système qui le fait choisir.
- **Adresse interne `app://doublepush/`** avec une politique de contenu stricte. Toute autre connexion, fenêtre ou navigation est refusée. Le correcteur orthographique est coupé, car il télécharge des dictionnaires.
- **Le même programme joue trois rôles** : l'application, le contrôle avant un push et la remise d'un jeton à Git. Les deux derniers fonctionnent sans écran.
- **Textes dans `src/i18n/fr.json` et `en.json`**. Un test vérifie que les deux langues ont les mêmes textes et qu'aucun n'est inutile. L'interface tutoie, comme la charte.
- **Le journal garde 300 opérations**, sans secret. « Copier le rapport » retire aussi les noms de projets, les chemins et les adresses.
- **Les listes longues s'affichent par morceaux**, pour rester fluides.
- **Tests de la vraie fenêtre** : Vitest et `playwright-core`, pour partager les outils des autres tests. Sous Linux, `scripts/virtual-screen.sh` les fait tourner sur un écran et un bus privés : ni le bureau ni le trousseau de l'utilisateur ne sont touchés.
- **Pas encore affiché, car pas encore fait** : récupération depuis une autre machine (phase 5), éditeur de thème (phase 6), icône près de l'horloge, rappels et versions (phase 7).

## Trousseau du système

- **Fonctions asynchrones de `safeStorage`** : les anciennes disparaissent dans Electron 46.
- **Constat sous Linux** : sans trousseau, elles se disent disponibles mais chiffrent avec une clé fixe, écrite dans le code d'Electron, même quand `getSelectedStorageBackend()` annonce KWallet. DoublePush lit donc le début du texte chiffré : `v11` ou `v12` est protégé, `v10` ne l'est pas.
- **Option `--password-store=gnome-libsecret`** : elle passe par l'interface commune à KWallet, GNOME Keyring et KeePassXC. Sans elle, le trousseau n'est pas utilisé sous KDE.
- **Sans protection réelle, rien n'est écrit** : le jeton reste en mémoire et l'interface l'explique. Le contrôle est refait à chaque enregistrement.

## Limites connues

- `git push --no-verify` ignore tout hook. Aucun programme local ne peut l'empêcher.
- Le contenu des archives et fichiers compressés n'est pas analysé.
- Entre un `npm install` qui réinstalle Husky et la vérification suivante de DoublePush, notre hook n'est plus actif. Même chose si un projet qui utilise `core.hooksPath` est déplacé.
- Un dépôt Git imbriqué n'est pas sauvegardé : il est signalé.

- Ajouter plus tard un côté public à un projet « privé seulement » est testé, mais pas avec une coupure à chaque étape comme l'ajout d'un projet.
- GitHub est testé avec un faux serveur, à partir de sa documentation. Forgejo l'est avec un vrai serveur temporaire.

## À faire en phase 5

- Un commit public fait ailleurs, sans aucun fichier nouveau côté privé, ne crée pas de commit complet, pour éviter les commits vides. La ligne `Commit-Public` est alors ancienne : la récupération devra avancer jusqu'au commit public qui correspond aux fichiers.
- Vérifier l'historique public reçu quand l'adresse vient d'être ajoutée et que le serveur est en avance.
