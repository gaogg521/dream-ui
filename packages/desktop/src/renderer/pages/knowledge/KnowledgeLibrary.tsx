import { ipcBridge } from '@/common';
import { isNativeDialogAvailable } from '@/common/adapter/ipcBridge';
import React, { useEffect, useMemo, useState } from 'react';
import { Button, Dropdown, Input, Message, Menu, Select, Table, Tabs, Tag, Tooltip } from '@arco-design/web-react';
import {
  Add,
  BookOpen,
  FileText,
  FolderOpen,
  FolderClose,
  History,
  LinkOne,
  Search,
  Upload,
  People,
  ArrowRight,
  More,
  Brain,
} from '@icon-park/react';
import { useTranslation } from 'react-i18next';
import type { RagLibraryProps } from '../superAssistant/registries/RagSection';
import type { RagDocumentEntry } from '@/common/types/devops/devopsTypes';
import styles from './KnowledgeLibrary.module.css';
import LibraryGuide, { type GuideId } from './guides/LibraryGuide';
import SaveAsMemoryButton from './attach/SaveAsMemoryButton';
import LibraryMemorySpace from './LibraryMemorySpace';
import LibraryFileIcon from './shared/LibraryFileIcon';
import { isEnterpriseRemoteActive } from '@/common/adapter/enterpriseMode';
import { useLibrarySidebar } from './useLibrarySidebar';

type View = 'recent' | 'search' | 'personal' | 'team';

const OFFICE_FILE = /\.(docx?|xlsx?|pptx?|odt|ods|odp)$/i;

const isSourceOnly = (doc: RagDocumentEntry) =>
  doc.status === 'ready' && doc.chunkCount === 0 && Boolean(doc.filePath?.startsWith('rag-source:'));

const readVisits = (): Record<string, number> => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem('knowledge-library-visits') ?? '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(
      Object.entries(stored).filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
    );
  } catch {
    return {};
  }
};

