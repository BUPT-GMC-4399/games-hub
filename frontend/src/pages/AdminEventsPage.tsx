import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, CalendarDays, Gamepad2, Plus, Save, Trash2, Users } from 'lucide-react';
import { api, type AdminEventDetail, type EventInput, type EventSubmission } from '../api';
import { EventEntries, EventList, EventStatus, EventTime, timeZone, useEventData, type Navigate } from './EventShared';

interface AdminEventsProps {
  eventId?: string;
  onNavigate: Navigate;
}

export function AdminEventsPage({ eventId, onNavigate }: AdminEventsProps) {
  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 pb-16 pt-8 sm:px-6">
      <button className="hub-btn" onClick={() => onNavigate(eventId ? '/admin/events' : '/admin')}>
        <ArrowLeft size={16} aria-hidden />{eventId ? '返回活动管理' : '返回站点配置'}
      </button>
      {!eventId ? <>
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="hub-title">活动管理</h1>
          <div className="flex flex-wrap gap-2">
            <button className="hub-btn" onClick={() => onNavigate('/events')}>活动广场<ArrowUpRight size={16} aria-hidden /></button>
            <button className="hub-btn hub-primary" onClick={() => onNavigate('/admin/events/new')}><Plus size={17} aria-hidden />新建活动</button>
          </div>
        </header>
        <EventList admin onNavigate={onNavigate} />
      </> : eventId === 'new'
        ? <EventEditor onNavigate={onNavigate} />
        : <ManageEvent eventId={eventId} onNavigate={onNavigate} />}
    </main>
  );
}

