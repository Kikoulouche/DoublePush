import { useState, type ReactNode } from 'react';
import type { AccountView, RepositoryView } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import { Button, Choice, Choices, FailureBanner, Field, Loading } from '../ui';
import { isInsecure } from '../ui/format';
import { AccountForm } from './accounts';

export interface Target {
  url: string;
  /** null: the user's own Git settings. */
  account: string | null;
}

/** An address typed by hand. */
export function AddressField({
  value,
  onChange,
  insecure,
  onInsecure,
}: {
  value: string;
  onChange: (url: string) => void;
  insecure: boolean;
  onInsecure: (agreed: boolean) => void;
}): ReactNode {
  const { t } = useApp();
  return (
    <>
      <Field label={t('add.address')} help={t('add.address.help')}>
        {(props) => (
          <input
            {...props}
            className={`${props.className} font-mono text-[0.93rem]`}
            spellCheck={false}
            maxLength={500}
            value={value}
            onChange={(event) => {
              onChange(event.target.value.trim());
            }}
          />
        )}
      </Field>
      {isInsecure(value) && (
        <Choice
          type="checkbox"
          checked={insecure}
          onChange={onInsecure}
          label={t('add.insecure')}
          help={t('add.insecure.help')}
        />
      )}
    </>
  );
}

/** Chooses among the accounts, or connects a new one. */
export function AccountField({
  accounts,
  value,
  onChange,
  onConnected,
  first,
  other,
}: {
  accounts: readonly AccountView[];
  value: string | null;
  onChange: (account: string | null) => void;
  onConnected: () => void;
  first: AccountView['kind'];
  /** Offers to type an address instead. */
  other: boolean;
}): ReactNode {
  const { t } = useApp();
  const [connecting, setConnecting] = useState(false);
  if (connecting)
    return (
      <div className="rounded-[10px] border border-line bg-surface p-5">
        <AccountForm
          first={first}
          onDone={(account) => {
            setConnecting(false);
            onConnected();
            onChange(account.id);
          }}
          onCancel={() => {
            setConnecting(false);
          }}
        />
      </div>
    );
  return (
    <div className="space-y-3">
      {accounts.length === 0 && <p className="text-soft">{t('add.noAccount')}</p>}
      {(accounts.length > 0 || other) && (
        <Field label={t('add.account')}>
          {(props) => (
            <select
              {...props}
              value={value ?? ''}
              onChange={(event) => {
                onChange(event.target.value === '' ? null : event.target.value);
              }}
            >
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.login}, {account.url}
                </option>
              ))}
              {other && <option value="">{t('add.account.other')}</option>}
            </select>
          )}
        </Field>
      )}
      <Button
        look="quiet"
        icon="plus"
        onClick={() => {
          setConnecting(true);
        }}
      >
        {t('add.connectAccount')}
      </Button>
    </div>
  );
}

