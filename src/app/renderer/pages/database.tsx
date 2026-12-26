import { useState, type ReactNode } from 'react';
import type { DatabaseConfig } from '../../../core/database/config';
import type { DatabaseView } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import {
  Banner,
  Button,
  Choice,
  Choices,
  Dialog,
  FailureBanner,
  Field,
  Loading,
  Section,
} from '../ui';
import { size, when } from '../ui/format';
import { linesOf } from './controls';

const PORTS = { mysql: 3306, postgresql: 5432 } as const;

const EMPTY: DatabaseConfig = {
  engine: 'mysql',
  place: { kind: 'local', host: '127.0.0.1', port: PORTS.mysql },
  database: '',
  user: '',
  password: { from: 'stored' },
  tables: [],
  content: 'everything',
  limitMb: 100,
};

export function DatabaseSection({ id }: { id: string }): ReactNode {
  const { t } = useApp();
  const { data, failure, replace, reload } = useLoad(() => call('project.databaseView', { id }));
  const [editing, setEditing] = useState<DatabaseConfig>();
  const reading = useAction();
  const [found, setFound] = useState(true);
  const read = (): void => {
    reading.run(async () => {
      const [first] = await call('project.databaseFromEnv', { id });
      setFound(first !== undefined);
      if (!first) return;
      const { engine, host, port, database, user, passwordKey, file } = first;
      setEditing({
        ...EMPTY,
        engine,
        place: { kind: 'local', host, port },
        database,
        user,
        password: passwordKey === null ? { from: 'none' } : { from: 'env', file, key: passwordKey },
      });
    });
  };
  return (
    <Section title={t('db.title')}>
      <p className="max-w-[65ch] text-soft">{t('db.help')}</p>
      <FailureBanner failure={failure ?? reading.failure} />
      {!data && !failure && <Loading />}
      {data && !data.config && !editing && (
        <>
          <Banner>
            <p>{t('db.warning')}</p>
          </Banner>
          <p className="max-w-[65ch] text-soft">{t('db.env.help')}</p>
          {!found && <p role="status">{t('db.env.none')}</p>}
          <div className="flex flex-wrap gap-3">
            <Button icon="key" busy={reading.busy} onClick={read}>
              {t('db.env')}
            </Button>
            <Button
              onClick={() => {
                setEditing(EMPTY);
              }}
            >
              {t('db.manual')}
            </Button>
          </div>
        </>
      )}
      {data && editing && (
        <DatabaseForm
          id={id}
          first={editing}
          hasPassword={data.hasPassword}
          onClose={() => {
            setEditing(undefined);
          }}
          onSaved={(view) => {
            replace(view);
            setEditing(undefined);
          }}
        />
      )}
      {data?.config && !editing && (
        <Configured
          id={id}
          config={data.config}
          view={data}
          onChange={replace}
          onReload={reload}
          onEdit={() => {
            setEditing(data.config ?? EMPTY);
          }}
        />
      )}
    </Section>
  );
}

