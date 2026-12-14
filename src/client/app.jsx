import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api.js';
import { readSession, storeSession } from './session.js';
import logo from './assets/nextplay.png';
import './styles.css';

const Session = createContext();
const statuses = { planned: 'Planned', playing: 'Playing', completed: 'Completed', dropped: 'Dropped' };
const emptyBacklogFilters = { status: '', platform: '', genre: '' };
const rateLabel = rating => rating == null ? 'Unrated' : rating + ' / 5';
const listPath = id => '/backlogs/' + encodeURIComponent(id);
const readRoute = () => (location.hash.slice(1) || 'catalogue').split('/');
const navigate = path => { location.hash = path; };

function useData(path, token, scope = path) {
  const [result, setResult] = useState(null);
  const [lastSuccess, setLastSuccess] = useState(null);
  const [revision, refresh] = useState(0);
  const reload = useCallback(() => refresh(previous => previous + 1), []);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api(path, { token, signal: controller.signal }).then(
      data => {
        if (controller.signal.aborted) return;
        setLastSuccess({ path, scope, token, data });
        setResult({ path, token, revision, data });
      },
      error => { if (!controller.signal.aborted) setResult({ path, token, revision, error }); }
    );
    return () => controller.abort();
  }, [path, token, revision, scope]);
  const settled = result && result.path === path && result.token === token && result.revision === revision;
  const error = settled ? result.error : undefined;
  const keepLast = path && lastSuccess?.scope === scope && lastSuccess.token === token &&
    (!error || [0, 502, 503, 504].includes(error.status));
  return { data: (settled ? result.data : undefined) ?? (keepLast ? lastSuccess.data : undefined), error,
    dataPath: settled && result.data !== undefined ? path : keepLast ? lastSuccess.path : undefined,
    reload };
}

function Heading({ title, children, compact }) {
  return <header className={'intro' + (compact ? ' compact-view' : '')}>
    <h1>{title}</h1>{children && <p>{children}</p>}
  </header>;
}

function Notice({ error, retry, children }) {
  return <div className="notice" role={error ? 'alert' : undefined}>
    <p role={error ? undefined : 'status'}>{error?.message ?? children ?? 'Loading…'}</p>
    {retry && <button className="button secondary" onClick={retry}>Retry</button>}
  </div>;
}

function WikidataDetails({ game }) {
  const { data, error } = useData(game.wikidataId ? '/games/' + game.id + '/wikidata' : null);
  const website = data?.officialWebsite ?? game.officialWebsite;
  const fields = data?.wikidataFields ?? [];
  if (!game.wikidataId && !website) return null;
  const message = {
    wikidata: 'Retrieved from Wikidata.',
    cache: 'Using cached Wikidata data.',
    local: 'Showing information from the local catalogue.'
  };
  return <section className="game-source" aria-label="Wikidata details">
    <div className="section-head">
      <h2>Game information</h2>
      {game.wikidataId && <a className="text-button" href={data?.sourceUrl ?? 'https://www.wikidata.org/wiki/' + game.wikidataId}
        target="_blank" rel="noopener noreferrer">Wikidata {game.wikidataId}</a>}
    </div>
    {game.wikidataId && <p className="muted" role="status">{data ? message[data.status] :
      error ? message.local : 'Checking Wikidata…'}</p>}
    {fields.includes('label') && <p className="source-label">{data.label}</p>}
    {fields.includes('description') && <p className="source-description">{data.description}</p>}
    {website && <a className="art-credit" href={website} target="_blank" rel="noopener noreferrer">Official website</a>}
  </section>;
}

function Chips({ values }) {
  return <ul className="chips" aria-label="Platforms">{values.map(value =>
    <li className="chip" key={value}>{value}</li>
  )}</ul>;
}

