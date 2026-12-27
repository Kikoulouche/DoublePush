import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SECTIONS, type SectionName } from '../../shared/settings';
import { call } from '../api';
import { useAction, useApp, useLoad, useShortcut, type PageSection } from '../context';
import { Button, Dialog, FailureBanner, PageTitle, Section, Tabs } from '../ui';
import { AccountsSection } from './accounts';
import { AiSettings } from './aiSettings';
import { AppearanceSettings } from './appearance';
import {
  ApplicationSettings,
  FilesSettings,
  NotificationSettings,
  ProfileSettings,
  SecuritySettings,
  SendingSettings,
} from './generalSettings';
import { SearchContext, Setting } from './search';
import { ShortcutSettings } from './shortcutSettings';
import { UpdateSettings } from './updates';

const PAGES: Record<PageSection, () => ReactNode> = {
  appearance: AppearanceSettings,
  shortcuts: ShortcutSettings,
  accounts: Accounts,
  sending: SendingSettings,
  files: FilesSettings,
  notifications: NotificationSettings,
  ai: AiSettings,
  security: SecuritySettings,
  application: ApplicationSettings,
  updates: UpdateSettings,
  profile: ProfileSettings,
};
const NAMES = Object.keys(PAGES) as PageSection[];

export function SettingsPage({ first }: { first: PageSection | undefined }): ReactNode {
  const { t } = useApp();
  const [current, setCurrent] = useState<PageSection>(first ?? 'appearance');
  const [text, setText] = useState('');
  /** Changes when a category is reset: its fields then start again from the new values. */
  const [turn, setTurn] = useState(0);
  const [found, setFound] = useState(true);
  const results = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const searching = text.trim() !== '';
  useEffect(() => {
    setFound(!searching || results.current?.querySelector('[data-setting]') != null);
  }, [text, searching]);
  useShortcut('search', () => field.current?.focus());

  const Current = PAGES[current];
  return (
    <div className="max-w-3xl space-y-6">
      <PageTitle>{t('settings.title')}</PageTitle>
      <input
        ref={field}
        type="search"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        aria-label={t('settings.search')}
        placeholder={t('settings.search')}
        className="w-full rounded-dp border border-edge bg-surface px-3 py-2"
      />
      <SearchContext value={text.trim()}>
        {searching ? (
          <div ref={results} className="space-y-8">
            {NAMES.map((name) => {
              const Page = PAGES[name];
              return (
                // Nothing found in this category: not even its title.
                <div key={name} className="not-has-data-setting:hidden">
                  <Section title={t(`settings.section.${name}`)}>
                    <div className="space-y-7">
                      <Page />
                    </div>
                  </Section>
                </div>
              );
            })}
            <p role="status">{!found && t('settings.search.none', { text })}</p>
          </div>
        ) : (
          <Tabs
            label={t('settings.sections')}
            current={current}
            onChange={setCurrent}
            tabs={NAMES.map((id) => ({ id, label: t(`settings.section.${id}`) }))}
          >
            <div key={`${current} ${turn}`} className="space-y-7">
              <h2 className="sr-only">{t(`settings.section.${current}`)}</h2>
              <Current />
              {current in SECTIONS && (
                <Reset
                  section={current as SectionName}
                  onDone={() => {
                    setTurn(turn + 1);
                  }}
                />
              )}
            </div>
          </Tabs>
        )}
      </SearchContext>
    </div>
  );
}

function Accounts(): ReactNode {
  const accounts = useLoad(() => call('accounts.list'));
  return (
    <Setting words={['accounts.title', 'accounts.add', 'accounts.token', 'accounts.identity']}>
      <AccountsSection
        accounts={accounts.data ?? []}
        loading={accounts.failure}
        onChange={accounts.reload}
      />
    </Setting>
  );
}

function Reset({ section, onDone }: { section: SectionName; onDone: () => void }): ReactNode {
  const { t, adopt, announce } = useApp();
  const [asking, setAsking] = useState(false);
  const { busy, failure, run } = useAction();
  return (
    <div className="border-t border-line pt-6">
      <Button
        onClick={() => {
          setAsking(true);
        }}
      >
        {t('settings.reset')}
      </Button>
      {asking && (
        <Dialog
          title={t('settings.reset.title', { section: t(`settings.section.${section}`) })}
          confirm={t('common.reset')}
          look="danger"
          busy={busy}
          onClose={() => {
            setAsking(false);
          }}
          onConfirm={() => {
            run(async () => {
              adopt(await call('app.reset', { section }));
              setAsking(false);
              announce(t('settings.reset.done'));
              onDone();
            });
          }}
        >
          <p>{t('settings.reset.text')}</p>
          {section === 'appearance' && <p>{t('settings.reset.themes')}</p>}
          {section === 'files' && <p>{t('settings.reset.files')}</p>}
          <FailureBanner failure={failure} />
        </Dialog>
      )}
    </div>
  );
}
