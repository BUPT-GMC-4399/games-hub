import { useState } from 'react';
import { ArrowLeft, CalendarClock, Check, Pencil, Settings2, Upload, UserPlus } from 'lucide-react';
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
          <p className="hub-eyebrow text-violet-200">Game Jam &amp; Events</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-[2.75rem]">活动广场</h1>
          <p className="mt-2 text-sm leading-6 text-slate-200 sm:text-base">参加限时创作挑战，<span className="max-sm:block">试玩社区参赛作品。</span></p>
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
  const ended = event.phase === 'ended';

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

  return (
    <>
      <header className="hub-cover event-poster event-detail">
        <EventStatus event={event} />
        <h1 className="hub-title my-3">{event.title}</h1>
        {event.theme && <p className="mb-4 text-base text-violet-100 sm:text-lg">主题 · {event.theme}</p>}
        <EventStats event={event} />
      </header>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="min-w-0">
          <section className="hub-panel space-y-5 p-5 sm:p-6" aria-labelledby="event-info">
            <h2 className="text-xl font-bold" id="event-info">活动介绍</h2>
            <p className="whitespace-pre-wrap text-base leading-8 text-slate-200">{event.description || '主办方暂未填写活动介绍。'}</p>
            {(event.rules || jam) && <div className="border-t border-violet-300/15 pt-5">
              <h2 className="mb-3 text-xl font-bold">参与规则</h2>
              {event.rules && <p className="mb-4 whitespace-pre-wrap text-base leading-8 text-slate-200">{event.rules}</p>}
              {jam && <p className="text-sm leading-6 text-slate-300">报名后可在活动期间提交一件本人已发布的表空间作品。截止前可更换或撤回，下架或转入里空间后作品将不再公开展示。</p>}
            </div>}
          </section>
          {jam && <EventEntries submissions={event.submissions} onNavigate={onNavigate} />}
        </div>
        <aside className="hub-panel row-start-1 space-y-5 p-5 sm:p-6 lg:col-start-2" aria-labelledby="event-time">
          <div>
            <h2 id="event-time" className="flex items-center gap-2 text-lg font-semibold">
              <CalendarClock size={20} className="text-violet-300" aria-hidden />活动时间
            </h2>
            <p className="mt-1 text-xs text-slate-400">本地时区 · {timeZone}</p>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><dt className="text-slate-300">开始</dt><dd><EventTime iso={event.starts_at} /></dd></div>
              <div className="flex flex-wrap justify-between gap-2"><dt className="text-slate-300">{jam ? '投稿截止' : '结束'}</dt><dd><EventTime iso={event.ends_at} /></dd></div>
            </dl>
          </div>
          {ended ? <p className="text-sm text-slate-300">活动已结束，报名{jam && '和投稿'}已关闭。</p> :
            !event.joined ? <button className="hub-btn hub-primary w-full" disabled={busy}
              onClick={() => user ? act(api.setEventRegistration(event.id, true), '报名成功') : onOpenAuth('login')}>
              <UserPlus size={17} aria-hidden />{user ? '立即报名' : '登录后报名'}
            </button> : <>
              {jam && (event.phase === 'active'
                ? <EntryForm key={event.my_game_id} event={event} onNavigate={onNavigate} busy={busy} act={act} />
                : <p className="text-sm text-violet-200">活动开始后可在此提交作品。</p>)}
              {!event.my_game_id && <button className="hub-btn w-full" disabled={busy}
                onClick={() => act(api.setEventRegistration(event.id, false), '已取消报名')}>取消报名</button>}
            </>}
          {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
          {(busy || message) && <p role="status" className="text-sm text-teal-200">{busy ? '正在处理…' : message}</p>}
          {user?.is_admin && <button className="hub-btn w-full" onClick={() => onNavigate(`/admin/events/${event.id}`)}>
            <Pencil size={16} aria-hidden />编辑活动
          </button>}
        </aside>
      </div>
    </>
  );
}

interface EntryFormProps {
  event: EventDetail;
  onNavigate: Navigate;
  busy: boolean;
  act: (change: Promise<void>, success: string) => void;
}

function EntryForm({ event, onNavigate, busy, act }: EntryFormProps) {
  const { data, status } = useEventData(api.listMyGames);
  const [choice, setChoice] = useState('');
  const eligible = data?.filter(game => game.status === 'published' && game.space_tags?.includes('normal'));
  const current = event.my_game_id;
  const submitted = eligible?.find(game => game.id === current);
  const available = eligible?.filter(game => game.id !== current);

  return (
    <div className="space-y-3 border-t border-violet-300/15 pt-4 text-sm">
      {current && <p className="flex items-start gap-1.5 text-teal-200">
        <Check size={16} className="mt-0.5 shrink-0" aria-hidden />
        {submitted ? `已提交「${submitted.title}」` : data ? '已提交的作品当前不可公开展示。' : '已提交作品'}
      </p>}
      {status}
      {!!available?.length && <>
        <label className="block">
          {current ? '选择替换作品' : '选择参赛作品'}
          <select className="hub-input mt-2 w-full" value={choice} disabled={busy} onChange={e => setChoice(e.target.value)}>
            <option value="">选择已发布的表空间作品</option>
            {available.map(game => <option key={game.id} value={game.id}>{game.title}</option>)}
          </select>
        </label>
        <button className="hub-btn hub-primary w-full" disabled={busy || !choice}
          onClick={() => act(api.submitEventGame(event.id, choice), current ? '已更换作品' : '作品已提交')}>
          {current ? '更换作品' : '提交作品'}
        </button>
      </>}
      {eligible?.length === 0 && <p className="text-slate-300">你还没有已发布的表空间作品。</p>}
      <button className="hub-btn w-full" onClick={() => onNavigate(`/manage/games/new?event=${event.id}`)}><Upload size={16} aria-hidden />上传新作品</button>
      {current && <button className="hub-btn hub-danger w-full" disabled={busy} onClick={() => {
        if (window.confirm('撤回这件参赛作品？活动结束前可以重新提交。')) act(api.withdrawEventGame(event.id), '作品已撤回');
      }}>撤回作品</button>}
    </div>
  );
}
