import { createContext, use, useCallback, useEffect, useRef, useState } from 'react';
import type { TextKey, PluralKey, Values, Language } from '../../i18n';
import type { Failure, StartInfo } from '../shared/contract';
import type { Settings, SettingsChange, ThemeFile } from '../shared/schema';
import type { SectionName } from '../shared/settings';
import type { ShortcutAction } from '../shared/shortcuts';
import { failureOf } from './api';

/** The categories of the settings page. */
export type PageSection = SectionName | 'accounts' | 'profile';

export type Tab = 'changes' | 'private' | 'history' | 'versions' | 'settings';

export type Route =
  | { page: 'projects' }
  | { page: 'add' }
  | { page: 'recover' }
  | { page: 'group' }
  | {
      page: 'project';
      id: string;
      name: string;
      tab: Tab;
      /** Just recovered: its dependencies are not installed. */
      recovered?: boolean;
    }
  | { page: 'connect'; id: string; name: string }
  | { page: 'journal' }
  | { page: 'settings'; section?: PageSection };

export type Translate = (key: TextKey | PluralKey, values?: Values) => string;

export interface AppContext {
  start: StartInfo;
  settings: Settings;
  language: Language;
  advanced: boolean;
  t: Translate;
  go: (route: Route) => void;
  save: (change: SettingsChange) => Promise<void>;
  /** After a method that changed the settings by itself. */
  adopt: (settings: Settings) => void;
  /** Shows a theme that is not saved. null: back to the one of the settings. */
  tryTheme: (theme: ThemeFile | null) => void;
  /** What each shortcut does on the page that is open. */
  bindings: Map<ShortcutAction, () => void>;
  /** Shown for a while, and read by screen readers. */
  announce: (text: string) => void;
}

export const Context = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const context = use(Context);
  if (!context) throw new Error('Outside of the application.');
  return context;
}

/** Gives a shortcut something to do while this part of the page is there. */
export function useShortcut(action: ShortcutAction, run: () => void, active = true): void {
  const { bindings } = useApp();
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    if (!active) return undefined;
    const binding = (): void => {
      latest.current();
    };
    bindings.set(action, binding);
    return () => {
      if (bindings.get(action) === binding) bindings.delete(action);
    };
  }, [bindings, action, active]);
}

export interface Action {
  busy: boolean;
  failure: Failure | null;
  clear: () => void;
  /** Runs an operation. Its failure is kept to be shown, unless `onFailure` deals with it. */
  run: (operation: () => Promise<void>, onFailure?: (failure: Failure) => boolean) => void;
}

export function useAction(): Action {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback<Action['run']>((operation, onFailure) => {
    setBusy(true);
    setFailure(null);
    operation()
      .catch((error: unknown) => {
        const found = failureOf(error);
        if (alive.current && !onFailure?.(found)) setFailure(found);
      })
      .finally(() => {
        if (alive.current) setBusy(false);
      });
  }, []);
  const clear = useCallback(() => {
    setFailure(null);
  }, []);
  return { busy, failure, clear, run };
}

/** Loads something when the page opens, and again on demand. */
export function useLoad<T>(load: () => Promise<T>): {
  data: T | undefined;
  failure: Failure | null;
  loading: boolean;
  reload: () => void;
  replace: (data: T) => void;
} {
  const [data, setData] = useState<T>();
  const { busy, failure, run } = useAction();
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  const turn = useRef(0);
  const reload = useCallback(() => {
    turn.current += 1;
    const mine = turn.current;
    run(async () => {
      const loaded = await latest.current();
      // A newer answer must not be replaced by an older one.
      if (mine === turn.current) setData(() => loaded);
    });
  }, [run]);
  useEffect(reload, [reload]);
  const replace = useCallback((next: T) => {
    turn.current += 1;
    setData(() => next);
  }, []);
  return { data, failure, loading: busy, reload, replace };
}
