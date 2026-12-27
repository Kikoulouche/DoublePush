# Security

## Report a problem

**Not in a public issue.** Use [the private form](https://github.com/Kikoulouche/DoublePush/security/advisories/new), in English or French.

Say what happens, how to see it again, and the version. **Never include a real secret**: make one up.

One person maintains DoublePush in their free time. No delay is promised, but a private file that can reach a public repository comes before everything else.

## What counts

- Something private reaches the public repository, or a server that is not its own
- A token or a value of a `.env` file can be read in a file, a journal, a message or the list of processes
- A project, a repository, a theme, a settings file or a server makes DoublePush run something, or weakens a protection
- An update that is not the one published gets installed

## Known limits

These are not defects, and are explained to users:

- `git push --no-verify` skips every hook.
- A program that already runs with your account can read what you can read.
- A secret of an unknown kind, that is in no `.env` file, is not recognised.
- Archives are not opened inside a commit. They are when attached to a version.
- Updates are checked against what GitHub publishes. This does not protect from the theft of the maintainer's account.

## If you leaked something

Change the key first, at the service it belongs to. Deleting a file, or even rewriting the history, does not take back what others already have.

## Versions

Only the latest version receives fixes.
