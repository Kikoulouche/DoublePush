import { useState, type ReactNode } from 'react';
import type { ProjectDetails } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp } from '../context';
import { Button, Dialog, FailureBanner, Field, Section } from '../ui';
import { linesOf } from './controls';

/** The commands of the user around a send. They are shown whole before they are accepted. */
export function AutomationForm({
  project,
  onChange,
}: {
  project: ProjectDetails;
  onChange: (project: ProjectDetails) => void;
}): ReactNode {
  const { t, announce } = useApp();
  const { id, automation } = project;
  const [texts, setTexts] = useState({
    before: automation.before.join('\n'),
    after: automation.after.join('\n'),
  });
  const [asking, setAsking] = useState(false);
  const { busy, failure, run } = useAction();
  const wanted = { before: linesOf(texts.before), after: linesOf(texts.after) };
  const all = [...wanted.before, ...wanted.after];
  const known = [...automation.before, ...automation.after];
  const save = (): void => {
    run(async () => {
      try {
        onChange(await call('project.automation', { id, automation: wanted }));
        announce(t('common.saved'));
      } finally {
        setAsking(false);
      }
    });
  };
  return (
    <Section title={t('ps.automation')}>
      <p className="max-w-[65ch] text-soft">{t('ps.automation.help')}</p>
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          // Removing a command needs no agreement.
          if (all.some((command) => !known.includes(command))) setAsking(true);
          else save();
        }}
      >
        {(['before', 'after'] as const).map((moment) => (
          <Field
            key={moment}
            label={t(`ps.automation.${moment}`)}
            help={t(`ps.automation.${moment}.help`)}
          >
            {(props) => (
              <textarea
                {...props}
                className={`${props.className} font-mono text-[0.9rem]`}
                rows={3}
                spellCheck={false}
                value={texts[moment]}
                onChange={(event) => {
                  setTexts({ ...texts, [moment]: event.target.value });
                }}
              />
            )}
          </Field>
        ))}
        <FailureBanner failure={failure} />
        <Button type="submit" busy={busy}>
          {t('common.save')}
        </Button>
      </form>
      {asking && (
        <Dialog
          title={t('ps.automation.confirm')}
          confirm={t('common.save')}
          busy={busy}
          onClose={() => {
            setAsking(false);
          }}
          onConfirm={save}
        >
          <p>{t('ps.automation.confirm.text')}</p>
          <ul className="space-y-1 rounded-dp bg-raised p-3 font-mono text-[0.9rem] select-text">
            {all.map((command, index) => (
              <li key={index} className="break-all whitespace-pre-wrap">
                {command}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </Section>
  );
}
