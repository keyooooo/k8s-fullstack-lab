import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

// 使用示例：
// 1. HPA CPU 自动扩容压测（默认模式）：
//    k6 run -e BASE_URL=http://127.0.0.1:8088 scripts/stress-test.js
// 2. 零停机滚动更新验证（严检 0 报错）：
//    k6 run -e MODE=rolling -e BASE_URL=http://127.0.0.1:8088 scripts/stress-test.js
// 3. 混合模式（同时压测 CPU 与校验任务接口零中断）：
//    k6 run -e MODE=both -e BASE_URL=http://127.0.0.1:8088 scripts/stress-test.js

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:8088').replace(/\/$/, '');
const MODE = (__ENV.MODE || 'hpa').toLowerCase();
const BURN_MS = __ENV.BURN_MS || '150';

const burnSuccess = new Counter('burn_ok_total');
const taskSuccess = new Counter('task_ok_total');

const allScenarios = {
  hpa_cpu_burn: {
    executor: 'ramping-vus',
    exec: 'cpuBurnScenario',
    startVUs: 4,
    stages: [
      { duration: '20s', target: 16 },
      { duration: '90s', target: 32 },
      { duration: '30s', target: 8 },
      { duration: '15s', target: 0 },
    ],
    gracefulRampDown: '10s',
  },
  zero_downtime_rolling: {
    executor: 'constant-vus',
    exec: 'rollingTaskScenario',
    vus: 8,
    duration: '120s',
  },
};

function selectScenarios() {
  if (MODE === 'rolling') return { zero_downtime_rolling: allScenarios.zero_downtime_rolling };
  if (MODE === 'both') return allScenarios;
  return { hpa_cpu_burn: allScenarios.hpa_cpu_burn };
}

export const options = {
  scenarios: selectScenarios(),
  thresholds: {
    http_req_failed: MODE === 'rolling' ? ['rate==0'] : ['rate<0.01'],
    http_req_duration: ['p(95)<2500'],
  },
};

export function cpuBurnScenario() {
  const res = http.get(`${BASE_URL}/api/burn?ms=${BURN_MS}`, {
    tags: { endpoint: 'cpu_burn' },
  });
  const ok = check(res, {
    'burn status is 200': (r) => r.status === 200,
    'burn has rpc_pod': (r) => {
      try {
        return Boolean(r.json('rpc_pod'));
      } catch {
        return false;
      }
    },
  });
  if (ok) burnSuccess.add(1);
  sleep(0.05);
}

export function rollingTaskScenario() {
  const payload = JSON.stringify({
    title: 'rolling-check',
    payload: `vu-${__VU}-iter-${__ITER}`,
  });
  const res = http.post(`${BASE_URL}/api/task`, payload, {
    headers: { 'Content-Type': 'application/json' },
    tags: { endpoint: 'task_submit' },
  });
  const ok = check(res, {
    'task status is 200': (r) => r.status === 200,
    'task queued': (r) => {
      try {
        return r.json('status') === 'queued';
      } catch {
        return false;
      }
    },
  });
  if (ok) taskSuccess.add(1);
  sleep(0.2);
}
