// 서버 함수(Edge Functions) 자동 배포에서 배포할 함수를 고름. .github/workflows/edge-deploy.yml 에서 씀.
// 함수 이름을 빈칸으로 이어 표준 출력에 찍고(없으면 빈 줄), 고른 까닭은 표준 오류에 찍음.
//
// 내 컴퓨터에서 확인 (아무것도 배포하지 않음, 레포 맨 위에서):
//   node .github/scripts/edge-deploy-targets.js --since <커밋>   그 커밋 다음부터 지금(HEAD)까지 바뀐 것
//   node .github/scripts/edge-deploy-targets.js --all            전부
//
// 규칙: 바뀐 파일을 불러오는(import를 따라감) 함수 + config.toml에서 [functions.<이름>] 칸이 바뀐 함수.
// "바뀐"은 그 사이 커밋에서 한 번이라도 건드린 것 — 올라갔다가 되돌린 코드가 운영에 남지 않게, 처음과 끝만 비교하지 않음.
// 시험(*.test.ts) · md · .env.example은 안 봄. 가릴 수 없으면 전부.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const FUNCTIONS = 'supabase/functions';
const CONFIG = 'supabase/config.toml';
const IGNORE = [/\.test\.ts$/, /\.md$/, /\/\.env\.example$/];
// import가 아닌 길로 파일을 읽으면 어느 함수가 쓰는지 따라갈 수 없음
const OPAQUE = /import\.meta\.(url|dirname|filename)|Deno\.(readTextFile|readFile|open)(Sync)?\b|\breadFileSync\b|\bimport\(\s*(?![\s'"])/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
// 별칭 import(import map)나 다른 시작 파일 · 같이 올리는 파일을 쓰면 위 방식으로 못 따라감
const IMPORT_MAPS = ['deno.json', 'deno.jsonc', 'import_map.json'];
const CONFIG_KEYS = /^(import_map|entrypoint|static_files)\s*=/m;

const git = (root, args) =>
  execFileSync('git', ['-C', root, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const listFunctions = (root) =>
  fs
    .readdirSync(path.join(root, FUNCTIONS), { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== '_shared' && fs.existsSync(path.join(root, FUNCTIONS, d.name, 'index.ts')))
    .map((d) => d.name)
    .sort();

// 함수 하나가 불러오는 파일 전부. unknown = 따라가지 못한 까닭 (없으면 빈 배열)
function importsOf(root, name) {
  const files = new Set();
  const unknown = [];
  const walk = (file) => {
    if (files.has(file)) return;
    const abs = path.join(root, file);
    if (!fs.existsSync(abs)) {
      unknown.push(`${file} 없음`);
      return;
    }
    files.add(file);
    if (!/\.(ts|tsx|js|mjs)$/.test(file)) return;
    const source = fs.readFileSync(abs, 'utf8');
    if (OPAQUE.test(source)) unknown.push(`${file}가 import 밖의 길로 파일을 읽음`);
    for (const m of source.matchAll(IMPORT)) walk(path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])));
  };
  walk(`${FUNCTIONS}/${name}/index.ts`);
  return { files, unknown };
}

// config.toml의 [functions.<이름>] 칸 → 이름별 설정 줄 (주석 · 빈 줄 뺌)
function functionBlocks(toml) {
  const blocks = new Map();
  let name = null;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const section = /^\[\[?\s*([^\]]+?)\s*\]\]?/.exec(line);
    if (section) {
      name = /^functions\.["']?([A-Za-z0-9_-]+)/.exec(section[1])?.[1] ?? null;
      if (name && !blocks.has(name)) blocks.set(name, '');
      if (name) blocks.set(name, `${blocks.get(name)}[${section[1]}]\n`);
      continue;
    }
    if (name) blocks.set(name, `${blocks.get(name)}${line.replace(/\s+#.*$/, '')}\n`);
  }
  return blocks;
}

// 별칭 import 설정이 있으면 그 까닭 (없으면 빈 배열)
function aliasSettings(root, names, blocks) {
  const found = [];
  for (const dir of [FUNCTIONS, ...names.map((name) => `${FUNCTIONS}/${name}`)]) {
    for (const file of IMPORT_MAPS) {
      if (fs.existsSync(path.join(root, dir, file))) found.push(`${dir}/${file}이 있음`);
    }
  }
  for (const [name, block] of blocks) {
    if (CONFIG_KEYS.test(block)) found.push(`${CONFIG}의 [functions.${name}]에 import_map · entrypoint · static_files가 있음`);
  }
  return found;
}

// since 다음부터 HEAD까지의 커밋을 보고 배포할 함수를 고름 → { names, why }
function pickTargets(root, since) {
  const all = listFunctions(root);
  const everything = (reason) => ({ names: all, why: [`전부 배포: ${reason}`] });
  const lines = (args) => git(root, args).split('\n').filter(Boolean);

  if (!since) return everything('비교할 지난 배포가 없음');
  let touched;
  try {
    git(root, ['merge-base', '--is-ancestor', since, 'HEAD']);
    touched = lines(['log', '--diff-merges=first-parent', '--no-renames', '--name-only', '--format=', `${since}..HEAD`, '--', FUNCTIONS, CONFIG]);
  } catch {
    return everything(`${since} 커밋이 지금 main의 앞 커밋이 아니어서 비교할 수 없음`);
  }
  const changed = [...new Set(touched)].filter((f) => !IGNORE.some((p) => p.test(f)));

  const configNow = functionBlocks(fs.readFileSync(path.join(root, CONFIG), 'utf8'));
  const graphs = new Map(all.map((name) => [name, importsOf(root, name)]));
  const unknown = [...new Set([...aliasSettings(root, all, configNow), ...[...graphs.values()].flatMap((g) => g.unknown)])];
  const picked = new Map(); // 이름 → 까닭
  const why = [];

  for (const file of changed) {
    if (file === CONFIG) continue;
    if (unknown.length) return everything(`쓰는 함수를 가릴 수 없음 (${unknown[0]})`);
    const own = file.slice(FUNCTIONS.length + 1).split('/')[0];
    const users = all.filter((name) => name === own || graphs.get(name).files.has(file));
    for (const name of users) if (!picked.has(name)) picked.set(name, file);
    if (users.length) continue;
    // 함수가 지워졌거나, 어느 함수도 안 불러오는 .ts(지운 파일 · 시험 도구) — 배포할 것 없음
    if (file.endsWith('.ts')) why.push(`${file}: 불러오는 함수 없음`);
    else if (/\/(fixtures|testdata)\//.test(file)) why.push(`${file}: 시험 자료`);
    else return everything(`${file}를 쓰는 함수를 가릴 수 없음`);
  }

  if (changed.includes(CONFIG)) {
    const blocksAt = (rev) => functionBlocks(git(root, ['show', `${rev}:${CONFIG}`]));
    let before;
    let versions;
    try {
      before = blocksAt(since);
      versions = lines(['log', '--format=%H', `${since}..HEAD`, '--', CONFIG]).map(blocksAt);
    } catch {
      return everything(`${since} 뒤의 ${CONFIG}를 읽을 수 없음`);
    }
    for (const name of all) {
      if (!picked.has(name) && versions.some((v) => v.get(name) !== before.get(name))) {
        picked.set(name, `${CONFIG}의 [functions.${name}]`);
      }
    }
  }

  const names = [...picked.keys()].sort();
  for (const name of names) why.push(`${name} ← ${picked.get(name)}`);
  if (!names.length) why.push('배포할 함수 없음');
  return { names, why };
}

function main(argv) {
  const root = process.cwd();
  let result;
  if (argv[0] === '--all') result = { names: listFunctions(root), why: ['전부 배포: 손으로 고름'] };
  else if (argv[0] === '--since') result = pickTargets(root, argv[1] ?? '');
  else throw new Error('쓰는 법: edge-deploy-targets.js --all | --since <커밋>');
  for (const line of result.why) console.error(line);
  console.log(result.names.join(' '));
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { listFunctions, importsOf, functionBlocks, pickTargets };
