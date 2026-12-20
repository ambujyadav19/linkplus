import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://host.docker.internal:3000').replace(/\/+$/, '');
const SCENARIO = __ENV.SCENARIO || 'mixed'; // hot | negative | mixed
const TARGET_CODE = __ENV.HOT_CODE || '';
const MISSING_CODE = __ENV.MISSING_CODE || 'k6-missing-code';

const cacheHits = new Counter('linkpulse_cache_hits');
const cacheMisses = new Counter('linkpulse_cache_misses');
const cacheNegHits = new Counter('linkpulse_cache_neg_hits');

export const options = {
  scenarios: {
    redirects: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: __ENV.RAMP_UP || '5s', target: Number(__ENV.VUS) || 50 },
        { duration: __ENV.DURATION || '15s', target: Number(__ENV.VUS) || 50 },
        { duration: __ENV.RAMP_DOWN || '5s', target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<25', 'p(99)<50'],
  },
};

function recordCacheHeader(res) {
  const state = res.headers['X-Cache'] || res.headers['x-cache'];
  if (state === 'HIT') cacheHits.add(1);
  else if (state === 'MISS') cacheMisses.add(1);
  else if (state === 'NEG_HIT') cacheNegHits.add(1);
}

export function setup() {
  if (TARGET_CODE) {
    // Warm the existing code once so hot-path tests measure steady-state HITs
    http.get(`${BASE_URL}/${TARGET_CODE}`, { redirects: 0 });
    return { shortCode: TARGET_CODE, created: false };
  }

  const alias = `k6-${Date.now().toString(36)}`;
  const createRes = http.post(
    `${BASE_URL}/api/urls`,
    JSON.stringify({
      originalUrl: 'https://example.com/k6-benchmark',
      customAlias: alias,
    }),
    { headers: { 'Content-Type': 'application/json' } },
  );

  check(createRes, {
    'setup created benchmark url (201)': (r) => r.status === 201,
  });

  // Warm positive and negative caches before ramping load
  http.get(`${BASE_URL}/${alias}`, { redirects: 0 });
  http.get(`${BASE_URL}/${MISSING_CODE}`, { redirects: 0 });

  return { shortCode: alias, created: true };
}

export default function (data) {
  let code = data.shortCode;
  let expectedStatus = 302;

  if (SCENARIO === 'negative') {
    code = MISSING_CODE;
    expectedStatus = 404;
  } else if (SCENARIO === 'mixed') {
    const roll = Math.random();
    if (roll >= 0.85 && roll < 0.95) {
      code = MISSING_CODE;
      expectedStatus = 404;
    } else if (roll >= 0.95) {
      code = `miss-${Math.floor(Math.random() * 1e9).toString(36)}`;
      expectedStatus = 404;
    }
  }

  const res = http.get(`${BASE_URL}/${code}`, {
    redirects: 0,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36',
      Referer: 'https://news.ycombinator.com',
    },
  });

  recordCacheHeader(res);

  check(res, {
    [`status is ${expectedStatus}`]: (r) => r.status === expectedStatus,
    '302 has Location header': (r) => r.status !== 302 || Boolean(r.headers.Location || r.headers.location),
  });
}

export function teardown(data) {
  if (data.created && data.shortCode) {
    http.del(`${BASE_URL}/api/urls/${data.shortCode}`);
  }
}
