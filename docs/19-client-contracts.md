# 19. 클라이언트 도메인 사이 계약 (2026-11-16)

`apps/client`는 세 도메인이 같이 씁니다(`11` 0장). 서로 기다리지 않도록 경계와 인터페이스를 여기서 한 번 정합니다. 바꿀 때는 이 문서를 같은 PR에서 고칩니다.

## 1. 파일 소유

| 경로 | 소유 도메인 | 내용 |
|---|---|---|
| `apps/client/src/world/**`, `apps/client/src/main.tsx`, `apps/client/src/App.tsx` | 월드 | 렌더러, 청크·메싱 Worker, 장면(프리팹), 캐릭터·카메라, 쌓기·부수기, 효과, 앱 껍데기 |
| `apps/client/src/dialog/**`, `packages/converse`, `packages/audio`, `packages/content`의 뱅크 | 대화 | 대화창, 마이크·인식 폴백 사다리, 조합판, 힌트, 채점 요청, 보상 연출 |
| `apps/client/src/lesson/**`, `apps/edge/src/lesson-mode.ts`, `apps/web` 디렉터 콘솔 | 수업 | 참가 코드, 수업 상태 따라 장면 바꾸기, 빙의 대사, 이벤트 |

## 2. 월드 → 다른 도메인 (`apps/client/src/world/api.ts`)

```ts
export type SceneId = 'plaza' | 'honey_cafe' | 'trade_shop' | 'build_plot' | 'open_hill';
export interface NpcRef { id: string; ctx: NpcContext; nameKo: string; nameEn: string }
export type DirectorEventKind = 'weather_shift' | 'blackout' | 'npc_prompt' | 'mentor_dungeon_gate' | 'review_chest' | 'star_celebration';
export interface WorldHandle {
  goToScene(id: SceneId): Promise<void>;            // 46 m 이내는 걸어가고, 멀거나 막히면 문 연출(페이드)로
  onNpcInteract(cb: (npc: NpcRef) => void): () => void; // E 키·탭으로 NPC에게 말 걸기
  npcSay(npcId: string, text: string, opts?: { possessed?: boolean }): void; // 말풍선(빙의 중엔 반짝임)
  playerSay(text: string): void;
  giveItem(itemKey: string): void;                  // 주문한 음료·교환한 물건이 손/슬롯에
  celebrate(stars: 0 | 1 | 2 | 3, opts?: { add?: number }): void; // 별 연출·효과음 (0 = '다시 해 볼까요'), add = 별 칩 증가분(기본 stars)
  setGoal(goalKo: string, targetEn?: string): void; // 화면 맨 위 목표 한 줄
  setPaused(paused: boolean): void;                 // 대화창이 열리면 이동 멈춤 + 플레이어 어깨 너머 NPC 얼굴 구도
  dispose(): void;
  // 선택(월드가 구현, 다른 도메인은 있으면 씀)
  setPossessed?(npcId: string | null): void;        // 교사 빙의 표시(머리 위 반짝임)
  playDirectorEvent?(kind: DirectorEventKind, detail: string): void; // 디렉터 이벤트 연출
  getScene?(): SceneId;
  listNpcs?(): NpcRef[];
  setLessonBadge?(on: boolean): void;               // 장면 이름 옆 '수업 중'
  setCoins?(total: number | null): void;           // 별 옆 코인 칩(서버 장부 잔액), null 이면 숨김
  getStats?(): WorldStats;                          // fps·draw call·삼각형·청크 수(검증용)
  setViewInset?(bottomPx: number): void;            // 화면 아래를 덮은 패널 높이: 대화 구도를 그 위 띠 가운데에(0 = 없음)
  setOnline?(on: boolean): void;                    // false = HUD 맨 위 '혼자 모드로 계속 중' 띠(G01). 월드는 계속 돈다
  getMap?(): WorldMapInfo;                          // 지도 화면(G06): 섹터(지금은 마을 하나, 월드 생성 뒤 3x3)·장면·플레이어 위치(m)
  setBag?(keys: ReadonlyArray<string | null>): void; // 핫바 5칸 = 서버 가방(GET /v1/items 의 location 'bag' 순서). 손에 든 게 빠지면 내려놓음
  onHold?(cb: (itemKey: string) => void): () => void; // 물건 든 칸을 고르면(숫자키·탭) 알림 → 프레임이 POST /v1/items/use (물건당 10분 1번)
  getPlayerLook?(): NpcLook;                        // 거울 화면(G04)이 같은 복셀 캐릭터를 따로 그릴 때 쓰는 생김새
  setLookSettings?(s: LookSettings): void;          // 설정(G14): 마우스·터치 둘러보기 감도, 상하 반전
  setGraphics?(g: GraphicsSettings): void;          // 설정(G14) 화질: quality auto|low|mid|high, viewChunks 3~8, shadows, renderScale 0.5~1 (null = 단계 기본)
  setKeyHints?(k: KeyHintLabels): void;             // 설정(G14) 키 바꾸기: HUD 도움말 줄·말 걸기 키 이름(world/strings.ts controlsDesktopFor)
  onUse?(cb: (itemKey: string) => void): () => void; // 손에 든 칸을 다시 고르면 '사용'(G01 먹기·마시기)
  setGauges?(g: { hunger; thirst; lowHunger; lowThirst; slow } | null): void; // G01 배고픔·목마름 막대(상태 칩 셋째 줄)
  setMove?(mult: number, canRun: boolean): void;   // G01 낮은 게이지: 걷기 배율(0.3~1)·달리기 허용(docs/03 D1)
  notice?(text: string): void;                      // 핫바 위 한 줄 알림(먹었어요·느려졌어요)
  placeSceneNpc?(id: SceneId): void;               // 수업 단계 바뀜(R325): 그 장면 NPC 만 제자리로(가까우면 걸어서). 아이는 안 옮김
  whereNow?(): SceneId;                            // 아이가 서 있는 곳에서 가장 가까운 장면(콘솔 「학생 화면」)
  npcDistance?(npcId: string): number | null;      // 아이 → NPC 거리(m), 수업 옆 패널의 「29 m」
  followPeer?(role: string | null): void;          // 선생님 3D 「같이 걷기」: 그 역할의 가장 가까운 사람을 따라 걸음(null = 그만)
}
// WorldMapInfo = { size_m; sectors: {id,nameKo,kind:'town'|'biome'|'ruin'|'plot'|…,explored,rect:[x0,z0,x1,z1]}[];
//                  scenes: {id,nameKo,x,z}[]; player: {x,z,yaw} }
// 연결 끊김 신호: 어느 도메인이든 fetch 가 네트워크 단계에서 실패하면 `reportServerUnreachable()`(apps/client/src/frame/connection.ts)
// 를 부릅니다. 띠는 /v1/health 가 답할 때 내려갑니다(평소에는 확인 요청 없음).
// HUD 메서드(월드 내부, world/hud.ts): tickStatus(hour, y) 장소·밴드·날씨·시계, setCamMode('first'|'third'|'mirror') 1인칭 조준점,
// setItem(slot, key|null) 서버 가방을 핫바에 조용히(토스트 없이) 놓기.
// 플레이어 메뉴(프레임, apps/client/src/frame/): HUD '메뉴' 버튼·I(소지품)·M(지도)·K(도감)로 열고 Esc 로 닫는 6탭
// 소지품 G03 · 거울 G04 · 지도 G06 · 도감 G10 · 수리소 G11 · 설정 G14. 열려 있는 동안 world.setPaused(true).
// 대화창(.lcw-dlg)이 열리거나 HUD 가 .dlg 표시·숨김(타이틀 화면)이면 메뉴는 비켜 섭니다. 서버 경로는 frame/api.ts 한 곳:
// GET /v1/items · POST /v1/items/equip · POST /v1/items/use · GET /v1/collection · GET /v1/review/repair ·
// POST /v1/review/repair/pick · GET/PUT /v1/settings. 손님(연결 안 된 기기)은 서버를 부르지 않습니다.
// G01 게이지(frame/gauges.ts · useGauges.ts): 배고픔 20분·목마름 14분에 100→0, 새 기기 45%, 20% 이하 느려짐, 0% 달리기 불가.
// 수업·대화창·메뉴·숨은 탭에서는 시계가 멈춥니다. 음식·음료는 손에 든 칸을 한 번 더 고르면 채워지고(물건마다 10분에 한 번),
// 물건은 가방에 남습니다(배운 말이 사라지지 않게). 사용은 POST /v1/items/use 로 서버에 남고, 값은 기기 'lcw.gauges' 에 둡니다.
// HUD 글자 크기: 설정 글자 크기(--lcw-fs)를 따르되 HUD 는 125%(폰·낮은 가로 화면 115%)까지만 커지고, 메뉴·대화창은 전부 따릅니다.
// 틀 문구(HUD 틀·메뉴·지도·설정·도감, frame/strings.ts)는 배울 언어로 보입니다(world/lang.ts learnLang, 지금은 영어). 한국어 도움(helpKoOn)을
// 켜면 메뉴 낱말은 'English · 한국어', HUD 띠·알림은 한국어를 둘째 줄에 둡니다. 장소 이름에 한국어 조사가 붙는 문장은 만들지 않습니다(nameBi).
// 도감 항목·성취는 서버가 name_ko 만 주므로 frame/menu/collection-names.ts 가 id 로 영어 이름을 찾고, 모르는 id 는 name_ko 를 그대로 씁니다.
// 아이 화면 배치(틀 도메인, docs/08 §8.6): HUD 가 잰 값을 :root 에 둡니다 — --lcw-hud-stack(아래 왼쪽 묶음이 바닥에서 올라온 높이),
// --lcw-hud-top-b(맨 위 묶음이 끝나는 y, 목표 카드가 보이면 그 아래), --lcw-hud-talk-w(폰에서 말 걸기 버튼이 그 줄 오른쪽에서 차지하는 폭).
// 다른 층(대화의 걷기 버튼·토스트 등)은 고정 px 대신 이 값으로 놓고, HUD 부품으로 셀 것은 [data-hud-part] 를 붙입니다. 3D 안에 그리는
// 글자(선생님 이름표)는 HUD 부품 뒤에 오면 흐려지고(HTML 이름표도 같음), 위치는 screenLabels?() 로 읽습니다. tools/frame-layout.mjs 가
// 모든 부품 쌍의 겹침·화면 밖 잘림·글자 잘림과 3D 글자 vs 부품을 실화면에서 봅니다(frame-shots·frame-menu-shots 가 단계마다 부름).
// 오른쪽 위 열: --lcw-hud-col-b(별·시점 버튼·위쪽 미니맵이 끝나는 y), --lcw-hud-right-b(그 아래 틀 부품까지 끝나는 y, 복습 도크가 그 아래).
// 틀이 그 열에 세우는 부품(1PC 선생님 버튼, lesson/TeacherPanel.tsx)은 data-hud-col="right" 를 붙이고 top 을 --lcw-hud-col-b 아래로 두며,
// 나타나고 사라질 때 window 에 HUD_PART_EVENT(world/cover.ts) 를 보냅니다 — HUD 가 열을 다시 재고 목표 카드·도크가 비켜 갑니다.
// tools/frame-onepc.mjs 가 1PC 수업 화면(선생님 버튼 있음)을 터치·마우스 × 390·1280·1440 에서 같은 검사로 봅니다.
export function createWorld(opts: { canvas: HTMLCanvasElement; tier: 'low' | 'mid' | 'high'; startScene?: SceneId; hudRoot?: HTMLElement }): Promise<WorldHandle>;
export function canRunWorld(): boolean;             // WebGL2 가 없으면 false → /join 단어 카드
```

