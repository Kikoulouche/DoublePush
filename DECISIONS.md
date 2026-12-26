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

## Limites connues

- `git push --no-verify` ignore tout hook. Aucun programme local ne peut l'empêcher.
- Le contenu des archives et fichiers compressés n'est pas analysé.
- Entre un `npm install` qui réinstalle Husky et la vérification suivante de DoublePush, notre hook n'est plus actif. Même chose si un projet qui utilise `core.hooksPath` est déplacé.
- Un dépôt Git imbriqué n'est pas sauvegardé : il est signalé.

## À trancher en phase 3

- Un commit public fait ailleurs, sans aucun fichier nouveau côté privé, ne crée pas de commit complet : la ligne `Commit-Public` du dernier commit devient alors ancienne.
- Nettoyage d'un `index.lock` laissé par une fermeture forcée.
