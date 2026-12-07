// Canned server responses, shaped exactly like the Wire* interfaces in FunticoPhaserSDK.ts
// (snake_case room configs inside PascalCase envelopes, PascalCase prizes, camelCase Hall of Fame,
// the `Plaftorfm_Guid` typo, ...). All values are synthetic.
//
// They exercise the main mapping paths: voucher matching (eligible / not / null tier / spent
// voucher with count 0), pre-paid flags, free / currency / item / null tickets, external room
// pricing, prize maths (pool share with and without Percentage, per player, GameManagedReward = 0,
// null platform fee), leaderboard joins against the platform host, voucher-paid fee substitution,
// tournament aliasing, campaign status/star-rule parsing, and encrypted saved sessions.
// They do NOT reach every null/absent fallback or boundary in the core (e.g. every missing
// envelope, exact cache-TTL edges for each getter, metric-count limits): T2 proves that the
// generated builds behave like the source, not that the core's own edge cases are all covered.
import { json, text } from '../helpers/harness.mjs';
import { serverEncrypt, serverHmac, sessionKey } from '../helpers/crypto-oracle.mjs';

// ---- identity / config (synthetic) ------------------------------------------------------------

export const PUB = '11111111-2222-3333-4444-555555555555';
export const PRIV = 'TestPrivKey0123456789abcdefABCDEF';
export const API = 'https://rooms-api.test.invalid';
export const PLATFORM = 'https://platform-api.test.invalid';
export const PLATFORM_TOKEN = 'synthetic-platform-token';
export const JWT = 'synthetic.jwt.token';

export const USER_ID = 4242;       // SDK user id (UserData.UserId)
export const PLATFORM_ID = 1058;   // Funtico platform id
export const RIVAL_ID = 2077;

export function config(mod, extra = {}) {
  return {
    env: mod.FunticoEnvironment.STAGING,
    publicGameKey: PUB,
    privateGameKey: PRIV,
    apiBaseUrl: API,
    funticoApiBaseUrl: PLATFORM,
    ...extra,
  };
}

// ---- user -------------------------------------------------------------------------------------

export const USER = {
  Name: 'player_test', UserId: USER_ID, PlatformId: PLATFORM_ID, Level: 7, Rating: 1200,
  Experience: 350, ExperienceToLevel: 500, Coins: 1500, Diamonds: 300, SemiFinalTickets: 2,
  FinalTickets: 1, PrivateTickets: 0, KYCVerified: false, SoundsValue: 0.8, MusicValue: 0.5,
};

export const BALANCE = {
  Coins: 1500, Diamonds: 300, SemiFinalTickets: 2, FinalTickets: 1, PrivateTickets: 0, KYCVerified: false,
};

/** GET /User/vouchers - PascalCase envelope, snake_case entries. */
export const VOUCHERS = {
  Data: [
    { item_id: 9001, item_name: 'Contender Voucher', item_image: 'https://cdn.test.invalid/v-contender.png',
      tier: 0, play_count: 3, plays_required_to_activate: 3, count: 2 },
    { item_id: 9002, item_name: 'Challenger Voucher', item_image: 'https://cdn.test.invalid/v-challenger.png',
      tier: 1, play_count: 1, plays_required_to_activate: 5, count: 1 },
  ],
};

// ---- rooms ------------------------------------------------------------------------------------

export const TIERS = {
  data: [
    { name: 'Contender', image: 'https://cdn.test.invalid/t0.png', tier: 0, lowerBoundEntryFee: 0, upperBoundEntryFee: 250, hidden: false },
    { name: 'Challenger', image: 'https://cdn.test.invalid/t1.png', tier: 1, lowerBoundEntryFee: 251, upperBoundEntryFee: 1000, hidden: true },
  ],
};

const ITEM_GIFT = { id: 2521, image: 'https://cdn.test.invalid/gift.png', name: 'Gift Box' };

function roomConfig(overrides) {
  const base = {
    id: 'room-0000',
    type: 'singleplayer',
    version: 3,
    game_id: '304',
    size: 5,
    ticket: { type: 1, currency_amount: 250, item_id: null, item: null },
    prize_pool: { gpp: null, platform_fee: { type: 'platform_fee', value: 20, burn_percentage: 0 }, game_managed: null },
    leaderboard: { field: 'points', placement_mode: 'descending', type: 'local', claim_limit: 0, attempts: null, fn: null },
    prize_distribution: [],
    computed: { deposit_stake: 1250, stake: 1250, platform_fee: 250, burn: 0, platform_fee_per_ticket: 50 },
    details: {
      name: 'Room', description: 'A room', tier: 0, has_password: false, map_id: 1,
      cover_image: 'https://cdn.test.invalid/cover.png', terms_and_conditions: '', is_leaderboard_locked: false,
      is_play_button_visible: true, prize_pool_label: '1,000 TICO',
    },
    item_ids: [],
    reward_ids: [],
    matchmaking_configuration_name: 'default',
    updated_at: 1790000000000,
    settings: { Id: 0, IsActive: false, Settings: null },
  };
  return {
    ...base,
    ...overrides,
    details: { ...base.details, ...(overrides.details || {}) },
    computed: { ...base.computed, ...(overrides.computed || {}) },
  };
}

/** Currency room, Contender tier (voucher-eligible), 3 paid places incl. a GameManagedReward (worth 0). */
export const ROOM_A = roomConfig({
  id: 'room-aaaa-0001',
  details: { name: 'Bronze Arena', description: 'Five players, top three paid', tier: 0, has_password: false },
  prize_distribution: [
    { place: 1, xp: { base: 10, kyc: 12 }, prizes: [{ type: 'DepositStakePerPlayer', Currency: 1, Value: 750 }] },
    { place: 2, xp: { base: 5, kyc: 6 }, prizes: [
      { type: 'DepositStakePoolShare', Currency: 1, Value: 0, Percentage: 20 },
      { type: 'Reward', PrizeId: 2521, Amount: 1, Item: ITEM_GIFT },
    ] },
    { place: 3, xp: null, prizes: [{ type: 'GameManagedReward', Currency: 1, Value: 99 }] },
  ],
});

/** External free room, Champion tier, null optionals (size/description/has_password). Pre-paid. */
export const ROOM_B = roomConfig({
  id: 'room-bbbb-0002',
  type: 'external',
  size: null,
  ticket: { type: 0, currency_amount: 0, item_id: null, item: null },
  computed: { deposit_stake: 4000, stake: 4000, platform_fee: 400 },
  details: { name: 'Champion Cup', description: null, tier: 2, has_password: null },
  prize_distribution: [
    { place: 1, xp: { base: 50, kyc: 60 }, prizes: [{ type: 'GppPoolShare', Currency: 2, Value: 0, Percentage: 35 }] },
    { place: null, xp: null, prizes: [{ type: 'GppPerPlayer', Currency: 2, Value: 15 }] },
  ],
});

