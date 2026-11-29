// 서버로 옮긴 길의 Edge 코드가 main에서 바뀌면 "서버 반영 필요" 이슈를 만듦 (열려 있으면 댓글).
// .github/workflows/server-sync-check.yml 에서 actions/github-script 로 불러 씀. 짝 표 = .github/server-sync-map.json
//
// 머지 전에 내 컴퓨터에서 확인 (GitHub에 아무것도 안 보냄, 레포 맨 위에서):
//   node .github/scripts/server-sync-check.js --range <시작>..<끝>          그 범위가 들어오면 올라갈 이슈 글을 화면에 찍음
//   node .github/scripts/server-sync-check.js --check [--server <서버 레포>]  짝 표 점검: 빠진 파일 · 워크플로 paths · 서버 파일

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MAP_FILE = '.github/server-sync-map.json';
const WORKFLOW_FILE = '.github/workflows/server-sync-check.yml';
const FUNCTIONS = 'supabase/functions';
const TITLE = '서버 반영 필요';
const MARKER = '<!-- server-sync-check -->';
const BOT = 'github-actions[bot]';
const SERVER_REPO = '403-forbidden-capstone/respec-server';

const loadMap = (root) => JSON.parse(fs.readFileSync(path.join(root, MAP_FILE), 'utf8'));

// ** = 폴더 몇 단계든, * · {name} = 이름 하나
function toRegex(pattern) {
  const body = pattern
    .split(/(\*\*\/|\*\*|\*|\{name\})/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?';
      if (part === '**') return '.*';
      if (part === '*') return '[^/]*';
      if (part === '{name}') return '([^/]+)';
      return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${body}${pattern.endsWith('/') ? '.*' : ''}$`);
}

// 바뀐 파일 하나의 짝 — { server, note } · 표에 없거나 안 보는 파일이면 null
function pairOf(map, file) {
  if (map.ignore.some((p) => toRegex(p).test(file))) return null;
  for (const pair of map.pairs) {
    const found = toRegex(pair.main).exec(file);
    if (!found) continue;
    const name = (found[1] ?? '').replaceAll('-', '_');
    return { server: pair.server.map((s) => s.replace('{name}', name)), note: pair.note };
  }
  return null;
}

// 서버로 옮긴 함수(표의 함수 폴더 줄)가 지금 불러오는 파일 전부 — 새로 생긴 _shared 파일이 표에 빠졌는지 가림
function importedByPorted(map, root) {
  const seen = new Set();
  const walk = (file) => {
    const abs = path.join(root, file);
    if (seen.has(file) || !fs.existsSync(abs)) return;
    seen.add(file);
    for (const m of fs.readFileSync(abs, 'utf8').matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      walk(path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])));
    }
  };
  for (const pair of map.pairs) {
    if (pair.main.startsWith(`${FUNCTIONS}/`) && pair.main.endsWith('/')) walk(`${pair.main}index.ts`);
  }
  return seen;
}

function git(root, args) {
  return execFileSync('git', ['-C', root, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function exists(root, rev) {
  try {
    git(root, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

// base..head의 main 줄기 커밋과 바뀐 파일 (오래된 것부터). base를 안 줬으면(0만 있는 값 포함) head 커밋 하나만.
// 준 base를 못 찾으면 실패 — 단 onMissing을 주면(push의 강제 push) 알리고 head 커밋 하나만
function commitsIn(root, base, head, { onMissing } = {}) {
  const from = (base ?? '').trim();
  let range = `${from}..${head}`;
  let limit = [];
  const none = !from || /^0+$/.test(from);
  if (none || !exists(root, from)) {
    if (!none) {
      if (!onMissing) throw new Error(`시작 커밋을 못 찾음: ${from}`);
      onMissing(from);
    }
    range = head;
    limit = ['-1'];
  }
  const out = git(root, ['log', ...limit, '--first-parent', '--diff-merges=first-parent', '--no-renames', '--reverse', '--name-status', '--format=%x01%H%x02%s', range]);
  return out
    .split('\u0001')
    .filter(Boolean)
    .map((block) => {
      const [first, ...rest] = block.split('\n');
      const [sha, subject] = first.split('\u0002');
      const files = rest.filter((l) => l.includes('\t')).map((l) => {
        const [status, file] = l.split('\t');
        return { status, file };
      });
      return { sha, subject, files };
    });
}

// 서버에 반영해야 할 커밋만 골라 { sha, subject, rows: [{ file, status, server, note }] }
function pick(map, imported, commits) {
  return commits.flatMap((commit) => {
    const rows = commit.files.flatMap(({ status, file }) => {
      const pair = pairOf(map, file);
      if (pair) return [{ file, status, ...pair }];
      const ignored = map.ignore.some((p) => toRegex(p).test(file));
      return !ignored && imported.has(file) ? [{ file, status, server: [], note: '짝 표에 없는 새 파일 — 서버 짝을 정해 .github/server-sync-map.json에 줄을 더할 것' }] : [];
    });
    return rows.length ? [{ sha: commit.sha, subject: commit.subject, rows }] : [];
  });
}

const STATUS_WORD = { A: '새 파일', M: '고침', D: '지움' };
const quiet = (text) => text.replaceAll('@', '@​'); // 커밋 제목의 @이름이 알림을 보내지 않게
const cell = (text) => quiet(text).replaceAll('|', '\\|');

function renderCommits(picked, repoUrl) {
  return picked
    .map((c) => {
      const link = repoUrl ? `[\`${c.sha.slice(0, 8)}\`](${repoUrl}/commit/${c.sha})` : `\`${c.sha.slice(0, 8)}\``;
      const rows = c.rows.map((r) => {
        const server = r.server.map((s) => `\`${s}\``).join('<br>') || '-';
        const note = r.note ? `<br>${cell(r.note)}` : '';
        return `| \`${r.file}\` (${STATUS_WORD[r.status] ?? r.status}) | ${server}${note} |`;
      });
      return [`### ${link} ${quiet(c.subject)}`, '', '| 바뀐 Edge 파일 | 같이 볼 서버 파일 |', '| --- | --- |', ...rows, ''].join('\n');
    })
    .join('\n');
}

