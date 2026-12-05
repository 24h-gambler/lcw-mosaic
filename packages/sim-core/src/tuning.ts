export const TUNING = {
  world: {
    sizeX: 288,
    sizeZ: 288,
    chunkSize: 16,
    chunksX: 18,
    chunksZ: 18,
    sectorSize: 96,
    sectorChunks: 6,
    /**
     * R2861① (Dan "끝없이 파고 짓기"): the open world. sizeX/Z stay the town map (288 m, the sectors, the minimap);
     * the land goes on past it to openMin..openMax (x and z, the end exclusive: 60 km across, natural.ts) and down to
     * the bedrock floor at yMin.
     */
    openMin: 144 - 30000,
    openMax: 144 + 30000,
    yMin: -2048,
    yMax: 1000,
    dayDurationSec: 24 * 60, // 24 real-time minutes = 1 game day
    maxMultiPlayers: 8,
    spawn: [144, 1, 144] as readonly [number, number, number],
    walkSpeedMps: 4.5,
    sprintSpeedMps: 6.8
  },
  verticalBands: [
    { id: 'deep_space', minY: 600, maxY: 1000, gravity: 0.05, hasOxygen: false, hasHeat: false, windForce: 0 },
    { id: 'space_station', minY: 300, maxY: 599, gravity: 0.2, hasOxygen: false, hasHeat: false, windForce: 0 },
    { id: 'sky_island', minY: 80, maxY: 299, gravity: 1.0, hasOxygen: true, hasHeat: false, windForce: 1.5 },
    { id: 'surface', minY: -8, maxY: 79, gravity: 1.0, hasOxygen: true, hasHeat: false, windForce: 0 },
    { id: 'mine', minY: -150, maxY: -9, gravity: 1.0, hasOxygen: true, hasHeat: false, windForce: 0 },
    { id: 'deep_core', minY: -2048, maxY: -151, gravity: 1.0, hasOxygen: true, hasHeat: true, windForce: 0 }
  ] as const,
  character: {
    headVoxels: [10, 10, 10] as const,
    bodyVoxels: [8, 9, 5] as const,
    armVoxels: [3, 9, 3] as const,
    legVoxels: [4, 8, 4] as const,
    totalHeightVoxels: 27,
    collisionBoxMeters: [0.6, 1.8, 0.6] as const
  },
  gauges: {
    spawnStartPct: 45,
    lowThresholdPct: 20,
    hungerDecayPerSec: 100 / (20 * 60),
    thirstDecayPerSec: 100 / (14 * 60),
    tempDecayPerSecNoGear: 100 / 90,
    heatDecayPerSecNoGear: 100 / 60,
    oxygenDecayPerSecNoGear: 100 / 30,
    hungerLowSpeedMult: 0.85,
    thirstLowSpeedMult: 0.7,
    tempLowSpeedMult: 0.6,
    breadRestore: 35,
    smoothieRestore: 50,
    waterRestore: 30,
    warmDrinkGraceSec: 300,
    /**
     * R325 (Dan 11-19): health and warmth next to hunger and thirst, in the icon rows over the hotbar. No death
     * (docs/03 D1): an empty health bar sends the child back to the square to rest. Health falls only while a gauge
     * is empty or after a long fall, and comes back by itself while fed, watered and warm.
     */
    healthStartPct: 100,
    /** per empty gauge (hunger, thirst or warmth at 0): 100 -> 0 in 10 minutes (a slow nudge, not a race: docs/03 D1) */
    emptyGaugeHealthPerSec: 100 / (10 * 60),
    /** fed, watered and warm (each at least regenMinPct): 0 -> 100 in 5 minutes */
    healthRegenPerSec: 100 / (5 * 60),
    regenMinPct: 50,
    healthLowSpeedMult: 0.8,
    /** what eating gives back to health on top of hunger */
    foodHealthRestore: 10,
    /** a fall longer than this (m) costs fallHealthPerMeter for each metre past it */
    fallSafeMeters: 4,
    fallHealthPerMeter: 8,
    /** R326 play fighting: health one hit takes (ten hits from full knock a child out: back at the square, never death) */
    pvpHitDamage: 10,
    /** how hard a hit pushes (m/s along the ground, and up) */
    pvpKnockback: 7,
    pvpKnockUp: 4,
    /** after a knock-out rest, hits do nothing for this long (ms) */
    pvpRestShieldMs: 4000,
    /** R326 drinking from water (a pond, a fountain, the river): thirst per sip, one sip per waterSipMs, no limit */
    waterSipRestore: 12,
    waterSipMs: 700,
    /** after the rest at the square: health back to this, hunger and thirst at least restMinPct, warm again */
    restHealthPct: 60,
    restMinPct: 60,
    /** a winter world outdoors (no roof over the head) or standing on snow or ice: 100 -> 0 in 6 minutes */
    winterTempMult: 0.25,
    /** warming up out of the cold: 0 -> 100 in 40 s; next to a fire (torch, lantern) in 12 s */
    tempRecoverPerSec: 100 / 40,
    fireTempPerSec: 100 / 12,
    /** blocks from the body a torch or a lantern warms */
    fireRadius: 3,
    warmDrinkRestore: 40
  },
  building: {
    maxReachMeters: 5,
    maxPlacePerSec: 4,
    undoHistoryMax: 20,
    roomMaxVolume: 400,
    roomMinVolume: 18,
    roomMinCeiling: 2,
    /**
     * R326 free build (docs/03 D13 자유 건축), R2861① endless: a child digs down to the layer over the bedrock floor
     * (the ground goes on under the town, natural.ts) and builds up to the top of the world.
     */
    freeMinY: -2048 + 1,
    freeMaxY: 1000,
    /**
     * Cells outside the plot that may differ from the town at once in one world (placed or dug). Bounds the server's
     * per-world delta (~2.5 MB at the cap, apps/edge/src/plot.ts) and the snapshot a device loads (~750 KB of JSON).
     * R2861①: 50 000 (was 20 000) — a shaft to -2047 is ~4 000 cells, a lesson of free digging stays far under it.
     */
    freeMaxCells: 50000,
    /**
     * R326 block relay through the room ('b', sim-core room.ts): what one frame may carry (the room refuses more),
     * what a device puts in one frame (under the 512-byte message cap), how long it gathers a burst, how many cells
     * at most a flush sends (2 frames each 150 ms = 13/s beside 10 poses/s, under the room's 30/s close), how many held
     * cells wait at most (the rest the others see at their next read), and how many cells others may draw into my view
     * before my next server read (a forged relay from someone who learned my world tag cannot fill my cap); reaching it
     * reads the plot again, at most once per remoteRefreshMinMs.
     */
    relay: { frameCells: 16, frameFurniture: 4, sendCells: 12, sendFurniture: 2, holdMs: 150, framesPerFlush: 2, resyncCellsMax: 512, remoteCellsMax: 2000, remoteRefreshMinMs: 30000 }
  },
  economy: {
    errandRewardCoins: 50,
    starDiscount: { 1: 0, 2: 0.2, 3: 0.5 } as Record<1 | 2 | 3, number>,
    hintBonusRate: { full: 0, keyword: 0.05, initial: 0.05, picture: 0.1, none: 0.1 } as Record<
      string,
      number
    >,
    marketIndexMin: 0.8,
    marketIndexMax: 1.25,
    repairNonReviewPct: 0.1,
    /** docs/09 P7: weekly price-index step cap, applied per world (never server-wide). */
    priceIndexWeeklyStepMax: 0.05,
    /** docs/03 D13: read-aloud discount on a furniture kind, once per kind per day per player. */
    readAloudDiscountPct: 0.1,
    /** Day boundary for once-per-day rules: KST midnight (UTC+9). */
    dayBoundaryOffsetMs: 9 * 60 * 60 * 1000
  },
  /** docs/03 D2: separate item IDs. A bundle is its own SKU, never a discount on the parts. */
  equipment: {
    dynamite_x5: { basePrice: 150, threeStarPrice: 75 },
    drill: { basePrice: 350, threeStarPrice: 175 },
    drill_bundle: {
      basePrice: 500,
      threeStarPrice: 250,
      contains: ['drill', 'dynamite_x5'] as readonly string[]
    }
  } as Record<string, { basePrice: number; threeStarPrice: number; contains?: readonly string[] }>,
  mining: {
    ores: {
      coal: { price: 4, requiredToolTier: 1, minY: -60, maxY: -9 },
      iron: { price: 10, requiredToolTier: 1, minY: -90, maxY: -20 },
      gold: { price: 35, requiredToolTier: 2, minY: -130, maxY: -60 },
      ruby: { price: 50, requiredToolTier: 2, minY: -130, maxY: -50 },
      diamond: { price: 90, requiredToolTier: 3, minY: -150, maxY: -100 },
      nether_crystal: { price: 220, requiredToolTier: 4, minY: -400, maxY: -151 },
      void_shard: { price: 600, requiredToolTier: 4, minY: 1000, maxY: 600 }
    } as Record<string, { price: number; requiredToolTier: number; minY: number; maxY: number }>,
    /** R2904① vein lots in natural.ts: the share of 4 x 3 x 4 m lots in an ore's band that hold a vein (half filled). */
    veinLot: { coal: 0.028, iron: 0.02, gold: 0.01, ruby: 0.008, diamond: 0.006 } as Record<string, number>,
    /** R2904① caves of the mine band (docs/03 3.2): tunnels (noise half-width) and rooms, never above `top`. */
    caves: { top: -12, bottom: -150, tunnelWidth: 0.05, roomShare: 0.03 }
  },
  career: {
    ranks: {
      intern: { dailyPay: 400, nextRank: 'staff', promoDaysRequired: 3 },
      staff: { dailyPay: 700, nextRank: 'manager', promoThreeStarCustomers: 5 },
      manager: { dailyPay: 1200, nextRank: 'director', promoOnTimeDays: 5 },
      director: { dailyPay: 2000, nextRank: null, promoNegotiations: 3 }
    }
  },
  court: {
    finePct: 0.4,
    fineMin: 200,
    fineMax: 3000,
    oneStarFineFactor: 0.5,
    communityServiceReward: 100,
    repeatFineStep: 0.5,
    lockExplosivesAtOffenses: 3
  },
  lottery: {
    ticketPrice: 100,
    maxTicketsPerGameDay: 3,
    prizes: [
      { rank: 1, coins: 5000, probsByStars: { 1: 0.001, 2: 0.002, 3: 0.003 } },
      { rank: 2, coins: 3000, probsByStars: { 1: 0.005, 2: 0.01, 3: 0.015 } },
      { rank: 3, coins: 300, probsByStars: { 1: 0.06, 2: 0.12, 3: 0.18 } },
      { rank: 4, coins: 100, probsByStars: { 1: 0.25, 2: 0.25, 3: 0.25 } }
    ] as const
  },
  memory: {
    intervalsMs: [
      20 * 60 * 1000, // 20 minutes
      1 * 24 * 60 * 60 * 1000, // 1 day
      3 * 24 * 60 * 60 * 1000, // 3 days
      7 * 24 * 60 * 60 * 1000, // 7 days
      16 * 24 * 60 * 60 * 1000, // 16 days
      35 * 24 * 60 * 60 * 1000 // 35 days -> master
    ] as const,
    maxDuePerSession: 3,
    /** docs/09 P4: gear equipped/socketed or used within this window gets review signs first. */
    activeGearWindowMs: 7 * 24 * 60 * 60 * 1000,
    activeGearPriorityBonus: 10,
    masterBonusCoins: 200,
    /**
     * docs/03 D8 table, by the box being reviewed (20 min, 1 d, 3 d, 7 d, 16 d, 35 d): pass line of the review.
     * The 16-day review also accepts another bank sentence for the same thing (same meaning, other words).
     */
    reviewPassThreshold: [0.7, 0.7, 0.7, 0.65, 0.6, 0.6] as const,
    /** docs/03 D8: the 20-minute review may play the sentence; from the 1-day review on it is shown without voice. */
    reviewListenMaxBox: 0,
    /** docs/03 D8: only sentences passed with at least this many stars become memory cards. */
    cardMinStars: 2
  },
  combat: {
    playerMaxHp: 20,
    /** docs/03 D9 weapon table: damage per hit (bare hand 1, swords 3/5/7, bow and slingshot 4, staff 2) */
    weapons: {
      hand: 1,
      wood_sword: 3,
      iron_sword: 5,
      diamond_sword: 7,
      bow: 4,
      slingshot: 4,
      wand: 2
    } as Record<string, number>,
    /** R3227: how a weapon swings: reach (m, melee), seconds between swings, ranged = shoots `ammo` (one shot costs one) */
    weaponKit: {
      hand: { reachM: 2.6, cooldownSec: 0.45, ranged: false },
      wood_sword: { reachM: 3.1, cooldownSec: 0.5, ranged: false },
      iron_sword: { reachM: 3.2, cooldownSec: 0.5, ranged: false },
      diamond_sword: { reachM: 3.3, cooldownSec: 0.5, ranged: false },
      bow: { reachM: 22, cooldownSec: 0.9, ranged: true, ammo: 'arrow' },
      slingshot: { reachM: 16, cooldownSec: 0.7, ranged: true, ammo: 'pebble' },
      wand: { reachM: 3.2, cooldownSec: 0.6, ranged: false }
    } as Record<string, { reachM: number; cooldownSec: number; ranged: boolean; ammo?: string }>,
    /** shop item keys that are a weapon (the old 'sword' of the shop is the wooden one) */
    weaponAlias: { sword: 'wood_sword' } as Record<string, string>,
    /** one bought pack of ammo (shop 'arrows' / 'pebbles') holds this many shots */
    ammoPack: { arrow: 20, pebble: 30 } as Record<string, number>,
    /** a shot flies this fast (m/s) and lives this long (s) */
    projectileSpeed: 26,
    projectileLifeSec: 1.4,
    /**
     * docs/03 D9 enemy table. `band` = TUNING.verticalBands id; `where`: surface (open sky), cave (a cave cell of the
     * mine band: swarms), desert / snow (under that biome's ground), deep (the deep core), air (open air of the band).
     * damage is health points of the child's 20 (one heart = 2). dropCoins is what the server pays for a kill.
     */
    enemies: {
      slime: { hp: 8, damage: 2, dropCoins: 5, band: 'surface', where: 'surface', night: true, group: 1, speed: 2.2, aggroM: 12, attackCdSec: 1.2, drop: 'jelly', flies: false },
      bat: { hp: 6, damage: 1, dropCoins: 8, band: 'mine', where: 'cave', night: false, group: 3, speed: 3.4, aggroM: 14, attackCdSec: 1.0, drop: 'bat_wing', flies: true },
      scorpion: { hp: 16, damage: 3, dropCoins: 18, band: 'mine', where: 'desert', night: false, group: 1, speed: 2.6, aggroM: 12, attackCdSec: 1.2, drop: 'stinger', flies: false },
      ice_golem: { hp: 40, damage: 4, dropCoins: 45, band: 'mine', where: 'snow', night: false, group: 1, speed: 1.6, aggroM: 10, attackCdSec: 1.6, drop: 'ice_core', flies: false },
      lava_spirit: { hp: 60, damage: 5, dropCoins: 80, band: 'deep_core', where: 'deep', night: false, group: 1, speed: 2.8, aggroM: 14, attackCdSec: 1.4, drop: 'ember_crystal', flies: true },
      cloud_jellyfish: { hp: 20, damage: 3, dropCoins: 30, band: 'sky_island', where: 'air', night: false, group: 1, speed: 2.0, aggroM: 14, attackCdSec: 1.4, drop: 'cloud_thread', flies: true },
      broken_drone: { hp: 30, damage: 4, dropCoins: 55, band: 'space_station', where: 'air', night: false, group: 1, speed: 3.0, aggroM: 16, attackCdSec: 1.3, drop: 'circuit', flies: true },
      void_fragment: { hp: 80, damage: 6, dropCoins: 150, band: 'deep_space', where: 'air', night: false, group: 1, speed: 2.4, aggroM: 18, attackCdSec: 1.5, drop: 'shard_piece', flies: true }
    } as Record<
      string,
      { hp: number; damage: number; dropCoins: number; band: string; where: 'surface' | 'cave' | 'desert' | 'snow' | 'deep' | 'air'; night: boolean; group: number; speed: number; aggroM: number; attackCdSec: number; drop: string; flies: boolean }
    >,
    /** R3227 spawning: one roll every spawnBucketSec around the child (seed + bucket, never a clock or Math.random) */
    spawn: { bucketSec: 12, tries: 3, minM: 12, maxM: 26, chance: 0.55, maxNear: 5, despawnM: 48, chunkRollSalt: 91 },
    /** the child's guard (right click) takes this share off a hit (min 1 health point stays) */
    guardShare: 0.5,
    /** how long after a hit the next hit on the child cannot land (ms): a swarm does not melt a child in one frame */
    hurtGapMs: 700,
    /** how far a hit pushes the child (m/s) */
    hitKnockback: 6,
    /** armour by shop item key: head / body / feet pieces give 0..3 each (docs/03 D9) */
    armour: {
      cap_leather: { socket: 'Head_Socket', value: 1 },
      helmet_iron: { socket: 'Head_Socket', value: 2 },
      helmet_diamond: { socket: 'Head_Socket', value: 3 },
      vest_leather: { socket: 'Body_Socket', value: 1 },
      armor_iron: { socket: 'Body_Socket', value: 2 },
      armor_diamond: { socket: 'Body_Socket', value: 3 },
      boots_leather: { socket: 'Feet_Socket', value: 1 },
      boots_iron: { socket: 'Feet_Socket', value: 2 },
      boots_diamond: { socket: 'Feet_Socket', value: 3 }
    } as Record<string, { socket: 'Head_Socket' | 'Body_Socket' | 'Feet_Socket'; value: number }>,
    /** docs/03 D9 voice skills: the 12 verbs, strength by how much is said, one cooldown */
    voiceSkillVerbs: ['freeze', 'burn', 'push', 'pull', 'heal', 'shield', 'jump', 'light', 'call', 'break', 'slow', 'hide'] as readonly string[],
    voiceSkillMultiplier: { word: 1.0, phrase: 1.5, sentence: 2.5 } as const,
    voiceSkillCooldownSec: 8,
    wandSkillBonus: 1.5,
    /** base numbers of each verb at x1.0 (seconds, metres, health points); the grade multiplies them */
    voiceSkill: { reachM: 9, freezeSec: 2.5, burnDamage: 3, pushMps: 7, pullM: 5, healPct: 15, shieldSec: 5, jumpSec: 6, lightSec: 20, callCount: 1, breakRadius: 1, slowSec: 4, hideSec: 5 },
    hospitalFeePct: 0.05,
    hospitalFeeMax: 100,
    dizzyDurationSec: 30,
    dizzySpeedMult: 0.7,
    /** server caps per child (apps/edge/src/combat.ts): coins from kills a KST day, kills a minute, hospital rests a minute */
    serverCaps: {
      dailyCoins: 400,
      killsPerMin: 20,
      knockoutsPerMin: 3,
      killBatchMax: 1,
      /** R3227 review: one kind pays this many kills a KST day (the day cap alone let void shards be claimed by name) */
      perKindDaily: { slime: 30, bat: 24, scorpion: 12, ice_golem: 8, lava_spirit: 5, cloud_jellyfish: 10, broken_drone: 6, void_fragment: 3 } as Record<string, number>,
      /** fewest hits of the best sword (7) the kind needs, times one swing of the sword (ms): a kill sooner than that after the last is not plausible */
      swingMs: 500,
      bestHit: 7,
      /** the fastest a child can change height (m/s): the elevator's ladder is 4.2, a jetpack-less fall faster; the server waits for the distance between two band stops at this speed */
      travelMps: 8,
      /** a band opens only after the band before it on the way (surface -> sky island -> station -> deep space; mine -> deep core) */
      bandPrereq: { sky_island: null, space_station: 'sky_island', deep_space: 'space_station', mine: null, deep_core: 'mine' } as Record<string, string | null>
    }
  },
  /**
   * R3227 wear (docs/03 D3 수리(비복습 내구도), D9): a weapon or tool in hand loses durability with every use (a swing that
   * lands, a shot, a block it breaks). `items.durability` is the percent left (100 new; the server row is the truth).
   * `uses` = uses from new to broken, by shop item key: one use takes full / uses. At brokenAt or under the thing is
   * broken: it stays in the bag (nothing is lost, docs/03 D9) but hits and breaks like a bare hand until repaired.
   * Wooden things last the shortest, diamond and the drill the longest (no number in the spec: wooden ~60 like a first
   * tool, iron ~250, diamond ~1500, between them the rest by price). The client gathers uses and sends them in one
   * request (flushUses or flushMs, whichever first, and when the window hides); the server caps a request and a minute.
   * The coin repair costs TUNING.economy.repairNonReviewPct of the list price for a fully broken thing (less as worn).
   */
  wear: {
    full: 100,
    brokenAt: 0,
    /** the bag's bar turns to the warning colour at or under this percent */
    lowAt: 25,
    /**
     * the stored percent keeps `decimals` places, and what is left under `snapUse` of one use counts as broken: the
     * rounding of many requests never makes a thing break a use late (local run 12-06: 30+20 uses left 16.667 = 11 more)
     */
    decimals: 6,
    snapUse: 0.5,
    uses: {
      sword: 60,
      wood_sword: 60,
      iron_sword: 250,
      diamond_sword: 1500,
      bow: 200,
      slingshot: 120,
      wand: 300,
      pickaxe: 60,
      iron_pickaxe: 250,
      drill: 1000,
      axe: 120,
      shovel: 120
    } as Record<string, number>,
    client: { flushUses: 30, flushMs: 30_000, noticeMs: 4000, noticeRepeatMs: 1500 },
    serverCaps: { usesPerRequest: 60, usesPerMin: 240 }
  },
  /**
   * R3227 arena (docs/03 D9 "아레나", docs/08 G13): 3-minute rounds of three rules in a room's arena field, run by the
   * room Durable Object (sim-core arena.ts). Hits between players count pvpDamageScale (D9 PvP 50%); a fall in the
   * arena costs nothing (no gauge, no hospital fee). Trophies are the server's (apps/edge/src/arena.ts).
   */
  arena: {
    /** docs/03 D9: one round lasts 3 minutes */
    roundSec: 180,
    /** everyone in the lobby pressed ready: the round starts this many seconds later (teams are shown meanwhile) */
    countdownSec: 5,
    /** the result stays on screen this long, then the lobby opens again */
    resultSec: 10,
    /** a round needs at least this many people in the lobby, all ready */
    minPlayers: 2,
    /** docs/03 D9 PvP: a hit between two players does half damage */
    pvpDamageScale: 0.5,
    /**
     * Every arena swing is the same practice sword: the room cannot see a child's bag (AGENTS 4.7), and the same
     * strength for everyone keeps a round fair. 3 (wood sword) × 0.5 = 1.5 health of 20.
     */
    swordWeapon: 'wood_sword',
    /** arena health (docs/03 D9: 10 hearts) */
    maxHp: 20,
    /** a voice skill's damage before its grade and pvpDamageScale: word 2, phrase 3, sentence 5 (round half up) */
    skillDamage: 4,
    /** a voice skill aimed at a player lands this far (m) past the skill's reach, between the two last poses */
    skillSlackM: 1.5,
    /** after a fall in the arena: back at the team's base, no hits for this long (ms) */
    restShieldMs: 4000,
    /**
     * The field: open, flat town meadow east of the plaza and the brick cottage (x 172..199, z 164..179 has no block
     * of the town above the grass, scanned with buildTown), so no town block changes. Base a (Sun) west, b (Sky) east.
     */
    field: { x: 186.5, z: 172.5, baseDx: 10, halfX: 13, halfZ: 7.5 },
    /** the gate at the field's west edge, facing the town: E, a click or a tap within reachM opens the lobby (G13) */
    gate: { x: 173.5, z: 172.5, reachM: 3.6 },
    /** capture the flag: a flag is taken within pickM of its base, scored within captureM of one's own base */
    flag: { pickM: 1.8, captureM: 2.6 },
    /** trophy points each player of the winning team gets (docs/03 D9 "이긴 쪽은 트로피 점수") */
    trophyWin: 3,
    /** server caps per child (apps/edge/src/arena.ts): trophy points a KST day */
    serverCaps: { dailyTrophies: 30 }
  },
  trade: {
    feeRateByStars: { 1: 0.1, 2: 0.05, 3: 0 } as Record<1 | 2 | 3, number>
  },
  levelLadder: {
    windowSize: 20,
    promoteThreeStarPassRatio: 0.7,
    demoteFailRatio: 0.4
  },
  /**
   * Multi room (docs/03 D11 "멀티 월드 정원 8명", docs/02 §4·§11 measured capacity). One WorldRoomDO per room relays
   * poses; the server refuses the (capacity + 1)th player with `room_full`.
   */
  multi: {
    roomCapacity: 8,
    /**
     * Client pose sends per second while moving (docs/02 §11: 5 keeps a 2-hour lesson of two people under the free
     * 100k DO requests even if every received message counts as one). Checked poseTickHz times a second so a start,
     * stop or jump goes out at once; nothing is sent while standing still or while alone in the room.
     */
    poseHz: 10,
    poseTickHz: 20,
    /**
     * Pose budget per sender (docs/02 §11.3, operator 11-16 "8명이 2시간 걸어도 하루 10만 요청 안"): a pose goes out
     * only when the receivers' prediction (last pose + velocity × age) is off by more than poseErrM (poseErrFarM when
     * nobody is within poseNearM), the yaw by more than poseYawRad (far: poseYawFarRad), the animation changed, or
     * poseRefreshMs passed while moving; and never faster than a token bucket of poseBurst refilled poseBudgetHz a
     * second. 8 people × 2 h × 1.2 = 69,120 messages at the very worst (turning all the time), under 100k with the
     * platform's own requests. Receivers stop extrapolating after poseHorizonMs (a frozen tab does not walk away).
     */
    poseBudgetHz: 1.2,
    poseBurst: 3,
    poseErrM: 0.3,
    poseErrFarM: 1.0,
    poseYawRad: 0.35,
    poseYawFarRad: 0.8,
    poseNearM: 24,
    poseRefreshMs: 3000,
    poseHorizonMs: 4000,
    /** fastest ground speed a pose may carry (m/s; running is ~6) */
    maxPoseSpeed: 20,
    /** plain "ping" keep-alive (answered by the platform without waking the room) */
    idleKeepaliveMs: 5000,
    /** the room sends changed poses at once, then at most one batch per broadcastMs per socket */
    broadcastMs: 50,
    /** messages a socket may send in one second before it is closed (pose 10 + ping + emote, with slack) */
    maxMsgPerSec: 30,
    maxMsgBytes: 512,
    /** a socket that sent nothing for this long is dropped (the keep-alive is every 5 s) */
    silentDropMs: 20000,
    ticketTtlMs: 60000,
    /** |x|, |y|, |z| bound for a relayed pose (R2861①: the open world is 60 km across and 2 km deep, natural.ts) */
    coordLimit: 32768,
    emotes: ['wave', 'clap', 'cheer', 'jump'] as readonly string[],
    /** R326: how far the crosshair picks a friend to hit or trade with (m, from the feet; the room allows hitReachM) */
    hitPickM: 3.5,
    /** R326: a hit lands on one child at most once per this long, however many hit (no pile-on knock-out) */
    hitTakenGapMs: 500,
    /** R326: a hit only lands between children this close in height (m: a child on a roof cannot hit one below) */
    hitHeightM: 3,
    /** R326: a touch held this long and still on a classmate opens the trade (a short tap hits) */
    tradeHoldMs: 600,
    /** R326: after the pointer locks, "Esc frees the mouse" shows this long under the crosshair */
    escHintMs: 4000,
    /** R326: water and the shop counter answer the crosshair this far from the feet (m), along a ray of rayM */
    useReachM: 4.5,
    useRayM: 6,
    /** R326 play fighting: how far a hit reaches (m, between the two last poses: poses lag, so a little over arm's length) */
    hitReachM: 4.5,
    /** at most one hit per this long from one player */
    hitCooldownMs: 400
  }
} as const;
