---
name: pm-team
description: 프로젝트에 PM 팀을 세팅한다. 사용자는 PM하고만 대화하고, PM이 역할별 에이전트에게 일을 나눠 주며, 상황판에서 진행을 본다. 사용자가 PM 팀, 에이전트 팀, 역할 나누기를 세팅하거나 팀 구성을 바꾸고 싶다고 할 때 쓴다.
argument-hint: "[무슨 프로젝트인지 한 줄]"
allowed-tools: Bash(node --version) PowerShell(node --version) Bash(node "${CLAUDE_SKILL_DIR}/scripts/setup.mjs" *) PowerShell(node "${CLAUDE_SKILL_DIR}/scripts/setup.mjs" *)
---

# PM 팀 세팅

사용자가 쓰는 말로, 쉬운 말로 답한다. 사용자가 고를 것은 팀 하나뿐이면 된다. 나머지는 네가 정한다.

프로젝트 설명: $ARGUMENTS

## 1. 확인
1. `node --version`을 실행한다. 없거나 18보다 낮으면 멈추고 알려준다: https://nodejs.org 에서 LTS를 설치한 뒤 VS Code(또는 터미널)를 완전히 껐다 켜고 `/pm-team`을 다시 친다. 네가 대신 설치하지 않는다.
2. 프로젝트 맨 위 폴더에서 `node "${CLAUDE_SKILL_DIR}/scripts/setup.mjs" check`를 실행한다.
3. 폴더가 프로젝트가 아닌 것 같으면(홈, 바탕화면, 다운로드) 프로젝트 폴더를 열라고 하고 멈춘다.
4. 팀이 이미 있으면 새로 만들지 말고 무엇을 바꿀지 듣는다. 업데이트만이면 지금 역할 id를 그대로 적은 계획으로 3번을 한다. 모델이나 effort만이면 `node .claude/team/team.mjs set <역할> model=… effort=…`로 끝난다. 역할을 더하거나 빼면 **남길 역할까지 모두** 적은 계획으로 3번을 한다.

## 2. 후보를 보여주고 고르게 하기
설명이 비어 있고 파일로도 알 수 없으면 "무슨 프로젝트인가요? 한 줄이면 됩니다"만 묻는다. 다른 질문은 하지 않는다.

후보 2~3개를 AskUserQuestion으로 보여준다. 추천을 맨 앞에 둔다. 후보마다 역할, 모델과 effort, 어떤 경우에 좋은지를 적는다. AskUserQuestion을 쓸 수 없으면 글로 묻고 기다린다. 사용자가 이미 고른 채로 부탁했으면 다시 묻지 않는다.

준비된 역할:

| id | 이름 | 기본 모델, effort | 하는 일 |
|---|---|---|---|
| Explore | 찾기 | haiku, low | 파일과 코드 찾기 (기본 탐색 에이전트를 대신한다) |
| builder | 만들기 | opus, medium | 코드 만들기, 고치기 |
| designer | 디자인 | opus, medium | 화면, 그래픽 |
| checker | 검사 | sonnet, high | 시험, 코드 검토 |
| fixer | 해결사 | fable, high | 두 번 실패한 일만 |
| researcher | 조사 | sonnet, medium | 웹 조사, 출처 정리 |
| writer | 글쓰기 | opus, medium | 대본, 블로그, 문서 |
| editor | 검토 | sonnet, high | 글의 사실 확인, 다듬을 곳 찾기 |

자주 쓰는 묶음:

| 프로젝트 | 작게 | 넉넉하게 |
|---|---|---|
| 웹, 앱, 게임 | Explore, builder, checker | + designer, fixer |
| 유튜브, 블로그, 글 | researcher, writer, editor | + designer |
| 조사, 공부, 비교 | researcher, editor | + writer |

- 역할은 5개를 넘기지 않는다. 묶음에 없는 일이 뚜렷할 때만 새 역할을 만든다.
- 토큰을 아끼고 싶어 하면 builder, writer를 sonnet으로 내린 후보를 넣는다. fable은 사용 한도를 빨리 쓴다고 알려준다. 사용자의 요금제에 없는 모델은 뺀다.
- **스킬 나누기:** 지금 네가 쓸 수 있는 스킬 목록을 보고, 역할의 일에 딱 맞는 것만 `uses`에 적는다. 이름은 목록에 나온 그대로(`플러그인:스킬` 포함) 쓴다. 역할마다 3개까지. 맞는 것이 없으면 비운다. `skills`에 적으면 시작할 때마다 내용 전체가 들어가 토큰이 드니, 일마다 반드시 쓰는 것 하나만 적는다.

## 3. 만들기
프로젝트 맨 위 폴더에 `pm-team-plan.json`을 Write 도구로 쓴다. 만들고 나면 스크립트가 지운다.

```json
{
  "name": "프로젝트 이름",
  "goal": "한 줄 설명",
  "parallel": 3,
  "roles": [
    "Explore",
    { "id": "builder", "model": "sonnet", "uses": ["스킬이름"] },
    { "id": "sound", "label": "소리", "desc": "효과음과 배경음을 고르고 다듬는다", "model": "sonnet", "effort": "medium", "prompt": "너는 소리 담당이다.\n- …" }
  ]
}
```

- 준비된 역할은 id만 적어도 된다. 바꿀 것만 더 적는다.
- 새 역할은 `id`(영어), `label`, `desc`, `prompt`가 필요하다. 보고 형식과 커밋 금지는 자동으로 붙으니 적지 않는다.
- 컴퓨터가 약하면 `parallel`을 2로 한다.

그다음 `node "${CLAUDE_SKILL_DIR}/scripts/setup.mjs" apply pm-team-plan.json`을 실행한다. 이미 있던 설정과 역할 파일은 지우지 않고 합치며, 바꾼 파일은 백업한다. 오류가 나면 아무것도 바뀌지 않은 것이니 이유를 보고 계획을 고친다.

이미 있던 역할 파일은 그대로 쓰므로 계획에 적은 모델이 적용되지 않는다. 그런 역할이 있으면 알려주고, 원하면 `set`으로 바꾼다.

## 4. 알려주기
짧게 말하고 끝낸다:
- 만든 팀 (역할, 모델, effort)
- 쓰는 법: `/pm`을 치고 하고 싶은 일을 말하면 된다. `/pm`이 목록에 안 보이면 새 대화를 연다.
- 상황판: PM에게 "상황판 열어줘"라고 하면 브라우저에 뜬다.
- 할 일과 대화 기록은 이 컴퓨터에만 남고 깃에 올라가지 않는다. 팀 구성(`.claude/`의 나머지)은 커밋하면 다른 사람과 같이 쓸 수 있다.

커밋은 사용자가 부탁할 때만 한다.
