# Décisions techniques

Chaque choix non imposé par le cahier des charges est noté ici, avec sa raison.

## Général

- **Code et commits en anglais**, interface en français et en anglais : plus simple pour les contributeurs.
- **Réglages en JSON**, écrits de façon atomique et validés par zod, plutôt que SQLite : aucun module natif à compiler. Un fichier abîmé est une erreur, jamais un retour silencieux aux valeurs par défaut.
- **`src/core/git/run.ts` est le seul fichier du cœur qui lance Git**, sans shell. L'installation des dépendances passe par `src/platform/programs.ts`, sans shell non plus. Il refuse `push --force`, `--mirror`, `--delete`, `--no-verify`, `reset --hard`, `clean` et `rm` sans `--cached`. ESLint interdit `child_process` et `electron` ailleurs dans le cœur.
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
- **Lancement par Electron** : l'application répond elle-même à Git, avec et sans affichage. Sous Windows, Electron remplace l'entrée standard par une entrée vide et écrit une ligne vide avant toute réponse : l'entrée est donc lue directement, et cette ligne est retirée.
- **Une question vide est un refus.** Le hook n'interroge jamais le contrôleur pour rien : si rien n'arrive, c'est que la question s'est perdue.

## Dépôt complet

- **Fichiers privés gardés à l'octet près** (`-text`). Les fichiers publics suivent les mêmes règles de fins de ligne que `.git`.
- **Git LFS et les autres filtres sont désactivés de ce côté** : un pointeur n'est pas une sauvegarde.
- **Un fichier qui devient exclu n'est plus suivi**, mais reste sur le disque et dans l'historique. Une autre machine qui récupère le laisse aussi sur son disque.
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

## Plusieurs machines

- **La fusion se fait sans toucher au dossier** (`git merge-tree`). Les fichiers ne bougent qu'une fois tous les conflits décidés. Un conflit laissé de côté ne bloque donc rien, et il est retrouvé à l'identique plus tard.
- **Le travail local est enregistré dans le dépôt complet avant tout**, même si la suite échoue.
- **Un fichier qui n'est dans aucun commit n'est jamais écrasé** : il est déplacé dans les sauvegardes de DoublePush, et l'interface dit où.
- **Coupure en pleine mise à jour** : chaque fichier est remplacé en une seule étape, et le reste est terminé à l'ouverture suivante.
- **`.git` avance jusqu'au dernier commit du serveur public**, et pas seulement jusqu'à `Commit-Public`, qui peut être ancien. Les commits publics absents du côté privé (faits sur le site, par exemple) sont d'abord fusionnés dans les fichiers : sans cela, l'envoi suivant les annulerait.
- **Des commits publics locaux non envoyés sont gardés**, par un commit de fusion.
- **Historique public réécrit sur le serveur** : on suit le serveur, sans renvoyer ce qui en a été retiré. L'ancien état reste sous `refs/doublepush/`.
- **Secret reçu avec l'historique public** : le côté public se ferme, comme à l'ajout d'un projet.
- **`.env` comparé clé par clé** : une clé changée d'un seul côté est reprise sans question. Un fichier avec une clé en double est traité comme un fichier ordinaire.
- **L'éditeur ouvre une copie en `.txt`** : ouvrir `script.bat` ou `app.js` pourrait les lancer sous Windows.
- **De `.doublepush.json`, seuls le nom, les exclusions et les noms interdits s'appliquent** en récupérant. Les noms interdits reçus s'ajoutent, sans jamais en retirer. L'adresse publique n'est qu'une proposition à confirmer.
- **Un projet récupéré est préparé dans un dossier voisin**, qui prend son nom définitif en une étape : il est complet, ou absent.
- **Noms impossibles sous Windows** : laissés dans les dépôts et marqués pour ne pas passer pour supprimés. Les noms équivalents à `.git` sont refusés sur tous les systèmes.
- **Dépendances** : la commande vient d'une liste fixe, jamais du projet, et ne part qu'après accord. Sous Windows, les outils qui n'existent qu'en `.cmd` (pnpm, yarn) ne sont pas proposés, car il faudrait un shell.
- **`.gitattributes` proposé** : seulement `.env*` et `*.sh` en fins de ligne Linux. `* text=auto` créerait de fausses modifications dans un projet existant.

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

