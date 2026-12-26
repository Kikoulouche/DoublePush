import { useState, type ReactNode } from 'react';
import type {
  AssetView,
  ProjectDetails,
  Release,
  ReleaseOutcome,
  TagOutcome,
  VersionsView,
} from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import {
  Banner,
  Button,
  Choice,
  Choices,
  Dialog,
  FailureBanner,
  Field,
  Icon,
  Loading,
  LongList,
  Section,
} from '../ui';
import { exactly, size, when } from '../ui/format';
import { FindingList } from './findings';

export function VersionsTab({ project }: { project: ProjectDetails }): ReactNode {
  const { id } = project;
  const { data, failure, loading, reload, replace } = useLoad(() =>
    call('project.versions', { id }),
  );
  if (!data) return failure ? <FailureBanner failure={failure} /> : <Loading />;
  const [last] = data.tags;
  const isBare = last && !data.releases.some(({ tag }) => tag === last.name);
  const drafts = data.releases.filter(({ draft }) => draft);
  return (
    <div className="space-y-8" aria-busy={loading}>
      <FailureBanner failure={failure ?? data.failure} />
      <NewVersion project={project} view={data} onDone={reload} />
      {data.service !== null && isBare && (
        <DraftForm
          key={last.name}
          id={id}
          tag={last.name}
          view={data}
          onAssets={(assets) => {
            replace({ ...data, assets });
          }}
          onDone={reload}
        />
      )}
      {drafts.map((draft) => (
        <Publish key={draft.id} id={id} draft={draft} onDone={reload} />
      ))}
      <Existing id={id} view={data} />
    </div>
  );
}

function NewVersion({
  project,
  view,
  onDone,
}: {
  project: ProjectDetails;
  view: VersionsView;
  onDone: () => void;
}): ReactNode {
  const { t } = useApp();
  const { proposals, suggested, head, named } = view;
  const [choice, setChoice] = useState<string>();
  const [typed, setTyped] = useState('');
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<TagOutcome>();
  const { busy, failure, run } = useAction();
  const isTyped = choice === '';
  const name = isTyped ? typed.trim() : (choice ?? suggested);
  const isReady = head !== null && ['up-to-date', 'behind'].includes(project.public?.state ?? '');
  const bad = result && [result.public, result.private].some(({ failure: found }) => found);
  return (
    <Section title={t('versions.new')}>
      <p className="max-w-[65ch] text-soft">{t('versions.new.help')}</p>
      {result && (
        <Banner
          tone={bad || result.findings.length > 0 ? 'danger' : 'info'}
          title={t(
            result.findings.length > 0
              ? 'versions.blocked'
              : bad
                ? 'versions.partial'
                : 'versions.done',
          )}
        >
          <FindingList findings={result.findings.map(({ finding }) => finding)} />
          {(['public', 'private'] as const).map((side) => {
            const { failure: found } = result[side];
            return (
              found && (
                <p key={side}>
                  {t(`side.${side}`)} : {t(`error.${found.code}.what`)}{' '}
                  {t(`error.${found.code}.do`)}
                </p>
              )
            );
          })}
        </Banner>
      )}
      {named !== null && !bad ? (
        <p>{t('versions.named', { name: named })}</p>
      ) : !isReady && !bad ? (
        <p>{t('versions.unsent')}</p>
      ) : (
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            setAsking(true);
          }}
        >
          <Choices legend={t('versions.number')}>
            {proposals.map((proposal) => (
              <Choice
                key={proposal.name}
                type="radio"
                name="version"
                checked={!isTyped && name === proposal.name}
                onChange={() => {
                  setChoice(proposal.name);
                }}
                label={proposal.name}
                help={t(`versions.step.${proposal.step}`)}
              />
            ))}
            <Choice
              type="radio"
              name="version"
              checked={isTyped}
              onChange={() => {
                setChoice('');
              }}
              label={t('versions.other')}
            />
          </Choices>
          {isTyped && (
            <Field label={t('versions.typed')} help={t('versions.typed.help')}>
              {(props) => (
                <input
                  {...props}
                  className={`${props.className} max-w-xs font-mono`}
                  required
                  maxLength={60}
                  pattern="v?\d+\.\d+\.\d+(-[0-9A-Za-z.\-]+)?"
                  value={typed}
                  onChange={(event) => {
                    setTyped(event.target.value);
                  }}
                />
              )}
            </Field>
          )}
          <FailureBanner failure={failure} />
          <Button look="main" type="submit" busy={busy}>
            {t('versions.create')}
          </Button>
        </form>
      )}
      {asking && (
        <Dialog
          title={t('versions.create.title', { name })}
          confirm={t('versions.create')}
          busy={busy}
          onClose={() => {
            setAsking(false);
          }}
          onConfirm={() => {
            run(async () => {
              try {
                setResult(await call('project.createVersion', { id: project.id, name }));
              } finally {
                setAsking(false);
                onDone();
              }
            });
          }}
        >
          <p>{t('versions.create.text')}</p>
        </Dialog>
      )}
    </Section>
  );
}