NPC id·ctx (대화 뱅크가 `npc.ctx`로 찾는 값):

| id | 이름 | ctx | 나오는 장면 |
|---|---|---|---|
| `guide` | 안내인 루나 선생님 (Luna) | `guide` | plaza · build_plot · open_hill (장면을 따라 옮겨 다님) |
| `cafe_owner` | 카페 주인 해나 (Hannah) | `cafe` | honey_cafe |
| `shop_owner` | 상점 주인 토비 (Toby) | `trade_shop` | trade_shop |
| `errand_neighbor` | 이웃 미아 (Mia, 아이) | `errand` | honey_cafe (카페 문 앞) |

이름·한국어 표시명·목소리는 target_lang 별 배역 팩 `packages/content/src/npc-cast.ts`(`npcCast(lang)`, `npcPersona(id, lang)`) 한 곳에서 옵니다. 월드 이름표·대화창 머리·목표 문구(`{giver}`/`{cafe}`)·복습 대화가 모두 이 팩을 읽고, 새 언어는 그 언어 원어민 이름과 목소리를 담은 팩을 더합니다(id 는 언어와 무관). 팩의 `voice`(NPC별)·`modelVoice`(아이가 따라 말할 모범 문장)는 신경망 목소리(docs/04 4.8, `/v1/tts`)가 씁니다 — 영어 팩(aura-2)은 루나 athena · 해나 hera · 토비 apollo · 미아 delia, 모범 문장은 로컬 Kokoro `af_sarah`(대역 aura-2 luna, docs/04 4.8).

월드 도메인은 첫 PR에서 이 인터페이스를 (내용이 단순하더라도) 먼저 머지해 다른 도메인이 붙을 수 있게 합니다.

## 3. 대화 → 다른 도메인 (`apps/client/src/dialog/DialogPanel.tsx`)

- 소리(WP-110, `12` 12장): 페이지의 AudioContext는 `apps/client/src/audio/runtime.ts`의 `getAudioRuntime()` 하나입니다. 새 소리는 자기 컨텍스트를 만들지 말고 `rt.unlock()`(탭 안에서)로 컨텍스트를 얻어 `rt.bus('sfx'|'ui'|'amb'|'bgm'|'voice_npc'|'voice_lesson')`에 연결하고, 시작 전에 `rt.admit(id, bus, durMs)`로 상한·마이크 중 침묵·폭발 묶기를 확인합니다. 덕킹은 `rt.duck(reason, on)`(수업 상시 `lesson_active`, 수업 음성 감지 `lesson_vad`, 말풍선 입력 `skill_or_bubble`). 마이크를 여는 곳은 `micCue()`(`dialog/sound.ts`)가 true 로 끝난 뒤 녹음을 시작합니다.

```ts
export interface DialogOffer { stars: 1 | 2 | 3; text: string; hintTags: string[] }
export interface DialogResult { pass: boolean; stars: number; feedbackKo: string; coinsTotal?: number }
export interface DialogPanelProps {
  npc: NpcRef;
  level: Level;
  mode: 'free' | 'guided' | 'read' | 'recall';
  offers: DialogOffer[];                  // 비면 뱅크에서 npc.ctx로 찾음
  hint: 'full' | 'keyword' | 'initial' | 'picture' | 'none';
  submit: (u: UtteranceSubmit) => Promise<DialogResult>; // 수업이면 /v1/lesson/utterance, 혼자면 /v1/converse/*
  onDone: (r: DialogResult) => void;
  onClose: () => void;
  onResult?: (r: DialogResult) => void;   // 결과가 뜨는 순간마다(통과·실패) — 별·코인·아이템을 '좋아요' 전에 반영
}
```

`UtteranceSubmit`은 `/v1/lesson/utterance` 본문(`18` 2장)과 같은 모양입니다. 채점·코인은 언제나 서버 값입니다.

구현(2026-11-16, 대화 도메인):

- 타입은 `apps/client/src/dialog/types.ts`. `DialogResult`의 선택 필드:
  - `missed?: string[]`: 서버가 못 들은 단어(밑줄 표시용).
  - `itemKey?: string`: 서버가 실제로 주고 월드 `items` 표에 적은 아이템. 월드는 **있을 때만** 이것을 `giveItem` 합니다. 없으면(코인 부족·실패·가격 0 문장) 아무것도 주지 않습니다 — 장면 기본값으로 대신 주지 않습니다(AGENTS 4.7).
  - `askedKey?: string`: 가격 0 문장(물물교환·길 묻기)에서 아이가 말한 대상. 교환 상점이면 바꿀 물건(교환 자체는 `/v1/worlds/:id/trades` 정산), 안내인이면 가리킬 장소.
  - `matchedText?: string`: 자유 대화에서 서버가 맞춰 채점한 뱅크 문장.
- `UtteranceSubmit`의 선택 필드 `echo?`·`attempt?`·`dialogId?`는 혼자 경로용 메타입니다. 수업 submit은 이 셋을 빼고 보냅니다(수업 본문은 strict).
- 한 번 연 대화창 = 한 번의 구매(`dialogId`): "별 하나 더"로 다시 말하면 가격이 최고 별 기준으로 내려가 차액을 돌려받고, 응답을 못 받아 다시 보내도 두 번 빠지지 않습니다. 통과한 뒤 "별 하나 더"에 실패하거나 창을 닫아도(✕·Esc) `onDone`에 그 창의 최고 결과가 갑니다. `onClose`는 아무것도 사지 않았을 때만 불립니다.
- 서버만 정하는 것: ECHO(같은 창에서 서버가 실패 2번을 기록한 뒤에만 낮은 통과선), 별 등급(아이 레벨의 뱅크 문장만 — 그 NPC에 그 레벨 문장이 있으면 다른 레벨 문장은 인정 안 함), 학생 경로에서 뱅크에 없는 문장은 별 0. 음성인지(`stt_source`)·받아쓴 글은 브라우저 STT 구조상 클라가 보내므로, 서버 Whisper(`/v1/converse/stt`)가 붙으면 그 결과로 바꿉니다.
- `DialogPanelProps`에 선택 필드 `npcLine?`(NPC 첫 질문, 없으면 맥락별 기본 대사), `fontScale?`(1~1.5), `speech?`(시험·미리보기용 음성 엔진).
- 자유 회화(R3227, `04` 4.14): `DialogPanelProps.talk?: TalkSession`(`dialog/types.ts`)이 있으면 창이 "마음껏 말해요"로 열리고 화면의 문장은 아이디어가 됩니다(`DialogOffer.idea`는 뱅크 문장이 아닌 "이렇게 말해 볼까요?" 문장). `TalkSession.classify(transcript, offers, hint)` → `read | order | chat`, `reply(turn)` → `TalkReply`(`POST /v1/converse/reply`: 아이 토큰만, 본문 `{dialog_id, npc_ctx(guide|cafe|trade_shop|errand|ranger), transcript, stt_source, confidence, dur_ms, latency_ms, history ≤8}`, 응답 `{line, ideas[], source 'ai'|'bank', topic, stars, pass, coins_earned?, coins_total?, turn, turns_left, blocked?, audio_upload?}`; 누가·어느 월드·몇 레벨인지는 토큰에서 서버가 정합니다). `App.tsx` 는 수업 밖 마을 NPC 창마다 `createTalkSession`(`DialogPanel.tsx` 가 내보냄)으로 만든 세션을 `DialogConfig.talk` 로 넘깁니다. 수업 중에는 없습니다(수업 자유 발화는 기존 경로). 자유 회화 턴의 별·코인은 월드 결과 재생기(`onResult`)가 그대로 칩에 반영하고 아이템은 주지 않습니다.
- 음성 클립(보호자 다시 듣기, `apps/edge/src/voice.ts`, 2026-11-16): `DialogPanelProps.recordClip?`가 true면(앱이 정함: 수업 중이면 `/v1/join`의 `voice_store`를 담은 `sessionStorage` `lcw.studentVoice`, 아니면 `GET /v1/device/me`의 `voice_store`, 게스트는 항상 false) 마이크가 켜진 동안만 `@lcw/audio` `createMediaClipRecorder`(Opus 24kbps WebM, Safari는 MP4, 최대 12.5초)로 그 말 한 번을 메모리에 녹음합니다. 들린 말이 없으면 버립니다. 클립은 채점 요청 본문에 실리지 않고, 서버가 `/v1/converse/score`·`/v1/lesson/utterance` 응답에 `audio_upload {token(48자 16진수), max_bytes, expires_at}`을 줄 때만 `POST /v1/voice/upload/<token>`으로 한 번 올립니다(본문 = 오디오 그대로, 10분·한 번만, 256KB 이하, WebM/Ogg/MP4 매직 바이트만, 그 사이 동의가 꺼졌으면 403). `audio_upload`는 말소리 입력(`browser`·`device`·`workers_ai`)이고 보호자가 `voice_store`를 켰고 R2가 붙어 있을 때만 옵니다. 채점 요청의 `audio_key`는 받아도 저장하지 않습니다. 녹음이 인식을 방해하지 않게: 인식이 먼저 마이크를 잡고, 녹음기가 함께 있는 동안 인식이 `denied`로 끝나면 그 기기는 `localStorage` `lcw.clip.off`로 녹음을 영구히 끕니다. `/join` 단어 카드 화면도 같은 녹음기·같은 업로드를 씁니다.
- `DialogPanel.tsx`는 `DialogPanel`과 함께 `createSoloSubmit(npc)`(학생 토큰으로 `/v1/converse/score`), `createLessonSubmit({token})`을 내보냅니다. 혼자 경로에서 서버는 토큰에서 학생·집 월드(`home-<player>`, 처음에 시작 코인 1회)·레벨을 정하고, 별·가격·아이템을 문장 뱅크에서 정합니다(요청의 `price`·`item_id`는 무시).
- 입력 사다리: 브라우저 음성 인식(en-US) → 안 되면(카카오톡 등 인앱 브라우저, 미지원, 권한 거부, 2회 연속 못 들음) 단어 카드 조합판 → 글자 입력. 카드·글자 입력은 별 2개까지(`04` 4.1). 기기 내·서버 Whisper는 같은 `SpeechEngine` 인터페이스로 붙습니다.
  - 서버 Whisper(`dialog/server-stt.ts`, `createDialogSpeechEngine`이 기본값): 브라우저 인식이 없고 아이 토큰(수업 학생 토큰 또는 기기 토큰)이 있으면 한 턴을 MediaRecorder Opus 16kbps로 녹음해 `POST /v1/converse/stt`(본문 = 오디오, `x-lcw-audio-ms`)에 한 번 보냅니다. 실시간 자막이 없으므로 마이크 음량(RMS 0.02 이상)이 "말하는 중" 신호이고(`interimIsText: false`, 점만 보임), 멈춘 뒤 9초까지 결과를 기다립니다. 소리가 없었으면 올리지 않습니다(한도도 안 씀).
  - 서버(`apps/edge/src/stt.ts`): 아이 토큰만, 좌석 멈춤이면 403, 15초·160KB 넘으면 413. 한도 계기(`canUseServerStt`: 강등 사다리 + 좌석 하루 40분)가 거절하면 429 → 클라이언트는 `unsupported`로 받아 단어 카드로. 길이(주장값과 16kbps 크기 추정 중 큰 값)로 뉴런을 먼저 차감한 뒤 Workers AI `@cf/openai/whisper-large-v3-turbo`(`language:'en'`)를 부릅니다. 모델에는 오디오와 언어만 가고 누가 말했는지는 가지 않으며, 오디오는 저장·기록하지 않습니다(AGENTS 4장 5·6·8). 채점은 그대로 `/v1/converse/score`(`stt_source:'workers_ai'`).
