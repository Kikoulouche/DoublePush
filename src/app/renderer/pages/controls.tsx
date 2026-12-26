import { useState, type ReactNode } from 'react';
import type { Identity, ProjectChoices } from '../../shared/schema';
import { NOTIFIED } from '../../shared/settings';
import { useAction, useApp } from '../context';
import { Banner, Button, Choice, Choices, FailureBanner, Field } from '../ui';

/** The same controls serve for the whole application, and for one project. */
export interface ControlProps<T> {
  value: T;
  onChange: (value: T) => void;
}

const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => item !== '');

/** A list with one item per line, saved with a button. */
export function LinesForm({
  label,
  help,
  value,
  onSave,
  check,
  rows = 5,
  mono = true,
  children,
}: {
  label: string;
  help?: ReactNode;
  value: readonly string[];
  onSave: (value: string[]) => Promise<void>;
  /** What is wrong with the list, if anything. */
  check?: (value: string[]) => string | undefined;
  rows?: number;
  mono?: boolean;
  children?: ReactNode;
}): ReactNode {
  const { t, announce } = useApp();
  const [text, setText] = useState(value.join('\n'));
  const [error, setError] = useState<string>();
  const { busy, failure, run } = useAction();
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const wrong = check?.(lines(text));
        setError(wrong);
        if (wrong !== undefined) return;
        run(async () => {
          await onSave([...new Set(lines(text))]);
          announce(t('common.saved'));
        });
      }}
    >
      <Field label={label} help={help} error={error}>
        {(props) => (
          <textarea
            {...props}
            className={`${props.className} ${mono ? 'font-mono text-[0.9rem]' : ''}`}
            rows={rows}
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        )}
      </Field>
      {children}
      <FailureBanner failure={failure} />
      <Button type="submit" busy={busy}>
        {t('common.save')}
      </Button>
    </form>
  );
}

export const linesOf = lines;

export function DestinationControl({
  value,
  onChange,
  name,
}: ControlProps<ProjectChoices['destination']> & { name: string }): ReactNode {
  const { t } = useApp();
  return (
    <>
      <Choices legend={t('sending.destination')}>
        {(['both', 'private', 'public'] as const).map((item) => (
          <Choice
            key={item}
            type="radio"
            name={name}
            checked={value === item}
            onChange={() => {
              onChange(item);
            }}
            label={t(`sending.${item}`)}
          />
        ))}
      </Choices>
      {value === 'public' && (
        <Banner>
          <p>{t('sending.public.warning')}</p>
        </Banner>
      )}
    </>
  );
}

export function PreviewControl({ value, onChange }: ControlProps<boolean>): ReactNode {
  const { t } = useApp();
  return (
    <Choice
      type="checkbox"
      checked={value}
      onChange={onChange}
      label={t('sending.preview')}
      help={t('sending.preview.help')}
    />
  );
}

export function ConventionalControl({ value, onChange }: ControlProps<boolean>): ReactNode {
  const { t } = useApp();
  return (
    <Choice
      type="checkbox"
      checked={value}
      onChange={onChange}
      label={t('sending.conventional')}
      help={t('sending.conventional.help')}
    />
  );
}

export function SizeControl({ value, onChange }: ControlProps<number>): ReactNode {
  const { t } = useApp();
  const [text, setText] = useState(String(value));
  const wanted = Number(text);
  return (
    <Field label={t('sending.size')} help={t('sending.size.help')}>
      {(props) => (
        <input
          {...props}
          className={`${props.className} max-w-32`}
          type="number"
          min={1}
          max={100}
          step={1}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            const next = Number(event.target.value);
            if (Number.isInteger(next) && next >= 1 && next <= 100) onChange(next);
          }}
          onBlur={() => {
            // What is not a size was not saved: shows the one that is.
            if (wanted !== value) setText(String(value));
          }}
        />
      )}
    </Field>
  );
}

export function NotificationsControl({
  value,
  onChange,
}: ControlProps<ProjectChoices['notifications']>): ReactNode {
  const { t } = useApp();
  return (
    <Choices legend={t('notifications.when')}>
      {NOTIFIED.map((item) => (
        <Choice
          key={item}
          type="checkbox"
          checked={value[item]}
          onChange={(checked) => {
            onChange({ ...value, [item]: checked });
          }}
          label={t(`notifications.${item}`)}
        />
      ))}
    </Choices>
  );
}

const HOURS = [4, 8, 24, 48, 72, 168];

export function ReminderControl({ value, onChange }: ControlProps<number | null>): ReactNode {
  const { t } = useApp();
  const hours = [...new Set([...HOURS, ...(value === null ? [] : [value])])];
  return (
    <Field label={t('reminder.title')} help={t('reminder.help')}>
      {(props) => (
        <select
          {...props}
          className={`${props.className} max-w-xs`}
          value={value ?? ''}
          onChange={(event) => {
            const wanted = event.target.value;
            onChange(wanted === '' ? null : Number(wanted));
          }}
        >
          <option value="">{t('reminder.never')}</option>
          {hours
            .sort((a, b) => a - b)
            .map((count) => (
              <option key={count} value={count}>
                {t('reminder.hours', { count })}
              </option>
            ))}
        </select>
      )}
    </Field>
  );
}

/** A name and an e-mail, saved with a button. */
export function IdentityFields({
  value,
  required = true,
  help,
  onSave,
}: {
  value: Identity | null;
  /** false: leaving both empty means "none". */
  required?: boolean;
  help?: ReactNode;
  onSave: (value: Identity | null) => Promise<void>;
}): ReactNode {
  const { t, announce } = useApp();
  const [name, setName] = useState(value?.name ?? '');
  const [email, setEmail] = useState(value?.email ?? '');
  const { busy, failure, run } = useAction();
  const needed = required || name.trim() !== '' || email.trim() !== '';
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        run(async () => {
          await onSave(needed ? { name: name.trim(), email: email.trim() } : null);
          announce(t('common.saved'));
        });
      }}
    >
      {help !== undefined && <p className="max-w-[65ch] text-soft">{help}</p>}
      <Field label={t('settings.identity.name')}>
        {(props) => (
          <input
            {...props}
            required={needed}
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
            required={needed}
            maxLength={200}
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
        )}
      </Field>
      <FailureBanner failure={failure} />
      <Button type="submit" busy={busy}>
        {t('common.save')}
      </Button>
    </form>
  );
}
