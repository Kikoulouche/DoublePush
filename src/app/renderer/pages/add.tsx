import { useEffect, useState, type ReactNode } from 'react';
import type { Plan } from '../../../core/projects/setup';
import type {
  AccountView,
  AnalysisView,
  Choices as SetupChoices,
  Failure,
  PublicChoice,
} from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import {
  Banner,
  Button,
  Choice,
  Dialog,
  FailureBanner,
  Field,
  Icon,
  Loading,
  PageTitle,
  Section,
} from '../ui';
import { FindingList } from './findings';
import {
  AccountField,
  AddressField,
  isPublicReady,
  PublicTarget,
  RepositoryField,
  type PublicState,
} from './targets';

/** Leaving the page cancels what is under way. */
function useSetupEnd(): void {
  useEffect(
    () => () => {
      void call('setup.cancel');
    },
    [],
  );
}

export const toChoice = (value: PublicState): PublicChoice =>
  value.kind === 'none' || value.kind === 'remote'
    ? { kind: value.kind }
    : {
        kind: 'address',
        url: value.url,
        account: value.kind === 'account' ? value.account : null,
      };

export const preferred = (
  accounts: readonly AccountView[],
  kind: AccountView['kind'],
): string | null => (accounts.find((account) => account.kind === kind) ?? accounts[0])?.id ?? null;

function firstPublic(
  analysis: AnalysisView,
  accounts: readonly AccountView[],
  optional: boolean,
): PublicState {
  const account = preferred(accounts, 'github');
  // Another service than GitHub is probably the private one: the user has to choose it.
  const known = accounts.some(({ kind }) => kind === 'github');
  const kind = analysis.publicRemote ? 'remote' : known || !optional ? 'account' : 'none';
  return { kind, account, url: '', insecure: false };
}

/** The user must know what the next public version would undo. */
function DivergedDialog({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  onConfirm: () => void;
}): ReactNode {
  const { t } = useApp();
  return (
    <Dialog
      title={t('add.diverged.title')}
      confirm={t('add.diverged.confirm')}
      look="danger"
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <p>{t('add.diverged.text')}</p>
    </Dialog>
  );
}

const isDiverged = ({ code }: Failure): boolean => code === 'public-diverged';

// --- What the analysis found --------------------------------------------------------------------

function Situation({
  analysis,
  busy,
  onAnalysis,
}: {
  analysis: AnalysisView;
  busy: boolean;
  onAnalysis: (load: () => Promise<AnalysisView>) => void;
}): ReactNode {
  const { t } = useApp();
  const { situation, obstacles, warnings, privateFindings, exposedFindings, remotes } = analysis;
  const accept = ({ fingerprint }: { fingerprint: string }): void => {
    onAnalysis(() => call('setup.accept', { fingerprint }));
  };
  return (
    <div className="space-y-5">
      <p className="font-mono text-[0.93rem] break-all">{analysis.root}</p>
      {obstacles.length > 0 ? (
        <Banner tone="danger" title={t('add.obstacles')}>
          {obstacles.map((obstacle) => (
            <p key={obstacle}>{t(`obstacle.${obstacle}`)}</p>
          ))}
        </Banner>
      ) : (
        <Banner
          tone={situation === 'mixed' ? 'info' : 'success'}
          title={t(`situation.${situation}.title`)}
        >
          <p className="max-w-[70ch]">{t(`situation.${situation}.text`)}</p>
        </Banner>
      )}
      {exposedFindings.length > 0 && (
        <Banner tone="danger" title={t('exposed.title')}>
          <p>{t('add.exposed.text')}</p>
          <FindingList findings={exposedFindings} onAccept={accept} />
        </Banner>
      )}
      {privateFindings.length > 0 && (
        <details>
          <summary className="w-fit font-semibold">
            {t('add.found', { count: privateFindings.length })}
          </summary>
          <div className="mt-3">
            <FindingList findings={privateFindings} onAccept={accept} />
          </div>
        </details>
      )}
      {warnings.length > 0 && (
        <ul className="space-y-2">
          {warnings.map((warning) => (
            <li key={warning} className="flex gap-2">
              <Icon name="info" className="mt-[0.25em] text-soft" />
              <span>{t(`warning.${warning}`)}</span>
            </li>
          ))}
        </ul>
      )}
      {remotes.length > 0 && (
        <Field label={t('add.public.which')}>
          {(props) => (
            <select
              {...props}
              disabled={busy}
              value={analysis.publicRemote?.name ?? ''}
              onChange={(event) => {
                const publicRemote = event.target.value === '' ? null : event.target.value;
                onAnalysis(() => call('setup.analyze', { publicRemote }));
              }}
            >
              {remotes.map((remote) => (
                <option key={remote.name} value={remote.name}>
                  {remote.name}, {remote.url}
                </option>
              ))}
              <option value="">{t('add.public.which.none')}</option>
            </select>
          )}
        </Field>
      )}
    </div>
  );
}

