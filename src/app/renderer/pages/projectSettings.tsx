import { useState, type ReactNode } from 'react';
import { describeRule } from '../../../core/security/report';
import type { ProjectDetails } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp } from '../context';
import { Banner, Button, Choice, Dialog, FailureBanner, Field, Icon, Section } from '../ui';
import { when } from '../ui/format';
import { AutomationForm } from './automation';
import { linesOf } from './controls';
import { DatabaseSection } from './database';
import { ExplainFile } from './explain';
import { ForbiddenForm } from './generalSettings';
import { OwnSettings } from './ownSettings';

export function ProjectSettingsTab({
  project,
  onChange,
}: {
  project: ProjectDetails;
  onChange: (project: ProjectDetails) => void;
}): ReactNode {
  const { t, go, announce, language, settings } = useApp();
  const { id } = project;
  const [name, setName] = useState(project.name);
  const [group, setGroup] = useState(project.group);
  const [exclusions, setExclusions] = useState(project.exclusions.join('\n'));
  const saving = useAction();
  const revoking = useAction();

  return (
    <div className="space-y-8">
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          saving.run(async () => {
            const { forbidden } = project;
            const change = { id, name, group, exclusions: linesOf(exclusions), forbidden };
            onChange(await call('project.update', change));
            announce(t('common.saved'));
          });
        }}
      >
        <Field label={t('ps.name')}>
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
        <Field label={t('ps.group')} help={t('ps.group.help')}>
          {(props) => (
            <input
              {...props}
              maxLength={60}
              value={group}
              onChange={(event) => {
                setGroup(event.target.value);
              }}
            />
          )}
        </Field>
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
        <FailureBanner failure={saving.failure} />
        <div className="flex flex-wrap gap-3">
          <Button look="main" type="submit" busy={saving.busy}>
            {t('common.save')}
          </Button>
          <Button
            aria-label={`${t('ps.back')} : ${t('ps.exclusions')}`}
            disabled={exclusions === settings.exclusions.join('\n')}
            onClick={() => {
              setExclusions(settings.exclusions.join('\n'));
            }}
          >
            {t('ps.back')}
          </Button>
        </div>
      </form>

      <ForbiddenForm
        key={project.forbidden.join('\n')}
        label={t('ps.forbidden')}
        help={t('ps.forbidden.help')}
        value={project.forbidden}
        onSave={async (forbidden) => {
          const { name: saved, group: place, exclusions: kept } = project;
          const change = { id, name: saved, group: place, exclusions: kept, forbidden };
          onChange(await call('project.update', change));
        }}
      />

      <Section title={t('explain.title')}>
        <ExplainFile id={id} />
      </Section>

      <OwnSettings id={id} />
      <DatabaseSection id={id} />
      <AutomationForm project={project} onChange={onChange} />

      <Section title={t('ps.addresses')}>
        <Address side="private" url={project.privateUrl} />
        {project.publicUrl !== null ? (
          <Address side="public" url={project.publicUrl} />
        ) : (
          <>
            <p className="text-soft">{t('ps.connect.text')}</p>
            <Button
              icon="plus"
              onClick={() => {
                go({ page: 'connect', id, name: project.name });
              }}
            >
              {t('ps.connect')}
            </Button>
          </>
        )}
      </Section>

      <Section title={t('ps.accepted')}>
        <FailureBanner failure={revoking.failure} />
        {project.accepted.length === 0 && <p className="text-soft">{t('ps.accepted.none')}</p>}
        <ul className="divide-y divide-line">
          {project.accepted.map((item) => (
            <li key={item.fingerprint} className="flex flex-wrap items-center gap-3 py-2">
              <span>
                {describeRule(item.rule, language)}
                <span className="text-soft">
                  {' '}
                  — {t('ps.accepted.at', { when: when(item.at, language) })}
                </span>
              </span>
              <Button
                className="ml-auto"
                disabled={revoking.busy}
                onClick={() => {
                  revoking.run(async () => {
                    const { fingerprint } = item;
                    onChange(await call('project.revoke', { id, fingerprint }));
                  });
                }}
              >
                {t('ps.accepted.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      </Section>

      <Removal id={id} name={project.name} replacedGit={project.replacedGit} />
    </div>
  );
}

function Address({ side, url }: { side: 'private' | 'public'; url: string }): ReactNode {
  const { t } = useApp();
  return (
    <div>
      <p
        className={`flex items-center gap-2 font-semibold ${side === 'private' ? 'text-private' : 'text-public'}`}
      >
        <Icon name={side === 'private' ? 'lock' : 'globe'} />
        {t(`side.${side}`)}
      </p>
      <p className="font-mono text-[0.93rem] break-all select-text">{url}</p>
    </div>
  );
}

/** Also offered when the project cannot be opened any more. */
export function Removal({
  id,
  name,
  replacedGit,
}: {
  id: string;
  name: string;
  replacedGit: boolean;
}): ReactNode {
  const { t, go, announce } = useApp();
  const [asking, setAsking] = useState(false);
  const [restoreGit, setRestoreGit] = useState(false);
  const { busy, failure, run } = useAction();
  return (
    <Section title={t('ps.remove')}>
      <p className="max-w-[65ch] text-soft">{t('ps.remove.text')}</p>
      <Button
        look="danger"
        onClick={() => {
          setAsking(true);
        }}
      >
        {t('ps.remove')}
      </Button>
      {asking && (
        <Dialog
          title={t('ps.remove.confirm', { name })}
          confirm={t('ps.remove')}
          look="danger"
          busy={busy}
          onClose={() => {
            setAsking(false);
          }}
          onConfirm={() => {
            run(async () => {
              const { kept } = await call('project.remove', { id, restoreGit });
              announce(t('ps.removed', { folders: kept.join(', ') || t('common.none') }));
              go({ page: 'projects' });
            });
          }}
        >
          <Banner>
            <p>{t('ps.remove.warning')}</p>
          </Banner>
          {replacedGit && (
            <Choice
              type="checkbox"
              checked={restoreGit}
              onChange={setRestoreGit}
              label={t('ps.remove.restore')}
              help={t('ps.remove.restore.help')}
            />
          )}
          <FailureBanner failure={failure} />
        </Dialog>
      )}
    </Section>
  );
}
