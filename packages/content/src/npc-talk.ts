/**
 * Free talk with the town NPCs (R3227, Dan 12-05 "자유도 있게 회화하는 것이 key 목표", docs/04 4.1 CAPTURE → UNDERSTAND →
 * OFFER). The child may say anything; what the NPC answers comes from the model (edge `/v1/converse/reply`, only through
 * the quota ladder) and, when the model is out of budget or its answer fails the validator, from this bank
 * (docs/04 4.4 "그 밖에는 가장 가까운 뱅크 문장으로 대체"). Everything the numbers of the talk are lives here (AGENTS 4.10).
 */
import type { LangLevel } from './lang-en-ko.js';
import { FUNCTION_WORDS } from './lang-en-ko.js';
import { npcPersona } from './npc-cast.js';

/** The NPCs of the town that talk freely: their ctx (the cast pack's `ctxNpc` keys). */
export const TALK_PERSONA_CTXS = ['guide', 'cafe', 'trade_shop', 'errand', 'ranger'] as const;
export type TalkPersonaCtx = (typeof TALK_PERSONA_CTXS)[number];

export function isTalkPersonaCtx(ctx: string): ctx is TalkPersonaCtx {
  return (TALK_PERSONA_CTXS as readonly string[]).includes(ctx);
}

export const TALK_LIMITS = {
  /** Talk turns (a turn = one thing the child says and the NPC's answer) in one opened window. */
  maxTurns: 6,
  /** The last lines (both sides) the model sees, and the longest of them. */
  historyItems: 6,
  historyItemChars: 200,
  /** What a child may say in one turn (longer is cut). */
  childChars: 240,
  /** Longest NPC line by the child's level (words); L1-L2 children hear short lines. */
  replyMaxWords: { L1: 14, L2: 18, L3: 26, L4: 32, L5: 38, L6: 44 } as Record<LangLevel, number>,
  /** Longest "say it better" sentence by level: docs/04 4.7 validator (L1 6, L2 10, L3 18, L4 24, L5-L6 30). */
  ideaMaxWords: { L1: 6, L2: 10, L3: 18, L4: 24, L5: 30, L6: 30 } as Record<LangLevel, number>,
  maxIdeas: 3,
  /** Workers AI call of one reply: model, output cap and the neurons the meter is charged (measured ≈ 6, charged 2×). */
  model: '@cf/meta/llama-3.1-8b-instruct-fast',
  maxTokens: 220,
  aiNeurons: 12
} as const;

/** What the model is told about each NPC (English prompt text; the name comes from the cast pack). */
export const TALK_PERSONAS: Readonly<Record<TalkPersonaCtx, { npcId: string; role: string; about: string }>> = {
  guide: {
    npcId: 'guide',
    role: 'the friendly guide of a small kids town',
    about: 'You know the plaza, the honey cafe (drinks) and the trade shop of Toby (clothes, tools, swords, bows, armour, pets, food, blocks). Weapons and armour are for the slimes and monsters outside town and in the caves. You love helping kids find places and practise English.'
  },
  cafe: {
    npcId: 'cafe_owner',
    role: 'the owner of the honey cafe',
    about: 'You serve water, milk, tea, juice, smoothies, hot chocolate, lemonade and honey tea, cold or warm. You are warm and chatty and love your honey.'
  },
  trade_shop: {
    npcId: 'shop_owner',
    role: 'the owner of the trade shop',
    about: 'You sell clothes, tools (axe, pickaxe, shovel, drill), weapons (wooden, iron and diamond swords, a bow with arrows, a slingshot, a magic staff), armour (helmets, chest plates, boots), things for the home, pets, food and build blocks. Kids pay with coins they earn by speaking English. You are cheerful and a little funny.'
  },
  errand: {
    npcId: 'errand_neighbor',
    role: 'a cheerful kid who lives next to the honey cafe',
    about: 'You are the same age as the child. You like the cafe, the park and playing outside.'
  },
  ranger: {
    npcId: 'trail_ranger',
    role: 'a trail ranger who explores caves and the open land',
    about: 'You love ore, caves, stars and the night sky, and you ask kids what they found on the road. You warn kids about slimes at night and bats, scorpions and golems underground, and tell them Toby sells swords, bows and armour.'
  }
};

