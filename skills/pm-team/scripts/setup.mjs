#!/usr/bin/env node
// 지금 폴더(프로젝트)에 pm-team을 만든다.
//   node setup.mjs check           지금 상태 보기
//   node setup.mjs apply 계획.json   만들기. 다시 돌려도 된다. 끝나면 계획 파일은 지운다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODELS, EFFORTS } from '../template/team/team.mjs';

const TEMPLATE = fileURLToPath(new URL('../template/', import.meta.url));
const ROOT = process.cwd();
const C = path.join(ROOT, '.claude');
const LABELS = { Explore: '찾기', builder: '만들기', designer: '디자인', checker: '검사', fixer: '해결사', researcher: '조사', writer: '글쓰기', editor: '검토' };
const HOOKS = { PostToolUse: 'Agent|SendMessage', SubagentStop: '', UserPromptSubmit: '', SessionStart: '', SessionEnd: '' };
const ALLOW = ['Bash', 'PowerShell'].map((t) => `${t}(node .claude/team/team.mjs *)`);

const fail = (msg) => { console.error(msg); process.exit(1); };
const read = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; } };
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const json = (f, what) => { const s = read(f); if (!s.trim()) return {}; try { return JSON.parse(s); } catch (e) { fail(`${what}을 읽을 수 없어 아무것도 바꾸지 않았습니다: ${e.message}`); } };
const rel = (f) => path.relative(ROOT, f).replaceAll('\\', '/');

export function mergeSettings(old) {
  const s = structuredClone(old);
  s.hooks ??= {};
  for (const [event, matcher] of Object.entries(HOOKS)) {
    // 전에 넣은 우리 훅만 빼고 다시 넣는다. 다른 훅은 그대로 둔다
    const others = (s.hooks[event] ?? []).map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !JSON.stringify(h).includes('.claude/team/team.mjs')) })).filter((g) => g.hooks.length);
    s.hooks[event] = [...others, { ...(matcher && { matcher }), hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/team/team.mjs', 'hook'], timeout: 15 }] }];
  }
  s.permissions ??= {};
  s.permissions.allow = [...new Set([...(s.permissions.allow ?? []), ...ALLOW])];
  return s;
}

function normalize(plan) {
  if (!Array.isArray(plan.roles) || !plan.roles.length) fail('계획에 roles가 없습니다.');
  const ids = new Set();
  return plan.roles.map((r) => {
    if (typeof r === 'string') r = { id: r };
    const preset = fs.existsSync(path.join(TEMPLATE, 'agents', `${r.id}.md`));
    const exists = fs.existsSync(path.join(C, 'agents', `${r.id}.md`));
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(r.id ?? '') || r.id === 'pm') fail(`역할 id "${r.id}"는 쓸 수 없습니다. 영어, 숫자, - 만 됩니다.`);
    if (ids.has(r.id.toLowerCase())) fail(`역할 "${r.id}"가 두 번 있습니다.`);
    ids.add(r.id.toLowerCase());
    if (!preset && !exists && !(r.desc && r.prompt)) fail(`"${r.id}"는 준비된 역할이 아니라서 desc와 prompt가 필요합니다. 준비된 역할: ${Object.keys(LABELS).join(', ')}`);
    if (r.model && !MODELS.includes(r.model) && !/^claude-[\w.-]+$/.test(r.model)) fail(`"${r.id}"의 model "${r.model}"은 쓸 수 없습니다: ${MODELS.join(', ')}`);
    if (r.effort && !EFFORTS.includes(r.effort)) fail(`"${r.id}"의 effort "${r.effort}"는 쓸 수 없습니다: ${EFFORTS.join(', ')}`);
    return { ...r, preset, exists, label: r.label ?? LABELS[r.id] ?? r.id };
  });
}

