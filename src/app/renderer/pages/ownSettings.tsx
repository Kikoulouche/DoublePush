import type { ReactNode } from 'react';
import type { Overrides, ProjectChoices } from '../../shared/schema';
import { settingsFor } from '../../shared/settings';
import { call } from '../api';
import { useAction, useApp } from '../context';
import { Button, FailureBanner, Section } from '../ui';
import {
  ConventionalControl,
  DestinationControl,
  IdentityFields,
  LinesForm,
  NotificationsControl,
  PreviewControl,
  ReminderControl,
  SizeControl,
} from './controls';

const LABELS = {
  destination: 'sending.destination',
  preview: 'sending.preview',
  conventional: 'sending.conventional',
  templates: 'sending.templates',
  sizeWarning: 'sending.size',
  identity: 'settings.identity',
  notifications: 'settings.section.notifications',
  reminderHours: 'reminder.title',
} as const satisfies Record<keyof ProjectChoices, string>;

/** Each global setting can be replaced for this project, then followed again. */
export function OwnSettings({ id }: { id: string }): ReactNode {
  const { t, settings, adopt } = useApp();
  const { busy, failure, run } = useAction();
  const own = settings.projects[id] ?? {};
  const values = settingsFor(settings, id);
  const save = async (choices: Overrides): Promise<void> => {
    adopt(await call('project.choices', { id, choices }));
  };
  const set = <K extends keyof ProjectChoices>(key: K, value: ProjectChoices[K]): void => {
    run(() => save({ ...own, [key]: value }));
  };
  const controls: Record<keyof ProjectChoices, ReactNode> = {
    destination: (
      <DestinationControl
        name="own-destination"
        value={values.destination}
        onChange={(value) => {
          set('destination', value);
        }}
      />
    ),
    preview: (
      <PreviewControl
        value={values.preview}
        onChange={(value) => {
          set('preview', value);
        }}
      />
    ),
    conventional: (
      <ConventionalControl
        value={values.conventional}
        onChange={(value) => {
          set('conventional', value);
        }}
      />
    ),
    templates: (
      <LinesForm
        label={t('sending.templates')}
        help={t('sending.templates.help')}
        mono={false}
        rows={4}
        value={values.templates}
        onSave={(templates) => save({ ...own, templates })}
      />
    ),
    sizeWarning: (
      <SizeControl
        value={values.sizeWarning}
        onChange={(value) => {
          set('sizeWarning', value);
        }}
      />
    ),
    identity: (
      <OwnIdentity value={values.identity} onSave={(identity) => save({ ...own, identity })} />
    ),
    notifications: (
      <NotificationsControl
        value={values.notifications}
        onChange={(value) => {
          set('notifications', value);
        }}
      />
    ),
    reminderHours: (
      <ReminderControl
        value={values.reminderHours}
        onChange={(value) => {
          set('reminderHours', value);
        }}
      />
    ),
  };
  return (
    <Section title={t('ps.own')}>
      <p className="max-w-[65ch] text-soft">{t('ps.own.help')}</p>
      <FailureBanner failure={failure} />
      <ul className="divide-y divide-line">
        {(Object.keys(LABELS) as (keyof ProjectChoices)[]).map((key) => {
          const isOwn = own[key] !== undefined;
          const label = t(LABELS[key]);
          return (
            <li key={key} className="space-y-4 py-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1">
                  <h3>{label}</h3>
                  <p className="text-[0.93rem] text-soft">
                    {t(isOwn ? 'ps.replaces' : 'ps.follows')}
                  </p>
                </div>
                <Button
                  disabled={busy}
                  aria-label={`${t(isOwn ? 'ps.back' : 'ps.override')} : ${label}`}
                  onClick={() => {
                    if (isOwn) {
                      const rest = Object.fromEntries(
                        Object.entries(own).filter(([name]) => name !== key),
                      ) as Overrides;
                      run(() => save(rest));
                    } else set(key, values[key]);
                  }}
                >
                  {t(isOwn ? 'ps.back' : 'ps.override')}
                </Button>
              </div>
              {isOwn && controls[key]}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function OwnIdentity({
  value,
  onSave,
}: {
  value: ProjectChoices['identity'];
  onSave: (value: ProjectChoices['identity']) => Promise<void>;
}): ReactNode {
  const { t } = useApp();
  return (
    <div className="space-y-4">
      <p className="text-soft">
        {value === null ? t('ps.identity.git') : t('accounts.identity.shown', value)}
      </p>
      <IdentityFields required={false} value={value} onSave={onSave} />
    </div>
  );
}
