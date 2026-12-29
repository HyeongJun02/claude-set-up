// 실제로 받아 본 훅 입력(2.1.358, 2.1.168)과 같은 모양으로 시험한다.  실행: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TEMPLATE = fileURLToPath(new URL('../skills/pm-team/template/team/', import.meta.url));

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm team ')); // 빈칸 있는 경로도 돼야 한다
  const dir = path.join(root, '.claude/team');
  fs.cpSync(TEMPLATE, dir, { recursive: true });
  fs.mkdirSync(path.join(root, '.claude/agents'));
  fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({ name: 't', roles: [{ id: 'builder', label: '만들기' }] }));
  fs.writeFileSync(path.join(root, '.claude/agents/builder.md'), '---\r\nname: builder\r\ndescription: d\r\nmodel: opus\r\nskills:\r\n  - a\r\n  - b\r\n---\r\n본문 model: opus\r\n');
  const js = path.join(dir, 'team.mjs');
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 'S1' };
  const run = (...a) => spawnSync('node', [js, ...a], { encoding: 'utf8', env });
  const hook = (h) => { const r = spawnSync('node', [js, 'hook'], { input: JSON.stringify({ session_id: 'S1', transcript_path: path.join(root, 'S1.jsonl'), ...h }), encoding: 'utf8' }); assert.equal(r.status, 0); assert.equal(r.stdout, ''); };
  const board = () => { let d; new Function('window', fs.readFileSync(path.join(dir, 'board-data.js'), 'utf8'))({ board: (x) => { d = x; } }); return d; };
  return { root, dir, js, env, run, hook, board, launch: (id, agent, more = {}) => hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', model: 'claude-opus-5-6', effort: { level: 'medium' }, tool_input: { description: `#${id} 고치기`, prompt: '넘긴 글', subagent_type: 'builder' }, tool_response: { status: 'async_launched', agentId: agent }, ...more }) };
}
const stop = (agent, more) => ({ hook_event_name: 'SubagentStop', agent_id: agent, agent_type: 'builder', last_assistant_message: '다 했음', ...more });

test('말하기 → 넣기 → 넘기기 → 보고 → 이어서 시키기 → 완료', () => {
  const p = project();
  p.hook({ hook_event_name: 'UserPromptSubmit', prompt: '<ide_opened_file>x</ide_opened_file>/pm "따옴표" $HOME 그대로' });
  assert.match(p.run('add', '고치기').stdout, /^#1 고치기/);
  assert.equal(p.board().tasks[0].said, '"따옴표" $HOME 그대로');

  p.launch(1, 'A1');
  let b = p.board();
  assert.equal(b.tasks[0].status, 'doing');
  assert.equal(b.tasks[0].phase, 'working');
  assert.equal(b.roles[0].working[0].id, 1);
  assert.equal(b.pm.model, 'claude-opus-5-6');

  const tr = path.join(p.root, 'agent.jsonl');
  const line = JSON.stringify({ type: 'assistant', message: { id: 'm1', usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 10 } } });
  fs.writeFileSync(tr, line + '\n' + line + '\n');
  p.hook(stop('A1', { agent_transcript_path: tr }));
  b = p.board();
  assert.equal(b.tasks[0].phase, 'review');
  assert.equal(b.roles[0].working.length, 0);
  assert.deepEqual(b.roles[0].tokens, { in: 102, out: 10, cache: 50 }); // 겹친 줄은 한 번만

  p.run('add', '두 번째');
  p.hook({ hook_event_name: 'PostToolUse', tool_name: 'SendMessage', tool_input: { to: 'A1', summary: '이어서', message: '#2 이어서 해' }, tool_response: { success: true, resumedAgentId: 'A1' } });
  b = p.board();
  assert.equal(b.tasks[1].who, 'builder');
  assert.equal(b.tasks[1].phase, 'working');
  assert.equal(b.tasks[0].phase, 'review');
  p.hook(stop('A1'));
  p.run('done', '1', '끝'); p.run('done', '#2', '끝2');
  assert.deepEqual(p.board().counts, { todo: 0, doing: 0, hold: 0, done: 2 });
  assert.match(p.run('list').stdout, /이어서 시킬 수 있는[\s\S]*A1/);
  assert.match(p.run('show', '2').stdout, /이어서 해[\s\S]*다 했음/);
});

