# Make a theme

[Français](../fr/themes.md)

## In the application

_Settings_, _Appearance_, _Create a theme_: start from an existing theme, and change its colours. The whole screen shows the result. DoublePush tells which texts become hard to read.

_Export_ makes a file you can share, and _Import a theme_ reads one.

## The file

A theme is a JSON file with a name, a base (`sombre` for dark, `clair` for light) and **seventeen colours**, all of them, as six hexadecimal digits. The names of the fields are in French.

```json
{
  "nom": "My theme",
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

| Colour        | What it is for            |
| ------------- | ------------------------- |
| `fond`        | Window background         |
| `surface`     | Block background          |
| `surface-2`   | Selected items background |
| `bordure`     | Field outline             |
| `separateur`  | Separators                |
| `texte`       | Text                      |
| `texte-doux`  | Secondary text            |
| `public`      | Public                    |
| `public-fond` | “Public” background       |
| `prive`       | Private                   |
| `prive-fond`  | “Private” background      |
| `danger`      | Problem                   |
| `danger-fond` | “Problem” background      |
| `succes`      | Success                   |
| `accent`      | Main button               |
| `sur-accent`  | Main button text          |
| `focus`       | Active item outline       |

## Good to know

- **Keep `public` and `prive` very different.** These two colours tell where a file goes. DoublePush warns when they look alike.
- A text needs a contrast of at least 4.5 with its background.
- A file with any other field, a missing colour or anything but a colour is refused. A theme can neither load a picture nor run anything: one that comes from a stranger is safe to try.