- NPC 맥락: 카페 주인 `cafe`, 물물교환 상점 주인 `trade_shop`(상점 거래 뱅크, 가격 0), 광장 안내인 `guide`(길 묻기 뱅크 — 카페·교환 상점, 가격 0).
- 기억 카드·복습(WP-310·406, `03` D8, `09` P4, 2026-11-16):
  - 혼자 경로에서 2성 이상으로 통과하고 무언가를 얻은 문장(산 아이템, 가격 0 문장이면 말한 대상)은 `memory_cards` 한 줄이 됩니다(`mc-<dialog_id>`, 한 창에 하나 — "별 하나 더"는 같은 카드를 더 좋은 문장으로 바꿈). 첫 복습은 20분 뒤이고 응답의 `memory_card.next_review_at`이 그 시각입니다. 코인이 모자라 아무것도 못 샀으면 카드도 없습니다. 산 아이템 행(`items.card_id`)에 카드가 붙습니다.
  - `GET /v1/review/due`(학생·기기 토큰): `{signs, next_due_at, cards_total, mastered}`. `signs`는 서버가 고른 최대 3건(`selectReviewSigns`: 가방에 들었거나 최근(7일, 카드 간격 + 1일까지 늘어남) 쓴 장비 우선 `10 + 밀린 일수` 순, 상자에 두고 쓰지 않은 장비는 제외 — 그건 수리소)이고 각 항목은 `card_id·item_key·item_name_ko·emoji·ctx·text·hint_tags·hint·listen·box·stars·label_ko`입니다. 힌트는 칸(box)이 정합니다: 20분·1일 전체 문장(1일부터 음성 없음 `listen=false`), 3일 키워드, 7일 첫 글자, 16일 그림, 35일 없음.
  - `POST /v1/review/attempt` `{card_id, transcript, stt_source, confidence, dur_ms, latency_ms}`: 서버가 그 카드 자기 문장과 그 칸의 통과선(`TUNING.memory.reviewPassThreshold` 0.70/0.70/0.70/0.65/0.60/0.60)으로 채점하고 칸을 옮깁니다(실패는 한 칸만 후퇴). 16일 칸은 같은 물건의 다른 뱅크 문장도 인정(`matched_text`). 아직 때가 안 된 카드·남의 카드·마스터한 카드는 409/404. 35일을 통과하면 마스터 도안이 되고 보너스 코인이 **장부**(`ledger`, reason `memory_master`)에 한 번만 들어갑니다. 복습 발화는 `utterances`에 남고(3일 칸부터 `recall`), 통과하면 그 장비의 사용 시각과 수업 유래 표현의 혼자 재사용(`expressions.reuse_solo`)이 갱신됩니다.
  - 화면: `apps/client/src/dialog/ReviewDock.tsx`의 `ReviewDock({world, player, hidden})` — 오른쪽 위(별·코인 칩 아래, top 112px) 번개 표시 카드 최대 3장, 새 징후가 뜨면 `mem.warn`, 누르면 그 카드 문장 한 개로 대화창(`mode` read/recall, 칸의 `hint`, `listen`)을 열고 통과하면 `mem.fix` + `celebrate`. 다음 복습 시각에 맞춰 다시 묻습니다(같은 세션의 20분 복습). 게스트는 카드가 없어 비어 있습니다.
  - 수업 발화로 생기는 카드는 같은 입구 `createMemoryCard(db, {origin: 'lesson', itemId: 'lesson-<utt>|<대상>'})`(`apps/edge/src/review.ts`)를 씁니다. 수업 리포트의 35일 유지율은 이 카드들로 계산합니다.

- 아이 화면 틀 서버 경로(G03 소지품·보관함, G04 거울 뷰, G10 도감, G11 수리소, 설정 — `apps/edge/src/review.ts`·`collection.ts`·`settings.ts`, 2026-11-16):
  - 인증: 모두 수업 학생 토큰·연결된 기기 토큰(운영자 토큰이면 `player_id`·`world_id`를 요청에서 읽음). 누가·어느 월드인지는 토큰과 서버가 정하고 본문의 `player_id`는 덮어씁니다. 토큰이 없으면 401 `{error:'operator_only'}`. 좌석이 멈춘 기기 토큰의 **놀이 쓰기**(`/v1/items/equip`·`/v1/items/use`·`/v1/review/repair/pick`)는 403 `{error:'seat_inactive', seat:{state}}`, 읽기(GET)와 설정 저장(`PUT /v1/settings`, 놀이가 아님)은 막지 않습니다.
  - `GET /v1/items` → `{bag_slots: 5, coins_total: number, items: [{item_id, item_key, item_name_ko, emoji, location: 'bag'|'chest'|'socket', socket: SocketName|null, durability, card: {box, due, mastered}|null, wearable, broken, repair_prices}]}`(내구도·수리 필드는 10.1장). 건넨 것(`given`)은 빠집니다. `coins_total`은 장부 잔액(서버 계산)이라 HUD 시작 값으로 씁니다. `bag_slots`는 `sim-core` `SLOT_COUNT`(`03` D13 들고 다니는 5칸). 지금은 소켓에 끼우는 경로가 없어 `socket`은 항상 `null`입니다(소켓 장착 경로가 생기면 `location:'socket'`과 소켓 이름).
  - 새로 산 물건은 가방에 빈칸이 있으면 가방, 없으면 집 상자(`chest`, 무제한)로 들어갑니다. 같은 구매를 별을 더 받으려 다시 말하면 아이가 둔 자리에 그대로 둡니다. `POST /v1/converse/score` 응답의 `granted.location`(`'bag'|'chest'`)이 들어간 자리를 알려 줍니다(상자면 대화 화면이 "집 상자에 넣었어요").
  - `POST /v1/items/equip` `{item_id, to: 'bag'|'chest'}` → 200 `{ok: true, item_id, location}`. 가방이 차 있으면(이미 가방에 있는 물건은 제외) 409 `{error:'bag_full', bag_slots: 5}`, 내 것이 아니거나 없거나 건넨 것이면 404 `{error:'item_not_found'}`, `to`가 그 밖이면 400. 가방으로 옮기기는 그 물건의 "사용"입니다.
  - `POST /v1/items/use` `{item_key}` → 200 `{ok: true, uses: n}`. 아이가 가방에 들고 있는 그 종류 물건이 있을 때만 그 물건에 묶인 마스터 전 카드 `n`장이 "지금 사용"으로 기록됩니다(상자에만 있거나 없는 물건은 `uses: 0`). 손에 들었을 때 부르면 됩니다.
  - `GET /v1/review/repair` → `{items: [{item_id, item_key, item_name_ko, emoji, due: boolean}]}`: 상자에 둔 물건 중 마스터 전 카드가 있는 것. `due`면 지금 고칠(복습할) 수 있습니다.
  - `POST /v1/review/repair/pick` `{item_id}` → 200 `{ok: true, sign: ReviewSign}`(`GET /v1/review/due`의 `signs[]` 항목과 같은 모양). 그 `sign.card_id`로 기존 `POST /v1/review/attempt`를 보내 채점합니다. 때가 안 됐으면 409 `{error:'not_due'}`, 이미 마스터면 409 `{error:'already_mastered'}`, 내 물건이 아니거나 카드가 없으면 404 `{error:'item_not_found'}`.
  - `GET /v1/collection` → `{achievements: [{id, name_ko, done, progress, goal}], books: [{id: 'blocks'|'minerals'|'enemies'|'food'|'outfits'|'expressions', total, found, entries: [{key, name_ko, emoji?, found}]}]}`(`03` D12 6권, 순서 고정). 전체 목록은 `packages/content` `COLLECTION_BOOKS`: 블록 40종(건축 블록), 광물 7종(`03` D2 표), 적 8종(`03` D9 표), 음식 = 카페 메뉴 13종, 의상 = 지금 상점이 파는 입는 것(헬멧·부츠·가방·비옷), 표현 = 구절 은행의 (장소, 대상)마다 한 줄(`key` `<ctx>:<item>`, `name_ko`는 그 표현의 첫 1성 영어 문장). 찾음은 서버 기록에서만: 산·건넨 물건(`items`), 기억 카드, 별을 받은 문장(`utterances` → 구절 은행), 내 부지에 선 블록 종류(`plot_cells`). 적은 전투 경로가 없어 아직 늘 `found: false`. `achievements`는 `packages/content` `ACHIEVEMENT_REGISTRY`(`03` D13 성취·D12 마스터 도안)를 서버 기록으로만 셉니다: `first_order`(첫 주문, 장부 `purchase:*`), `food_orders_20`(카페 음식 20번 주문), `blocks_100`·`blocks_1000`·`blocks_10000`(내 부지에 성공한 `place` 수, `plot_journal`), `mastered_1`·`mastered_10`(마스터한 기억 카드). `progress`는 `goal`에서 멈춥니다. 방 수·입주 주민 수·가장 높은 건물은 서버 기록이 아직 없어 목록에 없고, 놀이 방식별 30개(`03` D12)는 그 기록이 생기는 대로 같은 목록에 늘립니다.
  - `GET /v1/settings` → `{settings: object, updated_at: number|null}`(없으면 `{settings: {}, updated_at: null}`). `PUT /v1/settings` `{settings}` → 200 `{ok: true, updated_at}`. 평평한 객체, 키 40개 이하(`/^[a-z][a-zA-Z0-9_.]{0,39}$/`), 값은 유한한 number·boolean·32자 이하 string, 직렬화 4KB 이하. 어기면 400 `{error:'invalid_settings', reason}`. 서버는 해석하지 않고 아이당 한 줄(`player_settings`)로 저장하며, 다른 기기·수업 토큰에서 같은 값을 읽습니다.

