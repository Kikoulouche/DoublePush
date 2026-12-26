import { useState, type ReactNode } from 'react';
import { useAction, useApp } from '../context';
import { Banner, Choice, Choices, FailureBanner } from '../ui';
import { IdentityFields } from './controls';

/** The author of the commits: that of Git, or another one. */
export function IdentityForm(): ReactNode {
  const { t, start, settings, save } = useApp();
  const { gitIdentity } = start;
  const { identity } = settings;
  const [own, setOwn] = useState(identity !== null || gitIdentity === null);
  const { failure, run } = useAction();

  return (
    <div className="space-y-4">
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
      {own && <IdentityFields value={identity} onSave={(next) => save({ identity: next })} />}
      <FailureBanner failure={failure} />
    </div>
  );
}
