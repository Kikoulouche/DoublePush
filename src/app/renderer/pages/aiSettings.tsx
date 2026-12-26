import { useState, type ReactNode } from 'react';
import { isThisMachine } from '../../shared/address';
import type { AiSettings as Ai } from '../../shared/schema';
import { call } from '../api';
import { useAction, useApp } from '../context';
import { Banner, Button, Choice, Dialog, FailureBanner, Field } from '../ui';
import { Setting } from './search';

export function AiSettings(): ReactNode {
  const { t, settings, save } = useApp();
  const { ai } = settings;
  const [url, setUrl] = useState(ai.url);
  const [instructions, setInstructions] = useState(ai.instructions);
  const [models, setModels] = useState<string[]>();
  const [asking, setAsking] = useState(false);
  const saving = useAction();
  const looking = useAction();
  const change = (next: Partial<Ai>): void => {
    saving.run(() => save({ ai: { ...ai, ...next } }));
  };
  const isFar = !isThisMachine(ai.url);
  const isRefused = isFar && ai.accepted !== ai.url;
  const known = models ?? [];
  return (
    <>
      <FailureBanner failure={saving.failure} />
      <Setting words={['ai.enabled', 'ai.enabled.help']}>
        <Choice
          type="checkbox"
          checked={ai.enabled}
          onChange={(enabled) => {
            change({ enabled });
          }}
          label={t('ai.enabled')}
          help={t('ai.enabled.help')}
        />
        <p className="max-w-[65ch] text-soft">{t('ai.what')}</p>
      </Setting>
      <Setting words={['ai.url', 'ai.url.help', 'ai.model']}>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const wanted = url.trim().replace(/\/+$/, '');
            setUrl(wanted);
            setModels(undefined);
            if (isThisMachine(wanted) || wanted === ai.accepted) change({ url: wanted });
            else setAsking(true);
          }}
        >
          <Field label={t('ai.url')} help={t('ai.url.help')}>
            {(props) => (
              <input
                {...props}
                className={`${props.className} font-mono`}
                type="url"
                required
                maxLength={300}
                pattern="https?://[^\s\/@]+(\/[^\s@?#]*)?"
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                }}
              />
            )}
          </Field>
          <Button type="submit" busy={saving.busy}>
            {t('common.save')}
          </Button>
        </form>
        {isFar && (
          <Banner tone="danger" title={t('ai.remote.title')}>
            <p>{t('ai.remote.text', { url: ai.url })}</p>
          </Banner>
        )}
        <Field label={t('ai.model')} help={ai.enabled ? undefined : t('ai.model.off')}>
          {(props) => (
            <select
              {...props}
              className={`${props.className} max-w-md`}
              disabled={!ai.enabled}
              value={ai.model}
              onChange={(event) => {
                change({ model: event.target.value });
              }}
            >
              <option value="">{t('ai.model.none')}</option>
              {ai.model !== '' && !known.includes(ai.model) && <option>{ai.model}</option>}
              {known.map((model) => (
                <option key={model}>{model}</option>
              ))}
            </select>
          )}
        </Field>
        <FailureBanner failure={looking.failure} />
        {models?.length === 0 && <p className="text-soft">{t('ai.models.empty')}</p>}
        <Button
          icon="refresh"
          busy={looking.busy}
          disabled={!ai.enabled || isRefused}
          onClick={() => {
            looking.run(async () => {
              setModels(await call('ai.models'));
            });
          }}
        >
          {t('ai.models')}
        </Button>
      </Setting>
      <Setting words={['ai.language', 'ai.style', 'ai.instructions', 'ai.timeout']}>
        <Field label={t('ai.language')}>
          {(props) => (
            <select
              {...props}
              className={`${props.className} max-w-xs`}
              value={ai.language}
              onChange={(event) => {
                change({ language: event.target.value as Ai['language'] });
              }}
            >
              <option value="interface">{t('ai.language.interface')}</option>
              <option value="fr" lang="fr">
                Français
              </option>
              <option value="en" lang="en">
                English
              </option>
            </select>
          )}
        </Field>
        <Field label={t('ai.style')}>
          {(props) => (
            <select
              {...props}
              className={`${props.className} max-w-xs`}
              value={ai.style}
              onChange={(event) => {
                change({ style: event.target.value as Ai['style'] });
              }}
            >
              {(['simple', 'detailed', 'conventional'] as const).map((style) => (
                <option key={style} value={style}>
                  {t(`ai.style.${style}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('ai.timeout')}>
          {(props) => (
            <select
              {...props}
              className={`${props.className} max-w-xs`}
              value={ai.timeout}
              onChange={(event) => {
                change({ timeout: Number(event.target.value) });
              }}
            >
              {[...new Set([30, 60, 120, 300, 600, ai.timeout])]
                .sort((a, b) => a - b)
                .map((count) => (
                  <option key={count} value={count}>
                    {t('ai.timeout.seconds', { count })}
                  </option>
                ))}
            </select>
          )}
        </Field>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            change({ instructions: instructions.trim() });
          }}
        >
          <Field label={t('ai.instructions')} help={t('ai.instructions.help')}>
            {(props) => (
              <textarea
                {...props}
                rows={3}
                maxLength={2000}
                value={instructions}
                onChange={(event) => {
                  setInstructions(event.target.value);
                }}
              />
            )}
          </Field>
          <Button
            type="submit"
            busy={saving.busy}
            aria-label={`${t('common.save')} : ${t('ai.instructions')}`}
          >
            {t('common.save')}
          </Button>
        </form>
      </Setting>
      {asking && (
        <Dialog
          title={t('ai.remote.title')}
          confirm={t('ai.remote.accept')}
          look="danger"
          busy={saving.busy}
          onClose={() => {
            setAsking(false);
            setUrl(ai.url);
          }}
          onConfirm={() => {
            change({ url, accepted: url });
            setAsking(false);
          }}
        >
          <p>{t('ai.remote.text', { url })}</p>
          {url.startsWith('http:') && <p>{t('ai.remote.plain')}</p>}
        </Dialog>
      )}
    </>
  );
}