function Artwork({ game }) {
  const [failed, setFailed] = useState(false);
  if (!game.artwork || failed) return null;
  return <img className="game-art" src={game.artwork.url} alt="" loading="lazy"
    decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

function Card({ game }) {
  return <article className="card">
    <div className="card-art"><Artwork game={game} /></div>
    <div className="card-body">
      <div className="card-top"><span className="eyebrow">{game.genre}</span><span className="muted">{game.year}</span></div>
      <h2><a href={'#game/' + game.id}>{game.title}</a></h2>
      <Chips values={game.platforms} />
    </div>
  </article>;
}

function Pages({ data, onPage }) {
  const last = Math.max(1, Math.ceil(data.total / data.pageSize));
  if (last === 1 && data.page === 1) return null;
  return <nav className="pagination" aria-label="Pagination">
    <button className="button secondary compact" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous</button>
    <span className="muted">Page {data.page} of {last}</span>
    <button className="button secondary compact" disabled={data.page >= last} onClick={() => onPage(data.page + 1)}>Next</button>
  </nav>;
}

function Select({ label, name, values, placeholder, disabledPlaceholder, ...options }) {
  return <label><span>{label}</span><select name={name} aria-label={label} {...options}>
    {placeholder && <option value="" disabled={disabledPlaceholder}>{placeholder}</option>}
    {values.map(value => {
      const [key, title] = Array.isArray(value) ? value : [value, value];
      return <option key={key} value={key}>{title}</option>;
    })}
  </select></label>;
}

function ActionForm({ run, children, className, purpose }) {
  const { handleError } = useContext(Session);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try { await run(fields); }
    catch (failure) { if (!handleError(failure)) setError(failure.message); }
    finally { setBusy(false); }
  }
  return <form className={className} data-form={purpose} aria-busy={busy || undefined}
    onSubmit={submit}>{children(busy, error)}</form>;
}

function GenreError({ retry }) {
  return <div className="notice" role="alert">
    <p>Genre choices are unavailable. You can still search without a genre.</p>
    <button className="button secondary" onClick={retry}>Retry genres</button>
  </div>;
}

function Catalogue({ criteria, setCriteria, online }) {
  const [query, setQuery] = useState(criteria.q);
  const genres = useData('/games/genres');
  const games = useData('/games?' + new URLSearchParams(criteria));
  const reloadGames = games.reload;
  const reloadGenres = genres.reload;
  useEffect(() => {
    const recover = () => { reloadGames(); reloadGenres(); };
    window.addEventListener('online', recover);
    return () => window.removeEventListener('online', recover);
  }, [reloadGames, reloadGenres]);
  return <>
    <Heading title="Game catalogue">Find games across PC and consoles and add them to your private backlog.</Heading>
    <div className="toolbar">
      <form className="search" onSubmit={event => {
        event.preventDefault();
        const q = query.trim();
        if (q === criteria.q && criteria.page === 1) reloadGames();
        else setCriteria({ ...criteria, q, page: 1 });
      }}>
        <label>Search by title or platform <input type="search" value={query} maxLength={80}
          placeholder="e.g. Portal 2 or Nintendo Switch" onChange={event => setQuery(event.target.value)} /></label>
        <Select label="Genre" name="genre" values={filterChoices(genres.data ?? [], criteria.genre)}
          placeholder="All genres" value={criteria.genre}
          onChange={event => setCriteria({ q: query.trim(), genre: event.target.value, page: 1 })} />
        <button className="button">Search</button>
        {(criteria.q || criteria.genre) && <button className="button secondary" type="button" onClick={() => {
          setQuery('');
          setCriteria({ q: '', genre: '', page: 1 });
        }}>Clear</button>}
      </form>
      {games.data && <p className="results" role="status">{games.data.total} {games.data.total === 1 ? 'game' : 'games'}</p>}
    </div>
    {genres.error && !games.error && <GenreError retry={reloadGenres} />}
    {online && games.data?.cached && !games.error &&
      <Notice retry={games.reload}>Showing saved catalogue results.</Notice>}
    {games.data && games.error && <Notice error={games.error} retry={games.reload} />}
    {!games.data ? <Notice error={games.error} retry={games.error && games.reload} /> :
      games.data.items.length ? <section className="cards" aria-label="Game results">
        {games.data.items.map(game => <Card game={game} key={game.id} />)}
      </section> : <Notice>No games match these filters. Try another title, platform or genre.</Notice>}
    {games.data && <Pages data={games.data} onPage={page => setCriteria({ ...criteria, page })} />}
  </>;
}