function Configured({
  id,
  config,
  view,
  onChange,
  onReload,
  onEdit,
}: {
  id: string;
  config: DatabaseConfig;
  view: DatabaseView;
  onChange: (view: DatabaseView) => void;
  onReload: () => void;
  onEdit: () => void;
}): ReactNode {
  const { t, language, announce } = useApp();
  const { busy, failure, run } = useAction();
  const restoring = useAction();
  const [file, setFile] = useState<string>();
  const [typed, setTyped] = useState('');
  const { database, place } = config;
  return (
    <>
      <p>
        {t('db.on', {
          name: database,
          place: place.kind === 'local' ? `${place.host}:${place.port}` : place.name,
        })}
      </p>
      <FailureBanner failure={failure} />
      <div className="flex flex-wrap gap-3">
        <Button
          icon="down"
          busy={busy}
          onClick={() => {
            run(async () => {
              onChange(await call('project.databaseExport', { id }));
              announce(t('db.exported'));
            });
          }}
        >
          {t('db.export')}
        </Button>
        <Button disabled={busy} onClick={onEdit}>
          {t('db.edit')}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            run(async () => {
              const input = { id, config: null, password: null };
              onChange(await call('project.database', input));
            });
          }}
        >
          {t('db.off')}
        </Button>
      </div>
      {view.exports.length > 0 && (
        <ul className="divide-y divide-line">
          {view.exports.map((item) => (
            <li key={item.path} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 font-mono text-[0.93rem] break-all">{item.path}</span>
              <span className="text-[0.93rem] text-soft">
                {size(item.size, language)}, {when(item.at, language)}
              </span>
              <Button
                className="ml-auto"
                aria-label={`${t('db.restore')} : ${item.path}`}
                onClick={() => {
                  setTyped('');
                  setFile(item.path);
                }}
              >
                {t('db.restore')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {file !== undefined && (
        <Dialog
          title={t('db.restore.title', { name: database })}
          confirm={t('db.restore')}
          look="danger"
          busy={restoring.busy}
          ready={typed === database}
          onClose={() => {
            setFile(undefined);
          }}
          onConfirm={() => {
            restoring.run(async () => {
              await call('project.databaseRestore', { id, file, confirmed: typed });
              setFile(undefined);
              announce(t('db.restored', { name: database }));
              onReload();
            });
          }}
        >
          <p>{t('db.restore.text', { name: database })}</p>
          <p>{t('db.restore.trust')}</p>
          <Field label={t('db.restore.type', { name: database })}>
            {(props) => (
              <input
                {...props}
                autoComplete="off"
                spellCheck={false}
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                }}
              />
            )}
          </Field>
          <FailureBanner failure={restoring.failure} />
        </Dialog>
      )}
    </>
  );
}

function DatabaseForm({
  id,
  first,
  hasPassword,
  onClose,
  onSaved,
}: {
  id: string;
  first: DatabaseConfig;
  hasPassword: boolean;
  onClose: () => void;
  onSaved: (view: DatabaseView) => void;
}): ReactNode {
  const { t } = useApp();
  const [config, setConfig] = useState(first);
  const [tables, setTables] = useState(first.tables.join('\n'));
  const [password, setPassword] = useState('');
  const containers = useLoad(() => call('database.containers'));
  const { busy, failure, run } = useAction();
  const { engine, place, password: secret } = config;
  const set = (change: Partial<DatabaseConfig>): void => {
    setConfig({ ...config, ...change });
  };
  const wanted = (): DatabaseConfig => ({ ...config, tables: linesOf(tables) });
  const save = (): Promise<DatabaseView> =>
    call('project.database', { id, config: wanted(), password: password === '' ? null : password });
  const known = containers.data ?? [];
  const placeName = place.kind === 'container' ? `${place.runtime} ${place.name}` : '';
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        run(async () => {
          onSaved(await save());
        });
      }}
    >
      <Field label={t('db.engine')}>
        {(props) => (
          <select
            {...props}
            className={`${props.className} max-w-xs`}
            value={engine}
            onChange={(event) => {
              const next = event.target.value as DatabaseConfig['engine'];
              const isUsual = place.kind === 'local' && place.port === PORTS[engine];
              set({
                engine: next,
                ...(isUsual ? { place: { ...place, port: PORTS[next] } } : {}),
              });
            }}
          >
            <option value="mysql">MySQL, MariaDB</option>
            <option value="postgresql">PostgreSQL</option>
          </select>
        )}
      </Field>
      <Choices legend={t('db.place')}>
        <Choice
          type="radio"
          name="place"
          checked={place.kind === 'local'}
          onChange={() => {
            set({ place: { kind: 'local', host: '127.0.0.1', port: PORTS[engine] } });
          }}
          label={t('db.place.local')}
          help={t('db.place.local.help')}
        />
        {(known.length > 0 || place.kind === 'container') && (
          <Choice
            type="radio"
            name="place"
            checked={place.kind === 'container'}
            onChange={() => {
              const [container] = known;
              if (container)
                set({
                  place: {
                    kind: 'container',
                    runtime: container.runtime,
                    name: container.name,
                  },
                });
            }}
            label={t('db.place.container')}
          />
        )}
      </Choices>
      {place.kind === 'local' ? (
        <div className="grid gap-4 min-[860px]:grid-cols-2">
          <Field label={t('db.host')}>
            {(props) => (
              <input
                {...props}
                required
                maxLength={255}
                value={place.host}
                onChange={(event) => {
                  set({ place: { ...place, host: event.target.value.trim() } });
                }}
              />
            )}
          </Field>
          <Field label={t('db.port')}>
            {(props) => (
              <input
                {...props}
                type="number"
                required
                min={1}
                max={65535}
                value={place.port}
                onChange={(event) => {
                  set({ place: { ...place, port: Number(event.target.value) } });
                }}
              />
            )}
          </Field>
        </div>
      ) : (
        <Field label={t('db.container')}>
          {(props) => (
            <select
              {...props}
              value={placeName}
              onChange={(event) => {
                const chosen = known.find(
                  ({ runtime, name }) => `${runtime} ${name}` === event.target.value,
                );
                if (chosen)
                  set({
                    place: { kind: 'container', runtime: chosen.runtime, name: chosen.name },
                  });
              }}
            >
              {!known.some(({ runtime, name }) => `${runtime} ${name}` === placeName) && (
                <option value={placeName}>{place.name}</option>
              )}
              {known.map(({ runtime, name, image }) => (
                <option key={`${runtime} ${name}`} value={`${runtime} ${name}`}>
                  {name} ({runtime}, {image})
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <div className="grid gap-4 min-[860px]:grid-cols-2">
        {(['database', 'user'] as const).map((key) => (
          <Field key={key} label={t(`db.${key}`)}>
            {(props) => (
              <input
                {...props}
                required
                maxLength={key === 'database' ? 64 : 128}
                autoComplete="off"
                spellCheck={false}
                value={config[key]}
                onChange={(event) => {
                  set({ [key]: event.target.value });
                }}
              />
            )}
          </Field>
        ))}
      </div>
      <Choices legend={t('db.password')}>
        {first.password.from === 'env' && (
          <Choice
            type="radio"
            name="password"
            checked={secret.from === 'env'}
            onChange={() => {
              set({ password: first.password });
            }}
            label={t('db.password.env', first.password)}
            help={t('db.password.env.help')}
          />
        )}
        <Choice
          type="radio"
          name="password"
          checked={secret.from === 'stored'}
          onChange={() => {
            set({ password: { from: 'stored' } });
          }}
          label={t('db.password.stored')}
        />
        <Choice
          type="radio"
          name="password"
          checked={secret.from === 'none'}
          onChange={() => {
            set({ password: { from: 'none' } });
          }}
          label={t('db.password.none')}
        />
      </Choices>
      {secret.from === 'stored' && (
        <Field
          label={t('db.password.value')}
          help={hasPassword ? t('db.password.keep') : undefined}
        >
          {(props) => (
            <input
              {...props}
              type="password"
              required={!hasPassword}
              maxLength={1000}
              autoComplete="off"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
              }}
            />
          )}
        </Field>
      )}
      <Choices legend={t('db.content')}>
        {(['everything', 'structure'] as const).map((content) => (
          <Choice
            key={content}
            type="radio"
            name="content"
            checked={config.content === content}
            onChange={() => {
              set({ content });
            }}
            label={t(`db.content.${content}`)}
          />
        ))}
      </Choices>
      <Field label={t('db.tables')} help={t('db.tables.help')}>
        {(props) => (
          <textarea
            {...props}
            className={`${props.className} font-mono text-[0.9rem]`}
            rows={4}
            spellCheck={false}
            value={tables}
            onChange={(event) => {
              setTables(event.target.value);
            }}
          />
        )}
      </Field>
      <Button
        busy={busy}
        onClick={(event) => {
          if (event.currentTarget.form?.reportValidity() !== true) return;
          run(async () => {
            await save();
            setTables((await call('project.databaseTables', { id })).join('\n'));
          });
        }}
      >
        {t('db.tables.list')}
      </Button>
      <Field label={t('db.limit')}>
        {(props) => (
          <input
            {...props}
            className={`${props.className} max-w-32`}
            type="number"
            required
            min={1}
            max={2000}
            value={config.limitMb}
            onChange={(event) => {
              set({ limitMb: Number(event.target.value) });
            }}
          />
        )}
      </Field>
      <FailureBanner failure={failure} />
      <div className="flex flex-wrap gap-3">
        <Button look="main" type="submit" busy={busy}>
          {t('common.save')}
        </Button>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}