/** Multiplayer room with a null tier, an item ticket and a null prize_distribution. */
export const ROOM_C = roomConfig({
  id: 'room-cccc-0003',
  type: 'multiplayer',
  size: 2,
  ticket: { type: 2, currency_amount: 1, item_id: 9001, item: { id: 9001, image: 'https://cdn.test.invalid/v-contender.png', name: 'Contender Voucher' } },
  details: { name: 'Mystery Duel', description: '', tier: null, has_password: true },
  prize_distribution: null,
});

/**
 * Edge room (served only for roomType=4 and by id): null ticket type and amount, a voucher-eligible
 * tier, a DepositStakePoolShare prize WITHOUT a Percentage key, and a null platform-fee value.
 */
export const ROOM_D = roomConfig({
  id: 'room-dddd-0004',
  ticket: { type: null, currency_amount: null, item_id: null, item: null },
  prize_pool: { gpp: null, platform_fee: { type: 'platform_fee', value: null, burn_percentage: 0 }, game_managed: null },
  details: { name: 'Edge Room', description: 'Null ticket, no percentage', tier: 0, has_password: false },
  prize_distribution: [
    { place: 1, xp: { base: 1, kyc: 2 }, prizes: [{ type: 'DepositStakePoolShare', Currency: 1, Value: 0 }] },
  ],
});

/** A matching (tier 0) voucher that is already activated but has none left (count 0). */
export const VOUCHERS_SPENT = {
  Data: [
    { item_id: 9001, item_name: 'Contender Voucher', item_image: 'https://cdn.test.invalid/v-contender.png',
      tier: 0, play_count: 5, plays_required_to_activate: 3, count: 0 },
  ],
};

export const ROOMS_BY_ID = { [ROOM_A.id]: ROOM_A, [ROOM_B.id]: ROOM_B, [ROOM_C.id]: ROOM_C, [ROOM_D.id]: ROOM_D };

export const PREPAID = {
  data: [
    { id: ROOM_B.id, attempts_left: 1, participation_id: 'part-0001', game_session_id: null, community_id: null, voucher_used: false },
    { id: 'room-gone-0404', attempts_left: 2, participation_id: 'part-0002', game_session_id: 'sess-old-0001', community_id: null, voucher_used: true },
  ],
};

export const ROOMS_HISTORY = {
  data: [{ id: 'sess-0001', event_id: ROOM_A.id, score: 1234, place: 1 }],
  cursor: null,
};

export function gameSession(overrides = {}) {
  return {
    id: 'sess-0001', registered_at: '2026-09-29T11:00:00Z', started_at: '2026-09-29T11:01:00Z',
    match_id: null, score: 1234, scored_at: '2026-09-29T11:05:00Z', distributed_at: null, match_type: 0,
    game_id: '304', user_id: String(PLATFORM_ID), event_id: ROOM_A.id, leader: null, opponent_name: null,
    return_requested_at: null, returned_at: null, voucher_used: true,
    ...overrides,
  };
}

export const LEADERS = {
  state: 0,
  leaders: [
    { id: PLATFORM_ID, score: 1234, place: 1, prizes: [], finish_reason: 0, FinishReason: 0 },
    { id: RIVAL_ID, score: 900, place: 2, prizes: [], finish_reason: 0, FinishReason: 0 },
    { id: 3001, score: 10, place: 3, prizes: [], finish_reason: 3, FinishReason: 3 },
  ],
  items: [],
  match_id: null,
};

export const PLATFORM_USERS = [
  { id: PLATFORM_ID, name: 'player_test', avatar: { url: 'https://cdn.test.invalid/a1.png', type: 'static' }, border: { url: 'https://cdn.test.invalid/b1.png', type: 'static' } },
  { id: RIVAL_ID, name: 'rival_one', avatar: null, border: null },
];

// ---- special tournaments ----------------------------------------------------------------------

function tournament(guid, name) {
  return {
    Id: 0, Plaftorfm_Guid: guid, Name: name, Description: 'Weekly high score', EntryFee: 100,
    EntryFeeType: 2, EntryFeeItemId: null, EntryFeeItemName: null, EntryFeeItemImage: null,
    StartDate: '2026-09-28T00:00:00Z', EndDate: null, LeftSeconds: 3600, PlayerLimit: null,
    EntryLimit: 5, HavePassword: false, PrizePoolLabel: '500 TICO', GuaranteedPrizePoolUsd: 25,
    Gpp: null, GppLabel: null, ScoreMode: 'Best', ScoreType: 'Points', IsKycRequired: false,
    Settings: null, PracticeStartTime: null, PracticeEndTime: null, MinPlayerLevel: 1,
    MaxPlayerLevel: 99, SpecialTournamentsType: 0, FutureField: { nested: true },
  };
}

export const TOURNAMENT_ID = 'tour-aaaa-0001';
export const TOURNAMENTS = [tournament(TOURNAMENT_ID, 'Weekly Cup'), tournament('tour-bbbb-0002', 'Monthly Masters')];
export const TOURNAMENT_LIGHT = tournament(TOURNAMENT_ID, 'Weekly Cup');

function tournamentPlayer(place, points, name, funticoId, avatar) {
  return {
    Place: place, Points: points, Name: name, FunticoId: funticoId,
    UserId: `0000${funticoId}-aaaa-bbbb-cccc-000000000000`,
    user_avatar: avatar ? { url: avatar, type: 'static', name: null, description: null } : null,
    user_border: null, TimesPlayed: 3, BestTime: 0, PlatformAvatar: null, Community: null,
  };
}

export const TOURNAMENT_LEADERBOARD = {
  ...tournament(TOURNAMENT_ID, 'Weekly Cup'),
  Players: [
    tournamentPlayer(1, 5000, 'player_test', PLATFORM_ID, 'https://cdn.test.invalid/a1.png'),
    tournamentPlayer(2, 4200, 'rival_one', RIVAL_ID, null),
  ],
  CurrentPlayer: tournamentPlayer(1, 5000, 'player_test', PLATFORM_ID, 'https://cdn.test.invalid/a1.png'),
  TotalPlayers: 2,
};

export const COMMUNITIES = [
  { Uuid: 'community-0001', Name: 'Night Owls', Description: 'Late players', MembersCount: 12 },
];

export const ENTER = { TournamentScoreUuid: 'score-uuid-0001-aaaa', LocalTournamentUUID: 'local-uuid-0001-bbbb' };

export const TOURNAMENT_PRIZES = {
  Prizes: [
    { Uuid: 'prize-0001', Name: '1st place', Type: 'place', From: 1, To: 1,
      Prizes: [{ Name: 'Gift Box', Description: null, ImageUrl: 'https://cdn.test.invalid/gift.png', Amount: 1, Value_usd: 5 }] },
    { Uuid: 'prize-0002', Name: '2nd-5th place', Type: 'range', From: 2, To: 5,
      Prizes: [{ Name: 'TICO', Description: null, ImageUrl: 'https://cdn.test.invalid/tico.png', Amount: 50, Value_usd: null }] },
  ],
};