function renderIssue(picked, repoUrl) {
  return [
    MARKER,
    `서버(${SERVER_REPO})로 옮긴 길의 Edge 코드가 main에서 바뀌었습니다. 서버가 같은 동작이 되도록 옮기거나, 옮길 것이 없으면 그렇게 적고 닫아 주세요.`,
    '',
    '- 옮긴 뒤 확인: 서버 레포 `dev/contract`(Edge와 서버 결과 대조)에서 전부 같음',
    '- 이 이슈가 열려 있는 동안 들어온 커밋은 아래에 댓글로 쌓입니다',
    '',
    renderCommits(picked, repoUrl),
  ].join('\n');
}

// 이슈 만들기 · 댓글 달기. 열려 있는 이슈에 이미 적힌 커밋은 다시 안 적음
async function publish({ github, context, core, picked }) {
  const { owner, repo } = context.repo;
  const repoUrl = `${context.serverUrl}/${owner}/${repo}`;
  const open = await github.paginate(github.rest.issues.listForRepo, { owner, repo, state: 'open', per_page: 100 });
  // 이 워크플로가 만든 이슈 = 봇이 열었고 본문이 표시로 시작 (공개 레포라 남이 표시를 베껴 열 수 있음)
  const target = open.find((i) => !i.pull_request && i.user?.login === BOT && (i.body ?? '').startsWith(MARKER));
  if (!target) {
    const { data } = await github.rest.issues.create({ owner, repo, title: `${TITLE} (${picked[0].sha.slice(0, 8)}부터)`, body: renderIssue(picked, repoUrl) });
    core.info(`#${data.number} 이슈를 만들었어요.`);
    return;
  }
  const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: target.number, per_page: 100 });
  const written = [target.body, ...comments.map((c) => c.body)].join('\n');
  const fresh = picked.filter((c) => !written.includes(c.sha));
  if (!fresh.length) {
    core.info(`#${target.number}에 이미 적힌 커밋이에요.`);
    return;
  }
  await github.rest.issues.createComment({ owner, repo, issue_number: target.number, body: renderCommits(fresh, repoUrl) });
  core.info(`#${target.number}에 커밋 ${fresh.length}개를 댓글로 남겼어요.`);
}

