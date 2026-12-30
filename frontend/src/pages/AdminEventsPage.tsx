import { AssetUpload, ContentEditor, assetUrl } from './EventContent';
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
    {!status && <EventEntries submissions={data.submissions} onNavigate={onNavigate} onRemove={remove} busy={busy} />}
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
    registration_starts_at: localDate(event?.registration_starts_at ?? new Date().toISOString()),
    registration_ends_at: localDate(event?.registration_ends_at ?? start.toISOString()),
    registration_override: event?.registration_override ?? null,
    activity_override: event?.activity_override ?? null,
    banner_id: event?.banner_id ?? null,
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
  const [uploading, setUploading] = useState(false);
  const jam = form.kind === 'game_jam';
  const start = toInstant(form.starts_at, event?.starts_at);
  const end = toInstant(form.ends_at, event?.ends_at);
  const from = toInstant(form.registration_starts_at, event?.registration_starts_at);
  const until = toInstant(form.registration_ends_at, event?.registration_ends_at);
  const badDate = !(from < until && until <= start && start < end);
  const futureStart = !!hasEntries && form.starts_at !== localDate(event!.starts_at) && start.getTime() > Date.now();
  const disableSubmit = badDate || futureStart || refreshing || uploading;
  const windows = [
    ['报名', 'registration_starts_at', 'registration_ends_at', 'registration_override'],
    ['活动', 'starts_at', 'ends_at', 'activity_override'],
  ] as const;

  function change(fields: Partial<EventInput>) {
    setForm(previous => ({ ...previous, ...fields }));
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
        registration_starts_at: from.toISOString(),
        registration_ends_at: until.toISOString(),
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
      <fieldset disabled={busy || uploading} className="grid min-w-0 grid-cols-1 gap-5 text-sm">
        <section className="hub-panel min-w-0 space-y-5 p-4 sm:p-6" aria-labelledby="event-basics">
          <h2 className="text-lg font-semibold" id="event-basics">基本信息</h2>
          <div className="grid items-end gap-4 md:grid-cols-[1fr_auto]">
            <label className="min-w-0">活动名称
              <input className="hub-input mt-2" required maxLength={80} pattern=".*\S.*" value={form.title}
                onChange={e => change({ title: e.target.value })} placeholder="例如，周末 48 小时 Game Jam" />
            </label>
            <fieldset className="flex min-w-0 flex-wrap gap-2">
              <legend className="mb-2">活动类型</legend>
              {([['game_jam', 'Game Jam', Gamepad2], ['event', '社区活动', Users]] as const).map(([kind, label, Icon]) => (
                <button type="button" className="hub-btn" key={kind} aria-pressed={kind === form.kind}
                  disabled={hasEntries && kind !== event?.kind} onClick={() => change({ kind })}>
                  <Icon size={17} aria-hidden />{label}
                </button>
              ))}
            </fieldset>
          </div>
          <p className="leading-6 text-slate-300">
            {jam ? '作品同步发布到表空间，并保留活动标签。' : '作品仅在本场活动展示，不进入表空间和 GitHub 同步。'}
            {hasEntries && '已有投稿，不能更改类型。'}
          </p>
          <div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-4">
            <div className="min-w-0 grow space-y-1">
              <h3 className="font-semibold">公开页头图</h3>
              <p className="leading-6 text-slate-300">PNG、JPEG 或 WebP，最多 5 MiB。居中裁切为 1600 × 600，主体居中，左侧渐隐。</p>
            </div>
            <AssetUpload kind="banner" onBusy={setUploading} onUpload={id => change({ banner_id: id })} />
            {form.banner_id && <button type="button" className="hub-btn" onClick={() => change({banner_id: null})}>恢复默认</button>}
          </div>
          {form.banner_id && <img className="mx-auto aspect-[8/3] w-full max-w-2xl rounded-xl object-cover"
            alt="活动头图裁剪预览" src={assetUrl(form.banner_id)} />}
        </section>
        <section className="hub-panel min-w-0 space-y-4 p-4 sm:p-6">
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
            <CalendarDays size={19} aria-hidden />活动日程 <span className="text-sm font-normal text-slate-400">{timeZone}</span>
          </h2>
          <p className="leading-6 text-slate-300">活动期间可投递。两个开关独立，保存后生效。临时补报或补交结束后，选择「按时间」恢复原计划。</p>
          {windows.map(([name, begin, finish, key]) => <div key={key}
            className="grid min-w-0 gap-4 border-t border-white/10 pt-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto]">
            {([begin, finish] as const).map(field => <label key={field} className="grid min-w-0 gap-2">
              {name + (field === begin ? '开始时间' : '截止时间')}
              <input className="hub-input min-w-0" required type="datetime-local" value={form[field]}
                onChange={e => change({ [field]: e.target.value })} />
            </label>)}
            <fieldset aria-label={name + '开关'} className="flex min-w-0 flex-wrap gap-2 sm:col-span-2 lg:col-span-1">
              <legend className="mb-2">{name}开关</legend>
              {([['按时间', null], ['手动开启', true], ['手动结束', false]] as const).map(([label, value]) =>
                <button key={label} type="button" className="hub-btn px-3" aria-pressed={form[key] === value}
                  aria-label={name + label} onClick={() => change({ [key]: value })}>{label}</button>)}
            </fieldset>
          </div>)}
          {badDate && <p role="alert" className="text-rose-200">请按报名开始、报名截止、活动开始、活动截止依次设置。报名截止可与活动开始相同。</p>}
          {futureStart && <p role="alert" className="text-rose-200">已有投稿，不能将活动开始时间推迟到未来。</p>}
          {(form.registration_override != null || form.activity_override != null) &&
            <p className="text-amber-200">手动设置会持续生效，不随计划时间自动切换。</p>}
        </section>
        <ContentEditor label="活动介绍" value={form.description} onBusy={setUploading} onChange={description => change({description})} />
        <ContentEditor label="活动规则" value={form.rules} onBusy={setUploading} onChange={rules => change({rules})} />
        <div className="hub-panel z-10 flex flex-wrap items-center justify-end gap-3 p-3 shadow-lg sm:sticky sm:bottom-2">
          {event && <button type="button" className="hub-btn hub-danger mr-auto" onClick={remove}><Trash2 size={16} aria-hidden />删除活动</button>}
          {error && <p role="alert" className="text-rose-200">{error}</p>}
          {(busy || notice) && <p role="status" className="text-teal-200">{busy ? '正在处理…' : notice}</p>}
          <button className="hub-btn" type="submit" value={form.published ? 'draft' : 'publish'} disabled={disableSubmit}>
            {form.published ? '撤回发布' : '发布活动'}
          </button>
          <button className="hub-btn hub-primary" type="submit" value={form.published ? 'publish' : 'draft'} disabled={disableSubmit}>
            <Save size={17} aria-hidden />{form.published ? '保存修改' : '保存草稿'}
          </button>
        </div>
      </fieldset>
    </form>
  </>;
}