export const TOURNAMENT_HISTORY = {
  data: [
    { tournament_name: 'Weekly Cup', tournament_uuid: TOURNAMENT_ID, starts_at: '2026-09-21T00:00:00Z',
      ends_at: '2026-09-28T00:00:00Z', scored_at: '2026-09-22T10:00:00Z', is_finished: true, best_score: 4000,
      leaderboard_place: 3, entries_count: 2, max_entries: 5, game_id: 304, map_id: 1,
      prizes: [{ name: 'Gift Box', amount: 1, image_url: 'https://cdn.test.invalid/gift.png', is_redeemed: false }] },
    { tournament_name: 'Old Cup', tournament_uuid: 'tour-old-0000', starts_at: '2026-08-01T00:00:00Z',
      ends_at: '2026-08-08T00:00:00Z', scored_at: null, is_finished: true, best_score: null,
      leaderboard_place: null, entries_count: 0, max_entries: 5, game_id: 304, map_id: 2 },
  ],
  meta: { current_page: 1, last_page: 3, per_page: 10, total: 21, from: 1, to: 10, path: '/history' },
};

export const TOURNAMENT_RESULT_SERVER = { Score: 5000, Time: 0, XpReceive: 10, IcReceive: 5 };

// ---- hall of fame (camelCase) -----------------------------------------------------------------

export const HOF = {
  leaderboard: [
    { userId: USER_ID, funticoId: PLATFORM_ID, displayName: 'player_test', avatarUrl: 'https://cdn.test.invalid/a1.png',
      avatarType: 'static', avatarBorder: null, country: 'UA', rank: 1, totalPoints: 9000, gamesPlayed: 4,
      playedAt: '2026-09-01T10:00:00Z', borderType: null },
    { userId: 4343, funticoId: RIVAL_ID, displayName: 'rival_one', avatarUrl: null, avatarType: null,
      avatarBorder: null, country: null, rank: 2, totalPoints: 8000, gamesPlayed: 9, playedAt: null, borderType: 'gold' },
  ],
  currentPlayer: null,
  totalPlayers: 2,
  page: 1,
  limit: 10,
};

export const HOF_DISTRIBUTION = {
  items: [
    { place: 1, prizes: [{ type: 'Item', ItemId: 9001, Amount: 1, Item: { id: 9001, image: 'https://cdn.test.invalid/v.png', name: 'Voucher' } }] },
    { place: 11, endPlace: 20, range: '11-20', prizes: [{ type: 'GppPerPlayer', Currency: 2, Value: 10 }] },
  ],
};

// ---- campaign (PascalCase) --------------------------------------------------------------------

export const CAMPAIGN_AVAILABILITY = { IsAvailable: true, LevelCount: 4, MaxStars: 12 };

/** GET /Inventory: a stack, an infinity item with per-copy stats, and an entry with every nullable field null. */
export const INVENTORY_GAME = {
  Items: [
    {
      ItemId: 437, GameItemId: 'sg_shard_missile_hornet', Name: 'Blueprint Shard: Hornet Swarm', Description: null,
      ImageUrl: 'https://cdn.example/shard.png', Count: 3, UserItemIds: [9001, 9002, 9003],
      IsConsumable: true, IsInfinity: false, IsGameItem: true, IsSellable: false, Rarity: null,
      PropertiesJson: '{"game":{"type":"blueprint_shard","partId":"missile_hornet","forgeNeed":5}}',
      BaseStatsJson: null, Copies: [],
    },
    {
      ItemId: 435, GameItemId: 'sg_hull_test', Name: 'Test Hull', Description: 'An infinity item', ImageUrl: null,
      Count: 2, UserItemIds: [9010, 9011], IsConsumable: false, IsInfinity: true, IsGameItem: true, IsSellable: true,
      Rarity: 'Rare', PropertiesJson: 'not json', BaseStatsJson: '{ "power": 12 }',
      Copies: [{ UserItemId: 9010, StatsJson: '[{"key":"totalWins","value":4}]' }, { UserItemId: 9011, StatsJson: null }],
    },
    {
      ItemId: 439, GameItemId: null, Name: null, Description: null, ImageUrl: null, Count: 1, UserItemIds: null,
      IsConsumable: false, IsInfinity: false, IsGameItem: true, IsSellable: false, Rarity: null,
      PropertiesJson: null, BaseStatsJson: null, Copies: null,
    },
  ],
};

/** GET /Inventory?all=true: the same plus a platform-wide ticket stack. */
export const INVENTORY_ALL = {
  Items: [
    ...INVENTORY_GAME.Items,
    {
      ItemId: 8, GameItemId: 'final_ticket', Name: 'Finals Ticket', Description: null, ImageUrl: 'https://cdn.example/ticket.png',
      Count: 29, UserItemIds: Array.from({ length: 29 }, (_, i) => 5000 + i), IsConsumable: true, IsInfinity: false,
      IsGameItem: false, IsSellable: false, Rarity: 'Epic', PropertiesJson: null, BaseStatsJson: null, Copies: [],
    },
  ],
};

/** GET /Inventory/recipes: a recipe with {id}, one with every nullable field null, a fusion and a bare fusion. */
export const RECIPES = {
  Recipes: [
    {
      Key: 'blueprint', Name: 'Blueprint from 5 shards', HasId: true,
      Inputs: [{ Item: 'sg_shard_{id}', Amount: 5 }], Outputs: [{ Item: 'sg_bp_{id}', Amount: 1 }],
    },
    { Key: null, Name: null, HasId: null, Inputs: null, Outputs: [{ Item: null, Amount: null }] },
  ],
  Fusions: [
    {
      Key: 'rare_to_epic', Name: '4 Rare into a random Epic', Need: 4,
      Inputs: ['sg_module_a', 'sg_module_b'], Results: ['sg_module_c'],
    },
    { Key: 'bare', Name: null, Need: null, Inputs: null, Results: null },
  ],
};

/** POST /Inventory/craft -> 200: the blueprint of laser_pulse made from 5 shards. */
export const CRAFT_SUCCEEDED = {
  OperationId: 'c1a2b3c4-0000-4000-8000-000000000001', Status: 'Succeeded', Replayed: false,
  Burned: [{ GameItemId: 'sg_shard_laser_pulse', UserItemIds: [11, 12, 13, 14, 15] }],
  Granted: [{ GameItemId: 'sg_bp_laser_pulse', UserItemIds: [2001] }],
  Reason: null, Message: null,
};

/** POST /Inventory/fuse -> 200: 4 picked copies into one random result. */
export const FUSE_SUCCEEDED = {
  OperationId: 'c1a2b3c4-0000-4000-8000-000000000002', Status: 'Succeeded', Replayed: false,
  Burned: [{ GameItemId: 'sg_module_a', UserItemIds: [101, 102] }, { GameItemId: 'sg_module_b', UserItemIds: [103, 104] }],
  Granted: [{ GameItemId: 'sg_module_c', UserItemIds: [3001] }],
  Reason: null, Message: null,
};

// ---- ghost matchmaking (PascalCase) -----------------------------------------------------------

export const GHOST_MATCH_ID = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

