import { useState, type ReactNode } from 'react';
import { describeRule } from '../../../core/security/report';
import { FORBIDDEN_PATTERNS, isForbiddenPattern } from '../../../core/security/denylist';
import type { Backup } from '../../../core/storage/backups';
import type { ProtectionView } from '../../shared/contract';
import type { ProgramChoice, SettingsChange } from '../../shared/schema';
import type { SectionName } from '../../shared/settings';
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
  LongList,
  type IconName,
} from '../ui';
import { exactly, size, when } from '../ui/format';
import {
  ConventionalControl,
  DestinationControl,
  LinesForm,
  NotificationsControl,
  PreviewControl,
  ReminderControl,
  SizeControl,
} from './controls';
import { ExplainAnywhere } from './explain';
import { IdentityForm } from './identity';
import { Setting } from './search';

function useChange(): { failure: ReactNode; change: (next: SettingsChange) => void } {
  const { save } = useApp();
  const { failure, run } = useAction();
  return {
    failure: <FailureBanner failure={failure} />,
    change: (next) => {
      run(() => save(next));
    },
  };
}

// --- Sending ----------------------------------------------------------------------------------

export function SendingSettings(): ReactNode {
  const { t, settings, save } = useApp();
  const { failure, change } = useChange();
  return (
    <>
      {failure}
      <Setting words={['sending.destination', 'sending.both', 'sending.private', 'sending.public']}>
        <DestinationControl
          name="destination"
          value={settings.destination}
          onChange={(destination) => {
            change({ destination });
          }}
        />
        <p className="text-[0.93rem] text-soft">{t('sending.destination.help')}</p>
      </Setting>
      <Setting words={['sending.preview', 'sending.preview.help']}>
        <PreviewControl
          value={settings.preview}
          onChange={(preview) => {
            change({ preview });
          }}
        />
      </Setting>
      <Setting words={['sending.conventional', 'sending.conventional.help']}>
        <ConventionalControl
          value={settings.conventional}
          onChange={(conventional) => {
            change({ conventional });
          }}
        />
      </Setting>
      <Setting words={['sending.templates', 'sending.templates.help']}>
        <LinesForm
          label={t('sending.templates')}
          help={t('sending.templates.help')}
          mono={false}
          rows={4}
          value={settings.templates}
          onSave={(templates) => save({ templates })}
        />
      </Setting>
      <Setting words={['sending.size', 'sending.size.help']}>
        <SizeControl
          value={settings.sizeWarning}
          onChange={(sizeWarning) => {
            change({ sizeWarning });
          }}
        />
      </Setting>
      <Setting words={['settings.identity', 'settings.identity.name', 'settings.identity.email']}>
        <h3>{t('settings.identity')}</h3>
        <IdentityForm />
      </Setting>
    </>
  );
}

// --- Files ------------------------------------------------------------------------------------

export function FilesSettings(): ReactNode {
  const { t, settings, adopt } = useApp();
  const { exclusions, forbidden } = settings;
  const [everywhere, setEverywhere] = useState(false);
  return (
    <>
      <Setting words={['files.exclusions', 'files.exclusions.help', 'files.everywhere']}>
        <LinesForm
          label={t('files.exclusions')}
          help={t('files.exclusions.help')}
          rows={8}
          value={exclusions}
          onSave={async (next) => {
            adopt(await call('app.files', { exclusions: next, forbidden, everywhere }));
          }}
        >
          <Choice
            type="checkbox"
            checked={everywhere}
            onChange={setEverywhere}
            label={t('files.everywhere')}
            help={t('files.everywhere.help')}
          />
        </LinesForm>
      </Setting>
      <Setting words={['files.forbidden', 'files.forbidden.help', 'files.builtIn']}>
        <ForbiddenForm
          label={t('files.forbidden')}
          help={t('files.forbidden.help')}
          value={forbidden}
          onSave={async (next) => {
            const change = { exclusions, forbidden: next, everywhere: false };
            adopt(await call('app.files', change));
          }}
        />
        <details>
          <summary className="w-fit text-soft">{t('files.builtIn')}</summary>
          <p className="mt-2 font-mono text-[0.9rem] text-soft">{FORBIDDEN_PATTERNS.join('  ')}</p>
        </details>
      </Setting>
      <Setting words={['explain.title', 'explain.help']}>
        <h3>{t('explain.title')}</h3>
        <ExplainAnywhere />
      </Setting>
    </>
  );
}

