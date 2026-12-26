import { createContext, use, useCallback, useEffect, useRef, useState } from 'react';
import type { TextKey, PluralKey, Values, Language } from '../../i18n';
import type { Failure, Settings, StartInfo } from '../shared/contract';
import { failureOf } from './api';

export type Tab = 'changes' | 'private' | 'history' | 'settings';

export type Route =
  | { page: 'projects' }
  | { page: 'add' }
  | { page: 'recover' }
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
  | { page: 'settings' };

export type Translate = (key: TextKey | PluralKey, values?: Values) => string;

export interface AppContext {
  start: StartInfo;
  settings: Settings;
  language: Language;
  advanced: boolean;
  t: Translate;
  go: (route: Route) => void;
  save: (change: Partial<Omit<Settings, 'version'>>) => Promise<void>;
  /** Shown for a while, and read by screen readers. */
  announce: (text: string) => void;
}

export const Context = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const context = use(Context);
  if (!context) throw new Error('Outside of the application.');
  return context;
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
