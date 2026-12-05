/**
 * R3227 arena strings (docs/03 D9, docs/08 G13 아레나 대기실): the lobby panel, the round strip, the gate button and
 * the HUD notices. Like world/strings.ts the screen speaks the language the child learns, with the Korean after a dot
 * when the Korean help is on (biTable). No prices, no deadlines (AGENTS 4.9): a round clock is the round's own time.
 */
import { biTable, joinHelp } from './strings.js';

type Team = 'a' | 'b';
type Rule = 'team' | 'flag' | 'talk';
const TEAM_EN: Record<Team, string> = { a: 'Sun team', b: 'Sky team' };
const TEAM_KO: Record<Team, string> = { a: '해 팀', b: '하늘 팀' };
const RULE_EN: Record<Rule, string> = { team: 'Team battle', flag: 'Capture the flag', talk: 'Talk battle' };
const RULE_KO: Record<Rule, string> = { team: '팀전', flag: '깃발 뺏기', talk: '말로만 싸우기' };

// lines that name a team or a rule take its key, so each language says its own name once (biTable joins the two)
const EN = {
  title: 'Arena',
  gate: 'Arena',
  gateOpen: 'Open the arena',
  close: 'Close',
  rules: 'Rules',
  rule: RULE_EN,
  ruleHelp: {
    team: 'Knock a player of the other team down: one point.',
    flag: "Take the other team's flag and bring it to your base.",
    talk: 'No swords. Hold V and say a skill: freeze, burn, push …'
  } as Record<'team' | 'flag' | 'talk', string>,
  roundLen: (min: number) => `${min} minutes a round · hits count half · a fall costs nothing`,
  teams: 'Teams',
  team: TEAM_EN,
  waiting: 'In the arena',
  nobody: 'Nobody is here yet. Ask a friend to come!',
  ready: 'Ready',
  notReady: 'Not ready',
  imReady: "I'm ready",
  cancelReady: 'Not yet',
  needTwo: (n: number) => `${n} players or more, all ready, start a round`,
  startsIn: (s: number) => `Starting in ${s}`,
  noRoom: 'The arena opens when you play in a room with friends or family.',
  inLesson: 'No arena during a lesson.',
  pvpTitle: 'Play fighting in this world',
  pvp: { off: 'Off', arena_only: 'Arena only', on: 'Everywhere' } as Record<'off' | 'arena_only' | 'on', string>,
  pvpOffNote: 'Play fighting is off, so no round can start.',
  trophies: 'Trophies',
  trophiesN: (n: number) => `🏆 ${n}`,
  you: 'you',
  win: (t: Team) => `${TEAM_EN[t]} wins!`,
  draw: 'A draw!',
  stopped: 'The round stopped (a team left)',
  gotTrophies: (n: number) => `+${n} trophies`,
  // HUD notices
  talkOnly: 'Talk battle: hold V and say a skill',
  inRoundOther: 'A round is on: only the players can fight',
  pvpArenaOnly: 'Play fighting is only in the arena now',
  fell: 'You fell! Back at your base (nothing lost)',
  roundGo: (r: Rule) => `${RULE_EN[r]}: go!`,
  flagTaken: (t: Team) => `${TEAM_EN[t]} flag taken!`,
  flagHome: (t: Team) => `${TEAM_EN[t]} flag is home`,
  point: (t: Team) => `Point for the ${TEAM_EN[t]}!`,
  hearts: 'Arena health'
};

const KO: { [K in keyof typeof EN]?: (typeof EN)[K] } = {
  title: '아레나',
  gate: '아레나',
  gateOpen: '아레나 대기실 열기',
  close: '닫기',
  rules: '규칙',
  rule: RULE_KO,
  ruleHelp: {
    team: '다른 팀 친구를 쓰러뜨리면 1점',
    flag: '다른 팀 깃발을 가져와 우리 기지에 놓으면 1점',
    talk: '칼은 안 돼요. V 를 누른 채 기술을 말해요'
  },
  roundLen: (min: number) => `한 판 ${min}분 · 친구끼리는 피해 절반 · 쓰러져도 잃는 것 없음`,
  teams: '팀',
  team: TEAM_KO,
  waiting: '대기실에 있는 친구',
  nobody: '아직 아무도 없어요. 친구를 불러 보세요!',
  ready: '준비 완료',
  notReady: '준비 중',
  imReady: '준비됐어요',
  cancelReady: '아직이요',
  needTwo: (n: number) => `${n}명 이상이 모두 준비되면 시작해요`,
  startsIn: (s: number) => `${s}초 뒤 시작`,
  noRoom: '친구나 가족과 같은 방에서 놀 때 열려요.',
  inLesson: '수업 중에는 아레나가 쉬어요.',
  pvpTitle: '이 월드의 때리기 놀이',
  pvp: { off: '끄기', arena_only: '아레나에서만', on: '어디서나' },
  pvpOffNote: '때리기 놀이가 꺼져 있어서 경기를 시작할 수 없어요.',
  trophies: '트로피',
  you: '나',
  win: (t: Team) => `${TEAM_KO[t]} 승리!`,
  draw: '비겼어요!',
  stopped: '한 팀이 나가서 경기가 멈췄어요',
  gotTrophies: (n: number) => `트로피 +${n}`,
  talkOnly: '말로만 싸우기: V 를 누른 채 기술을 말해요',
  inRoundOther: '경기 중이에요: 선수끼리만 싸울 수 있어요',
  pvpArenaOnly: '지금은 아레나에서만 때릴 수 있어요',
  fell: '쓰러졌어요! 우리 기지에서 다시 시작해요 (잃은 것 없음)',
  roundGo: (r: Rule) => `${RULE_KO[r]} 시작!`,
  flagTaken: (t: Team) => `${TEAM_KO[t]} 깃발을 가져갔어요!`,
  flagHome: (t: Team) => `${TEAM_KO[t]} 깃발이 돌아왔어요`,
  point: (t: Team) => `${TEAM_KO[t]} 1점!`,
  hearts: '아레나 체력'
};

export const ARENA_STRINGS = biTable(EN, KO);
export const ARENA_STRINGS_EN = EN;

/** the names inside the tables (rule, team, setting) read through the Korean help too */
export const ruleName = (r: 'team' | 'flag' | 'talk'): string => joinHelp(EN.rule[r], KO.rule?.[r]);
export const ruleHelpOf = (r: 'team' | 'flag' | 'talk'): string => joinHelp(EN.ruleHelp[r], KO.ruleHelp?.[r]);
export const teamName = (t: 'a' | 'b'): string => joinHelp(EN.team[t], KO.team?.[t]);
export const pvpName = (m: 'off' | 'arena_only' | 'on'): string => joinHelp(EN.pvp[m], KO.pvp?.[m]);
