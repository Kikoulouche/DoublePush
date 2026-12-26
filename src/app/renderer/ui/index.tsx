import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { Failure } from '../../shared/contract';
import type { ShortcutAction } from '../../shared/shortcuts';
import { useApp } from '../context';
import { Icon, type IconName } from './icons';

export { Icon, type IconName };

const BUTTONS = {
  main: 'bg-accent text-on-accent hover:brightness-110',
  plain: 'border border-edge text-ink hover:bg-raised',
  quiet: 'text-ink underline decoration-edge underline-offset-4 hover:decoration-ink',
  danger: 'border border-danger text-danger hover:bg-danger-ground',
};

export function Button({
  look = 'plain',
  icon,
  busy = false,
  shortcut,
  children,
  className = '',
  ...rest
}: {
  look?: keyof typeof BUTTONS;
  icon?: IconName;
  busy?: boolean;
  /** Told to those who point at the button, and to screen readers. */
  shortcut?: ShortcutAction;
} & ComponentProps<'button'>): ReactNode {
  const size = look === 'quiet' ? 'px-1 py-1' : 'px-4 py-2';
  const { settings } = useApp();
  const keys = shortcut === undefined ? '' : settings.shortcuts[shortcut];
  return (
    <button
      type="button"
      title={keys === '' ? undefined : keys}
      aria-keyshortcuts={keys === '' ? undefined : keys.replace('Ctrl', 'Control')}
      {...rest}
      disabled={rest.disabled === true || busy}
      className={`inline-flex items-center justify-center gap-2 rounded-dp font-semibold transition-[background-color,filter] disabled:opacity-60 ${size} ${BUTTONS[look]} ${className}`}
    >
      {busy ? <Spinner /> : icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export function Spinner(): ReactNode {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-[1em] flex-none animate-spin rounded-full border-2 border-current border-r-transparent"
    />
  );
}

export function Loading({ text }: { text?: string }): ReactNode {
  const { t } = useApp();
  return (
    <p role="status" className="flex items-center gap-3 py-8 text-soft">
      <Spinner />
      {text ?? t('common.loading')}
    </p>
  );
}

const TONES = {
  info: { box: 'border-line bg-surface', icon: 'info', mark: 'text-soft' },
  success: { box: 'border-line bg-surface', icon: 'check', mark: 'text-success' },
  danger: { box: 'border-danger bg-danger-ground', icon: 'alert', mark: 'text-danger' },
} as const;

export function Banner({
  tone = 'info',
  title,
  children,
  actions,
}: {
  tone?: keyof typeof TONES;
  title?: string;
  children?: ReactNode;
  actions?: ReactNode;
}): ReactNode {
  const { box, icon, mark } = TONES[tone];
  return (
    <div
      role={tone === 'danger' ? 'alert' : undefined}
      className={`flex gap-3 rounded-dp border px-4 py-3 ${box}`}
    >
      <Icon name={icon} className={`mt-[0.25em] ${mark}`} />
      <div className="min-w-0 flex-1 space-y-2">
        {title !== undefined && <p className="font-semibold">{title}</p>}
        {children}
        {actions !== undefined && <div className="flex flex-wrap gap-3 pt-1">{actions}</div>}
      </div>
    </div>
  );
}

/** Says what happened, what was kept, and what to do. */
export function FailureBanner({
  failure,
  actions,
}: {
  failure: Failure | null;
  actions?: ReactNode;
}): ReactNode {
  const { t } = useApp();
  if (!failure) return null;
  return (
    <Banner tone="danger" title={t(`error.${failure.code}.what`)} actions={actions}>
      <p>{t(`error.${failure.code}.do`)}</p>
      <TechnicalDetails text={failure.message} />
    </Banner>
  );
}

export function TechnicalDetails({ text }: { text: string }): ReactNode {
  const { t, advanced } = useApp();
  if (text === '') return null;
  return (
    <details open={advanced}>
      <summary className="w-fit text-soft">{t('common.details')}</summary>
      <p className="mt-1 font-mono text-[0.87rem] break-words whitespace-pre-wrap select-text">
        {text}
      </p>
    </details>
  );
}

export function Commands({ commands }: { commands: readonly string[] }): ReactNode {
  const { t, advanced } = useApp();
  if (!advanced || commands.length === 0) return null;
  return (
    <details>
      <summary className="w-fit text-soft">
        {t('common.commands', { count: commands.length })}
      </summary>
      <ol className="mt-2 max-h-72 space-y-1 overflow-auto rounded-dp bg-raised p-3 font-mono text-[0.8rem] select-text">
        {commands.map((command, index) => (
          <li key={index} className="break-all">
            {command}
          </li>
        ))}
      </ol>
    </details>
  );
}

const CONTROL =
  'w-full rounded-dp border border-edge bg-surface px-3 py-2 text-ink disabled:opacity-60';

export function Field({
  label,
  help,
  error,
  children,
}: {
  label: string;
  help?: ReactNode;
  error?: string | undefined;
  /** Receives what links the control to its label and help. */
  children: (props: {
    id: string;
    className: string;
    'aria-describedby': string | undefined;
    'aria-invalid': boolean | undefined;
  }) => ReactNode;
}): ReactNode {
  const id = useId();
  const described = help !== undefined || error !== undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block font-semibold">
        {label}
      </label>
      {children({
        id,
        className: CONTROL,
        'aria-describedby': described ? `${id}-help` : undefined,
        'aria-invalid': error === undefined ? undefined : true,
      })}
      {described && (
        <div id={`${id}-help`} className="space-y-1 text-[0.93rem] text-soft">
          {error !== undefined && <p className="text-danger">{error}</p>}
          {help !== undefined && <p>{help}</p>}
        </div>
      )}
    </div>
  );
}

/** A choice with its explanation. For checkboxes and radio buttons. */
export function Choice({
  type,
  name,
  checked,
  onChange,
  label,
  help,
}: {
  type: 'checkbox' | 'radio';
  name?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  help?: ReactNode;
}): ReactNode {
  const id = useId();
  return (
    <div className="flex gap-3">
      <input
        id={id}
        type={type}
        name={name}
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
        aria-describedby={help === undefined ? undefined : `${id}-help`}
        className="mt-[0.2em]"
      />
      <div className="min-w-0">
        <label htmlFor={id} className="cursor-pointer break-words">
          {label}
        </label>
        {help !== undefined && (
          <p id={`${id}-help`} className="text-[0.93rem] text-soft">
            {help}
          </p>
        )}
      </div>
    </div>
  );
}

export function Choices({
  legend,
  hidden = false,
  children,
}: {
  legend: string;
  /** A title just above already says the same: only for screen readers. */
  hidden?: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <fieldset className="space-y-3">
      <legend className={hidden ? 'sr-only' : 'mb-2 font-semibold'}>{legend}</legend>
      {children}
    </fieldset>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }): ReactNode {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-4 border-t border-line pt-6">
      <h2 id={id} className="text-[1.2rem]">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The title of a page. It takes the focus, so that a screen reader starts from there. */
export function PageTitle({ children }: { children: ReactNode }): ReactNode {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  return (
    <h1 ref={title} tabIndex={-1} className="min-w-0 text-[1.6rem] leading-tight break-words">
      {children}
    </h1>
  );
}

export function Dialog({
  title,
  children,
  confirm,
  look = 'main',
  busy = false,
  ready = true,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirm: string;
  look?: 'main' | 'danger';
  busy?: boolean;
  /** false: something must be chosen or typed first. */
  ready?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}): ReactNode {
  const { t } = useApp();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  // Closed while it is still in the page: this is what gives the focus back to the button used.
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(34rem,calc(100vw-3rem))] rounded-card border border-line bg-surface p-6 text-ink"
    >
      <h2 id={id} className="mb-3 text-[1.2rem]">
        {title}
      </h2>
      <div className="space-y-4">{children}</div>
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <Button onClick={onClose} autoFocus>
          {t('common.cancel')}
        </Button>
        <Button look={look} busy={busy} disabled={!ready} onClick={onConfirm}>
          {confirm}
        </Button>
      </div>
    </dialog>
  );
}