- 소리 내어 읽기 가구 할인(`03` D13, WP-405, 2026-11-16):
  - 월드의 건축 화면이 방 판정을 내면 `WorldHandle.onRoomCheck?(cb)`로 `{missing: ('light'|'rest'|'flat')[], sentence}`를 알립니다(문장은 `sim-core`의 `ROOM_MISSING_SENTENCES` 한 표). 앱은 그 아래(화면 아래 가운데, 단축 칸 위)에 `apps/client/src/dialog/ReadAloudPrompt.tsx`의 `ReadAloudPrompt({kind, sentence, player})`를 붙입니다 — 영어 문장(22px 이상) + [소리 내어 읽기].
  - `POST /v1/furniture/read-aloud` `{kind, transcript, stt_source, confidence, dur_ms}`(학생·기기 토큰): 서버가 그 종류의 문장과 맞춰 채점(목소리만 — 글자·카드 입력은 할인 없음)하고 `claimReadAloudDiscount`로 **가구 종류당 한국 시간 하루 1회, 플레이어마다** 10%를 줍니다. 같은 날 다시 읽으면 `already_claimed`. `GET /v1/furniture/discounts`는 오늘 받은 할인과 사용 여부.
  - 할인은 다음 그 종류 가구 구매에서 서버가 씁니다: 교환 상점(`trade_shop`, 토비)이 가구 9종(`FURNITURE_SHOP_GOODS`, 조명·쉴 곳·탁자, 코인 가격 = 별 가격)을 팔고, `/v1/converse/score`가 오늘 할인을 그 구매(`dialog_id`)에 묶어 가격을 깎습니다(`read_aloud_discount_pct`). 같은 창의 "별 하나 더"도 할인 유지, 같은 날 두 번째 구매는 정가. 교환 상점의 기본 제안은 그대로 물물교환 문장입니다(첫 수업 장면 그대로).
  - 혼자 놀이에서 방에 그 종류가 없다고 나왔거나(방 판정) 아이가 그 문장을 읽었으면, 앱이 토비 대화창에 그 종류 가구 문장(`furnitureOffersFor(kind, level)`, `ReadAloudPrompt.tsx`가 함께 내보냄)을 `cfg.offers`로 넘깁니다. 그 밖에는 물물교환 문장 그대로입니다.
- 월드 시세 지수(`09` P7, WP-405, 2026-11-16): 서버 가격 = 별 가격 × 그 월드 시세 지수(반올림, 최소 1) × 읽기 할인. 지수는 주간 크론(`0 6 * * 1`)이 `apps/edge/src/economy.ts`의 `runWeeklyPriceIndexes`로 **그 월드 원장의 지난 7일 수입·지출만** 보고 주당 ±5%, 0.8~1.25 안에서 움직입니다(시작 지갑·"별 하나 더" 차액 환불은 수입이 아님). 같은 주 재실행은 건너뛰고(`price_index_history` 주 키), 한계에 닿은 월드는 크론 기록(`ops_runs`)의 `price_index.at_limit`에 남습니다. 클라이언트는 가격을 계산하지 않고 `/v1/converse/score`의 `coins_delta`만 씁니다.

## 4. 수업 → 다른 도메인 (`apps/client/src/lesson/`)

- `/world/?code=123456`(옛 `/game/?code=` 도 리다이렉트로 같은 곳) 또는 첫 화면의 코드 입력 → `POST /v1/join` → 학생 토큰은 `sessionStorage`. 응답의 `voice_store`(보호자의 음성 저장 동의)는 `lcw.studentVoice='1'`로 같이 두고, 대화창 `recordClip`이 이것을 봅니다(3장).
- `GET /v1/lesson/state`를 1.2초마다(`LESSON_POLL_MS`, 직전 조회를 **시작한 때**부터 셈 — 느린 응답이 간격을 늘리지 않음. 선생님 콘솔·계획한 분이 넘긴 단계도 아이 화면에 2초 안에 뜸, 11-19 실측 3–5초였음. 실패하면 3초부터 두 배씩 15초까지 기다림): `stage_id`가 바뀌면 그 장면 NPC 를 `placeSceneNpc` 로 제자리에 두고 아이는 옮기지 않습니다(R325, docs/18 §11 — 길 찾기가 가리킴), `targets`는 대화창 `offers`, 빙의·선생님 대사(`npc_lines`, 선생님은 `npc_id:'teacher'`)는 `npcSay`, 선생님이 준 물건(`gifts`)은 id 마다 한 번 `giveItem`.

| stage_id | 장면 | NPC | 힌트 |
|---|---|---|---|
| warmup_anchor | plaza | 선생님 아바타(빙의 가능한 안내인) | full |
| cafe_order | honey_cafe | 카페 주인 | full |
| trade_roleplay | trade_shop | 상점 주인(교사 빙의) | keyword |
| open_question | open_hill | 안내인 | none(자유 발화) |
| recall_today | honey_cafe | 카페 주인 | initial |
| wrap_up | plaza | 안내인 | full |

저사양 기기(`classifyDeviceTier` = low)나 WebGL이 없으면 `/join` 단어 카드 화면으로 보냅니다.

## 5. 앱 껍데기 슬롯 (`apps/client/src/App.tsx`, 월드 소유)

`App.tsx`는 월드를 만들고 다른 도메인의 화면을 **있으면** 붙입니다(`import.meta.glob`이라 파일이 없어도 빌드가 깨지지 않음).

- 대화: `apps/client/src/dialog/DialogPanel.tsx`의 이름 있는 내보내기 `DialogPanel`(3장 props)과, 수업이 아닐 때 쓸 `createSoloSubmit(npc: NpcRef)`.
  - NPC에게 말을 걸면(`onNpcInteract`) 수업 중이 아닐 때 앱이 `DialogPanel`을 엽니다. 열리면 `setPaused(true)`, 닫히면 `setPaused(false)`.
  - `onResult(r)`(결과 화면이 뜨는 순간)와 `onDone(r)`(창을 끝낼 때 최고 결과): 앱(`createResultPlayer`)이 결과를 월드에 틉니다. 별 연출·별 칩·코인·아이템은 결과가 뜨는 순간 반영되고(외부인 캡처 2026-11-16: '좋아요'를 눌러야 올라가던 것), `onDone`으로 같은 결과가 다시 와도 두 번 반영하지 않습니다. `DialogPanel`은 `celebrate`·`giveItem`을 직접 부르지 않습니다.
    - 열려 있는 동안 앱이 대화창(`.lcw-dlg`) 높이를 재어 `setViewInset?(px)`로 넘기고 닫히면 0 — 폰에서 화면의 70%를 덮는 창 위 띠에 NPC 얼굴이 보이게 합니다.
    - 아이템은 `r.itemKey`가 **있을 때만** 손에 줍니다. 장면 기본값은 없습니다. 수업이든 혼자든 같고, `practice`(게스트 연습)면 주지 않습니다. 한 창에서 한 번만 줍니다.
    - 별은 그 창에서 보여 준 것보다 높을 때만 축하하고, 별 칩에는 늘어난 만큼만 더합니다(1★ 뒤 재도전 2★ → `celebrate(2, {add: 1})`). 실패의 '다시 해 봐요'(0)는 아직 통과 전일 때만 보여 줍니다. ✕·Esc 로 닫을 때 최고 결과로 `onDone`이 다시 와도 두 번 축하하지 않습니다.
    - `r.coinsTotal`(서버 장부 잔액)이 오면 `setCoins?(n)`으로 HUD 의 별 옆 코인 칩에 보여 줍니다. 장부는 서버 하나이고, 수업 도메인이 맞춘 잔액을 `world.setCoins?.(n)`으로 직접 넣어도 됩니다.
    - 혼자 대화: 안내인(`ctx:'guide'`)이 통과한 답의 `askedKey`가 장소(`'cafe'|'trade_shop'`, 장면 id 도 됨)면 창을 닫은 뒤 그 장면으로 걸어갑니다(`goToScene`). 수업 중에는 수업이 장면을 정하므로 걷지 않습니다.
