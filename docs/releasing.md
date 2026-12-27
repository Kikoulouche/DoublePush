# Make a version

For maintainers. Nothing is published by itself: a tag makes a **draft**, and a person publishes it.

## Once, on the site of the repository

In _Settings_:

- _Advanced Security_: turn on private vulnerability reporting, Dependabot alerts, and secret scanning with push protection.
- _Rules_, _Rulesets_: on `main`, require a pull request and the checks, and block force pushes. On the tags `v*`, block updates and deletions.
- _Actions_, _General_: read-only permissions by default, and approval for people who contribute for the first time.

## Each time

1. Set the version in `package.json` with `npm version <version> --no-git-tag-version`. A beta is written `1.2.0-beta.1`: only those who want betas are told about it.
2. Describe it in `CHANGELOG.md`, under `## [<version>]`. This text is shown in the application.
3. Run `npm run check`, `npm run test:ui`, `npm run test:forgejo`, `npm run test:databases` and `npm run test:update`.
4. Commit, and wait for the checks on GitHub.
5. Send the tag: `git tag v<version>`, then `git push origin v<version>`.

GitHub then runs every check again, makes the packages, installs and uses the Windows one, writes their sums, signs where they come from, and leaves them in a draft.

6. Download the files of the draft into an empty folder, and try them:

   ```sh
   sha256sum --check SHA256SUMS
   node scripts/test-packages.mjs <folder>
   ```

   Install the Windows ones on a real computer.

7. Read the notes again, then publish the draft.

**A published version never changes.** If something is wrong, make a new one: applications compare the files with the sums they were given.

## The AUR

The recipes are in `packaging/aur`. Once the version is published:

```sh
node scripts/aur.mjs <the pacman package> <the .tar.gz of the sources>
```

It writes the version and the sums. Then, for each recipe, on Arch: `makepkg --syncdeps`, install the result, and `makepkg --printsrcinfo > .SRCINFO`. Both files go to the repository of the AUR.

## On your own computer

`npm run package` makes every package in `dist/`, in containers. Podman is needed, or Docker with `CONTAINER_ENGINE=docker`.