/** GET /Ghost/pools: a run pool with a bound attribute, and a free pool whose Attributes came back null. */
export const GHOST_POOLS = {
  Pools: [
    {
      Key: 'arena', Name: 'Arena', Partition: 's1', HasRun: true, MaxWins: 10, MaxLosses: 3, MaxRounds: null, Rating: 1000,
      Attributes: [
        { Name: 'Round', Min: 1, Max: 13, Exact: true, Bind: 'Run.Round' },
        { Name: 'ShipSize', Min: 1, Max: 5, Exact: false, Bind: null },
      ],
    },
    { Key: 'duel', Name: 'Duel', Partition: 's1', HasRun: false, MaxWins: null, MaxLosses: null, MaxRounds: null, Rating: 1016, Attributes: null },
  ],
};

export function ghostRun(overrides = {}) {
  return {
    RunId: 'a1b2c3d4-0000-4000-8000-000000000001', Pool: 'arena', Partition: 's1', Status: 'Active',
    Round: 1, Fights: 0, Wins: 0, Losses: 0, Draws: 0, MaxWins: 10, MaxLosses: 3, MaxRounds: null,
    StartedAt: '2026-11-15T10:00:00Z', FinishedAt: null, ...overrides,
  };
}

export const GHOST_MATCH = {
  MatchId: GHOST_MATCH_ID, SnapshotId: 'b2c3d4e5-0000-4000-8000-000000000002',
  SnapshotJson: '{"v":1,"modules":["laser","shield"]}',
  SnapshotSha256: 'c1f1b4ce2d2c4f3a8b1e0d9c7a6b5e4f3d2c1b0a9e8d7c6b5a4f3e2d1c0b9a8f',
  IsBot: false, OwnerName: 'Rival', OwnerAvatarUrl: 'https://cdn.example/rival.png', OwnerBorderUrl: null,
  OwnerRating: 1008, PlayerRating: 1000, OpponentAttributes: { Round: 1, ShipSize: 3 }, Step: 'Close',
  ExpiresAt: '2026-11-15T10:15:00Z',
};

export const GHOST_REPORT = {
  MatchId: GHOST_MATCH_ID, Outcome: 'Win', PlayerRatingBefore: 1000, PlayerRatingAfter: 1016,
  OpponentRatingBefore: 1008, OpponentRatingAfter: 1000, Run: ghostRun({ Round: 2, Fights: 1, Wins: 1 }),
};

export const GHOST_SUMMARY = {
  Pool: 'arena', Partition: 's1', Rating: 1016, NewGhostWins: 2, NewGhostLosses: 1, NewGhostDraws: 0,
  GhostWins: 5, GhostLosses: 4, GhostDraws: 1,
};

export const GHOST_HISTORY = {
  Items: [
    {
      MatchId: GHOST_MATCH_ID, Role: 'Attacker', Outcome: 'Win', Expired: false, OpponentName: 'Rival', OpponentAvatarUrl: null,
      OpponentIsBot: false, RatingBefore: 1000, RatingAfter: 1016, Partition: 's1', CreatedAt: '2026-11-15T10:00:00Z', ClosedAt: '2026-11-15T10:03:00Z',
    },
    {
      MatchId: 'c3d4e5f6-0000-4000-8000-000000000003', Role: 'Defender', Outcome: null, Expired: true, OpponentName: null, OpponentAvatarUrl: null,
      OpponentIsBot: false, RatingBefore: 1016, RatingAfter: 1016, Partition: 's1', CreatedAt: '2026-11-15T09:00:00Z', ClosedAt: null,
    },
  ],
  Page: 1, Limit: 20, HasMore: false,
};

const ghostEntry = (Place, Name, Rating, IsMe = false) => ({
  Place, UserId: 5000 + Place, Name, AvatarUrl: null, Rating, Wins: 3, Losses: 1, Draws: 0, GhostWins: 2, GhostLosses: 2, GhostDraws: 0, IsMe,
});

/** GET /Ghost/leaderboard: page 1 of 2 with the player ranked off-page. */
export const GHOST_LEADERBOARD = {
  Pool: 'arena', Partition: 's1',
  Items: [ghostEntry(1, 'Rival', 1088), ghostEntry(2, null, 1040)],
  Me: ghostEntry(7, 'Tester', 1016, true),
  Page: 1, Limit: 2, HasMore: true,
};

// ---- community goals (PascalCase) -------------------------------------------------------------

export const GOAL_CHAIN_KEY = 'world-boss';
export const GOAL_ID = '5a6b7c8d-1e2f-4a3b-9c4d-5e6f7a8b9c0d';
export const NEXT_GOAL_ID = '6b7c8d9e-2f3a-4b4c-8d5e-6f7a8b9c0d1e';
export const GOAL_ATTEMPT_ID = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
export const GOAL_STRIKE_ID = '9d0e1f2a-5b6c-4d7e-8f9a-0b1c2d3e4f5a';

export function communityGoal(overrides = {}) {
  return {
    GoalId: GOAL_ID, Number: 3, Name: 'Warden', Status: 'Open', TargetValue: 2500000, CurrentValue: 700000, Progress: 0.28,
    MilestonesPassed: [0.25], OpenedAt: '2026-11-16T08:00:00Z', ClosedAt: null, ContributorCount: 41, StrikeCount: 128, ClosedBy: null,
    PayloadJson: '{"boss":"Warden","hull":2500000}', NextGoalId: null,
    // Brackets: a full one, one with null lists, and one the server sent without the optional fields.
    Rewards: [
      { Name: 'place1', Label: '#1', MaxPlace: 1, MaxPercentile: null, AnyContribution: false,
        Display: [{ Name: 'Plasma Core', Code: 'core_plasma', ImageUrl: 'https://cdn.example/core.png', Amount: 3 }] },
      { Name: 'top10', Label: null, MaxPlace: null, MaxPercentile: 10, AnyContribution: false, Display: null },
      { Name: 'all', AnyContribution: true, Display: [{ Name: 'Random part' }] },
    ],
    ...overrides,
  };
}

export const GOAL_ATTEMPT = {
  AttemptId: GOAL_ATTEMPT_ID, GoalId: GOAL_ID, Seed: 1234567, StartedAt: '2026-11-16T10:00:00Z', ExpiresAt: '2026-11-16T10:10:00Z',
  GoalValueAtStart: 700000, MilestonesAtStart: [0.25], StartData: '{"ship":"nova7"}',
};

/** GET /CommunityGoal/world-boss for a signed-in player; an array the server may omit comes back null. */
export const COMMUNITY_GOAL_STATE = {
  Chain: { Key: GOAL_CHAIN_KEY, Name: 'World Boss', Scoring: 'BestPerDay', FreeAttemptsPerDay: 3, MinAttemptSeconds: 15, AttemptTtlSeconds: 600, Milestones: [0.25, 0.5, 0.75] },
  Goal: communityGoal({ MilestonesPassed: null }),
  AwaitingNext: false,
  Me: {
    IsContributor: true, Score: 1500000, Place: 4, Contributed: 2200000, Best: 1500000, Attempts: 2, AttemptsUsedToday: 2, AttemptsLeftToday: 1,
    ResetsAt: '2026-11-17T00:00:00Z', OpenAttempt: null, FinalPlace: null, Bracket: null, RewardStatus: null, Rewards: null,
  },
  PollAfterSeconds: 5, ServerTime: '2026-11-16T10:00:00Z',
};