## Personnalisation

- **La liste interdite ne peut que s'allonger.** Un ajout vaut pour tous les projets ou pour un seul, et le contrôle avant push le connaît aussitôt, même si le projet n'est pas ouvert. Un ajout l'emporte sur les exceptions comme `.env.example`. Trois `*` au plus par nom, pour rester rapide.
- **Les exclusions globales servent aux nouveaux projets.** Une case applique les mêmes changements aux projets existants, sans toucher à leurs propres exclusions.
- **Commandes avant et après l'envoi** : tapées dans l'application, montrées en entier avant accord, enregistrées sur cette machine seulement. Ni `.doublepush.json` ni un fichier de réglages ne peut en apporter. Pas de shell : `&&`, `|` ou `>` sont refusés avec une explication.
- **Une commande « avant » qui échoue bloque le côté public seulement.** La sauvegarde privée continue, selon la règle n° 1. Les barrières sont vérifiées après les commandes. Une commande « après » ne part que si tout a réussi.
- **Auteur des versions** : celui du projet, sinon du compte, sinon de DoublePush, sinon de Git. Il peut donc différer entre les deux dépôts.
- **Fichier de réglages** : sans comptes, jetons, projets, commandes, programmes ni chemins, et sans la durée des sauvegardes, qui en supprime. À l'import, il ajoute des noms interdits et peut verrouiller les valeurs, jamais l'inverse.
- **Thèmes** : dix-sept couleurs, un nom et une base claire ou sombre. Tout autre champ fait refuser le fichier. Un contraste insuffisant, ou des couleurs « public » et « privé » trop proches, donnent un avertissement sans bloquer.
- **L'apparence est globale.** Les réglages d'envoi, d'auteur et de notifications peuvent être remplacés par projet.
- **Verrouillage des valeurs** : un interrupteur, sans mot de passe. Il protège d'un regard, pas d'une personne qui utilise la session.
- **Sauvegardes** : gardées sans limite par défaut. Celle qui permet de rendre au projet son `.git` d'origine n'est jamais supprimée tant que le projet est là.
- **Éditeur et terminal** : pris dans une liste connue ou choisis dans la fenêtre du système. La page ne peut pas nommer un programme.
- **Notifications** : seulement quand la fenêtre n'est pas au premier plan, avec le nom du projet et rien d'autre.

## Fonctions de la section 11

- **`.env.example`** : fabriqué à partir des noms, jamais en retirant les valeurs. Ce qui ressemble à un morceau de clé ou de certificat est laissé de côté. Le contenu exact est montré avant d'être écrit.
- **Restaurer un fichier** : la version actuelle est d'abord copiée dans les sauvegardes, même si elle n'est dans aucun commit. Un lien n'est ni restauré, ni suivi.
- **Rappel** : le délai part du plus ancien travail en attente, et jamais d'avant le dernier envoi. Il ne revient pas avant un nouveau délai complet.
- **Icône près de l'horloge** : l'état se lit à la forme, pas seulement à la couleur. L'envoi rapide ouvre le projet si l'aperçu est obligatoire. Sans zone de notification (GNOME sans extension), fermer la fenêtre ferme l'application, pour qu'elle ne reste pas cachée sans moyen de revenir.
- **Envoi groupé** : les projets partent l'un après l'autre. Chacun garde ses contrôles et ses réglages, et un blocage n'arrête pas les autres.

### IA locale