function GameDetail({ id }) {
  const { session, token, setModal, notify, mutate } = useContext(Session);
  const gameQuery = useData('/games/' + encodeURIComponent(id));
  const lists = useData(session ? '/backlogs' : null, token);
  useSessionExpiry(lists.error);
  const game = gameQuery.data;
  if (!game) return <Notice error={gameQuery.error} retry={gameQuery.error && gameQuery.reload} />;
  let action;
  if (!session) action = <button className="button" onClick={() => setModal({ kind: 'signin' })}>Sign in to add a game</button>;
  else if (!lists.data) action = <Notice error={lists.error} retry={lists.error && lists.reload}>Loading your backlogs…</Notice>;
  else if (!lists.data.length) action = <button className="button" onClick={() => setModal({
    kind: 'new-list', done: lists.reload
  })}>Create a backlog</button>;
  else action = <ActionForm run={async ({ backlogId, platform }) => {
    await mutate(listPath(backlogId) + '/items', 'POST', { gameId: game.id, platform });
    notify('Game added to backlog.');
    navigate('backlogs/' + backlogId);
  }}>{(busy, error) => <>
    <Select label="Backlog" name="backlogId" values={lists.data.map(row => [row.id, row.name])} required />
    <Select label="Platform" name="platform" values={game.platforms}
      placeholder={game.platforms.length > 1 ? 'Choose PC or console' : undefined}
      defaultValue={game.platforms.length > 1 ? '' : game.platforms[0]} disabledPlaceholder required />
    <button className="button" disabled={busy}>Add to backlog</button>
    <p className="form-error" role="alert">{error}</p>
  </>}</ActionForm>;
  return <>
    <a className="text-button" href="#catalogue">← Back to catalogue</a>
    <article className="detail">
      <div className="detail-art"><Artwork game={game} key={game.id} /></div>
      <div className="detail-body">
        <p className="eyebrow">{game.genre} / {game.year}</p><h1>{game.title}</h1>
        <Chips values={game.platforms} /><p className="description">{game.description}</p>
        <div className="actions">{action}</div>
        {game.artwork && <a className="art-credit" href={game.artwork.sourceUrl} rel="noopener noreferrer" target="_blank">Artwork source</a>}
        <WikidataDetails game={game} />
      </div>
    </article>
  </>;
}

function useSessionExpiry(error) {
  const { session, handleError } = useContext(Session);
  useEffect(() => {
    if (session && error?.status === 401) handleError(error);
  }, [session, error, handleError]);
}

function entryFields(item) {
  return {
    status: item.status,
    platform: item.platform ?? '',
    rating: item.rating == null ? '' : String(item.rating),
    notes: item.notes
  };
}

