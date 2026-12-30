import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, CalendarDays, Check, Gamepad2, Pencil, Users, X } from 'lucide-react';
import { AI_SLOP_CATEGORY, api, type EventSubmission, type HubEvent } from '../api';
import { GeneratedCover } from '../components/GameCard';
import './events.css';

export type Navigate = (path: string) => void;

export function useEventData<T>(load: (id: string) => Promise<T>, id = '') {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    setLoading(true);
    setAttempt(n => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    setError('');
    load(id).then(result => {
      if (active) setData(result);
    }).catch((err: Error) => {
      if (active) setError(err.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [load, id, attempt]);

  const status = error ? (
    <div className="hub-panel flex flex-wrap items-center justify-between gap-3 p-4">
      <p role="alert" className="text-sm text-rose-300">{error}</p>
      <button className="hub-btn" onClick={reload}>重试</button>
    </div>
  ) : !data && <div role="status" className="hub-panel h-40 animate-pulse"><span className="sr-only">正在加载…</span></div>;

  return { data, status, reload, loading };
}

const formatDateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export const timeZone = formatDateTime.resolvedOptions().timeZone;

export function EventTime({ iso }: { iso: string }) {
  return <time dateTime={iso} className="whitespace-nowrap tabular-nums">{formatDateTime.format(new Date(iso))}</time>;
}

const phases = { registration: '报名中', active: '投递中', upcoming: '即将开始', ended: '已结束' };

export function EventStatus({ event }: { event: HubEvent }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
      <span className="event-phase" data-phase={event.published ? event.registration_open ? 'active' : event.phase : 'draft'}>
        {event.published ? event.registration_open && event.phase !== 'active' ? phases.registration : phases[event.phase] : '草稿'}
      </span>
      {event.registration_open && event.phase === 'active' && <span className="text-teal-200">报名中</span>}
      <span className="text-violet-200">{event.kind === 'game_jam' ? 'Game Jam' : '社区活动'}</span>
      {event.joined && <span className="inline-flex items-center gap-1 text-teal-200"><Check size={15} aria-hidden />已报名</span>}
    </div>
  );
}

export function EventStats({ event }: { event: HubEvent }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-slate-300">
      <span className="inline-flex items-center gap-1.5"><Users size={16} aria-hidden />{event.participant_count} 人报名</span>
      <span className="inline-flex items-center gap-1.5">
        <Gamepad2 size={17} aria-hidden />{event.submission_count} 件作品
      </span>
    </div>
  );
}

interface ListProps {
  admin?: boolean;
  signedIn?: boolean;
  onNavigate: Navigate;
}

// Keep both the list filters and the submission form current at start/end boundaries.
export function usePhaseTimer(events: HubEvent | HubEvent[] | undefined, reload: () => void) {
  useEffect(() => {
    if (!events) return;
    const items = Array.isArray(events) ? events : [events];
    const now = Date.now();
    const boundaries = items.flatMap(e => [e.registration_starts_at, e.registration_ends_at, e.starts_at, e.ends_at])
      .map(Date.parse).filter(t => t > now);
    // Pick up manual openings without requiring a participant to refresh.
    const timer = window.setTimeout(reload, Math.min(60_000, Math.min(...boundaries) - now + 250));
    const focus = () => { if (!document.hidden) reload(); };
    document.addEventListener('visibilitychange', focus);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', focus); };
  }, [events, reload]);
}

export function EventList({ admin, signedIn, onNavigate }: ListProps) {
  const { data, status, reload } = useEventData(admin ? api.listAdminEvents : api.listEvents);
  const [filter, setFilter] = useState('all');
  usePhaseTimer(data, reload);
  if (!data || status) return status;

  const options = { all: '全部', ...phases, ...(admin ? { draft: '草稿' } : signedIn ? { joined: '已报名' } : {}) };
  const items = data.filter(event => {
    if (filter === 'all') return true;
    if (filter === 'draft') return !event.published;
    if (filter === 'joined') return event.joined;
    if (!event.published) return false;
    if (filter === 'registration') return event.registration_open;
    return event.phase === filter && (!event.registration_open || filter === 'active');
  });

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div role="group" aria-label="筛选活动" className="flex flex-wrap gap-1 max-sm:w-full max-sm:justify-between">
          {Object.entries(options).map(([value, label]) => (
            <button key={value} className="hub-tab max-sm:px-1.5" aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {label}
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-400" role="status">{items.length} 场活动 · {timeZone}</p>
      </div>
      {items.length === 0 && <div className="hub-panel grid justify-items-center gap-3 px-5 py-14 text-center text-slate-300">
        <CalendarDays size={32} className="text-violet-300" aria-hidden />
        <p>{!data.length ? (admin ? '还没有活动，点击「新建活动」开始筹备。' : '暂时没有公开活动。')
          : filter === 'joined' ? '你还没有报名活动。' : '没有符合条件的活动。'}</p>
        {filter !== 'all' && <button className="hub-btn" onClick={() => setFilter('all')}>查看全部活动</button>}
      </div>}
      <ul className="grid gap-4">
        {items.map(event => {
          const start = new Date(event.starts_at);
          const path = `${admin ? '/admin' : ''}/events/${event.id}`;
          return (
            <li key={event.id}>
              <a className="hub-panel event-ticket" href={path} onClick={e => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onNavigate(path);
              }}>
                <span className="event-date" aria-hidden>
                  <span>{start.getMonth() + 1} 月</span>
                  <strong className="font-mono-num">{String(start.getDate()).padStart(2, '0')}</strong>
                </span>
                <div className="min-w-0 space-y-2">
                  <EventStatus event={event} />
                  <h2 className="line-clamp-2 text-lg font-bold text-white sm:text-xl">{event.title}</h2>
                  <p className="text-sm text-slate-300">
                    {event.registration_open ? event.registration_override ? '主办方已手动开放报名' : <>报名截止 <EventTime iso={event.registration_ends_at} /></>
                      : event.phase === 'upcoming' && !event.joined ? <>报名 <EventTime iso={event.registration_starts_at} /> 至 <EventTime iso={event.registration_ends_at} /></> : null}
                  </p>
                </div>
                <div className="event-schedule space-y-2">
                  <div className="flex flex-wrap items-center gap-x-1 text-sm text-slate-300">
                    投递 <EventTime iso={event.starts_at} /> 至 <EventTime iso={event.ends_at} />
                  </div>
                  <EventStats event={event} />
                </div>
                <span className="event-open">
                  {admin ? <><Pencil size={17} aria-hidden />编辑</> : <><ArrowUpRight size={21} aria-hidden /><span className="sr-only">查看活动</span></>}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </>
  );
}

interface EntryProps {
  submissions: EventSubmission[];
  onNavigate: Navigate;
  onRemove?: (entry: EventSubmission) => void;
  busy?: boolean;
}

export function EventEntries({ submissions, onNavigate, onRemove, busy }: EntryProps) {
  return (
    <section className="mt-8" aria-labelledby="jam-entries">
      <h2 id="jam-entries" className="mb-4 text-xl font-bold">活动作品 <span className="text-base text-slate-400">{submissions.length}</span></h2>
      {!submissions.length && <p className="hub-panel px-4 py-5 text-center text-sm text-slate-300">还没有公开作品。</p>}
      <ul className={submissions.length === 1 ? 'event-single' : 'grid gap-4 sm:grid-cols-2 ' +
        (submissions.length < 3 ? '' : onRemove && submissions.length > 3 ? 'lg:grid-cols-3 xl:grid-cols-4' : 'lg:grid-cols-3')}>
        {submissions.map(entry => (
          <li key={entry.game_id} className="hub-panel overflow-hidden">
            <button className="group block min-w-0 w-full text-left hover:text-violet-200" onClick={() => onNavigate(`/play/${entry.slug}`)}>
              <span className="event-thumbnail relative grid aspect-[16/9] place-items-center overflow-hidden bg-violet-400/10">
                {entry.cover_url ? <img alt="" src={entry.cover_url} loading="lazy" className="size-full object-cover" />
                  : <GeneratedCover slug={entry.slug} />}
                {entry.category === AI_SLOP_CATEGORY && <span className="absolute left-3 top-3 rounded-md bg-black/80 px-2 py-1 text-xs text-white">AI-Slop</span>}
              </span>
              <span className="event-entry-title block truncate px-4 pt-3 font-semibold">{entry.title}</span>
            </button>
            <div className="event-entry-author flex min-w-0 items-center justify-between gap-2 px-4 pb-2">
              <button className="min-h-11 truncate text-sm text-slate-300 hover:text-violet-200"
                onClick={() => onNavigate(`/u/${entry.author_username}`)}>@{entry.author_username}</button>
              {onRemove && <button disabled={busy} onClick={() => onRemove(entry)} className="hub-btn hub-danger shrink-0"
                aria-label={`移除「${entry.title}」`}><X size={16} aria-hidden />移除</button>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
