import { useEffect, useState, type ReactNode } from 'react';
import type { AccountView, RecoveryView } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import {
  Banner,
  Branch,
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
import { preferred, toChoice } from './add';
import { Impossible } from './receive';
import {
  AccountField,
  AddressField,
  isPublicReady,
  PublicTarget,
  RepositoryField,
  type PublicState,
} from './targets';

/** Brings a project from its private repository to a computer that does not have it. */
export function RecoverProject(): ReactNode {
  const { t } = useApp();
  const accounts = useLoad(() => call('accounts.list'));
  // Leaving the page drops what was downloaded and not used.
  useEffect(
    () => () => {
      void call('recover.cancel');
    },
    [],
  );
  return (
    <div className="max-w-3xl space-y-7">
      <PageTitle>{t('recover.title')}</PageTitle>
      <p className="max-w-[65ch]">{t('recover.text')}</p>
      <FailureBanner failure={accounts.failure} />
      {accounts.data ? (
        <Source accounts={accounts.data} onConnected={accounts.reload} />
      ) : (
        !accounts.failure && <Loading />
      )}
    </div>
  );
}

function Source({
  accounts,
  onConnected,
}: {
  accounts: readonly AccountView[];
  onConnected: () => void;
}): ReactNode {
  const { t } = useApp();
  const [account, setAccount] = useState(preferred(accounts, 'forgejo'));
  const [url, setUrl] = useState('');
  const [insecure, setInsecure] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [recovery, setRecovery] = useState<RecoveryView>();
  const downloading = useAction();

  if (recovery)
    return (
      <Destination
        recovery={recovery}
        accounts={accounts}
        onConnected={onConnected}
        confirmed={account === null && confirmed}
        onBack={() => {
          setRecovery(undefined);
          void call('recover.cancel');
        }}
      />
    );
  return (
    <div className="space-y-5">
      <div className="space-y-4 rounded-[12px] border border-line p-5">
        <h2 className="flex items-center gap-2">
          <Icon name="lock" className="text-private" />
          {t('recover.from')}
        </h2>
        <AccountField
          accounts={accounts}
          value={account}
          onChange={(chosen) => {
            setAccount(chosen);
            setUrl('');
          }}
          onConnected={onConnected}
          first="forgejo"
          other
        />
        {account !== null ? (
          <RepositoryField
            key={account}
            account={account}
            side="private"
            value={url}
            onChange={setUrl}
          />
        ) : (
          <>
            <AddressField
              value={url}
              onChange={setUrl}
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
      <FailureBanner failure={downloading.failure} />
      {downloading.busy ? (
        <>
          <Loading text={t('recover.downloading')} />
          <Button
            onClick={() => {
              void call('recover.cancel');
            }}
          >
            {t('common.cancel')}
          </Button>
        </>
      ) : (
        <Button
          look="main"
          icon="down"
          disabled={url === '' || (account === null && !confirmed)}
          onClick={() => {
            downloading.run(async () => {
              setRecovery(
                await call('recover.download', { url, account, allowInsecure: insecure }),
              );
            });
          }}
        >
          {t('recover.download')}
        </Button>
      )}
    </div>
  );
}

const folderName = (name: string): string =>
  name.replace(/[<>:"/\\|?*\p{Cc}]+/gu, '-').replace(/^[. ]+|[. ]+$/g, '');

function Destination({
  recovery,
  accounts,
  onConnected,
  confirmed,
  onBack,
}: {
  recovery: RecoveryView;
  accounts: readonly AccountView[];
  onConnected: () => void;
  confirmed: boolean;
  onBack: () => void;
}): ReactNode {
  const { t, go } = useApp();
  const [name, setName] = useState(recovery.name);
  const [folder, setFolder] = useState(folderName(recovery.name));
  const [parent, setParent] = useState<string | null>(null);
  const [target, setTarget] = useState<PublicState>({
    kind: recovery.publicUrl === null ? 'none' : 'remote',
    url: '',
    account: preferred(accounts, 'github'),
    insecure: false,
  });
  const [diverged, setDiverged] = useState(false);
  const choosing = useAction();
  const placing = useAction();

  const place = (confirmDiverged: boolean): void => {
    setDiverged(false);
    placing.run(
      async () => {
        const choice = { name: name.trim(), folder: folder.trim(), public: toChoice(target) };
        const { id } = await call('recover.place', { ...choice, confirmed, confirmDiverged });
        go({ page: 'project', id, name: name.trim(), tab: 'changes', recovered: true });
      },
      ({ code }) => {
        if (code !== 'public-diverged') return false;
        setDiverged(true);
        return true;
      },
    );
  };

  return (
    <div className="space-y-7">
      <Section title={t('recover.found')}>
        <p className="flex flex-wrap items-center gap-3">
          <Icon name="check" className="text-success" />
          {t('recover.files', { count: recovery.files })}
          <Branch name={recovery.branch} />
        </p>
        {recovery.invalidProjectFile && (
          <Banner>
            <p>{t('recover.invalidFile')}</p>
          </Banner>
        )}
        {recovery.impossible.length > 0 && <Impossible files={recovery.impossible} />}
      </Section>
      <Section title={t('recover.where')}>
        <Field label={t('add.name')}>
          {(props) => (
            <input
              {...props}
              maxLength={100}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          )}
        </Field>
        <div className="space-y-2">
          <Button
            icon="folder"
            busy={choosing.busy}
            onClick={() => {
              choosing.run(async () => {
                setParent(await call('recover.choose'));
              });
            }}
          >
            {t(parent === null ? 'recover.choose' : 'recover.chooseOther')}
          </Button>
          <p className="text-[0.93rem] text-soft">{t('recover.choose.help')}</p>
        </div>
        {parent !== null && (
          <Field label={t('recover.folder')} help={t('recover.folder.help', { parent })}>
            {(props) => (
              <input
                {...props}
                className={`${props.className} font-mono text-[0.93rem]`}
                spellCheck={false}
                maxLength={200}
                value={folder}
                onChange={(event) => {
                  setFolder(event.target.value);
                }}
              />
            )}
          </Field>
        )}
        <FailureBanner failure={choosing.failure} />
      </Section>
      <Section title={t('recover.public')}>
        {recovery.publicUrl !== null && (
          <p className="max-w-[65ch] text-soft">{t('recover.public.suggested')}</p>
        )}
        <PublicTarget
          accounts={accounts}
          onConnected={onConnected}
          remote={recovery.publicUrl ?? undefined}
          value={target}
          onChange={setTarget}
          optional
        />
      </Section>
      <p className="max-w-[65ch] text-soft">{t('recover.safe')}</p>
      <FailureBanner failure={placing.failure} />
      {placing.busy && <p role="status">{t('recover.working')}</p>}
      <div className="flex flex-wrap gap-3">
        <Button
          look="main"
          busy={placing.busy}
          disabled={
            parent === null || folder.trim() === '' || name.trim() === '' || !isPublicReady(target)
          }
          onClick={() => {
            place(false);
          }}
        >
          {t('recover.confirm')}
        </Button>
        <Button disabled={placing.busy} onClick={onBack}>
          {t('common.back')}
        </Button>
      </div>
      {diverged && (
        <Dialog
          title={t('recover.diverged.title')}
          confirm={t('add.diverged.confirm')}
          look="danger"
          onClose={() => {
            setDiverged(false);
          }}
          onConfirm={() => {
            place(true);
          }}
        >
          <p>{t('recover.diverged.text')}</p>
        </Dialog>
      )}
    </div>
  );
}
