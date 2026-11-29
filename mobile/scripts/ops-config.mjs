// 운영 화면(public/ops.html) 설정을 씀 — Supabase 주소 · 공개 키(앱에 들어가는 값과 같음) · 서버 주소
//   웹 빌드: board-decisions.mjs가 dist 모드에서 불러 dist/ops-config.json을 씀
//   (package.json · mobile/.gitignore를 안 바꾸려고 — 둘은 앱 지문(runtimeVersion)에 들어감)
//   로컬: node scripts/ops-config.mjs public → public/ops-config.json (커밋 안 함, 맨 위 .gitignore)
// 값은 Expo와 같은 순서: mobile/.env → .env.production → .env.local → .env.production.local (뒤가 이김), 환경 변수가 가장 먼저.
//   서버 주소(EXPO_PUBLIC_API_BASE_URL)가 없으면 https://api.respecalarm.com. 공개 값만 씀(서버 키는 안 읽음)
// 실패해도 던지지 않음 — 웹 빌드는 막지 않음 (그때 운영 화면은 "설정 파일이 없음")

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_API = 'https://api.respecalarm.com';
const ENV_FILES = ['.env', '.env.production', '.env.local', '.env.production.local'];
const here = dirname(fileURLToPath(import.meta.url));

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m) continue;
    const quoted = /^(["'])(.*?)\1/.exec(m[2]);
    out[m[1]] = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, '');
  }
  return out;
}

export function opsConfig(env, fileEnv = {}) {
  const pick = (name) => (env[name] || fileEnv[name] || '').trim();
  const supabaseUrl = pick('EXPO_PUBLIC_SUPABASE_URL');
  const supabaseKey = pick('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
  if (!supabaseUrl || !supabaseKey) return null;
  return { supabaseUrl, supabaseKey, apiBase: pick('EXPO_PUBLIC_API_BASE_URL') || DEFAULT_API };
}

/** mobile/<folder>/ops-config.json을 씀. 값이 없거나 실패하면 알림만 */
export function writeOpsConfig(folder = 'dist') {
  try {
    const fileEnv = {};
    for (const name of ENV_FILES) {
      const path = resolve(here, '..', name);
      if (existsSync(path)) Object.assign(fileEnv, parseEnv(readFileSync(path, 'utf8')));
    }
    const config = opsConfig(process.env, fileEnv);
    if (!config) { console.warn('ops-config: Supabase 주소 · 공개 키가 없어 만들지 않음'); return; }
    const out = resolve(here, '..', folder, 'ops-config.json');
    writeFileSync(out, JSON.stringify(config) + '\n');
    console.log('ops-config: 씀', out);
  } catch (error) {
    console.warn('ops-config: 실패', error instanceof Error ? error.message : error);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeOpsConfig(process.argv[2]);