// --- Adding a project ---------------------------------------------------------------------------

export function AddProject(): ReactNode {
  const { t } = useApp();
  const [analysis, setAnalysis] = useState<AnalysisView>();
  const accounts = useLoad(() => call('accounts.list'));
  const looking = useAction();
  useSetupEnd();

  const load = (operation: () => Promise<AnalysisView | null>): void => {
    looking.run(async () => {
      const found = await operation();
      if (found) setAnalysis(found);
    });
  };
  const choose = (): void => {
    load(() => call('setup.choose'));
  };

  return (
    <div className="max-w-3xl space-y-7">
      <PageTitle>{t('add.title')}</PageTitle>
      {!analysis && <p className="max-w-[65ch]">{t('add.choose.text')}</p>}
      <Button
        look={analysis ? 'plain' : 'main'}
        icon="folder"
        disabled={looking.busy}
        onClick={choose}
      >
        {t(analysis ? 'add.chooseOther' : 'add.choose')}
      </Button>
      <FailureBanner failure={looking.failure} />
      {looking.busy && <Loading text={t('add.analyzing')} />}
      {analysis && !looking.busy && (
        <>
          <Section title={t('add.situation')}>
            <Situation analysis={analysis} busy={looking.busy} onAnalysis={load} />
          </Section>
          {analysis.obstacles.length === 0 && accounts.data && (
            <Destinations
              // Another folder, or another public repository, starts the choices again.
              key={`${analysis.root}\n${analysis.publicRemote?.name ?? ''}`}
              analysis={analysis}
              accounts={accounts.data}
              onConnected={accounts.reload}
            />
          )}
        </>
      )}
    </div>
  );
}

