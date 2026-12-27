# Premiers pas

[English](../en/first-steps.md)

## 1. Connecter tes comptes

Au premier démarrage, DoublePush demande ton serveur privé, puis ton service public. Tu peux aussi le faire plus tard dans _Paramètres_, _Comptes_. [Où trouver les jetons](services.md).

## 2. Ajouter un projet

Choisis _Ajouter un projet_, puis son dossier. DoublePush le lit, ne modifie rien, et dit ce qu'il a trouvé :

- **Nouveau projet** : pas encore d'historique Git. Les deux dépôts sont créés.
- **Historique propre** : ton dépôt ne contient rien de privé. Il est gardé tel quel, pour le côté public.
- **Fichiers privés dans l'historique** : ton dépôt devient le dépôt privé, après une copie, et un dépôt public propre est préparé.

Indique ensuite où va chaque côté, lis ce qui va être fait, et donne ton accord. Rien n'est encore envoyé. Si une étape échoue, le dossier est remis dans son état d'origine.

> Si des éléments privés étaient **déjà publics**, change les clés concernées. Supprimer les fichiers ne suffit pas : d'autres les ont peut-être.

## 3. Envoyer

L'onglet _Modifications_ montre les deux listes : ce que reçoit le dépôt privé, et ce que reçoit le dépôt public. Écris ce qui a changé, puis choisis _Tout envoyer_.

Le message part des deux côtés : **tout le monde peut donc le lire**.

Si un serveur est en panne, l'autre reçoit quand même sa part. _Réessayer l'envoi échoué_ termine plus tard.

## Quand le côté public est bloqué

DoublePush montre le fichier, la ligne et la raison, jamais la valeur. Le côté privé continue. Tu peux :

- **Ajouter au .gitignore** : le fichier reste privé.
- **Retirer du suivi public** : Git le suivait par erreur.
- **Fausse alerte** : pour ce contenu seulement, à cet endroit.

Si le secret est dans un commit pas encore en ligne, le retirer du fichier ne suffit pas : il est toujours dans l'historique. Change la clé, puis retire ce commit avec ton outil Git habituel.

## Sur un autre ordinateur

Connecte le compte privé, puis choisis _Récupérer un projet_. Tout le projet arrive, `.env` compris.

Ensuite, _Récupérer les nouveautés_ apporte ce qui a été fait ailleurs. Quand un fichier a changé des deux côtés, c'est toi qui choisis, et un `.env` est comparé clé par clé. Rien ne bouge dans ton dossier avant ta décision.

## Où sont les choses

Ton dossier garde son `.git` : c'est le côté **public**, et tes outils habituels fonctionnent avec. Le dépôt **privé** est dans le dossier de DoublePush, à l'écart du projet, pour qu'aucun autre logiciel ne l'envoie par erreur.
