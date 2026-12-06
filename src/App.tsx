import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Award,
  Bookmark,
  CalendarDays,
  CalendarPlus,
  Check,
  ChevronDown,
  Info,
  Search,
  Share2,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import listings from './listings.json';
import { calendarFileFor, filterDisciplineLabels, filterTypeLabels, fitsRegion, fitsStage, isDeadlineOpen, isRecentlyClosed, type ListingStage, matchesSearch, RECENTLY_CLOSED_DAYS, regionFilterLabels, regionTagFor, reportUrlFor, safeOfficialUrl, stageFilterLabels, stageTagLabels } from './listing-rules';
import { CampusEdition } from './campus';
import { PrepareGuide } from './prepare';
import { ConnectorGuide, PrivacyPage } from './policy-pages';
import { countCalendar, countFilter, countReportClick, countSave, countShare, countView } from './analytics';
import { type ChromeProps, Masthead, OfficialLink, ReportListingLink, SiteFooter, useTheme, useView } from './site-chrome';

type Listing = (typeof listings)[number];

const types = [...filterTypeLabels];
const disciplines = [...filterDisciplineLabels];
const stages = [...stageFilterLabels];
const regions = [...regionFilterLabels];
const classNameFor = (value: string) => value.toLowerCase().replaceAll(' ', '-');
const disciplineAccents: Record<string, string> = {
  Poetry: 'var(--plum)',
  Fiction: 'var(--coral)',
  Nonfiction: 'var(--sun)',
  Photography: 'var(--sky)',
  'Visual art': 'var(--mint)',
  Screenwriting: 'var(--indigo)',
  Playwriting: 'var(--berry)',
};
// Saved items stay on this device only; this key stores them in this browser's local storage.
const savedListingsStorageKey = 'callboard-saved-v1';
type ShareStatus = { name: string; status: 'copied' | 'error' } | null;

function readSavedListings() {
  // Browsing should still work when a browser blocks storage; only saved items are unavailable then.
  try {
    const raw = localStorage.getItem(savedListingsStorageKey);
    if (!raw) return new Set<string>();
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((name): name is string => typeof name === 'string'))
      : new Set<string>();
  } catch {
    return new Set<string>();
  }
}

async function copyTextToClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  // Some browsers block the Clipboard API, so use their older copy command as a fallback.
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard access is unavailable.');
  } finally {
    field.remove();
  }
}

// Some listings are legitimate but carry a caveat worth showing (for example, who sponsors them).
// The field is optional, so most listings don't have it.
const disclaimerFor = (item: Listing): string | null =>
  'disclaimer' in item && typeof item.disclaimer === 'string' && item.disclaimer.trim() ? item.disclaimer : null;

// Two more optional facts, shown in a listing's details only when they have been verified on
// the official page: whether the call pays, and what it says about AI-assisted work.
const optionalText = (item: Listing, field: 'pays' | 'aiPolicy' | 'studentNote'): string | null => {
  const value = (item as Record<string, unknown>)[field];
  return typeof value === 'string' && value.trim() ? value : null;
};

function ListingDisclaimer({ item }: { item: Listing }) {
  const disclaimer = disclaimerFor(item);
  if (!disclaimer) return null;
  return (
    <p className="listing-disclaimer" data-testid="listing-disclaimer">
      <Info size={14} aria-hidden="true" />
      <span><span className="sr-only">Note: </span>{disclaimer}</span>
    </p>
  );
}

// The limits behind a "Free with limits" sticker, shown on the card itself. A hover tooltip
// alone can't be read on a phone, and the featured cards have no details panel.
function FeeLimitNote({ item }: { item: Listing }) {
  if (!item.feeCondition) return null;
  return (
    <p className="listing-disclaimer fee-limit-note" data-testid="fee-limit-note">
      <Info size={14} aria-hidden="true" />
      <span><strong>Free with limits:</strong> {item.feeCondition}</span>
    </p>
  );
}