- 복습: `apps/client/src/dialog/ReviewDock.tsx`의 `ReviewDock`(게스트가 아닐 때, 수업 중이거나 혼자 대화창이 열려 있으면 `hidden`). 자리는 오른쪽 위 별·코인 칩 아래: 터치(`pointer: coarse`)면 시점 버튼(약 60~116px) 아래 `top:128px`, 아니면 `top:60px`.
- 첫 방문 안내·1분 심부름(WP-111, docs/03 D1, docs/08 G15): `apps/client/src/dialog/FirstVisitGuide.tsx`의 `FirstVisitGuide`와 `errandDialogFor`. 연결된 아이(`kind:'child'`)일 때만 붙고, 수업 중이거나 혼자 대화창이 열려 있으면 `hidden`.
  - 처음 한 번(`localStorage['lcw.firstVisitSeen']`) 헤드폰·보호자와 볼륨 안내와 "Hello!" 마이크 점검 카드(건너뛰기 가능). 위쪽 목표 한 줄은 `setGoal`, 왼쪽 아래 "미아에게 가기 / 카페로 걸어가기" 버튼은 `walkToNpc?('errand_neighbor')`(없으면 `goToScene('honey_cafe')`) / `goToScene('honey_cafe')`. 끝나면 +50 알림.
  - 앱은 혼자 대화창을 **열 때** `errandDialogFor(npc, errand, level)`로 창의 모양을 정하고 창이 닫힐 때까지 바꾸지 않습니다: 미아(`ctx:'errand'`)는 `offered`에서 수락, `accepted`에서 기다림 대사와 수락 문장(상태는 안 바뀜), `carrying`에서 건네기 문장, 카페는 `accepted`에서 시원한 물 문장. 루나는 늘 안내인 대화. `done`이 오면 앱이 `takeItem?(item_key)`로 손·슬롯의 물을 뺍니다. 첫 줄은 `cfg.npcLine`.
  - 점수 응답의 `errand: {state, reward_coins?}`(`DialogResult.errand`)로 앱이 상태를 바꾸고, 안내가 `GET /v1/errand`로 다시 읽습니다. 상태·보상은 서버만 정합니다.
- 수업: `apps/client/src/lesson/LessonLayer.tsx`의 `LessonLayer`.
  - props: `{ world: WorldHandle; renderDialog: (cfg: DialogConfig) => ReactNode; onLessonActive?: (active: boolean) => void }`.
  - 수업이 시작되면 `onLessonActive(true)` → 앱이 `setLessonBadge(true)`, 혼자 대화 열기를 멈춥니다(대화는 수업이 `renderDialog`로 엶).
  - `canRender3d`: 기기가 3D 를 감당하지 못하면 false 입니다. 해상도가 이미 등급 하한(`tiers.ts` minScale)인데 15초 준비 뒤 10초 연속 12fps 미만이면(`FrameFloorWatch`) false 가 됩니다. 그러면 수업은 같은 세션 그대로 `/join` 단어 카드로 옮깁니다. 낮음 등급이라는 이유만으로는 3D 를 끄지 않습니다. 낮음 등급은 해상도·시야를 줄여 3D 를 유지합니다(swiftshader 휴대폰 크기 55~60fps 실측). WebGL 이 없거나 시작에 실패하면 앱이 처음부터 `/join` 안내 화면을 냅니다.
  - 장면 이동 중에 `setPaused(true)`가 와도(수업 단계 전환과 대화창 열림이 같은 틱) `goToScene`은 위치로 도착을 판정합니다. 도착하지 못했으면 페이드로 목표 장면에 옮기고 가장 가까운 NPC 로 대화 구도를 다시 잡습니다.
- 누가 하나(`world/identity.ts`): ① 주소에 `?code=123456`(6자리)이 있으면 **수업**(`{kind:'lesson', code}`, 기기 확인 요청도 안 함) ② 아니면 `localStorage['lcw.deviceToken']`(보호자 `/link`가 저장)을 `GET /v1/device/me`(Bearer)로 확인해 **연결된 아이**(`{kind:'child', token, nickname, level, voiceStore, offline}`) — 401이면 토큰을 지우고 게스트, 네트워크 오류면 저장된 `lcw.deviceNickname`으로 오프라인 아이 ③ 둘 다 아니면 **게스트**. 저장소 접근이 막혀도 게스트로 시작합니다.
  - 앱은 `LessonLayer`에 `identity`를 넘기고, 혼자 대화에는 `createSoloSubmit(npc, { deviceToken, nickname, level })`(게스트면 둘째 인자 없음)와 `cfg.level`을 넘깁니다. 월드는 `setPlayerName?(nickname)`으로 머리 위 이름표를 달고 안내인이 이름으로 한 번 인사합니다.
- 좌석(6장): `identity.ts`가 `play_allowed`·`seat`를 읽어 연결된 아이에 `playAllowed`·`seat`(`{state, endsAt}`|null)로 둡니다. `play_allowed`가 **명시적으로 false**일 때만 혼자 놀기를 멈춥니다(필드가 없는 옛 서버·`seat:null`은 그대로 놉니다). 마지막 온라인 답은 `lcw.devicePlayBlocked`('1')로 남겨 오프라인 시작에도 지킵니다. 멈추면 월드는 걸어 다니며 둘러보기만 되고, NPC 에게 말을 걸면 대화창 대신 안내 카드(`world/SeatNotice.tsx`: "지금은 혼자 놀기가 쉬는 중이에요 … 보호자에게 말해 주세요", 가격·결제 낱말 없음)가 뜹니다. 왼쪽 위 '둘러보기만' 칩으로 다시 열 수 있습니다. 수업(`?code=`)은 기기 확인 자체를 하지 않으므로 좌석과 상관없이 들어옵니다.
- 첫 화면(3초 예산): `index.html`의 스플래시(토큰 색 큐브)가 첫 페인트에 바로 뜨고 글꼴은 첫 페인트를 막지 않습니다. 월드는 시작 지점 둘레 `FIRST_RING`(2청크) 안만 메시한 뒤(최대 `FIRST_SCREEN_CAP_MS` 2초) 보여 주고, 나머지 시야는 첫 프레임 뒤에 이어서 메시합니다. 단계별 시간은 `getStats().startup`(`town`·`atlas`·`characters`·`mesh`·`firstFrame`, createWorld 기준 ms)입니다.
- 화면 주소: `/world/?scene=<SceneId>`(시작 장면), `?tier=low|mid|high`(사양 강제), `?fps=1`(fps 표시). 디버그·검증용으로 `window.__lcwWorld`에 핸들을 둡니다.
- 검증: `node tools/world-shots.mjs <url> <out> [desktop|tablet|phone|flow]` — 헤드리스 Chrome(swiftshader)으로 장면 5개 × 3 화면 크기 스크린샷, fps, 콘솔 오류, 흐름(목표·말풍선·걷기·멈춤·별·아이템·빙의·눈·키보드·E 키)을 `report.json`에.

## 6. 보호자 → 월드 (기기 토큰 발급 쪽 보장, WP-301)

- `/link`가 저장하는 `lcw.deviceToken`은 64자 소문자 16진수(서버에는 해시만, 365일), `lcw.deviceNickname`은 아이 별명입니다. 보호자가 우리 가족 화면에서 기기를 해제하거나 365일이 지나면 `GET /v1/device/me`가 401 `device_only`를 돌려줍니다(5장의 "401이면 지우고 게스트"). 200 응답은 `{nickname, level, voice_store, play_allowed, seat}`뿐이며 `player_id`는 없습니다. `voice_store`가 false면 음성은 서버가 저장하지 않고 기기도 녹음하지 않습니다(3장 음성 클립).
- 좌석(WP-704, `apps/edge/src/seats.ts`): `seat`는 `{state:'active'|'expiring'|'read_only'|'archived'|'refunded'}` 또는 좌석을 받은 적 없는 아이면 `null`입니다. 날짜(`ends_at`)는 아이 기기에 내려보내지 않습니다(AGENTS 4장 9: 아이 화면에 기한 금지). `play_allowed`가 false(좌석이 보기 전용·보관·환불)면 월드는 혼자 놀기를 멈추고 월드를 보기만 하게 하며, 아이 화면에는 가격·결제·기한을 보이지 않고 "보호자에게 말해 주세요" 정도만 띄웁니다. 서버도 같은 판단으로 막습니다: 기기 토큰으로 오는 혼자 놀기 쓰기(`POST /v1/converse/score`(구매 포함), `POST /v1/review/attempt`, `POST /v1/showroom`)는 403 `{error:'seat_inactive', seat:{state}}`를 돌려주고, 읽기(`GET /v1/review/due`)와 쇼룸 내리기(`DELETE /v1/showroom`)는 보기 전용 30일 동안에도 됩니다. `seat:null`(좌석을 받은 적 없는 아이)은 R326(Dan 11-19 "무료 3분 뒤엔 유료 결제로")부터 **무료 체험 시계**로 놉니다: `GET /v1/device/me`가 `trial: 'running'|'ended'|null`을 주고(분·끝나는 시각은 주지 않음), `running`인 기기만 월드가 보이는 동안 `POST /v1/device/heartbeat`를 `FREE_PLAY_LIMITS.worldTrialBeatMs`(60초)마다 보냅니다(시작 화면·숨은 탭·좌석·수업 중(`lessonOn`)·게스트는 0회). 서버는 지난 박동과의 간격을 75초까지만 더하고 90초 넘게 끊기면 `worldTrialStretchMinMs`(20초)만 더한 새 구간을 엽니다(`seats.ts` `beatTrial`, 행 하나 upsert). 혼자 놀기 쓰기도 같은 박동이라 박동을 끈 기기가 90초 넘게 띄워 써도 쓸 때마다 20초씩 줄어 끝납니다. `worldTrialMinutes`(3분)를 다 쓰면 `play_allowed:false, trial:'ended'`, 쓰기는 403 `{error:'trial_ended'}` → 월드는 둘러보기만 되고 카드(`world/SeatNotice.tsx` `TrialEndedCard`: "체험이 끝났어요"(분·가격 낱말 없음), 단추 '보호자와 이용권 고르기' → `/pricing?from=world#plans`, 가격·결제 낱말 없음). 기기는 `lcw.devicePlayBlocked='trial'`로 기억합니다. 예외(시계 없음, `trial:null`): 좌석(과외 0원 좌석 포함), `players.tutor_student=1`, 선생님과 수업한 적 있는 아이(`lessons`), English Day 연결 학생(`ed_links`, 첫 수업 전에도), 과외 좌석을 받은 적 있는 아이, 시험 플레이어(`smoke-`). 좌석이 생기면 바로 다시 놉니다. 수업(`?code=`, `/v1/join`, `/v1/lesson/*`, 수업 학생 토큰)은 좌석과 상관없이 들어옵니다.

