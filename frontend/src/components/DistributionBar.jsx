import React from 'react';

export default function DistributionBar({ title, accent, counts }) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, v]) => sum + v, 0);

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="font-medium text-slate-300">{title}</span>
        <span className="font-mono text-slate-400">总计 {total}</span>
      </div>
      {entries.length === 0 ? (
        <p className="text-xs text-slate-500">暂无采样数据，点击发送任务开始观测</p>
      ) : (
        <div className="space-y-2">
          {entries.map(([label, count]) => {
            const pct = total > 0 ? Math.round((count / total) * 100) : 0;
            return (
              <div key={label} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-mono text-slate-200" title={label}>
                    {label}
                  </span>
                  <span className="shrink-0 font-mono text-slate-400">
                    {count} ({pct}%)
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div className={`h-full rounded-full transition-all duration-300 ${accent}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