export function ForbiddenForm({
  label,
  help,
  value,
  onSave,
}: {
  label: string;
  help: string;
  value: readonly string[];
  onSave: (value: string[]) => Promise<void>;
}): ReactNode {
  const { t } = useApp();
  return (
    <LinesForm
      label={label}
      help={help}
      rows={4}
      value={value}
      onSave={onSave}
      check={(names) => {
        const wrong = names.find((name) => !isForbiddenPattern(name));
        return wrong === undefined ? undefined : t('files.forbidden.invalid', { name: wrong });
      }}
    />
  );
}

// --- Notifications ----------------------------------------------------------------------------

export function NotificationSettings(): ReactNode {
  const { t, settings, announce } = useApp();
  const { failure, change } = useChange();
  const testing = useAction();
  const { quietHours: quiet } = settings;
  return (
    <>
      {failure}
      <Setting
        words={[
          'notifications.when',
          'notifications.sent',
          'notifications.problem',
          'notifications.received',
          'notifications.test',
        ]}
      >
        <NotificationsControl
          value={settings.notifications}
          onChange={(notifications) => {
            change({ notifications });
          }}
        />
        <FailureBanner failure={testing.failure} />
        <Button
          busy={testing.busy}
          onClick={() => {
            testing.run(async () => {
              const shown = await call('app.notify');
              announce(t(shown ? 'notifications.tested' : 'notifications.none'));
            });
          }}
        >
          {t('notifications.test')}
        </Button>
      </Setting>
      <Setting words={['reminder.title', 'reminder.help']}>
        <ReminderControl
          value={settings.reminderHours}
          onChange={(reminderHours) => {
            change({ reminderHours });
          }}
        />
      </Setting>
      <Setting words={['notifications.quiet', 'notifications.quiet.on']}>
        <h3>{t('notifications.quiet')}</h3>
        <Choice
          type="checkbox"
          checked={quiet !== null}
          onChange={(checked) => {
            change({ quietHours: checked ? { from: '22:00', to: '08:00' } : null });
          }}
          label={t('notifications.quiet.on')}
        />
        {quiet && (
          <div className="flex flex-wrap gap-5">
            {(['from', 'to'] as const).map((end) => (
              <Field key={end} label={t(`notifications.quiet.${end}`)}>
                {(props) => (
                  <input
                    {...props}
                    type="time"
                    required
                    value={quiet[end]}
                    onChange={(event) => {
                      // Empty while it is being typed.
                      if (event.target.value !== '')
                        change({ quietHours: { ...quiet, [end]: event.target.value } });
                    }}
                  />
                )}
              </Field>
            ))}
          </div>
        )}
      </Setting>
    </>
  );
}

// --- Security ---------------------------------------------------------------------------------

const PROTECTION_ICONS: Record<ProtectionView['state'], { icon: IconName; color: string }> = {
  intact: { icon: 'check', color: 'text-success' },
  repaired: { icon: 'refresh', color: 'text-soft' },
  unavailable: { icon: 'alert', color: 'text-danger' },
};

