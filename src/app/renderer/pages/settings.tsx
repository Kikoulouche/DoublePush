import type { ReactNode } from 'react';
import type { Settings } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import { Choice, Choices, FailureBanner, PageTitle, Section } from '../ui';
import { AccountsSection } from './accounts';
import { LanguageAndTheme } from './appearance';
import { IdentityForm } from './identity';

export function SettingsPage(): ReactNode {
  const { t, settings, save, start } = useApp();
  const accounts = useLoad(() => call('accounts.list'));
  const { failure, run } = useAction();
  const change = (next: Partial<Settings>): void => {
    run(() => save(next));
  };
  return (
    <div className="max-w-3xl space-y-8">
      <PageTitle>{t('settings.title')}</PageTitle>
      <FailureBanner failure={failure} />
      <AccountsSection
        accounts={accounts.data ?? []}
        loading={accounts.failure}
        onChange={accounts.reload}
      />
      <Section title={t('settings.identity')}>
        <IdentityForm />
      </Section>
      <Section title={t('settings.appearance')}>
        <LanguageAndTheme />
        <Choices legend={t('settings.textSize')}>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {(['normal', 'large', 'larger'] as const).map((item) => (
              <Choice
                key={item}
                type="radio"
                name="textSize"
                checked={settings.textSize === item}
                onChange={() => {
                  change({ textSize: item });
                }}
                label={t(`settings.textSize.${item}`)}
              />
            ))}
          </div>
        </Choices>
        <Choices legend={t('settings.mode')}>
          {(['simple', 'advanced'] as const).map((item) => (
            <Choice
              key={item}
              type="radio"
              name="mode"
              checked={settings.mode === item}
              onChange={() => {
                change({ mode: item });
              }}
              label={t(`settings.mode.${item}`)}
              help={t(`settings.mode.${item}.help`)}
            />
          ))}
        </Choices>
      </Section>
      <Section title={t('settings.about')}>
        <p>{t('settings.about.version', { version: start.version })}</p>
        <p className="max-w-[65ch] text-soft">{t('settings.about.text')}</p>
      </Section>
    </div>
  );
}
