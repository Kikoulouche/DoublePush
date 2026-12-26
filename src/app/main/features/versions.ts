import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../../../core/errors';
import type { Project } from '../../../core/projects/project';
import { parseVersion, type Change } from '../../../core/release/semver';
import { createVersion, isTagOnline, readVersions } from '../../../core/release/versions';
import type { CheckResult, Finding } from '../../../core/security/findings';
import { MAXIMUM_SCANNED_SIZE } from '../../../core/security/guard';
import { publicPushUrl } from '../../../core/sync/push';
import type { TextKey } from '../../../i18n';
import { repositoryOf, type Provider, type RepositoryRef } from '../../../services/provider';
import type { AssetView, ReleaseOutcome } from '../../shared/contract';
import type { Handlers, Host } from './host';

interface Asset {
  id: string;
  file: string;
  name: string;
}

const HEADINGS: readonly [Change['kind'], TextKey][] = [
  ['breaking', 'notes.breaking'],
  ['feature', 'notes.feature'],
  ['fix', 'notes.fix'],
  ['other', 'notes.other'],
];

/** The versions of a project: their tags, and their pages on the service. */
export function versionHandlers(
  host: Host,
): Pick<
  Handlers,
  | 'project.versions'
  | 'project.createVersion'
  | 'project.chooseAssets'
  | 'project.dropAsset'
  | 'project.draftRelease'
  | 'project.publishRelease'
  | 'project.releasePage'