function GameEntry({ item, listId, open, onToggle, onRemove, onSave }) {
  const { session, drafts, mutate, notify } = useContext(Session);
  const key = session.user.id + '/' + listId + '/' + item.gameId;
  const [saved, setSaved] = useState(item);
  const [draft, setDraft] = useState(() => drafts.current.get(key) ?? entryFields(item));
  const pending = drafts.current.has(key);
  const title = item.game.title;
  const editor = 'entry-editor-' + item.gameId;
  function edit(field, value) {
    const updated = { ...draft, [field]: value };
    const original = entryFields(saved);
    const changed = Object.keys(original).some(name => original[name] !== updated[name]);
    if (changed) drafts.current.set(key, updated);
    else drafts.current.delete(key);
    setDraft(updated);
  }
  function discard() {
    drafts.current.delete(key);
    setDraft(entryFields(saved));
  }
  return <article className="entry">
    <header className="section-head">
      <div>
        <h3>{title}</h3>
        <p className="muted entry-meta"><span>{saved.platform ?? 'Platform not set'}</span>
          <span aria-hidden="true">·</span><span>{rateLabel(saved.rating)}</span></p>
      </div>
      <div className="actions">
        {pending && <span className="draft-label" role="status">Unsaved changes</span>}
        <span className="status" data-progress={saved.status}>{statuses[saved.status]}</span>
        <button className="button secondary compact entry-toggle" type="button" aria-expanded={open} aria-controls={editor}
          aria-label={(open ? 'Close ' : 'Edit ') + title} onClick={onToggle}>{open ? 'Close' : 'Edit'}</button>
      </div>
    </header>
    <div className="entry-editor" id={editor} hidden={!open}>
      <ActionForm purpose="edit" run={async () => {
        const { platform, status, rating, notes } = draft;
        const body = { status, rating: rating === '' ? null : Number(rating), notes };
        if (platform) body.platform = platform;
        const result = await mutate(listPath(listId) + '/items/' + item.gameId, 'PATCH', body);
        setSaved(result);
        if (drafts.current.get(key) === draft) drafts.current.delete(key);
        onSave();
        notify('Changes saved.');
      }}>{(busy, error) => <>
        <fieldset className="entry-fields" disabled={busy} aria-label="Game progress">
          <Select label="Status" name="status" values={Object.entries(statuses)} value={draft.status}
            data-progress={draft.status} onChange={event => edit('status', event.target.value)} />
          <Select label="Platform" name="platform" values={item.snapshot.platforms} value={draft.platform}
            placeholder={!draft.platform ? 'Choose PC or console' : undefined} disabledPlaceholder
            onChange={event => edit('platform', event.target.value)} />
          <Select label="Rating" name="rating" values={[1, 2, 3, 4, 5].map(rating => [rating, rateLabel(rating)])}
            placeholder="Unrated" value={draft.rating} onChange={event => edit('rating', event.target.value)} />
          <label>Private notes <textarea rows="2" maxLength={2000} placeholder="Where did you leave off?"
            value={draft.notes} onChange={event => edit('notes', event.target.value)} /></label>
        </fieldset>
        <p className="form-error" role="alert">{error}</p>
        <div className="actions">
          <button className="button" disabled={busy || !pending}>{busy ? 'Saving...' : 'Save changes'}</button>
          {pending && <button className="button secondary" type="button" disabled={busy}
            onClick={discard}>Discard changes</button>}
          <button className="button secondary" type="button" onClick={onRemove} disabled={busy}>Remove game</button>
        </div>
      </>}</ActionForm>
    </div>
  </article>;
}

function filterChoices(values, selected) {
  return selected && !values.includes(selected) ? [...values, selected].sort() : values;
}

function BacklogOverview({ overview, filters, onFilter, onResume, showingQuery }) {
  const { counts, averageRating, platforms, genres, resume, suggestion } = overview;
  return <>
    <dl className="backlog-stats" aria-label="Progress across this backlog">
      {Object.entries(statuses).map(([status, title]) => <div data-progress={status} key={status}>
        <dt>{title}</dt><dd>{counts[status]}</dd>
      </div>)}
      <div><dt>Average rating</dt><dd>{averageRating == null ? 'Unrated' : rateLabel(averageRating.toFixed(1))}</dd></div>
    </dl>
    <div className="backlog-filters" role="group" aria-label="Filter backlog">
      <Select label="Status" name="status" values={Object.entries(statuses)} placeholder="All statuses" value={filters.status}
        onChange={event => onFilter({ ...filters, status: event.target.value })} />
      <Select label="Platform" name="platform" values={filterChoices(platforms, filters.platform)} placeholder="All platforms"
        value={filters.platform} onChange={event => onFilter({ ...filters, platform: event.target.value })} />
      <Select label="Genre" name="genre" values={filterChoices(genres, filters.genre)} placeholder="All genres"
        value={filters.genre} onChange={event => onFilter({ ...filters, genre: event.target.value })} />
      {Object.values(filters).some(Boolean) && <button className="button secondary" type="button"
        onClick={() => onFilter(emptyBacklogFilters)}>Clear filters</button>}
    </div>
    {(resume || (showingQuery && counts.planned > 0)) && <div className="backlog-shortcuts">
      {resume && <section className="backlog-shortcut" aria-labelledby="resume-title">
        <h3 id="resume-title">Resume playing</h3>
        <p>{resume.title}{resume.platform && <span className="muted"> · {resume.platform}</span>}</p>
        {resume.notes && <p className="resume-note muted">{resume.notes}</p>}
        <button className="text-button" type="button" onClick={() => onResume(resume)}>Open progress</button>
      </section>}
      {showingQuery && counts.planned > 0 && <section className="backlog-shortcut" aria-labelledby="suggestion-title">
        <h3 id="suggestion-title">What to play next</h3>
        {suggestion ? <>
          <p><a className="text-button" href={'#game/' + suggestion.gameId}>{suggestion.title}</a></p>
          <p className="muted">Planned · {suggestion.genre}{suggestion.platform && ' · ' + suggestion.platform}</p>
        </> : <p className="muted">No planned games match your platform and genre filters.</p>}
      </section>}
    </div>}
  </>;
}

