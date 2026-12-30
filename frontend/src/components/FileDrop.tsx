import { useRef, useState, type ReactNode } from 'react';
import { Check, Plus, X, type LucideIcon } from 'lucide-react';

interface FileDropProps {
  name?: string;
  title: string;
  hint: string;
  accept: string;
  icon: LucideIcon;
  disabled?: boolean;
  multiple?: boolean;
  preview?: ReactNode;
  onRemove?: () => void;
  onSelect: (files: File[]) => void;
}

/** The file control stays keyboard accessible and participates in the form's FormData. */
export function FileDrop({ name, title, hint, accept, icon: Icon, disabled, multiple, preview, onSelect, onRemove }: FileDropProps) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [file, setFile] = useState<File>();
  function select(files: FileList | null) {
    const selected = Array.from(files ?? []);
    setFile(multiple ? undefined : selected[0]);
    onSelect(selected);
    if (multiple && input.current) input.current.value = '';
  }
  return <div className="file-drop" data-dragging={dragging} data-disabled={disabled}>
    <label className="file-target" onDragOver={e => {
      e.preventDefault();
      if (!input.current?.matches(':disabled')) setDragging(true);
    }} onDragLeave={() => setDragging(false)} onDrop={e => {
      e.preventDefault();
      setDragging(false);
      const field = input.current;
      if (!field || field.matches(':disabled') || !e.dataTransfer.files.length) return;
      const transfer = new DataTransfer();
      for (const item of Array.from(e.dataTransfer.files)) {
        transfer.items.add(item);
        if (!multiple) break;
      }
      field.files = transfer.files;
      select(field.files);
    }}>
      <input ref={input} className="sr-only" type="file" aria-label={title} name={name} multiple={multiple}
        accept={accept} disabled={disabled} onChange={e => select(e.currentTarget.files)} />
      {preview || <>
        <span className="file-symbol">{file ? <Check aria-hidden /> : <Icon aria-hidden />}</span>
        <span className="grid min-w-0 gap-1">
          <span className="truncate text-sm font-semibold text-slate-100" title={file?.name}>{file?.name ?? title}</span>
          <span className="text-xs leading-5 text-slate-300">{file ? '点击更换 · ' + title : hint}</span>
        </span>
        {!file && <Plus size={18} className="shrink-0 text-violet-300" aria-hidden />}
      </>}
    </label>
    {(file || onRemove) && <button type="button" disabled={disabled} className="file-clear" aria-label={onRemove ? '移除封面' : '移除' + title}
      onClick={() => { if (input.current) input.current.value = ''; if (onRemove) onRemove(); else select(null); }}>
      <X size={17} aria-hidden />
    </button>}
  </div>;
}
