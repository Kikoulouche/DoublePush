# Forgejo, GitHub et autres serveurs

[English](../en/services.md)

Un compte demande un **jeton d'accès** : un mot de passe réservé à DoublePush, que tu peux supprimer à tout moment. Saisis-le dans l'application, et nulle part ailleurs.

## Forgejo et Gitea

1. Dans _Paramètres_, _Comptes_, _Connecter un compte_, choisis _Forgejo ou Gitea_ et écris l'adresse du site.
2. _Créer un jeton sur le site_ ouvre la bonne page : tes paramètres, _Applications_.
3. Donne au jeton un nom, l'accès à tous tes dépôts, et ces droits :
   - **repository** en lecture et écriture, pour envoyer et créer des versions
   - **user** en lecture et écriture, pour savoir qui tu es et créer un dépôt
4. Copie le jeton dans DoublePush. Le site ne le montre qu'une fois.

**Il faut du HTTPS.** Le HTTP simple n'est accepté que pour un serveur de ton réseau local ou un VPN, après ton accord : quelqu'un sur le chemin pourrait lire tes fichiers et ton jeton.

**Un certificat interne** ne pose pas de problème : choisis le certificat de ton autorité. Il s'ajoute à ceux que ton système connaît, et la vérification reste active.

## GitHub

1. Choisis _GitHub_, puis _Créer un jeton sur le site_. Les bons droits sont déjà cochés :
   - **repo**, pour envoyer et créer des dépôts et des versions
   - **workflow**, pour envoyer les fichiers de `.github/workflows`
2. Choisis une date de fin, crée le jeton, et copie-le dans DoublePush.

C'est un jeton « classic ». Il ouvre tous tes dépôts : c'est pourquoi DoublePush ne le garde que chiffré, et ne le donne jamais à un autre serveur.

GitHub peut cacher ton adresse e-mail : dans ses paramètres, _Emails_, prends l'adresse `noreply`, puis utilise-la dans _Paramètres_, _Envoi_, _Auteur des versions_.

## Un autre serveur Git

Choisis _Autre serveur Git, par son adresse_ en ajoutant le projet. HTTPS et SSH fonctionnent, avec ce que Git connaît déjà : tes clés SSH, ou son propre gestionnaire d'identifiants.

DoublePush ne peut pas demander à un tel serveur si un dépôt est privé. **Tu dois le confirmer pour chaque projet.** Si n'importe qui peut le lire sans mot de passe, l'envoi est refusé quand même.

## Quand un dépôt change

Si le dépôt privé devient public, ou si son état ne peut pas être lu, **rien de privé n'est envoyé**. Le côté public continue.