- 수업 실시간 듣기(WP-307, `apps/edge/src/lesson-audio.ts`): 수업 쪽 화면(`/director`)에는 보호자 도메인의 상자 하나(`apps/web/src/LessonAudioBox.tsx`)만 붙습니다. 운영자 경로 `POST /v1/admin/lessons/:id/audio/ice|publish|beat|stop`, 보호자 경로 `POST /v1/family/children/:pid/lesson-window/audio`(201 `{listener_id, sdp, ice_servers, stream_id}`), `PUT …/audio/:listener {sdp}`(recvonly만), `DELETE …/audio/:listener`. 창문 응답 `audio`는 `{direction:'recvonly', available, reason, stream_id, listener}`이고 `GET …/lesson-window?listener=<id>`가 듣는 중 신호입니다. 수업이 끝나면(`lessons.ended_at`) 스트림은 바로 '없음'이 됩니다. 아이 기기(/game, /join)는 이 기능에서 아무것도 바뀌지 않습니다.

## 7. 다른 도메인 → 외부인(공개 사이트) 쓰임

- **`/try` 체험**(`apps/web/src/site/TryWorld.tsx`): 2장 `createWorld`만 씁니다(`startScene: 'plaza'`, `hudRoot`는 사이트 무대). 쓰는 멤버: `goToScene('honey_cafe')`(카페로 가기·인사 때), `onNpcInteract`(`cafe_owner`에게 E·탭이면 도착/인사 넘김), `npcSay('cafe_owner', …)`, `giveItem('honey_tea')`, `celebrate(1|2|3)`, `setGoal`, `setPaused`(걷기 단계만 false), `getScene?`, `getStats?().fps`(시작 화면에서 2.5초 재어 20 미만이면 2D 무대 유지), `dispose`. 이 이름·id 가 바뀌면 같은 PR 에서 `TryWorld.tsx`도 고칩니다. `?world=0|1`로 2D/3D 를 강제합니다.
- **쇼룸 게시**(`apps/edge/src/showroom.ts`, WP-703): 게임(월드 도메인)이 아이 기기 토큰(`/link`, `lcw.deviceToken`)으로 `POST /v1/showroom` `{ snapshot }`을 보냅니다. 운영자는 `{ snapshot, player_id }`로 대신 게시할 수 있습니다.
  - `snapshot = { v: 1, title: string(1–40), blocks: [x(-512..512), y(-512..512), z(-64..512), 색 토큰 이름][] (최대 20,000), avatar: { shirt, pants, hair } }`. 색은 `@lcw/ui` `COLOR_TOKENS` 이름만 받고, 다른 필드가 하나라도 있으면 400 입니다(위치·음성·실명 차단). 블록 종류 → 색 토큰 변환은 게시하는 쪽(월드)이 합니다.
  - 보호자의 `showroom_public` 동의가 있어야 합니다(없으면 403 `consent_required`). 아이마다 링크는 하나이고, 다시 게시하면 같은 링크의 내용만 바뀝니다. 응답은 `{ token, path: '/s/<token>' }`이고, 제목은 닉네임과 같은 개인정보·욕설 필터(422)를 거칩니다. 게시는 시간당 30회까지입니다.
  - 공개 읽기는 `GET /v1/showroom/<token>`(32자 hex, noindex)이고, 동의를 철회하면 바로 404 가 되며 저장본도 지웁니다. 아이 기기는 `DELETE /v1/showroom`으로 자기 링크를 지웁니다.

## 8. 무료 이용 한도 → 월드·보호자 (`apps/edge/src/free-play.ts`, `packages/schemas/src/free-play.ts`)

한도는 `FREE_PLAY_LIMITS`(스키마 패키지) 한 곳에만 있고, 서버가 판정합니다. 화면 문구도 이 값을 읽습니다(숫자를 문구에 직접 쓰지 않음). Dan 2026-11-16: 체험 3분·음성 주문 1회, 게스트 패스 30분·좌석당 한 달 2장.

- **`/try` 체험**(외부인 소유, `apps/web/src/site/trySession.ts`): `POST /v1/try/start {device}` → `TrySession {try_id, started_at, ends_at, server_now, order}`. `device`는 기기에 둔 무작위 값(`localStorage` `lcw.tryDevice`)이고 서버는 해시만 저장합니다. 기기당 KST 하루 1회, 주소당 하루 20회이며, 넘으면 429 `try_used_today`(`retry_at`, `last`). 같은 기기가 진행 중에 다시 부르면 같은 세션을 돌려줍니다. 주문은 `POST /v1/try/order {try_id, aim, text, path, spoke?}` → `{stars, granted, orders_left, ends_at, server_now}`. 서버가 `gradeTryOrder`(`@lcw/content`, 문장 뱅크 대조, AI 호출 없음)로 채점하고, 통과한 한 번만 셉니다(그 뒤 409 `try_order_used`). 끝난 뒤(ends_at + 5초)에는 410 `try_ended`. 서버에 닿지 않으면 화면은 열지 않습니다(실패 시 닫힘).
- **게스트 패스 발급·회수**(보호자 화면 소유, 보호자 세션): `GET /v1/family/seats/:id/guest-passes` → `{passes(기다리는·쓰는 중인 코드는 늘 모두, 여기에 아무도 안 들어간 채 회수한 코드를 뺀 최근 발급 24개를 더해 최신 발급부터; 아무도 안 들어간 채 회수한 코드는 목록에 없음), per_month, minutes, left_this_month, resets_at(다음 자리가 나는 때: 기다리는 코드의 7일이 끝나거나, 이번 달 논 패스가 있으면 다음 달 1일 중 이른 쪽), server_now}`, `POST` 같은 경로로 발급(201) → `{pass, …같은 요약}`. `pass = {id, code(표시용 XXXX-XXXX), link('/pass?code=…'), state, issued_at, redeem_until(발급 + 7일), started_at, ends_at}`. 좌석이 이용 중·곧 끝남일 때만, 한 달(KST) 2장(넘으면 409 `monthly_limit`). 장수는 친구가 처음 들어온 달(KST)로 셉니다: 그달 들어온 패스 + 아직 기다리는 코드(회수 안 됨, 7일 안)가 2를 넘지 않게 발급하므로, 말일에 받은 코드를 1일에 써도 한 달에 실제로 논 패스는 2장을 넘지 않습니다. 아무도 들어가지 않은 코드는 회수하거나 7일이 지나면 장수에서 빠집니다. 발급·조회·회수는 그 좌석 아이의 가족 보호자만 할 수 있습니다(Duo 결제자라도 다른 가족 아이의 좌석이면 404). `POST /v1/family/guest-passes/:id/revoke`: 안 쓴 코드는 장수를 돌려받고, 쓰는 중이면 바로 끝납니다. 보호자가 아이에게 건네는 링크는 `/pass?code=XXXX-XXXX`입니다(입력칸이 채워짐).
- **`/pass` 확인**(외부인 소유): `GET /v1/guest-pass/check?code=` → `GuestPassCheck {state: 'ready'|'active'|'ended'|'expired'|'revoked', minutes, ends_at, redeem_until, server_now}`, 없는 코드는 404 `pass_not_found`. 확인은 시계를 시작하지 않고, 주소당 시간당 30회입니다(넘으면 429). `ready`·`active`면 `/world/?pass=<코드>`로 넘깁니다.
- **월드가 할 일**(월드 소유, `/world/?pass=`): 처음 진입할 때 `POST /v1/guest-pass/redeem {code, device}` → `GuestPassSession {token, world_id('home-<player>'), host_nickname, started_at, ends_at, server_now}`. 시계는 이 첫 진입에 서버가 찍고(30분), 코드는 그 기기에 묶입니다(다른 기기는 409 `pass_in_use`, 같은 기기는 다시 불러도 같은 세션). 410 `pass_ended`·`pass_expired`·`pass_revoked`·`seat_inactive`, 또는 409 `monthly_limit`(그 좌석이 이번 달 이미 2장을 놀았음, `resets_at`)이면 바로 `/guest-end`. 이후 요청에는 헤더 `x-lcw-guest-pass: <token>`을 붙이고, `GET /v1/guest-pass/status`로 남은 시간을 받아 `ends_at - server_now` 기준으로 셉니다. 끝나면 `/guest-end`(`GuestPassEndScreen`)로 갑니다. 다른 서버 경로가 게스트를 받으려면 `guestPassFromRequest()`로 확인합니다.
  - 구현(월드 레인): `apps/client/src/start/guestPass.ts`(redeem·status·끝 시각·헤더 설치, 순수 함수)와 `start/PassLayer.tsx`. `?pass=`가 있으면 시작 화면을 건너뛰고(형식이 틀린 코드는 '찾을 수 없어요' 카드), 확인하는 동안 타이틀 카메라를 돌립니다. 들어가면 "🎟️ 지*의 초대로 놀러 왔어요" 칩이 뜹니다(아이 화면에 시계를 띄우지 않음, AGENTS §4.9·docs/10 §7 — 30분은 보이지 않게 서버 시계로 세고 끝나면 `/guest-end`). 기기 값은 `/try`와 같은 `lcw.tryDevice`(저장소가 없으면 페이지 동안 같은 값). 이 탭의 세션(`sessionStorage` `lcw.guestPass`)이 있으면 다시 불러도 redeem 대신 status 로 이어 가 조회 한도를 쓰지 않습니다. 같은 출처 `/v1/` 요청에는 모두 `x-lcw-guest-pass`가 붙습니다. 30초마다 status 로 끝 시각을 다시 맞춥니다. 410·끝남·세션 없음은 `/guest-end`, 409 `pass_in_use`·404·400·429 는 안내 카드입니다. **친구 땅에서 놉니다**: 패스가 돌아가면 월드가 호스트 아이의 땅(`home-<호스트>`)을 엽니다. `GET /v1/my-world`는 패스에 호스트가 만든 세계(계절·하늘·동물 친구)를 `visitor: true`로 돌려주고(읽기만), 클라는 그 모습으로 바꾼 뒤 `build_plot` 장면으로 걸어 들어갑니다. `GET /v1/plot`·`POST /v1/plot/ops`는 기기 토큰이 없을 때 `x-lcw-guest-pass`를 받아 호스트 땅으로 보냅니다(`platform.ts`, 아이 자기 토큰이 있으면 그쪽이 이김). 짓기 규칙은 서버가 정합니다(`plot.ts` `applyOps` `guestGrant`): 친구는 호스트가 든 블록으로 호스트 월드 어디서나(R326 자유 건축, 마을 보호 칸은 빼고, `03` D13) **놓을 수 있고**, 이 패스로 자기가 놓은 칸만 부술 수 있습니다(패스별 `plot_guest_cells`). 호스트가 지은 칸 부수기·상자·슬롯 바꾸기는 `not_yours`("친구 땅이에요 · 내가 놓은 것만 부술 수 있어요", 화면에서 바로 빨간 표시로도 보임)입니다. 일지는 `guest:<grant>`로 따로 적혀 같은 묶음 재전송도 한 번만 처리됩니다. 패스가 끝나거나 취소되거나 호스트 좌석이 멈추면(`guestPassFromRequest`가 좌석까지 봄) status 는 `ended`, 땅 읽기·쓰기는 410 `pass_ended`, `/v1/my-world`는 401 입니다 → 클라는 짓기를 멈추고("친구 집 놀러 가기가 끝났어요") 410 을 받은 그 자리에서 status 를 다시 물어 약 1초 안에 `/guest-end`로 갑니다(30초 폴링을 기다리지 않음). 친구는 자기 속도 버킷을 따로 써서 호스트의 짓기 속도를 깎지 않고, 친구 칸 표(`plot_guest_cells`)는 홈 월드마다 따로이고(`WORLD_TABLES`), 패스가 끝나면(시간이 다 되거나 들어온 뒤 취소) 매일 03:00 정리(`sweepEndedGuestCells`)가 그 패스의 표시를 지웁니다. 블록은 호스트 것으로 남습니다. 패스가 끝나면 집 모습은 내 것으로 돌아오고, 수업 중이면 친구 땅으로 걸어가지 않습니다. 쇼룸 공개는 땅 주인만(친구 화면에는 없음). 클라: `App.tsx` `buildAccessOf(…, passToken)` → `{kind:'saved', pass:true}`, `PlotSync`의 `pass` 옵션, `guestPass.ts` `passHostWorld`.