- **Rien n'est transmis si un contrôle bloque**, ni si l'utilisateur a accepté une alerte sur ces lignes : une exception vaut pour le dépôt public, pas pour l'IA.
- **Le texte exact qui part est contrôlé en dernier**, au cas où un fichier a changé entre-temps.
- **Une adresse distante est acceptée une par une** : changer d'adresse redemande l'accord. Un fichier de réglages ne peut pas en apporter.
- **Le code est placé entre deux repères tirés au hasard** et présenté comme une donnée. La réponse remplit un champ, et rien d'autre.

### Base de données

- **Le mot de passe passe par un fichier d'options protégé**, supprimé ensuite, ou par l'entrée standard du conteneur. Il n'est ni dans un argument, ni dans une variable visible.
- **`.doublepush/base/*.sql` est la seule exception** de ce dossier dans le dépôt complet. Tout `.doublepush/` reste interdit côté public.
- **Un export n'est gardé que s'il est entier** : les outils terminent par une ligne qui le prouve. Sinon, le précédent reste.
- **PostgreSQL ajoute une clé au hasard dans chaque export.** Elle est retirée, pour que deux exports identiques donnent le même fichier, puis remise à la restauration.
- **Restauration** : sans sauvegarde réussie de la base actuelle, rien n'est changé. Le client est lancé dans un mode où il n'obéit pas aux commandes cachées dans le fichier.
- **Si seule la base a changé**, DoublePush ne peut pas le savoir sans l'exporter : un bouton le propose.
- **Sous Windows**, les outils de la base doivent être dans le `PATH`.

### Versions

- **Seulement sur un commit public déjà en ligne.** L'étiquette privée va sur le dernier commit complet qui correspond, celui qui contient les fichiers privés.
- **Une étiquette ne bouge jamais** : ni `--force`, ni remplacement local. Recommencer ne fait que terminer ce qui a été interrompu.
- **La page est toujours créée en brouillon**, puis publiée après confirmation. Tout est contrôlé avant le premier octet.
- **Fichiers joints** : les archives zip, tar et gzip sont ouvertes. Ce qui ne peut pas être lu demande à l'utilisateur de s'en porter garant.

## Trousseau du système

- **Fonctions asynchrones de `safeStorage`** : les anciennes disparaissent dans Electron 46.
- **Constat sous Linux** : sans trousseau, elles se disent disponibles mais chiffrent avec une clé fixe, écrite dans le code d'Electron, même quand `getSelectedStorageBackend()` annonce KWallet. DoublePush lit donc le début du texte chiffré : `v11` ou `v12` est protégé, `v10` ne l'est pas.
- **Option `--password-store=gnome-libsecret`** : elle passe par l'interface commune à KWallet, GNOME Keyring et KeePassXC. Sans elle, le trousseau n'est pas utilisé sous KDE.
- **Sans protection réelle, rien n'est écrit** : le jeton reste en mémoire et l'interface l'explique. Le contrôle est refait à chaque enregistrement.

## Limites connues

- `git push --no-verify` ignore tout hook. Aucun programme local ne peut l'empêcher.
- Le contenu des archives et fichiers compressés n'est pas analysé dans un commit. Il l'est pour les fichiers joints à une version.
- Entre un `npm install` qui réinstalle Husky et la vérification suivante de DoublePush, notre hook n'est plus actif. Même chose si un projet qui utilise `core.hooksPath` est déplacé.
- Un dépôt Git imbriqué n'est pas sauvegardé : il est signalé.

- Ajouter plus tard un côté public à un projet « privé seulement » est testé, mais pas avec une coupure à chaque étape comme l'ajout d'un projet.
- GitHub est testé avec un faux serveur, à partir de sa documentation. Forgejo l'est avec un vrai serveur temporaire.
- Windows est testé sur les machines de GitHub, et a été essayé à la main sur un seul vrai ordinateur. Un envoi sur ces machines prend environ dix secondes : Git y lance l'application plusieurs fois.
- Sous Windows, le certificat d'une autorité interne est vérifié par OpenSSL, car le module du système n'ouvre pas un fichier dont le chemin contient un accent.
- Les choix faits dans un conflit sont oubliés si l'application se ferme avant la fin. Les conflits, eux, sont retrouvés.