function roleFile(r) {
  const base = r.preset ? read(path.join(TEMPLATE, 'agents', `${r.id}.md`)).replace(/\r\n/g, '\n') : `---\nname: ${r.id}\nmodel: inherit\neffort: medium\ndisallowedTools: Agent\n---\n\n`;
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(base);
  const f = Object.fromEntries(head.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
  if (r.desc) f.description = JSON.stringify(r.desc.replace(/\s+/g, ' '));
  if (r.model) f.model = r.model;
  if (r.effort) f.effort = r.effort;
  if (r.tools) f.tools = [r.tools].flat().join(', ');
  if (r.skills?.length) f.skills = r.skills.join(', ');
  // 도구를 좁혀 둔 역할은 Skill 도구가 있어야 스킬을 부를 수 있다
  if (f.tools && (r.uses?.length || r.skills?.length) && !/\bSkill\b/.test(f.tools)) f.tools += ', Skill';
  return `---\n${Object.entries(f).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${r.prompt ? `\n${r.prompt.trim()}\n` : body}`
    + (r.uses?.length ? `\n필요할 때 Skill 도구로 불러 쓸 것: ${r.uses.join(', ')}\n` : '') + read(path.join(TEMPLATE, 'common.md')).replace(/\r\n/g, '\n');
}

function apply(planFile) {
  // 1. 전부 확인한다. 여기서 멈추면 바뀐 것이 없다
  if (path.resolve(ROOT) === path.resolve(os.homedir())) fail('홈 폴더에는 만들 수 없습니다. 프로젝트 폴더에서 해 주세요.');
  if (!planFile || !fs.existsSync(planFile)) fail('계획 파일이 없습니다: apply 계획.json');
  const plan = json(planFile, '계획 파일');
  const roles = normalize(plan);
  const settingsFile = path.join(C, 'settings.json');
  const teamFile = path.join(C, 'team/team.json');
  const settings = mergeSettings(json(settingsFile, '.claude/settings.json'));
  const oldTeam = json(teamFile, '.claude/team/team.json');

  // 2. 바꿀 파일을 백업한다
  const backup = path.join(C, 'team/backup', new Date().toISOString().replace(/[:.]/g, '-'));
  const made = [], kept = [], backed = [];
  const put = (f, text) => {
    const old = read(f);
    if (old === text) return;
    if (old) { const b = path.join(backup, path.relative(C, f)); fs.mkdirSync(path.dirname(b), { recursive: true }); fs.copyFileSync(f, b); backed.push(rel(f)); }
    write(f, text);
    made.push(rel(f));
  };

  // 3. 쓴다
  const T = (p) => read(path.join(TEMPLATE, p)).replace(/\r\n/g, '\n');
  put(path.join(C, 'team/.gitignore'), 'log.jsonl\nboard-data.js*\nerror.log\nbackup/\n');
  put(path.join(C, 'team/team.mjs'), T('team/team.mjs'));
  put(path.join(C, 'team/board.html'), T('team/board.html'));
  put(path.join(C, 'skills/pm/SKILL.md'), T('skills/pm/SKILL.md'));
  for (const r of roles) {
    if (r.exists) kept.push(`.claude/agents/${r.id}.md`); // 있던 역할 파일은 건드리지 않는다
    else put(path.join(C, 'agents', `${r.id}.md`), roleFile(r));
  }
  const saving = ['보고는 10줄 안으로, 자세한 것은 파일로 남깁니다', '이어지는 일은 하던 에이전트에게 다시 시킵니다'];
  if (roles.some((r) => r.id === 'Explore' && !r.exists && (r.model ?? 'haiku') === 'haiku')) saving.push('찾는 일은 값이 싼 Haiku가 합니다');
  put(teamFile, JSON.stringify({
    name: plan.name ?? oldTeam.name ?? path.basename(ROOT),
    goal: plan.goal ?? oldTeam.goal ?? '',
    limits: { parallel: plan.parallel ?? oldTeam.limits?.parallel ?? 3 },
    saving,
    roles: roles.map((r) => { const uses = r.uses ?? oldTeam.roles?.find((o) => o.id === r.id)?.uses; return { id: r.id, label: r.label, ...(uses?.length && { uses }) }; }),
  }, null, 2) + '\n');
  put(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  fs.rmSync(planFile);

  console.log([`만들거나 바꾼 파일:`, ...made.map((f) => '  ' + f), kept.length && `이미 있어서 그대로 쓴 역할: ${kept.join(', ')}`, backed.length && `백업: ${rel(backup)}`].filter(Boolean).join('\n'));
}

function check() {
  const agents = fs.existsSync(path.join(C, 'agents')) ? fs.readdirSync(path.join(C, 'agents')).filter((f) => f.endsWith('.md')) : [];
  console.log([`폴더: ${ROOT}`, `Node: ${process.version}`,
    `팀: ${fs.existsSync(path.join(C, 'team/team.json')) ? read(path.join(C, 'team/team.json')) : '없음'}`,
    `있는 역할 파일: ${agents.join(', ') || '없음'}`,
    `settings.json: ${read(path.join(C, 'settings.json')) ? '있음 (합칩니다)' : '없음'}`,
    `맨 위 파일: ${fs.readdirSync(ROOT).slice(0, 40).join(', ') || '비어 있음'}`].join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'apply') apply(arg); else check();
}
