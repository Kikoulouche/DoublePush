# Add a service

A service is a site that hosts repositories. DoublePush asks it five kinds of things: who the token belongs to, which repositories there are, whether one is **private**, to create one, and to publish versions. Git itself does the rest.

## The pieces

1. **`src/services/<name>.ts`**: a class that implements `Provider`, from `src/services/provider.ts`. If its API looks like the one of GitHub, extend `RestProvider`, as `forgejo.ts` and `github.ts` do.
2. **The kinds**: add the name to `Provider['kind']`, to the schema and to `createProvider` in `src/services/accounts.ts`, and to `src/app/shared/contract.ts`. TypeScript then shows what is missing.
3. **The form**: `src/app/renderer/pages/accounts.tsx`, with the address of the page that makes a token.
4. **The texts**: `accounts.kind.<name>` and `accounts.token.rights.<name>`, in every language.
5. **The tests**: `tests/helpers/forge.ts` is a small server that imitates the services. Teach it the new one, then add its name to the lists of `tests/integration/services.test.ts`.
6. **The guides**: `docs/en/services.md` and `docs/fr/services.md`.

## What must hold

- **`readVisibility` answers `private` only when the service says so.** An error, an unknown word or a missing field is `unknown`, and nothing private is sent. If the service has something between the two, such as “internal”, it is not private.
- Answers are read with zod. A server may be wrong, or mean harm.
- Requests go through `JsonClient`: it requires HTTPS, does not follow redirections, and keeps the token out of messages.
- A token goes only to the server it was made for.
- A page of a version starts as a draft. If the service has no drafts, do not publish in secret: say it in the interface.
- `test()` names the rights the token lacks when the service can tell.

Write in the pull request which version of the API you read, with a link to its documentation, and whether you tried it on the real service.