function ManageEvent({ eventId, onNavigate }: Required<AdminEventsProps>) {
  const { data, status, reload, loading } = useEventData(api.getAdminEvent, eventId);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const hiddenCount = data?.participants.filter(p => p.hidden_submission).length ?? 0;
  const busy = removing || loading;

  useEffect(() => {
    function refresh() {
      if (!document.hidden) reload();
    }
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [reload]);

  async function remove(entry: EventSubmission | AdminEventDetail['participants'][number]) {
    const label = 'game_id' in entry ? `「${entry.title}」` : `@${entry.username} 的隐藏投稿`;
    if (!window.confirm(`将${label}移出本次活动？作品和报名记录将保留，作者仍可在截止前再次提交。`)) return;
    setRemoving(true);
    setError('');
    try {
      if ('game_id' in entry) await api.removeEventSubmission(eventId, entry.game_id);
      else await api.removeHiddenSubmission(eventId, entry.user_id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      reload();
      setRemoving(false);
    }
  }

  if (!data) return status;
  return <>
    {status}
    <EventEditor event={data} onNavigate={onNavigate} onRefresh={reload} hasEntries={data.submission_count + hiddenCount > 0} refreshing={busy} />
    {!status && <details id="participants" className="hub-panel px-5 py-2">
      <summary className="py-3 font-semibold">
        报名名单 · {data.participant_count} 人
        {hiddenCount > 0 && <span className="ml-3 text-sm text-amber-200">{hiddenCount} 件隐藏投稿</span>}
      </summary>
      {hiddenCount > 0 && <p className="mb-3 text-sm text-slate-300">转入里空间或下架的作品只显示报名账号。移除投稿后，作者仍可在截止前重新提交。</p>}
      <ul className="divide-y divide-violet-300/15">
        {data.participants.map(user => (
          <li key={user.user_id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 text-sm">
            <a href={`/u/${user.username}`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 flex-wrap items-center gap-2 text-violet-200 hover:underline">
              {user.display_name} <span className="text-slate-300">@{user.username}</span><ArrowUpRight size={15} aria-hidden />
            </a>
            <div className="flex flex-wrap items-center gap-3">
              {user.hidden_submission && <button disabled={busy} className="hub-btn hub-danger"
                aria-label={`移除 @${user.username} 的隐藏投稿`} onClick={() => remove(user)}>移除隐藏投稿</button>}
              <EventTime iso={user.joined_at} />
            </div>
          </li>
        ))}
      </ul>
      {!data.participants.length && <p className="pb-4 text-sm text-slate-300">还没有人报名。</p>}
    </details>}
    {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
    {!status && data.kind === 'game_jam' && <EventEntries submissions={data.submissions} onNavigate={onNavigate} onRemove={remove} busy={busy} />}
  </>;
}

// datetime-local uses wall time. Convert only when crossing the API boundary.
function localDate(iso: string) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function toInstant(local: string, saved?: string) {
  // Preserve seconds and the original UTC offset for an unedited time during a DST transition.
  return new Date(saved && localDate(saved) === local ? saved : local);
}

function initialFields(event?: AdminEventDetail): EventInput {
  const start = new Date();
  start.setDate(start.getDate() + 1);
  start.setHours(10, 0, 0, 0);
  return {
    title: event?.title ?? '',
    kind: event?.kind ?? 'game_jam',
    theme: event?.theme ?? '',
    description: event?.description ?? '',
    rules: event?.rules ?? '',
    starts_at: localDate(event?.starts_at ?? start.toISOString()),
    ends_at: localDate(event?.ends_at ?? new Date(start.getTime() + 48 * 3_600_000).toISOString()),
    published: event?.published ?? false,
  };
}

interface EditorProps {
  event?: AdminEventDetail;
  onNavigate: Navigate;
  onRefresh?: () => void;
  hasEntries?: boolean;
  refreshing?: boolean;
}

function EventEditor({ event, onNavigate, onRefresh, hasEntries, refreshing }: EditorProps) {
  const [form, setForm] = useState(() => initialFields(event));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const jam = hasEntries || form.kind === 'game_jam';
  const start = toInstant(form.starts_at, event?.starts_at);
  const end = toInstant(form.ends_at, event?.ends_at);
  const badDate = !!(form.starts_at && form.ends_at && !(end > start));
  const futureStart = !!hasEntries && start.getTime() > Date.now();
  const disableSubmit = badDate || futureStart || refreshing;

  function change(fields: Partial<EventInput>) {
    setForm({ ...form, ...fields });
    setError('');
    setNotice('');
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    const published = submitter ? submitter.getAttribute('value') === 'publish' : form.published;
    if (form.published && !published && !window.confirm('撤回发布并保存当前修改？活动将转为草稿，报名和投稿记录会保留。')) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { id } = await api.saveAdminEvent(event?.id, {
        ...form, published, kind: jam ? 'game_jam' : 'event',
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
      });
      if (!event) {
        onNavigate(`/admin/events/${id}`);
      } else {
        change({ published, kind: jam ? 'game_jam' : 'event' });
        setNotice(published ? '修改已保存，活动已公开。' : '草稿已保存，仅管理员可见。');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      onRefresh?.();
      setBusy(false);
    }
  }

  async function remove() {
    if (!event || !window.confirm(`确定永久删除「${event.title}」？报名记录与投稿关联将一并删除，无法恢复。`)) return;
    setBusy(true);
    setNotice('');
    try {
      await api.deleteAdminEvent(event.id);
      onNavigate('/admin/events');
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return <>
    <header className="flex flex-wrap items-center gap-4">
      <h1 className="hub-title">{event ? '编辑活动' : '新建活动'}</h1>
      {event && <EventStatus event={event} />}
      {event?.published && <a className="hub-btn sm:ml-auto" href={`/events/${event.id}`} target="_blank" rel="noreferrer">
        查看公开页<ArrowUpRight size={16} aria-hidden />
      </a>}
    </header>
    <form onSubmit={save}>
      <fieldset disabled={busy} className="grid min-w-0 items-start gap-5 text-sm lg:grid-cols-[minmax(0,1fr)_23rem]">
        <section className="hub-panel min-w-0 space-y-5 p-5 sm:p-6" aria-labelledby="event-basics">
          <h2 className="text-lg font-semibold" id="event-basics">基本信息</h2>
          <fieldset className="flex flex-wrap gap-2">
            <legend className="mb-2">活动类型</legend>
            {([['game_jam', 'Game Jam', Gamepad2], ['event', '社区活动', Users]] as const).map(([kind, label, Icon]) => (
              <button type="button" className="hub-btn" key={kind} aria-pressed={kind === (jam ? 'game_jam' : 'event')}
                disabled={kind === 'event' && hasEntries} onClick={() => change({ kind })}>
                <Icon size={17} aria-hidden />{label}
              </button>
            ))}
            <p className="w-full text-sm leading-6 text-slate-400">
              {jam ? '支持报名和限时投稿，每人一件作品。' : '仅开放报名，适合分享会、试玩会等活动。'}
              {hasEntries && '需先移除所有投稿（含报名名单中的隐藏投稿），才能改为社区活动。'}
            </p>
          </fieldset>
          <label className="block">活动名称
            <input className="hub-input mt-2" required maxLength={80} pattern=".*\S.*" value={form.title}
              onChange={e => change({ title: e.target.value })} placeholder="例如，周末 48 小时 Game Jam" />
          </label>
          <label className="block">活动主题（选填）
            <input className="hub-input mt-2" maxLength={120} value={form.theme}
              onChange={e => change({ theme: e.target.value })} placeholder="发布后立即公开，也可在开赛时填写" />
          </label>
          <label className="block">活动介绍（选填）
            <textarea className="hub-input mt-2" maxLength={5000} rows={5} value={form.description}
              onChange={e => change({ description: e.target.value })} placeholder="介绍活动内容、地点和参与方式" />
          </label>
          <label className="block">参与规则（选填）
            <textarea className="hub-input mt-2" maxLength={5000} rows={5} value={form.rules}
              onChange={e => change({ rules: e.target.value })} placeholder={jam ? '说明组队要求、素材使用范围和评选方式' : '说明报名须知和注意事项'} />
          </label>
        </section>
        <div className="min-w-0 space-y-5">
          <section className="hub-panel min-w-0 space-y-4 p-5 sm:p-6" aria-labelledby="event-window">
            <h2 id="event-window" className="flex items-center gap-2 text-lg font-semibold"><CalendarDays size={19} aria-hidden />活动时间</h2>
            <p className="text-slate-400">本地时区 · {timeZone}</p>
            <label className="block">开始时间
              <input className="hub-input mt-2" type="datetime-local" required aria-invalid={futureStart} value={form.starts_at}
                onChange={e => change({ starts_at: e.target.value })} />
            </label>
            {hasEntries && <p role={futureStart ? 'alert' : undefined} className={futureStart ? 'text-rose-300' : 'text-slate-300'}>
              已有投稿，开始时间不能改到未来。
            </p>}
            <label className="block">{jam ? '投稿截止时间' : '结束时间'}
              <input className="hub-input mt-2" type="datetime-local" required aria-invalid={badDate} value={form.ends_at}
                onChange={e => change({ ends_at: e.target.value })} />
            </label>
            {badDate && <p role="alert" className="text-rose-300">结束时间必须晚于开始时间。</p>}
            <p className="leading-6 text-slate-300">活动发布后即可报名，结束时停止报名。{jam && '开始至截止期间可提交、更换和撤回作品。'}</p>
          </section>
          <section className="hub-panel space-y-3 p-5 sm:p-6" aria-label="发布设置">
            {error && <p role="alert" className="text-rose-300">{error}</p>}
            {(busy || notice) && <p role="status" className="text-teal-200">{busy ? '正在处理…' : notice}</p>}
            <button className="hub-btn hub-primary w-full" type="submit" value={form.published ? 'publish' : 'draft'} disabled={disableSubmit}>
              <Save size={17} aria-hidden />{form.published ? '保存修改' : '保存草稿'}
            </button>
            <button className="hub-btn w-full" type="submit" value={form.published ? 'draft' : 'publish'} disabled={disableSubmit}>
              {form.published ? '撤回发布' : '发布活动'}
            </button>
            {event && <button type="button" className="hub-btn hub-danger w-full" onClick={remove}><Trash2 size={16} aria-hidden />删除活动</button>}
          </section>
        </div>
      </fieldset>
    </form>
  </>;
}
