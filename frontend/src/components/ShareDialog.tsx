import { useLayoutEffect, useRef } from 'react';
import type { SharePrompt } from '../playerData';

export function ShareDialog({ prompt }: { prompt: SharePrompt }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      dialog.current.querySelector<HTMLElement>('h2')?.focus();
    }
  }, [prompt]);

  const action = prompt.publish ? '公开' : '删除';
  const label = prompt.category === 'replay' ? '回放' : '题库';
  return <dialog ref={dialog} aria-label="Games Hub 作品库" onCancel={event => {
    event.preventDefault();
    prompt.answer(false);
  }} className="fixed inset-0 m-auto w-[min(26rem,94vw)] rounded-2xl border border-violet-300/30 bg-[#151428] p-5 text-sm text-slate-100 backdrop:bg-black/60">
    <h2 tabIndex={-1} className="text-base font-semibold text-violet-200">Games Hub · 确认{action}{label}</h2>
    <p className="my-3 break-words">《<bdi>{prompt.game}</bdi>》请求用当前账号{action}{label}「<bdi>{prompt.title}</bdi>」。</p>
    <p className="mb-4 leading-6 text-slate-300">{prompt.publish
      ? '所有人都能查看和复制公开内容，包括文字和可能附带的录音。请确认已获相关人员同意，且不含隐私信息。'
      : '删除后无法恢复本条公开内容，其他人已保存的副本仍会保留。'}</p>
    <div className="flex justify-end gap-2">
      <button type="button" className="cursor-pointer rounded-lg border border-white/20 px-4 py-2" onClick={() => prompt.answer(false)}>取消</button>
      <button type="button" className={`cursor-pointer rounded-lg px-4 py-2 font-semibold text-white ${prompt.publish
        ? 'bg-violet-600 hover:bg-violet-500' : 'bg-rose-700 hover:bg-rose-600'}`} onClick={() => prompt.answer(true)}>确认{action}</button>
    </div>
  </dialog>;
}