## Paquets et mises à jour

- **La mise à jour est écrite pour DoublePush**, sans `electron-updater`. Pour une AppImage, ce module supprime l'ancien fichier avant de poser le nouveau : une coupure à ce moment laisse sans application. Ici, le nouveau fichier est copié à côté, vérifié, puis prend la place de l'ancien en une seule étape.
- **Le nom de l'AppImage ne change pas**, même s'il contient un ancien numéro : les hooks des projets et le lancement automatique mènent à ce fichier.
- **Vérification** : taille et empreinte SHA-256 publiées par GitHub, à la réception puis juste avant l'installation. Sans empreinte, le remplacement automatique n'est pas proposé. Cela protège d'un fichier abîmé ou changé en route, pas d'un vol du compte GitHub.
- **Installation à la fermeture seulement**, et jamais si une opération est en cours. Une installation qui n'aboutit pas est signalée au démarrage suivant, et n'est pas retentée toute seule.
- **deb, rpm, pacman, AUR et version portable** : DoublePush prévient et donne la commande, sans toucher aux fichiers.
- **Par défaut, DoublePush prévient seulement.** Une bêta installée propose les bêtas suivantes, même sur le canal stable.
- **La version portable de Windows est une archive zip**, et non le format « portable » d'electron-builder : celui-ci s'extrait dans un dossier temporaire, et Git ne pourrait plus lancer le contrôle avant un envoi.
- **DoublePush refuse de démarrer sans bac à sable.** Le lanceur AppImage le désactive sans rien dire quand le système le refuse : l'application explique alors pourquoi, et conseille le paquet de la distribution.
- **AppImage** : les variables ajoutées par son lanceur sont retirées, sinon Git, l'éditeur et le terminal chargeraient les bibliothèques de DoublePush.
- **Verrous d'Electron** : le programme livré ne peut servir ni de Node, ni être inspecté, ni charger un autre code que le sien.
- **Avant un changement de version**, les réglages et les fiches des projets sont copiés dans `avant-mise-a-jour` (5 copies gardées). Les jetons n'y sont jamais.
- **Git 2.40 est exigé par les paquets** : l'installation est refusée là où Git est trop ancien, plutôt que l'application au démarrage.
- **Paquet pacman d'une bêta** : passer de la bêta à la version finale affiche « downgrading », à cause de la façon dont electron-builder écrit le numéro. L'installation se fait quand même. Les recettes AUR n'ont pas ce défaut.
- **x64 seulement** : rien n'a pu être essayé sur ARM64.

## Publication

- **Documents pour les utilisateurs en anglais et en français**, ceux pour les contributeurs en anglais. Ce fichier-ci reste en français.
- **Première version : `0.1.0-beta.1`.** Le suffixe permet au canal bêta de la reconnaître, et de passer ensuite à `0.1.0`.
- **Une étiquette ne crée qu'un brouillon.** Une personne essaie les paquets, puis publie.
- **Actions GitHub fixées par leur empreinte**, avec les droits minimaux pour chaque tâche. Aucun secret n'est utilisé, donc aucun n'est à la portée d'une contribution extérieure.
- **Aucun script d'installation des dépendances n'est lancé** (`--ignore-scripts`), et rien n'est gardé d'une exécution à l'autre : une dépendance piégée a moins de prise sur les paquets.
- **Nouvelle version d'une dépendance** : proposée après sept jours, le temps qu'une version piégée soit repérée.
- **Bac à sable sur les machines d'Ubuntu** : le système est réglé pour l'autoriser, au lieu de le couper dans l'application.
- **Code de conduite court et écrit pour ce projet**, plutôt qu'un long texte type.