const KnowledgeLibrary: React.FC<RagLibraryProps> = ({
  isEnterprise = true,
  documentView: suppliedDocumentView,
  activeDocument,
  libraries,
  libraryId,
  onLibraryChange: selectLibrary,
  onCreateLibrary,
  onCreateFolder,
  rows,
  readOnlyLibrary,
  loading,
  importing,
  importProgress,
  onCancelImport,
  onCreate,
  onImport,
  onLink,
  onOpen,
  onAddToConversation,
  onRefresh,
  settings,
  search,
  columns,
}) => {
  const { t, i18n } = useTranslation();
  const label = (key: string) => t(`common.knowledgeLibrary.${key}`);
  const sidebar = useLibrarySidebar(libraries.map((item) => item.name));
  useEffect(() => {
    const refresh = () => onRefresh();
    window.addEventListener('one-library-changed', refresh);
    return () => window.removeEventListener('one-library-changed', refresh);
  }, [onRefresh]);
  const [guide, setGuide] = useState<GuideId | null>(null);
  // The assistant's own memory, shown in the document pane like a guide is. Its files live on this
  // computer, so it is offered in the desktop app only.
  const [memorySpace, setMemorySpace] = useState(false);
  const onLibraryChange = (id?: string) => {
    setGuide(null);
    setMemorySpace(false);
    selectLibrary(id);
  };
  useEffect(() => {
    setGuide(null);
    setMemorySpace(false);
  }, [libraryId, suppliedDocumentView]);
  // Office originals open in the offline engine, whose boot is half of every open: start it while the user is
  // still choosing, and drop the idle engine when they leave the library.
  const prewarmOffice = rows.some((row) => OFFICE_FILE.test(row.title)) && !suppliedDocumentView;
  useEffect(() => {
    if (prewarmOffice && !isEnterpriseRemoteActive()) void window.__offlineOffice?.prewarm().catch(() => {});
  }, [prewarmOffice]);
  useEffect(() => () => void window.__offlineOffice?.releasePrewarm().catch(() => {}), []);
  const documentView =
    suppliedDocumentView ||
    (guide ? (
      <LibraryGuide id={guide} onClose={() => setGuide(null)} />
    ) : memorySpace ? (
      <LibraryMemorySpace enterprise={isEnterpriseRemoteActive()} onLibraryChanged={onRefresh} />
    ) : undefined);
  const [view, setView] = useState<View>('recent');
  const [tab, setTab] = useState('all');
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<{ query: string; ids: Set<string> }>({ query: '', ids: new Set() });
  const searchPending = Boolean(query.trim()) && matches.query !== query.trim();
  useEffect(() => {
    const term = query.trim();
    if (!term) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      ipcBridge.oneDevops.filterRagDocuments
        .invoke({ query: term })
        .then((documents) => {
          if (!cancelled) setMatches({ query: term, ids: new Set(documents.map((doc) => doc.id)) });
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setMatches({ query: term, ids: new Set() });
            Message.error(String(error));
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, rows]);

  const [kind, setKind] = useState('all');
  const [guides, setGuides] = useState(() => {
    try {
      return localStorage.getItem('knowledge-library-guides-dismissed') !== '1';
    } catch {
      return true;
    }
  });
  const dismissGuides = () => {
    setGuides(false);
    try {
      localStorage.setItem('knowledge-library-guides-dismissed', '1');
    } catch {
      // Still dismiss the panel for this visit when storage is unavailable.
    }
  };
  const [visits, setVisits] = useState<Record<string, number>>(readVisits);
  useEffect(() => {
    try {
      localStorage.setItem('knowledge-library-visits', JSON.stringify(visits));
    } catch {
      /* Storage may be unavailable. */
    }
  }, [visits]);
  const libraryPersonal = (id?: string) => libraries.find((item) => item.id === id)?.scope === 'personal';
  const personal = (row: RagDocumentEntry) => !isEnterprise || row.scope === 'personal';
  const open = (row: RagDocumentEntry) => {
    sidebar.navigate();
    setVisits((previous) => ({ ...previous, [row.id]: Date.now() }));
    onOpen(row);
  };
  const data = useMemo(
    () =>
      rows
        .filter((row) => {
          if (libraryId && (row.libraryId ?? 'oraglib_default') !== libraryId) return false;
          const scope =
            view === 'personal' || (view === 'recent' && tab === 'personal')
              ? personal(row)
              : view === 'team' || (view === 'recent' && tab === 'team')
                ? !personal(row)
                : true;
          return (
            scope &&
            (!query.trim() || (matches.query === query.trim() && matches.ids.has(row.id))) &&
            (kind === 'all' ||
              (kind === 'sourceOnly'
                ? isSourceOnly(row)
                : row.status === kind && !(kind === 'ready' && isSourceOnly(row))))
          );
        })
        .toSorted((a, b) => (visits[b.id] ?? b.createdAt) - (visits[a.id] ?? a.createdAt)),
    [rows, view, tab, query, matches, kind, visits, isEnterprise, libraryId]
  );
  const menu = (
    <Menu
      onClickMenuItem={(key) => {
        if (key === 'create') onCreate('markdown', view === 'personal' || libraryPersonal(libraryId) || !isEnterprise);
        if (key === 'table') onCreate('csv', view === 'personal' || libraryPersonal(libraryId) || !isEnterprise);
        if (key === 'import') onImport(view === 'personal' || libraryPersonal(libraryId) || !isEnterprise);
        if (key === 'link') onLink(view === 'personal' || libraryPersonal(libraryId) || !isEnterprise);
      }}
    >
      <Menu.Item key='create' disabled={readOnlyLibrary}>
        <span className={styles.menuItem}>
          <LibraryFileIcon title='.md' size={18} /> {label('newDocument')} (.md)
        </span>
      </Menu.Item>
      <Menu.Item key='table' disabled={readOnlyLibrary}>
        <span className={styles.menuItem}>
          <LibraryFileIcon title='.csv' size={18} /> {label('newTable')}
        </span>
      </Menu.Item>
      <Menu.Item
        key='folder'
        onClick={() => onCreateFolder(view === 'personal' || libraryPersonal(libraryId) || !isEnterprise)}
      >
        <span className={styles.menuItem}>
          <FolderClose theme='filled' className={styles.folderIcon} /> {label('newFolder')}
        </span>
      </Menu.Item>
      <Menu.Item key='import' disabled={readOnlyLibrary} className={styles.menuSectionStart}>
        <span className={styles.menuItem}>
          <Upload /> {label('import')}
        </span>
      </Menu.Item>
      <Menu.Item key='link' disabled={readOnlyLibrary}>
        <span className={styles.menuItem}>
          <LinkOne /> {label('addLink')}
        </span>
      </Menu.Item>
    </Menu>
  );
  // Whether the pane shows the library itself, as opposed to a document, a guide or the memory space:
  // only then does a view or a space in the sidebar count as selected.
  const browsing = !memorySpace && !guide && !suppliedDocumentView;
  const nav = (id: View, icon: React.ReactNode) => (
    <Button
      type='text'
      className={view === id && browsing && !libraryId ? styles.active : ''}
      icon={icon}
      onClick={() => {
        onLibraryChange(undefined);
        setView(id);
        setQuery('');
      }}
    >
      {label(id)}
    </Button>
  );
  const treeFile = (row: RagDocumentEntry) => (
    <div key={row.id} className={styles.treeRow}>
      <Button
        aria-label={row.title}
        aria-current={activeDocument?.id === row.id ? 'page' : undefined}
        type='text'
        icon={<LibraryFileIcon title={row.title} mimeType={row.mimeType} filePath={row.filePath} size={16} />}
        onClick={() => open(row)}
        title={row.title}
      >
        <span className={styles.treeFileTitle}>{row.title}</span>
        {isEnterpriseRemoteActive() && row.scope !== 'personal' && (
          <Tag size='small'>{t('common.superAssistant.companyTag')}</Tag>
        )}
      </Button>
      {onAddToConversation && (
        <Dropdown
          trigger='click'
          position='br'
          droplist={
            <Menu
              onClickMenuItem={(key) => {
                if (key === 'open') open(row);
                else onAddToConversation([row]);
              }}
            >
              <Menu.Item key='open'>{label('read')}</Menu.Item>
              <Menu.Item key='add'>{label('addToConversation')}</Menu.Item>
            </Menu>
          }
        >
          <Button
            type='text'
            size='mini'
            className={styles.treeMore}
            icon={<More />}
            aria-label={t('common.superAssistant.registries.colActions')}
          />
        </Dropdown>
      )}
    </div>
  );
  // Preview five recently edited documents per ownership group; selected paths stay complete.
  const sidebarRows =
    libraryId || activeDocument
      ? rows
      : [true, false].flatMap((scope) =>
          rows
            .filter((row) => personal(row) === scope)
            .toSorted((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt) || a.id.localeCompare(b.id))
            .slice(0, 5)
        );
  const tree = (isPersonal: boolean) =>
    sidebarRows.filter((row) => personal(row) === isPersonal).map((row) => treeFile(row));
  const pathIds = new Set<string>();
  let cursor = activeDocument?.libraryId ?? libraryId;
  while (cursor && !pathIds.has(cursor)) {
    pathIds.add(cursor);
    cursor = libraries.find((item) => item.id === cursor)?.parentId ?? undefined;
  }
  if (!libraryId && !activeDocument)
    for (const row of sidebarRows) {
      const seen = new Set<string>();
      let parent = row.libraryId ?? 'oraglib_default';
      while (parent && !seen.has(parent)) {
        seen.add(parent);
        pathIds.add(parent);
        parent = libraries.find((item) => item.id === parent)?.parentId ?? '';
      }
    }
  const folders = (parentId: string | null, personalScope: boolean, depth = 0): React.ReactNode =>
    depth > 16
      ? null
      : libraries
          .filter((item) => (item.parentId ?? null) === parentId && (item.scope === 'personal') === personalScope)
          .map((library) => (
            <React.Fragment key={library.id}>
              <Button
                type='text'
                className={libraryId === library.id ? styles.active : ''}
                icon={
                  library.kind === 'folder' ? (
                    <FolderClose theme='filled' className={styles.folderIcon} />
                  ) : (
                    <BookOpen />
                  )
                }
                onClick={() => {
                  sidebar.navigate();
                  onLibraryChange(library.id);
                  setView(personalScope ? 'personal' : 'team');
                }}
                title={library.name}
              >
                {library.name}
              </Button>
              {pathIds.has(library.id) && (
                <div className={styles.nested}>
                  {folders(library.id, personalScope, depth + 1)}
                  {sidebarRows
                    .filter(
                      (row) => (row.libraryId ?? 'oraglib_default') === library.id && personal(row) === personalScope
                    )
                    .map((row) => treeFile(row))}
                </div>
              )}
            </React.Fragment>
          ));
  const tableColumns = [
    {
      title: label('name'),
      width: '40%',
      render: (_: unknown, row: RagDocumentEntry) => (
        <Button
          type='text'
          className={styles.document}
          aria-label={row.title}
          title={row.title}
          icon={<LibraryFileIcon title={row.title} mimeType={row.mimeType} filePath={row.filePath} size={16} />}
          onClick={() => open(row)}
        >
          <span className={styles.documentTitle}>{row.title}</span>
          {row.status === 'error' && (
            <Tag size='small' color='red' title={row.lastError || label('error')}>
              {label('error')}
            </Tag>
          )}
          {row.status === 'pending' && <Tag size='small'>{label('pending')}</Tag>}
          {row.status === 'ready' && row.chunkCount === 0 && row.filePath?.startsWith('rag-source:') && (
            <Tag size='small' title={label('sourceOnlyStatus')}>
              {label('sourceOnly')}
            </Tag>
          )}
        </Button>
      ),
    },
    ...(isEnterprise
      ? [
          {
            title: label('owner'),
            ellipsis: true,
            width: 108,
            render: (_: unknown, row: RagDocumentEntry) =>
              label(isEnterpriseRemoteActive() && !personal(row) ? 'enterpriseAuthor' : 'localAuthor'),
          },
        ]
      : []),
    {
      title: label('location'),
      width: '19%',
      ellipsis: true,
      render: (_: unknown, row: RagDocumentEntry) =>
        libraries.find((library) => library.id === row.libraryId && (library.scope === 'personal') === personal(row))
          ?.name ?? (personal(row) ? label('personal') : label('team')),
    },
    {
      title: label('lastOpened'),
      width: '20%',
      ellipsis: true,
      render: (_: unknown, row: RagDocumentEntry) =>
        visits[row.id] ? (
          <time title={new Date(visits[row.id]).toLocaleString(i18n.language)}>
            <span className={styles.fullTimestamp}>{new Date(visits[row.id]).toLocaleString(i18n.language)}</span>
            <span className={styles.shortTimestamp}>{new Date(visits[row.id]).toLocaleDateString(i18n.language)}</span>
          </time>
        ) : (
          label('notOpened')
        ),
    },
    {
      title: t('common.superAssistant.registries.colActions'),
      width: 65,
      render: (_: unknown, row: RagDocumentEntry) => (
        <Dropdown
          trigger='click'
          position='br'
          droplist={
            <div className={styles.actions}>
              <SaveAsMemoryButton document={row} />
              {onAddToConversation && (
                <Button size='small' onClick={() => onAddToConversation([row])}>
                  {label('addToConversation')}
                </Button>
              )}
              {columns?.at(-1)?.render?.(undefined, row, 0)}
            </div>
          }
        >
          <Button type='text' icon={<More />} aria-label={t('common.superAssistant.registries.colActions')} />
        </Dropdown>
      ),
    },
  ];
  return (
    <div className={styles.library} ref={sidebar.ref} {...sidebar.layout}>
      <aside className={styles.sidebar}>
        <Button className={styles.drawerClose} type='text' onClick={sidebar.toggle}>
          {label('collapseSidebar')}
        </Button>
        <h2>{label('title')}</h2>
        <nav>
          {nav('search', <Search />)}
          {nav('recent', <History />)}
        </nav>
        {isNativeDialogAvailable() && !suppliedDocumentView && (
          // The assistant's memory is a place of its own, not a kind of document: a row of its own,
          // apart from search/recent and from the personal and team trees.
          <nav className={styles.memoryNav} aria-label={label('memorySpace')}>
            <Button
              type='text'
              className={memorySpace ? styles.active : ''}
              aria-current={memorySpace ? 'page' : undefined}
              icon={<Brain />}
              onClick={() => {
                sidebar.navigate();
                setGuide(null);
                setMemorySpace(true);
              }}
            >
              {label('memorySpace')}
            </Button>
          </nav>
        )}
        <div className={styles.sectionTitle}>
          <Button
            type='text'
            className={view === 'personal' && browsing && !libraryId ? styles.active : ''}
            onClick={() => {
              onLibraryChange(undefined);
              setView('personal');
            }}
          >
            {label('personal')}
          </Button>
          <Dropdown
            droplist={menu}
            trigger='click'
            position='br'
            onVisibleChange={(visible) => {
              if (visible) {
                onLibraryChange(undefined);
                setView('personal');
              }
            }}
          >
            <Button type='text' icon={<Add />} aria-label={label('new')} loading={importing} />
          </Dropdown>
        </div>
        <div className={styles.tree}>
          {folders(null, true)}
          {sidebarRows.filter((row) => personal(row) && !libraryPersonal(row.libraryId)).map((row) => treeFile(row))}
        </div>
        {isEnterprise && (
          <>
            <div className={styles.sectionTitle}>
              <Button
                type='text'
                className={view === 'team' && browsing && !libraryId ? styles.active : ''}
                onClick={() => {
                  onLibraryChange(undefined);
                  setView('team');
                }}
              >
                {label('team')}
              </Button>
              {onCreateLibrary ? (
                <Button
                  type='text'
                  icon={<Add />}
                  aria-label={label('newSpace')}
                  onClick={() => {
                    setView('team');
                    onCreateLibrary?.();
                  }}
                />
              ) : (
                <People />
              )}
            </div>
            <div className={styles.tree}>
              {isEnterprise && folders(null, false)}
              {libraries.length === 0 && tree(false)}
            </div>
          </>
        )}
        {!suppliedDocumentView && (
          <nav className={styles.guideNav} aria-label={label('learn')}>
            <Button
              type='text'
              className={guide === 'quickstart' ? styles.active : ''}
              onClick={() => {
                setMemorySpace(false);
                setGuide('quickstart');
              }}
            >
              <BookOpen /> {label('quickstartGuide')}
            </Button>
            <Button
              type='text'
              className={guide === 'usage' ? styles.active : ''}
              onClick={() => {
                setMemorySpace(false);
                setGuide('usage');
              }}
            >
              <BookOpen /> {label('usageGuide')}
            </Button>
          </nav>
        )}
        <div className={styles.sidebarFooter}>
          <BookOpen />
          <span>{t('common.knowledgeLibrary.documentCount', { count: rows.length })}</span>
        </div>
      </aside>
      {sidebar.drawerOpen ? (
        // The documents behind the floating directory are not clickable while it is open; dimming them
        // says so, and a click on the dimmed area closes the directory.
        <div
          className={styles.drawerScrim}
          data-testid='library-drawer-scrim'
          aria-hidden='true'
          onClick={sidebar.close}
        />
      ) : null}
      <div
        className={styles.resizeHandle}
        {...sidebar.separator}
        aria-label={label('resizeSidebar')}
        title={label('resizeSidebar')}
      />
      <main className={`${styles.main} ${documentView ? styles.documentMain : ''}`}>
        {documentView ? (
          <>
            <Tooltip content={label(sidebar.collapsed ? 'expandSidebar' : 'collapseSidebar')}>
              <Button
                type='text'
                className={styles.documentSidebarToggle}
                onClick={sidebar.toggle}
                aria-label={label(sidebar.collapsed ? 'expandSidebar' : 'collapseSidebar')}
                aria-expanded={!sidebar.collapsed}
              >
                <BookOpen />
              </Button>
            </Tooltip>
            {documentView}
          </>
        ) : (
          <>
            <header className={styles.header}>
              <div className={styles.heading}>
                {/* The directory folds away in a narrow window; without a hint this icon does not say it brings it back. */}
                <Tooltip content={label(sidebar.collapsed ? 'expandSidebar' : 'collapseSidebar')}>
                  <Button
                    type='text'
                    className={styles.sidebarToggle}
                    onClick={sidebar.toggle}
                    aria-label={label(sidebar.collapsed ? 'expandSidebar' : 'collapseSidebar')}
                    aria-expanded={!sidebar.collapsed}
                    icon={<BookOpen />}
                  />
                </Tooltip>
                <h1>{libraries.find((library) => library.id === libraryId)?.name ?? label(view)}</h1>
              </div>
              <Dropdown droplist={menu} trigger='click'>
                <Button icon={<Add />} loading={importing} className={styles.quickAdd}>
                  {label('quickAdd')}
                </Button>
              </Dropdown>
            </header>
            {importing && (
              <div className={styles.importStatus} role='status'>
                <span title={importProgress?.name}>
                  {importProgress
                    ? t('common.superAssistant.rag.importProgress', {
                        current: importProgress.current,
                        total: importProgress.total,
                        name: importProgress.name,
                      })
                    : t('common.loading')}
                </span>
                {onCancelImport && (
                  <Button size='mini' status='danger' onClick={onCancelImport}>
                    {t('common.cancel')}
                  </Button>
                )}
              </div>
            )}
            {view === 'search' ? (
              <section className={styles.searchPanel}>{search}</section>
            ) : (
              <>
                <div className={styles.toolbar}>
                  {view === 'recent' ? (
                    <Tabs activeTab={tab} onChange={setTab} type='rounded'>
                      <Tabs.TabPane key='all' title={label('recentVisits')} />
                      <Tabs.TabPane key='personal' title={label('personal')} />
                      {isEnterprise && <Tabs.TabPane key='team' title={label('team')} />}
                    </Tabs>
                  ) : (
                    <span className={styles.subtitle}>{label('browseHint')}</span>
                  )}
                  <Select
                    value={kind}
                    onChange={setKind}
                    className={styles.filter}
                    options={['all', 'ready', 'sourceOnly', 'pending', 'error'].map((value) => ({
                      value,
                      label: label(value),
                    }))}
                  />
                </div>
                <Input
                  allowClear
                  prefix={<Search />}
                  value={query}
                  onChange={setQuery}
                  placeholder={label('filterPlaceholder')}
                  className={styles.titleSearch}
                />
                {libraryId && (
                  <nav className={styles.breadcrumbs} aria-label={label('location')}>
                    {[...pathIds].reverse().map((id) => (
                      <Button key={id} type='text' onClick={() => onLibraryChange(id)}>
                        {libraries.find((item) => item.id === id)?.name}
                      </Button>
                    ))}
                  </nav>
                )}
                <div className={styles.folderCards}>
                  {libraries
                    .filter((item) => item.parentId === libraryId && Boolean(libraryId))
                    .map((item) => (
                      <Button key={item.id} type='text' title={item.name} onClick={() => onLibraryChange(item.id)}>
                        <FolderClose /> {item.name}
                      </Button>
                    ))}
                </div>
                {(data.length > 0 ||
                  loading ||
                  query ||
                  !libraries.some((item) => Boolean(libraryId) && item.parentId === libraryId)) && (
                  <Table
                    rowKey='id'
                    loading={loading || searchPending}
                    columns={tableColumns}
                    scroll={{ x: 600 }}
                    data={data}
                    border={false}
                    pagination={{ pageSize: 8, hideOnSinglePage: true }}
                    noDataElement={
                      searchPending ? (
                        <span role='status'>{t('common.loading')}</span>
                      ) : (
                        <div className={styles.empty}>
                          <FolderOpen size={36} />
                          <p>{label(query.trim() ? 'noMatches' : 'empty')}</p>
                          {!query.trim() && (
                            <Button
                              onClick={() =>
                                onImport(view === 'personal' || libraryPersonal(libraryId) || !isEnterprise)
                              }
                              loading={importing}
                              disabled={readOnlyLibrary}
                            >
                              {label('import')}
                            </Button>
                          )}
                        </div>
                      )
                    }
                  />
                )}
                {guides && !query.trim() && (
                  <section className={styles.guides}>
                    <div className={styles.guideHeading}>
                      <span>
                        <BookOpen /> {label('learn')}
                      </span>
                      <Button type='text' onClick={dismissGuides}>
                        {label('dismiss')}
                      </Button>
                    </div>
                    <div className={styles.featureCards}>
                      <Button type='text' onClick={() => setGuide('quickstart')}>
                        <div>
                          <h3>{label('quickstartGuide')}</h3>
                          <p>{label('quickstartGuideDescription')}</p>
                        </div>
                        <FileText size={44} />
                      </Button>
                      <Button type='text' onClick={() => setGuide('usage')}>
                        <div>
                          <h3>{label('usageGuide')}</h3>
                          <p>{label('usageGuideDescription')}</p>
                        </div>
                        <Search size={44} />
                      </Button>
                    </div>
                    <div className={styles.guideHeading}>
                      <span>{label('possibilities')}</span>
                    </div>
                    <div className={styles.smallCards}>
                      {[
                        {
                          title: 'import',
                          description: 'importDescription',
                          icon: <Upload />,
                          action: () => onImport(view === 'personal' || libraryPersonal(libraryId) || !isEnterprise),
                        },
                        {
                          title: 'addLink',
                          description: 'linkDescription',
                          icon: <LinkOne />,
                          action: () => onLink(view === 'personal' || libraryPersonal(libraryId) || !isEnterprise),
                        },
                        {
                          title: 'team',
                          description: 'teamDescription',
                          icon: <People />,
                          action: () => setView('team'),
                        },
                      ]
                        .filter((card) => isEnterprise || card.title !== 'team')
                        .map((card) => (
                          <Button
                            key={card.title}
                            type='text'
                            onClick={card.action}
                            disabled={readOnlyLibrary && card.title !== 'team'}
                          >
                            <span className={styles.cardIcon}>{card.icon}</span>
                            <h3>{label(card.title)}</h3>
                            <p>{label(card.description)}</p>
                            <ArrowRight />
                          </Button>
                        ))}
                    </div>
                  </section>
                )}
              </>
            )}
            <footer className={styles.footer}>{settings}</footer>
          </>
        )}
      </main>
    </div>
  );
};

export default KnowledgeLibrary;