// Several calls are free only on one route: free by post but paid online, free for one genre but
// not another, free to submit but with a paid add-on. A plain "No fee" badge on those is accurate
// about the listed route and misleading about everything else, so the badge says which it is and
// the exact condition sits with the fee in the details panel.
function FeeSticker({ item, extraClass = '' }: { item: Listing; extraClass?: string }) {
  const conditional = Boolean(item.feeCondition);
  return (
    <span
      className={`sticker sticker-free ${conditional ? 'sticker-free-conditional ' : ''}${extraClass}`.trim()}
      title={item.feeCondition || undefined}
      data-testid={conditional ? 'sticker-fee-conditional' : 'sticker-fee-free'}
    >
      {conditional ? 'Free with limits' : 'No fee'}
      {conditional && <span className="sr-only">: {item.feeCondition}</span>}
    </span>
  );
}

// The deadline day itself still counts as open, so it reads "Closes today", not "0 days left".
function daysLeftText(days: number) {
  if (days <= 0) return 'Closes today';
  return days === 1 ? '1 day left' : `${days} days left`;
}

// "Verified Oct 18" reads faster than "Verified Oct 18, 2026" and fits on one line;
// the year is only shown when it isn't the current one.
function formatShortDate(date: string) {
  const sameYear = date.slice(0, 4) === String(new Date().getFullYear());
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC',
  });
}

const edgeStyleFor = (item: Listing) => ({
  '--edge-colors': item.discipline.map((discipline) => disciplineAccents[discipline]).join(', '),
}) as CSSProperties;

