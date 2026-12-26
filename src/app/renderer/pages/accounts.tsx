import { useState, type ReactNode } from 'react';
import type { AccountView } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, type Action } from '../context';
import { Banner, Button, Choice, Choices, Dialog, FailureBanner, Field, Icon } from '../ui';
import { isInsecure } from '../ui/format';
import { IdentityFields } from './controls';

type Kind = AccountView['kind'];

function TokenField({
  kind,
  url,
  token,
  onChange,
}: {
  kind: Kind;
  url: string;
  token: string;
  onChange: (token: string) => void;
}): ReactNode {
  const { t, start } = useApp();
  const link = useAction();
  const ready = kind === 'github' || /^https?:\/\/[^\s/]+/.test(url.trim());
  return (
    <div className="space-y-3">
      <p className="max-w-[65ch]">{t('accounts.token.what')}</p>
      {ready && (
        <Button
          icon="external"
          onClick={() => {
            link.run(async () => {
              await call(
                'app.link',
                kind === 'github'
                  ? { to: 'github-token' }
                  : { to: 'forgejo-token', url: url.trim() },
              );
            });
          }}
        >
          {t('accounts.token.create')}
        </Button>
      )}
      <p className="max-w-[65ch] text-soft">{t(`accounts.token.rights.${kind}`)}</p>
      <FailureBanner failure={link.failure} />
      <Field
        label={t('accounts.token')}
        help={start.tokens === 'protected' ? t('accounts.token.protected') : undefined}
      >
        {(props) => (
          <input
            {...props}
            type="password"
            required
            autoComplete="off"
            value={token}
            onChange={(event) => {
              onChange(event.target.value);
            }}
          />
        )}
      </Field>
      {start.tokens === 'session' && (
        <Banner>
          <p>{t('accounts.token.session')}</p>
        </Banner>
      )}
    </div>
  );
}

function ConnectButton({ busy }: { busy: boolean }): ReactNode {
  const { t, start } = useApp();
  return (
    <Button look="main" type="submit" busy={busy}>
      {busy
        ? t('accounts.connecting')
        : t(start.tokens === 'protected' ? 'accounts.connect' : 'accounts.connectSession')}
    </Button>
  );
}

export function AccountForm({
  first = 'forgejo',
  onDone,
  onCancel,
}: {
  first?: Kind;
  onDone: (account: AccountView) => void;
  onCancel?: () => void;
}): ReactNode {
  const { t, announce } = useApp();
  const [kind, setKind] = useState<Kind>(first);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [allowInsecure, setAllowInsecure] = useState(false);
  const [authority, setAuthority] = useState<string | null>(null);
  const connecting = useAction();
  const choosing = useAction();
  const insecure = kind === 'forgejo' && isInsecure(url) && /^http:/i.test(url.trim());

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        connecting.run(async () => {
          const { account, missing } = await call('accounts.add', {
            kind,
            url: kind === 'github' ? '' : url.trim(),
            token,
            allowInsecure: insecure && allowInsecure,
            authority: kind === 'github' ? null : authority,
          });
          setToken('');
          if (missing.length > 0) announce(t('accounts.missing', { rights: missing.join(', ') }));
          onDone(account);
        });
      }}
    >
      <Choices legend={t('accounts.kind')}>
        {(['forgejo', 'github'] as const).map((item) => (
          <Choice
            key={item}
            type="radio"
            name="kind"
            checked={kind === item}
            onChange={() => {
              setKind(item);
            }}
            label={t(`accounts.kind.${item}`)}
          />
        ))}
      </Choices>
      {kind === 'forgejo' && (
        <Field label={t('accounts.url')} help={t('accounts.url.help')}>
          {(props) => (
            <input
              {...props}
              type="url"
              required
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
              }}
            />
          )}
        </Field>
      )}
      {insecure && (
        <Choice
          type="checkbox"
          checked={allowInsecure}
          onChange={setAllowInsecure}
          label={t('add.insecure')}
          help={t('add.insecure.help')}
        />
      )}
      <TokenField kind={kind} url={url} token={token} onChange={setToken} />
      {kind === 'forgejo' && (
        <details>
          <summary className="w-fit text-soft">{t('accounts.authority')}</summary>
          <div className="mt-3 space-y-3">
            <p className="max-w-[65ch] text-soft">{t('accounts.authority.help')}</p>
            <div className="flex items-center gap-3">
              <Button
                onClick={() => {
                  choosing.run(async () => {
                    setAuthority((await call('accounts.chooseAuthority')) ?? authority);
                  });
                }}
              >
                {t('accounts.authority.choose')}
              </Button>
              {authority !== null && <span role="status">{t('accounts.authority.chosen')}</span>}
            </div>
            <FailureBanner failure={choosing.failure} />
          </div>
        </details>
      )}
      <FailureBanner failure={connecting.failure} />
      <div className="flex flex-wrap gap-3">
        <ConnectButton busy={connecting.busy} />
        {onCancel && <Button onClick={onCancel}>{t('common.cancel')}</Button>}
      </div>
    </form>
  );
}