function Backlogs({ id }) {
  const { session, token, setModal, handleError, mutate, notify, drafts } = useContext(Session);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(emptyBacklogFilters);
  const [open, setOpen] = useState(null);
  const [resumeFocus, setResumeFocus] = useState(null);
  const [exporting, setExporting] = useState(false);
  const lists = useData(session ? '/backlogs' : null, token);
  const activeId = id ?? lists.data?.[0]?.id;
  const params = new URLSearchParams({ page });
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const viewPath = session && activeId ? listPath(activeId) + '/view?' + params : null;
  const view = useData(viewPath, token, activeId);
  const active = view.data;
  const showingQuery = view.dataPath === viewPath;
  useSessionExpiry(lists.error ?? view.error);
  useEffect(() => {
    if (!active || !showingQuery) return;
    const last = Math.max(1, Math.ceil(active.total / active.pageSize));
    if (page > last) setPage(last);
  }, [active, page, showingQuery]);
  useEffect(() => {
    if (!resumeFocus || (!showingQuery && !view.error)) return;
    if (showingQuery) document.getElementById('entry-editor-' + resumeFocus)?.querySelector('select')?.focus();
    setResumeFocus(null);
  }, [resumeFocus, showingQuery, view.error]);

  function applyFilters(next) {
    setFilters(next);
    setPage(1);
    setOpen(null);
    setResumeFocus(null);
  }

  function resumeGame({ gameId, position }) {
    setFilters({ ...emptyBacklogFilters, status: 'playing' });
    setPage(Math.ceil(position / active.pageSize));
    setOpen(gameId);
    setResumeFocus(gameId);
  }

  function deleteDrafts(item) {
    const prefix = session.user.id + '/' + activeId + '/';
    if (item) drafts.current.delete(prefix + item.gameId);
    else for (const key of drafts.current.keys()) {
      if (key.startsWith(prefix)) drafts.current.delete(key);
    }
  }

  async function exportList() {
    setExporting(true);
    try {
      const file = await api(listPath(activeId) + '/export.csv', { token, csv: true });
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'nextplay-backlog.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify('Backlog exported.');
    } catch (error) {
      if (!handleError(error)) notify(error.message);
    } finally { setExporting(false); }
  }

  function remove(item) {
    const title = item ? 'Remove game' : 'Delete backlog';
    setModal({
      kind: 'confirm', title,
      message: item ? 'Remove ' + item.game.title + ' from ' + active.name + '?' : 'Delete ' + active.name + ' and its saved games and notes?',
      run: async () => {
        await mutate(listPath(activeId) + (item ? '/items/' + item.gameId : ''), 'DELETE');
        deleteDrafts(item);
        setModal(null);
        if (item) {
          setOpen(null);
          view.reload();
        } else navigate('backlogs');
        lists.reload();
        notify(item ? 'Game removed.' : 'Backlog deleted.');
      }
    });
  }
  const heading = <Heading title="My backlogs" compact />;
  if (!session) return <>{heading}<div className="notice">
    <p>Sign in to see and manage your private backlogs.</p>
    <button className="button" onClick={() => setModal({ kind: 'signin' })}>Sign in</button>
  </div></>;
  if (!lists.data) return <>{heading}<Notice error={lists.error} retry={lists.error && lists.reload} /></>;

  return <>{heading}<div className="workspace">
    <aside aria-label="Backlogs">
      <button className="button" onClick={() => setModal({
        kind: 'new-list', done: list => navigate('backlogs/' + list.id)
      })}>+ New backlog</button>
      <ul className="lists">{lists.data.map(row => <li key={row.id}><a href={'#backlogs/' + row.id}
        aria-current={activeId === row.id ? 'page' : undefined}>
        <span>{row.name}</span><span className="muted" aria-label={row.itemCount + ' games'}>{row.itemCount}</span>
      </a></li>)}</ul>
    </aside>
    <section className="backlog-content" aria-label="Selected backlog">
      {lists.error && <Notice error={lists.error} retry={lists.reload} />}
      {active && view.error && <Notice error={view.error} retry={view.reload} />}
      {!activeId ? <Notice>Create a private backlog to start tracking your games.</Notice>
        : view.error?.status === 404 ? <div className="notice" role="alert">
          <p>{view.error.message}</p><a className="button secondary" href="#backlogs">Back to my backlogs</a>
        </div> : !active ? <Notice error={view.error} retry={view.error && view.reload} /> : <>
          <div className="section-head">
            <div><h2>{active.name}</h2><p className="muted">{active.overview.total} {active.overview.total === 1 ? 'game' : 'games'}</p></div>
            <div className="actions">
              <button className="button secondary compact" onClick={() => setModal({
                kind: 'rename-list', list: active, done: () => { view.reload(); lists.reload(); }
              })}>Rename</button>
              <button className="button secondary compact" onClick={exportList} disabled={exporting}>Export CSV</button>
              <button className="button secondary compact" onClick={() => remove()}>Delete backlog</button>
            </div>
          </div>
          {active.overview.total > 0 && <BacklogOverview overview={active.overview} filters={filters}
            onFilter={applyFilters} onResume={resumeGame} showingQuery={showingQuery} />}
          {showingQuery ? <>
            {active.stale && <p className="notice warning">Showing saved game information while the catalogue is unavailable.</p>}
            {active.items.map(item => <GameEntry key={active.id + '/' + item.gameId} item={item} listId={active.id}
              open={open === item.gameId} onToggle={() => setOpen(open === item.gameId ? null : item.gameId)}
              onRemove={() => remove(item)} onSave={view.reload} />)}
            {!active.overview.total ? <p className="notice">This backlog is empty. <a className="text-button" href="#catalogue">Browse the catalogue</a> to add a game.</p>
              : !active.total && <p className="notice" role="status">No games match these filters.</p>}
            <Pages data={active} onPage={next => { setOpen(null); setPage(next); }} />
          </> : !view.error && <Notice>Loading games…</Notice>}
        </>}
    </section>
  </div></>;
}