> {
  /** Files the user chose. The page only knows their names, never where they are. */
  const chosen = new Map<string, Asset[]>();

  const serviceOf = async (
    project: Project,
  ): Promise<{ provider: Provider; repository: RepositoryRef } | undefined> => {
    const { accounts, publicRemote } = project.record;
    if (accounts.public === null || publicRemote === null) return undefined;
    const url = await publicPushUrl(project.repo, publicRemote);
    const { account, provider } = await host.accounts.provider(accounts.public);
    const repository = repositoryOf(url);
    // The token only ever goes to its own server, which must be the one of the project.
    if (!repository || !/^https?:/i.test(url)) return undefined;
    if (new URL(url).origin !== new URL(account.url).origin) return undefined;
    return { provider, repository };
  };
  const service = async (
    project: Project,
  ): Promise<{ provider: Provider; repository: RepositoryRef }> =>
    neededService(await serviceOf(project));

  const notesOf = async (changes: readonly Change[]): Promise<string> => {
    const kinds = HEADINGS.filter(([kind]) => changes.some((change) => change.kind === kind));
    const list = (kind: Change['kind']): string =>
      changes
        .filter((change) => change.kind === kind)
        .map(({ text }) => `- ${text}`)
        .join('\n');
    // Without any kind to tell them apart, a heading says nothing.
    if (kinds.length === 1 && kinds[0]?.[0] === 'other') return list('other');
    const parts = await Promise.all(
      kinds.map(async ([kind, key]) => `## ${await host.text(key)}\n\n${list(kind)}`),
    );
    return parts.join('\n\n');
  };

  /** Reads and checks a file. It is read again right before it is sent. */
  const inspect = async (
    project: Project,
    asset: Asset,
    signal?: AbortSignal,
  ): Promise<{ content: Buffer; check: CheckResult & { opaque: boolean } }> => {
    const info = await stat(asset.file);
    if (!info.isFile()) throw new DoublePushError('invalid-file', 'This is not a file.');
    if (info.size > MAXIMUM_SCANNED_SIZE)
      throw new DoublePushError('invalid-file', `${asset.name} is larger than 100 MB.`);
    const content = await readFile(asset.file);
    const guard = await project.guard(signal);
    return { content, check: guard.checkAttachment(asset.name, content) };
  };

  const assetViews = async (project: Project): Promise<AssetView[]> => {
    const views: AssetView[] = [];
    for (const asset of chosen.get(project.record.id) ?? []) {
      const { content, check } = await inspect(project, asset);
      await host.view(project, check.blocking);
      const { id, name } = asset;
      views.push({
        id,
        name,
        size: content.length,
        findings: check.blocking,
        opaque: check.opaque,
      });
    }
    return views;
  };

  const refused = async (
    project: Project,
    findings: readonly Finding[],
  ): Promise<ReleaseOutcome> => ({ findings: await host.view(project, findings) });

  return {
    'project.versions': ({ id }) =>
      host.exclusive(id, async () => {
        const project = await host.open(id);
        const { changes, ...versions } = await readVersions(project);
        const view = { ...versions, notes: await notesOf(changes), service: null, releases: [] };
        const assets = await assetViews(project);
        try {
          const found = await serviceOf(project);
          if (!found) return { ...view, failure: null, assets };
          const releases = await found.provider.releases(found.repository);
          return { ...view, service: found.provider.kind, releases, failure: null, assets };
        } catch (error) {
          return { ...view, failure: host.failure(error), assets };
        }
      }),

    'project.createVersion': ({ id, name }) =>
      host.lasting(id, async (signal) => {
        const project = await host.open(id);
        const result = await host.journaled(
          'create-version',
          project.record.name,
          async () =>
            createVersion(project, await host.servers(project), {
              name,
              identities: await host.identities(project),
              signal,
            }),
          (tags) => {
            const sides = [tags.public, tags.private];
            const bad = sides.filter(({ status }) => status === 'failed' || status === 'blocked');
            const [first] = bad;
            return {
              outcome: bad.length === 0 ? 'ok' : tags.public === first ? 'failed' : 'partial',
              private: tags.private.status,
              public: tags.public.status,
              failure: first ? host.outcome(first).failure : null,
            };
          },
        );
        return {
          private: host.outcome(result.private),
          public: host.outcome(result.public),
          findings: await host.view(project, result.public.findings ?? []),
        };
      }),

    'project.chooseAssets': async ({ id }) => {
      const files = await host.desktop.chooseFiles((await host.record(id)).root);
      return host.exclusive(id, async () => {
        const project = await host.open(id);
        const known = chosen.get(id) ?? [];
        const fresh = files
          .map((file) => ({ id: randomUUID(), file, name: path.basename(file) }))
          // Two files of the same name cannot be attached to one version.
          .filter(({ name }) => !known.some((asset) => asset.name === name));
        for (const asset of fresh) await inspect(project, asset);
        chosen.set(id, [...known, ...fresh]);
        return assetViews(project);
      });
    },
    'project.dropAsset': ({ id, asset }) =>
      host.exclusive(id, async () => {
        const left = (chosen.get(id) ?? []).filter((item) => item.id !== asset);
        chosen.set(id, left);
        return assetViews(await host.open(id));
      }),

    'project.draftRelease': ({ id, tag, title, notes, vouched }) =>
      host.lasting(id, async (signal) => {
        const project = await host.open(id);
        const { provider, repository } = await service(project);
        const version = parseVersion(tag);
        if (!version || !(await isTagOnline(project, await host.servers(project), tag, signal)))
          throw new DoublePushError('release-unsent', 'This version is not online yet.');
        const guard = await project.guard(signal);
        const findings = [...guard.checkReleaseNotes(`${title}\n${notes}`).blocking];
        const files: { name: string; content: Buffer }[] = [];
        for (const asset of chosen.get(id) ?? []) {
          const { content, check } = await inspect(project, asset, signal);
          findings.push(...check.blocking);
          if (check.opaque && !vouched.includes(asset.id))
            throw new DoublePushError('check-failed', `${asset.name} could not be read.`);
          files.push({ name: asset.name, content });
        }
        // Even a draft is on the server: everything is checked before the first byte leaves.
        if (findings.length > 0) return refused(project, findings);
        return host.journaled('draft-release', project.record.name, async () => {
          if ((await provider.releases(repository)).some((release) => release.tag === tag))
            throw new DoublePushError('release-exists', 'This version already has a page.');
          const draft = await provider.draftRelease(repository, {
            tag,
            name: title,
            notes,
            prerelease: version.prerelease !== '',
          });
          for (const file of files)
            await provider.attach(repository, draft.id, { ...file, signal });
          chosen.delete(id);
          const assets = files.map(({ name, content }) => ({ name, size: content.length }));
          return { release: { ...draft, assets } };
        });
      }),

    'project.publishRelease': ({ id, release, title, notes }) =>
      host.lasting(id, async (signal) => {
        const project = await host.open(id);
        const { provider, repository } = await service(project);
        const draft = (await provider.releases(repository)).find((item) => item.id === release);
        if (!draft?.draft) throw new DoublePushError('invalid-input', 'This is not a draft.');
        // Otherwise the server would make the tag itself, wherever it likes.
        if (!(await isTagOnline(project, await host.servers(project), draft.tag, signal)))
          throw new DoublePushError('release-unsent', 'This version is not online yet.');
        const guard = await project.guard(signal);
        const { blocking } = guard.checkReleaseNotes(`${title}\n${notes}`);
        if (blocking.length > 0) return refused(project, blocking);
        return host.journaled('publish-release', project.record.name, async () => ({
          release: await provider.publishRelease(repository, release, { name: title, notes }),
        }));
      }),

    'project.releasePage': ({ id, release }) =>
      host.exclusive(id, async () => {
        const project = await host.open(id);
        const { provider, repository } = await service(project);
        const found = (await provider.releases(repository)).find((item) => item.id === release);
        if (!found) throw new DoublePushError('invalid-input', 'Unknown version.');
        const [page, own] = [
          new URL(found.url),
          await publicPushUrl(project.repo, project.record.publicRemote ?? ''),
        ];
        // The server answers with an address: it must be one of its own.
        if (page.origin !== new URL(own).origin)
          throw new DoublePushError('wrong-destination', 'This page is on another site.');
        await host.desktop.openLink(page.href);
        return null;
      }),
  };
}

function neededService(found: { provider: Provider; repository: RepositoryRef } | undefined): {
  provider: Provider;
  repository: RepositoryRef;
} {
  if (!found)
    throw new DoublePushError('invalid-input', 'The public side has no account on a service.');
  return found;
}
