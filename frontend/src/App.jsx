import React, { useCallback, useEffect, useRef, useState } from 'react';

function DistributionBar({ title, accent, counts }) {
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

export default function App() {
  // 卡片 1：全链路节点追踪
  const [title, setTitle] = useState('order-sync');
  const [payload, setPayload] = useState('verify gRPC round_robin & async worker');
  const [autoPoll, setAutoPoll] = useState(false);
  const [busyTask, setBusyTask] = useState(false);
  const [lastTrace, setLastTrace] = useState(null);
  const [gwHits, setGwHits] = useState({});
  const [rpcHits, setRpcHits] = useState({});
  const [workerHits, setWorkerHits] = useState({});
  const [tasks, setTasks] = useState([]);
  const [burnResult, setBurnResult] = useState(null);

  // 卡片 2：HA 探针故障模拟
  const [haLogs, setHaLogs] = useState([]);
  const [haProbing, setHaProbing] = useState(false);
  const [haStats, setHaStats] = useState({ total: 0, errors: 0, lastPod: '-' });

  // 卡片 3：Python AI 无状态记忆测试
  const [sessionId, setSessionId] = useState('k8s-lab-session-1');
  const [prompt, setPrompt] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiMessages, setAiMessages] = useState([]);
  const [aiError, setAiError] = useState('');

  const pollTimer = useRef(null);
  const haTimer = useRef(null);

  const fetchTasks = useCallback(async () => {
    try {
      const res = await fetch('/api/tasks');
      if (!res.ok) return;
      const data = await res.json();
      const list = data.tasks || [];
      setTasks(list);
      const wCounts = {};
      for (const item of list) {
        const key = `${item.worker_pod} (${item.worker_node})`;
        wCounts[key] = (wCounts[key] || 0) + 1;
      }
      setWorkerHits(wCounts);
    } catch {
      // 网络波动时等待下一次刷新
    }
  }, []);

  const sendTask = useCallback(async () => {
    try {
      const res = await fetch('/api/task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, payload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setLastTrace(data);
      const gwKey = `${data.gateway_pod} (${data.gateway_node})`;
      const rpcKey = `${data.rpc_pod} (${data.rpc_node})`;
      setGwHits((prev) => ({ ...prev, [gwKey]: (prev[gwKey] || 0) + 1 }));
      setRpcHits((prev) => ({ ...prev, [rpcKey]: (prev[rpcKey] || 0) + 1 }));
      setTimeout(fetchTasks, 350);
    } catch (err) {
      setLastTrace({ error: err.message });
    }
  }, [title, payload, fetchTasks]);

  const sendBurst = async () => {
    setBusyTask(true);
    try {
      for (let i = 0; i < 10; i++) {
        await sendTask();
      }
    } finally {
      setBusyTask(false);
    }
  };

  const triggerBurn = async () => {
    try {
      const res = await fetch('/api/burn?ms=150');
      const data = await res.json();
      setBurnResult(data);
    } catch (err) {
      setBurnResult({ error: err.message });
    }
  };

  useEffect(() => {
    fetchTasks();
  }, [fetchTasks]);

  useEffect(() => {
    if (autoPoll) {
      pollTimer.current = setInterval(sendTask, 1500);
    } else if (pollTimer.current) {
      clearInterval(pollTimer.current);
    }
    return () => clearInterval(pollTimer.current);
  }, [autoPoll, sendTask]);

  // 卡片 2：切换当前命中 Gateway Pod 的就绪状态
  const toggleReady = async () => {
    try {
      const res = await fetch('/api/toggle-ready', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json();
      setHaLogs((prev) => [
        {
          ts: new Date().toLocaleTimeString(),
          pod: data.pod,
          node: data.node,
          ready: data.ready,
        },
        ...prev.slice(0, 7),
      ]);
    } catch (err) {
      setHaLogs((prev) => [{ ts: new Date().toLocaleTimeString(), pod: 'error', node: err.message, ready: false }, ...prev.slice(0, 7)]);
    }
  };

  useEffect(() => {
    if (haProbing) {
      haTimer.current = setInterval(async () => {
        try {
          const res = await fetch('/api/tasks');
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          setHaStats((prev) => ({
            total: prev.total + 1,
            errors: prev.errors,
            lastPod: `${data.gateway_pod} (${data.gateway_node})`,
          }));
        } catch {
          setHaStats((prev) => ({ ...prev, total: prev.total + 1, errors: prev.errors + 1 }));
        }
      }, 800);
    } else if (haTimer.current) {
      clearInterval(haTimer.current);
    }
    return () => clearInterval(haTimer.current);
  }, [haProbing]);

  // 卡片 3：AI 多轮对话
  const askAI = async (e) => {
    e.preventDefault();
    if (!prompt.trim() || aiLoading) return;
    const text = prompt.trim();
    setPrompt('');
    setAiError('');
    setAiLoading(true);
    try {
      const res = await fetch('/api/ai/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId.trim() || 'default', prompt: text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
      setAiMessages((prev) => [
        ...prev,
        { role: 'user', content: text },
        {
          role: 'assistant',
          content: data.reply,
          aiPod: data.ai_pod_name,
          aiNode: data.ai_node_name,
          gatewayPod: data.gateway_pod,
          historyCount: data.history_count,
          mockMode: data.mock_mode,
        },
      ]);
    } catch (err) {
      setAiError(err.message);
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-slate-900/60 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
              <h1 className="text-lg font-semibold tracking-tight text-white">k8s-fullstack-lab</h1>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-cyan-300">HA &amp; HPA Lab</span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              React → Go Gin Gateway → gRPC (Headless Round-Robin) → Redis + RabbitMQ → Go Worker → MySQL | Python FastAPI + LangChain
            </p>
          </div>
          <button
            onClick={fetchTasks}
            className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            刷新 MySQL 任务快照
          </button>
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-6 py-6 lg:grid-cols-12">
        {/* 卡片 1：全链路节点追踪 */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">1. 全链路节点追踪（Pod / Node 分布）</h2>
              <p className="text-xs text-slate-400">验证 gRPC 客户端 round_robin 负载均衡与 RabbitMQ 异步 Worker 消费落库</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={sendTask}
                disabled={busyTask}
                className="rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                发送任务
              </button>
              <button
                onClick={sendBurst}
                disabled={busyTask}
                className="rounded-md border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50"
              >
                连发 10 次
              </button>
              <button
                onClick={() => setAutoPoll((v) => !v)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                  autoPoll
                    ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40'
                    : 'border border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {autoPoll ? '停止轮询' : '自动轮询'}
              </button>
              <button
                onClick={triggerBurn}
                className="rounded-md border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-xs font-medium text-violet-300 hover:bg-violet-500/20"
              >
                CPU 压测 150ms
              </button>
            </div>
          </div>

          <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="任务标题"
              className="rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
            <input
              value={payload}
              onChange={(e) => setPayload(e.target.value)}
              placeholder="任务负载内容"
              className="rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          {lastTrace && (
            <div className="mb-4 rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-2 font-mono text-xs">
              {lastTrace.error ? (
                <span className="text-rose-400">请求失败: {lastTrace.error}</span>
              ) : (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-300">
                  <span className="text-emerald-400">#{lastTrace.total_count}</span>
                  <span>GW: {lastTrace.gateway_pod} ({lastTrace.gateway_node})</span>
                  <span className="text-slate-500">→</span>
                  <span className="text-cyan-300">gRPC: {lastTrace.rpc_pod} ({lastTrace.rpc_node})</span>
                  <span className="text-slate-500">({lastTrace.task_id})</span>
                </div>
              )}
            </div>
          )}

          {burnResult && (
            <div className="mb-4 rounded-lg border border-violet-900/60 bg-violet-950/30 px-3 py-2 font-mono text-xs text-violet-200">
              {burnResult.error
                ? `CpuBurn 错误: ${burnResult.error}`
                : `CpuBurn ${burnResult.duration_ms}ms · ${burnResult.iterations} 次 SHA256 · 命中 ${burnResult.rpc_pod} (${burnResult.rpc_node})`}
            </div>
          )}

          <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            <DistributionBar title="Gateway Pod (Node)" accent="bg-emerald-400" counts={gwHits} />
            <DistributionBar title="gRPC Pod (Node)" accent="bg-cyan-400" counts={rpcHits} />
            <DistributionBar title="Worker Pod (MySQL)" accent="bg-amber-400" counts={workerHits} />
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Task ID</th>
                  <th className="px-3 py-2 font-medium">Title</th>
                  <th className="px-3 py-2 font-medium">gRPC Pod</th>
                  <th className="px-3 py-2 font-medium">Worker Pod</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 font-mono">
                {tasks.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center font-sans text-slate-500">
                      MySQL 暂无已完成记录
                    </td>
                  </tr>
                ) : (
                  tasks.map((t) => (
                    <tr key={t.task_id} className="hover:bg-slate-800/30">
                      <td className="px-3 py-2 text-slate-300">{t.task_id}</td>
                      <td className="px-3 py-2 font-sans text-slate-200">{t.title}</td>
                      <td className="px-3 py-2 text-cyan-300">{t.rpc_pod}</td>
                      <td className="px-3 py-2 text-amber-300">{t.worker_pod}</td>
                      <td className="px-3 py-2">
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">{t.status}</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* 右侧两张卡片 */}
        <div className="flex flex-col gap-6 lg:col-span-5">
          {/* 卡片 2：HA 故障模拟 */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
            <h2 className="text-base font-semibold text-white">2. 高可用（HA）故障模拟</h2>
            <p className="mt-1 text-xs text-slate-400">
              调用 <code className="text-cyan-300">POST /api/toggle-ready</code> 让命中的 Gateway Pod 就绪探针返回 503，观察 K8s 自动摘除故障节点并保持零报错。
            </p>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                onClick={toggleReady}
                className="rounded-md bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400"
              >
                触发单 Pod 就绪探针失效 / 恢复
              </button>
              <button
                onClick={() => setHaProbing((v) => !v)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                  haProbing
                    ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                    : 'border border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {haProbing ? '停止连续探活' : '开启连续零中断探测'}
              </button>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-center">
              <div>
                <div className="text-[11px] text-slate-400">探测次数</div>
                <div className="font-mono text-base font-semibold text-white">{haStats.total}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">报错数</div>
                <div className={`font-mono text-base font-semibold ${haStats.errors > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {haStats.errors}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">当前响应 Pod</div>
                <div className="truncate font-mono text-xs font-medium text-cyan-300" title={haStats.lastPod}>
                  {haStats.lastPod}
                </div>
              </div>
            </div>

            <div className="mt-3 space-y-1.5">
              {haLogs.length === 0 ? (
                <p className="text-xs text-slate-500">尚未触发探针切换。提示：Pod 失活后约 6 秒被 K8s EndpointSlice 摘除。</p>
              ) : (
                haLogs.map((log, idx) => (
                  <div key={idx} className="flex items-center justify-between rounded bg-slate-950/80 px-2.5 py-1.5 font-mono text-xs">
                    <span className="text-slate-400">{log.ts}</span>
                    <span className="truncate px-2 text-slate-200">{log.pod}</span>
                    <span className={log.ready ? 'text-emerald-400' : 'text-rose-400'}>
                      {log.ready ? 'READY' : 'NOT_READY (503)'}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* 卡片 3：Python AI 无状态记忆测试 */}
          <section className="flex flex-1 flex-col rounded-xl border border-slate-800 bg-slate-900/50 p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-white">3. Python AI 无状态记忆测试</h2>
                <p className="text-xs text-slate-400">LangChain + RedisChatMessageHistory，跨 Pod 切换上下文不丢失</p>
              </div>
            </div>

            <div className="mt-3 flex items-center gap-2">
              <label className="text-xs text-slate-400">Session:</label>
              <input
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
                className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-cyan-300 focus:border-cyan-500 focus:outline-none"
              />
              <button
                onClick={() => {
                  setSessionId(`k8s-lab-${Math.random().toString(36).slice(2, 7)}`);
                  setAiMessages([]);
                }}
                className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
              >
                新会话
              </button>
            </div>

            <div className="mt-3 max-h-64 min-h-40 flex-1 space-y-2 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/80 p-3">
              {aiMessages.length === 0 ? (
                <p className="text-xs text-slate-500">
                  连续发送 2 条消息（如“我叫小张”→“我叫什么？”），观察回复中的 <code className="text-cyan-300">ai_pod_name</code> 切换但记忆完整保留。
                </p>
              ) : (
                aiMessages.map((m, idx) => (
                  <div
                    key={idx}
                    className={`rounded-lg p-2.5 text-xs ${
                      m.role === 'user' ? 'ml-6 bg-cyan-500/15 text-cyan-100' : 'mr-4 border border-slate-800 bg-slate-900 text-slate-200'
                    }`}
                  >
                    <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
                    {m.aiPod && (
                      <div className="mt-1.5 flex flex-wrap gap-2 font-mono text-[10px] text-slate-400">
                        <span className="text-emerald-300">AI Pod: {m.aiPod} ({m.aiNode})</span>
                        <span>· 历史条数: {m.historyCount}</span>
                        <span>· {m.mockMode ? 'MOCK_LLM' : 'ChatOpenAI'}</span>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            {aiError && <p className="mt-2 text-xs text-rose-400">AI 请求错误: {aiError}</p>}

            <form onSubmit={askAI} className="mt-3 flex gap-2">
              <input
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="输入问题测试 Redis 跨 Pod 记忆..."
                className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={aiLoading}
                className="rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {aiLoading ? '推理中...' : '发送'}
              </button>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}