function Modal({ modal }) {
  const { setModal, saveSession, mutate, notify } = useContext(Session);
  const ref = useRef(null);
  const { kind } = modal;
  useEffect(() => { ref.current.showModal(); }, []);
  const auth = kind === 'signin' || kind === 'register';
  const register = kind === 'register';
  const rename = kind === 'rename-list';
  const title = auth ? (register ? 'Create account' : 'Sign in')
    : modal.title ?? (rename ? 'Rename backlog' : 'New backlog');

  async function run(fields) {
    if (kind === 'confirm') return modal.run();
    if (auth) {
      if (register) {
        await api('/users', { method: 'POST', body: fields });
        setModal({ kind: 'signin', email: fields.email, notice: 'Account created. Sign in with your password.' });
      } else {
        const session = await api('/auth/token', { method: 'POST', body: fields });
        saveSession(session);
        setModal(null);
        notify('Signed in.');
      }
      return;
    }
    const result = await mutate(rename ? listPath(modal.list.id) : '/backlogs', rename ? 'PATCH' : 'POST', fields);
    setModal(null);
    modal.done(result);
    notify(rename ? 'Backlog renamed.' : 'Backlog created.');
  }

  function dismiss() {
    // Closing the native dialog restores focus before React unmounts it.
    ref.current.close();
    setModal(null);
  }

  return <dialog ref={ref} aria-labelledby="dialog-title" onCancel={event => {
    event.preventDefault();
    if (!event.currentTarget.querySelector('form[aria-busy="true"]')) dismiss();
  }}>
    <div id="dialog-content">
      <h2 id="dialog-title">{title}</h2>
      <ActionForm key={kind} run={run}>{(busy, error) => <>
        {auth ? <>
          {modal.notice && <p>{modal.notice}</p>}
          <label>Email <input type="email" name="email" maxLength={254} autoComplete="username"
            defaultValue={modal.email} required autoFocus={!modal.email} /></label>
          <label>Password <input type="password" name="password" minLength={register ? 8 : 1} maxLength={128}
            autoComplete={register ? 'new-password' : 'current-password'} required autoFocus={!!modal.email} /></label>
          {register && <p>Use at least eight characters.</p>}
        </> : kind === 'confirm' ? <p>{modal.message}</p> :
          <label>Name <input name="name" defaultValue={modal.list?.name} maxLength={80} required autoFocus /></label>}
        <p className="form-error" role="alert">{error}</p>
        <div className="actions">
          <button className={'button' + (kind === 'confirm' ? ' danger' : '')} disabled={busy}>
            {rename ? 'Save name' : kind === 'new-list' ? 'Create backlog' : title}
          </button>
          <button type="button" className="button secondary" onClick={dismiss}
            autoFocus={kind === 'confirm'} disabled={busy}>Cancel</button>
        </div>
        {auth && <button className="text-button" type="button" disabled={busy} onClick={() =>
          setModal({ kind: register ? 'signin' : 'register' })}>{register ? 'Use an existing account' : 'Create an account'}</button>}
      </>}</ActionForm>
    </div>
  </dialog>;
}

