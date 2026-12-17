import React, { useEffect, useRef, useState } from 'react';
import { guideHref, guideId, site, whatsNewId } from '../site/identity';
import { docsPage, setMetadata } from '../site/metadata';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Box,
  Check,
  ChevronRight,
  CircleHelp,
  Cloud,
  Code2,
  Compass,
  Crosshair,
  ExternalLink,
  FileBox,
  Focus,
  Keyboard,
  Layers3,
  Link2,
  Menu,
  Maximize2,
  Move3D,
  Paintbrush,
  Pin,
  Play,
  Ruler,
  ScanLine,
  ScissorsLineDashed,
  Search,
  Settings2,
  Shield,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { buildCommit } from '../core/build';
import { latestRelease, releaseCommit, releaseId, releases } from './changelog';
import type { ChangeKind } from './changelog';
import { articleById, articles, groups, searchDocs } from './content';
import type { DocArticle, DocImage, DocSection } from './types';
import { TutorialAnimation } from './TutorialAnimation';

const icons: Record<string, LucideIcon> = {
  bookopen: BookOpen,
  rocket: Sparkles,
  panelstopleft: Layers3,
  orbit: Compass,
  boxes: Layers3,
  workflow: Compass,
  scaneye: ScanLine,
  download: ArrowDownToLine,
  palette: Settings2,
  zap: Sparkles,
  headset: Compass,
  terminal: Code2,
  book: BookOpen,
  box: Box,
  compass: Compass,
  import: FileBox,
  navigation: Compass,
  parts: Layers3,
  move: Move3D,
  transform: Move3D,
  alignment: Crosshair,
  align: Crosshair,
  paint: Paintbrush,
  cut: ScissorsLineDashed,
  anchors: Focus,
  pin: Pin,
  joint: Link2,
  joints: Link2,
  link: Link2,
  ruler: Ruler,
  measure: Ruler,
  inspection: ScanLine,
  export: ArrowDownToLine,
  save: FileBox,
  cloud: Cloud,
  drive: Cloud,
  settings: Settings2,
  keyboard: Keyboard,
  code: Code2,
  shield: Shield,
  help: CircleHelp,
};
function ArticleIcon({ article, size = 16 }: { article: DocArticle; size?: number }) {
  const Icon =
    icons[article.icon.toLowerCase()] ??
    (article.group === 'Build & assemble'
      ? Crosshair
      : article.group === 'Inspect & finish'
        ? ScanLine
        : BookOpen);
  return <Icon size={size} strokeWidth={1.6} aria-hidden="true" />;
}
const currentGuide = () => guideId(new URLSearchParams(window.location.search));

function Brand() {
  return (
    <a className="docs-brand" href="../" aria-label={site.name + ' home'}>
      <img src="../favicon-96.png" width="31" height="31" alt="" />
      <span>{site.name}</span>
    </a>
  );
}