/** What a check found in the text or in the files. Nothing left. */
function Refused({ outcome }: { outcome: ReleaseOutcome | undefined }): ReactNode {
  const { t } = useApp();
  if (!outcome || !('findings' in outcome)) return null;
  return (
    <Banner tone="danger" title={t('versions.blocked')}>
      <FindingList findings={outcome.findings.map(({ finding }) => finding)} />
    </Banner>
  );
}

function Texts({
  id,
  title,
  notes,
  onTitle,
  onNotes,
}: {
  id: string;
  title: string;
  notes: string;
  onTitle: (text: string) => void;
  onNotes: (text: string) => void;
}): ReactNode {
  const { t, settings } = useApp();
  const writing = useAction();
  return (
    <>
      <Field label={t('versions.title')}>
        {(props) => (
          <input
            {...props}
            required
            maxLength={200}
            value={title}
            onChange={(event) => {
              onTitle(event.target.value);
            }}
          />
        )}
      </Field>
      <Field label={t('versions.notes')} help={t('versions.notes.help')}>
        {(props) => (
          <textarea
            {...props}
            rows={8}
            value={notes}
            onChange={(event) => {
              onNotes(event.target.value);
            }}
          />
        )}
      </Field>
      {settings.ai.enabled && (
        <>
          <FailureBanner failure={writing.failure} />
          <Button
            busy={writing.busy}
            disabled={notes.trim() === ''}
            onClick={() => {
              writing.run(async () => {
                onNotes(await call('ai.notes', { id, notes }));
              });
            }}
          >
            {t('ai.notes')}
          </Button>
        </>
      )}
    </>
  );
}

