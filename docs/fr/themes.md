# Créer un thème

[English](../en/themes.md)

## Dans l'application

_Paramètres_, _Apparence_, _Créer un thème_ : pars d'un thème existant, et change ses couleurs. Tout l'écran montre le résultat. DoublePush signale les textes qui deviennent difficiles à lire.

_Exporter_ crée un fichier à partager, et _Importer un thème_ en lit un.

## Le fichier

Un thème est un fichier JSON avec un nom, une base (`sombre` ou `clair`) et **dix-sept couleurs**, toutes obligatoires, en six chiffres hexadécimaux.

```json
{
  "nom": "Mon thème",
  "mode": "sombre",
  "couleurs": {
    "fond": "#0E1A21",
    "surface": "#16262F",
    "surface-2": "#1E323D",
    "bordure": "#5F7C89",
    "separateur": "#2C4450",
    "texte": "#EAF1EF",
    "texte-doux": "#A3B7BA",
    "public": "#3CC4B0",
    "public-fond": "#12393A",
    "prive": "#F2A93B",
    "prive-fond": "#3B2D14",
    "danger": "#FF8A7C",
    "danger-fond": "#44201D",
    "succes": "#86D374",
    "accent": "#3CC4B0",
    "sur-accent": "#0E1A21",
    "focus": "#8FD8FF"
  }
}
```

| Couleur       | À quoi elle sert           |
| ------------- | -------------------------- |
| `fond`        | Fond de la fenêtre         |
| `surface`     | Fond des blocs             |
| `surface-2`   | Fond des éléments choisis  |
| `bordure`     | Contour des champs         |
| `separateur`  | Lignes de séparation       |
| `texte`       | Texte                      |
| `texte-doux`  | Texte secondaire           |
| `public`      | Public                     |
| `public-fond` | Fond « Public »            |
| `prive`       | Privé                      |
| `prive-fond`  | Fond « Privé »             |
| `danger`      | Problème                   |
| `danger-fond` | Fond « Problème »          |
| `succes`      | Réussite                   |
| `accent`      | Bouton principal           |
| `sur-accent`  | Texte du bouton principal  |
| `focus`       | Contour de l’élément actif |

## Bon à savoir

- **Garde `public` et `prive` très différents.** Ces deux couleurs disent où part un fichier. DoublePush avertit quand elles se ressemblent.
- Un texte a besoin d'un contraste d'au moins 4,5 avec son fond.
- Un fichier avec un autre champ, une couleur manquante ou autre chose qu'une couleur est refusé. Un thème ne peut ni charger une image, ni lancer quoi que ce soit : celui d'un inconnu peut être essayé sans risque.