## 9. 마을 상점·오늘의 목표·친구 거래 → 화면 (`apps/edge/src/shop.ts`, 외부인·경제 소유, Dan R326 ⑤⑪⑫)

물건 정의는 `@lcw/content` `shop-catalog.ts` 한 표(`SHOP_CATALOG` 6갈래 66종: 옷·도구·집 꾸미기·펫·음식과 물·건축 블록 묶음, `MAKE_RECIPES`, `DAILY_QUESTS`, `COIN_RULES`)뿐이고, 값·코인·물건 이동은 서버가 정합니다. 모든 길은 아이 기기 토큰(`platform.ts`가 player_id·world_id 를 채움)이고 수업 좌석 403 은 다른 길과 같습니다.

- **혼자 벌기**: 수업 밖 `POST /v1/converse/score` 가 통과하면 `coins_earned`(별 × `soloPerStar` 5) 가 붙습니다. 같은 대화 창(`dialog_id`)은 한 번, 더 높은 별은 차이만, 같은 문장은 새 창이어도 하루 한 번(창 id 는 클라 값이라), 하루 `soloDailyCap` 150 까지(장부 `earn_solo`, ref `earn:<dialog>:<stars>|s:<문장 꼬리표>`). 수업 토큰으로 혼자 말한 문장도 같습니다(수업 별 장부와 겹치지 않음).
- `GET /v1/shop` → `{coins_total, prices(월드 시세 반영), owned, sell_prices(내 물건 id → 되팔 값), earned_today, earn_cap, sell_back_pct, day, challenge{key,placed,goal}, quests[{key,progress,goal,reward,claimed}]}`. 창을 열 때 한 번만(폴링 없음, Cloudflare 무료 한도).
- `POST /v1/shop/buy {item_key, request_id(8–48자)}` → 201 `{item_id, paid, location('bag'|'chest'), coins_total}`; 같은 `request_id` 재전송은 `repeated: true`(두 번 빼지 않음, 다른 물건에 같은 id 는 409 `request_reused`), 모자라면 409 `short_of_coins {need}`(음수 없음). 영어 주문은 `trade_shop` 문장 뱅크(`GENERATED_TOWN_SHOP_BANK`, 물건마다 L1–L3 세 줄)로 대화창에서 사고 별 할인(1성 정가·2성 20%·3성 50%)이 붙습니다. 화면의 "Ask in English" 는 `lcw:shop-say {itemKey}` 이벤트 → App 이 상점 주인 토비 대화창을 그 물건의 줄로 엽니다.
- `POST /v1/shop/sell {item_id}` → 그 물건에 낸 값의 50%(물건 spec 의 `paid`, 거래로 넘어가도 따라감, 기록이 없는 옛 물건은 3성 값 기준) — 사고 되팔아 코인이 생기는 길이 없습니다. 한 물건은 한 번(ref `sell:<item>`, 두 번째는 409 `already_sold`). 대화창 주문을 다시 말해도 이미 팔거나 넘긴 물건은 돌아오지 않습니다(`app.ts`).
- `POST /v1/quests/claim {quest}` → 서버가 그날(KST) 기록으로 확인(`talk5` 문장 5개, `buy_english` 영어 주문 1회, `build_today` 오늘 블록 30개, `show_build` 쇼룸 게시), 못 채우면 409 `not_done`, 하루 한 번(ref `quest:<day>:<key>`).
- **친구 거래**(WP-509 양쪽 발화 후 성사): 방은 서버가 토큰에서 정합니다(수업 `lesson-<id>`, 그 밖 `family-<family_id>` — 클라가 보낸 방은 무시). `GET /v1/p2p/offers` → `{offers(방의 열린 것), my_recent, paid_out, coins_total}`; 내 판 것의 대금·만료·취소 반환은 이 요청 때 내 월드에서만 정산합니다(다른 아이 월드를 열지 않음). `POST /v1/p2p/offer {item_id, price(0–1000), said{transcript, stt_source, confidence}}` — `said` 가 `tradeLines(item).offer`("Do you want my red hat?")를 통과해야 물건이 보관(에스크로)으로 갑니다, 아니면 422 `say_it_again {target, missed}`. 열린 판매는 3개, 30분. `POST /v1/p2p/accept {offer_id, said}` — 같은 방의 판매만(다른 방 id 는 404), 사는 쪽은 `tradeLines(item).accept`("Can I buy your red hat, please?"), 코인이 모자라면 409 `short_of_coins`, 이미 끝났으면 409 `offer_closed`, 내 것이면 409 `own_offer`. 두 발화는 아이의 문장 기록(`utterances`, ctx `trade`, interlocutor `peer`)으로 남지만 '문장 5개' 목표에는 세지 않습니다. `POST /v1/p2p/cancel {offer_id}` 는 다음 `offers` 때 물건을 돌려받습니다.
- **선생님 거래**는 수업 쪽 `/v1/lesson/trade`(`lesson-trade.ts`, `TradeWindow`)가 따로 맡고, 학생↔학생 거래창(`frame/menu/ShopPanel.tsx` Trade)은 같은 대화 마이크 부품(`dialog/mic-controller.ts`, `createDialogSpeechEngine`)과 입력 대체를 씁니다.
- **산 블록 묶음 → 짓기 재고(R326, 붙임)**: 서버가 `GET /v1/plot`(친구 패스·읽기 전용 좌석이 아닐 때, 게이트가 `unpack=1` 을 붙임)과 `POST /v1/plot/ops`(그 묶음 일을 처리한 뒤, 응답에 `unpacked` 개수) 때마다 그 아이의 가방·핫바·상자에 있는 `mat_<block>` 물건(`items`)을 한 트랜잭션으로 지우고 `plot_inv` 에 블록 `count` 개를 넣습니다(`apps/edge/src/plot.ts` `unpackShopBlocks`). 개수는 저장된 spec 이 아니라 `SHOP_CATALOG` 에서 읽고, 지운 물건이라 두 번 풀리지 않으며 일지에 `system` `unpack` 으로 남습니다. 넣는 곳은 손(핫바)이 먼저입니다: 같은 블록 칸 → 빈 칸 → 손이 가득하고 그 블록이 없으면 마지막 칸 묶음을 상자로 보내고 그 칸에 넣습니다(잃는 것 없음, sim-core `stowInInventory`). 클라는 블록 묶음을 산 뒤 `lcw:plot-refresh` 를 보내고(`frame/shop-api.ts` `buyThing`) 월드가 땅을 다시 읽어 핫바를 바꿉니다(`plot-sync.ts` `refresh`).
- **음식·물·가게 카운터(R326 월드 입력 레인, 붙음)**: 음식·물은 `frame/gauges.ts refillOf` 가 `shopItem(key).food {hunger,thirst}` 를 그대로 게이지에 더합니다(목록에 없는 옛 낱말 물건은 전처럼 이름으로). 무역 가게 카운터(`TRADE_COUNTER`, sim-core town.ts)를 좌·우클릭·톡·`E` 하면 `lcw:open-shop {cat}`(선반 물건으로 갈래), 십자선의 다른 아이를 `E`·우클릭하거나 폰에서 0.6초 길게 누르면 `lcw:open-trade {peerId,name}`(좌클릭·짧은 톡은 때리기 놀이, 선생님 화면은 보내지 않음). `peerId`·`name` 은 누른 친구이며 지금 FrameLayer 는 Trade 탭만 엽니다(받는 쪽 연결은 경제 레인).

## 10. 전투 → 화면·서버 (R3227, `packages/sim-core/src/combat.ts`, `apps/edge/src/combat.ts`, 월드 소유)

수치는 `TUNING.combat` 한 곳(docs/03 D9). 코인·치료비는 서버 장부만 정하고 화면 값은 믿지 않습니다(AGENTS 4.7).