function Recommendations() {
  const platforms = useData('/games/platforms');
  const genres = useData('/games/genres');
  const [result, setResult] = useState(null);
  return <>
    <Heading title="What to play">Choose a platform, genre or mood to get a recommendation from the NextPlay catalogue.</Heading>
    <section className="recommendations">
      {platforms.error && <Notice error={platforms.error} retry={platforms.reload} />}
      {genres.error && <GenreError retry={genres.reload} />}
      <ActionForm className="smart-controls" run={async fields => {
        setResult(null);
        const body = Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
        setResult(await api('/smart/recommendations', { method: 'POST', body }));
      }}>{(busy, error) => <>
        <Select label="Platform" name="platform" values={platforms.data ?? []} placeholder="Any platform" disabled={busy || !platforms.data} />
        <Select label="Genre" name="genre" values={genres.data ?? []} placeholder="Any genre" disabled={busy || !genres.data} />
        <Select label="Mood" name="mood" disabled={busy} values={[['story', 'An immersive story'], ['challenge', 'A challenge'],
          ['relax', 'Something relaxed'], ['co-op', 'Something to play together']]} placeholder="Any mood" />
        <button className="button" disabled={busy}>{busy ? 'Finding a game…' : 'Recommend a game'}</button>
        <p className="form-error" role="alert">{error}</p>
      </>}</ActionForm>
      {result && <div className="recommendation-result" role="status">
        <p className="eyebrow">{result.source === 'llm' ? 'AI recommendation' : 'Catalogue suggestion'}</p>
        {result.recommendations.length ? result.recommendations.map(({ game, reason }) =>
          <div className="recommendation-pick" key={game.id}><Card game={game} /><p>{reason}</p></div>
        ) : <p>No games meet these preferences. Try a different genre or platform.</p>}
      </div>}
    </section>
  </>;
}