function Destinations({
  analysis,
  accounts,
  onConnected,
}: {
  analysis: AnalysisView;
  accounts: readonly AccountView[];
  onConnected: () => void;
}): ReactNode {
  const { t, go } = useApp();
  const [name, setName] = useState(analysis.name);
  const [privateAccount, setPrivateAccount] = useState(preferred(accounts, 'forgejo'));
  const [privateUrl, setPrivateUrl] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [insecure, setInsecure] = useState(false);
  const [publicSide, setPublicSide] = useState(() => firstPublic(analysis, accounts, true));
  const [writeIgnore, setWriteIgnore] = useState(true);
  const [ignore, setIgnore] = useState(analysis.gitignore?.text ?? '');
  const [exclusions, setExclusions] = useState(analysis.defaultExclusions.join('\n'));
  const [plan, setPlan] = useState<Plan>();
  const [diverged, setDiverged] = useState(false);
  const planning = useAction();
  const adding = useAction();

  const choices = (confirmDiverged = false): SetupChoices => ({
    name: name.trim(),
    private: { url: privateUrl, account: privateAccount, confirmed },
    public: toChoice(publicSide),
    allowInsecure: insecure || publicSide.insecure,
    confirmDiverged,
    gitignore: analysis.gitignore && writeIgnore ? ignore : null,
    exclusions: exclusions
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== ''),
  });
  const ready =
    name.trim() !== '' &&
    privateUrl !== '' &&
    (privateAccount !== null || confirmed) &&
    isPublicReady(publicSide);

  const add = (confirmDiverged: boolean): void => {
    setDiverged(false);
    adding.run(
      async () => {
        const { id } = await call('setup.add', choices(confirmDiverged));
        go({ page: 'project', id, name: name.trim(), tab: 'changes' });
      },
      (failure) => {
        if (!isDiverged(failure)) return false;
        setDiverged(true);
        return true;
      },
    );
  };

  if (plan)
    return (
      <Section title={t('add.summary')}>
        <h3>{t('add.willDo')}</h3>
        <ol className="list-decimal space-y-1.5 pl-6 marker:text-soft">
          {plan.steps.map((step) => (
            <li key={step}>{t(`plan.${step}`)}</li>
          ))}
        </ol>
        {plan.notices.map((notice) => (
          <Banner key={notice}>
            <p>{t(`notice.${notice}`)}</p>
          </Banner>
        ))}
        <p className="max-w-[65ch] text-soft">{t('add.safe')}</p>
        <FailureBanner failure={adding.failure} />
        {adding.busy && <p role="status">{t('add.working')}</p>}
        <div className="flex flex-wrap gap-3">
          <Button
            look="main"
            busy={adding.busy}
            onClick={() => {
              add(false);
            }}
          >
            {t('add.confirm')}
          </Button>
          <Button
            onClick={() => {
              if (adding.busy) void call('setup.cancel');
              else setPlan(undefined);
            }}
          >
            {t(adding.busy ? 'common.cancel' : 'common.back')}
          </Button>
        </div>
        {diverged && (
          <DivergedDialog
            onClose={() => {
              setDiverged(false);
            }}
            onConfirm={() => {
              add(true);
            }}
          />
        )}
      </Section>
    );

  return (
    // Not a form: connecting an account, inside, is one.
    <div className="space-y-7">
      <Section title={t('add.destinations')}>
        <Field label={t('add.name')}>
          {(props) => (
            <input
              {...props}
              required
              maxLength={100}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          )}
        </Field>

        <div className="space-y-4 rounded-[12px] border border-line p-5">
          <h3 className="flex items-center gap-2">
            <Icon name="lock" className="text-private" />
            {t('add.private')}
          </h3>
          <AccountField
            accounts={accounts}
            value={privateAccount}
            onChange={(account) => {
              setPrivateAccount(account);
              setPrivateUrl('');
            }}
            onConnected={onConnected}
            first="forgejo"
            other
          />
          {privateAccount !== null ? (
            <RepositoryField
              key={privateAccount}
              account={privateAccount}
              side="private"
              suggested={analysis.name}
              value={privateUrl}
              onChange={setPrivateUrl}
            />
          ) : (
            <>
              <AddressField
                value={privateUrl}
                onChange={setPrivateUrl}
                insecure={insecure}
                onInsecure={setInsecure}
              />
              <Choice
                type="checkbox"
                checked={confirmed}
                onChange={setConfirmed}
                label={t('add.confirmPrivate')}
                help={t('add.confirmPrivate.help')}
              />
            </>
          )}
        </div>

        <div className="rounded-[12px] border border-line p-5">
          <PublicTarget
            accounts={accounts}
            onConnected={onConnected}
            remote={analysis.publicRemote?.url}
            suggested={analysis.name}
            value={publicSide}
            onChange={setPublicSide}
            optional
          />
        </div>

        {analysis.gitignore && (
          <div className="space-y-3">
            <Choice
              type="checkbox"
              checked={writeIgnore}
              onChange={setWriteIgnore}
              label={t('add.gitignore.use')}
              help={t('add.gitignore.help')}
            />
            {writeIgnore && (
              <Field label={t('add.gitignore')}>
                {(props) => (
                  <textarea
                    {...props}
                    className={`${props.className} font-mono text-[0.9rem]`}
                    rows={8}
                    spellCheck={false}
                    value={ignore}
                    onChange={(event) => {
                      setIgnore(event.target.value);
                    }}
                  />
                )}
              </Field>
            )}
          </div>
        )}
        <details>
          <summary className="w-fit text-soft">{t('add.advanced')}</summary>
          <div className="mt-3">
            <Field label={t('ps.exclusions')} help={t('ps.exclusions.help')}>
              {(props) => (
                <textarea
                  {...props}
                  className={`${props.className} font-mono text-[0.9rem]`}
                  rows={8}
                  spellCheck={false}
                  value={exclusions}
                  onChange={(event) => {
                    setExclusions(event.target.value);
                  }}
                />
              )}
            </Field>
          </div>
        </details>
      </Section>
      <FailureBanner failure={planning.failure} />
      <Button
        look="main"
        busy={planning.busy}
        disabled={!ready}
        onClick={() => {
          planning.run(async () => {
            setPlan(await call('setup.plan', choices()));
          });
        }}
      >
        {t('common.next')}
      </Button>
    </div>
  );
}