- `POST /v1/combat/kill {enemy, request_id(8–48자)}` → 201 `{ok, enemy, paid, drop, coins_total}`. `paid`는 표의 드롭 코인(슬라임 5 … 공허 파편 150)에서 그날(KST) 400코인 상한의 남은 몫을 넘지 않습니다. 같은 `request_id` 재전송은 `repeated: true`로 한 번만, 다른 적에 같은 id는 409 `request_reused`, 모르는 적 404 `unknown_enemy`, 분당 20마리를 넘으면 429 `too_fast`, 상한이 차면 200 `{paid: 0, capped: true}`. 장부 사유 `combat:<enemy>`, ref `kill:<request_id>`.
- `POST /v1/combat/knockout {request_id}` → `{ok, fee, coins_total}`. `fee = min(100, floor(소지 코인 × 5%))`, 장부 사유 `hospital`, ref `ko:<request_id>`(한 번), 분당 3번까지(넘으면 429). 코인이 0이면 `fee: 0`으로 아무것도 빼지 않습니다.
- 기기 토큰 게이트(`platform.ts`)가 `player_id`·`world_id`를 토큰에서 채웁니다(두 길 모두 `soloWrite`).
- 월드 → 껍데기(`world/api.ts`, 선택): `setWorn(sockets)` 입은 방어구, `onDamage(cb(pct, hp))` 적이 아이를 때림(방어구·방어 반영 후, 게이지가 체력을 깎음), `onEnemyDown(cb(kind))` 적이 쓰러짐(껍데기가 `/v1/combat/kill`), `onHeal`, `dizzy(sec)`, `castSkill(text)`, `attackNow()`, `getStats().combat`.
- 쓰러짐 길: 게이지 체력 0 → `useGauges` `rest('defeated')` → 광장 귀환(`restAtSquare`) + `useCombat.defeat` = `world.dizzy(30)` + `/v1/combat/knockout`.
- `POST /v1/combat/band {band, y}` → 201 `{ok, band, first: true}` / 200 `first: false`: 아이가 그 수직 밴드(`TUNING.verticalBands` id)에 처음 서 있음. 아이가 보낸 `y` 만으로는 열리지 않습니다: `y` 가 밴드 높이 밖이면 409 `not_in_band`, 앞 밴드가 서버 장부에 없으면 409 `band_needs {needs}`(하늘섬 → 정거장 → 심우주, 광산 → 심층), 앞 밴드를 기록한 높이와 이번 높이 사이를 `travelMps`(8 m/s)로 가는 시간이 지나기 전이면 429 `too_soon {retry_ms}`. 장부 reason `band:<y>`, ref `band:<id>`(금액 0). 밴드 적 `POST /v1/combat/kill` 은 그 밴드가 열린 뒤에만 지급(409 `band_not_reached`), 한 종류는 하루 `perKindDaily` 마리까지, 같은 종류의 처치는 `minKillGapMs` 안에 `group`(박쥐 3)마리까지만(넘으면 429 `too_fast {retry_ms}`, 다른 종류는 서로 막지 않음).
- 껍데기(`frame/combat-claims.ts`): 밴드를 처음 알릴 때 실패하면 다시 보내고, 처치가 `band_not_reached` 면 그 밴드(와 `band_needs` 가 말하는 앞 밴드)를 알린 뒤 같은 `request_id` 로 처치를 다시 보내며, 429 는 서버가 말한 시간만큼 기다려 다시 보냅니다(한 번 받아들여진 처치는 같은 id 라 두 번 지급되지 않음).
- 월드 → 껍데기(`world/api.ts`): `onBandEnter(cb(band, y))`(밴드마다 한 번, 늦게 붙은 구독자에게도 다시 알림), `climate().hazard`('heat'|'vacuum'|null)·`suited`, `returnToAirlock()`. 오르내리기는 사다리 블록(24)이 있는 칸에서 `physics.ts`가 맡습니다(점프 = 위, 움직임 = 아래, 가만히 = 매달림, 낙하 피해로 세지 않음).

### 10.1 내구도와 코인 수리 (R3227, `packages/sim-core/src/wear.ts`, `apps/edge/src/wear.ts`, docs/03 D3 수리(비복습 내구도))

수치는 `TUNING.wear`(물건별 쓰는 횟수 `uses`, 새것 `full` 100, 망가짐 `brokenAt` 0, 막대 경고 `lowAt` 25, 모으기 `client`, 서버 상한 `serverCaps`)와 `TUNING.economy.repairNonReviewPct`(0.1)·`starDiscount` 한 곳. 내구도의 진실은 서버 `items.durability`(남은 %, `TUNING.wear.decimals` 자리까지, 한 번 쓸 몫의 절반 아래로 남으면 0 = 망가짐)이고 화면 값은 믿지 않습니다.

- `POST /v1/items/wear {item_key, uses(1–60), request_id(8–48자)}` → 200 `{ok, item_key, applied, items: [{item_id, durability, broken}]}`. 아이가 들고 다니는(가방·핫바·소켓) 그 종류 물건에서 오래된 것부터, 망가진 것은 건너뛰며 깎습니다(0 아래로 가지 않고 사라지지 않음). 같은 `request_id`는 처음 답을 `repeated: true`로 다시 주고 두 번 깎지 않으며(`item_wear_log`), 다른 물건에 같은 id 는 409 `request_reused`, 분당 240번을 넘으면 429 `too_fast`(화면은 같은 id 로 나중에 다시), 닳지 않는 물건·없거나 상자에만 있는 물건은 404 `item_not_found`, 61번 이상·0번은 400.
- `POST /v1/items/repair {item_id, request_id, said?: {transcript, stt_source, confidence}}` → 201 `{ok, item_id, item_key, paid, stars(0=버튼), durability: 100, coins_total}`. 값 = `repairCost(정가 × 월드 시세, 내구도, 별)`: 정가 × 10% × 닳은 비율, 최소 1. `said`가 있으면 `repairLines(item_key)`(1★·2★·3★)를 3★부터 채점해 통과한 가장 높은 별의 할인(2★ 20%·3★ 50%)을 붙이고 아이의 문장 기록(`utterances`, ctx `repair`, interlocutor `npc`)으로 남깁니다. 통과 못 하면 409 `say_it {target, missed}`(아무것도 빼지 않음), 코인이 모자라면 409 `short_of_coins {need}`, 닳지 않았으면 409 `not_worn`, 내 것이 아니거나 닳지 않는 물건이면 404 `item_not_found`. 같은 `request_id`는 한 번만 빼고(장부 ref `repair:<rid>|<item_id>`, 사유 `repair:<key>`) 다른 물건에 같은 id 는 409. 상자에 둔 물건도 고칠 수 있습니다. 복습 수리(`/v1/review/repair*`, 기억 카드)와는 다른 길로, 서로의 값(카드 칸·내구도)을 바꾸지 않습니다.
- `GET /v1/items`의 각 물건에 `wearable`(닳는 물건), `broken`, `repair_prices: [버튼·1★, 2★, 3★] | null`(닳은 게 없거나 닳지 않는 물건이면 null)이 붙습니다. 화면은 이 값만 보여 줍니다.
- 두 길 모두 기기·수업 토큰 게이트(`platform.ts` `soloWrite`)가 `player_id`·`world_id`를 채우고 좌석이 멈춘 기기는 403 `seat_inactive`.
- 월드 → 껍데기(`world/api.ts`, 선택): `onWear(cb(itemKey))` 손에 든 무기·도구를 한 번 씀(맞은 휘두르기·발사·손으로 부순 블록), `setBroken(keys)` 망가진 종류(손에 들면 맨손처럼), `getStats().combat.{held, broken, wears}`.
- 껍데기: `frame/wear.ts` `WearBatcher`가 모으고(30번·30초·막 망가짐·창 숨김 `keepalive`), 실패한 묶음은 같은 `request_id`로 다시 보냅니다. `frame/useWear.ts`가 서버 가방(`applyBag`)으로 시작 값을 받고, 망가지면 HUD 한 줄(`gearBrokeText`). 가방(`frame/menu/BagPanel.tsx`)은 열기 전에 모은 것을 먼저 보내고(`flushWear`) 내구도 막대·`망가짐` 표시·`고치기`(바로 고치기 또는 SayLine 으로 수리 문장)를 보여 줍니다.

## 11. 아레나 → 화면·방·서버 (R3227, `packages/sim-core/src/arena.ts`, `apps/edge/src/room.ts`·`arena.ts`, 월드 소유)

규칙·수치는 sim-core 한 곳(`ArenaCore`, `TUNING.arena`, docs/03 D9 아레나). 팀·점수·피해·승패는 방(Durable Object)이, 트로피는 플랫폼 장부가 정하고 화면은 묻기만 합니다(AGENTS 4.7). 코인은 움직이지 않습니다.

- 방 소켓(sim-core `room.ts` 머리말과 같음):
  - 클라이언트 → 방: `{"t":"ar","a":"lobby"|"leave"|"rule"|"ready","r"?,"on"?}` 대기실 · `{"t":"pvp","mode":"off"|"arena_only"|"on"}` 설정(선생님, 또는 가족 방의 자리 있는 아이; 라운드·카운트다운 중 거절) · `{"t":"vs","to"?:id,"x":문장(160자)}` 라운드 안의 음성 스킬(방이 `recognizeVoiceSkill` 로 다시 맞춤) · 기존 `{"t":"h","to"}` 휘두르기.
  - 방 → 클라이언트: hello 의 `pvpMode`·`arena`(수업 방은 `null`) · `{"t":"arena",ph,rule,at,end,now,sc:[해,하늘],fl:{a,b}(깃발 든 사람 id),ps:[[id,이름,팀|'',준비0/1,아레나 체력,쓰러진 수]],res:{win:'a'|'b'|'draw'|'none',sc,tro}|null}` · `{"t":"pvp","on","mode"}` · 아레나 휘두르기 `{"t":"h",from,to,d,dmg,hp,fell?}`(dmg 가 있으면 아레나 체력만, 게이지 아님) · `{"t":"vs",from,to?,v,g,dmg?,hp?,fell?}`.
- 서버:
  - 내부 `POST /internal/arena-result {room, round, rule, winners[]}`(헤더 `x-lcw-internal: arena`, Worker 밖에서 못 부름) → `{ok, awarded:[{player, points, capped?, repeated?}]}`. 가족 방만, 그 방에 앉는 아이만, ref `arena:<room>:<round>` 한 번, 이긴 아이 3점, 하루(KST) 30점 상한(넘으면 0점 줄로 기록). 잘못된 몸 400, 헤더 없으면 403.
  - `GET /v1/arena/trophies`(기기·수업 토큰, 운영자는 `?player_id=`) → `{total, today, day_cap, wins}`. 손님 401.
- 월드 → 껍데기(`world/api.ts`, 선택): `onArena(cb(ArenaScreenState))` 방의 라운드·설정·내 아레나 체력 · `arenaAct(ArenaAction)` · `setRoomPvpMode(mode)` · `onArenaGate(cb({near, open}))` 입구 문 3.6m 안 / `E`·말하기 단추 · `castSkill(text)` 결과에 `arena: true`(라운드 안이면 방으로 감) · `getStats().interact.arena`·`pvpMode`·`arenaGateNear`·`arenaHitsTaken`·`arenaSkills`·`arenaFalls`·`arenaWarps`.
- 껍데기: `world/ArenaLayer.tsx`(G13 대기실·입구 단추·라운드 띠, `App.tsx` 가 수업·대화·시작 화면이 아닐 때 그림) · 거울(G04 `frame/menu/MirrorPanel.tsx`)이 `fetchTrophies`(`frame/api.ts`)로 내 트로피를 보여 줌.