/** Chooses a repository of an account, or creates one. */
export function RepositoryField({
  account,
  side,
  suggested,
  value,
  onChange,
}: {
  account: string;
  side: 'private' | 'public';
  /** Name of a repository to create. undefined: it must exist already. */
  suggested?: string;
  value: string;
  onChange: (url: string) => void;
}): ReactNode {
  const { t, announce } = useApp();
  const { data, failure, reload, replace } = useLoad(() =>
    call('accounts.repositories', { id: account }),
  );
  const [name, setName] = useState(
    (suggested ?? '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, ''),
  );
  const [startPublic, setStartPublic] = useState(false);
  const creating = useAction();

  if (failure)
    return (
      <FailureBanner
        failure={failure}
        actions={<Button onClick={reload}>{t('common.tryAgain')}</Button>}
      />
    );
  if (!data) return <Loading />;
  // Whatever is not known to be private is not offered for the complete project.
  const offered = data.filter((item) => side === 'public' || item.visibility === 'private');
  const label = (item: RepositoryView): string => {
    const notes = [
      side === 'public' ? t(item.visibility === 'public' ? 'common.public' : 'common.private') : '',
      item.empty ? t('add.repository.empty') : '',
    ].filter((note) => note !== '');
    return `${item.owner}/${item.name}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`;
  };

  const create = (): void => {
    creating.run(async () => {
      const wanted = {
        id: account,
        name: name.trim(),
        private: side === 'private' || !startPublic,
      };
      const created = await call('accounts.createRepository', wanted);
      replace([created, ...data]);
      onChange(created.url);
      announce(t('add.created', { name: created.name }));
    });
  };

  return (
    <div className="space-y-4">
      {offered.length > 0 ? (
        <Field
          label={t('add.repository')}
          help={side === 'private' ? t('add.repository.onlyPrivate') : undefined}
        >
          {(props) => (
            <select
              {...props}
              value={value}
              onChange={(event) => {
                onChange(event.target.value);
              }}
            >
              <option value="">{t('add.repository.choose')}</option>
              {offered.map((item) => (
                <option key={item.url} value={item.url}>
                  {label(item)}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : (
        <p className="text-soft">
          {t(
            suggested === undefined
              ? 'recover.nothing'
              : side === 'private'
                ? 'add.repository.nonePrivate'
                : 'add.repository.none',
          )}
        </p>
      )}
      {suggested !== undefined && (
        <details open={offered.length === 0}>
          <summary className="w-fit font-semibold">{t('add.create')}</summary>
          <div className="mt-3 space-y-4 rounded-[10px] border border-line bg-surface p-4">
            <Field
              label={t('add.create.name')}
              help={side === 'private' ? t('add.create.private') : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  maxLength={100}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && name.trim() !== '') create();
                  }}
                />
              )}
            </Field>
            {side === 'public' && (
              <Choices legend={t('add.create.visibility')}>
                {[false, true].map((open) => (
                  <Choice
                    key={String(open)}
                    type="radio"
                    name="visibility"
                    checked={startPublic === open}
                    onChange={() => {
                      setStartPublic(open);
                    }}
                    label={t(open ? 'add.create.startPublic' : 'add.create.startPrivate')}
                    help={t(open ? 'add.create.startPublic.help' : 'add.create.startPrivate.help')}
                  />
                ))}
              </Choices>
            )}
            <FailureBanner failure={creating.failure} />
            <Button busy={creating.busy} disabled={name.trim() === ''} onClick={create}>
              {t('add.create.button')}
            </Button>
          </div>
        </details>
      )}
    </div>
  );
}

export type PublicKind = 'remote' | 'account' | 'address' | 'none';

export interface PublicState extends Target {
  kind: PublicKind;
  insecure: boolean;
}

/** Where the clean version goes. */
export function PublicTarget({
  accounts,
  onConnected,
  remote,
  suggested,
  value,
  onChange,
  optional,
}: {
  accounts: readonly AccountView[];
  onConnected: () => void;
  /** The address of the public remote found in .git. */
  remote: string | undefined;
  /** Name of a repository to create. undefined: it must exist already. */
  suggested?: string;
  value: PublicState;
  onChange: (value: PublicState) => void;
  /** The project may do without a public side. */
  optional: boolean;
}): ReactNode {
  const { t } = useApp();
  const kinds: { kind: PublicKind; label: string; help?: string }[] = [
    ...(remote === undefined
      ? []
      : [{ kind: 'remote', label: t('add.public.remote', { url: remote }) } as const]),
    { kind: 'account', label: t('add.public.other') },
    { kind: 'address', label: t('add.public.address') },
    ...(optional
      ? [
          {
            kind: 'none',
            label: t('add.public.none'),
            help: t('add.public.none.help'),
          } as const,
        ]
      : []),
  ];
  return (
    <div className="space-y-5">
      <Choices legend={t('add.public')}>
        {kinds.map(({ kind, label, help }) => (
          <Choice
            key={kind}
            type="radio"
            name="public"
            checked={value.kind === kind}
            onChange={() => {
              onChange({ ...value, kind, url: '' });
            }}
            label={label}
            help={help}
          />
        ))}
      </Choices>
      {value.kind === 'remote' && remote !== undefined && isInsecure(remote) && (
        <Choice
          type="checkbox"
          checked={value.insecure}
          onChange={(insecure) => {
            onChange({ ...value, insecure });
          }}
          label={t('add.insecure')}
          help={t('add.insecure.help')}
        />
      )}
      {value.kind === 'account' && (
        <>
          <AccountField
            accounts={accounts}
            value={value.account}
            onChange={(account) => {
              onChange({ ...value, account, url: '' });
            }}
            onConnected={onConnected}
            first="github"
            other={false}
          />
          {value.account !== null && (
            <RepositoryField
              key={value.account}
              account={value.account}
              side="public"
              {...(suggested === undefined ? {} : { suggested })}
              value={value.url}
              onChange={(url) => {
                onChange({ ...value, url });
              }}
            />
          )}
        </>
      )}
      {value.kind === 'address' && (
        <AddressField
          value={value.url}
          onChange={(url) => {
            onChange({ ...value, url });
          }}
          insecure={value.insecure}
          onInsecure={(insecure) => {
            onChange({ ...value, insecure });
          }}
        />
      )}
    </div>
  );
}

export const isPublicReady = ({ kind, url }: PublicState): boolean =>
  kind === 'none' || kind === 'remote' || url !== '';