test('중간에 멈춤, 구버전 CLI, 세션 닫힘, 팀 밖 에이전트', () => {
  const p = project();
  p.run('add', '가', '나', '다', '라');
  p.launch(1, 'K');
  p.hook({ hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>\n<task-id>K</task-id>\n<status>killed</status>\n</task-notification>' });
  assert.equal(p.board().tasks.find((t) => t.id === 1).phase, 'lost');
  p.launch(2, 'OLD', { tool_response: { status: 'completed', agentId: 'OLD', content: [{ type: 'text', text: '답' }] } });
  assert.equal(p.board().tasks.find((t) => t.id === 2).phase, 'review');
  p.launch(3, 'E');
  p.hook({ hook_event_name: 'SessionEnd', reason: 'clear' });
  assert.equal(p.board().tasks.find((t) => t.id === 3).phase, 'working');
  p.hook({ hook_event_name: 'SessionStart', session_id: 'S2', source: 'startup' });
  assert.equal(p.board().tasks.find((t) => t.id === 3).phase, 'lost');
  const n = p.board().log.length;
  p.hook(stop('남의것'));
  assert.equal(p.board().log.length, n);
  p.hook({ hook_event_name: 'PostToolUse', tool_name: 'SendMessage', tool_input: { to: 'design', message: '#4 다른 탭에게' }, tool_response: { success: true } });
  assert.equal(p.board().tasks.find((t) => t.id === 4).who, 'design');
  assert.ok(p.board().roles.some((r) => r.id === 'design' && r.guest));
  assert.ok(!fs.existsSync(path.join(p.dir, 'error.log')));
});

test('설정 바꾸기는 머리말만 고치고, 틀린 값은 막는다', () => {
  const p = project();
  const file = path.join(p.root, '.claude/agents/builder.md');
  assert.equal(p.run('set', 'builder', 'model=haiku', 'effort=low').status, 0);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^model: haiku$/m); assert.match(text, /^effort: low$/m); assert.match(text, /본문 model: opus/);
  assert.equal(p.board().roles[0].effort, 'low'); assert.equal(p.board().roles[0].skills, 'a (항상), b (항상)');
  for (const bad of [['builder', 'model=gpt'], ['builder', 'tools=x'], ['없음', 'model=opus'], ['pm', 'model=opus'], ['builder']]) assert.equal(p.run('set', ...bad).status, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.equal(p.run('done', '9', 'x').status, 1);
});

test('동시에 40개를 써도 기록과 번호가 안 깨진다', async () => {
  const p = project();
  const big = 'ㄱ'.repeat(3000);
  const out = await Promise.all(Array.from({ length: 40 }, (_, i) => new Promise((ok) => { let s = ''; const c = spawn('node', [p.js, 'add', `${i} ${big}`], { env: p.env }); c.stdout.on('data', (d) => { s += d; }); c.on('close', () => ok(s)); })));
  assert.equal(new Set(out.map((s) => /^#(\d+)/.exec(s)[1])).size, 40);
  const lines = fs.readFileSync(path.join(p.dir, 'log.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.map((l) => JSON.parse(l)).length, 40);
  assert.equal(p.board().counts.todo, 40);
  assert.deepEqual(fs.readdirSync(p.dir).filter((f) => f.endsWith('.tmp')), []);
});

test('/pm 을 친 탭의 말만 남기고, 다른 탭의 답장은 그 탭 이름으로 찍는다', () => {
  const p = project();
  const log = () => fs.existsSync(path.join(p.dir, 'log.jsonl')) ? fs.readFileSync(path.join(p.dir, 'log.jsonl'), 'utf8') : '';
  p.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/pm-team 책방' });
  p.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'S2', session_title: 'Design', prompt: '비밀 이야기' });
  assert.ok(!log().includes('비밀') && !log().includes('책방') && !log().includes('"e":"pm"'));
  p.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/pm 로고 그려줘' });
  p.run('add', '로고');
  assert.equal(p.board().tasks[0].said, '로고 그려줘');
  const send = (session_id, to, message) => p.hook({ hook_event_name: 'PostToolUse', session_id, tool_name: 'SendMessage', tool_input: { to, message }, tool_response: { success: true } });
  send('S1', 'Design', '#1 로고 그려줘');
  assert.equal(p.board().tasks[0].phase, 'working');
  send('S2', 'PM', '#1 다 그렸어');
  assert.equal(p.board().tasks[0].phase, 'review');
  assert.equal(p.board().log[0].role, 'Design');
  assert.match(p.run('begin').stdout, /builder \(만들기\) opus[\s\S]*#1 로고 · Design · 보고 옴/);
});
