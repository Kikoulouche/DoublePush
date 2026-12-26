import { useState, type ReactNode } from 'react';
import type { Explanation } from '../../../core/projects/explain';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import { Banner, Button, FailureBanner, Field, Icon } from '../ui';

/** Tells where a file of a project would go, and which rule decides. */
export function ExplainFile({ id }: { id: string }): ReactNode {
  const { t } = useApp();
  const [path, setPath] = useState('');
  const [answer, setAnswer] = useState<Explanation>();
  const { busy, failure, run } = useAction();
  return (
    <div className="space-y-4">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setAnswer(undefined);
          run(async () => {
            setAnswer(await call('project.explain', { id, path }));
          });
        }}
      >
        <Field label={t('explain.path')} help={t('explain.help')}>
          {(props) => (
            <input
              {...props}
              className={`${props.className} font-mono text-[0.93rem]`}
              required
              maxLength={1000}
              spellCheck={false}
              value={path}
              onChange={(event) => {
                setPath(event.target.value);
              }}
            />
          )}
        </Field>
        <Button type="submit" busy={busy}>
          {t('explain.test')}
        </Button>
      </form>
      <FailureBanner failure={failure} />
      <div role="status">{answer && <Answer answer={answer} />}</div>
    </div>
  );
}

function Answer({ answer }: { answer: Explanation }): ReactNode {
  const { t } = useApp();
  const { public: publicSide, private: privateSide } = answer;
  return (
    <div className="space-y-4 rounded-box border border-line bg-surface p-5">
      <p className="font-mono break-all select-text">{answer.path}</p>
      <Side
        side="private"
        goes={privateSide.goes}
        why={t(`explain.private.${privateSide.reason}`, { rule: privateSide.rule ?? '' })}
      />
      {publicSide ? (
        <Side
          side="public"
          goes={publicSide.goes}
          why={t(`explain.public.${publicSide.reason}`, {
            rule: publicSide.rule ?? '',
            source: publicSide.source ?? '',
          })}
        />
      ) : (
        <p className="text-soft">{t('explain.public.none')}</p>
      )}
      {publicSide?.blocks === true && (
        <Banner tone="danger">
          <p>{t('explain.blocks')}</p>
        </Banner>
      )}
    </div>
  );
}

function Side({
  side,
  goes,
  why,
}: {
  side: 'private' | 'public';
  goes: boolean;
  why: string;
}): ReactNode {
  const { t } = useApp();
  return (
    <div className="space-y-0.5">
      <p className="flex flex-wrap items-center gap-x-3">
        <span
          className={`inline-flex items-center gap-1.5 font-semibold ${side === 'private' ? 'text-private' : 'text-public'}`}
        >
          <Icon name={side === 'private' ? 'lock' : 'globe'} />
          {t(`side.${side}`)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Icon name={goes ? 'check' : 'stop'} className={goes ? 'text-success' : 'text-soft'} />
          {t(goes ? 'explain.goes' : 'explain.stays')}
        </span>
      </p>
      <p className="text-soft">{why}</p>
    </div>
  );
}

/** From the settings of the application: the project has to be chosen first. */
export function ExplainAnywhere(): ReactNode {
  const { t } = useApp();
  const projects = useLoad(() => call('projects.list'));
  const [chosen, setChosen] = useState<string>();
  const id = chosen ?? projects.data?.[0]?.id;
  if (projects.data?.length === 0) return <p className="text-soft">{t('explain.noProject')}</p>;
  return (
    <>
      <FailureBanner failure={projects.failure} />
      {id !== undefined && (
        <>
          <Field label={t('explain.project')}>
            {(props) => (
              <select
                {...props}
                value={id}
                onChange={(event) => {
                  setChosen(event.target.value);
                }}
              >
                {projects.data?.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <ExplainFile key={id} id={id} />
        </>
      )}
    </>
  );
}