/** GET /CommunityGoal/goal/{id} of a settled goal: the player's bracket and what it paid (one delivered, one sparse queued). */
export const COMMUNITY_GOAL_SETTLED = {
  ...COMMUNITY_GOAL_STATE,
  Goal: communityGoal({ Status: 'Settled', ClosedAt: '2026-11-16T20:00:00Z', NextGoalId: NEXT_GOAL_ID, StrikeCount: 4210,
    ClosedBy: { Name: 'Ace', AvatarUrl: null, Accepted: 2833, IsMe: false } }),
  Me: {
    ...COMMUNITY_GOAL_STATE.Me, Place: 1, FinalPlace: 1, Bracket: 'place1', RewardStatus: 'Delivered',
    Rewards: [
      { Id: '7d8e9f0a-3b4c-4d5e-8f6a-7b8c9d0e1f2a', Source: 'CommunityGoal', RunId: 'goal-5a6b7c8d1e2f4a3b9c4d5e6f7a8b9c0d', Key: 'place1',
        Status: 'Delivered', Items: [{ ItemId: 442, GameItemId: 'plasma_core', Name: 'Plasma Core', ImageUrl: null, Amount: 1 }],
        CreatedAt: '2026-11-16T20:11:00Z', DeliveredAt: '2026-11-16T20:11:02Z' },
      { Id: '8e9f0a1b-4c5d-4e6f-9a7b-8c9d0e1f2a3b', Source: null, RunId: null, Key: null, Status: 'Queued', Items: null,
        CreatedAt: '2026-11-16T20:11:00Z', DeliveredAt: null },
    ],
  },
};

/** GET /CommunityGoal/world-boss/history: page 1 of 3 past goals. */
export const GOAL_HISTORY = {
  Items: [
    { GoalId: NEXT_GOAL_ID, Number: 4, Name: 'Leviathan', Status: 'Closed', TargetValue: 7500000, CurrentValue: 7600000,
      OpenedAt: '2026-11-16T20:00:00Z', ClosedAt: '2026-11-17T20:00:00Z', LifetimeSeconds: 86400, ContributorCount: 120, StrikeCount: 333, ClosedBy: null,
      PayloadJson: '{"boss":"Leviathan"}',
      Me: { IsContributor: false, Score: 0, Contributed: 0, Best: 0, Attempts: 0, Share: 0, FinalPlace: null, Bracket: null, RewardStatus: null } },
    { GoalId: GOAL_ID, Number: 3, Name: 'Warden', Status: 'Settled', TargetValue: 2500000, CurrentValue: 2500000,
      OpenedAt: '2026-11-16T08:00:00Z', ClosedAt: '2026-11-16T20:00:00Z', LifetimeSeconds: 43200, ContributorCount: 41, StrikeCount: 4210,
      ClosedBy: { Name: 'Ace', AvatarUrl: 'https://cdn.example/ace.png', Accepted: 2833, IsMe: true }, PayloadJson: '{"boss":"Warden"}',
      Me: { IsContributor: true, Score: 1500000, Contributed: 2200000, Best: 1500000, Attempts: 2, Share: 0.88, FinalPlace: 1, Bracket: 'place1', RewardStatus: 'Delivered' } },
  ],
  Total: 3, Page: 1, Limit: 2, HasMore: true,
};

export const COMMUNITY_GOAL_LIVE = {
  GoalId: GOAL_ID, Number: 3, Status: 'Open', TargetValue: 2500000, CurrentValue: 701500, Progress: 0.2806, MilestonesPassed: [0.25],
  ContributorCount: 42, StrikeCount: 129, NextGoalId: null, PollAfterSeconds: 7, ServerTime: '2026-11-16T10:00:05Z',
};

export const GOAL_ATTEMPT_START = { Attempt: GOAL_ATTEMPT, Resumed: false, Goal: communityGoal(), AttemptsLeftToday: 0, ResetsAt: '2026-11-17T00:00:00Z' };

export const GOAL_ATTEMPT_RESULT = {
  AttemptId: GOAL_ATTEMPT_ID, GoalId: GOAL_ID, Replayed: false, Reported: 5000000, Accepted: 1500000, Capped: true,
  ValueBefore: 700000, ValueAfter: 2200000, TargetValue: 2500000, MilestonesCrossed: [0.5, 0.75], GoalStatus: 'Open',
  GoalClosed: false, ClosedByMe: false, NextGoalId: null, Score: 1500000, ScoreImproved: true, Best: 1500000, IsNewBest: true, Place: 1,
  AttemptsLeftToday: 0, ResetsAt: '2026-11-17T00:00:00Z',
};

const goalEntry = (Place, Name, Score, IsMe = false) => ({ Place, UserId: 6000 + Place, Name, AvatarUrl: null, Score, Contributed: Score, Best: Score / 2,
  BestStrikeId: Place === 1 ? GOAL_STRIKE_ID : null, Attempts: 3, IsMe });

/** GET /CommunityGoal/goal/{id}/strike/{strikeId}: the leader's best strike with the game's data. */
export const GOAL_STRIKE = {
  StrikeId: GOAL_STRIKE_ID, GoalId: GOAL_ID, Name: 'Rival', AvatarUrl: 'https://cdn.example/rival.png', Accepted: 1050000,
  CompletedAt: '2026-11-16T09:30:00Z', StrikeData: '{"build":["gauss","gauss"],"seed":42}', IsMe: false,
};

/** GET /CommunityGoal/goal/{id}/leaderboard: page 1 of many, the player 4th with the rows around. */
export const GOAL_LEADERBOARD = {
  GoalId: GOAL_ID,
  Items: [goalEntry(1, 'Rival', 2100000), goalEntry(2, null, 1800000)],
  Me: goalEntry(4, 'Tester', 1500000, true),
  Around: [goalEntry(2, null, 1800000), goalEntry(3, 'Ace', 1600000), goalEntry(4, 'Tester', 1500000, true)],
  Total: 42, Page: 1, Limit: 2, HasMore: true,
};

