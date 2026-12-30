import { EventContent, assetUrl } from './EventContent';
import { useState, type CSSProperties } from 'react';
import { ArrowLeft, CalendarClock, Check, Circle, Pencil, Settings2, Upload, UserPlus } from 'lucide-react';
import { api, type EventDetail, type UserPublic } from '../api';
import { EventEntries, EventList, EventStats, EventStatus, EventTime, timeZone, useEventData, usePhaseTimer, type Navigate } from './EventShared';

interface EventsProps {
  eventId?: string;
  user: UserPublic | null;
  onNavigate: Navigate;
  onOpenAuth: (mode: 'login' | 'register') => void;
}

export function EventsPage(props: EventsProps) {
  const { eventId, user, onNavigate } = props;
  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 pb-16 pt-5 sm:px-6 sm:pt-8">
      {eventId ? <>
        <button className="hub-btn" onClick={() => onNavigate('/events')}><ArrowLeft size={16} aria-hidden />返回活动广场</button>
        <EventView key={`${eventId}:${user?.id}`} {...props} eventId={eventId} />
      </> : <>
        <header className="hub-cover event-poster">
          <h1 className="text-3xl font-bold leading-tight tracking-tight text-white sm:text-4xl xl:text-5xl">活动广场</h1>
          {user?.is_admin && <button className="hub-btn hub-primary mt-5" onClick={() => onNavigate('/admin/events')}>
            <Settings2 size={17} aria-hidden />活动管理
          </button>}
        </header>
        <EventList key={user?.id} signedIn={!!user} onNavigate={onNavigate} />
      </>}
    </main>
  );
}