function Figure({ figure, priority = false }: { figure: DocImage; priority?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [enlarged, setEnlarged] = useState(false);
  const picture = ({ src, alt, preview640 }: Pick<DocImage, 'src' | 'alt' | 'preview640'>) => (
    <img
      src={src}
      srcSet={preview640 ? `${preview640} 640w, ${src} ${figure.width ?? 1440}w` : undefined}
      sizes={preview640 ? (enlarged ? '50vw' : '(max-width: 840px) 45vw, 400px') : undefined}
      alt={alt}
      width={figure.width ?? 1440}
      height={figure.height ?? 960}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : undefined}
    />
  );
  const illustration = figure.comparison ? (
    <span className="figure-comparison">
      {picture(figure)}
      {picture(figure.comparison)}
    </span>
  ) : (
    picture(figure)
  );
  return (
    <figure className="docs-figure">
      <button
        type="button"
        className="figure-trigger"
        aria-label={`Enlarge image: ${figure.comparison ? figure.caption : figure.alt}`}
        onClick={() => {
          setEnlarged(true);
          dialog.current?.showModal();
        }}
      >
        {illustration}
        <span className="figure-expand">
          <Maximize2 size={13} /> Enlarge image
        </span>
      </button>
      <figcaption>{figure.caption}</figcaption>
      <dialog
        ref={dialog}
        className="image-lightbox"
        aria-label="Enlarged image"
        onClose={() => setEnlarged(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <button
          type="button"
          className="image-lightbox-close"
          aria-label="Close image"
          onClick={() => dialog.current?.close()}
        >
          <X size={22} />
        </button>
        {enlarged && (
          <div className="image-lightbox-content">
            {illustration}
            <p className="image-lightbox-caption">{figure.caption}</p>
          </div>
        )}
      </dialog>
    </figure>
  );
}

function Section({ section }: { section: DocSection }) {
  return (
    <section className="article-section" id={section.id}>
      <h2>
        <a href={`#${section.id}`}>
          {section.title}
          <span aria-hidden="true">#</span>
        </a>
      </h2>
      {section.paragraphs?.map((paragraph, i) => (
        <p key={i}>{paragraph}</p>
      ))}
      {section.steps && (
        <ol className="article-steps">
          {section.steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      )}
      {section.bullets && (
        <ul>
          {section.bullets.map((bullet, i) => (
            <li key={i}>{bullet}</li>
          ))}
        </ul>
      )}
      {section.table && (
        <div
          className="table-scroll"
          role="region"
          aria-label={`${section.title} reference table`}
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                {section.table.headers.map((header) => (
                  <th key={header} scope="col">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {section.table.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) =>
                    j === 0 ? (
                      <th key={j} scope="row">
                        {cell}
                      </th>
                    ) : (
                      <td key={j}>{cell}</td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {section.code && <CodeBlock code={section.code.value} language={section.code.language} />}
      {section.note && (
        <aside className={`article-note ${section.note.tone === 'warning' ? 'warning' : ''}`}>
          <span className="note-icon">
            {section.note.tone === 'warning' ? <Shield size={18} /> : <Sparkles size={18} />}
          </span>
          <div>
            <strong>{section.note.title}</strong>
            <p>{section.note.text}</p>
          </div>
        </aside>
      )}
      {section.image && <Figure figure={section.image} />}
      {section.reference && (
        <a
          className="section-reference"
          href={`${guideHref(section.reference.guide)}#${section.reference.section}`}
        >
          {section.reference.label}
          <ArrowRight size={15} aria-hidden="true" />
        </a>
      )}
      {section.tutorials && (
        <div className="section-tutorials">
          {section.tutorials.map((id) => {
            const tutorial = articleById.get(id);
            return tutorial?.animation ? (
              <a key={id} href={`${guideHref(id)}#walkthrough`}>
                <Play size={15} aria-hidden="true" />
                <span>Watch: {tutorial.title}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </a>
            ) : null;
          })}
        </div>
      )}
    </section>
  );
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  const [status, setStatus] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setStatus('Copied');
    } catch {
      setStatus('Select the code to copy');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus(''), 2500);
  };
  return (
    <div className="code-block">
      <div>
        <span>{language}</span>
        <button onClick={() => void copy()} aria-label="Copy code">
          {status === 'Copied' && <Check size={13} />}
          <span aria-live="polite">{status || 'Copy'}</span>
        </button>
      </div>
      <pre tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function Navigation({ active, onNavigate }: { active: string | null; onNavigate?: () => void }) {
  return (
    <nav className="docs-nav" aria-label="Documentation">
      <a
        className={`nav-overview ${active === null ? 'active' : ''}`}
        href="./"
        aria-current={active === null ? 'page' : undefined}
        onClick={onNavigate}
      >
        <BookOpen size={16} /> Overview
      </a>
      <a
        className={`nav-whats-new ${active === whatsNewId ? 'active' : ''}`}
        href={guideHref(whatsNewId)}
        aria-current={active === whatsNewId ? 'page' : undefined}
        onClick={onNavigate}
      >
        <Sparkles size={16} /> What’s new
        <span className="nav-version">{buildCommit}</span>
      </a>
      {groups.map((group) => (
        <div className="nav-group" key={group}>
          <h2>{group}</h2>
          {articles
            .filter((article) => article.group === group)
            .map((article) => (
              <a
                key={article.id}
                href={guideHref(article.id)}
                className={active === article.id ? 'active' : ''}
                aria-current={active === article.id ? 'page' : undefined}
                onClick={onNavigate}
              >
                <ArticleIcon article={article} />
                <span>{article.title}</span>
              </a>
            ))}
        </div>
      ))}
      <a
        className="nav-feedback"
        href="https://github.com/nimerix/kitbasher/issues"
        target="_blank"
        rel="noopener noreferrer"
      >
        <CircleHelp size={15} /> Questions or feedback <ExternalLink size={12} />
      </a>
    </nav>
  );
}

function Home() {
  const paths = [
    {
      id: 'workflows',
      number: '01',
      title: 'Assemble a miniature',
      text: 'Fit parts from separate STL files and check the result in your slicer.',
      icon: Box,
    },
    {
      id: 'joints',
      number: '02',
      title: 'Swap a head and pose an arm',
      text: 'Try two builds with the same Scout miniature and a shoulder joint.',
      icon: Link2,
    },
    {
      id: 'refine',
      number: '03',
      title: 'Clean up a scan',
      text: 'Smooth a rough panel while keeping the rivets and rim in view.',
      icon: Sparkles,
    },
  ];
  return (
    <div className="docs-home">
      <div className="home-intro">
        <a className="home-release" href={`${guideHref(whatsNewId)}#${releaseId(latestRelease)}`}>
          <span>New</span>
          {latestRelease.title}
          <ChevronRight size={14} aria-hidden="true" />
        </a>
        <h1 tabIndex={-1}>
          Digital kitbashing <br />
          <span>guides</span>
        </h1>
        <p>
          Assemble tabletop miniatures, change a pose or clean up a 3D scan. Follow along with your
          own files or download a practice scene.
        </p>
        <div className="home-actions">
          <a className="primary-link" href={guideHref('quick-start')}>
            Start your first assembly <ArrowRight size={16} />
          </a>
          <a className="text-link" href={guideHref('interface')}>
            Explore the workbench <ChevronRight size={15} />
          </a>
        </div>
      </div>
      <div className="home-workbench">
        <div className="image-titlebar">
          <span className="window-dots">
            <i />
            <i />
            <i />
          </span>
          <span>Scout · MK.04</span>
          <span>ASSEMBLY WORKBENCH</span>
        </div>
        <Figure
          priority
          figure={{
            src: './images/workbench.webp',
            alt: 'Kitbasher with the 15-part Scout robot in a 3D viewport, searchable parts on the left, assembly tools above, and the transform inspector on the right.',
            caption:
              'Select parts on the left, check the fit in the center and adjust the placement on the right.',
          }}
        />
      </div>
      <section className="home-section">
        <div className="section-heading">
          <h2>Miniature projects</h2>
        </div>
        <div className="learning-paths">
          {paths.map(({ id, number, title, text, icon: Icon }) => (
            <a href={guideHref(id)} key={id}>
              <div className="path-top">
                <Icon size={21} strokeWidth={1.5} />
                <span>{number}</span>
              </div>
              <h3>{title}</h3>
              <p>{text}</p>
              <span className="path-arrow">
                <ArrowRight size={17} />
              </span>
            </a>
          ))}
        </div>
      </section>
      <section className="home-section">
        <div className="section-heading">
          <h2>The right tool for every join</h2>
          <a href={guideHref('workflows')}>
            See assembly workflows <ArrowRight size={14} />
          </a>
        </div>
        <p className="section-description">
          Start with a rough placement. Refine with the geometry you have.
        </p>
        <div className="tool-directory">
          {[
            'alignment-tutorials',
            'transforms',
            'alignment',
            'contact-paint',
            'flush-fit',
            'anchors',
            'pins',
            'planes',
          ].map((id) => {
            const article = articleById.get(id);
            return article ? (
              <a key={id} href={guideHref(id)}>
                <span className="directory-icon">
                  <ArticleIcon article={article} size={20} />
                </span>
                <div>
                  <h3>{article.title}</h3>
                  <p>{article.description}</p>
                </div>
                <ChevronRight size={15} />
              </a>
            ) : null;
          })}
        </div>
      </section>
      <section className="home-bottom">
        <div>
          <Keyboard size={23} strokeWidth={1.5} />
          <h2>Less clicking. More building.</h2>
          <p>Find every default key, pointer gesture, and custom binding.</p>
          <a href={guideHref('keyboard-shortcuts')}>
            Keyboard & mouse reference <ArrowRight size={14} />
          </a>
        </div>
        <div>
          <Cloud size={23} strokeWidth={1.5} />
          <h2>Keep your work close.</h2>
          <p>Save editable scenes locally, or connect Drive for automatic saves.</p>
          <a href={guideHref('saving')}>
            Saving & recovery <ArrowRight size={14} />
          </a>
        </div>
      </section>
    </div>
  );
}

function Article({ article }: { article: DocArticle }) {
  const index = articles.indexOf(article);
  const previous = articles[index - 1],
    next = articles[index + 1];
  return (
    <>
      <article className="docs-article">
        <div className="breadcrumbs">
          <a href="./">Docs</a>
          <ChevronRight size={12} />
          <span>{article.title}</span>
        </div>
        <h1 tabIndex={-1}>{article.searchTitle ?? article.title}</h1>
        <p className="article-description">{article.description}</p>
        <p className="article-intro">{article.intro}</p>
        {article.practiceScene && (
          <a className="practice-download" href={article.practiceScene} download>
            <ArrowDownToLine size={16} aria-hidden="true" /> Download practice scene (.kitbash)
          </a>
        )}
        {article.animation && (
          <TutorialAnimation key={article.animation.src} animation={article.animation} />
        )}
        {article.image && <Figure figure={article.image} priority />}
        <details className="mobile-toc">
          <summary>On this page</summary>
          {article.sections.map((section) => (
            <a href={`#${section.id}`} key={section.id}>
              {section.title}
            </a>
          ))}
        </details>
        {article.sections.map((section) => (
          <Section section={section} key={section.id} />
        ))}
        {article.related.length > 0 && (
          <section className="related-guides">
            <h2>Keep exploring</h2>
            <div>
              {article.related.map((id) => {
                const related = articleById.get(id);
                return related ? (
                  <a href={guideHref(id)} key={id}>
                    <ArticleIcon article={related} />
                    <span>{related.title}</span>
                    <ArrowRight size={14} />
                  </a>
                ) : null;
              })}
            </div>
          </section>
        )}
        <nav className="article-pagination" aria-label="Adjacent guides">
          {previous ? (
            <a href={guideHref(previous.id)}>
              <span>
                <ArrowLeft size={13} /> Previous
              </span>
              <strong>{previous.title}</strong>
            </a>
          ) : (
            <span />
          )}
          {next && (
            <a href={guideHref(next.id)}>
              <span>
                Next <ArrowRight size={13} />
              </span>
              <strong>{next.title}</strong>
            </a>
          )}
        </nav>
      </article>
      <aside className="docs-toc" aria-label="On this page">
        <span>On this page</span>
        <nav>
          {article.sections.map((section) => (
            <a href={`#${section.id}`} key={section.id}>
              {section.title}
            </a>
          ))}
        </nav>
        <a
          className="toc-source"
          href="https://github.com/nimerix/kitbasher/issues"
          target="_blank"
          rel="noopener noreferrer"
        >
          Suggest an improvement <ExternalLink size={12} />
        </a>
      </aside>
    </>
  );
}

const changeKinds: Record<ChangeKind, { label: string; icon: LucideIcon }> = {
  new: { label: 'New', icon: Sparkles },
  improved: { label: 'Improved', icon: ArrowRight },
  fixed: { label: 'Fixed', icon: Wrench },
};
const formatDate = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });

function WhatsNew() {
  return (
    <>
      <article className="docs-article whats-new">
        <div className="breadcrumbs">
          <a href="./">Docs</a>
          <ChevronRight size={12} />
          <span>What’s new</span>
        </div>
        <h1 tabIndex={-1}>What’s new</h1>
        <p className="article-description">
          New features, improvements, and fixes in Kitbasher, newest first.
        </p>
        <details className="mobile-toc">
          <summary>Releases</summary>
          {releases.map((release) => (
            <a href={`#${releaseId(release)}`} key={release.title}>
              {releaseCommit(release) ? `${releaseCommit(release)} · ` : null}
              {release.title}
            </a>
          ))}
        </details>
        {releases.map((release) => (
          <section className="release" id={releaseId(release)} key={release.title}>
            <div className="release-meta">
              <a href={`#${releaseId(release)}`} className="release-version">
                {releaseCommit(release) ?? 'Unreleased'}
              </a>
              <time dateTime={release.date}>{formatDate(release.date)}</time>
            </div>
            <div className="release-body">
              <h2>{release.title}</h2>
              <ul>
                {release.changes.map((change, i) => {
                  const { label, icon: Icon } = changeKinds[change.kind];
                  const guide = change.guide ? articleById.get(change.guide) : undefined;
                  return (
                    <li key={i}>
                      <span className={`change-kind ${change.kind}`}>
                        <Icon size={11} aria-hidden="true" />
                        {label}
                      </span>
                      <p>
                        {change.text}
                        {guide && (
                          <>
                            {' '}
                            <a href={guideHref(guide.id)}>
                              {guide.title} <ArrowRight size={12} aria-hidden="true" />
                            </a>
                          </>
                        )}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>
        ))}
      </article>
      <aside className="docs-toc" aria-label="Releases">
        <span>Releases</span>
        <nav>
          {releases.map((release) => (
            <a href={`#${releaseId(release)}`} key={release.title}>
              {release.title}
            </a>
          ))}
        </nav>
        <a
          className="toc-source"
          href="https://github.com/nimerix/kitbasher/pulls?q=is%3Apr+is%3Amerged"
          target="_blank"
          rel="noopener noreferrer"
        >
          Merged pull requests <ExternalLink size={12} />
        </a>
      </aside>
    </>
  );
}

function SearchDialog({
  dialog,
  onNavigate,
}: {
  dialog: React.RefObject<HTMLDialogElement | null>;
  onNavigate: () => void;
}) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const results = searchDocs(query);
  const suggestions = ['quick-start', 'alignment', 'google-drive', 'keyboard-shortcuts'];
  useEffect(() => {
    const element = dialog.current;
    const reset = () => setQuery('');
    element?.addEventListener('close', reset);
    return () => element?.removeEventListener('close', reset);
  }, [dialog]);
  return (
    <dialog
      ref={dialog}
      className="search-dialog"
      aria-label="Search documentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
    >
      <div className="search-input-row">
        <Search size={19} />
        <input
          ref={input}
          autoFocus
          aria-label="Search documentation"
          placeholder="Search tools, workflows, and shortcuts…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              dialog.current?.querySelector<HTMLAnchorElement>('.search-result')?.focus();
            }
            if (e.key === 'Enter' && results[0]) {
              dialog.current?.querySelector<HTMLAnchorElement>('.search-result')?.click();
            }
          }}
        />
        <button aria-label="Close search" onClick={() => dialog.current?.close()}>
          <X size={18} />
        </button>
      </div>
      <div className="search-results">
        <p className="search-caption" role="status">
          {!query.trim()
            ? 'Popular guides'
            : results.length
              ? `${results.length} ${results.length === 1 ? 'guide' : 'guides'} found`
              : 'No matching guides'}
        </p>
        {query.trim()
          ? results.map(({ article, snippet }) => (
              <a
                className="search-result"
                key={article.id}
                href={guideHref(article.id)}
                onClick={onNavigate}
              >
                <ArticleIcon article={article} size={19} />
                <div>
                  <span>{article.group}</span>
                  <strong>{article.title}</strong>
                  <p>{snippet}</p>
                </div>
                <ArrowRight size={15} />
              </a>
            ))
          : suggestions.map((id) => {
              const article = articleById.get(id)!;
              return (
                <a className="search-result" href={guideHref(id)} key={id} onClick={onNavigate}>
                  <ArticleIcon article={article} size={18} />
                  <div>
                    <span>{article.group}</span>
                    <strong>{article.title}</strong>
                    <p>{article.description}</p>
                  </div>
                  <ArrowRight size={15} />
                </a>
              );
            })}
        {query.trim() && !results.length && (
          <div className="search-empty">
            <Search size={25} />
            <p>
              Try a tool name such as “anchors”, a file type such as “STL”, or a task such as
              “save”.
            </p>
            <button
              onClick={() => {
                setQuery('');
                input.current?.focus();
              }}
            >
              Clear search
            </button>
          </div>
        )}
      </div>
      <div className="search-footer">
        <span>
          <kbd>↓</kbd> Move to results
        </span>
        <span>
          <kbd>esc</kbd> Close
        </span>
      </div>
    </dialog>
  );
}

export function Docs({ initialGuide }: { initialGuide: string | null }) {
  const [guide, setGuide] = useState(initialGuide);
  const search = useRef<HTMLDialogElement>(null),
    mobile = useRef<HTMLDialogElement>(null);
  const whatsNew = guide === whatsNewId;
  const article = guide !== null ? articleById.get(guide) : undefined;
  const closeDialogs = () => {
    search.current?.close();
    mobile.current?.close();
  };
  useEffect(() => {
    const update = () => {
      setGuide(currentGuide());
      closeDialogs();
      requestAnimationFrame(() => {
        const section = document.getElementById(location.hash.slice(1));
        if (section) section.scrollIntoView();
        else window.scrollTo(0, 0);
      });
    };
    window.addEventListener('popstate', update);
    const click = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const target = (event.target as Element).closest<HTMLAnchorElement>('a');
      if (!target || target.target || target.hasAttribute('download')) return;
      const url = new URL(target.href);
      if (url.origin !== location.origin || url.pathname !== location.pathname || url.hash) return;
      event.preventDefault();
      history.pushState(null, '', url);
      update();
      requestAnimationFrame(() =>
        document.querySelector<HTMLHeadingElement>('main h1')?.focus({ preventScroll: true }),
      );
    };
    const keys = (event: KeyboardEvent) => {
      const editable = (event.target as HTMLElement).matches(
        'input, textarea, select, [contenteditable="true"]',
      );
      if (
        (!editable && event.key === '/') ||
        ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k')
      ) {
        event.preventDefault();
        if (!search.current?.open) {
          mobile.current?.close();
          search.current?.showModal();
        }
      }
    };
    document.addEventListener('click', click);
    document.addEventListener('keydown', keys);
    return () => {
      window.removeEventListener('popstate', update);
      document.removeEventListener('click', click);
      document.removeEventListener('keydown', keys);
    };
  }, []);
  useEffect(() => {
    setMetadata(document, docsPage(guide, article));
    const sidebar = document.querySelector<HTMLElement>('.docs-sidebar');
    const active = sidebar?.querySelector<HTMLElement>('[aria-current="page"]');
    if (sidebar && active) {
      if (active.offsetTop < sidebar.scrollTop) sidebar.scrollTop = active.offsetTop - 20;
      else if (active.offsetTop + active.offsetHeight > sidebar.scrollTop + sidebar.clientHeight)
        sidebar.scrollTop = active.offsetTop + active.offsetHeight - sidebar.clientHeight + 20;
    }
    if (location.hash)
      requestAnimationFrame(() =>
        document.getElementById(location.hash.slice(1))?.scrollIntoView(),
      );
  }, [article, guide]);
  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="docs-header">
        <button
          className="mobile-menu"
          aria-label="Open documentation navigation"
          onClick={() => mobile.current?.showModal()}
        >
          <Menu size={21} />
        </button>
        <Brand />
        <a href="./" className="docs-label">
          Docs
        </a>
        <button
          className="header-search"
          aria-keyshortcuts="Control+k Meta+k /"
          onClick={() => search.current?.showModal()}
        >
          <Search size={15} />
          <span>Search documentation</span>
          <kbd aria-hidden="true">⌘ / Ctrl K</kbd>
        </button>
        <a
          className="header-github"
          href="https://github.com/nimerix/kitbasher"
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub <ExternalLink size={12} />
        </a>
        <a className="open-workbench" href="../workbench/" aria-label="Open workbench">
          <span>
            Open<span> workbench</span>
          </span>{' '}
          <ArrowUpRight />
        </a>
      </header>
      <aside className="docs-sidebar">
        <button className="sidebar-search" onClick={() => search.current?.showModal()}>
          <Search size={15} />
          <span>Search the docs</span>
          <kbd>/</kbd>
        </button>
        <Navigation active={guide} />
      </aside>
      <main
        id="main-content"
        tabIndex={-1}
        className={`docs-main ${guide !== null ? 'has-article' : ''}`}
      >
        {whatsNew ? (
          <WhatsNew />
        ) : article ? (
          <Article article={article} />
        ) : guide !== null ? (
          <div className="not-found">
            <CircleHelp size={32} />
            <h1 tabIndex={-1}>This guide isn’t here.</h1>
            <p>Find what you need in the sidebar, or search the documentation.</p>
            <a className="primary-link" href="./">
              Back to the overview <ArrowLeft size={15} />
            </a>
          </div>
        ) : (
          <Home />
        )}
        <footer className="docs-footer">
          <a href="../">Kitbasher home</a>
          <div>
            <a href="../privacy.html">Privacy</a>
            <a
              href="https://github.com/nimerix/kitbasher/blob/main/LICENSE"
              target="_blank"
              rel="noopener noreferrer"
            >
              MIT License
            </a>
            <span>Kitbasher · Michael Pearce</span>
          </div>
        </footer>
      </main>
      <SearchDialog dialog={search} onNavigate={closeDialogs} />
      <dialog className="mobile-navigation" ref={mobile} aria-label="Documentation navigation">
        <div className="mobile-navigation-header">
          <Brand />
          <button aria-label="Close navigation" onClick={() => mobile.current?.close()}>
            <X size={20} />
          </button>
        </div>
        <Navigation active={guide} onNavigate={closeDialogs} />
      </dialog>
    </>
  );
}
function ArrowUpRight() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 12 12 4M4 4h8v8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
