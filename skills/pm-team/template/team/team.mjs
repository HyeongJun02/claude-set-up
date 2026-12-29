#!/usr/bin/env node
// pm-team: 큐 명령, 훅 처리, 상황판 데이터 만들기를 이 파일 하나가 한다.
// 모든 일은 log.jsonl 에 덧붙이기만 하고, 지금 상태는 그 기록에서 계산한다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url)); // <프로젝트>/.claude/team
const LOG = path.join(DIR, 'log.jsonl');
const AGENTS = path.join(DIR, '..', 'agents');
const SESSION = process.env.CLAUDE_CODE_SESSION_ID || '';
const QUIET_MS = 3 * 60_000; // 이만큼 조용한 에이전트는 새 세션이 열릴 때 끊긴 것으로 본다

export const MODELS = ['opus', 'sonnet', 'haiku', 'fable', 'inherit'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const STATUS = { todo: '할 일', doing: '진행 중', hold: '내가 정할 것', done: '완료' };

const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const jsonLines = (text) => text.split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } });

// ── 기록 ────────────────────────────────────────────────
function append(...events) {
  const t = Date.now();
  fs.appendFileSync(LOG, events.map((e) => JSON.stringify({ t, ...e }) + '\n').join(''));
}

export function parseRole(text) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const out = {};
  let key;
  for (const line of head.split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    const item = /^\s+-\s+(.+)$/.exec(line);
    if (kv) { key = kv[1]; out[key] = kv[2].replace(/^(["'])(.*)\1$/, '$2'); }
    else if (item && key) out[key] = out[key] ? `${out[key]}, ${item[1]}` : item[1];
  }
  return out;
}

function loadTeam() {
  let team = {};
  try { team = JSON.parse(read(path.join(DIR, 'team.json')) || '{}'); } catch { /* 고치는 중일 수 있다 */ }
  team.roles = (team.roles ?? []).map((r) => {
    const f = parseRole(read(path.join(AGENTS, `${r.id}.md`)));
    return { ...r, desc: r.desc ?? f.description, model: f.model || 'inherit', effort: f.effort || '', tools: f.tools || '', skills: [...(f.skills ? f.skills.split(/,\s*/).map((s) => `${s} (항상)`) : []), ...(r.uses ?? [])].join(', ') };
  });
  return team;
}

// ── 기록에서 지금 상태 계산 ──────────────────────────────
export function compute(events) {
  const tasks = [];
  const runs = []; // 에이전트에게 넘긴 일 하나하나
  const byId = (id) => tasks[id - 1];
  const tokens = {}; // agentId -> { role, in, out, cache }
  let pm = {};
  const pmTokens = {}; // session -> usage
  for (const e of events) {
    const task = byId(e.id);
    const move = (status, more) => task && Object.assign(task, { status, t: e.t }, more);
    if (e.e === 'add') tasks.push({ id: tasks.length + 1, title: e.title, said: e.said, status: 'todo', created: e.t, t: e.t });
    else if (e.e === 'start') move('doing', { who: 'pm' });
    else if (e.e === 'hold') move('hold', { question: e.text });
    else if (e.e === 'done') move('done', { result: e.text });
    else if (e.e === 'move') move(e.to);
    else if (e.e === 'handoff') {
      const role = e.to ?? runs.findLast((r) => r.agent === e.agent)?.role ?? e.agent;
      e.role = role;
      runs.push({ agent: e.agent, role, id: e.id, title: e.title, t: e.t, session: e.session, file: e.file, open: true });
      if (e.from === 'pm') { move('doing', { who: role }); pm = { model: e.pmModel ?? pm.model, effort: e.pmEffort ?? pm.effort }; }
    } else if (e.e === 'report' || e.e === 'lost') {
      // e.tab: 에이전트가 아니라 다른 탭이 보내온 답장
      const mine = runs.filter((r) => (e.tab ? !r.agent && r.id === e.id : r.agent === e.agent));
      if (e.tab && !mine.length) { e.role = e.tab; continue; }
      if (!mine.length) { e.skip = true; continue; } // 팀이 넘긴 일이 아니다
      e.role = e.tab ?? mine.at(-1).role;
      e.id = mine.at(-1).id;
      for (const r of mine) if (r.open) Object.assign(r, { open: false, end: e.t, lost: e.e === 'lost' });
      if (e.tokens) tokens[e.agent] = { role: e.role, ...e.tokens };
      if (e.pmTokens) pmTokens[e.session] = e.pmTokens;
    }
  }
  for (const task of tasks) {
    const last = runs.findLast((r) => r.id === task.id);
    // 이름으로 부른 다른 탭은 끝났다는 신호가 없으니, 일이 진행 중을 벗어나면 닫는다
    for (const r of runs) if (r.id === task.id && !r.agent && task.status !== 'doing') r.open = false;
    if (task.status === 'doing') task.phase = !last || last.open ? 'working' : last.lost ? 'lost' : 'review';
  }
  const sum = (list) => list.reduce((a, u) => ({ in: a.in + u.in, out: a.out + u.out, cache: a.cache + u.cache }), { in: 0, out: 0, cache: 0 });
  const roleTokens = {};
  for (const role of new Set(Object.values(tokens).map((x) => x.role))) roleTokens[role] = sum(Object.values(tokens).filter((x) => x.role === role));
  pm.tokens = sum(Object.values(pmTokens));
  return { tasks, runs, roleTokens, pm };
}

export function usage(file) {
  const seen = new Map(); // 같은 메시지가 여러 줄로 남으므로 id로 한 번만 센다
  for (const o of jsonLines(read(file))) if (o.type === 'assistant' && o.message?.usage) seen.set(o.message.id, o.message.usage);
  const u = { in: 0, out: 0, cache: 0 };
  for (const x of seen.values()) {
    u.in += (x.input_tokens ?? 0) + (x.cache_creation_input_tokens ?? 0);
    u.out += x.output_tokens ?? 0;
    u.cache += x.cache_read_input_tokens ?? 0;
  }
  return u;
}

// ── 상황판 데이터 ───────────────────────────────────────
export function boardData(events, team) {
  const { tasks, runs, roleTokens, pm } = compute(events);
  const open = runs.filter((r) => r.open);
  const known = new Set(team.roles.map((r) => r.id));
  const extra = [...new Set(open.map((r) => r.role))].filter((id) => !known.has(id)).map((id) => ({ id, label: id, guest: true }));
  const done = tasks.filter((t) => t.status === 'done').sort((a, b) => b.t - a.t);
  return {
    at: Date.now(),
    name: team.name || path.basename(path.resolve(DIR, '../..')),
    goal: team.goal || '',
    limits: team.limits ?? {},
    saving: team.saving ?? [],
    pm,
    roles: [...team.roles, ...extra].map((r) => ({
      ...r,
      working: open.filter((x) => x.role === r.id).map(({ id, title, t }) => ({ id, title, t })),
      tokens: roleTokens[r.id],
    })),
    counts: Object.fromEntries(Object.keys(STATUS).map((s) => [s, tasks.filter((t) => t.status === s).length])),
    tasks: [...tasks.filter((t) => ['todo', 'doing', 'hold'].includes(t.status)), ...done.slice(0, 50)]
      .map((t) => ({ ...t, said: clip(t.said, 2000), result: clip(t.result, 2000) })),
    log: events.filter((e) => !e.skip && ['add', 'handoff', 'report', 'lost', 'hold', 'done'].includes(e.e)).slice(-150).reverse()
      .map((e) => ({ t: e.t, e: e.e, id: e.id ?? (e.e === 'add' ? tasks.find((x) => x.created === e.t && x.title === e.title)?.id : undefined), from: e.from, role: e.role, title: e.title, text: clip(e.text ?? e.said, 4000) })),
  };
}

function writeBoard() {
  const out = path.join(DIR, 'board-data.js');
  for (let i = 0; i < 5; i++) {
    const text = read(LOG);
    const body = `window.board(${JSON.stringify(boardData(jsonLines(text), loadTeam()))});\n`;
    const tmp = `${out}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, body);
    try { fs.renameSync(tmp, out); } catch { fs.rmSync(tmp, { force: true }); fs.writeFileSync(out, body); } // 윈도우: 브라우저가 읽는 중이면 이름 바꾸기가 막힌다
    if (read(LOG).length === text.length) return; // 쓰는 사이 다른 훅이 기록을 늘렸으면 다시 만든다
  }
}

// ── 훅 ─────────────────────────────────────────────────
const taskNo = (...texts) => { for (const s of texts) { const m = /^\s*#(\d+)\b/.exec(s ?? ''); if (m) return +m[1]; } };
const agentFile = (h, id) => h.transcript_path && path.join(h.transcript_path.replace(/\.jsonl$/, ''), 'subagents', `agent-${id}.jsonl`);

export function hookEvents(h, events) {
  const session = h.session_id;
  const res = h.tool_response ?? {};
  const inp = h.tool_input ?? {};
  const from = h.agent_type || 'pm';
  const pms = new Set(events.filter((e) => e.e === 'pm').map((e) => e.session)); // /pm 을 친 탭들
  const who = { session, from, ...(from === 'pm' && { pmModel: h.model, pmEffort: h.effort?.level }) };
  switch (h.hook_event_name) {
    case 'PostToolUse':
      if (h.tool_name === 'Agent' && res.agentId) {
        const out = [{ e: 'handoff', ...who, to: inp.subagent_type || res.agentType || 'general-purpose', agent: res.agentId, id: taskNo(inp.description, inp.prompt), title: inp.description, text: clip(inp.prompt, 8000), file: agentFile(h, res.agentId) }];
        // 뒤에서 돌리지 않으면(구버전 CLI 포함) 시작과 끝이 한 번에 온다
        if (res.status === 'completed') out.push({ e: 'report', session, agent: res.agentId, text: clip(res.content?.map?.((c) => c.text ?? '').join('\n'), 8000), tokens: usage(agentFile(h, res.agentId)) });
        return out;
      }
      if (h.tool_name === 'SendMessage' && res.success !== false) {
        if (from === 'pm' && pms.size && !pms.has(session)) {
          const tab = events.findLast((e) => e.e === 'tab' && e.session === session)?.name ?? '다른 탭';
          return [{ e: 'report', session, tab, id: taskNo(inp.message, inp.summary), text: clip(inp.message, 8000) }];
        }
        const target = res.resumedAgentId || inp.to;
        const known = events.some((e) => e.e === 'handoff' && e.agent === target);
        return [{ e: 'handoff', ...who, ...(known ? { agent: target, file: agentFile(h, target) } : { to: inp.to }), id: taskNo(inp.message, inp.summary), title: inp.summary || clip(inp.message, 60), text: clip(inp.message, 8000) }];
      }
      return [];
    case 'SubagentStop':
      return [{ e: 'report', session, agent: h.agent_id, text: clip(h.last_assistant_message, 8000), tokens: usage(h.agent_transcript_path), pmTokens: usage(h.transcript_path) }];
    case 'UserPromptSubmit': {
      const p = h.prompt ?? '';
      // 중간에 멈춘 에이전트는 SubagentStop 없이 이 알림으로만 온다
      if (p.trimStart().startsWith('<task-notification>'))
        return [...p.matchAll(/<task-id>([^<]+)<\/task-id>[\s\S]*?<status>([^<]+)<\/status>/g)].filter((m) => m[2] !== 'completed').map((m) => ({ e: 'lost', session, agent: m[1], text: m[2] }));
      const plain = p.replace(/<(ide_\w+)>[\s\S]*?<\/\1>/g, '').trim();
      const text = plain.replace(/^\/pm(?=\s|$)/, '').trim();
      const out = text !== plain && !pms.has(session) ? [{ e: 'pm', session }] : [];
      // 사용자의 말은 PM 탭에서 한 것만 남긴다
      if (out.length || pms.has(session)) return text ? [...out, { e: 'said', session, text: clip(text, 8000) }] : out;
      const name = h.session_title;
      return name && events.findLast((e) => e.e === 'tab' && e.session === session)?.name !== name ? [{ e: 'tab', session, name }] : [];
    }
    case 'SessionStart':
    case 'SessionEnd': {
      if (['clear', 'compact'].includes(h.source ?? h.reason)) return [];
      const quiet = (r) => { try { return Date.now() - fs.statSync(r.file).mtimeMs > QUIET_MS; } catch { return true; } };
      return compute(events).runs.filter((r) => r.open && r.agent && (r.session === session || (h.hook_event_name === 'SessionStart' && quiet(r))))
        .map((r) => ({ e: 'lost', session, agent: r.agent, text: '세션이 닫혔습니다' }));
    }
  }
  return [];
}

function hook() {
  try {
    const out = hookEvents(JSON.parse(fs.readFileSync(0, 'utf8')), jsonLines(read(LOG)));
    if (out.length) { append(...out); if (out.some((e) => !['said', 'pm', 'tab'].includes(e.e))) writeBoard(); }
  } catch (err) {
    // 기록이 실패해도 Claude의 일은 막지 않는다
    try { fs.appendFileSync(path.join(DIR, 'error.log'), `${new Date().toISOString()} ${err.stack}\n`); } catch { /* 어쩔 수 없다 */ }
  }
}

// ── 명령 ───────────────────────────────────────────────
const ago = (t) => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? '방금' : m < 60 ? `${m}분` : m < 1440 ? `${Math.floor(m / 60)}시간` : `${Math.floor(m / 1440)}일`; };
const fail = (msg) => { console.error(msg); process.exit(1); };

function list() {
  const team = loadTeam();
  const { tasks, runs } = compute(jsonLines(read(LOG)));
  const label = (id) => (id === 'pm' ? 'PM' : team.roles.find((r) => r.id === id)?.label ?? id);
  const say = (t) => {
    const run = runs.findLast((r) => r.id === t.id);
    if (t.status === 'hold') return `#${t.id} ${t.title} → ${t.question || '?'}`;
    if (t.status !== 'doing') return `#${t.id} ${t.title}`;
    const now = t.phase === 'review' ? '보고 옴, PM이 확인할 차례' : t.phase === 'lost' ? '끊김, 다시 넘겨야 함' : `${ago(run?.t ?? t.t)}째`;
    return `#${t.id} ${t.title} · ${label(t.who)} · ${now}`;
  };
  const lines = ['hold', 'doing', 'todo'].flatMap((s) => {
    const some = tasks.filter((t) => t.status === s);
    return some.length ? [`[${STATUS[s]}]`, ...some.map((t) => '  ' + say(t))] : [];
  });
  const idle = new Map(runs.filter((r) => r.agent && r.session === SESSION).map((r) => [r.agent, r]));
  const again = [...idle.values()].filter((r) => !r.open && !r.lost).slice(-6);
  if (again.length) lines.push('[이어서 시킬 수 있는 에이전트 (SendMessage)]', ...again.map((r) => `  ${label(r.role)} ${r.agent} (${clip(r.title, 40)})`));
  console.log(lines.length ? lines.join('\n') : '남은 일이 없습니다.');
}

function begin() {
  const team = loadTeam();
  console.log([`[팀] ${team.name ?? ''}${team.goal ? ': ' + team.goal : ''} (동시에 ${team.limits?.parallel ?? 3}명까지)`,
    ...team.roles.map((r) => `  ${r.id} (${r.label}) ${r.model} ${r.effort} - ${clip(r.desc, 80)}`)].join('\n'));
  list();
}

function setRole(id, pairs) {
  if (id === 'pm') fail('PM은 지금 이 대화입니다. /model 과 /effort 로 바꿉니다.');
  if (!loadTeam().roles.some((r) => r.id === id)) fail(`"${id}" 역할이 없습니다. 있는 역할: ${loadTeam().roles.map((r) => r.id).join(', ')}`);
  const file = path.join(AGENTS, `${id}.md`);
  let text = read(file);
  if (!/^---\r?\n/.test(text)) fail(`${file} 파일을 읽을 수 없습니다.`);
  if (!pairs.length) fail('예: set builder model=sonnet effort=high');
  for (const p of pairs) {
    const [k, v] = p.split('=');
    const ok = k === 'model' ? MODELS.includes(v) || /^claude-[\w.-]+$/.test(v) : k === 'effort' && EFFORTS.includes(v);
    if (!ok) fail(`"${p}"은 쓸 수 없습니다. model=${MODELS.join('|')}, effort=${EFFORTS.join('|')}`);
    const end = text.indexOf('\n---', 3);
    const head = text.slice(0, end);
    const line = new RegExp(`^${k}:.*$`, 'm');
    text = (line.test(head) ? head.replace(line, `${k}: ${v}`) : `${head.trimEnd()}\n${k}: ${v}`) + text.slice(end);
  }
  fs.writeFileSync(file, text);
}

function openBoard() {
  const file = path.join(DIR, 'board.html');
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  console.log(file);
}

const HELP = `node .claude/team/team.mjs <명령>
  begin                     팀 구성과 남은 일 (/pm 이 처음에 부른다)
  add "제목" ["제목2" …]      할 일에 넣기 (사용자의 말은 훅이 자동으로 붙인다)
  start <번호>               PM이 직접 하는 일로 시작
  hold <번호> "질문"          내가 정할 것으로
  done <번호> "결과 한 줄"     완료
  move <번호> todo|doing     되돌리기
  drop <번호>                지우기
  list                      남은 일
  show <번호>                일 하나 자세히 (사용자의 말, 넘긴 글, 보고)
  set <역할> model=… effort=…  역할 설정 바꾸기
  open                      상황판 열기`;

function main([cmd, ...args]) {
  if (cmd === 'hook') return hook();
  const events = jsonLines(read(LOG));
  const { tasks } = compute(events);
  const task = () => tasks[String(args[0]).replace('#', '') - 1] ?? fail(`${args[0] ?? ''} 번 일이 없습니다. list 로 확인하세요.`);
  const text = args.slice(1).join(' ');
  switch (cmd) {
    case 'add': {
      if (!args.length || args.some((a) => !a.trim())) fail('제목이 필요합니다: add "제목"');
      const said = events.findLast((e) => e.e === 'said' && (!SESSION || e.session === SESSION))?.text;
      const key = randomUUID();
      append(...args.map((title) => ({ e: 'add', key, title, said })));
      // 번호는 기록에서 몇 번째 add 인지로 정해진다. 동시에 넣어도 겹치지 않는다.
      const adds = jsonLines(read(LOG)).filter((e) => e.e === 'add');
      adds.forEach((e, i) => { if (e.key === key) console.log(`#${i + 1} ${e.title}`); });
      break;
    }
    case 'start': append({ e: 'start', id: task().id }); break;
    case 'hold': if (!text) fail('무엇을 정해야 하는지 적어 주세요: hold 3 "질문"'); append({ e: 'hold', id: task().id, title: task().title, text }); break;
    case 'done': append({ e: 'done', id: task().id, title: task().title, text }); break;
    case 'move': if (!['todo', 'doing'].includes(args[1])) fail('move <번호> todo|doing'); append({ e: 'move', id: task().id, to: args[1] }); break;
    case 'drop': append({ e: 'move', id: task().id, to: 'dropped' }); break;
    case 'begin': return begin();
    case 'list': return list();
    case 'show': {
      const t = task();
      console.log([`#${t.id} ${t.title} [${STATUS[t.status] ?? '지움'}]`, t.said && `사용자의 말: ${t.said}`,
        ...events.filter((e) => e.id === t.id && e.text).map((e) => `--- ${e.e} ${e.role ?? ''}\n${e.text}`)].filter(Boolean).join('\n'));
      return;
    }
    case 'set': setRole(args[0], args.slice(1)); console.log('바꿨습니다. 다음에 새로 넘기는 일부터 적용됩니다.'); break;
    case 'open': writeBoard(); return openBoard();
    default: console.log(HELP); return;
  }
  writeBoard();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
