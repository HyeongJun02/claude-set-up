import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SETUP = fileURLToPath(new URL('../skills/pm-team/scripts/setup.mjs', import.meta.url));
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pm setup '));
function apply(cwd, plan) {
  fs.writeFileSync(path.join(cwd, 'plan.json'), JSON.stringify(plan));
  return spawnSync('node', [SETUP, 'apply', 'plan.json'], { cwd, encoding: 'utf8' });
}
const read = (cwd, f) => fs.readFileSync(path.join(cwd, '.claude', f), 'utf8');

test('빈 폴더에 팀을 만들고 바로 쓸 수 있다', () => {
  const d = dir();
  const r = apply(d, { goal: '책방', roles: ['Explore', { id: 'checker', model: 'haiku', uses: ['dataviz'] }, { id: 'sound', label: '소리', desc: '소리: "효과음" 담당', prompt: '너는 소리 담당이다.' }] });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(d, 'plan.json')));
  assert.match(read(d, 'agents/checker.md'), /model: haiku\neffort: high\ntools: .*, Skill\n---[\s\S]*dataviz[\s\S]*모든 역할이/);
  assert.match(read(d, 'agents/sound.md'), /description: "소리: \\"효과음\\" 담당"/);
  const out = spawnSync('node', ['.claude/team/team.mjs', 'begin'], { cwd: d, encoding: 'utf8' }).stdout;
  assert.match(out, /책방[\s\S]*Explore \(찾기\) haiku low[\s\S]*sound \(소리\) inherit medium[\s\S]*남은 일이 없습니다/);
});

test('있던 설정과 역할은 지키고, 두 번 돌려도 훅이 겹치지 않는다', () => {
  const d = dir();
  fs.mkdirSync(path.join(d, '.claude/agents'), { recursive: true });
  const mine = { model: 'opus', permissions: { allow: ['Bash(ls)'], deny: ['Read(.env)'] }, hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo hi' }] }] } };
  fs.writeFileSync(path.join(d, '.claude/settings.json'), '\uFEFF' + JSON.stringify(mine));
  fs.writeFileSync(path.join(d, '.claude/agents/builder.md'), '---\nname: builder\ndescription: 내 것\nmodel: sonnet\n---\n내 글\n');
  const before = read(d, 'agents/builder.md');
  assert.match(apply(d, { roles: ['builder'] }).stdout, /그대로 쓴 역할[\s\S]*백업/);
  fs.writeFileSync(path.join(d, '.claude/team/log.jsonl'), '{"t":1,"e":"add","title":"남은 일"}\n');
  assert.equal(apply(d, { roles: ['builder', 'fixer'] }).status, 0);
  const s = JSON.parse(read(d, 'settings.json'));
  assert.equal(s.model, 'opus'); assert.deepEqual(s.permissions.deny, ['Read(.env)']); assert.ok(s.permissions.allow.includes('Bash(ls)'));
  assert.equal(s.permissions.allow.length, 3);
  assert.equal(s.hooks.PostToolUse.length, 2); assert.equal(s.hooks.PostToolUse[0].hooks[0].command, 'echo hi'); assert.equal(s.hooks.SubagentStop.length, 1);
  assert.equal(read(d, 'agents/builder.md'), before);
  assert.match(read(d, 'team/log.jsonl'), /남은 일/);
  const b = fs.readdirSync(path.join(d, '.claude/team/backup')).sort()[0];
  assert.equal(read(d, 'team/backup/' + b + '/settings.json'), '\uFEFF' + JSON.stringify(mine));
});

test('틀린 계획이나 깨진 설정이면 아무것도 바꾸지 않는다', () => {
  for (const plan of [{ roles: [] }, { roles: ['없는역할'] }, { roles: ['nope'] }, { roles: [{ id: 'builder', model: 'gpt' }] }, { roles: ['pm'] }, { roles: ['../x'] }, { roles: ['builder', 'builder'] }]) {
    const d = dir();
    assert.equal(apply(d, plan).status, 1, JSON.stringify(plan));
    assert.ok(!fs.existsSync(path.join(d, '.claude')));
  }
  const d = dir();
  fs.mkdirSync(path.join(d, '.claude'));
  fs.writeFileSync(path.join(d, '.claude/settings.json'), '{ 깨짐');
  assert.equal(apply(d, { roles: ['builder'] }).status, 1);
  assert.deepEqual(fs.readdirSync(path.join(d, '.claude')), ['settings.json']);
});