export function Tabs<T extends string>({
  label,
  tabs,
  current,
  onChange,
  children,
}: {
  label: string;
  tabs: readonly { id: T; label: string }[];
  current: T;
  onChange: (tab: T) => void;
  children: ReactNode;
}): ReactNode {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent): void => {
    const at = tabs.findIndex((tab) => tab.id === current);
    const last = tabs.length - 1;
    const targets: Record<string, number> = {
      ArrowRight: at === last ? 0 : at + 1,
      ArrowLeft: at === 0 ? last : at - 1,
      Home: 0,
      End: last,
    };
    const next = targets[event.key];
    const tab = next === undefined ? undefined : tabs[next];
    if (next === undefined || !tab) return;
    event.preventDefault();
    onChange(tab.id);
    list.current?.querySelectorAll('button')[next]?.focus();
  };
  return (
    <>
      <div
        ref={list}
        role="tablist"
        aria-label={label}
        onKeyDown={move}
        className="flex flex-wrap gap-x-6 border-b border-line"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${id}-${tab.id}`}
            aria-selected={tab.id === current}
            aria-controls={`${id}-panel`}
            tabIndex={tab.id === current ? 0 : -1}
            onClick={() => {
              onChange(tab.id);
            }}
            className={`-mb-px border-b-2 px-1 py-2 font-semibold ${tab.id === current ? 'border-accent text-ink' : 'border-transparent text-soft hover:text-ink'}`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${current}`}>
        {children}
      </div>
    </>
  );
}

/** A long list, a part at a time. */
export function LongList<T>({
  items,
  children,
  className,
  step = 200,
}: {
  items: readonly T[];
  children: (item: T) => ReactNode;
  className?: string;
  step?: number;
}): ReactNode {
  const { t } = useApp();
  const [shown, setShown] = useState(step);
  return (
    <>
      <ul className={className}>{items.slice(0, shown).map(children)}</ul>
      {items.length > shown && (
        <Button
          look="quiet"
          onClick={() => {
            setShown(shown + step);
          }}
        >
          {t('common.showMore', { count: items.length - shown })}
        </Button>
      )}
    </>
  );
}

/** Teal for public, amber for private: always with the icon, never as a decoration. */
export function LaneTitle({ side }: { side: 'private' | 'public' }): ReactNode {
  const { t } = useApp();
  const look =
    side === 'private' ? 'bg-private-ground text-private' : 'bg-public-ground text-public';
  return (
    <h2 className={`flex items-center gap-2 rounded-lane px-3 py-1.5 ${look}`}>
      <Icon name={side === 'private' ? 'lock' : 'globe'} />
      {t(`side.${side}`)}
    </h2>
  );
}

export function Branch({ name }: { name: string }): ReactNode {
  return (
    <code className="rounded-chip bg-raised px-2 py-0.5 font-mono text-[0.87rem]">{name}</code>
  );
}