function DraftForm({
  id,
  tag,
  view,
  onAssets,
  onDone,
}: {
  id: string;
  tag: string;
  view: VersionsView;
  onAssets: (assets: AssetView[]) => void;
  onDone: () => void;
}): ReactNode {
  const { t, language } = useApp();
  const { assets } = view;
  const [title, setTitle] = useState(tag);
  const [notes, setNotes] = useState(view.notes);
  const [vouched, setVouched] = useState<readonly string[]>([]);
  const [outcome, setOutcome] = useState<ReleaseOutcome>();
  const { busy, failure, run } = useAction();
  const choosing = useAction();
  const isWaiting = assets.some(
    ({ id: asset, opaque, findings }) =>
      findings.length > 0 || (opaque && !vouched.includes(asset)),
  );
  return (
    <Section title={t('versions.page', { name: tag })}>
      <p className="max-w-[65ch] text-soft">{t('versions.page.help')}</p>
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          run(async () => {
            setOutcome(undefined);
            const input = { id, tag, title: title.trim(), notes, vouched: [...vouched] };
            const next = await call('project.draftRelease', input);
            setOutcome(next);
            if ('release' in next) onDone();
          });
        }}
      >
        <Texts id={id} title={title} notes={notes} onTitle={setTitle} onNotes={setNotes} />
        <div className="space-y-3">
          <h3>{t('versions.files')}</h3>
          {assets.length > 0 && (
            <ul className="divide-y divide-line">
              {assets.map((asset) => (
                <li key={asset.id} className="space-y-2 py-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="min-w-0 font-mono text-[0.93rem] break-all">{asset.name}</span>
                    <span className="text-[0.93rem] text-soft">{size(asset.size, language)}</span>
                    <Button
                      className="ml-auto"
                      aria-label={`${t('versions.files.drop')} : ${asset.name}`}
                      onClick={() => {
                        choosing.run(async () => {
                          onAssets(await call('project.dropAsset', { id, asset: asset.id }));
                        });
                      }}
                    >
                      {t('versions.files.drop')}
                    </Button>
                  </div>
                  {asset.findings.length > 0 && (
                    <Banner tone="danger" title={t('versions.files.blocked')}>
                      <FindingList findings={asset.findings} />
                    </Banner>
                  )}
                  {asset.opaque && asset.findings.length === 0 && (
                    <Choice
                      type="checkbox"
                      checked={vouched.includes(asset.id)}
                      onChange={(checked) => {
                        const others = vouched.filter((item) => item !== asset.id);
                        setVouched(checked ? [...others, asset.id] : others);
                      }}
                      label={t('versions.files.vouch', { name: asset.name })}
                      help={t('versions.files.vouch.help')}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          <FailureBanner failure={choosing.failure} />
          <Button
            icon="plus"
            busy={choosing.busy}
            onClick={() => {
              choosing.run(async () => {
                onAssets(await call('project.chooseAssets', { id }));
              });
            }}
          >
            {t('versions.files.add')}
          </Button>
        </div>
        <Refused outcome={outcome} />
        <FailureBanner failure={failure} />
        <Button look="main" type="submit" busy={busy} disabled={isWaiting}>
          {t('versions.draft')}
        </Button>
      </form>
    </Section>
  );
}

function Publish({
  id,
  draft,
  onDone,
}: {
  id: string;
  draft: Release;
  onDone: () => void;
}): ReactNode {
  const { t, language, announce } = useApp();
  const [title, setTitle] = useState(draft.name);
  const [notes, setNotes] = useState(draft.notes);
  const [asking, setAsking] = useState(false);
  const [outcome, setOutcome] = useState<ReleaseOutcome>();
  const { busy, failure, run } = useAction();
  return (
    <Section title={t('versions.publish.of', { name: draft.tag })}>
      <p className="max-w-[65ch] text-soft">{t('versions.publish.help')}</p>
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          setAsking(true);
        }}
      >
        <Texts id={id} title={title} notes={notes} onTitle={setTitle} onNotes={setNotes} />
        {draft.assets.length > 0 && (
          <ul className="space-y-1">
            {draft.assets.map((asset) => (
              <li key={asset.name}>
                <span className="font-mono text-[0.93rem] break-all">{asset.name}</span>{' '}
                <span className="text-soft">{size(asset.size, language)}</span>
              </li>
            ))}
          </ul>
        )}
        <Refused outcome={outcome} />
        <FailureBanner failure={failure} />
        <div className="flex flex-wrap gap-3">
          <Button look="main" type="submit" busy={busy}>
            {t('versions.publish')}
          </Button>
          <SeePage id={id} release={draft} />
        </div>
      </form>
      {asking && (
        <Dialog
          title={t('versions.publish.title', { name: draft.tag })}
          confirm={t('versions.publish')}
          busy={busy}
          onClose={() => {
            setAsking(false);
          }}
          onConfirm={() => {
            run(async () => {
              try {
                const input = { id, release: draft.id, title: title.trim(), notes };
                const next = await call('project.publishRelease', input);
                setOutcome(next);
                if ('release' in next) {
                  announce(t('versions.published', { name: draft.tag }));
                  onDone();
                }
              } finally {
                setAsking(false);
              }
            });
          }}
        >
          <p>{t('versions.publish.text')}</p>
        </Dialog>
      )}
    </Section>
  );
}

function SeePage({ id, release }: { id: string; release: Release }): ReactNode {
  const { t } = useApp();
  const { failure, run } = useAction();
  return (
    <>
      <Button
        icon="external"
        aria-label={`${t('versions.see')} : ${release.tag}`}
        onClick={() => {
          run(async () => {
            await call('project.releasePage', { id, release: release.id });
          });
        }}
      >
        {t('versions.see')}
      </Button>
      <FailureBanner failure={failure} />
    </>
  );
}

function Existing({ id, view }: { id: string; view: VersionsView }): ReactNode {
  const { t, language } = useApp();
  return (
    <Section title={t('versions.all')}>
      {view.tags.length === 0 && <p className="text-soft">{t('versions.none')}</p>}
      <LongList items={view.tags} step={30} className="divide-y divide-line">
        {(tag) => {
          const release = view.releases.find((item) => item.tag === tag.name);
          return (
            <li key={tag.name} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-2.5">
              <span className="font-mono font-semibold break-all">{tag.name}</span>
              {release && (
                <span className="inline-flex items-center gap-1.5 text-[0.93rem]">
                  <Icon name={release.draft ? 'lock' : 'globe'} />
                  {t(release.draft ? 'versions.isDraft' : 'versions.isPublic')}
                </span>
              )}
              <time
                dateTime={tag.at}
                title={exactly(tag.at, language)}
                className="ml-auto text-[0.93rem] text-soft"
              >
                {when(tag.at, language)}
              </time>
              {release && !release.draft && <SeePage id={id} release={release} />}
            </li>
          );
        }}
      </LongList>
    </Section>
  );
}