function EventView({ eventId, user, onNavigate, onOpenAuth }: EventsProps & { eventId: string }) {
  const { data: event, status, reload, loading } = useEventData(api.getEvent, eventId);
  const [saving, setSaving] = useState(false);
  const busy = saving || loading;
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  usePhaseTimer(event, reload);

  if (!event || status) return status;
  const jam = event.kind === 'game_jam';
  async function act(change: Promise<void>, success: string) {
    setSaving(true);
    setMessage('');
    setError('');
    try {
      await change;
      setMessage(success);
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const submitted = event.submissions.find(item => item.game_id === event.my_game_id);
  const ended = event.phase === 'ended';
  const active = event.phase === 'active';
  const canSubmit = event.joined && active;
  const uploadPath = '/manage/games/new?event=' + event.id;
  const banner = event.banner_id ? { '--cover-art': 'url(' + assetUrl(event.banner_id) + ')' } as CSSProperties : undefined;
  const next = event.my_game_id ? submitted ? '已提交「' + submitted.title + '」' : '已提交的作品当前不可公开展示'
    : event.joined ? active ? '已报名，可以投递作品' : ended ? '活动已结束，未投递作品' : '已报名，等待投递开始'
      : event.registration_open ? '报名参加这场活动'
        : event.registration_override === null && Date.parse(event.registration_starts_at) > Date.now()
          ? '报名尚未开始' : '报名已截止';

  return <>
    <header className="hub-cover event-poster event-detail" style={banner}>
      <EventStatus event={event} />
      <h1 className="hub-title my-3 wrap-anywhere">{event.title}</h1>
      <EventStats event={event} />
    </header>
    <section aria-label="参与进度" className="hub-panel min-w-0 overflow-hidden">
      <div className="event-progress">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-bold"><CalendarClock size={18} aria-hidden />活动日程</h2>
          <p className="mt-1 text-xs text-slate-400">{timeZone} · 计划时间</p>
        </div>
        <WindowPart title="报名" from={event.registration_starts_at} to={event.registration_ends_at}
          open={event.registration_open} override={event.registration_override} done={event.joined} />
        <WindowPart title="投递" from={event.starts_at} to={event.ends_at} open={active}
          override={event.activity_override} done={!!event.my_game_id} />
      </div>
      <div className="event-actions">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="wrap-anywhere text-lg font-semibold">{next}</h2>
          <p className="text-sm leading-6 text-slate-300">{ended ? '投递已关闭，已公开的作品仍可浏览。'
            : <>每人一件 · {event.my_game_id ? '截止前可以更换或撤回。' : jam ? '发布时自动添加活动标签，活动结束后保留。' : '作品仅在本场活动展示，不进入表空间。'}</>}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!event.joined && event.registration_open &&
            <button className="hub-btn hub-primary" disabled={busy}
              onClick={() => user ? act(api.setEventRegistration(event.id, true), '报名成功') : onOpenAuth('login')}>
              <UserPlus size={17} aria-hidden />{user ? '立即报名' : '登录后报名'}
            </button>}
          {event.joined && event.registration_open && !event.my_game_id &&
            <button className="hub-btn" disabled={busy} onClick={() => act(api.setEventRegistration(event.id, false), '已取消报名')}>取消报名</button>}
          {submitted && <button className="hub-btn" onClick={() => onNavigate('/play/' + submitted.slug)}>查看作品</button>}
          {canSubmit && <>
            {event.my_game_id && <button className="hub-btn" onClick={() => onNavigate('/manage/games/' + event.my_game_id + '?event=' + event.id)}>编辑作品</button>}
            <button className="hub-btn hub-primary" onClick={() => onNavigate(uploadPath)}><Upload size={17} aria-hidden />
              {event.my_game_id ? '上传替换作品' : '上传并投递'}
            </button>
          </>}
          {canSubmit && event.my_game_id && <button className="hub-btn hub-danger" disabled={busy} onClick={() => {
            if (window.confirm(event.kind === 'event' ? '撤回后这件作品将转为草稿，截止前可重新投递。' : '撤回这件参赛作品？表空间的作品将保留。')) act(api.withdrawEventGame(event.id), '作品已撤回');
          }}>撤回作品</button>}
          {user?.is_admin && <button className="hub-btn" onClick={() => onNavigate('/admin/events/' + event.id)}>
            <Pencil size={16} aria-hidden />编辑活动</button>}
        </div>
      </div>
      {canSubmit && <EntryForm key={event.my_game_id} event={event} busy={busy} act={act} />}
      {error && <p role="alert" className="px-5 pb-4 text-sm text-rose-300">{error}</p>}
      {(busy || message) && <p role="status" className="px-5 pb-4 text-sm text-teal-200">{busy ? '正在处理…' : message}</p>}
    </section>
    {(event.description || event.rules) && <article className="hub-panel min-w-0 divide-y divide-white/10 px-5 sm:px-8">
      {event.description && <section className="py-6"><h2 className="mb-4 text-xl font-bold">活动介绍</h2><EventContent text={event.description} /></section>}
      {event.rules && <section className="py-6"><h2 className="mb-4 text-xl font-bold">活动规则</h2><EventContent text={event.rules} /></section>}
    </article>}
    <EventEntries submissions={event.submissions} onNavigate={onNavigate} />
  </>;
}

function WindowPart({ title, from, to, open, override, done }: {
  title: string; from: string; to: string; open: boolean; override: boolean | null; done: boolean;
}) {
  return <div className="min-w-0">
    <div className="flex flex-wrap items-center gap-2">
      {done ? <Check size={17} className="text-emerald-300" aria-hidden /> : <Circle size={14} className="text-violet-300" aria-hidden />}
      <span className="font-semibold">{title}</span>
      <span className={open ? 'text-sm text-emerald-300' : 'text-sm text-slate-300'}>
        {override != null ? override ? '手动开启' : '手动结束' : open ? '开放中' : Date.now() < Date.parse(from) ? '未开始' : '已截止'}
      </span>
    </div>
    <div className="mt-1 flex flex-wrap items-center gap-1 text-sm text-slate-300">
      <EventTime iso={from} /> 至 <EventTime iso={to} />
    </div>
  </div>;
}

interface EntryFormProps {
  event: EventDetail;
  busy: boolean;
  act: (change: Promise<void>, success: string) => void;
}

function EntryForm({ event, busy, act }: EntryFormProps) {
  const { data, status } = useEventData(api.listMyGames);
  const [choice, setChoice] = useState('');
  const current = event.my_game_id;
  const available = data?.filter(game => game.id !== current && game.status === 'published' && game.space_tags.includes('normal')
    && (event.kind === 'event' ? game.event_only && game.submission_event_id === event.id : !game.event_only));
  const drafts = data?.filter(game => game.status === 'draft' && game.submission_event_id === event.id && game.id !== current);
  if (!status && !available?.length && !drafts?.length) return null;
  return <div className="flex flex-wrap items-center gap-2 border-t border-white/10 px-5 py-4 text-sm">
    {status}
    {drafts?.map(game => <a className="hub-btn max-w-full truncate" key={game.id}
      href={'/manage/games/' + game.id + '?event=' + event.id}>继续编辑 · {game.title}</a>)}
    {!!available?.length && <>
      <label className="flex min-w-0 flex-wrap items-center gap-2">
        {current ? '选择替换作品' : '选择参赛作品'}
        <select className="hub-input max-w-full sm:max-w-80" value={choice} disabled={busy} onChange={e => setChoice(e.target.value)}>
          <option value="">从已发布的作品中选择</option>
          {available.map(game => <option key={game.id} value={game.id}>{game.title}</option>)}
        </select>
      </label>
      <button className="hub-btn" disabled={busy || !choice}
        onClick={() => act(api.submitEventGame(event.id, choice), current ? '已更换作品' : '作品已提交')}>
        {current ? '更换作品' : '提交作品'}
      </button>
    </>}
  </div>;
}
