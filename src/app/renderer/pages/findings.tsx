import { useState, type ReactNode } from 'react';
import { describePlace, describeReason } from '../../../core/security/report';
import type { Finding } from '../../../core/security/findings';
import type { Remedy } from '../../../core/security/remedy';
import type { FindingView } from '../../shared/contract';
import { useApp } from '../context';
import { Button, Dialog, LongList } from '../ui';

/** Where, and why. The value itself is never known here. */
export function FindingLine({ finding }: { finding: Finding }): ReactNode {
  const { language } = useApp();
  return (
    <p>
      <span className="font-mono text-[0.93rem] break-all">{describePlace(finding, language)}</span>
      <span className="text-soft"> — </span>
      {describeReason(finding, language)}
    </p>
  );
}

export function FindingList({
  findings,
  onAccept,
}: {
  findings: readonly Finding[];
  onAccept?: (finding: Finding) => void;
}): ReactNode {
  return (
    <FindingsWithRemedies
      findings={findings.map((finding) => ({ finding, remedies: onAccept ? ['accept'] : [] }))}
      busy={false}
      onRemedy={(finding) => onAccept?.(finding)}
    />
  );
}

export function FindingsWithRemedies({
  findings,
  busy,
  onRemedy,
}: {
  findings: readonly FindingView[];
  busy: boolean;
  onRemedy: (finding: Finding, remedy: Remedy) => void;
}): ReactNode {
  const { t, language } = useApp();
  const [doubted, setDoubted] = useState<Finding>();
  return (
    <>
      <LongList items={findings} step={50} className="space-y-3">
        {({ finding, remedies }) => {
          const { place } = finding;
          const commit = 'commit' in place ? place.commit : undefined;
          const main = remedies.find((remedy) => remedy !== 'accept');
          return (
            <li key={finding.fingerprint} className="space-y-1.5 border-t border-line pt-3">
              <FindingLine finding={finding} />
              {commit !== undefined && remedies.length > 0 && (
                <p className="text-soft">{t('blocked.inCommit', { commit: commit.slice(0, 7) })}</p>
              )}
              {main && <p className="text-soft">{t(`remedy.${main}.help`)}</p>}
              {remedies.length > 0 && (
                <div className="flex flex-wrap items-center gap-3">
                  {main && (
                    <Button
                      disabled={busy}
                      onClick={() => {
                        onRemedy(finding, main);
                      }}
                    >
                      {t(`remedy.${main}`)}
                    </Button>
                  )}
                  <Button
                    look="quiet"
                    disabled={busy}
                    onClick={() => {
                      setDoubted(finding);
                    }}
                  >
                    {t('remedy.accept')}
                  </Button>
                </div>
              )}
            </li>
          );
        }}
      </LongList>
      {doubted && (
        <Dialog
          title={t('remedy.accept.title')}
          confirm={t('remedy.accept.confirm')}
          look="danger"
          onClose={() => {
            setDoubted(undefined);
          }}
          onConfirm={() => {
            onRemedy(doubted, 'accept');
            setDoubted(undefined);
          }}
        >
          <p className="break-words">
            {t('remedy.accept.text', {
              where: describePlace(doubted, language),
              why: describeReason(doubted, language),
            })}
          </p>
        </Dialog>
      )}
    </>
  );
}
