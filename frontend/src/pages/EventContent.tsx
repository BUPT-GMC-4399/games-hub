import { useRef, useState, type ChangeEvent } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bold, Heading2, ImagePlus, Italic, Link2, List, Paperclip } from 'lucide-react';
import { api } from '../api';

export function EventContent({ text }: { text: string }) {
  return <div className="event-prose">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
      a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>,
      img: ({ src, alt }) => src ? <img src={src} loading="lazy" referrerPolicy="no-referrer" alt={alt ?? ''} /> : null,
      table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
    }}>{text}</Markdown>
  </div>;
}

export const assetUrl = (id: string) => '/api/event-assets/' + id;

interface UploadProps {
  kind: 'banner' | 'image' | 'attachment';
  onUpload: (id: string, name: string) => void;
  onBusy: (busy: boolean) => void;
}

async function makeBanner(file: File) {
  const source = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 600;
    const scale = Math.max(1600 / source.width, 600 / source.height);
    const w = source.width * scale;
    const h = source.height * scale;
    canvas.getContext('2d')!.drawImage(source, (1600 - w) / 2, (600 - h) / 2, w, h);
    const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/webp', .92));
    if (!blob) throw new Error('无法处理这张头图');
    return new File([blob], 'banner.webp', { type: blob.type });
  } finally {
    source.close();
  }
}

export function AssetUpload({ kind, onUpload, onBusy }: UploadProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const attachment = kind === 'attachment';
  const label = attachment ? '上传附件' : kind === 'banner' ? '上传头图' : '插入图片';
  async function select(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const limit = attachment ? 10 : 5;
    if (file.size > limit * 1024 ** 2) return setError('文件不能超过 ' + limit + ' MiB');
    setError('');
    setLoading(true);
    onBusy(true);
    try {
      const result = await api.uploadEventAsset(kind, kind === 'banner' ? await makeBanner(file) : file);
      onUpload(result.id, file.name.replace(/[\\[\]\r\n*_]/g, ' '));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
      onBusy(false);
    }
  }
  return <>
    <input hidden type="file" ref={fileRef} aria-label={label + '文件'} onChange={select}
      accept={attachment ? '.pdf,.zip' : 'image/png,image/jpeg,image/webp'} />
    <button className="hub-btn" type="button" onClick={() => fileRef.current?.click()}>
      {attachment ? <Paperclip size={16} aria-hidden /> : <ImagePlus size={16} aria-hidden />}
      {loading ? '上传中…' : label}
    </button>
    {error && <span className="w-full text-rose-200" role="alert">{error}</span>}
  </>;
}

const tools = [
  ['二级标题', Heading2, '## ', '', '标题'],
  ['加粗', Bold, '**', '**', '重点'],
  ['斜体', Italic, '*', '*', '斜体'],
  ['列表', List, '- ', '', '列表项'],
  ['链接', Link2, '[', '](https://)', '链接文字'],
] as const;

interface EditorProps {
  label: string;
  value: string;
  onChange: (text: string) => void;
  onBusy: UploadProps['onBusy'];
}

export function ContentEditor({ label, value, onChange, onBusy }: EditorProps) {
  const [preview, setPreview] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  function insert(before: string, after: string, fallback: string) {
    const field = ref.current;
    if (!field) return;
    const { selectionStart: start, selectionEnd: end } = field;
    const asset = after.startsWith('](/api/event-assets/');
    const content = asset ? fallback : value.slice(start, end) || fallback;
    const prefix = start && !value.slice(0, start).endsWith('\n') && (asset || before === '## ' || before === '- ') ? '\n' : '';
    const cursor = start + prefix.length + before.length;
    const suffix = asset ? '\n' : '';
    onChange(value.slice(0, start) + prefix + before + content + after + suffix + value.slice(end));
    requestAnimationFrame(() => {
      field.focus();
      if (asset) {
        const pos = cursor + content.length + after.length + suffix.length;
        field.setSelectionRange(pos, pos);
      } else if (after === '](https://)') field.setSelectionRange(cursor + content.length + 2, cursor + content.length + 10);
      else field.setSelectionRange(cursor, cursor + content.length);
    });
  }
  return <section className="hub-panel min-w-0 space-y-3 p-4 sm:p-6" aria-label={label}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">{label}</h2>
      <button type="button" className="hub-btn" aria-pressed={preview} onClick={() => setPreview(!preview)}>
        {preview ? '继续编辑' : '预览'}
      </button>
    </div>
    {preview ? value ? <EventContent text={value} /> : <p className="text-slate-300">还没有填写内容。</p> : <>
      <div role="group" aria-label={label + '格式'} className="flex flex-wrap items-center gap-2">
        {tools.map(([title, Icon, before, after, placeholder]) => <button type="button" key={title}
          className="hub-btn min-w-11 px-2" aria-label={title} title={title}
          onClick={() => insert(before, after, placeholder)}><Icon size={17} aria-hidden /></button>)}
        {(['image', 'attachment'] as const).map(kind => <AssetUpload key={kind} kind={kind} onBusy={onBusy}
          onUpload={(id, name) => insert(kind === 'image' ? '![' : '[', '](' + assetUrl(id) + ')', name)} />)}
      </div>
      <textarea ref={ref} className="hub-input scroll-mb-28 leading-7" aria-label={label} rows={7} maxLength={20000}
        placeholder="支持 Markdown，可直接粘贴 README 内容" value={value} onChange={e => onChange(e.target.value)} />
      <div className="flex flex-wrap justify-between gap-2 text-sm text-slate-400">
        <span>PNG、JPEG、WebP ≤ 5 MiB · PDF、ZIP ≤ 10 MiB</span><span>{value.length} / 20000</span>
      </div>
    </>}
  </section>;
}