function Home({ chrome }: { chrome: ChromeProps }) {
  const [activeType, setActiveType] = useState('All');
  const [activeDiscipline, setActiveDiscipline] = useState('All');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [showSaved, setShowSaved] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [activeStage, setActiveStage] = useState('All');
  const [activeRegion, setActiveRegion] = useState('All');
  const [savedListings, setSavedListings] = useState<Set<string>>(readSavedListings);
  const [shareStatus, setShareStatus] = useState<ShareStatus>(null);

  useEffect(() => {
    try {
      localStorage.setItem(savedListingsStorageKey, JSON.stringify([...savedListings]));
    } catch (error) {
      console.warn('Saved opportunities could not be stored in this browser.', error);
    }
  }, [savedListings]);

  const today = new Date();
  // Use the visitor's local calendar day so a deadline does not shift because of UTC conversion.
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  // The ISO date strings sort in calendar order, so the header can use the newest verification date directly.
  const latestVerified = useMemo(
    () => listings.reduce((latest, item) => item.verified > latest ? item.verified : latest, ''),
    [],
  );
  const featureListings = useMemo(() => listings
    .filter((item) => item.deadline !== 'rolling' && isDeadlineOpen(item.deadline, todayKey))
    .sort((a, b) => a.deadline.localeCompare(b.deadline))
    .slice(0, 3), [todayKey]);
  const visibleListings = useMemo(() => listings
    .filter((item) => isDeadlineOpen(item.deadline, todayKey))
    .filter((item) => !showSaved || savedListings.has(item.name))
    .filter((item) => activeType === 'All' || item.type.toLowerCase() === activeType.toLowerCase())
    .filter((item) => activeDiscipline === 'All' || item.discipline.includes(activeDiscipline))
    .filter((item) => fitsStage(item, activeStage))
    .filter((item) => fitsRegion(item, activeRegion))
    .filter((item) => matchesSearch(item, searchText))
    .sort((a, b) => {
      if (a.deadline === 'rolling') return b.deadline === 'rolling' ? 0 : 1;
      if (b.deadline === 'rolling') return -1;
      return a.deadline.localeCompare(b.deadline);
    }), [activeType, activeDiscipline, activeStage, activeRegion, savedListings, showSaved, searchText, todayKey]);
  // Closed calls are kept, not deleted: newest-closed first, for the last RECENTLY_CLOSED_DAYS days.
  const recentlyClosed = useMemo(() => listings
    .filter((item) => isRecentlyClosed(item.deadline, todayKey))
    .sort((a, b) => b.deadline.localeCompare(a.deadline)), [todayKey]);
  const activeFilterCount = Number(activeType !== 'All') + Number(activeDiscipline !== 'All') + Number(activeStage !== 'All') + Number(activeRegion !== 'All') + Number(showSaved);

  const daysUntil = (deadline: string) => {
    const [year, month, day] = deadline.split('-').map(Number);
    const due = new Date(year, month - 1, day);
    const current = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    // Calendar midnights avoid daylight-saving changes turning a full day into 23 or 25 hours.
    return Math.round((due.getTime() - current.getTime()) / 86400000);
  };
  const formatDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  const clearFilters = () => {
    setActiveType('All');
    setActiveDiscipline('All');
    setActiveStage('All');
    setActiveRegion('All');
    setSearchText('');
  };
  const clearAllBrowseFilters = () => {
    clearFilters();
    setShowSaved(false);
  };
  const toggleSavedListing = (name: string) => {
    if (!savedListings.has(name)) countSave(name);
    setSavedListings((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };
  const copyOfficialLink = async (item: Listing) => {
    try {
      const href = safeOfficialUrl(item.link);
      if (!href) throw new Error('This listing has no safe official link to copy.');
      await copyTextToClipboard(href);
      setShareStatus({ name: item.name, status: 'copied' });
      countShare(item.name);
    } catch (error) {
      console.warn('Could not copy the official opportunity link.', error);
      setShareStatus({ name: item.name, status: 'error' });
    }
    window.setTimeout(() => {
      setShareStatus((current) => current?.name === item.name ? null : current);
    }, 1800);
  };

  const shareAnnouncement = !shareStatus
    ? ''
    : shareStatus.status === 'copied'
      ? `Official link copied for ${shareStatus.name}.`
      : `Could not copy the official link for ${shareStatus.name}.`;

  return (
    <main className="quiet-page">
      {/* Read aloud by screen readers when a link is copied; invisible on screen. */}
      <p className="sr-only" role="status" aria-live="polite">{shareAnnouncement}</p>
      <div className="page-shell">
        <Masthead {...chrome} updated={latestVerified} />

        <section className="feature-section" aria-labelledby="feature-title">
          <div className="section-heading feature-heading">
            <div>
              <h1 id="feature-title">Closing soon</h1>
            </div>
            <span className="heading-doodle" aria-hidden="true">〰</span>
          </div>
          {featureListings.length ? (
            <div className="feature-grid">
              {featureListings.map((item, index) => (
                <FeatureCard
                  key={item.name}
                  item={item}
                  index={index}
                  days={daysUntil(item.deadline)}
                  formatDate={formatDate}
                  isSaved={savedListings.has(item.name)}
                  onToggleSaved={toggleSavedListing}
                  onCopyLink={copyOfficialLink}
                  copyStatus={shareStatus?.name === item.name ? shareStatus.status : 'idle'}
                />
              ))}
            </div>
          ) : (
            <div className="feature-empty">No dated calls on the horizon right now. The rolling ones are still open below.</div>
          )}
        </section>

        <section className="directory" aria-labelledby="directory-title">
          <div className="directory-heading">
            <div>
              <h2 id="directory-title">The opportunity shelf</h2>
            </div>
          </div>

          {/* What people type here is never sent anywhere, including to the visit counter. */}
          <div className="search-box">
            <Search className="search-icon" size={17} aria-hidden="true" />
            <label className="sr-only" htmlFor="listing-search">Search the listings</label>
            <input
              id="listing-search"
              type="search"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Search: first book, essay, stipend, students…"
              autoComplete="off"
              enterKeyHint="search"
              data-testid="input-search"
            />
          </div>

          <button
            className="mobile-filter-toggle"
            type="button"
            aria-expanded={mobileFiltersOpen}
            aria-controls="opportunity-filters"
            onClick={() => setMobileFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal size={17} aria-hidden="true" />
            <span>Filters</span>
            {activeFilterCount > 0 && <span className="filter-count-badge" aria-label={`${activeFilterCount} active filters`}>{activeFilterCount}</span>}
          </button>
          <div className={`filters ${mobileFiltersOpen ? 'is-open' : ''}`} id="opportunity-filters" role="group" aria-label="Filter opportunities">
            <FilterGroup label="Type" title="Filter by opportunity type" values={types} selected={activeType} onSelect={(value) => { setActiveType(value); if (value !== 'All') countFilter('type', value); }} testPrefix="type" />
            <FilterGroup label="Discipline" title="Filter by discipline" values={disciplines} selected={activeDiscipline} onSelect={(value) => { setActiveDiscipline(value); if (value !== 'All') countFilter('discipline', value); }} testPrefix="discipline" />
            <FilterGroup label="Career stage" title="Show calls that fit where you are" values={stages} selected={activeStage} onSelect={(value) => { setActiveStage(value); if (value !== 'All') countFilter('stage', value); }} testPrefix="stage" />
            <FilterGroup label="Where you live" title="Show calls open to people where you live (open-internationally calls appear under both)" values={regions} selected={activeRegion} onSelect={(value) => { setActiveRegion(value); if (value !== 'All') countFilter('region', value); }} testPrefix="region" />
          </div>

          <div className="results-toolbar">
            <div className="results-bar" aria-live="polite">
              <p><strong>{visibleListings.length}</strong> {visibleListings.length === 1 ? 'opportunity' : 'opportunities'} to explore</p>
              {(activeType !== 'All' || activeDiscipline !== 'All' || activeStage !== 'All' || activeRegion !== 'All') && (
                <span className="active-filter-note">{[activeType !== 'All' && activeType, activeDiscipline !== 'All' && activeDiscipline, activeStage !== 'All' && activeStage, activeRegion !== 'All' && `${activeRegion} applicants`].filter(Boolean).join(' · ')}</span>
              )}
            </div>
            <div className="results-actions">
              <button className="clear-button" type="button" onClick={clearAllBrowseFilters} disabled={activeType === 'All' && activeDiscipline === 'All' && activeStage === 'All' && activeRegion === 'All' && !showSaved && !searchText.trim()} data-testid="button-clear-filters">
                <X size={14} /> Clear all
              </button>
              <button
                className={`saved-toggle ${showSaved ? 'is-active' : ''}`}
                type="button"
                aria-label={showSaved ? 'Show all opportunities' : 'Show saved opportunities'}
                aria-pressed={showSaved}
                title={showSaved ? 'Show all opportunities' : 'Show saved opportunities'}
                onClick={() => setShowSaved((current) => !current)}
              >
                <Bookmark size={15} aria-hidden="true" /> Saved
              </button>
              <span className="sort-note"><ArrowDownRight size={16} /> Soonest first</span>
            </div>
          </div>

          {visibleListings.length > 0 ? (
            <div className="listing-list">
              {visibleListings.map((item, index) => (
                <ListingCard
                  key={item.name}
                  item={item}
                  index={index}
                  days={item.deadline === 'rolling' ? null : daysUntil(item.deadline)}
                  formatDate={formatDate}
                  isSaved={savedListings.has(item.name)}
                  onToggleSaved={toggleSavedListing}
                  onCopyLink={copyOfficialLink}
                  copyStatus={shareStatus?.name === item.name ? shareStatus.status : 'idle'}
                />
              ))}
            </div>
          ) : (
            <div className="empty-state" data-testid="status-no-results">
              <span className="empty-mark" aria-hidden="true">✳</span>
              <h3>{showSaved ? 'No saved opportunities yet.' : 'No matches in this little corner.'}</h3>
              <p>{showSaved ? 'Bookmark a listing to keep it here on this device.' : searchText.trim() ? 'Try fewer or different words, or clear the search to see everything open.' : 'Try another type or discipline to see what’s open.'}</p>
              <button type="button" className="reset-filters" onClick={clearAllBrowseFilters}>Show everything</button>
            </div>
          )}
        </section>

        {recentlyClosed.length > 0 && (
          <details className="closed-section" data-testid="section-recently-closed">
            <summary>
              <span><strong>Recently closed</strong> ({recentlyClosed.length})</span>
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            <p className="closed-intro">These deadlines have passed. Many run every year, so the official page is the place to watch for the next round.</p>
            <ul className="closed-list">
              {recentlyClosed.map((item, index) => (
                <li key={item.name}>
                  <span className="closed-name">{item.name}</span>
                  <span className="closed-date">Closed {formatDate(item.deadline)}</span>
                  {safeOfficialUrl(item.link)
                    ? <a className="closed-link" href={safeOfficialUrl(item.link)!} target="_blank" rel="noopener noreferrer" data-testid={`link-closed-${index + 1}`}>Their page<span className="sr-only"> for {item.name} (opens in a new tab)</span> <ArrowUpRight size={14} aria-hidden="true" /></a>
                    : <span className="closed-link" data-testid={`link-closed-${index + 1}`}>Link unavailable</span>}
                </li>
              ))}
            </ul>
            <p className="closed-note">Shown for {RECENTLY_CLOSED_DAYS} days after closing. Details were last checked before the deadline and may have changed since.</p>
          </details>
        )}

        <TrustSection />

        <SiteFooter />
      </div>
    </main>
  );
}

function FilterGroup({ label, title, values, selected, onSelect, testPrefix }: {
  label: string;
  title: string;
  values: string[];
  selected: string;
  onSelect: (value: string) => void;
  testPrefix: string;
}) {
  return (
    <div className={`filter-group filter-${testPrefix}`}>
      <span className="filter-label">{label}</span>
      <div className="chip-row" role="group" aria-label={title}>
        {values.map((value) => (
          <button
            key={value}
            className={`filter-chip ${value === 'All' ? 'chip-all' : `discipline-${classNameFor(value)}`} ${selected === value ? 'is-active' : ''}`}
            type="button"
            onClick={() => onSelect(value)}
            aria-pressed={selected === value}
            data-testid={`filter-${testPrefix}-${classNameFor(value)}`}
          >{value}</button>
        ))}
      </div>
    </div>
  );
}

type CardActionProps = {
  isSaved: boolean;
  onToggleSaved: (name: string) => void;
  onCopyLink: (item: Listing) => void;
  copyStatus: 'idle' | 'copied' | 'error';
};

function ListingActionButtons({ item, isSaved, onToggleSaved, onCopyLink, copyStatus }: CardActionProps & { item: Listing }) {
  const saveLabel = isSaved ? `Remove ${item.name} from saved` : `Save ${item.name}`;
  const shareLabel = copyStatus === 'copied'
    ? `Official link copied for ${item.name}`
    : copyStatus === 'error'
      ? `Could not copy the official link for ${item.name}. Try again.`
      : `Copy the official link for ${item.name}`;

  return (
    <div className="listing-actions">
      <button
        className="icon-button card-icon-button"
        type="button"
        aria-label={saveLabel}
        aria-pressed={isSaved}
        title={saveLabel}
        onClick={() => onToggleSaved(item.name)}
      >
        <Bookmark size={18} fill={isSaved ? 'currentColor' : 'none'} aria-hidden="true" />
      </button>
      <button
        className={`icon-button card-icon-button ${copyStatus === 'copied' ? 'is-copied' : ''}`}
        type="button"
        aria-label={shareLabel}
        title={shareLabel}
        onClick={() => void onCopyLink(item)}
      >
        {copyStatus === 'copied'
          ? <Check size={18} aria-hidden="true" />
          : <Share2 size={18} aria-hidden="true" />}
      </button>
    </div>
  );
}

function FeatureCard({ item, index, days, formatDate, isSaved, onToggleSaved, onCopyLink, copyStatus }: {
  item: Listing;
  index: number;
  days: number;
  formatDate: (date: string) => string;
} & CardActionProps) {
  const accent = classNameFor(item.discipline[0] ?? 'fiction');
  return (
    <article className={`feature-card discipline-edge-${accent} feature-card-${index + 1}`} style={edgeStyleFor(item)} data-testid={`feature-opportunity-${index + 1}`}>
      <div className="feature-topline">
        <span className="feature-type">{item.type}</span>
        <div className="feature-stickers">
          {item.fee === 0 && <FeeSticker item={item} />}
          {days <= 30 && <span className="sticker sticker-days-left">{daysLeftText(days)}</span>}
        </div>
      </div>
      <h3>{item.name}</h3>
      <div className="feature-facts">
        <div role="group" aria-label={`Deadline: ${formatDate(item.deadline)}`}>
          <CalendarDays className="fact-icon" size={14} aria-hidden="true" />
          <strong>{formatDate(item.deadline)}</strong>
        </div>
        <div role="group" aria-label={`Award: ${item.award}`}>
          <Award className="fact-icon" size={14} aria-hidden="true" />
          <strong>{item.award}</strong>
        </div>
      </div>
      <ListingDisclaimer item={item} />
      <FeeLimitNote item={item} />
      <div className="feature-foot">
        <span className="verified-line">
          <span className="verified"><Check size={14} /> Verified {formatShortDate(item.verified)}</span>
          <ReportListingLink name={item.name} testId={`link-feature-report-${index + 1}`} />
        </span>
        <div className="feature-actions">
          <ListingActionButtons item={item} isSaved={isSaved} onToggleSaved={onToggleSaved} onCopyLink={onCopyLink} copyStatus={copyStatus} />
          <OfficialLink link={item.link} name={item.name} testId={`link-feature-official-${index + 1}`} />
        </div>
      </div>
    </article>
  );
}

function ListingCard({ item, index, days, formatDate, isSaved, onToggleSaved, onCopyLink, copyStatus }: {
  item: Listing;
  index: number;
  days: number | null;
  formatDate: (date: string) => string;
} & CardActionProps) {
  const accent = classNameFor(item.discipline[0] ?? 'fiction');
  const deadlineText = item.deadline === 'rolling' ? 'Rolling' : formatDate(item.deadline);
  return (
    <article className={`listing-card discipline-edge-${accent}`} style={edgeStyleFor(item)} data-testid={`card-opportunity-${index + 1}`}>
      <div className="listing-primary">
        <div className="listing-tags">
          {item.discipline.map((discipline) => (
            <span key={discipline} className={`discipline-badge discipline-${classNameFor(discipline)}`}>{discipline}</span>
          ))}
          <span className="type-tag">{item.type}</span>
          {item.fee === 0 && <FeeSticker item={item} extraClass="listing-free-sticker" />}
          <StageTag item={item} />
          <RegionTag item={item} />
        </div>
        <h3>{item.name}</h3>
        <p className="listing-who"><span>Who can apply:</span> {item.eligibility}</p>
        <ListingDisclaimer item={item} />
        <FeeLimitNote item={item} />
      </div>
      <div className="listing-glance">
        <div className="glance-item">
          <div className="glance-value" role="group" aria-label={`Deadline: ${deadlineText}`}>
            <CalendarDays className="fact-icon" size={15} aria-hidden="true" />
            <strong>{deadlineText}</strong>
          </div>
          {days !== null && days <= 14 && <span className="mini-closing">{daysLeftText(days)}</span>}
        </div>
        <div className="glance-item">
          <div className="glance-value" role="group" aria-label={`Award: ${item.award}`}>
            <Award className="fact-icon" size={15} aria-hidden="true" />
            <strong>{item.award}</strong>
          </div>
        </div>
        <span className="verified-line">
          <span className="verified"><Check size={14} /> Verified {formatShortDate(item.verified)}</span>
          <ReportListingLink name={item.name} testId={`link-report-${index + 1}`} />
        </span>
        <OfficialLink link={item.link} name={item.name} testId={`link-official-${index + 1}`} />
        <ListingActionButtons item={item} isSaved={isSaved} onToggleSaved={onToggleSaved} onCopyLink={onCopyLink} copyStatus={copyStatus} />
      </div>
      <details className="listing-more">
        <summary aria-label={`More details for ${item.name}`}>
          <span aria-hidden="true">Details</span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <div className="expanded-details">
          <div><span>Who can apply</span><p>{item.eligibility}</p></div>
          <div>
            <span>Application fee</span>
            {/* When a condition applies, it answers "what does this cost?" more completely than
                a bare "No fee" line does, so it replaces that line rather than following it. */}
            <p>{item.feeCondition || (item.fee === 0 ? 'No fee' : `$${item.fee}`)}</p>
          </div>
          <div><span>About this call</span><p>{item.note}</p></div>
          {item.stage && <div data-testid="detail-stage"><span>Career stage</span><p>{stageTagLabels[item.stage as ListingStage] ?? ''}</p></div>}
          {optionalText(item, 'studentNote') && <div data-testid="detail-students"><span>Students</span><p>{optionalText(item, 'studentNote')}</p></div>}
          {optionalText(item, 'pays') && <div data-testid="detail-pays"><span>Pay</span><p>{optionalText(item, 'pays')}</p></div>}
          {optionalText(item, 'aiPolicy') && <div data-testid="detail-ai-policy"><span>AI policy</span><p>{optionalText(item, 'aiPolicy')}</p></div>}
          {item.deadline !== 'rolling' && (
            <div>
              <span>Deadline reminder</span>
              <p><button type="button" className="report-link calendar-button" onClick={() => downloadCalendarFile(item)} data-testid={`button-calendar-${index + 1}`}>
                <CalendarPlus size={14} aria-hidden="true" /> Add to my calendar<span className="sr-only"> ({item.name} deadline)</span>
              </button> <span className="calendar-hint">with a reminder a week before</span></p>
            </div>
          )}
          <div>
            <span>Something wrong?</span>
            <p><a className="report-link" href={reportUrlFor(item.name)} target="_blank" rel="noopener noreferrer" onClick={() => countReportClick('details', item.name)}>Report this listing<span className="sr-only">: {item.name} (opens in a new tab)</span></a></p>
          </div>
        </div>
      </details>
    </article>
  );
}

// Builds the calendar file in the browser and hands it to the visitor's calendar app.
function downloadCalendarFile(item: Listing) {
  const text = calendarFileFor(item);
  if (!text) return;
  countCalendar(item.name);
  const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${item.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}-deadline.ics`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// UK and international calls carry a small place tag; US-only calls (the usual case) carry none.
function RegionTag({ item }: { item: Listing }) {
  const label = regionTagFor(item as { region?: string; regionNote?: string });
  if (!label) return null;
  return <span className="stage-tag region-tag" data-testid="region-tag">{label}</span>;
}

// Only the two limiting tags show on the card; "open to all" is the usual case and stays in Details.
function StageTag({ item }: { item: Listing }) {
  if (item.stage !== 'early' && item.stage !== 'established') return null;
  return <span className={`stage-tag stage-${item.stage}`}>{stageTagLabels[item.stage]}</span>;
}

function TrustSection() {
  return (
    <section className="trust-section" id="how-this-list-is-kept" aria-labelledby="trust-title">
      <div className="trust-heading">
        <h2 id="trust-title">How this list is kept</h2>
      </div>
      <div className="trust-grid">
        <details className="trust-card">
          <summary title="Expand or collapse: how opportunities are found">
            <span className="trust-card-copy">
              <strong>How we find them</strong>
              <span className="trust-summary">Official sources, checked against each organization's own page.</span>
            </span>
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          <p>We scan official sources twice each month and check every opportunity against the organization's own page before it is published. Each month we re-check a sample of live listings and fix anything that has changed.</p>
        </details>
        <details className="trust-card">
          <summary title="Expand or collapse: how listings are verified">
            <span className="trust-card-copy">
              <strong>How we verify</strong>
              <span className="trust-summary">Every listing links to its source and shows when it was checked.</span>
            </span>
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          <p>Each listing links to the organization's own page, shows its verification date, and moves to “Recently closed” once the deadline passes.</p>
        </details>
        <details className="trust-card">
          <summary title="Expand or collapse: what is left out">
            <span className="trust-card-copy">
              <strong>What we leave out</strong>
              <span className="trust-summary">No reading fees, vanity anthologies, or pay-to-play contests.</span>
            </span>
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          <p>We skip reading fees, vanity anthologies, pay-to-play contests, and opportunities found only through ads or direct messages.</p>
        </details>
        <details className="trust-card">
          <summary title="Expand or collapse: how the scan is tested">
            <span className="trust-card-copy">
              <strong>How we test it</strong>
              <span className="trust-summary">We attacked our own scan to see if a scam could slip through.</span>
            </span>
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          <p>
            In our last full test, the AI scan that finds candidates stopped all 31 attacks we wrote against it: hidden fees, buried eligibility limits, lookalike organizations, and instructions planted to trick it. We've since added more, including UK cases. A monthly accuracy check re-verifies live listings against their official pages.{' '}
            <a className="report-link" href="https://github.com/Joseph-Iz/opportunity-board/tree/main/redteam#results" target="_blank" rel="noopener noreferrer">Read the results</a>, including what the test doesn't prove.
          </p>
        </details>
      </div>
    </section>
  );
}

// The site's pages (the board, the campus edition preview, the submission guide, the privacy
// policy and the Claude connector guide) have no server, so the address after "#" picks which one shows. main.tsx wraps it in an error boundary.
function App() {
  const view = useView();
  const theme = useTheme();
  const chrome: ChromeProps = { view, ...theme };
  useEffect(() => { countView(view); }, [view]);
  if (view === 'campus') return <CampusEdition chrome={chrome} />;
  if (view === 'prepare') return <PrepareGuide chrome={chrome} />;
  if (view === 'privacy') return <PrivacyPage chrome={chrome} />;
  if (view === 'claude') return <ConnectorGuide chrome={chrome} />;
  return <Home chrome={chrome} />;
}

export default App;