function App() {
  const [route, setRoute] = useState(readRoute);
  const [session, setSession] = useState(readSession);
  const [criteria, setCriteria] = useState({ q: '', genre: '', page: 1 });
  const [modal, setModal] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [install, setInstall] = useState(null);
  const [online, setOnline] = useState(navigator.onLine);
  const drafts = useRef(new Map());
  const timer = useRef(null);
  const main = useRef(null);
  const token = session?.accessToken;
  const [section, id] = route;

  useEffect(() => {
    const routeChanged = () => { setRoute(readRoute()); main.current.focus(); };
    const updateNetwork = () => setOnline(navigator.onLine);
    const warnBeforeLeaving = event => {
      if (!drafts.current.size) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const installReady = event => { event.preventDefault(); setInstall(event); };
    const installed = () => setInstall(null);
    window.addEventListener('beforeunload', warnBeforeLeaving);
    window.addEventListener('hashchange', routeChanged);
    window.addEventListener('online', updateNetwork);
    window.addEventListener('offline', updateNetwork);
    window.addEventListener('beforeinstallprompt', installReady);
    window.addEventListener('appinstalled', installed);
    return () => {
      window.removeEventListener('beforeunload', warnBeforeLeaving);
      window.removeEventListener('hashchange', routeChanged);
      window.removeEventListener('online', updateNetwork);
      window.removeEventListener('offline', updateNetwork);
      window.removeEventListener('beforeinstallprompt', installReady);
      window.removeEventListener('appinstalled', installed);
      clearTimeout(timer.current);
    };
  }, []);

  function saveSession(value) {
    storeSession(value);
    if (value) {
      for (const key of drafts.current.keys()) {
        if (!key.startsWith(value.user.id + '/')) drafts.current.delete(key);
      }
    }
    setSession(value);
  }
  function notify(message) {
    clearTimeout(timer.current);
    setFeedback(message);
    timer.current = setTimeout(() => setFeedback(''), 4000);
  }
  function handleError(error) {
    if (!session || error.status !== 401) return false;
    saveSession(null);
    setModal({ kind: 'signin', notice: 'Your session expired. Sign in again to continue.' });
    return true;
  }
  function finishSignOut() {
    drafts.current.clear();
    saveSession(null);
    setModal(null);
    notify('Signed out.');
  }
  function signOut() {
    const count = drafts.current.size;
    if (!count) return finishSignOut();
    const scope = count === 1 ? 'one game' : count + ' games';
    setModal({
      kind: 'confirm',
      title: 'Discard changes and sign out',
      message: 'You have unsaved changes for ' + scope + '. Signing out will discard them.',
      run: finishSignOut
    });
  }
  const actions = { session, token, drafts, setModal, saveSession, notify, handleError,
    mutate: (path, method, body) => api(path, { method, body, token }) };
  const page = section === 'game' && id ? <GameDetail key={id} id={id} /> :
    section === 'backlogs' ? <Backlogs key={id ?? 'default'} id={id} /> :
      section === 'recommendations' ? <Recommendations /> :
        <Catalogue criteria={criteria} setCriteria={setCriteria} online={online} />;
  return <Session.Provider value={actions}>
    <a className="skip" href="#main" onClick={event => { event.preventDefault(); main.current.focus(); }}>Skip to content</a>
    <header className="topbar"><div className="shell masthead">
      <a className="brand" href="#catalogue"><img src={logo} alt="NextPlay" width="155" height="52" /></a>
      <nav aria-label="Main navigation">
        <a href="#catalogue" aria-current={section === 'catalogue' || section === 'game' ? 'page' : undefined}>Catalogue</a>
        <a href="#backlogs" aria-current={section === 'backlogs' ? 'page' : undefined}>My backlogs</a>
        <a href="#recommendations" aria-current={section === 'recommendations' ? 'page' : undefined}>What to play</a>
      </nav>
      <button className="button secondary compact" id="account-action" title={session ? 'Signed in as ' + session.user.email : undefined}
        onClick={session ? signOut : () => setModal({ kind: 'signin' })}>{session ? 'Sign out' : 'Sign in'}</button>
    </div></header>
    <main className="shell" id="main" tabIndex={-1} ref={main}>
      {!online && <p className="notice warning" role="status">Offline. You can browse the saved catalogue.</p>}
      {page}
    </main>
    {feedback && <p className="toast" role="status">{feedback}</p>}
    {modal && <Modal modal={modal} />}
    <footer className="shell footer">
      <span>NextPlay</span>
      {install && <button className="button secondary compact" onClick={async () => {
        await install.prompt();
        setInstall(null);
      }}>Install NextPlay</button>}
      <a href="/docs/">API documentation</a>
    </footer>
  </Session.Provider>;
}

createRoot(document.getElementById('app')).render(<App />);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(registration => {
    const refreshCatalogue = () => registration.active?.postMessage('save-catalogue');
    window.addEventListener('online', refreshCatalogue);
    if (navigator.onLine) refreshCatalogue();
  }).catch(error => console.warn('Offline support is unavailable.', error));
}
