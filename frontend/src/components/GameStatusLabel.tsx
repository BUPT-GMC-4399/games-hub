import type { GameStatus } from '../api';

export function GameStatusLabel({ status }: { status: GameStatus }) {
  return (
    <span className={`inline-flex w-fit shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium ${
      status === 'published'
        ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
        : 'border-amber-400/30 bg-amber-400/10 text-amber-200'
    }`}>
      {status === 'published' ? '已发布' : '草稿'}
    </span>
  );
}