export function AccountsSection({
  accounts,
  loading,
  onChange,
}: {
  accounts: readonly AccountView[];
  loading: Action['failure'];
  onChange: () => void;
}): ReactNode {
  const { t } = useApp();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <FailureBanner failure={loading} />
      {accounts.length === 0 && !adding && <p className="text-soft">{t('accounts.empty')}</p>}
      <ul className="space-y-3">
        {accounts.map((account) => (
          <AccountRow key={account.id} account={account} onChange={onChange} />
        ))}
      </ul>
      {adding ? (
        <div className="rounded-box border border-line bg-surface p-5">
          <AccountForm
            onDone={() => {
              setAdding(false);
              onChange();
            }}
            onCancel={() => {
              setAdding(false);
            }}
          />
        </div>
      ) : (
        <Button
          icon="plus"
          onClick={() => {
            setAdding(true);
          }}
        >
          {t('accounts.add')}
        </Button>
      )}
    </>
  );
}

function AccountRow({
  account,
  onChange,
}: {
  account: AccountView;
  onChange: () => void;
}): ReactNode {
  const { t, announce } = useApp();
  const { id, kind, url, login, hasToken, projects, identity } = account;
  const [open, setOpen] = useState<'renew' | 'remove' | 'identity'>();
  const [token, setToken] = useState('');
  const testing = useAction();
  const changing = useAction();
  const tell = (missing: string[]): void => {
    announce(
      missing.length === 0
        ? t('accounts.test.ok', { login })
        : t('accounts.missing', { rights: missing.join(', ') }),
    );
  };
  return (
    <li className="space-y-3 rounded-box border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0">
          <p className="font-semibold">{login}</p>
          <p className="break-all text-soft">
            {t(`accounts.kind.${kind}`)}, {url}
          </p>
          {identity && (
            <p className="break-words text-soft">{t('accounts.identity.shown', identity)}</p>
          )}
          {!hasToken && (
            <p className="flex items-center gap-2 text-danger">
              <Icon name="key" />
              {t('accounts.noToken')}
            </p>
          )}
        </div>
        <div className="ml-auto flex flex-wrap gap-3">
          {hasToken && (
            <Button
              busy={testing.busy}
              onClick={() => {
                testing.run(async () => {
                  tell((await call('accounts.test', { id })).missing);
                });
              }}
            >
              {t('accounts.test')}
            </Button>
          )}
          <Button
            aria-expanded={open === 'renew'}
            onClick={() => {
              setOpen(open === 'renew' ? undefined : 'renew');
            }}
          >
            {t('accounts.renew')}
          </Button>
          <Button
            aria-expanded={open === 'identity'}
            onClick={() => {
              setOpen(open === 'identity' ? undefined : 'identity');
            }}
          >
            {t('accounts.identity.change')}
          </Button>
          <Button
            look="danger"
            onClick={() => {
              setOpen('remove');
            }}
          >
            {t('accounts.remove')}
          </Button>
        </div>
      </div>
      <FailureBanner failure={testing.failure} />
      {open === 'identity' && (
        <div className="space-y-4 border-t border-line pt-4">
          <h3>{t('accounts.identity')}</h3>
          <IdentityFields
            value={identity}
            required={false}
            help={t('accounts.identity.help')}
            onSave={async (next) => {
              await call('accounts.identity', { id, identity: next });
              setOpen(undefined);
              onChange();
            }}
          />
        </div>
      )}
      {open === 'renew' && (
        <form
          className="space-y-4 border-t border-line pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            changing.run(async () => {
              tell((await call('accounts.renew', { id, token })).missing);
              setToken('');
              setOpen(undefined);
              onChange();
            });
          }}
        >
          <TokenField kind={kind} url={url} token={token} onChange={setToken} />
          <FailureBanner failure={changing.failure} />
          <ConnectButton busy={changing.busy} />
        </form>
      )}
      {open === 'remove' && (
        <Dialog
          title={t('accounts.remove.title', { login })}
          confirm={t('accounts.remove')}
          look="danger"
          busy={changing.busy}
          onClose={() => {
            setOpen(undefined);
          }}
          onConfirm={() => {
            changing.run(async () => {
              await call('accounts.remove', { id });
              onChange();
            });
          }}
        >
          <p>{t('accounts.remove.text')}</p>
          {projects.length > 0 && (
            <Banner tone="danger">
              <p>{t('accounts.remove.used', { projects: projects.join(', ') })}</p>
            </Banner>
          )}
          <FailureBanner failure={changing.failure} />
        </Dialog>
      )}
    </li>
  );
}