/** GET /Rewards/recent: a delivered random drop, an empty draw, a queued event reward with nulls. */
export const RECENT_REWARDS = {
  Rewards: [
    {
      Id: 'e1e1e1e1-0000-4000-8000-000000000001', Source: 'Room', RunId: 'session-77', Key: 'sg_run_loot', Status: 'Delivered',
      Items: [{ ItemId: 442, GameItemId: 'sg_module_laser_helios', Name: 'Helios Beam Cutter', ImageUrl: 'https://cdn/442.png', Amount: 1 }],
      CreatedAt: '2026-11-16T10:00:00Z', DeliveredAt: '2026-11-16T10:00:01Z',
    },
    {
      Id: 'e1e1e1e1-0000-4000-8000-000000000002', Source: 'Room', RunId: 'session-77', Key: 'sg_run_loot', Status: 'Empty',
      Items: [], CreatedAt: '2026-11-16T10:00:00Z', DeliveredAt: null,
    },
    {
      Id: 'e1e1e1e1-0000-4000-8000-000000000003', Source: 'Campaign', RunId: 'campaign-level-1', Key: 'sg_campaign_core', Status: 'Queued',
      Items: null, CreatedAt: '2026-11-16T09:00:00Z', DeliveredAt: null,
    },
    {
      Id: 'e1e1e1e1-0000-4000-8000-000000000004', Source: null, RunId: null, Key: null, Status: null,
      Items: [{ ItemId: 436, GameItemId: null, Name: null, ImageUrl: null, Amount: null }],
      CreatedAt: '2026-11-16T08:00:00Z', DeliveredAt: null,
    },
  ],
};

const STAR_RULES = JSON.stringify({
  Win: [{ Metric: 'score', Op: '>=', Value: 100 }],
  Stars: [
    { Star: 1, Conditions: [{ Metric: 'score', Op: '>=', Value: 100 }] },
    { Star: 2, Conditions: [{ Metric: 'score', Op: '>=', Value: 500 }] },
    { Star: 3, Conditions: [{ Metric: 'score', Op: '>=', Value: 1000 }, { Metric: 'deaths', Op: '==', Value: 0 }] },
  ],
});

function reward(type, amount, requiredStars, extra = {}) {
  return { Type: type, Amount: amount, ItemId: null, RequiredStars: requiredStars, Name: null, ImageUrl: null, ...extra };
}

export const CAMPAIGN_LEVELS = {
  IsAvailable: true, TotalLevels: 4, CompletedLevels: 1, TotalStarsEarned: 2, MaxStars: 12,
  Levels: [
    { LevelId: 'level-0001', Order: 1, Name: 'Meadow', Description: 'Tutorial', Status: 2, BestStars: 2,
      BestMetrics: { score: 640, deaths: 1 }, LevelJsonData: JSON.stringify({ enemies: 3, timeLimit: 60 }),
      StarRulesJson: STAR_RULES, MinDurationSeconds: 10, ConfigVersion: 2,
      Rewards: [reward('Coins', 100, 1), reward('Item', 1, 3, { ItemId: 9001, Name: 'Voucher', ImageUrl: 'https://cdn.test.invalid/v.png' })],
      CompletedAt: '2026-09-20T08:00:00Z' },
    { LevelId: 'level-0002', Order: 2, Name: 'Swamp', Description: null, Status: 1, BestStars: 0,
      BestMetrics: null, LevelJsonData: '{"enemies": 5,', StarRulesJson: 'definitely not json',
      MinDurationSeconds: 15, ConfigVersion: 1, Rewards: [], CompletedAt: null },
    { LevelId: 'level-0003', Order: 3, Name: 'Cave', Description: null, Status: 0, BestStars: 0,
      BestMetrics: null, LevelJsonData: null, StarRulesJson: null, MinDurationSeconds: 20, ConfigVersion: 1,
      Rewards: [reward('Tico', 5, 1)], CompletedAt: null },
    { LevelId: 'level-0004', Order: 4, Name: 'Peak', Description: 'Finale', Status: 1, BestStars: 0,
      BestMetrics: {}, LevelJsonData: '[]', StarRulesJson: '42', MinDurationSeconds: 30, ConfigVersion: 4,
      Rewards: null, CompletedAt: null },
  ],
};

export const CAMPAIGN_COMPLETION = {
  IsWin: true, Stars: 3, BestStars: 3, IsNewBest: true, LevelCompletedFirstTime: true,
  UnlockedLevelId: 'level-0003', Rewards: [reward('Coins', 100, 1), reward('Tico', 2, 3)], RewardsGranted: true,
  TotalLevels: 5, CompletedLevels: 2, TotalStarsEarned: 5, MaxStars: 15,
};

export function campaignStart(levelId, n = 1) {
  return {
    AttemptId: `attempt-${String(n).padStart(4, '0')}-${levelId}`,
    LevelId: levelId,
    ConfigVersion: 2,
    StartedAt: '2026-09-29T12:00:00Z',
  };
}

// ---- saved sessions (encrypted with the backend scheme) ---------------------------------------

export const SAVED_STATE = JSON.stringify({ level: 3, hp: 72, inventory: ['sword', 'potion'], note: 'Привіт' });
export const SAVED_EVENT_ID = ROOM_A.id;
const SAVED_DATA = serverEncrypt(SAVED_STATE, sessionKey(USER_ID, PRIV));

export const SAVED_SESSION = {
  Id: 'db-session-0001', SessionId: SAVED_EVENT_ID, SaveSessionId: 'sess-0001', GameType: 4,
  ReconnectTime: 120, Data: SAVED_DATA, Hash: serverHmac(SAVED_DATA, SAVED_EVENT_ID),
};

// ---- quests and loadout -----------------------------------------------------------------------

export const QUEST_GRANT_ID = '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';

/** A completion not shown yet; Title and Rewards may come back null. */
export const QUEST_GRANT = {
  Id: QUEST_GRANT_ID, QuestId: 'rank_recruit', Board: 'rank', Period: 'life', Title: 'Recruit', State: 'Claimed',
  CompletedAt: '2026-12-04T10:00:00Z', Rewards: [{ Type: null, Amount: 1, ItemId: null, Name: 'Recruit title' }], Delivery: 'Pending',
};

/** GET /Quests: today's orders, a rank track, a sparse list quest. */
export const QUESTS_STATE = {
  ServerTime: '2026-12-04T10:00:05Z',
  Boards: [
    {
      Key: 'daily', Kind: 'rotating', Title: 'Daily orders', Period: 'd20261204', NextResetAt: '2026-12-05T00:00:00Z',
      CurrentTier: null, NextTier: null, Data: { icon: 'orders' },
      Quests: [
        { Id: 'daily_strike', Board: 'daily', Title: 'Strike the boss', Text: null, Have: 1, Need: 1, State: 'Claimed', Period: 'd20261204',
          CompletedAt: '2026-12-04T10:00:00Z', Manual: false, Rewards: [], Data: null },
        { Id: 'daily_arena', Board: 'daily', Title: 'Win 5 arena fights', Text: 'Any pool', Have: 2, Need: 5, State: 'Active', Period: 'd20261204',
          CompletedAt: null, Manual: false, Rewards: null, Data: { order: 2 } },
      ],
    },
    {
      Key: 'rank', Kind: 'track', Title: null, Period: null, NextResetAt: null, CurrentTier: 'rank_recruit', NextTier: 'rank_regular', Data: null,
      Quests: [
        { Id: 'rank_hunter', Board: 'rank', Have: 3, Need: 3, State: 'Claimable', Period: 'life', Manual: true,
          Rewards: [{ Type: 'paint', Amount: 1, ItemId: 901 }, { Type: 'cosmetic', Amount: 1, ItemId: null, Name: 'Pathfinder', Code: 'paint_pathfinder', AlreadyOwned: true }] },
      ],
    },
  ],
  Metrics: { orders_done: 1, arena_wins_today: 2 },
  NewGrants: [QUEST_GRANT],
};