// --- Adding a public side later -----------------------------------------------------------------

export function ConnectPublic({ id, name }: { id: string; name: string }): ReactNode {
  const { t } = useApp();
  const analysis = useLoad(() => call('project.analyze', { id }));
  const accounts = useLoad(() => call('accounts.list'));
  useSetupEnd();
  return (
    <div className="max-w-3xl space-y-7">
      <PageTitle>{t('add.connect.title', { name })}</PageTitle>
      <FailureBanner failure={analysis.failure ?? accounts.failure} />
      {analysis.loading && <Loading text={t('add.analyzing')} />}
      {analysis.data && accounts.data && !analysis.loading && (
        <ConnectForm
          id={id}
          name={name}
          analysis={analysis.data}
          accounts={accounts.data}
          onAnalysis={analysis.replace}
          onConnected={accounts.reload}
        />
      )}
    </div>
  );
}

function ConnectForm({
  id,
  name,
  analysis,
  accounts,
  onAnalysis,
  onConnected,
}: {
  id: string;
  name: string;
  analysis: AnalysisView;
  accounts: readonly AccountView[];
  onAnalysis: (analysis: AnalysisView) => void;
  onConnected: () => void;
}): ReactNode {
  const { t, go } = useApp();
  const [target, setTarget] = useState(() => firstPublic(analysis, accounts, false));
  const [diverged, setDiverged] = useState(false);
  const looking = useAction();
  const connecting = useAction();
  const back = (): void => {
    go({ page: 'project', id, name, tab: 'settings' });
  };
  const connect = (confirmDiverged: boolean): void => {
    setDiverged(false);
    connecting.run(
      async () => {
        await call('project.connect', { id, public: toChoice(target), confirmDiverged });
        go({ page: 'project', id, name, tab: 'changes' });
      },
      (failure) => {
        if (!isDiverged(failure)) return false;
        setDiverged(true);
        return true;
      },
    );
  };
  return (
    <div className="space-y-7">
      <Situation
        analysis={analysis}
        busy={looking.busy}
        onAnalysis={(load) => {
          looking.run(async () => {
            onAnalysis(await load());
          });
        }}
      />
      <FailureBanner failure={looking.failure} />
      {analysis.obstacles.length === 0 && (
        <PublicTarget
          accounts={accounts}
          onConnected={onConnected}
          remote={analysis.publicRemote?.url}
          suggested={name}
          value={target}
          onChange={setTarget}
          optional={false}
        />
      )}
      <FailureBanner failure={connecting.failure} />
      <div className="flex flex-wrap gap-3">
        {analysis.obstacles.length === 0 && (
          <Button
            look="main"
            busy={connecting.busy}
            disabled={!isPublicReady(target)}
            onClick={() => {
              connect(false);
            }}
          >
            {t('ps.connect.confirm')}
          </Button>
        )}
        <Button onClick={back}>{t('common.cancel')}</Button>
      </div>
      {diverged && (
        <DivergedDialog
          onClose={() => {
            setDiverged(false);
          }}
          onConfirm={() => {
            connect(true);
          }}
        />
      )}
    </div>
  );
}