export function SecuritySettings(): ReactNode {
  const { t, settings, language } = useApp();
  const { failure, change } = useChange();
  const checking = useAction();
  const revoking = useAction();
  const [views, setViews] = useState<ProtectionView[]>();
  const accepted = useLoad(() => call('security.accepted'));
  return (
    <>
      {failure}
      <Setting words={['security.check', 'security.check.help']}>
        <h3>{t('security.check')}</h3>
        <p className="max-w-[65ch] text-soft">{t('security.check.help')}</p>
        <Button
          icon="lock"
          busy={checking.busy}
          onClick={() => {
            checking.run(async () => {
              setViews(await call('security.check'));
            });
          }}
        >
          {t('security.check.now')}
        </Button>
        <FailureBanner failure={checking.failure} />
        <div role="status">
          {views?.length === 0 && <p className="text-soft">{t('security.check.none')}</p>}
          {views && views.length > 0 && (
            <ul className="divide-y divide-line">
              {views.map(({ id, name, state, failure: reason }) => (
                <li key={id} className="flex flex-wrap items-center gap-x-4 py-2">
                  <span className="min-w-0 font-semibold break-words">{name}</span>
                  <span className="inline-flex items-center gap-2">
                    <Icon
                      name={PROTECTION_ICONS[state].icon}
                      className={PROTECTION_ICONS[state].color}
                    />
                    {t(`security.state.${state}`)}
                  </span>
                  {reason && <span className="text-soft">{t(`error.${reason.code}.what`)}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Setting>
      <Setting words={['security.locked', 'security.locked.help']}>
        <Choice
          type="checkbox"
          checked={settings.valuesLocked}
          onChange={(valuesLocked) => {
            change({ valuesLocked });
          }}
          label={t('security.locked')}
          help={t('security.locked.help')}
        />
      </Setting>
      <Setting words={['security.accepted']}>
        <h3>{t('security.accepted')}</h3>
        <FailureBanner failure={accepted.failure ?? revoking.failure} />
        {accepted.data?.length === 0 && <p className="text-soft">{t('ps.accepted.none')}</p>}
        <LongList items={accepted.data ?? []} step={50} className="divide-y divide-line">
          {({ project, fingerprint, rule, at }) => (
            <li key={fingerprint} className="flex flex-wrap items-center gap-3 py-2">
              <span>
                <span className="font-semibold">{project.name}</span>,{' '}
                {describeRule(rule, language)}
                <span className="text-soft">
                  {' '}
                  — {t('ps.accepted.at', { when: when(at, language) })}
                </span>
              </span>
              <Button
                className="ml-auto"
                disabled={revoking.busy}
                onClick={() => {
                  revoking.run(async () => {
                    await call('project.revoke', { id: project.id, fingerprint });
                    accepted.reload();
                  });
                }}
              >
                {t('ps.accepted.revoke')}
              </Button>
            </li>
          )}
        </LongList>
      </Setting>
    </>
  );
}

// --- Application ------------------------------------------------------------------------------

const valueOf = (choice: ProgramChoice | null): string =>
  choice === null ? 'none' : 'id' in choice ? `known ${choice.id}` : 'custom';

function ToolChoice({
  kind,
  tools,
}: {
  kind: 'editor' | 'terminal';
  tools: readonly { id: string; name: string }[];
}): ReactNode {
  const { t, settings, adopt } = useApp();
  const { busy, failure, run } = useAction();
  const chosen = settings[kind];
  const choose = (choice: { to: 'none' | 'custom' } | { to: 'known'; id: string }): void => {
    run(async () => {
      adopt(await call('app.tool', { kind, choice }));
    });
  };
  return (
    <>
      <Field label={t(`tools.${kind}`)} help={t(`tools.${kind}.help`)}>
        {(props) => (
          <select
            {...props}
            value={valueOf(chosen)}
            onChange={(event) => {
              const [to = '', id = ''] = event.target.value.split(' ');
              choose(to === 'known' ? { to, id } : { to: 'none' });
            }}
          >
            <option value="none">{t(`tools.${kind}.none`)}</option>
            {tools.map(({ id, name }) => (
              <option key={id} value={`known ${id}`}>
                {name}
              </option>
            ))}
            {/* Chosen earlier, and no longer installed. */}
            {chosen && 'id' in chosen && !tools.some(({ id }) => id === chosen.id) && (
              <option value={valueOf(chosen)}>{chosen.id}</option>
            )}
            {chosen && 'file' in chosen && (
              <option value="custom">{t('tools.custom', { file: chosen.file })}</option>
            )}
          </select>
        )}
      </Field>
      <FailureBanner failure={failure} />
      <Button
        busy={busy}
        aria-label={`${t('tools.choose')} : ${t(`tools.${kind}`)}`}
        onClick={() => {
          choose({ to: 'custom' });
        }}
      >
        {t('tools.choose')}
      </Button>
    </>
  );
}

const DAYS = [30, 90, 180, 365];

export function ApplicationSettings(): ReactNode {
  const { t, settings, start, adopt } = useApp();
  const { failure, change } = useChange();
  const choosing = useAction();
  const tools = useLoad(() => call('app.tools'));
  const folder = (action: 'choose' | 'forget'): void => {
    choosing.run(async () => {
      adopt(await call('app.projectsFolder', { action }));
    });
  };
  const { backupDays, projectsFolder } = settings;
  return (
    <>
      {failure}
      <Setting words={['app.folder', 'app.folder.help']}>
        <h3>{t('app.folder')}</h3>
        <p className="font-mono text-[0.93rem] break-all">
          {projectsFolder ?? t('app.folder.none')}
        </p>
        <p className="text-soft">{t('app.folder.help')}</p>
        <FailureBanner failure={choosing.failure} />
        <div className="flex flex-wrap gap-3">
          <Button
            icon="folder"
            busy={choosing.busy}
            onClick={() => {
              folder('choose');
            }}
          >
            {t('common.choose')}
          </Button>
          {projectsFolder !== null && (
            <Button
              onClick={() => {
                folder('forget');
              }}
            >
              {t('app.folder.forget')}
            </Button>
          )}
        </div>
      </Setting>
      <FailureBanner failure={tools.failure} />
      {(['editor', 'terminal'] as const).map((kind) => (
        <Setting key={kind} words={[`tools.${kind}`, `tools.${kind}.help`]}>
          <ToolChoice kind={kind} tools={tools.data?.[kind] ?? []} />
        </Setting>
      ))}
      <Setting words={['desktop.title', 'desktop.tray', 'desktop.close', 'desktop.login']}>
        <h3>{t('desktop.title')}</h3>
        <Choice
          type="checkbox"
          checked={settings.tray}
          onChange={(tray) => {
            change({ tray });
          }}
          label={t('desktop.tray')}
          help={t('desktop.tray.help')}
        />
        {settings.tray && (
          <Choice
            type="checkbox"
            checked={settings.closeToTray}
            onChange={(closeToTray) => {
              change({ closeToTray });
            }}
            label={t('desktop.close')}
            help={t('desktop.close.help')}
          />
        )}
        <Choice
          type="checkbox"
          checked={settings.launchAtLogin}
          onChange={(launchAtLogin) => {
            change({ launchAtLogin });
          }}
          label={t('desktop.login')}
          help={t('desktop.login.help')}
        />
      </Setting>
      <Setting words={['backups.title', 'backups.help', 'backups.keep']}>
        <h3>{t('backups.title')}</h3>
        <p className="max-w-[65ch] text-soft">{t('backups.help')}</p>
        <Field
          label={t('backups.keep')}
          help={backupDays === null ? undefined : t('backups.keep.warning')}
        >
          {(props) => (
            <select
              {...props}
              className={`${props.className} max-w-xs`}
              value={backupDays ?? ''}
              onChange={(event) => {
                const days = event.target.value;
                change({ backupDays: days === '' ? null : Number(days) });
              }}
            >
              <option value="">{t('backups.keep.forever')}</option>
              {DAYS.map((count) => (
                <option key={count} value={count}>
                  {t('backups.keep.days', { count })}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Backups />
      </Setting>
      <Setting words={['settings.about']}>
        <h3>{t('settings.about')}</h3>
        <p>{t('settings.about.version', { version: start.version })}</p>
        <p className="max-w-[65ch] text-soft">{t('settings.about.text')}</p>
      </Setting>
    </>
  );
}

function Backups(): ReactNode {
  const { t, language } = useApp();
  const { data, failure, replace } = useLoad(() => call('backups.list'));
  const [deleting, setDeleting] = useState<Backup>();
  const { busy, failure: refused, run } = useAction();
  const describe = (backup: Backup): { kind: string; project: string; date: string } => ({
    kind: t(`backups.kind.${backup.kind}`),
    project: backup.project ?? t('backups.gone'),
    date: exactly(backup.at, language),
  });
  return (
    <>
      <FailureBanner failure={failure ?? refused} />
      {data?.length === 0 && <p className="text-soft">{t('backups.none')}</p>}
      <LongList items={data ?? []} step={20} className="divide-y divide-line">
        {(backup) => {
          const { kind, project, date } = describe(backup);
          return (
            <li key={`${backup.id} ${backup.name}`} className="flex flex-wrap gap-3 py-2">
              <div className="min-w-0">
                <p>
                  <span className="font-semibold">{project}</span>, {kind}
                </p>
                <p className="text-[0.93rem] text-soft">
                  {date}, {size(backup.size, language)}
                </p>
              </div>
              {backup.needed ? (
                <p className="ml-auto self-center text-[0.93rem] text-soft">
                  {t('backups.needed')}
                </p>
              ) : (
                <Button
                  look="danger"
                  className="ml-auto self-center"
                  aria-label={t('backups.delete', { date })}
                  onClick={() => {
                    setDeleting(backup);
                  }}
                >
                  {t('common.delete')}
                </Button>
              )}
            </li>
          );
        }}
      </LongList>
      <Button
        icon="folder"
        onClick={() => {
          run(async () => {
            await call('backups.open');
          });
        }}
      >
        {t('backups.open')}
      </Button>
      {deleting && (
        <Dialog
          title={t('backups.delete.title')}
          confirm={t('common.delete')}
          look="danger"
          busy={busy}
          onClose={() => {
            setDeleting(undefined);
          }}
          onConfirm={() => {
            run(async () => {
              const { id, name } = deleting;
              replace(await call('backups.remove', { id, name }));
              setDeleting(undefined);
            });
          }}
        >
          <p>{t('backups.delete.text', describe(deleting))}</p>
        </Dialog>
      )}
    </>
  );
}

// --- Profile ----------------------------------------------------------------------------------

export function ProfileSettings(): ReactNode {
  const { t, announce, adopt } = useApp();
  const { busy, failure, run } = useAction();
  const [sections, setSections] = useState<SectionName[]>();
  return (
    <Setting words={['settings.section.profile', 'profile.export', 'profile.import']}>
      <p className="max-w-[65ch]">{t('profile.text')}</p>
      <p className="max-w-[65ch] text-soft">{t('profile.without')}</p>
      <FailureBanner failure={failure} />
      <div className="flex flex-wrap gap-3">
        <Button
          icon="up"
          disabled={busy}
          onClick={() => {
            run(async () => {
              if (await call('profile.export')) announce(t('profile.exported'));
            });
          }}
        >
          {t('profile.export')}
        </Button>
        <Button
          icon="down"
          disabled={busy}
          onClick={() => {
            run(async () => {
              const found = await call('profile.choose');
              if (found?.sections.length === 0) announce(t('profile.import.same'));
              else setSections(found?.sections);
            });
          }}
        >
          {t('profile.import')}
        </Button>
      </div>
      {sections && (
        <Dialog
          title={t('profile.import.title')}
          confirm={t('profile.import')}
          busy={busy}
          onClose={() => {
            setSections(undefined);
          }}
          onConfirm={() => {
            run(async () => {
              adopt(await call('profile.apply'));
              setSections(undefined);
              announce(t('profile.imported'));
            });
          }}
        >
          <p>{t('profile.import.text')}</p>
          <ul className="list-disc pl-5">
            {sections.map((name) => (
              <li key={name}>{t(`settings.section.${name}`)}</li>
            ))}
          </ul>
          <Banner>
            <p>{t('profile.import.safe')}</p>
          </Banner>
        </Dialog>
      )}
    </Setting>
  );
}