export const PURCHASE_ID = 'd3b7c1a2-5e4f-4a6b-9c8d-0e1f2a3b4c5d';

/** One purchase: a delivered pack with a reward row, then sparse ones with nulls. */
export const PURCHASE = {
  PurchaseId: PURCHASE_ID, ProductKey: 'starter_pack', Status: 'Delivered', RunId: 'run-0001', Price: '100', BalanceAfter: '412.5', FailureReason: null,
  Rewards: [{
    Id: 'f2f2f2f2-0000-4000-8000-000000000001', Source: 'Purchase', RunId: 'purchase-0001', Key: 'iap_starter', Status: 'Delivered',
    Items: [{ ItemId: 561, GameItemId: null, Name: 'Laser module', ImageUrl: null, Amount: 1 }],
    CreatedAt: '2026-12-07T15:00:01Z', DeliveredAt: '2026-12-07T15:00:02Z', Delayed: false, RetryAt: null,
  }],
  CreatedAt: '2026-12-07T15:00:00Z', ChargedAt: '2026-12-07T15:00:01Z', DeliveredAt: '2026-12-07T15:00:02Z', RefundedAt: null,
};

/** GET /Purchases/products: a limited pack, an unpriced one with sparse fields. */
export const PURCHASE_PRODUCTS = {
  Products: [
    {
      Key: 'starter_pack', Name: 'Starter pack', Description: 'Three modules to begin with', ImageUrl: 'https://cdn/starter.png', Price: '100',
      Currency: 'PLAYR', Available: true, MaxPerPlayer: 1, Purchased: 0, MaxPerRun: null, PurchasedThisRun: 0, GrantedByGame: false,
      Rewards: [{ Type: 'Item', Amount: 1, ItemId: 561, Name: 'Laser module', ImageUrl: null, IsShard: true, Quantity: 5, RequiredStars: 0 }],
    },
    { Key: 'extra_reroll', Name: 'Extra reroll', Description: null, ImageUrl: null, Price: '5', Currency: 'PLAYR', Available: false, MaxPerPlayer: null, Purchased: 7, MaxPerRun: 3, PurchasedThisRun: 3, GrantedByGame: true, Rewards: [] },
    { Key: 'big_pack', Name: null, Price: null, Currency: 'PLAYR', Available: false, MaxPerPlayer: null, Purchased: 2, Rewards: null },
  ],
};

/** GET /Loadout: a paint worn, a banner cosmetic worn, a trail slot with nothing owned, a null entry; owned cosmetics. */
export const LOADOUT = {
  Slots: [
    { Slot: 'paint', ItemId: 900, Owned: [900, 901], Code: null, OwnedCodes: ['paint_pathfinder'] },
    { Slot: 'banner', ItemId: null, Owned: null, Code: 'banner_vanguard', OwnedCodes: ['banner_vanguard'] },
    { Slot: 'trail', ItemId: null, Owned: null },
    null,
  ],
  Cosmetics: [
    { Code: 'paint_pathfinder', Slot: 'paint', Source: 'quest', SourceRef: 'rank_hunter', GrantedAt: '2026-12-05T09:00:00Z' },
    { Code: 'banner_vanguard', Slot: 'banner', Source: 'admin', GrantedAt: '2026-12-05T09:30:00Z' },
    null,
  ],
};

/** GET /Cosmetics/catalog: the game's enabled cosmetics, one without Name/Rarity, a null entry. */
export const COSMETIC_CATALOG = {
  Cosmetics: [
    { Code: 'paint_pathfinder', Slot: 'paint', Name: 'Pathfinder', Rarity: 'Rare' },
    { Code: 'banner_vanguard', Slot: 'banner' },
    null,
  ],
};

// ---- default routes ---------------------------------------------------------------------------

