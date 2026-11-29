// 운영 화면(public/ops.html) 설정을 빌드 결과에 씀 — Supabase 주소 · 공개 키(앱에 들어가는 값과 같음) · 서버 주소
//   node scripts/ops-config.mjs dist   → dist/ops-config.json (build:web 끝에)
// 값은 환경 변수 EXPO_PUBLIC_SUPABASE_URL · EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY · EXPO_PUBLIC_API_BASE_URL,
// 없으면 mobile/.env에서. 서버 주소가 없으면 https://api.respecalarm.com. 공개 값만 씀(서버 키는 안 읽음).
// 로컬에서 화면만 보려면: node scripts/ops-config.mjs public 로 만들고(커밋 X, .gitignore) public/ops.html을 정적 서버로 엶
// supabase-js를 CDN에서 받는 판 = package-lock.json의 판 (앱과 같은 방식으로 같은 로그인을 읽고 갱신)
// 실패해도 종료 코드 0 — 웹 빌드는 막지 않음 (그때 운영 화면은 "설정 파일이 없음")

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_API = 'https://api.respecalarm.com';
const here = dirname(fileURLToPath(import.meta.url));

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const envPath = resolve(here, '..', '.env');
    const config = opsConfig(process.env, existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {});
    if (!config) {
      console.warn('ops-config: Supabase 주소 · 공개 키가 없어 만들지 않음');
    } else {
      const out = resolve(here, '..', process.argv[2] || 'dist', 'ops-config.json');
      writeFileSync(out, JSON.stringify(config) + '\n');
      console.log('ops-config: 씀', out);
    }
  } catch (error) {
    console.warn('ops-config: 실패', error instanceof Error ? error.message : error);
  }
}
