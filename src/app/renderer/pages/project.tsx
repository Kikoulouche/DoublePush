import { useEffect, useState, type ReactNode } from 'react';
import { call } from '../api';
import { useAction, useApp, useLoad, useShortcut, type Tab } from '../context';
import { Banner, Branch, Button, FailureBanner, Loading, PageTitle, Tabs } from '../ui';
import { ChangesTab } from './changes';
import { HistoryTab } from './history';
import { PrivateFilesTab } from './privateFiles';
import { ProjectSettingsTab, Removal } from './projectSettings';
import { SideStatus } from './projects';
import { VersionsTab } from './versions';
import { Installers } from './receive';

export function ProjectPage({
  id,
  name,
  tab: first,
  recovered,
}: {
  id: string;
  name: string;
  tab: Tab;
  recovered: boolean;
}): ReactNode {
  const { t, go, settings } = useApp();
  const { data, failure, loading, reload, replace } = useLoad(() => call('project.open', { id }));
  const [tab, setTab] = useState<Tab>(first);
  const folder = useAction();

  const open = (what: 'folder' | 'editor' | 'terminal'): void => {
    folder.run(async () => {
      if (what === 'folder') await call('project.folder', { id });
      else await call('project.tool', { id, kind: what });
    });
  };
  useShortcut('refresh', reload);
  useShortcut('folder', () => {
    open('folder');
  });
  useShortcut(
    'editor',
    () => {
      open('editor');
    },
    settings.editor !== null,
  );
  useShortcut(
    'terminal',
    () => {
      open('terminal');
    },
    settings.terminal !== null,
  );

  // Files change in other programs.
  useEffect(() => {
    addEventListener('focus', reload);
    return () => {
      removeEventListener('focus', reload);
    };
  }, [reload]);

  return (
    <>
      <Button
        look="quiet"
        icon="back"
        onClick={() => {
          go({ page: 'projects' });
        }}
      >
        {t('project.back')}
      </Button>
      {!data && loading && <Loading />}
      {!data && failure && (
        <>
          <PageTitle>{name}</PageTitle>
          <FailureBanner
            failure={failure}
            actions={<Button onClick={reload}>{t('common.tryAgain')}</Button>}
          />
          <Removal id={id} name={name} replacedGit={false} />
        </>
      )}
      {data && (
        <>
          <header className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <PageTitle>{data.name}</PageTitle>
              <Branch name={data.branch} />
              <div className="ml-auto flex flex-wrap gap-3">
                <Button
                  icon="folder"
                  shortcut="folder"
                  onClick={() => {
                    open('folder');
                  }}
                >
                  {t('project.folder')}
                </Button>
                {(['editor', 'terminal'] as const).map(
                  (tool) =>
                    settings[tool] !== null && (
                      <Button
                        key={tool}
                        icon="external"
                        shortcut={tool}
                        onClick={() => {
                          open(tool);
                        }}
                      >
                        {t(`tools.open.${tool}`)}
                      </Button>
                    ),
                )}
                <Button icon="refresh" shortcut="refresh" busy={loading} onClick={reload}>
                  {t('common.refresh')}
                </Button>
              </div>
            </div>
            <p className="font-mono text-[0.87rem] break-all text-soft">{data.root}</p>
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <SideStatus side="private" view={data.private} />
              <SideStatus side="public" view={data.public} />
            </div>
          </header>
          <FailureBanner failure={folder.failure ?? failure} />
          {data.hookRepaired && (
            <Banner>
              <p>{t('project.hookRepaired')}</p>
            </Banner>
          )}
          {recovered && <Installers id={id} />}
          <Tabs
            label={t('project.tabs')}
            current={tab}
            onChange={setTab}
            tabs={[
              { id: 'changes', label: t('project.tab.changes') },
              { id: 'private', label: t('project.tab.private') },
              { id: 'history', label: t('project.tab.history') },
              ...(data.public === null
                ? []
                : [{ id: 'versions' as const, label: t('project.tab.versions') }]),
              { id: 'settings', label: t('project.tab.settings') },
            ]}
          >
            {tab === 'changes' && (
              <ChangesTab project={data} onChange={replace} onReload={reload} />
            )}
            {tab === 'private' && <PrivateFilesTab id={id} />}
            {tab === 'history' && <HistoryTab id={id} hasPublic={data.public !== null} />}
            {tab === 'versions' && data.public !== null && <VersionsTab project={data} />}
            {tab === 'settings' && <ProjectSettingsTab project={data} onChange={replace} />}
          </Tabs>
        </>
      )}
    </>
  );
}