/** Per-key default responders; scenarios override individual keys with ctx.route(). */
export function defaultRoutes() {
  return {
    'POST /Auth/funtico-auth': req => req.json && req.json.Token === PLATFORM_TOKEN
      ? json({ Token: JWT, UserId: USER_ID })
      : text('Invalid platform token', 401),

    'GET /User/get-full-data': json(USER),
    'GET /User/get-balance': json(BALANCE),
    'GET /User/vouchers': json(VOUCHERS),
    'POST /User/complete-practice': text('"Success"'),

    'GET /Rooms/tiers': json(TIERS),
    'GET /Rooms/get-rooms': req => {
      const roomType = req.url.searchParams.get('roomType');
      if (roomType === '0') return json({ Data: [ROOM_A, ROOM_B, ROOM_C], Cursor: 'cursor-0001' });
      if (roomType === '1') return json({ Data: [ROOM_C], Cursor: null });
      if (roomType === '2') return json({ Data: [], Cursor: null });
      if (roomType === '4') return json({ Data: [ROOM_D], Cursor: null });
      return json({ Cursor: null }); // no Data key at all
    },
    'GET /Rooms/get-room': req => {
      const room = ROOMS_BY_ID[req.url.searchParams.get('roomId')];
      return room ? json(room) : text('Room not found', 404);
    },
    'GET /Rooms/get-room-public': req => {
      const room = ROOMS_BY_ID[req.url.searchParams.get('id')];
      return room ? json(room) : text('Room not found', 404);
    },
    'GET /Rooms/game-settings': json({ difficulty: 'hard', seed: 7, modifiers: ['fog'] }),
    'GET /Rooms/pre-paid': json(PREPAID),
    'GET /Rooms/history': json(ROOMS_HISTORY),
    'GET /Rooms/get-history': req => req.url.searchParams.get('withEvent') === 'true'
      ? json({ game_session: gameSession(), event: ROOM_A })
      : json({ game_session: gameSession() }),
    'GET /Rooms/leaders': json(LEADERS),
    'GET /api/v1/web/users': req => {
      if (!req.headers || req.headers.Authorization !== `Bearer ${PLATFORM_TOKEN}`) return text('Unauthorized', 401);
      const ids = req.url.searchParams.getAll('ids[]').map(Number);
      return json({ data: PLATFORM_USERS.filter(u => ids.includes(u.id)) });
    },
    'POST /Rooms/join-room': req => {
      const room = req.json.tournamentId;
      if (room === ROOM_B.id) return json({ id: 'join-0002', game_session_id_or_match_id: 'sess-existing-0002', lobby_quote: null });
      if (room === ROOM_C.id) return json({ id: 'join-0003', game_session_id_or_match_id: '   ', lobby_quote: null });
      if (room === 'room-full-0009') return text('Room is full', 409);
      return json({ id: 'join-0001', game_session_id_or_match_id: null, lobby_quote: { id: 'quote-0001-abcd', exp: '2026-09-29T12:05:00Z' } });
    },
    'POST /Rooms/start-room-sp': req => json({
      id: `sess-from-${req.url.searchParams.get('sessionOrMatchId')}`,
      game_session_id_or_match_id: null,
      lobby_quote: null,
    }),
    'POST /Rooms/end-room-sp': json({ Success: true, Place: 1, Reward: 750 }),

    'GET /SpecialTournaments/all-tournaments': json(TOURNAMENTS),
    'GET /SpecialTournaments/light-tournament-details': json(TOURNAMENT_LIGHT),
    'GET /SpecialTournaments/get-special-tournament-leaderboard': json(TOURNAMENT_LEADERBOARD),
    'GET /SpecialTournaments/get-tournaments-communities': json(COMMUNITIES),
    'GET /SpecialTournaments/join-tournament': text('Success, now you can play'),
    'GET /SpecialTournaments/enter-tournament': json(ENTER),
    'GET /SpecialTournaments/get-prizes': json(TOURNAMENT_PRIZES),
    'GET /SpecialTournaments/history': json(TOURNAMENT_HISTORY),
    'POST /SpecialTournaments/result-tournament': json(TOURNAMENT_RESULT_SERVER),
    'POST /SpecialTournaments/result-tournament-client': json(true),

    'GET /HallOfFame/global': json(HOF),
    'GET /HallOfFame/monthly': json({ ...HOF, currentPlayer: HOF.leaderboard[0] }),
    'GET /HallOfFame/distribution': json(HOF_DISTRIBUTION),

    'GET /Campaign/availability': json(CAMPAIGN_AVAILABILITY),
    'GET /Campaign/levels': json(CAMPAIGN_LEVELS),
    'POST /Campaign/start-level': (req, state) => {
      state.attempts = (state.attempts || 0) + 1;
      return json(campaignStart(req.url.searchParams.get('levelId'), state.attempts));
    },
    'POST /Campaign/complete-level': json(CAMPAIGN_COMPLETION),

    'GET /Inventory': req => json(req.url.searchParams.get('all') === 'true' ? INVENTORY_ALL : INVENTORY_GAME),
    'GET /Inventory/recipes': json(RECIPES),
    'POST /Inventory/craft': json(CRAFT_SUCCEEDED),
    'POST /Inventory/fuse': json(FUSE_SUCCEEDED),
    'GET /Rewards/recent': json(RECENT_REWARDS),

    'GET /Ghost/pools': json(GHOST_POOLS),
    'GET /Ghost/run': json({ Run: ghostRun(), OpenMatch: { ...GHOST_MATCH, OpponentAttributes: null } }),
    'POST /Ghost/run/start': json({ Run: ghostRun(), OpenMatch: null }),
    'POST /Ghost/run/abandon': json({ Run: ghostRun({ Status: 'Abandoned', FinishedAt: '2026-11-15T10:20:00Z' }), OpenMatch: null }),
    'POST /Ghost/find': req => json({
      Match: GHOST_MATCH,
      Run: req.json.Pool === 'arena' ? ghostRun() : null,
      UploadedSnapshotId: req.json.Snapshot ? 'd4e5f6a7-0000-4000-8000-000000000004' : null,
    }),
    'POST /Ghost/upload': json({ SnapshotId: 'd4e5f6a7-0000-4000-8000-000000000004', Sha256: 'ab'.repeat(32), Partition: 's1' }),
    'POST /Ghost/report': json(GHOST_REPORT),
    'GET /Ghost/report-summary': json(GHOST_SUMMARY),
    'GET /Ghost/history': json(GHOST_HISTORY),
    'GET /Ghost/leaderboard': json(GHOST_LEADERBOARD),

    [`GET /CommunityGoal/${GOAL_CHAIN_KEY}`]: json(COMMUNITY_GOAL_STATE),
    [`GET /CommunityGoal/goal/${GOAL_ID}`]: json({ ...COMMUNITY_GOAL_STATE, Me: null }),
    [`GET /CommunityGoal/goal/${GOAL_ID}/live`]: json(COMMUNITY_GOAL_LIVE),
    [`GET /CommunityGoal/goal/${GOAL_ID}/leaderboard`]: json(GOAL_LEADERBOARD),
    [`GET /CommunityGoal/${GOAL_CHAIN_KEY}/history`]: json(GOAL_HISTORY),
    [`GET /CommunityGoal/goal/${GOAL_ID}/strike/${GOAL_STRIKE_ID}`]: json(GOAL_STRIKE),
    'POST /CommunityGoal/attempt/start': json(GOAL_ATTEMPT_START),
    'POST /CommunityGoal/attempt/complete': json(GOAL_ATTEMPT_RESULT),

    'GET /Quests': json(QUESTS_STATE),
    'POST /Quests/claim': json({ Grant: { ...QUEST_GRANT, QuestId: 'rank_hunter', State: 'Claimed', Title: null, Rewards: null, Delivery: null } }),
    'POST /Quests/ack': req => json({ Acknowledged: req.json.Ids.length }),
    'POST /Quests/fact': json({ Accepted: 1, Dropped: 1, Completed: ['daily_lasers'] }),
    'GET /Purchases/products': json(PURCHASE_PRODUCTS),
    'POST /Purchases/buy': json(PURCHASE),
    'GET /Purchases/history': json({ Purchases: [PURCHASE, { PurchaseId: 'd3b7c1a2-0000-4000-8000-000000000002', Status: 'Refunded', Rewards: null, CreatedAt: '2026-12-06T10:00:00Z' }] }),
    [`GET /Purchases/${PURCHASE_ID}`]: json(PURCHASE),
    'GET /Loadout': json(LOADOUT),
    'PUT /Loadout': req => json({ Slots: [{ Slot: req.json.Slot, ItemId: req.json.ItemId, Owned: [901], Code: req.json.Code ?? null, OwnedCodes: ['paint_pathfinder'] }] }),
    'POST /Loadout/players': req => json({ Players: [...req.json.UserIds.map(id => ({ UserId: id, Worn: id === 4242 ? { paint: 900 } : null, ...(id === 4242 ? { WornCodes: { banner: 'banner_vanguard' } } : {}) })), null] }),
    'GET /Cosmetics/catalog': json(COSMETIC_CATALOG),

    'GET /Session/any-unfinished-sessions': json({ SavedSessions: [SAVED_SESSION] }),
    'GET /Session/reconnect-to-session': json(SAVED_SESSION),
    'POST /Session/create-session': req => json({
      Id: 'db-session-0002', SessionId: req.json.SessionId, SaveSessionId: req.json.SaveSessionId,
      GameType: req.json.GameType, ReconnectTime: 0, Data: req.json.Data, Hash: req.json.Hash,
    }),
    'POST /Session/update-session': json(true),
    'POST /Session/create-server-session': json(true),
    'GET /Session/server-session-user-leave': json(true),
    'GET /Session/close-server-session': json(true),
    'POST /Rooms/end-room-all-users': json(true),
  };
}