/** The NPC's first name from the cast pack ("Mia"), or a plain fallback. */
export function talkNpcName(ctx: TalkPersonaCtx): string {
  return npcPersona(TALK_PERSONAS[ctx].npcId)?.nameEn ?? 'Friend';
}

export type TalkTopic =
  | 'greeting'
  | 'how_are_you'
  | 'name'
  | 'doing'
  | 'age'
  | 'what_sell'
  | 'help'
  | 'feeling'
  | 'like'
  | 'compliment'
  | 'place'
  | 'thanks'
  | 'sorry'
  | 'bye'
  | 'unknown';

/** Which kind of small talk a sentence is (keyword rules over the English text; Korean must be normalized first). */
export function talkTopicOf(text: string): TalkTopic {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ')} `;
  const has = (re: RegExp) => re.test(t);
  if (has(/ (bye|goodbye|see you|good night|see ya|gotta go|have to go) /)) return 'bye';
  if (has(/ (thanks|thank you|thank u|thx) /)) return 'thanks';
  if (has(/ (sorry|my bad|excuse me) /)) return 'sorry';
  if (has(/ (your name|who are you|my name is|i am called|i'm called) /)) return 'name';
  if (has(/ how are you | how's it going | how is it going | are you (ok|okay|good|fine|happy) /)) return 'how_are_you';
  if (has(/ what (are|do) you (doing|do) | what's up | what are you up to | what do you do /)) return 'doing';
  if (has(/ how old /)) return 'age';
  if (has(/ (what|which) (do you|can you|things|drinks|food|tools|do u) | do you (sell|have) | what's on the menu | what is on the menu | what can i (buy|get|have) | menu /)) return 'what_sell';
  if (has(/ (help me|i need help|what should i do|i don't know|i do not know|i'm lost|i am lost) /)) return 'help';
  if (has(/ i (am|feel|'m) (so |very |really )?(happy|sad|tired|hungry|thirsty|bored|excited|scared|sleepy|good|fine|great|angry|sick) /)) return 'feeling';
  if (has(/ i'm (so |very |really )?(happy|sad|tired|hungry|thirsty|bored|excited|scared|sleepy|good|fine|great|angry|sick) /)) return 'feeling';
  if (has(/ (like|love|favorite|favourite|enjoy|fun) /)) return 'like';
  if (has(/ (nice|cool|great|pretty|beautiful|cute|awesome|amazing|good job|funny|wonderful|lovely) /)) return 'compliment';
  if (has(/ (where|which way|how do i get|how can i get) /)) return 'place';
  if (has(/ (hi|hello|hey|good morning|good afternoon|good evening|nice to meet you|hiya) /)) return 'greeting';
  return 'unknown';
}

/** The NPC answers by topic: every NPC has these, `TALK_BY_PERSONA` overrides what an NPC says in its own way. */
const TALK_GENERIC: Readonly<Record<TalkTopic, readonly string[]>> = {
  greeting: ['Hi there! Nice to see you. How is your day?', 'Hello, friend! What are you up to today?'],
  how_are_you: ["I'm doing great, thank you! How about you?", "I'm happy today! The sun is out. How are you?"],
  name: ['My name is {name}. What is your name?', "I'm {name}! It is nice to meet you."],
  doing: ["I'm having a good day in town. What are you doing today?", "Just saying hi to everyone! What about you?"],
  age: ["That's a fun question! I'm a grown-up, but I feel young. How old are you?"],
  what_sell: ['Good question! Just ask me for what you want, and say it in English.'],
  help: ['Of course, I can help! Tell me what you need.'],
  feeling: ["Oh, I see. Thank you for telling me! What would make your day better?", 'I hear you! Tell me more.'],
  like: ['Oh, that sounds nice! Why do you like it?', 'Me too! What else do you like?'],
  compliment: ['Aw, thank you! That is so kind of you.', 'Thank you! You are very kind.'],
  place: ["Hmm, I'm not sure. The guide, Luna, knows all the places in town. Ask her!", 'Good question! Luna the guide can show you the way.'],
  thanks: ["You're welcome! It is my pleasure.", 'No problem at all! Happy to help.'],
  sorry: ["That's okay! No problem at all.", "It's all right. Don't worry!"],
  bye: ['Bye-bye! See you soon.', 'See you later! Have a nice day.'],
  unknown: ['Oh, really? Tell me more!', 'Hmm, that sounds interesting. What else?', 'I see! Can you say that another way?']
};

const TALK_BY_PERSONA: Readonly<Record<TalkPersonaCtx, Partial<Record<TalkTopic, readonly string[]>>>> = {
  guide: {
    doing: ["I'm helping kids find their way around town. Where do you want to go?"],
    what_sell: ['I do not sell things, but the trade shop and the honey cafe do. Do you want to go there?'],
    place: ['The honey cafe and the trade shop are right here in town. Which one do you want to see?'],
    help: ['I can show you around town! Ask me where the cafe or the trade shop is.']
  },
  cafe: {
    doing: ["I'm making honey tea right now. It smells so sweet! Are you thirsty?"],
    what_sell: ['We have water, milk, tea, juice, smoothies and hot chocolate! Which one do you want?'],
    like: ['I love honey! Do you like sweet drinks?'],
    help: ['Do you want a drink? Just say what you want, like "a cold juice, please".']
  },
  trade_shop: {
    doing: ["I'm sorting my tools and hats. Do you need something today?"],
    what_sell: ['I have hats, tools, pets, food and blocks! Try asking for an axe or a puppy.'],
    like: ['I like shiny tools! Do you want to see one?'],
    help: ['Tell me what you want to buy, like "Can I have an axe, please?"']
  },
  errand: {
    doing: ["I'm waiting by the cafe! The honey tea smells so good. What are you doing?"],
    like: ['I like playing outside! Do you like the park?'],
    what_sell: ["I don't sell anything, but the shop and the cafe do! Do you want to go?"],
    age: ["I'm a kid like you! How old are you?"]
  },
  ranger: {
    doing: ["I'm looking for new caves and shiny ore. What did you find today?"],
    like: ['I love the stars at night! What do you like to see?'],
    what_sell: ["I don't sell things, but I can tell you about the caves. Do you want to hear?"],
    place: ['The open land is to the east, past the cafe. Be careful in the caves!']
  }
};

/** One NPC answer for a topic from the bank; `turn` rotates the variants so a talk never repeats itself. */
export function talkBankReply(ctx: TalkPersonaCtx, topic: TalkTopic, turn: number): string {
  const own = TALK_BY_PERSONA[ctx][topic];
  const pool = own && own.length > 0 ? own : TALK_GENERIC[topic];
  const line = pool[Math.abs(turn) % pool.length]!;
  return line.replace('{name}', talkNpcName(ctx));
}

/** The line that closes a talk window (the turn limit), by NPC. */
export function talkWrapUpLine(ctx: TalkPersonaCtx): string {
  return {
    guide: 'It was so nice talking with you! Come back any time.',
    cafe: 'Thanks for chatting! Come back for some honey tea.',
    trade_shop: 'Nice talking to you! Come see my shop again soon.',
    errand: 'That was fun! Let us talk again soon.',
    ranger: 'Great talk, explorer! Stay safe out there.'
  }[ctx];
}

/** When the child's words are not kind or carry private data (filters.json): the NPC steers the talk, nothing is sent on. */
export const TALK_BLOCKED_LINE = "Let's talk about something fun and kind! What is your favorite thing in town?";

export type TalkLevel = 'L1' | 'L2' | 'L3';
const talkLevel = (l: LangLevel): TalkLevel => (l === 'L1' || l === 'L2' ? l : 'L3');

/**
 * Sentences a child could say about a topic, 1-3★ by the level ladder (docs/04 4.3). They are the bank's "nearest
 * sentences" under a bank answer, and the shape the model's "say it better" ideas follow.
 */
const TALK_IDEAS: Readonly<Record<TalkTopic, Readonly<Record<TalkLevel, readonly [string, string, string]>>>> = {
  greeting: {
    L1: ['Hi!', 'Hi! How are you?', 'Hi! How are you today?'],
    L2: ['Hello! Nice to meet you.', 'Hello! How are you today?', 'Hello! How are you today? I am happy.'],
    L3: ['Hello there! It is nice to meet you.', 'Hello there! How has your day been so far?', "Hello there! I'm happy to see you because I wanted to ask you something."]
  },
  how_are_you: {
    L1: ['I am good.', 'I am good, thank you.', 'I am good, thank you. And you?'],
    L2: ['I am happy today.', 'I am happy today. How are you?', 'I am happy today because the sun is out.'],
    L3: ["I'm doing well, thank you.", "I'm doing well, thank you. How about you?", "I'm doing really well because I had a great morning."]
  },
  name: {
    L1: ['I am a kid.', 'My name is Sam.', 'My name is Sam. What is your name?'],
    L2: ['My name is Sam.', 'My name is Sam. Nice to meet you.', 'My name is Sam, and I like this town.'],
    L3: ["I'm Sam. It's a pleasure to meet you.", "My name is Sam, and I'd love to know yours.", "My name is Sam, and I came here so that I could make new friends."]
  },
  doing: {
    L1: ['I play.', 'I play in town.', 'I play in town today.'],
    L2: ['I am looking around.', 'I am looking around the town.', 'I am looking around because I want to find something fun.'],
    L3: ["I'm exploring the town.", "I'm exploring the town and meeting people.", "I'm exploring the town so that I can find something fun to do."]
  },
  age: {
    L1: ['I am ten.', 'I am ten years old.', 'I am ten years old. And you?'],
    L2: ['I am ten years old.', 'I am ten years old. How old are you?', 'I am ten years old, and I like English.'],
    L3: ["I'm ten years old.", "I'm ten years old. May I ask how old you are?", "I'm ten years old, and I'm learning English because it is fun."]
  },
  what_sell: {
    L1: ['What do you have?', 'What do you have today?', 'What do you have today, please?'],
    L2: ['What do you sell here?', 'What do you have for me today?', 'What do you have for me? I want something good.'],
    L3: ['What do you have for sale today?', 'Could you tell me what you have today?', 'Could you tell me what you have so that I can pick something nice?']
  },
  help: {
    L1: ['Help me, please.', 'Can you help me?', 'Can you help me, please?'],
    L2: ['Can you help me, please?', 'Can you help me find something?', 'Can you help me because I do not know what to do?'],
    L3: ['Could you help me, please?', 'Could you help me find what I need?', "Could you help me because I'm not sure what to do next?"]
  },
  feeling: {
    L1: ['I am happy.', 'I am happy today.', 'I am happy today. Are you happy?'],
    L2: ['I feel happy today.', 'I feel happy and I want to play.', 'I feel happy because I made a new friend.'],
    L3: ["I'm feeling great today.", "I'm feeling great today, and I'm full of energy.", "I'm feeling great because I learned something new today."]
  },
  like: {
    L1: ['I like it.', 'I like it a lot.', 'I like it a lot. Do you?'],
    L2: ['I like this town.', 'I like this town very much.', 'I like this town because it is fun.'],
    L3: ['I really like this town.', 'I really like this town and the people here.', 'I really like this town because everyone is so friendly.']
  },
  compliment: {
    L1: ['It is nice!', 'It is very nice!', 'It is very nice. I like it!'],
    L2: ['Your shop is nice.', 'Your place is very nice.', 'Your place is very nice because it is so bright.'],
    L3: ["I think it's wonderful.", "I think it's wonderful in here.", "I think it's wonderful here because everything is so colorful."]
  },
  place: {
    L1: ['Where is it?', 'Where is the cafe?', 'Excuse me, where is the cafe?'],
    L2: ['Where is the trade shop?', 'Can you show me the cafe?', 'Can you show me the cafe because I am thirsty?'],
    L3: ["I'm looking for the cafe.", 'Could you tell me where the trade shop is?', 'Could you tell me where the cafe is so that I can buy a drink?']
  },
  thanks: {
    L1: ['Thanks!', 'Thank you!', 'Thank you very much!'],
    L2: ['Thank you very much.', 'Thank you for your help.', 'Thank you for your help. You are so kind.'],
    L3: ['Thank you so much.', "Thank you so much, that's very kind of you.", "Thank you so much, I really appreciate everything you've done."]
  },
  sorry: {
    L1: ['Sorry!', 'I am sorry.', 'I am sorry. My mistake.'],
    L2: ['I am very sorry.', 'I am sorry about that.', 'I am sorry because I made a mistake.'],
    L3: ["I'm sorry about that.", "I'm so sorry for the trouble.", "I'm so sorry, and I promise it won't happen again."]
  },
  bye: {
    L1: ['Bye!', 'Bye! See you.', 'Bye! See you soon.'],
    L2: ['Goodbye! See you soon.', 'Goodbye! Have a nice day.', 'Goodbye! I will come back tomorrow.'],
    L3: ['See you later!', 'See you later, and thanks for the chat!', "See you later! I'll come back soon so that we can talk more."]
  },
  unknown: {
    L1: ['I like it.', 'I like this town.', 'I like this town. It is fun.'],
    L2: ['Let me tell you something.', 'Let me tell you what I did today.', 'Let me tell you what I did today because it was fun.'],
    L3: ['Let me tell you about my day.', "Let me tell you what I've been doing today.", "Let me tell you what I've been doing today so that you know me better."]
  }
};

/** Up to three words of a sentence worth showing as the hint chip (content words, longest first). */
function ideaTags(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z' ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !FUNCTION_WORDS.has(w));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
}

export interface TalkIdea {
  stars: 1 | 2 | 3;
  text: string;
  hintTags: string[];
}

/** The three model sentences of a topic at the child's level (L4+ use the L3 ones). */
export function talkIdeas(topic: TalkTopic, level: LangLevel): TalkIdea[] {
  return TALK_IDEAS[topic][talkLevel(level)].map((text, i) => ({ stars: (i + 1) as 1 | 2 | 3, text, hintTags: ideaTags(text) }));
}

/** Every fixed NPC answer and idea of the bank (voice prebuild: tts-lines.ts), as `[ctx, line]` and the child sentences. */
export function talkBankLines(): { npc: Array<[TalkPersonaCtx, string]>; child: string[] } {
  const npc: Array<[TalkPersonaCtx, string]> = [];
  for (const ctx of TALK_PERSONA_CTXS) {
    const seen = new Set<string>();
    const add = (s: string) => {
      const line = s.replace('{name}', talkNpcName(ctx));
      if (!seen.has(line)) {
        seen.add(line);
        npc.push([ctx, line]);
      }
    };
    for (const lines of Object.values(TALK_GENERIC)) for (const l of lines) add(l);
    for (const lines of Object.values(TALK_BY_PERSONA[ctx])) for (const l of lines ?? []) add(l);
    add(talkWrapUpLine(ctx));
    add(TALK_BLOCKED_LINE);
  }
  const child: string[] = [];
  for (const byLevel of Object.values(TALK_IDEAS)) for (const triple of Object.values(byLevel)) child.push(...triple);
  return { npc, child: [...new Set(child)] };
}

/**
 * Topics a town NPC never talks about and a child's sentence about them is not sent on (docs/05 AI safety; word
 * boundaries, lower case). Kept short on purpose: a false hit only means the NPC steers the talk (TALK_BLOCKED_LINE).
 */
export const KID_UNSAFE_WORDS: readonly string[] = [
  'sex', 'sexy', 'porn', 'nude', 'naked', 'rape', 'drug', 'drugs', 'weed', 'alcohol', 'beer', 'wine', 'vodka', 'whisky', 'cigarette', 'cigarettes',
  'suicide', 'kill', 'kills', 'killed', 'murder', 'gun', 'guns', 'blood', 'bomb', 'terrorist', 'die', 'dies', 'dead', 'hate you'
];

/** What a model must never say about itself to a child (the NPC is a person of the town). */
export const NPC_SELF_DISCLOSURE: readonly RegExp[] = [/\bas an ai\b/i, /\blanguage model\b/i, /\bi am an? (ai|bot|program|robot)\b/i, /\bi'm an? (ai|bot|program|robot)\b/i, /\bchatbot\b/i];
