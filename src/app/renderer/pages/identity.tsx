import { useState, type ReactNode } from 'react';
import { useAction, useApp } from '../context';
import { Banner, Button, Choice, Choices, FailureBanner, Field } from '../ui';

/** The author of the commits: that of Git, or another one. */
export function IdentityForm(): ReactNode {
  const { t, start, settings, save, announce } = useApp();
  const { gitIdentity } = start;
  const { identity } = settings;
  const [own, setOwn] = useState(identity !== null || gitIdentity === null);
  const [name, setName] = useState(identity?.name ?? '');
  const [email, setEmail] = useState(identity?.email ?? '');
  const { busy, failure, run } = useAction();

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        run(async () => {
          await save({ identity: { name: name.trim(), email: email.trim() } });
          announce(t('common.saved'));
        });
      }}
    >
      <p className="max-w-[65ch] text-soft">{t('settings.identity.help')}</p>
      {gitIdentity ? (
        <Choices legend={t('settings.identity')} hidden>
          <Choice
            type="radio"
            name="identity"
            checked={!own}
            onChange={() => {
              setOwn(false);
              run(() => save({ identity: null }));
            }}
            label={t('settings.identity.git', gitIdentity)}
          />
          <Choice
            type="radio"
            name="identity"
            checked={own}
            onChange={() => {
              setOwn(true);
            }}
            label={t('settings.identity.own')}
          />
        </Choices>
      ) : (
        !identity && (
          <Banner>
            <p>{t('settings.identity.missing')}</p>
          </Banner>
        )
      )}
      {own && (
        <>
          <Field label={t('settings.identity.name')}>
            {(props) => (
              <input
                {...props}
                required
                maxLength={200}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('settings.identity.email')} help={t('settings.identity.email.help')}>
            {(props) => (
              <input
                {...props}
                type="email"
                required
                maxLength={200}
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                }}
              />
            )}
          </Field>
          <Button type="submit" busy={busy}>
            {t('common.save')}
          </Button>
        </>
      )}
      <FailureBanner failure={failure} />
    </form>
  );
}