async function serverSyncCheck({ github, context, core, root = process.cwd() }) {
  const manual = context.eventName === 'workflow_dispatch';
  const base = manual ? context.payload.inputs?.base : context.payload.before;
  const head = context.sha;
  const offMain = manual && context.ref !== 'refs/heads/main'; // main에 없는 커밋은 이슈에 올리지 않음
  const dryRun = manual && (offMain || String(context.payload.inputs?.dry_run) !== 'false');
  if (offMain) core.warning('main이 아닌 브랜치라 미리 보기만 해요.');
  const onMissing = manual ? undefined : (from) => core.warning(`이전 커밋 ${from}을 못 찾아 마지막 커밋 하나만 확인해요. 손으로 돌려 base를 지정해 주세요.`);
  const map = loadMap(root);
  const picked = pick(map, importedByPorted(map, root), commitsIn(root, base, head, { onMissing }));
  if (!picked.length) return core.info('서버에 반영할 변경이 없어요.');
  await core.summary.addRaw(renderCommits(picked)).write();
  if (dryRun) {
    core.info(renderIssue(picked));
    return core.info('미리 보기라 이슈에 올리지 않았어요.');
  }
  return publish({ github, context, core, picked });
}

// ---- 짝 표 점검 ----
function check(root, serverRoot) {
  const map = loadMap(root);
  const problems = [];
  for (const file of importedByPorted(map, root)) {
    if (!pairOf(map, file)) problems.push(`짝 표에 없음: ${file} (서버로 옮긴 함수가 불러오는 파일)`);
  }
  const workflow = fs.readFileSync(path.join(root, WORKFLOW_FILE), 'utf8');
  const watched = [...workflow.matchAll(/^\s+- '(supabase\/[^']+)'\s*$/gm)].map((m) => toRegex(m[1]));
  for (const pair of map.pairs) {
    const sample = pair.main.endsWith('/') ? `${pair.main}index.ts` : pair.main.replace('{name}', 'sample');
    if (!watched.some((r) => r.test(sample))) problems.push(`워크플로 paths에 없음: ${pair.main}`);
    if (!pair.main.includes('{name}') && !fs.existsSync(path.join(root, pair.main))) problems.push(`본 레포에 없는 경로: ${pair.main}`);
  }
  if (serverRoot) {
    for (const file of [...importedByPorted(map, root)]) {
      for (const server of pairOf(map, file)?.server ?? []) {
        if (!fs.existsSync(path.join(serverRoot, server))) problems.push(`서버에 없는 파일: ${server} (← ${file})`);
      }
    }
    for (const pair of map.pairs) {
      for (const server of pair.server.filter((s) => !s.includes('{name}'))) {
        if (!fs.existsSync(path.join(serverRoot, server))) problems.push(`서버에 없는 파일: ${server} (← ${pair.main})`);
      }
    }
  }
  return [...new Set(problems)];
}

function cli(argv) {
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  if (argv.includes('--check')) {
    if (argv.includes('--server') && !after('--server')) {
      console.log('--server 뒤에 서버 레포 경로가 필요해요');
      process.exitCode = 2;
      return;
    }
    const problems = check(root, after('--server'));
    console.log(problems.length ? problems.join('\n') : '짝 표 점검 통과');
    process.exitCode = problems.length ? 1 : 0;
    return;
  }
  const range = after('--range');
  if (!range || !range.includes('..')) {
    console.log('사용: node .github/scripts/server-sync-check.js --range <시작>..<끝> | --check [--server <서버 레포>]');
    process.exitCode = 2;
    return;
  }
  const [base, head] = range.split('..');
  const map = loadMap(root);
  let commits;
  try {
    commits = commitsIn(root, base, head || 'HEAD');
  } catch (error) {
    console.log(error.message.split('\n')[0]);
    process.exitCode = 1;
    return;
  }
  const picked = pick(map, importedByPorted(map, root), commits);
  console.log(picked.length ? renderIssue(picked) : '서버에 반영할 변경이 없어요.');
  console.error(`\n커밋 ${picked.length}개가 걸림`);
}

module.exports = serverSyncCheck;
Object.assign(module.exports, { toRegex, pairOf, pick, commitsIn, importedByPorted, renderIssue, renderCommits, publish, check });

if (require.main === module) cli(process.argv.slice(2));
