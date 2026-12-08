// Scripted scenarios for the differential test (T2). Each one is run, unchanged, against the
// oracle (original TS), the ESM dist and the UMD dist; their request logs and traces must match.
//
// Every public member of every exported SDK class must be called (through ctx.sdk / ctx.SDK /
// ctx.cls) by at least one scenario - the coverage guard in t2 enforces that from the source AST.
// The ctx.check() spot checks prove the interesting paths really executed (a differential test
// alone would also pass if every implementation bailed out early in the same way).
import { json, text, networkError } from '../helpers/harness.mjs';
import { serverEncrypt, serverDecrypt, serverHmac, payloadAesKey, payloadHmacKey, practiceAesKey } from '../helpers/crypto-oracle.mjs';
import {
  PUB, PRIV, API, PLATFORM_TOKEN, JWT, USER_ID, PLATFORM_ID, RIVAL_ID, config,
  BALANCE, ROOM_A, ROOM_B, ROOM_C, ROOM_D, VOUCHERS, VOUCHERS_SPENT, LEADERS, TOURNAMENT_ID, TOURNAMENT_LEADERBOARD, TOURNAMENT_HISTORY,
  CAMPAIGN_LEVELS, SAVED_STATE, SAVED_SESSION, gameSession, GHOST_MATCH_ID, GHOST_POOLS, GHOST_MATCH, GHOST_REPORT, ghostRun,
  GOAL_CHAIN_KEY, GOAL_ID, NEXT_GOAL_ID, GOAL_ATTEMPT_ID, GOAL_ATTEMPT, GOAL_ATTEMPT_START, COMMUNITY_GOAL_LIVE, communityGoal,
  COMMUNITY_GOAL_SETTLED, GOAL_STRIKE_ID, QUEST_GRANT_ID, QUEST_GRANT, PURCHASE_ID, PURCHASE,
} from './wire.mjs';

const tokenConfig = (mod, extra) => config(mod, { userToken: PLATFORM_TOKEN, ...extra });
const lastRequest = ctx => ctx.requests[ctx.requests.length - 1];
const lastBody = ctx => JSON.parse(lastRequest(ctx).body);

export const SCENARIOS = [
  // -------------------------------------------------------------------------------------------
  {
    name: 'Initialize with a token: auth, profile preload, accessors, cache hits, re-auth',
    async run(ctx) {
      const { mod } = ctx;
      ctx.record('Instance is a singleton', ctx.SDK.Instance === ctx.SDK.Instance);
      await ctx.call('CanAffordFromCache', mod.EntryFeeType.IC, 1); // no balance yet -> false
      await ctx.call('GetCachedUserData');
      await ctx.call('GetCachedBalance');
      await ctx.call('GetCachedVouchers');

      await ctx.call('Initialize', tokenConfig(mod));
      ctx.expectRequests(4, 'auth + 3 preloads');
      ctx.check(ctx.requests[0].url === `${API}/Auth/funtico-auth`, 'auth goes first');

      await ctx.call('getPlatformToken');
      ctx.check((await ctx.call('getUserToken')) === JWT, 'JWT stored');
      const user = await ctx.call('GetCachedUserData');
      ctx.check(user && user.UserId === USER_ID, 'user data preloaded');
      await ctx.call('GetCachedBalance');
      const vouchers = await ctx.call('GetCachedVouchers');
      ctx.check(vouchers && vouchers.length === 2 && vouchers[0].PlaysRequiredToActivate === 3, 'vouchers mapped');

      await ctx.call('GetUserData');
      await ctx.call('GetBalance');
      await ctx.call('GetVouchers');
      ctx.expectRequests(4, 'cached getters make no request');

      await ctx.call('Authentication', 'wrong-token');
      ctx.check(/Invalid platform token/.test(ctx.lastError()?.message), 'auth failure surfaces the body');
      await ctx.call('getUserToken');
      await ctx.call('Authentication', PLATFORM_TOKEN);
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Initialize without a token and default hosts per environment',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', { env: mod.FunticoEnvironment.STAGING, publicGameKey: PUB, privateGameKey: PRIV });
      ctx.expectRequests(0, 'no token -> no request');
      await ctx.call('getUserToken');
      await ctx.call('getPlatformToken');
      await ctx.call('GetUserData', false);
      ctx.check(/not authenticated/.test(ctx.lastError()?.message), 'unauthenticated call rejected');
      await ctx.call('GetCampaignAvailability', false); // anonymous, allowed
      await ctx.call('Authentication', PLATFORM_TOKEN);
      await ctx.call('GetBalance', false);
      ctx.check(ctx.requests.every(r => r.url.startsWith('https://funtico-sdk-staging.azurewebsites.net/')), 'staging host');

      ctx.resetSingleton();
      await ctx.call('Initialize', { env: mod.FunticoEnvironment.PROD, publicGameKey: PUB, privateGameKey: PRIV, userToken: PLATFORM_TOKEN });
      await ctx.call('GetLeaderboard', ROOM_A.id, 'sess-0001');
      ctx.check(ctx.requests.some(r => r.url.startsWith('https://funtico-sdk.azurewebsites.net/Auth/')), 'prod game host');
      ctx.check(ctx.requests.some(r => r.url.startsWith('https://api.funtico.com/api/v1/web/users')), 'prod platform host');

      ctx.resetSingleton();
      await ctx.call('Initialize', { env: mod.FunticoEnvironment.STAGING, publicGameKey: PUB, privateGameKey: PRIV, userToken: PLATFORM_TOKEN, apiBaseUrl: API });
      await ctx.call('GetLeaderboard', ROOM_A.id, 'sess-0001');
      ctx.check(ctx.requests.some(r => r.url.startsWith('https://staging.api.funtico.com/api/v1/web/users')), 'staging platform host');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Cache TTL and affordability for every entry fee type',
    routes: {
      'GET /User/get-balance': (req, state) => {
        state.balanceCalls = (state.balanceCalls || 0) + 1;
        return json({ ...BALANCE, Coins: 1000 + 500 * state.balanceCalls });
      },
    },
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod, { cacheTTL: 1000 }));
      await ctx.call('GetUserData');
      ctx.advance(999);
      await ctx.call('GetUserData');
      ctx.expectRequests(4, 'still cached at TTL-1ms');
      ctx.advance(1);
      await ctx.call('GetUserData');
      ctx.expectRequests(5, 'refetched at TTL');
      await ctx.call('GetBalance', true); // shared expiry was just renewed -> cached
      await ctx.call('GetBalance', false);
      await ctx.call('GetVouchers', true);
      await ctx.call('GetVouchers', false);

      const cases = [
        ['IC', 2500], ['IC', 2501], ['Tico', 300], ['Tico', 301], ['SemifinalsTickets', 2],
        ['SemifinalsTickets', 3], ['FinalTickets', 1], ['FinalTickets', 2], ['PrivateTickets', 0],
        ['PrivateTickets', 1], ['Free', 1e9], ['InventoryItem', 1],
      ];
      for (const [name, amount] of cases) {
        await ctx.call('CanAffordFromCache', mod.EntryFeeType[name], amount);
        await ctx.call('CanAfford', mod.EntryFeeType[name], amount);
      }
      await ctx.call('CanAfford', 99, 0);
      await ctx.call('CanAffordFromCache', 99, 0);
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Rooms: tiers, list mapping, vouchers, pre-paid, single/public room, prize pools, tier lookup, history',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));

      ctx.check((await ctx.call('GetTierByEventId', ROOM_B.id)) === mod.RoomTier.Champion, 'tier via implicit GetRooms');
      const n = ctx.requests.length;
      await ctx.call('GetTierByEventId', 'room-unknown');
      ctx.expectRequests(n, 'tier lookup served from last rooms list');

      await ctx.call('GetTiers');
      const rooms = await ctx.call('GetRooms');
      ctx.check(rooms.length === 3, 'three rooms');
      ctx.check(rooms[0].UserCanJoinWithVoucher === true && rooms[0].Voucher.ItemId === 9001, 'voucher match');
      ctx.check(rooms[0].TotalPrize === 1000 && rooms[0].RoomSize === 5 && rooms[0].HasPassword === false, 'room A mapping');
      ctx.check(rooms[1].IsPrePaid === true && rooms[1].IsFree === true && rooms[1].EntryFeeUSDT === 8, 'room B pre-paid external free');
      ctx.check(!('RoomSize' in rooms[1]) && !('Description' in rooms[1]) && !('HasPassword' in rooms[1]), 'null optionals omitted');
      ctx.check(rooms[2].Tier === mod.RoomTier.Contender && rooms[2].Voucher === undefined && rooms[2].IsFree === false, 'null tier room');

      await ctx.call('GetRooms', 1, 5);
      await ctx.call('GetTierByEventId', ROOM_A.id); // last list is now [C] -> null
      await ctx.call('GetTierByEventId', ROOM_C.id); // null tier -> null
      const before = ctx.requests.length;
      await ctx.call('GetRooms', 2);
      ctx.expectRequests(before + 2, 'empty list skips pre-paid');
      await ctx.call('GetRooms', 3); // envelope without Data

      ctx.resetSingleton();
      await ctx.call('Initialize', tokenConfig(mod));
      await ctx.call('GetTierByEventId', ROOM_C.id, 1);
      ctx.check(ctx.requests.some(r => r.url.includes('roomType=1&limit=10')), 'cache miss uses given roomType');

      await ctx.call('GetRoom', ROOM_A.id);
      await ctx.call('GetRoom', 'room-missing');
      await ctx.call('GetRoomPublic', ROOM_B.id);
      const pub = await ctx.call('GetRoomPublic', ROOM_A.id);
      ctx.check(pub.UserCanJoinWithVoucher === false && pub.Voucher === undefined, 'public room has no vouchers');
      await ctx.call('GetRoomPublic', 'room-missing');

      const poolA = await ctx.call('GetPrizePoolDistribution', ROOM_A.id);
      ctx.check(poolA.TicoSharedViaPlaces === 1000 && poolA.PrizePlaces[1].RewardFeeRatio === 1 && poolA.PrizePlaces[2].PlatformExp === 0, 'pool A');
      const poolB = await ctx.call('GetPrizePoolDistribution', ROOM_B.id);
      ctx.check(poolB.TicoSharedViaPlaces === 1415 && poolB.TotalPlayers === 1 && poolB.PrizePlaces[1].Place === 0, 'pool B');
      const poolC = await ctx.call('GetPrizePoolDistribution', ROOM_C.id);
      ctx.check(poolC.PrizePlaces.length === 0 && poolC.TicoPerPlayer === 625, 'pool C');
      await ctx.call('GetPrizePoolDistribution', 'room-missing');

      await ctx.call('GetRoomSettings', ROOM_A.id);
      await ctx.call('GetPrePaid');
      await ctx.call('GetHistory', 1);
      await ctx.call('GetHistory', 2, 'status=finished&type=rooms', 5, 'cursor/0001==');
      await ctx.call('GetRoomHistoryDetails', 'sess-0001');
      await ctx.call('GetRoomHistoryDetails', 'sess-0001', false);

      // Edge room + spent voucher: null ticket -> EntryFee 0 and free, count 0 -> no voucher entry,
      // pool share without Percentage adds nothing (not NaN), null platform-fee value -> 0.
      ctx.route('GET /User/vouchers', json(VOUCHERS_SPENT));
      const edge = await ctx.call('GetRoom', ROOM_D.id); // GetRoom always refetches vouchers
      ctx.check(edge.EntryFee === 0 && edge.IsFree === true, 'null ticket -> free, fee 0');
      ctx.check(edge.Voucher && edge.Voucher.Count === 0 && edge.UserCanJoinWithVoucher === false, 'spent voucher cannot be used');
      const edgeList = await ctx.call('GetRooms', 4);
      ctx.check(edgeList.length === 1 && edgeList[0].UserCanJoinWithVoucher === false, 'spent voucher in the list');
      const poolD = await ctx.call('GetPrizePoolDistribution', ROOM_D.id);
      ctx.check(poolD.PlatformFeePercentage === 0, 'null platform fee -> 0');
      ctx.check(poolD.TicoSharedViaPlaces === 0 && poolD.PrizePlaces[0].RewardFeeRatio === 0, 'pool share without Percentage adds nothing (no NaN)');
      ctx.route('GET /User/vouchers', json(VOUCHERS));
      await ctx.call('GetVouchers', false); // restore the voucher cache for the rest of the scenario

      ctx.route('GET /Rooms/tiers', text('boom', 500));
      await ctx.call('GetTiers');
      ctx.route('GET /Rooms/pre-paid', text('boom', 500));
      await ctx.call('GetRooms');
      await ctx.call('GetTierByEventId', ROOM_A.id); // list was cached before the pre-paid failure
      ctx.route('GET /Rooms/game-settings', text('boom', 500));
      await ctx.call('GetRoomSettings', ROOM_A.id);
      ctx.route('GET /Rooms/history', text('boom', 500));
      await ctx.call('GetHistory', 1);
      ctx.route('GET /Rooms/get-history', text('boom', 500));
      await ctx.call('GetRoomHistoryDetails', 'sess-0001');
      ctx.route('GET /Rooms/get-rooms', text('boom', 500));
      await ctx.call('GetRooms');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'GetLeaderboard: four-way join, voucher fee substitution, platform-name degradation',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));

      // 1. Voucher-paid seat, you are 1st, names resolved.
      const lb = await ctx.call('GetLeaderboard', ROOM_A.id, 'sess-0001', 'match-0001');
      ctx.check(lb.LeaderboardItems.length === 3 && lb.LeaderboardItems[0].PlayerName === 'player_test', 'names joined');
      ctx.check(lb.LeaderboardItems[0].AvatarUrl && !('AvatarUrl' in lb.LeaderboardItems[1]), 'avatar only when present');
      ctx.check(lb.UserPlace === '1' && lb.YourTicoEarnings === 750 && lb.IsPending === true, 'your place/earnings');
      ctx.check(lb.IsFree === false && lb.Multiplier === 0, 'voucher (item) fee -> multiplier 0');
      ctx.check(ctx.requests.some(r => r.url.includes('matchId=match-0001')), 'matchId forwarded');

      // 2. Currency seat, you are 2nd, platform host unreachable, room returned.
      ctx.route('GET /Rooms/get-history', json({ game_session: gameSession({ voucher_used: false }) }));
      ctx.route('GET /Rooms/leaders', json({ ...LEADERS, state: 4, leaders: [
        { id: RIVAL_ID, score: 2000, place: 1, prizes: [], finish_reason: 0 },
        { id: PLATFORM_ID, score: 1500, place: 2, prizes: [], finish_reason: 0 },
      ] }));
      ctx.route('GET /api/v1/web/users', networkError());
      const lb2 = await ctx.call('GetLeaderboard', ROOM_A.id, 'sess-0001');
      ctx.check(lb2.UserPlace === '2' && lb2.YourTicoEarnings === 250 && lb2.Multiplier === 1, 'currency multiplier');
      ctx.check(lb2.ClosedUnsuccessfully === true && lb2.LeaderboardItems[0].PlayerName === '', 'degraded names');

      // 3. Null-tier room, spectator, users endpoint rejects the token.
      ctx.route('GET /Rooms/leaders', json({ state: 3, leaders: [{ id: 9999, score: 5, place: 1, prizes: [], finish_reason: 0 }], items: [], match_id: 'm-1' }));
      ctx.route('GET /api/v1/web/users', text('nope', 401));
      const lb3 = await ctx.call('GetLeaderboard', ROOM_C.id, 'sess-0003');
      ctx.check(lb3.RoomTier === mod.RoomTier.Challenger && lb3.UserPlace === '0' && lb3.YourTicoEarnings === 0, 'spectator');

      // 4. No leaders at all.
      ctx.route('GET /Rooms/leaders', json({ state: 1, leaders: null, items: [], match_id: null }));
      const lb4 = await ctx.call('GetLeaderboard', ROOM_A.id, 'sess-0004');
      ctx.check(lb4.LeaderboardItems.length === 0, 'null leaders -> empty board');

      // 5. Voucher seat, but vouchers cannot be loaded (preload failed, refetch fails) -> ticket fee.
      //    The user-data leg also refetches here because the shared cache window expired.
      ctx.route('GET /Rooms/leaders', json(LEADERS));
      ctx.route('GET /Rooms/get-history', json({ game_session: gameSession({ voucher_used: true }) }));
      ctx.route('GET /api/v1/web/users', json({ data: [] }));
      ctx.route('GET /User/vouchers', text('boom', 500));
      ctx.resetSingleton();
      await ctx.call('Initialize', tokenConfig(mod)); // voucher preload fails, allSettled swallows it
      await ctx.call('GetCachedVouchers');
      ctx.advance(31000);
      const n5 = ctx.requests.length;
      const lb5 = await ctx.call('GetLeaderboard', ROOM_A.id, 'sess-0005');
      ctx.check(lb5.Multiplier === 3 && lb5.IsFree === false, 'fallback to room ticket');
      ctx.check(ctx.requests.slice(n5).some(r => r.url.endsWith('/User/get-full-data')) &&
        ctx.requests.slice(n5).some(r => r.url.endsWith('/User/vouchers')), 'user data + voucher legs ran');

      // 6. Voucher seat in a tier the user has no voucher for (room B, free ticket).
      ctx.route('GET /User/vouchers', json({ Data: [] }));
      const lb6 = await ctx.call('GetLeaderboard', ROOM_B.id, 'sess-0006');
      ctx.check(lb6.IsFree === true && lb6.YourTicoEarnings === 1400, 'free room pool share');

      // 7. The leaders leg fails.
      ctx.route('GET /Rooms/leaders', text('boom', 500));
      await ctx.call('GetLeaderboard', ROOM_A.id, 'sess-0007');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'JoinRoom two-leg flow, idempotency keys, StartRoomSP, EndRoomSP and client events',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));

      const n0 = ctx.requests.length;
      const s1 = await ctx.call('JoinRoom', ROOM_A.id);
      ctx.check(s1.SessionOrMatchId === 'sess-from-quote-0001-abcd' && s1.EventId === ROOM_A.id, 'two-leg join');
      ctx.check(ctx.requests.length === n0 + 4, 'vouchers + get-room + join-room + start-room-sp');
      const join = ctx.requests[n0 + 2];
      ctx.check(JSON.parse(join.body).UseVoucher === true && join.url.includes('idempotencyKey=00000000-0000-4000-8000-000000000001'), 'voucher derived, uuid key');

      await ctx.call('JoinRoom', ROOM_A.id, false);
      ctx.check(JSON.parse(ctx.requests[ctx.requests.length - 2].body).UseVoucher === false, 'explicit useVoucher');
      const s3 = await ctx.call('JoinRoom', ROOM_B.id, true);
      ctx.check(s3.SessionOrMatchId === 'sess-existing-0002', 'existing session skips leg 2');
      await ctx.call('JoinRoom', ROOM_C.id);
      ctx.check(/neither an existing session nor a lobby quote/.test(ctx.lastError()?.message), 'blank session + no quote');
      await ctx.call('JoinRoom', 'room-full-0009', true);

      // Non-secure context: randomUUID throws / is absent -> getRandomValues fallback (v4 layout).
      ctx.setRandomUUID(() => { throw new Error('randomUUID needs a secure context'); });
      await ctx.call('JoinRoom', ROOM_A.id, true);
      ctx.setRandomUUID(undefined);
      await ctx.call('JoinRoom', ROOM_A.id, true);
      const keys = ctx.requests.filter(r => r.url.includes('/Rooms/join-room')).map(r => new URL(r.url).searchParams.get('idempotencyKey'));
      ctx.check(keys.slice(-2).every(k => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(k)), 'fallback keys are v4');
      ctx.check(keys[keys.length - 1] !== keys[keys.length - 2], 'fallback keys differ');

      await ctx.call('StartRoomSP', ROOM_A.id, 'sess-0001');
      await ctx.call('StartRoomSP', ROOM_A.id, 'quote-0009', true);
      ctx.route('POST /Rooms/start-room-sp', text('boom', 500));
      await ctx.call('StartRoomSP', ROOM_A.id, 'sess-0001');
      await ctx.call('JoinRoom', ROOM_A.id, true);

      await ctx.call('RecordEvent_Client', 'jump');
      await ctx.call('RecordEvent_Client', 'coin:5');
      await ctx.call('GetCurrentSessionEvents_Client');
      await ctx.call('EndRoomSP', ROOM_A.id, 'sess-0001', 1234.9, USER_ID);
      ctx.check(lastRequest(ctx).url === `${API}/Rooms/end-room-sp?eventId=${ROOM_A.id}&gameSessionIrOrMatchId=sess-0001`, 'end-room url');
      ctx.check(lastBody(ctx).TournamentId === ROOM_A.id && /^[0-9a-f]{64}$/.test(lastBody(ctx).Hash), 'end-room body');
      await ctx.call('GetCurrentSessionEvents_Client');

      await ctx.call('RecordEvent_Client', 'ignored');
      await ctx.call('EndRoomSP', ROOM_A.id, 'sess-0002', -3.7, USER_ID, '10.1.2.3', ['explicit-1', 'explicit-2']);
      await ctx.call('GetCurrentSessionEvents_Client');

      await ctx.call('RecordEvent_Client', 'kept');
      ctx.route('POST /Rooms/end-room-sp', text('Padding is invalid and cannot be removed.', 500));
      await ctx.call('EndRoomSP', ROOM_A.id, 'sess-0003', 10, USER_ID);
      ctx.check(/Padding is invalid/.test(ctx.lastError()?.message), 'server text in error');
      await ctx.call('GetCurrentSessionEvents_Client');

      await ctx.call('RecordCollected_Client', 'chest_1');
      await ctx.call('RecordCollected_Client', 'chest_1', 2);
      await ctx.call('GetCurrentSessionCollected_Client');
      await ctx.call('EndRoomSP', ROOM_A.id, 'sess-0004', 10, USER_ID);
      await ctx.call('GetCurrentSessionCollected_Client');
      ctx.route('POST /Rooms/end-room-sp', json({ Success: true }));
      await ctx.call('EndRoomSP', ROOM_A.id, 'sess-0004', 10, USER_ID);
      await ctx.call('GetCurrentSessionCollected_Client');

      // Run stats ride with the result like the counts and reset once it is delivered.
      await ctx.call('RecordStat_Client', 'blocksBroken', 40);
      await ctx.call('RecordStat_Client', 'blocksBroken');
      await ctx.call('SetStat_Client', 'bossesKilled', 2);
      await ctx.call('RecordStat_Client', 'bad', 1.5);
      await ctx.call('GetCurrentSessionStats_Client');
      await ctx.call('EndRoomSP', ROOM_A.id, 'sess-0005', 10, USER_ID);
      await ctx.call('GetCurrentSessionStats_Client');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'JoinExternalMatch: join without a quote, start under the shared match id, rejoin, password, errors',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));
      const EXT_ROOM = 'EEEE0001-ABCD-4EF0-9ABC-0000000000E1';
      const MATCH = '5A1B2C3D-0000-4000-8000-00000000AB12';
      const room = EXT_ROOM.toLowerCase();
      const match = MATCH.toLowerCase();

      // 1. A fresh registration: join-room without a lobby quote, then start-room-sp under the match id.
      ctx.route('POST /Rooms/join-room', json({ id: 'join-ext-0001', game_session_id_or_match_id: null, lobby_quote: null }));
      ctx.route('POST /Rooms/start-room-sp', req => json({
        id: req.url.searchParams.get('sessionOrMatchId'),
        game_session_id_or_match_id: null,
        lobby_quote: null,
      }));
      const n1 = ctx.requests.length;
      const s1 = await ctx.call('JoinExternalMatch', EXT_ROOM, MATCH);
      ctx.check(s1.EventId === EXT_ROOM && s1.SessionOrMatchId === match, 'the session is the match');
      ctx.check(ctx.requests.length === n1 + 2, 'join-room + start-room-sp only');
      const join = new URL(ctx.requests[n1].url);
      ctx.check(join.pathname === '/Rooms/join-room' && join.searchParams.get('getLobbyQuote') === 'false'
        && /^[0-9a-f-]{36}$/.test(join.searchParams.get('idempotencyKey')), 'join without a quote');
      const joinBody = JSON.parse(ctx.requests[n1].body);
      ctx.check(joinBody.tournamentId === room && joinBody.password === '' && joinBody.UseVoucher === false
        && joinBody.communityId === null, 'join body');
      const start = new URL(ctx.requests[n1 + 1].url);
      ctx.check(start.pathname === '/Rooms/start-room-sp' && start.searchParams.get('eventId') === room
        && start.searchParams.get('sessionOrMatchId') === match && start.searchParams.get('isLobby') === 'false', 'start under the match');

      // 2. Password and voucher: the password travels encrypted with the room id.
      await ctx.call('JoinExternalMatch', EXT_ROOM, MATCH, 'open sesame', true);
      const pwBody = JSON.parse(ctx.requests[ctx.requests.length - 2].body);
      ctx.check(pwBody.password === serverEncrypt('open sesame', room) && pwBody.UseVoucher === true, 'encrypted password, voucher');

      // 3. Already registered in this match (any letter case): no second start.
      ctx.route('POST /Rooms/join-room', json({ id: 'join-ext-0002', game_session_id_or_match_id: MATCH, lobby_quote: null }));
      const n3 = ctx.requests.length;
      const s3 = await ctx.call('JoinExternalMatch', EXT_ROOM, MATCH);
      ctx.check(s3.SessionOrMatchId === match && ctx.requests.length === n3 + 1, 'a rejoin skips the start');

      // 4. Another unfinished game in this room: rejected before the start.
      ctx.route('POST /Rooms/join-room', json({ id: 'join-ext-0003', game_session_id_or_match_id: '11111111-0000-4000-8000-000000000001', lobby_quote: null }));
      const n4 = ctx.requests.length;
      await ctx.call('JoinExternalMatch', EXT_ROOM, MATCH);
      ctx.check(/unfinished game 11111111-0000-4000-8000-000000000001/.test(ctx.lastError()?.message)
        && ctx.requests.length === n4 + 1, 'the unfinished game is named, nothing started');

      // 5. Ids are checked before the network; server errors carry the server's text.
      const n5 = ctx.requests.length;
      await ctx.call('JoinExternalMatch', ROOM_A.id, MATCH);
      await ctx.call('JoinExternalMatch', EXT_ROOM, 'not-a-uuid');
      ctx.check(ctx.requests.length === n5, 'bad ids never reach the network');
      ctx.route('POST /Rooms/join-room', text('INSUFFICIENT_FUNDS', 400));
      await ctx.call('JoinExternalMatch', EXT_ROOM, MATCH);
      ctx.check(/INSUFFICIENT_FUNDS/.test(ctx.lastError()?.message), 'server text in the join error');
      ctx.route('POST /Rooms/join-room', json({ id: 'join-ext-0004', game_session_id_or_match_id: null, lobby_quote: null }));
      ctx.route('POST /Rooms/start-room-sp', text('Match is full', 400));
      await ctx.call('JoinExternalMatch', EXT_ROOM, MATCH);
      ctx.check(ctx.lastError() !== undefined, 'a refused start rejects');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Special tournaments: listing, aliasing, join/enter, prizes, history, server and client results',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));

      const list = await ctx.call('GetTournaments');
      ctx.check(list[0].Id === TOURNAMENT_ID && list[0].Guid === TOURNAMENT_ID && list[0].FutureField.nested === true, 'aliased, extra fields kept');
      await ctx.call('GetTournaments', 2, 20, mod.TournamentsFilterEnum.OnGoing);
      ctx.check(lastRequest(ctx).url.endsWith('page=2&perPage=20&filterEnum=OnGoing'), 'filter');
      await ctx.call('GetTournamentDetailsLight', TOURNAMENT_ID);

      const lb = await ctx.call('GetTournamentLeaderboard', TOURNAMENT_ID);
      ctx.check(lb.Players[0].Score === 5000 && lb.Players[0].UserName === 'player_test' && lb.Players[1].AvatarUrl === undefined, 'player aliases');
      ctx.check(lb.CurrentPlayer.AvatarUrl === 'https://cdn.test.invalid/a1.png', 'current player mapped');
      ctx.route('GET /SpecialTournaments/get-special-tournament-leaderboard',
        json({ ...TOURNAMENT_LEADERBOARD, Players: null, CurrentPlayer: null }));
      const empty = await ctx.call('GetTournamentLeaderboard', TOURNAMENT_ID);
      ctx.check(empty.Players.length === 0 && empty.CurrentPlayer === undefined, 'empty leaderboard');

      await ctx.call('GetTournamentCommunities', TOURNAMENT_ID);
      ctx.check((await ctx.call('JoinTournament', TOURNAMENT_ID)) === true, 'text/plain join');
      await ctx.call('JoinTournament', TOURNAMENT_ID, 'community-0001', 'p@ss word&x=1');
      ctx.check(lastRequest(ctx).url.endsWith('&communityId=community-0001&password=p%40ss%20word%26x%3D1'), 'password encoded');
      const enter = await ctx.call('EnterTournament', TOURNAMENT_ID);
      ctx.check(enter.LocalTournamentUuid === 'local-uuid-0001-bbbb', 'enter alias');
      await ctx.call('GetPrizes', TOURNAMENT_ID);

      const hist = await ctx.call('GetTournamentsHistory');
      ctx.check(hist.Entries[0].TournamentName === 'Weekly Cup' && hist.Entries[0].Prizes[0].IsRedeemed === false, 'history aliases');
      ctx.check(hist.Entries[1].Prizes.length === 0 && hist.Meta.LastPage === 3 && hist.Meta.path === '/history', 'history meta');
      ctx.route('GET /SpecialTournaments/history', json({ data: [], meta: null }));
      await ctx.call('GetTournamentsHistory', 2, 5);
      ctx.route('GET /SpecialTournaments/history', json({ ...TOURNAMENT_HISTORY, data: undefined }));
      await ctx.call('GetTournamentsHistory', 3, 5);

      await ctx.call('ResultTournament_Server', TOURNAMENT_ID, 'score-uuid-0001-aaaa', 5000, PLATFORM_ID, true);
      ctx.check(/^[0-9a-f]{64}$/.test(lastRequest(ctx).headers['X-Server-Key']) && !('Authorization' in lastRequest(ctx).headers), 'server headers');
      await ctx.call('ResultTournament_Server', TOURNAMENT_ID, 'score-uuid-0001-aaaa', 12.5, PLATFORM_ID, false, '1.2.3.4');

      await ctx.call('RecordEvent_Client', 'lap:1');
      await ctx.call('ResultTournament_Client', TOURNAMENT_ID, 'score-uuid-0001-aaaa', 4999.99, true, '{"lap":3}');
      await ctx.call('GetCurrentSessionEvents_Client');
      await ctx.call('ResultTournament_Client', TOURNAMENT_ID, 'score-uuid-0002-aaaa', 1, false);

      ctx.route('POST /SpecialTournaments/result-tournament-client', text('The selected tournament score uuid is invalid.', 400));
      await ctx.call('ResultTournament_Client', TOURNAMENT_ID, 'local-uuid-0001-bbbb', 1, true);
      ctx.route('POST /SpecialTournaments/result-tournament', text('Unauthorized', 401));
      await ctx.call('ResultTournament_Server', TOURNAMENT_ID, 'score-uuid-0001-aaaa', 1, PLATFORM_ID, true);
      for (const [key, method, args] of [
        ['GET /SpecialTournaments/all-tournaments', 'GetTournaments', []],
        ['GET /SpecialTournaments/light-tournament-details', 'GetTournamentDetailsLight', [TOURNAMENT_ID]],
        ['GET /SpecialTournaments/get-special-tournament-leaderboard', 'GetTournamentLeaderboard', [TOURNAMENT_ID]],
        ['GET /SpecialTournaments/get-tournaments-communities', 'GetTournamentCommunities', [TOURNAMENT_ID]],
        ['GET /SpecialTournaments/join-tournament', 'JoinTournament', [TOURNAMENT_ID]],
        ['GET /SpecialTournaments/enter-tournament', 'EnterTournament', [TOURNAMENT_ID]],
        ['GET /SpecialTournaments/get-prizes', 'GetPrizes', [TOURNAMENT_ID]],
        ['GET /SpecialTournaments/history', 'GetTournamentsHistory', []],
      ]) {
        ctx.route(key, text('Tournament score/session not found.', 400));
        await ctx.call(method, ...args);
      }
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Practice: signed result, recorded events and counts, run id across a failed submit, overrides, validation',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('CompletePractice', 100);
      ctx.check(/not authenticated/.test(ctx.lastError()?.message), 'needs sign-in');
      ctx.expectRequests(0, 'nothing sent before sign-in');

      // Signed in without the profile preload: the user id is loaded first.
      await ctx.call('Initialize', config(mod));
      await ctx.call('Authentication', PLATFORM_TOKEN);
      const n0 = ctx.requests.length;
      ctx.check((await ctx.call('CompletePractice', 0)) === true, 'delivered');
      ctx.check(ctx.requests.length === n0 + 2 && ctx.requests[n0].url === `${API}/User/get-full-data`, 'user data loaded before the result');
      ctx.check(lastRequest(ctx).method === 'POST' && lastRequest(ctx).url === `${API}/User/complete-practice`, 'practice url');
      ctx.check(Object.keys(lastBody(ctx)).join() === 'Data,Hash' && /^[0-9a-f]{64}$/.test(lastBody(ctx).Hash), 'practice envelope');

      await ctx.call('RecordEvent_Client', '{"t":"wave","n":1}');
      await ctx.call('RecordCollected_Client', 'chest_1', 2);
      const n1 = ctx.requests.length;
      await ctx.call('CompletePractice', 1234.9);
      ctx.expectRequests(n1 + 1, 'cached user data: one request');
      ctx.check((await ctx.call('GetCurrentSessionEvents_Client')).length === 0, 'events cleared after a delivered result');
      ctx.check(Object.keys(await ctx.call('GetCurrentSessionCollected_Client')).length === 0, 'counts cleared after a delivered result');

      // A refused or lost result keeps the run (same id), its events and its counts for the retry.
      await ctx.call('RecordEvent_Client', 'kept');
      await ctx.call('RecordCollected_Client', 'chest_2');
      ctx.route('POST /User/complete-practice', text('Invalid hash', 400));
      await ctx.call('CompletePractice', 50);
      ctx.check(/Invalid hash/.test(ctx.lastError()?.message), 'server text in error');
      ctx.route('POST /User/complete-practice', networkError());
      await ctx.call('CompletePractice', 50);
      ctx.check(ctx.lastError()?.message === 'mock network failure', 'network error surfaces');
      ctx.check((await ctx.call('GetCurrentSessionEvents_Client')).length === 1, 'events kept after a failure');
      ctx.check((await ctx.call('GetCurrentSessionCollected_Client')).chest_2 === 1, 'counts kept after a failure');
      ctx.route('POST /User/complete-practice', text('"Success"'));
      await ctx.call('CompletePractice', 50);
      const sent = ctx.requests.filter(r => r.url.endsWith('/User/complete-practice')).map(r => JSON.parse(r.body).Data);
      ctx.check(sent.slice(-3).every(data => data === sent[sent.length - 1]), 'the retries resend the same run');

      // Overrides are sent instead of the recorded data; the recorded data is cleared all the same.
      await ctx.call('RecordEvent_Client', 'recorded');
      await ctx.call('RecordCollected_Client', 'chest_1');
      await ctx.call('CompletePractice', -7.5, { collected: { chest_3: 4 }, gameEvents: ['own-1', 'own-2'] });
      await ctx.call('GetCurrentSessionEvents_Client');
      await ctx.call('GetCurrentSessionCollected_Client');
      await ctx.call('RecordCollected_Client', 'chest_1');
      await ctx.call('CompletePractice', 3, { gameEvents: ['only-events'] });
      await ctx.call('CompletePractice', 1, { collected: {}, gameEvents: [] });

      // Scores that do not fit a 32-bit integer throw before any request.
      const n2 = ctx.requests.length;
      for (const score of [NaN, Infinity, -Infinity, 2 ** 31, -(2 ** 31) - 1, '100']) {
        await ctx.call('CompletePractice', score);
      }
      ctx.expectRequests(n2, 'invalid scores make no request');
      await ctx.call('CompletePractice', 2 ** 31 - 0.5);
      await ctx.call('CompletePractice', -(2 ** 31));
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Hall of Fame: periods, game-mode mapping, distribution, invalid arguments',
    async run(ctx) {
      const { mod } = ctx;
      const { HallOfFamePeriodMode: P, HallOfFameGameModeFilter: F } = mod;
      await ctx.call('Initialize', tokenConfig(mod));

      const hof = await ctx.call('GetHallOfFame', P.Global);
      ctx.check(hof.leaderboard[0].displayName === 'player_test' && lastRequest(ctx).url === `${API}/HallOfFame/global?page=1&limit=10`, 'global');
      await ctx.call('GetHallOfFame', P.Monthly, 2, 25, F.SpecialTournament);
      ctx.check(lastRequest(ctx).url.endsWith('/HallOfFame/monthly?page=2&limit=25&gameMode=0'), 'offset mapping');
      await ctx.call('GetHallOfFame', P.Global, 1, 10, F.Rooms);
      await ctx.call('GetHallOfFame', P.Monthly, 1, 10, F.Practice);
      await ctx.call('GetHallOfFame', P.Monthly, 1, 10, F.All);
      const n = ctx.requests.length;
      await ctx.call('GetHallOfFame', 7);
      await ctx.call('GetHallOfFame', P.Global, 1, 10, 9);
      ctx.expectRequests(n, 'invalid arguments fail before I/O');
      await ctx.call('GetHallOfFameDistribution');
      ctx.route('GET /HallOfFame/global', text('boom', 500));
      await ctx.call('GetHallOfFame', P.Global);
      ctx.route('GET /HallOfFame/distribution', text('boom', 500));
      await ctx.call('GetHallOfFameDistribution');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Campaign availability: anonymous and authenticated, cache, structured error bodies',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', config(mod));
      await ctx.call('GetCachedCampaignAvailability');
      await ctx.call('GetCampaignAvailability');
      ctx.check(!('Authorization' in lastRequest(ctx).headers), 'anonymous before auth');
      await ctx.call('GetCachedCampaignAvailability');
      await ctx.call('IsCampaignAvailable');
      ctx.expectRequests(1, 'IsCampaignAvailable served from cache');
      await ctx.call('IsCampaignAvailable', false);
      await ctx.call('Authentication', PLATFORM_TOKEN);
      await ctx.call('GetCampaignAvailability', false);
      ctx.check(lastRequest(ctx).headers.Authorization === `Bearer ${JWT}`, 'JWT attached when present');

      const errors = [
        text('Service Unavailable', 503),
        text('', 500),
        json({ Error: 'CampaignNotAvailable', Message: 'No campaign configured' }, 404),
        json({ Error: 'SomethingNew', Message: 'Newer backend' }, 400),
        json({ Error: 42, Message: null }, 400),
        text('null', 500),
      ];
      for (const e of errors) {
        ctx.route('GET /Campaign/availability', e);
        await ctx.call('GetCampaignAvailability', false);
        ctx.check(ctx.lastError()?.isCampaignError === true, 'CampaignError thrown');
      }
      ctx.route('GET /Campaign/availability', json({ IsAvailable: false, LevelCount: 0, MaxStars: 0 }));
      ctx.check((await ctx.call('IsCampaignAvailable', false)) === false, 'unavailable is data');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Campaign levels and attempts: mapping, config parsing, metrics validation, completion, error codes',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));
      await ctx.call('GetCachedCampaignLevels');
      await ctx.call('GetActiveCampaignAttempt');

      const campaign = await ctx.call('GetCampaignLevels');
      const [l1, l2, l3, l4] = campaign.Levels;
      ctx.check(l1.Id === 'level-0001' && l1.Status === mod.CampaignLevelStatus.Completed && l1.StarRules.Stars.length === 3, 'level 1');
      ctx.check(l2.StarRules === null && l3.LevelConfigJson === null && l3.Status === mod.CampaignLevelStatus.Locked, 'levels 2/3');
      ctx.check(l4.StarRules === null && l4.Rewards.length === 0, 'level 4 non-object rules, null rewards');
      const n = ctx.requests.length;
      await ctx.call('GetCampaignLevels');
      ctx.expectRequests(n, 'levels cached');
      await ctx.call('GetCampaignLevels', false);
      await ctx.call('GetCachedCampaignLevels');

      ctx.check((await ctx.call('GetCampaignLevelConfig', l1)).enemies === 3, 'config parsed');
      await ctx.call('GetCampaignLevelConfig', l2);
      await ctx.call('GetCampaignLevelConfig', l3);
      await ctx.call('GetCampaignLevelConfig', l4);
      await ctx.call('GetCampaignAvailability');

      await ctx.call('CompleteCampaignLevel', { score: 1 });
      ctx.check(ctx.lastError()?.code === mod.CampaignErrorCode.NoActiveAttempt, 'no attempt');

      await ctx.call('StartCampaignLevel', 'level-0002');
      await ctx.call('GetActiveCampaignAttempt');
      const tooMany = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`m${i}`, i]));
      const before = ctx.requests.length;
      for (const bad of [{}, null, tooMany, { ['x'.repeat(65)]: 1 }, { '': 1 }, { score: NaN }, { score: Infinity }, { score: '100' }]) {
        await ctx.call('CompleteCampaignLevel', bad);
        ctx.check(ctx.lastError()?.code === mod.CampaignErrorCode.InvalidMetrics, 'invalid metrics');
      }
      ctx.expectRequests(before, 'metrics validated before I/O');
      await ctx.call('CompleteCampaignLevel', { ['y'.repeat(64)]: 1, flag: true, ratio: 0.25 }); // boundary: 64-char name ok

      await ctx.call('StartCampaignLevel', 'level-0002');
      await ctx.call('RecordEvent_Client', 'boss-down');
      const result = await ctx.call('CompleteCampaignLevel', { score: 1234.5, perfect: true, deaths: 0, missed: false });
      ctx.check(result.IsWin === true && result.UnlockedLevelId === 'level-0003', 'completion mapped');
      ctx.check(lastBody(ctx).AttemptId === 'attempt-0002-level-0002', 'attempt id in body');
      await ctx.call('GetActiveCampaignAttempt');
      await ctx.call('GetCachedCampaignLevels');
      await ctx.call('GetCurrentSessionEvents_Client');
      const avail = await ctx.call('GetCachedCampaignAvailability');
      ctx.check(avail.LevelCount === 5 && avail.MaxStars === 15, 'availability patched from result');

      await ctx.call('StartCampaignLevel', 'level-0001');
      const explicit = { AttemptId: 'attempt-explicit-0009', LevelId: 'level-0004', ConfigVersion: 4, StartedAt: '2026-09-29T11:00:00Z' };
      await ctx.call('CompleteCampaignLevel', { score: 5 }, explicit);
      ctx.check((await ctx.call('GetActiveCampaignAttempt')).AttemptId === 'attempt-0003-level-0001', 'explicit attempt leaves tracked one');

      ctx.route('POST /Campaign/complete-level', json({ Error: 'AttemptNotFound', Message: 'Attempt not found' }, 404));
      await ctx.call('CompleteCampaignLevel', { score: 5 }, explicit);
      await ctx.call('GetActiveCampaignAttempt');
      await ctx.call('CompleteCampaignLevel', { score: 5 });
      ctx.check((await ctx.call('GetActiveCampaignAttempt')) === null, 'dead attempt untracked');

      await ctx.call('StartCampaignLevel', 'level-0001');
      ctx.route('POST /Campaign/complete-level', json({ Error: 'CompletionTooFast', Message: 'Too fast' }, 400));
      await ctx.call('CompleteCampaignLevel', { score: 5 });
      await ctx.call('GetActiveCampaignAttempt');

      await ctx.call('StartCampaignLevel', 'level-0001');
      for (const failure of [
        text('upstream exploded', 500),
        json({ Error: 'InvalidSignature', Message: 'Bad hash' }, 401),
        json({ Error: 'BrandNewCode', Message: 'Future' }, 502),
        networkError(),
      ]) {
        ctx.route('POST /Campaign/complete-level', failure);
        await ctx.call('CompleteCampaignLevel', { score: 5 });
        await ctx.call('GetActiveCampaignAttempt'); // retryable: still tracked
      }
      await ctx.call('AbandonCampaignAttempt');
      await ctx.call('GetActiveCampaignAttempt');

      ctx.route('POST /Campaign/start-level', json({ Error: 'LevelLocked', Message: 'Level is locked' }, 403));
      await ctx.call('StartCampaignLevel', 'level-0003');
      ctx.route('POST /Campaign/start-level', json({ Error: 'LevelNotFound', Message: 'No such level' }, 404));
      await ctx.call('StartCampaignLevel', 'level-9999');
      await ctx.call('GetActiveCampaignAttempt');

      ctx.route('GET /Campaign/levels', json({ ...CAMPAIGN_LEVELS, Levels: [{ ...CAMPAIGN_LEVELS.Levels[0], Status: 7 }] }));
      await ctx.call('GetCampaignLevels', false);
      ctx.check(ctx.lastError()?.isCampaignError === false, 'unknown status is a plain Error');
      ctx.route('GET /Campaign/levels', json({ IsAvailable: false, TotalLevels: 0, CompletedLevels: 0, TotalStarsEarned: 0, MaxStars: 0, Levels: null }));
      await ctx.call('GetCampaignLevels', false);
      ctx.route('GET /Campaign/levels', json({ Error: 'CampaignNotAvailable', Message: 'Campaign disabled' }, 500));
      await ctx.call('GetCampaignLevels', false);
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Guest campaign: config, new/resumed/replaced guest, guest token on campaign calls, claim after sign-in',
    routes: {
      'GET /Campaign/guest/config': json({ Enabled: true, MaxLevels: 2 }),
      'POST /Campaign/guest/session': req => {
        const body = req.json || {};
        if (body.GuestId === 'guest-gone') return json({ Error: 'GuestNotFound', Message: 'Unknown guest' }, 400);
        if (body.GuestId === 'guest-0001' && body.GuestSecret === 'secret-0001')
          return json({ GuestId: 'guest-0001', GuestSecret: null, Created: false, Token: 'guest.jwt.0001', ExpiresAt: '2026-12-11T00:00:00Z', MaxLevels: 2 });
        if (body.GuestId === undefined)
          return json({ GuestId: 'guest-0001', GuestSecret: 'secret-0001', Created: true, Token: 'guest.jwt.0001', ExpiresAt: '2026-12-11T00:00:00Z', MaxLevels: 2 });
        return json({ Error: 'GuestNotFound', Message: 'Unknown guest' }, 400);
      },
      'POST /Campaign/guest/claim': json({ Claimed: true, LevelsAdded: 1, LevelsImproved: 1, RewardsQueued: 2, CompletedLevels: 2, TotalStarsEarned: 5 }),
    },
    async run(ctx) {
      const { mod } = ctx;
      const values = new Map([['funtico.campaignGuest.11111111-2222-3333-4444-555555555555', JSON.stringify({ GuestId: 'guest-gone', GuestSecret: 'x' })]]);
      const guestStorage = {
        getItem: k => values.get(k) ?? null,
        setItem: (k, v) => { values.set(k, v); },
        removeItem: k => { values.delete(k); },
      };
      await ctx.call('Initialize', config(mod, { guestStorage }));
      const cfg = await ctx.call('GetGuestCampaignConfig');
      ctx.check(cfg.Enabled === true && cfg.MaxLevels === 2, 'guest config');
      ctx.check(!('Authorization' in lastRequest(ctx).headers), 'config is anonymous');
      await ctx.call('IsGuest');
      await ctx.call('HasGuestCampaignProgress');

      // The stored guest is gone: the SDK forgets it and makes a new one.
      const session = await ctx.call('StartGuestCampaign');
      ctx.check(session.Created === true && session.GuestId === 'guest-0001', 'replaced guest');
      ctx.check(JSON.parse(values.get('funtico.campaignGuest.11111111-2222-3333-4444-555555555555')).GuestSecret === 'secret-0001', 'secret stored');
      ctx.check(await ctx.call('IsGuest') === true, 'is guest');
      await ctx.call('GetCampaignLevels');
      ctx.check(lastRequest(ctx).headers.Authorization === 'Bearer guest.jwt.0001', 'guest token on campaign calls');
      ctx.route('GET /CommunityGoal/boss', json({ Error: 'ChainNotFound', Message: 'No chain' }, 400));
      await ctx.call('GetCommunityGoal', 'boss');
      ctx.check(!('Authorization' in lastRequest(ctx).headers), 'a guest reads other features anonymously');

      // Resume with the stored secret.
      const resumed = await ctx.call('StartGuestCampaign');
      ctx.check(resumed.Created === false && lastBody(ctx).GuestSecret === 'secret-0001', 'resumed');

      await ctx.call('ClaimGuestCampaign');
      ctx.check(/Sign the player in/.test(ctx.lastError()?.message), 'claim needs a player');

      await ctx.call('Authentication', PLATFORM_TOKEN);
      ctx.check(await ctx.call('IsGuest') === false, 'player now');
      await ctx.call('StartGuestCampaign');
      ctx.check(/A player is signed in/.test(ctx.lastError()?.message), 'no guest over a player');

      const claim = await ctx.call('ClaimGuestCampaign');
      ctx.check(claim.Claimed === true && claim.RewardsQueued === 2, 'claimed');
      ctx.check(lastRequest(ctx).headers.Authorization === `Bearer ${JWT}` && lastBody(ctx).GuestId === 'guest-0001', 'claim body');
      ctx.check(await ctx.call('HasGuestCampaignProgress') === false, 'forgotten after claim');
      ctx.check(await ctx.call('ClaimGuestCampaign') === null, 'nothing left to claim');

      // A guest claimed elsewhere resolves null and is forgotten.
      values.set('funtico.campaignGuest.11111111-2222-3333-4444-555555555555', JSON.stringify({ GuestId: 'guest-0002', GuestSecret: 's' }));
      ctx.route('POST /Campaign/guest/claim', json({ Error: 'GuestAlreadyClaimed', Message: 'Claimed' }, 400));
      ctx.check(await ctx.call('ClaimGuestCampaign') === null, 'already claimed is null');
      await ctx.call('HasGuestCampaignProgress');
      values.set('funtico.campaignGuest.11111111-2222-3333-4444-555555555555', JSON.stringify({ GuestId: 'guest-0003', GuestSecret: 's' }));
      ctx.route('POST /Campaign/guest/claim', text('boom', 500));
      await ctx.call('ClaimGuestCampaign');
      ctx.check(await ctx.call('HasGuestCampaignProgress') === true, 'kept after a server error');
      await ctx.call('ForgetGuestCampaign');
      await ctx.call('HasGuestCampaignProgress');

      ctx.resetSingleton();
      await ctx.call('Initialize', config(mod, { guestStorage }));
      ctx.route('POST /Campaign/guest/session', json({ Error: 'GuestModeDisabled', Message: 'Off' }, 400));
      await ctx.call('StartGuestCampaign');
      ctx.check(ctx.lastError()?.code === mod.CampaignErrorCode.GuestModeDisabled, 'guest mode off');
      ctx.route('GET /Campaign/guest/config', json({ Enabled: false, MaxLevels: null }));
      await ctx.call('GetGuestCampaignConfig');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Client sessions: unfinished scan, reconnect/decrypt, create, update, close, failures',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('CreateSession_Client', '{}', mod.GameTypeEnum.Rooms, ROOM_A.id, 'sess-0000');
      ctx.check(/User data is not loaded/.test(ctx.lastError()?.message), 'no user data');

      await ctx.call('Initialize', config(mod));
      await ctx.call('Authentication', PLATFORM_TOKEN);
      const unfinished = await ctx.call('UserHasUnfinishedSession_Client');
      ctx.check(unfinished.SavedSessions[0].Id === SAVED_SESSION.Id, 'unfinished sessions');
      await ctx.call('ReconnectToUnfinishedSession_Client', SAVED_SESSION.Id);
      ctx.check(/User data is not loaded/.test(ctx.lastError()?.message), 'reconnect needs user data');
      await ctx.call('GetUserData', false);
      await ctx.call('UpdateSession_Client', '{"x":1}');
      ctx.check(/No active client session/.test(ctx.lastError()?.message), 'nothing to update');

      const state = await ctx.call('ReconnectToUnfinishedSession_Client', SAVED_SESSION.Id);
      ctx.check(state === SAVED_STATE, 'saved state decrypted');
      ctx.check(lastRequest(ctx).url.endsWith(`reconnect-to-session?id=${SAVED_SESSION.Id}`), 'reconnect url');
      await ctx.call('UpdateSession_Client', JSON.stringify({ level: 4 }));
      ctx.check(lastBody(ctx).Id === SAVED_SESSION.Id, 'update targets the reconnected session');

      await ctx.call('RecordEvent_Client', 'checkpoint');
      await ctx.call('GetCurrentSessionEvents_Client');
      const created = await ctx.call('CreateSession_Client', JSON.stringify({ level: 1 }), mod.GameTypeEnum.Rooms, ROOM_A.id, 'sess-0005');
      ctx.check(created.Id === 'db-session-0002' && created.GameType === mod.GameTypeEnum.Rooms, 'created');
      await ctx.call('GetCurrentSessionEvents_Client');
      await ctx.call('UpdateSession_Client', JSON.stringify({ level: 2 }));
      ctx.check(lastBody(ctx).Id === 'db-session-0002', 'update targets the created session');
      await ctx.call('CloseCurrentSession_Client');
      await ctx.call('UpdateSession_Client', '{}');

      ctx.route('GET /Session/reconnect-to-session', json({ ...SAVED_SESSION, Data: serverEncrypt('garbage', 'WrongKeyWrongKey') }));
      await ctx.call('ReconnectToUnfinishedSession_Client', SAVED_SESSION.Id);
      ctx.route('GET /Session/reconnect-to-session', text('not found', 404));
      await ctx.call('ReconnectToUnfinishedSession_Client', 'db-missing');
      ctx.route('POST /Session/create-session', text('boom', 500));
      await ctx.call('CreateSession_Client', '{}', mod.GameTypeEnum.Practice, ROOM_A.id, 'sess-0006');
      ctx.route('GET /Session/reconnect-to-session', json(SAVED_SESSION));
      await ctx.call('ReconnectToUnfinishedSession_Client', SAVED_SESSION.Id);
      ctx.route('POST /Session/update-session', text('boom', 500));
      await ctx.call('UpdateSession_Client', '{}');
      ctx.route('GET /Session/any-unfinished-sessions', text('boom', 500));
      await ctx.call('UserHasUnfinishedSession_Client');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Dedicated server sessions: register, per-player events, leave, close, finish',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', config(mod));
      await ctx.call('UserLeaveSession_Server', PLATFORM_ID);
      await ctx.call('CloseCurrentSession_Server');
      ctx.expectRequests(0, 'no tracked server session -> no I/O');
      await ctx.call('RecordEvent_Server', PLATFORM_ID, 'pre-session');
      await ctx.call('GetCurrentSessionEvents_Server', PLATFORM_ID);

      const players = [
        { JoinKey: 'join-key-0001', FunticoUserId: PLATFORM_ID, SdkUserId: USER_ID, UserStatus: mod.UserGameStatus.InGame },
        { JoinKey: 'join-key-0002', FunticoUserId: RIVAL_ID, SdkUserId: 4343, UserStatus: mod.UserGameStatus.InGame },
      ];
      ctx.route('POST /Session/create-server-session', text('Unauthorized', 401));
      await ctx.call('CreateSession_Server', 'wss://game.test.invalid:7777', 'match-0001', players);
      await ctx.call('UserLeaveSession_Server', PLATFORM_ID); // still untracked after the failure
      ctx.route('POST /Session/create-server-session', json(true));

      await ctx.call('CreateSession_Server', 'wss://game.test.invalid:7777', 'match-0001', players);
      ctx.check(/^[0-9a-f]{64}$/.test(lastRequest(ctx).headers['X-Server-Key']), 'server key header');
      await ctx.call('GetCurrentSessionEvents_Server', PLATFORM_ID);
      await ctx.call('RecordEvent_Server', PLATFORM_ID, 'kill');
      await ctx.call('RecordEvent_Server', RIVAL_ID, 'death');
      await ctx.call('RecordEvent_Server', 9999, 'late-joiner');
      await ctx.call('GetCurrentSessionEvents_Server', PLATFORM_ID);
      await ctx.call('GetCurrentSessionEvents_Server', RIVAL_ID);
      await ctx.call('GetCurrentSessionEvents_Server', 9999);
      await ctx.call('GetCurrentSessionEvents_Server', 123);
      await ctx.call('UserLeaveSession_Server', RIVAL_ID);
      ctx.check(lastRequest(ctx).url.endsWith(`server-session-user-leave?id=match-0001&userId=${RIVAL_ID}`), 'leave url');
      await ctx.call('CloseCurrentSession_Server');
      await ctx.call('GetCurrentSessionEvents_Server', PLATFORM_ID);
      await ctx.call('UserLeaveSession_Server', PLATFORM_ID);

      await ctx.call('CreateSession_Server', 'wss://game.test.invalid:7777', 'match-0002', players);
      await ctx.call('FinishRoomSession_Server', ROOM_A.id, 'match-0002', [
        { Score: 99.9, UserId: USER_ID, FunticoUserId: PLATFORM_ID, UserIp: '10.0.0.1', GameManagedAward: 5, AdditionalData: 'x', GameEvents: ['a'] },
        { Score: -0.5, UserId: 4343, FunticoUserId: RIVAL_ID, UserIp: '10.0.0.2' },
      ]);
      ctx.check(lastBody(ctx).scores[0].score === 99 && lastBody(ctx).scores[0].game_managed_award === 5
        && !('game_managed_award' in lastBody(ctx).scores[1]), 'snake_case scores, award only when given');
      ctx.check(lastBody(ctx).scores.every(s => s.game_session_id_or_match_id === 'match-0002'), 'one match id for all');

      // A player who left is reported with a null score; an answer with a result per score counts as success.
      ctx.route('POST /Rooms/end-room-all-users', json({ results: [{ status: 200, body: { matchId: 'match-0002' } }, { status: 200, body: { matchId: 'match-0002' } }] }));
      const settled = await ctx.call('FinishRoomSession_Server', ROOM_A.id, 'match-0002', [
        { Score: 40, UserId: USER_ID, FunticoUserId: PLATFORM_ID, UserIp: '10.0.0.1' },
        { Score: null, UserId: 4343, FunticoUserId: RIVAL_ID, UserIp: '10.0.0.2' },
      ]);
      ctx.check(settled === true && lastBody(ctx).scores[1].score === null, 'null score sent, true returned');

      // One refused score: the call rejects with the server's text.
      ctx.route('POST /Rooms/end-room-all-users', json({ results: [{ status: 200, body: { matchId: 'match-0002' } }, { status: 404, body: { message: 'Session not found' } }] }));
      await ctx.call('FinishRoomSession_Server', ROOM_A.id, 'match-0002', [
        { Score: 40, UserId: USER_ID, FunticoUserId: PLATFORM_ID, UserIp: '10.0.0.1' },
        { Score: 7, UserId: 4343, FunticoUserId: RIVAL_ID, UserIp: '10.0.0.2' },
      ]);
      ctx.check(/Session not found/.test(ctx.lastError()?.message), 'a refused score rejects');

      // An empty answer is a success too.
      ctx.route('POST /Rooms/end-room-all-users', text('', 200));
      ctx.check((await ctx.call('FinishRoomSession_Server', ROOM_A.id, 'match-0002', [])) === true, 'empty answer');
      ctx.route('POST /Rooms/end-room-all-users', json(true));
      await ctx.call('CloseCurrentSession_Server');

      ctx.route('GET /Session/server-session-user-leave', text('boom', 500));
      ctx.route('GET /Session/close-server-session', text('boom', 500));
      ctx.route('POST /Rooms/end-room-all-users', text('boom', 500));
      await ctx.call('CreateSession_Server', 'wss://game.test.invalid:7777', 'match-0003', players);
      await ctx.call('UserLeaveSession_Server', PLATFORM_ID);
      await ctx.call('CloseCurrentSession_Server');
      await ctx.call('FinishRoomSession_Server', ROOM_A.id, 'match-0003', []);
      await ctx.call('UserLeaveSession_Server', PLATFORM_ID); // failed close/finish kept tracking
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Static utilities: PrizeUtils.calculatePrize and CryptoHelper',
    async run(ctx) {
      const P = ctx.cls('PrizeUtils');
      const C = ctx.cls('CryptoHelper');
      const prizes = [
        { type: 'GppPoolShare', Currency: 2, Value: 0, Percentage: 33 },
        { type: 'GppPoolShare', Currency: 2, Value: 0 },
        { type: 'DepositStakePoolShare', Currency: 1, Value: 0, Percentage: 12.5 },
        { type: 'DepositStakePoolShare', Currency: 1, Value: 0, Percentage: null },
        { type: 'DepositStakePerPlayer', Currency: 1, Value: 70 },
        { type: 'GppPerPlayer', Currency: 2, Value: 30 },
        { type: 'GameManagedReward', Currency: 1, Value: 1000 },
        { type: 'Reward', PrizeId: 1, Amount: 1 },
        { type: 'External', Id: 1, ImageUrl: '', Name: 'NFT', Description: '', Chain: '', ContractAddress: '', ExplorerUrl: '', WalletAddress: '' },
      ];
      ctx.check((await ctx.step('calculatePrize mixed', () => P.calculatePrize(prizes, 999))) === 329 + 124 + 70 + 30, 'prize maths');
      await ctx.step('calculatePrize null', () => P.calculatePrize(null, 100));
      await ctx.step('calculatePrize empty', () => P.calculatePrize([], 100));

      for (const [plain, key] of [
        ['hello', 'short'], ['', 'k'], ['{"Score":1}', 'exactly16chars!!'], ['x', 'a-very-long-key-over-sixteen'],
        ['0123456789abcdef', 'room-aaaTestPriv'], ['Привіт 🎮', 'ключ'],
      ]) {
        const enc = await ctx.step(`encrypt ${key}`, () => C.encrypt(plain, key));
        await ctx.step(`decrypt ${key}`, () => C.decrypt(enc, key));
      }
      await ctx.step('decrypt server ciphertext', () => C.decrypt(serverEncrypt('from the server', 'room-aaaTestPriv'), 'room-aaaTestPriv'));
      await ctx.step('decrypt with wrong key', () => C.decrypt(serverEncrypt('secret payload', 'RightKeyRightKey'), 'WrongKeyWrongKey'));
      await ctx.step('hmac', () => C.hmacSha256('message', 'key'));
      await ctx.step('hmac unicode', () => C.hmacSha256('Привіт', 'ключ'));
      await ctx.step('hmac empty key', () => C.hmacSha256('message', ''));
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Inventory: mapping, cache per scope, properties parsing, lookups, error codes',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));
      await ctx.call('GetCachedInventory');
      const inventory = await ctx.call('GetInventory');
      ctx.check(lastRequest(ctx).url.endsWith('/Inventory'), 'game scope by default');
      const [shard, hull, bare] = inventory.Items;
      ctx.check(shard.Count === 3 && shard.UserItemIds.length === 3 && shard.Copies.length === 0, 'stack mapped');
      ctx.check(hull.Copies.length === 2 && hull.Copies[1].StatsJson === '[]', 'per-copy stats, null defaults to []');
      ctx.check(bare.Name === '' && bare.UserItemIds.length === 0 && bare.Copies.length === 0, 'null collections defaulted');

      const n = ctx.requests.length;
      await ctx.call('GetInventory');
      ctx.expectRequests(n, 'inventory cached');
      const all = await ctx.call('GetInventory', true, true);
      ctx.check(lastRequest(ctx).url.endsWith('/Inventory?all=true'), 'other items requested');
      ctx.check(all.Items.length === 4 && all.Items[3].IsGameItem === false, 'other items included');
      await ctx.call('GetCachedInventory');
      await ctx.call('GetCachedInventory', true);
      await ctx.call('GetInventory', false);

      ctx.check((await ctx.call('FindInventoryItem', inventory, 'sg_shard_missile_hornet'))?.ItemId === 437, 'found by game item id');
      await ctx.call('FindInventoryItem', inventory, 'sg_missing');
      ctx.check((await ctx.call('GetInventoryItemProperties', shard)).game.forgeNeed === 5, 'properties parsed');
      await ctx.call('GetInventoryItemProperties', hull); // not JSON: throws
      await ctx.call('GetInventoryItemProperties', bare); // no properties: null

      const errors = [
        json({ Error: 'ReloginRequired', Message: 'Log in to this game again' }, 409),
        json({ Error: 'PlatformUnavailable', Message: 'Try again later' }, 502),
        json({ Error: 'NotLinked', Message: 'No Funtico account' }, 400),
        json({ Error: 'SomethingNew', Message: 'Newer backend' }, 400),
        text('', 401),
        text('Bad Gateway', 502),
      ];
      for (const e of errors) {
        ctx.route('GET /Inventory', e);
        await ctx.call('GetInventory', false);
        ctx.check(ctx.lastError()?.isInventoryError === true, 'InventoryError thrown');
      }
      ctx.route('GET /Inventory', json({}));
      ctx.check((await ctx.call('GetInventory', false)).Items.length === 0, 'missing Items becomes []');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Crafting: recipes mapping, craft/fuse outcomes, idempotency keys, cache drop, error codes',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));

      const rules = await ctx.call('GetRecipes');
      ctx.check(lastRequest(ctx).method === 'GET' && lastRequest(ctx).url.endsWith('/Inventory/recipes'), 'recipes url');
      const [blueprint, bareRecipe] = rules.Recipes;
      ctx.check(blueprint.HasId === true && blueprint.Inputs[0].Item === 'sg_shard_{id}' && blueprint.Outputs[0].Amount === 1, 'recipe mapped');
      ctx.check(bareRecipe.Key === '' && bareRecipe.Name === null && bareRecipe.HasId === false && bareRecipe.Inputs.length === 0, 'null recipe fields defaulted');
      ctx.check(bareRecipe.Outputs[0].Item === '' && bareRecipe.Outputs[0].Amount === 1, 'null line defaulted');
      const [fusion, bareFusion] = rules.Fusions;
      ctx.check(fusion.Need === 4 && fusion.Inputs.length === 2 && fusion.Results[0] === 'sg_module_c', 'fusion mapped');
      ctx.check(bareFusion.Need === 0 && bareFusion.Inputs.length === 0 && bareFusion.Results.length === 0, 'null fusion fields defaulted');
      ctx.route('GET /Inventory/recipes', json({}));
      const none = await ctx.call('GetRecipes');
      ctx.check(none.Recipes.length === 0 && none.Fusions.length === 0, 'missing lists become []');

      // Succeeded with a generated key: both cached inventory scopes are dropped.
      await ctx.call('GetInventory');
      await ctx.call('GetInventory', true, true);
      const crafted = await ctx.call('CraftItem', 'blueprint', 'laser_pulse');
      ctx.check(lastRequest(ctx).method === 'POST' && lastRequest(ctx).url.endsWith('/Inventory/craft'), 'craft url');
      ctx.check(lastRequest(ctx).headers['Content-Type'] === 'application/json', 'craft sends JSON');
      ctx.check(lastBody(ctx).Recipe === 'blueprint' && lastBody(ctx).Id === 'laser_pulse', 'craft body');
      ctx.check(crafted.IdempotencyKey.length === 36 && lastBody(ctx).IdempotencyKey === crafted.IdempotencyKey, 'generated key sent and returned');
      ctx.check(crafted.Status === 'Succeeded' && crafted.Burned[0].UserItemIds.length === 5 && crafted.Granted[0].UserItemIds[0] === 2001, 'succeeded mapped');
      ctx.check((await ctx.call('GetCachedInventory')) === null && (await ctx.call('GetCachedInventory', true)) === null, 'succeeded drops the cache');

      const again = await ctx.call('CraftItem', 'blueprint', 'laser_pulse');
      ctx.check(again.IdempotencyKey !== crafted.IdempotencyKey, 'a call without a key gets a new key');
      await ctx.call('CraftItem', 'scrap_to_core', null, 'my-key:0001');
      ctx.check(lastBody(ctx).Id === null && lastBody(ctx).IdempotencyKey === 'my-key:0001', 'own key passed, null id sent');
      await ctx.call('CraftItem', 'scrap_to_core');
      ctx.check(lastBody(ctx).Id === null && lastBody(ctx).IdempotencyKey.length === 36, 'defaults: null id, generated key');
      await ctx.call('CraftItem', 'scrap_to_core', null, '');
      ctx.check(lastBody(ctx).IdempotencyKey.length === 36, 'an empty key is replaced by a generated one');

      // Replayed and missing fields.
      ctx.route('POST /Inventory/craft', json({ Status: 'Succeeded', Replayed: true }));
      const replayed = await ctx.call('CraftItem', 'blueprint', 'laser_pulse', 'my-key:0001');
      ctx.check(replayed.Replayed === true && replayed.OperationId === '' && replayed.Burned.length === 0 && replayed.Granted.length === 0, 'replay with missing fields defaulted');
      ctx.check(replayed.IdempotencyKey === 'my-key:0001', 'own key returned');

      // Pending (202): the result carries the key for the retry, and the cache is dropped.
      await ctx.call('GetInventory');
      ctx.route('POST /Inventory/craft', json({ OperationId: 'c1a2b3c4-0000-4000-8000-000000000003', Status: 'Pending', Replayed: false, Burned: [], Granted: [], Reason: null, Message: null }, 202));
      const pending = await ctx.call('CraftItem', 'blueprint', 'laser_pulse');
      ctx.check(pending.Status === 'Pending', 'pending resolves');
      ctx.check((await ctx.call('GetCachedInventory')) === null, 'pending drops the cache');
      await ctx.call('CraftItem', 'blueprint', 'laser_pulse', pending.IdempotencyKey);
      ctx.check(lastBody(ctx).IdempotencyKey === pending.IdempotencyKey, 'retry carries the same key');

      // Refused (422 with Status): resolves, nothing dropped.
      await ctx.call('GetInventory');
      ctx.route('POST /Inventory/craft', json({ OperationId: 'c1a2b3c4-0000-4000-8000-000000000004', Status: 'Refused', Replayed: false, Burned: null, Granted: null, Reason: 'not_enough_items', Message: 'Need 5, have 3' }, 422));
      const refused = await ctx.call('CraftItem', 'blueprint', 'laser_pulse');
      ctx.check(refused.Status === 'Refused' && refused.Reason === 'not_enough_items' && refused.Burned.length === 0, 'refused resolves');
      ctx.check((await ctx.call('GetCachedInventory')) !== null, 'refused keeps the cache');

      // Fuse.
      const fused = await ctx.call('FuseItems', 'rare_to_epic', [101, 102, 103, 104]);
      ctx.check(lastRequest(ctx).method === 'POST' && lastRequest(ctx).url.endsWith('/Inventory/fuse'), 'fuse url');
      ctx.check(lastBody(ctx).Fusion === 'rare_to_epic' && lastBody(ctx).UserItemIds.length === 4 && lastBody(ctx).IdempotencyKey === fused.IdempotencyKey, 'fuse body');
      ctx.check(fused.Status === 'Succeeded' && fused.Burned.length === 2 && fused.Granted[0].GameItemId === 'sg_module_c', 'fuse mapped');
      ctx.check((await ctx.call('GetCachedInventory')) === null, 'fuse drops the cache');
      await ctx.call('FuseItems', 'rare_to_epic', null, 'fuse-key-0001');
      ctx.check(lastBody(ctx).UserItemIds.length === 0 && lastBody(ctx).IdempotencyKey === 'fuse-key-0001', 'null copies sent as []');

      // Everything else rejects with an InventoryError carrying the code.
      const errors = [
        ['InvalidRequest', 400], ['UnknownRule', 404], ['KeyReused', 409], ['WrongItems', 422],
        ['Misconfigured', 500], ['ReloginRequired', 409], ['NotLinked', 400], ['PlatformUnavailable', 502], ['SomethingNew', 400],
      ];
      for (const [code, status] of errors) {
        ctx.route('POST /Inventory/fuse', json({ Error: code, Message: `${code} detail` }, status));
        await ctx.call('FuseItems', 'rare_to_epic', [101, 102, 103, 104]);
        ctx.check(ctx.lastError()?.isInventoryError === true, `${code}: InventoryError thrown`);
        ctx.check(ctx.lastError()?.code === (code === 'SomethingNew' ? 'Unknown' : code), `${code}: code mapped`);
      }
      for (const e of [json({ OperationId: 'x' }), text('not json', 422), text('', 401), text('Bad Gateway', 502), networkError()]) {
        ctx.route('POST /Inventory/craft', e);
        await ctx.call('CraftItem', 'blueprint', 'laser_pulse');
        ctx.check(ctx.lastError() !== undefined, 'rejected');
      }
      ctx.check(ctx.lastError()?.isInventoryError === false, 'a network failure is not an InventoryError');
      ctx.route('GET /Inventory/recipes', json({ Error: 'ReloginRequired', Message: 'Log in again' }, 409));
      await ctx.call('GetRecipes');
      ctx.check(ctx.lastError()?.code === 'ReloginRequired', 'recipes error code');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Recent rewards: query, mapping, null defaults, error codes',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));
      const recent = await ctx.call('GetRecentRewards');
      ctx.check(lastRequest(ctx).url.endsWith('/Rewards/recent?limit=20'), 'default limit sent');
      const [drop, empty, queued, bare] = recent.Rewards;
      ctx.check(drop.Status === 'Delivered' && drop.Items[0].GameItemId === 'sg_module_laser_helios' && drop.DeliveredAt !== null, 'delivered drop mapped');
      ctx.check(empty.Status === 'Empty' && empty.Items.length === 0, 'empty draw has no items');
      ctx.check(queued.Items.length === 0 && queued.Source === 'Campaign', 'null Items becomes []');
      ctx.check(bare.Source === '' && bare.Key === '' && bare.Items[0].Amount === 1 && bare.Items[0].Name === null, 'null strings defaulted, amount defaults to 1');

      await ctx.call('GetRecentRewards', 500, new Date('2026-11-16T10:00:00.000Z'));
      const url = new URL(lastRequest(ctx).url);
      ctx.check(url.searchParams.get('limit') === '100' && url.searchParams.get('since') === '2026-11-16T10:00:00.000Z', 'limit clamped, since as ISO');
      await ctx.call('GetRecentRewards', 0);
      ctx.check(new URL(lastRequest(ctx).url).searchParams.get('limit') === '20', 'zero limit falls back to 20');

      ctx.route('GET /Rewards/recent', json({}));
      ctx.check((await ctx.call('GetRecentRewards')).Rewards.length === 0, 'missing Rewards becomes []');
      for (const e of [json({ Error: 'ReloginRequired', Message: 'Log in again' }, 409), text('', 401), text('oops', 500)]) {
        ctx.route('GET /Rewards/recent', e);
        await ctx.call('GetRecentRewards');
        ctx.check(ctx.lastError()?.isInventoryError === true, 'InventoryError thrown');
      }
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Ghost matchmaking: pools, run lifecycle, find/upload, signed report, summary, history, error codes',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));

      const pools = await ctx.call('GetGhostPools');
      ctx.check(pools.length === 2 && pools[0].Attributes[0].Bind === 'Run.Round', 'pools mapped');
      ctx.check(Array.isArray(pools[1].Attributes) && pools[1].Attributes.length === 0, 'null Attributes becomes []');

      const state = await ctx.call('GetGhostRun', 'arena');
      ctx.check(lastRequest(ctx).url.endsWith('/Ghost/run?pool=arena'), 'run url');
      ctx.check(state.Run.Round === 1 && state.OpenMatch.MatchId === GHOST_MATCH_ID, 'run state mapped');
      ctx.check(Object.keys(state.OpenMatch.OpponentAttributes).length === 0, 'null OpponentAttributes becomes {}');
      await ctx.call('StartGhostRun', 'arena');
      ctx.check(lastRequest(ctx).method === 'POST' && lastRequest(ctx).url.endsWith('/Ghost/run/start?pool=arena'), 'start url');
      await ctx.call('GetGhostRun', 'pool with spaces & more');
      ctx.check(lastRequest(ctx).url.endsWith('?pool=pool%20with%20spaces%20%26%20more'), 'pool key encoded');

      const found = await ctx.call('FindGhostOpponent', 'arena', { ShipSize: 3 }, { snapshot: '{"v":1}', exclude: ['b2c3d4e5-0000-4000-8000-000000000002'] });
      ctx.check(lastBody(ctx).Snapshot === '{"v":1}' && lastBody(ctx).AllowBots === true && lastBody(ctx).Exclude.length === 1, 'find body');
      ctx.check(found.Match.OpponentAttributes.ShipSize === 3 && found.UploadedSnapshotId !== null && found.Run.Round === 1, 'find mapped');
      const free = await ctx.call('FindGhostOpponent', 'duel', { ShipSize: 2 });
      ctx.check(lastBody(ctx).Snapshot === null && lastBody(ctx).Exclude.length === 0, 'find defaults');
      ctx.check(free.Run === null && free.UploadedSnapshotId === null, 'free pool: no run, nothing uploaded');
      await ctx.call('FindGhostOpponent', 'duel', { ShipSize: 2 }, { allowBots: false });
      ctx.check(lastBody(ctx).AllowBots === false, 'bots forbidden');

      ctx.check((await ctx.call('UploadGhostSnapshot', 'arena', { ShipSize: 3 }, '{"v":1}')).Partition === 's1', 'upload mapped');

      const report = await ctx.call('ReportGhostResult', found.Match.MatchId, mod.GhostOutcome.Win, 'fight-hash-01');
      ctx.check(lastBody(ctx).MatchId === GHOST_MATCH_ID && /^[0-9a-f]{64}$/.test(lastBody(ctx).Hash), 'report envelope');
      ctx.check(report.PlayerRatingAfter === 1016 && report.Run.Wins === 1, 'report mapped');
      await ctx.call('ReportGhostResult', GHOST_MATCH_ID.toUpperCase(), mod.GhostOutcome.Draw);
      ctx.check(lastBody(ctx).MatchId === GHOST_MATCH_ID, 'match id lowercased');
      await ctx.call('ReportGhostResult', GHOST_MATCH_ID, mod.GhostOutcome.Win, 'fight-hash-01', '{"v":1,"log":["r1","r2"]}');
      ctx.check(Object.keys(lastBody(ctx)).join() === 'MatchId,EncryptedData,Hash', 'match data travels only inside the signed payload');
      await ctx.call('ReportGhostResult', GHOST_MATCH_ID, mod.GhostOutcome.Loss, null, '');
      const before = ctx.requests.length;
      await ctx.call('ReportGhostResult', GHOST_MATCH_ID, 'Victory');
      ctx.check(ctx.lastError()?.code === mod.GhostErrorCode.InvalidOutcome, 'outcome validated');
      ctx.expectRequests(before, 'invalid outcome makes no request');

      ctx.check((await ctx.call('GetGhostReportSummary', 'arena')).NewGhostWins === 2, 'summary mapped');
      const history = await ctx.call('GetGhostHistory', 'arena');
      ctx.check(lastRequest(ctx).url.endsWith('/Ghost/history?pool=arena&page=1&limit=20'), 'history defaults');
      ctx.check(history.Items[1].Outcome === null && history.Items[1].Expired === true, 'history mapped');
      await ctx.call('GetGhostHistory', 'arena', 3, 5);
      ctx.check(lastRequest(ctx).url.endsWith('&page=3&limit=5'), 'history paging');

      const board = await ctx.call('GetGhostLeaderboard', 'arena');
      ctx.check(lastRequest(ctx).url.endsWith('/Ghost/leaderboard?pool=arena&page=1&limit=20'), 'leaderboard defaults, no partition');
      ctx.check(board.Items.length === 2 && board.Items[1].Name === null && board.Me.Place === 7 && board.Me.IsMe && board.HasMore, 'leaderboard mapped');
      ctx.check(board.Items[0].UserId === 5001 && board.Me.UserId === 5007, 'ghost rows carry the UserId');
      await ctx.call('GetGhostLeaderboard', 'arena', 2, 50, 's 1');
      ctx.check(lastRequest(ctx).url.endsWith('&page=2&limit=50&partition=s%201'), 'past season requested');

      const abandoned = await ctx.call('AbandonGhostRun', 'arena');
      ctx.check(abandoned.Run.Status === 'Abandoned' && abandoned.OpenMatch === null, 'abandon mapped');

      const failures = [
        ['POST /Ghost/find', 'FindGhostOpponent', ['arena', {}], json({ Error: 'NoOpponent', Message: 'No opponent found.' }, 400)],
        ['POST /Ghost/find', 'FindGhostOpponent', ['arena', { Round: 4 }], json({ Error: 'RunStateMismatch', Message: "'Round' is 2 on the server" }, 400)],
        ['POST /Ghost/run/start', 'StartGhostRun', ['duel'], json({ Error: 'RunNotSupported', Message: 'No runs' }, 400)],
        ['POST /Ghost/run/abandon', 'AbandonGhostRun', ['arena'], json({ Error: 'RunNotActive', Message: 'Nothing to abandon' }, 400)],
        ['POST /Ghost/report', 'ReportGhostResult', [GHOST_MATCH_ID, mod.GhostOutcome.Loss], json({ Error: 'MatchExpired', Message: 'Expired' }, 400)],
        ['POST /Ghost/report', 'ReportGhostResult', [GHOST_MATCH_ID, mod.GhostOutcome.Win, null, 'x'.repeat(40000)],
          json({ Error: 'DataTooLarge', Message: 'Too large' }, 400), 'DataTooLarge'],
        ['POST /Ghost/upload', 'UploadGhostSnapshot', ['arena', {}, 'x'], json({ Error: 'InvalidSnapshot', Message: 'Not JSON' }, 400)],
        ['GET /Ghost/pools', 'GetGhostPools', [], json({ Error: 'BrandNewCode', Message: 'Future' }, 400)],
        ['GET /Ghost/report-summary', 'GetGhostReportSummary', ['nope'], json({ Error: 'PoolNotFound', Message: 'No pool' }, 400)],
        ['GET /Ghost/history', 'GetGhostHistory', ['arena'], text('Bad Gateway', 502)],
        ['GET /Ghost/run', 'GetGhostRun', ['arena'], text('', 401)],
      ];
      for (const [route, method, args, failure, code] of failures) {
        ctx.route(route, failure);
        await ctx.call(method, ...args);
        ctx.check(ctx.lastError()?.isGhostError === true, `${method}: GhostError thrown`);
        if (code) ctx.check(ctx.lastError()?.code === mod.GhostErrorCode[code], `${method}: ${code} code`);
      }
      ctx.check(ctx.lastError()?.code === mod.GhostErrorCode.Unknown, 'no body -> Unknown');

      ctx.route('GET /Ghost/pools', json({ Pools: null }));
      ctx.check((await ctx.call('GetGhostPools')).length === 0, 'null Pools becomes []');
      ctx.route('GET /Ghost/history', json({ Items: null, Page: 1, Limit: 20, HasMore: false }));
      ctx.check((await ctx.call('GetGhostHistory', 'arena')).Items.length === 0, 'null Items becomes []');
      ctx.route('GET /Ghost/leaderboard', json({ Pool: 'arena', Partition: 's2', Page: 1, Limit: 20, HasMore: false }));
      const emptyBoard = await ctx.call('GetGhostLeaderboard', 'arena');
      ctx.check(emptyBoard.Items.length === 0 && emptyBoard.Me === null, 'missing leaderboard Items/Me become []/null');
      ctx.route('GET /Ghost/leaderboard', json({ Error: 'PoolNotFound', Message: 'No pool' }, 400));
      await ctx.call('GetGhostLeaderboard', 'nope');
      ctx.check(ctx.lastError()?.code === mod.GhostErrorCode.PoolNotFound, 'leaderboard error code');
      ctx.route('GET /Ghost/run', json({}));
      const empty = await ctx.call('GetGhostRun', 'arena');
      ctx.check(empty.Run === null && empty.OpenMatch === null, 'missing run fields become null');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Ghost paid pools: entry on pools and runs, refund on abandon, payment error codes',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));

      // Answers without Entry (free pools): null.
      const free = await ctx.call('GetGhostPools');
      ctx.check(free[0].Entry === null && free[1].Entry === null, 'missing pool Entry becomes null');
      const freeRun = await ctx.call('GetGhostRun', 'arena');
      ctx.check(freeRun.Run.Entry === null, 'missing run Entry becomes null');

      ctx.route('GET /Ghost/pools', json({
        Pools: [
          { ...GHOST_POOLS.Pools[0], Key: 'paid_arena', Entry: { Product: 'arena_run', Tier: 'default', DisplayPrice: '100' } },
          { ...GHOST_POOLS.Pools[1], Entry: null },
          { ...GHOST_POOLS.Pools[0], Key: 'paid_unpriced', Entry: { Product: 'arena_run', Tier: 'vip' } },
        ],
      }));
      const pools = await ctx.call('GetGhostPools');
      ctx.check(pools[0].Entry.Product === 'arena_run' && pools[0].Entry.Tier === 'default' && pools[0].Entry.DisplayPrice === '100', 'pool entry mapped');
      ctx.check(pools[1].Entry === null && pools[2].Entry.DisplayPrice === null, 'free pool null, missing price null');

      const charged = { Status: 'Charged', Amount: '100', BalanceAfter: '150' };
      ctx.route('POST /Ghost/run/start', json({ Run: ghostRun({ Pool: 'paid_arena', Entry: charged }), OpenMatch: null }));
      const started = await ctx.call('StartGhostRun', 'paid_arena');
      ctx.check(started.Run.Entry.Status === 'Charged' && started.Run.Entry.Amount === '100' && started.Run.Entry.BalanceAfter === '150', 'run entry mapped');

      ctx.route('POST /Ghost/find', json({ Match: GHOST_MATCH, Run: ghostRun({ Pool: 'paid_arena', Entry: { Status: 'Charged' } }), UploadedSnapshotId: null }));
      const found = await ctx.call('FindGhostOpponent', 'paid_arena', { ShipSize: 3 });
      ctx.check(found.Run.Entry.Status === 'Charged' && found.Run.Entry.Amount === null && found.Run.Entry.BalanceAfter === null, 'missing amounts become null');

      ctx.route('POST /Ghost/report', json({ ...GHOST_REPORT, Run: ghostRun({ Pool: 'paid_arena', Round: 2, Fights: 1, Wins: 1, Entry: charged }) }));
      const reported = await ctx.call('ReportGhostResult', GHOST_MATCH_ID, mod.GhostOutcome.Win);
      ctx.check(reported.Run.Entry.Status === 'Charged', 'report run entry mapped');

      ctx.route('POST /Ghost/run/abandon', json({
        Run: ghostRun({ Pool: 'paid_arena', Status: 'Abandoned', FinishedAt: '2026-11-15T10:05:00Z', Entry: { Status: 'Refunded', Amount: '100', BalanceAfter: '250' } }),
        OpenMatch: null,
      }));
      const abandoned = await ctx.call('AbandonGhostRun', 'paid_arena');
      ctx.check(abandoned.Run.Entry.Status === 'Refunded' && abandoned.Run.Entry.BalanceAfter === '250', 'abandon before the first opponent refunds');

      for (const code of ['InsufficientFunds', 'KycRequired', 'EntryUnavailable', 'PaymentPending', 'ReloginRequired']) {
        ctx.route('POST /Ghost/run/start', json({ Error: code, Message: `${code} detail` }, 400));
        await ctx.call('StartGhostRun', 'paid_arena');
        ctx.check(ctx.lastError()?.isGhostError === true && ctx.lastError()?.code === mod.GhostErrorCode[code], `${code} mapped`);
      }
      ctx.route('POST /Ghost/find', json({ Error: 'PaymentPending', Message: 'Payment not confirmed yet' }, 400));
      await ctx.call('FindGhostOpponent', 'paid_arena', { ShipSize: 3 });
      ctx.check(ctx.lastError()?.code === mod.GhostErrorCode.PaymentPending, 'find rejects while the payment is pending');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Community goal: reads before sign-in, signed attempt completion, live, leaderboard, watch, error codes',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', config(mod));

      // Before sign-in: reads go out with the game key only.
      const anon = await ctx.call('GetCommunityGoal', GOAL_CHAIN_KEY);
      ctx.check(lastRequest(ctx).url === `${API}/CommunityGoal/world-boss`, 'chain url');
      ctx.check(lastRequest(ctx).headers['X-User-Key'] === PUB && lastRequest(ctx).headers.Authorization === undefined, 'anonymous read: no token');
      ctx.check(anon.Goal.GoalId === GOAL_ID && Array.isArray(anon.Goal.MilestonesPassed) && anon.Goal.MilestonesPassed.length === 0, 'null MilestonesPassed becomes []');
      ctx.check(anon.Chain.Milestones.length === 3 && anon.Me.AttemptsLeftToday === 1 && anon.Me.OpenAttempt === null, 'state mapped');
      const [b1, b2, b3] = anon.Goal.Rewards;
      ctx.check(anon.Goal.Rewards.length === 3 && b1.Label === '#1' && b1.MaxPlace === 1 && b1.Display[0].Amount === 3 && b1.Display[0].Code === 'core_plasma' && b2.MaxPercentile === 10 && b2.Display.length === 0,
        'reward brackets mapped, null Display becomes []');
      ctx.check(b3.Label === null && b3.MaxPlace === null && b3.MaxPercentile === null && b3.AnyContribution && b3.Display[0].ImageUrl === null && b3.Display[0].Amount === null && b3.Display[0].Code === null,
        'missing bracket fields become null');
      ctx.check(anon.Me.Best === 1500000 && anon.Me.RewardStatus === null && Array.isArray(anon.Me.Rewards) && anon.Me.Rewards.length === 0, 'Me: best strike, no reward state yet');
      ctx.check(anon.Goal.StrikeCount === 128 && anon.Goal.ClosedBy === null, 'open goal: strike count, no last hit');
      await ctx.call('StartGoalAttempt', GOAL_ID);
      ctx.check(/not authenticated/.test(ctx.lastError()?.message), 'attempts need sign-in');

      await ctx.call('Authentication', PLATFORM_TOKEN);
      const byId = await ctx.call('GetCommunityGoalById', GOAL_ID);
      ctx.check(lastRequest(ctx).headers.Authorization === `Bearer ${JWT}` && byId.Me === null, 'signed-in read sends the token; Me null mapped');
      ctx.route('GET /CommunityGoal/key%20with%20spaces%2F%26', json({ Error: 'ChainNotFound', Message: 'No chain' }, 400));
      await ctx.call('GetCommunityGoal', 'key with spaces/&');
      ctx.check(lastRequest(ctx).url.endsWith('/CommunityGoal/key%20with%20spaces%2F%26'), 'chain key encoded into one path segment');

      const live = await ctx.call('GetCommunityGoalLive', GOAL_ID);
      ctx.check(live.CurrentValue === 701500 && live.PollAfterSeconds === 7 && live.NextGoalId === null && live.StrikeCount === 129, 'live mapped');

      const start = await ctx.call('StartGoalAttempt', GOAL_ID);
      ctx.check(lastRequest(ctx).method === 'POST' && lastRequest(ctx).url.endsWith(`/CommunityGoal/attempt/start?goalId=${GOAL_ID}`), 'start url');
      ctx.check(start.Attempt.AttemptId === GOAL_ATTEMPT_ID && start.Goal.PayloadJson.includes('Warden') && !start.Resumed, 'start mapped');
      ctx.check(start.Attempt.GoalValueAtStart === 700000 && start.Attempt.MilestonesAtStart[0] === 0.25, 'start snapshot mapped');
      ctx.check(!lastRequest(ctx).body && lastRequest(ctx).headers['Content-Type'] === undefined, 'start without startData sends no body');
      ctx.check(start.Attempt.StartData === '{"ship":"nova7"}', 'StartData mapped');
      await ctx.call('StartGoalAttempt', GOAL_ID, { startData: '{"ship":"vega"}' });
      ctx.check(lastBody(ctx).StartData === '{"ship":"vega"}' && lastRequest(ctx).headers['Content-Type'] === 'application/json' && lastRequest(ctx).url.endsWith(`?goalId=${GOAL_ID}`),
        'start with startData sends it as JSON');

      const result = await ctx.call('CompleteGoalAttempt', start.Attempt, 5000000, { clientDurationSeconds: 58.5, metrics: { hits: 42 }, fightHash: 'fh-1' });
      ctx.check(lastBody(ctx).AttemptId === GOAL_ATTEMPT_ID && /^[0-9a-f]{64}$/.test(lastBody(ctx).Hash) && !lastRequest(ctx).body.includes('5000000'), 'completion travels encrypted');
      ctx.check(result.Accepted === 1500000 && result.Capped && result.MilestonesCrossed.length === 2 && result.Place === 1, 'completion mapped');
      ctx.check(result.Best === 1500000 && result.IsNewBest === true, 'completion: best strike and NEW BEST');
      await ctx.call('CompleteGoalAttempt', { AttemptId: GOAL_ATTEMPT_ID.toUpperCase(), GoalId: GOAL_ID.toUpperCase() }, 0);
      ctx.check(lastBody(ctx).AttemptId === GOAL_ATTEMPT_ID, 'attempt id lowercased');

      const before = ctx.requests.length;
      for (const bad of [-1, 1.5, Number.NaN, 2 ** 60]) {
        await ctx.call('CompleteGoalAttempt', GOAL_ATTEMPT, bad);
        ctx.check(ctx.lastError()?.code === mod.CommunityGoalErrorCode.InvalidContribution, `contribution ${bad} refused`);
      }
      await ctx.call('CompleteGoalAttempt', null, 10);
      ctx.check(ctx.lastError()?.code === mod.CommunityGoalErrorCode.AttemptNotFound, 'missing attempt refused');
      ctx.expectRequests(before, 'invalid completions make no request');

      const board = await ctx.call('GetCommunityGoalLeaderboard', GOAL_ID);
      ctx.check(lastRequest(ctx).url.endsWith(`/CommunityGoal/goal/${GOAL_ID}/leaderboard?page=1&limit=20`), 'leaderboard defaults');
      ctx.check(board.Items.length === 2 && board.Items[1].Name === null && board.Me.Place === 4 && board.Around.length === 3, 'leaderboard mapped');
      ctx.check(board.Items[0].Best === 1050000 && board.Me.Best === 750000 && board.Around[2].Best === 750000, 'leaderboard rows carry the best strike');
      ctx.check(board.Items[0].BestStrikeId === GOAL_STRIKE_ID && board.Items[1].BestStrikeId === null, 'rows name the best strike');
      ctx.check(board.Items[0].UserId === 6001 && board.Me.UserId === 6004 && board.Around[1].UserId === 6003, 'goal rows carry the UserId');
      const strike = await ctx.call('GetCommunityGoalStrike', GOAL_ID, GOAL_STRIKE_ID);
      ctx.check(lastRequest(ctx).url === `${API}/CommunityGoal/goal/${GOAL_ID}/strike/${GOAL_STRIKE_ID}` && lastRequest(ctx).headers.Authorization === `Bearer ${JWT}`, 'strike url');
      ctx.check(strike.Accepted === 1050000 && strike.StrikeData === '{"build":["gauss","gauss"],"seed":42}' && strike.Name === 'Rival' && !strike.IsMe, 'strike mapped, data byte for byte');
      ctx.route(`GET /CommunityGoal/goal/${GOAL_ID}/strike/${GOAL_STRIKE_ID}`, json({ StrikeId: GOAL_STRIKE_ID, GoalId: GOAL_ID, Accepted: 5, CompletedAt: '2026-11-16T09:30:00Z' }));
      const bare = await ctx.call('GetCommunityGoalStrike', GOAL_ID, GOAL_STRIKE_ID);
      ctx.check(bare.Name === null && bare.AvatarUrl === null && bare.StrikeData === null, 'missing strike fields become null');
      await ctx.call('GetCommunityGoalLeaderboard', GOAL_ID, 3, 50);
      ctx.check(lastRequest(ctx).url.endsWith('?page=3&limit=50'), 'leaderboard paging');

      // A settled goal: the player's bracket, its reward status and what it paid.
      ctx.route(`GET /CommunityGoal/goal/${GOAL_ID}`, json(COMMUNITY_GOAL_SETTLED));
      const settledGoal = await ctx.call('GetCommunityGoalById', GOAL_ID);
      const [paid, waiting] = settledGoal.Me.Rewards;
      ctx.check(settledGoal.Goal.ClosedBy.Name === 'Ace' && settledGoal.Goal.ClosedBy.Accepted === 2833 && settledGoal.Goal.ClosedBy.AvatarUrl === null && settledGoal.Goal.StrikeCount === 4210,
        'settled goal: last hit and strike count');
      ctx.check(settledGoal.Goal.Status === 'Settled' && settledGoal.Me.Bracket === 'place1' && settledGoal.Me.RewardStatus === 'Delivered' && settledGoal.Me.Rewards.length === 2,
        'settled goal: bracket, reward status, rewards');
      ctx.check(paid.Source === 'CommunityGoal' && paid.Items[0].Name === 'Plasma Core' && paid.Items[0].ImageUrl === null && paid.DeliveredAt === '2026-11-16T20:11:02Z',
        'a paid reward mapped like GetRecentRewards');
      ctx.check(waiting.Source === '' && waiting.RunId === '' && waiting.Key === '' && waiting.Items.length === 0 && waiting.DeliveredAt === null, 'sparse reward: empty strings and []');

      // History: past goals with the player's part.
      const history = await ctx.call('GetCommunityGoalHistory', GOAL_CHAIN_KEY);
      ctx.check(lastRequest(ctx).url === `${API}/CommunityGoal/world-boss/history?page=1&limit=10` && lastRequest(ctx).headers.Authorization === `Bearer ${JWT}`,
        'history url and defaults, with the token');
      ctx.check(history.Items.length === 2 && history.HasMore && history.Total === 3 && history.Items[0].Me.RewardStatus === null && history.Items[0].Me.FinalPlace === null,
        'history mapped');
      ctx.check(history.Items[1].Me.Share === 0.88 && history.Items[1].Me.Best === 1500000 && history.Items[1].LifetimeSeconds === 43200 && history.Items[1].Me.RewardStatus === 'Delivered',
        'history entry: share, best, lifetime, reward status');
      ctx.check(history.Items[0].ClosedBy === null && history.Items[1].ClosedBy.IsMe && history.Items[1].StrikeCount === 4210, 'history: last hit and strike count');
      ctx.route('GET /CommunityGoal/key%20with%20spaces%2F%26/history', json({ Items: [], Total: 0, Page: 2, Limit: 5, HasMore: false }));
      await ctx.call('GetCommunityGoalHistory', 'key with spaces/&', 2, 5);
      ctx.check(lastRequest(ctx).url.endsWith('/CommunityGoal/key%20with%20spaces%2F%26/history?page=2&limit=5'), 'history paging, chain key encoded');
      ctx.route(`GET /CommunityGoal/${GOAL_CHAIN_KEY}/history`, json({
        Items: [{ GoalId: GOAL_ID, Number: 3, Name: 'Warden', Status: 'Closed', TargetValue: 1, CurrentValue: 1, OpenedAt: '2026-11-16T08:00:00Z',
          LifetimeSeconds: 0, ContributorCount: 1, PayloadJson: '{}', Me: { IsContributor: true, Score: 1, Contributed: 1, Best: 1, Attempts: 1, Share: 1 } },
        { GoalId: NEXT_GOAL_ID, Number: 2, Name: 'Hydra', Status: 'Settled', TargetValue: 1, CurrentValue: 1, OpenedAt: '2026-11-15T08:00:00Z',
          LifetimeSeconds: 0, ContributorCount: 0, PayloadJson: '{}', Me: null }],
        Total: 2, Page: 1, Limit: 10, HasMore: false,
      }));
      const sparseHistory = await ctx.call('GetCommunityGoalHistory', GOAL_CHAIN_KEY);
      const [h1, h2] = sparseHistory.Items;
      ctx.check(h1.StrikeCount === 0 && h1.ClosedBy === null, 'missing history strike fields become 0/null');
      ctx.check(h1.ClosedAt === null && h1.Me.FinalPlace === null && h1.Me.Bracket === null && h1.Me.RewardStatus === null && h2.Me === null,
        'missing history fields become null');
      ctx.route(`GET /CommunityGoal/${GOAL_CHAIN_KEY}/history`, json({ Total: 0, Page: 1, Limit: 10, HasMore: false }));
      ctx.check((await ctx.call('GetCommunityGoalHistory', GOAL_CHAIN_KEY)).Items.length === 0, 'missing history list becomes []');

      // Watch: the first poll fires at once and reports; stop() ends it before any timer runs.
      const seen = [];
      const watch = await ctx.step('WatchCommunityGoal', () => {
        let resolveFirst;
        const first = new Promise(resolve => { resolveFirst = resolve; });
        const handle = ctx.sdk.WatchCommunityGoal(GOAL_ID, liveState => { seen.push(liveState.CurrentValue); resolveFirst(); });
        return first.then(() => { handle.stop(); return seen.slice(); });
      });
      ctx.check(watch.length === 1 && watch[0] === 701500, 'watch reported the first state');
      ctx.check(lastRequest(ctx).url.endsWith(`/CommunityGoal/goal/${GOAL_ID}/live`), 'watch polls the live endpoint');

      const settled = await ctx.step('WatchCommunityGoal settled', () => new Promise(resolve => {
        ctx.route(`GET /CommunityGoal/goal/${GOAL_ID}/live`, json({ ...COMMUNITY_GOAL_LIVE, Status: 'Settled', NextGoalId: NEXT_GOAL_ID }));
        ctx.sdk.WatchCommunityGoal(GOAL_ID, liveState => resolve(liveState.Status));
      }));
      ctx.check(settled === 'Settled', 'a settled goal is reported, then the watch stops by itself');

      const failures = [
        ['POST /CommunityGoal/attempt/start', 'StartGoalAttempt', [GOAL_ID],
          json({ Error: 'GoalClosed', Message: 'Closed', NextGoalId: NEXT_GOAL_ID, ResetsAt: null }, 400), mod.CommunityGoalErrorCode.GoalClosed],
        ['POST /CommunityGoal/attempt/start', 'StartGoalAttempt', [GOAL_ID],
          json({ Error: 'NoAttemptsLeft', Message: 'Used', ResetsAt: '2026-11-17T00:00:00Z' }, 400), mod.CommunityGoalErrorCode.NoAttemptsLeft],
        ['POST /CommunityGoal/attempt/complete', 'CompleteGoalAttempt', [GOAL_ATTEMPT, 1],
          json({ Error: 'CompletionTooFast', Message: 'Too fast' }, 400), mod.CommunityGoalErrorCode.CompletionTooFast],
        ['POST /CommunityGoal/attempt/complete', 'CompleteGoalAttempt', [GOAL_ATTEMPT, 1],
          json({ Error: 'AttemptExpired', Message: 'Expired' }, 400), mod.CommunityGoalErrorCode.AttemptExpired],
        [`GET /CommunityGoal/${GOAL_CHAIN_KEY}`, 'GetCommunityGoal', [GOAL_CHAIN_KEY],
          json({ Error: 'ChainNotFound', Message: 'No chain' }, 400), mod.CommunityGoalErrorCode.ChainNotFound],
        [`GET /CommunityGoal/goal/${GOAL_ID}/live`, 'GetCommunityGoalLive', [GOAL_ID],
          json({ Error: 'BrandNewCode', Message: 'Future' }, 400), mod.CommunityGoalErrorCode.Unknown],
        [`GET /CommunityGoal/goal/${GOAL_ID}/leaderboard`, 'GetCommunityGoalLeaderboard', [GOAL_ID], text('Bad Gateway', 502), mod.CommunityGoalErrorCode.Unknown],
        ['POST /CommunityGoal/attempt/start', 'StartGoalAttempt', [GOAL_ID, { startData: 'x' }],
          json({ Error: 'DataTooLarge', Message: 'Too long' }, 400), mod.CommunityGoalErrorCode.DataTooLarge],
        [`GET /CommunityGoal/goal/${GOAL_ID}/strike/${GOAL_STRIKE_ID}`, 'GetCommunityGoalStrike', [GOAL_ID, GOAL_STRIKE_ID],
          json({ Error: 'StrikeNotFound', Message: 'Gone' }, 400), mod.CommunityGoalErrorCode.StrikeNotFound],
        [`GET /CommunityGoal/${GOAL_CHAIN_KEY}/history`, 'GetCommunityGoalHistory', [GOAL_CHAIN_KEY],
          json({ Error: 'ChainNotFound', Message: 'No chain' }, 400), mod.CommunityGoalErrorCode.ChainNotFound],
      ];
      for (const [route, method, args, failure, code] of failures) {
        ctx.route(route, failure);
        await ctx.call(method, ...args);
        ctx.check(ctx.lastError()?.isCommunityGoalError === true && ctx.lastError()?.code === code, `${method}: ${code}`);
      }
      ctx.route('POST /CommunityGoal/attempt/start', json({ Error: 'GoalClosed', Message: 'Closed', NextGoalId: NEXT_GOAL_ID }, 400));
      await ctx.call('StartGoalAttempt', GOAL_ID);
      ctx.check(ctx.lastError()?.nextGoalId === NEXT_GOAL_ID, 'GoalClosed carries NextGoalId');
      ctx.route('POST /CommunityGoal/attempt/start', json({ Error: 'NoAttemptsLeft', Message: 'Used', ResetsAt: '2026-11-17T00:00:00Z' }, 400));
      await ctx.call('StartGoalAttempt', GOAL_ID);
      ctx.check(ctx.lastError()?.resetsAt === '2026-11-17T00:00:00Z' && ctx.lastError()?.nextGoalId === null, 'NoAttemptsLeft carries ResetsAt');

      ctx.route(`GET /CommunityGoal/${GOAL_CHAIN_KEY}`, json({ Chain: { Key: GOAL_CHAIN_KEY, Milestones: null }, Goal: null, AwaitingNext: true, Me: null, PollAfterSeconds: 5 }));
      const awaiting = await ctx.call('GetCommunityGoal', GOAL_CHAIN_KEY);
      ctx.check(awaiting.Goal === null && awaiting.AwaitingNext && awaiting.Chain.Milestones.length === 0, 'chain awaiting its next goal');
      ctx.route('POST /CommunityGoal/attempt/start', json({
        ...GOAL_ATTEMPT_START, Resumed: true,
        Attempt: { ...GOAL_ATTEMPT, MilestonesAtStart: null },
        Goal: communityGoal({ MilestonesPassed: null, NextGoalId: null }),
      }));
      const resumed = await ctx.call('StartGoalAttempt', GOAL_ID);
      ctx.check(resumed.Resumed && resumed.Goal.MilestonesPassed.length === 0 && resumed.Attempt.MilestonesAtStart.length === 0, 'resumed attempt mapped, null lists become []');
      ctx.check(resumed.Attempt.StartData === '{"ship":"nova7"}' && resumed.Goal.StrikeCount === 128, 'resumed attempt keeps its StartData');
      ctx.route(`GET /CommunityGoal/${GOAL_CHAIN_KEY}`, json({
        Chain: { Key: GOAL_CHAIN_KEY, Milestones: [0.5] }, Goal: communityGoal(), AwaitingNext: false, PollAfterSeconds: 5,
        Me: { IsContributor: false, Score: 0, Place: null, Contributed: 0, Attempts: 0, AttemptsUsedToday: 1, AttemptsLeftToday: 2,
          ResetsAt: '2026-11-17T00:00:00Z', OpenAttempt: { ...GOAL_ATTEMPT, MilestonesAtStart: null } },
      }));
      const withOpen = await ctx.call('GetCommunityGoal', GOAL_CHAIN_KEY);
      ctx.check(withOpen.Me.OpenAttempt.GoalValueAtStart === 700000 && withOpen.Me.OpenAttempt.MilestonesAtStart.length === 0 && withOpen.Me.FinalPlace === null, 'open attempt in Me mapped');
      ctx.check(withOpen.Me.Best === 0 && withOpen.Me.RewardStatus === null && withOpen.Me.Rewards.length === 0, 'missing Me best/reward fields become 0/null/[]');
      ctx.route(`GET /CommunityGoal/${GOAL_CHAIN_KEY}`, json({ Chain: { Key: GOAL_CHAIN_KEY }, Goal: communityGoal({ Rewards: null }), AwaitingNext: false, Me: null, PollAfterSeconds: 5 }));
      ctx.check((await ctx.call('GetCommunityGoal', GOAL_CHAIN_KEY)).Goal.Rewards.length === 0, 'missing brackets become []');
      ctx.route('POST /CommunityGoal/attempt/complete', json({ AttemptId: GOAL_ATTEMPT_ID, GoalId: GOAL_ID, Replayed: true, Accepted: 0 }));
      const sparse = await ctx.call('CompleteGoalAttempt', GOAL_ATTEMPT, 0);
      ctx.check(sparse.Replayed && sparse.MilestonesCrossed.length === 0 && sparse.NextGoalId === null && sparse.Place === null, 'missing result fields become []/null');
      ctx.check(sparse.Best === 0 && sparse.IsNewBest === false, 'missing best fields become 0/false');
      ctx.route(`GET /CommunityGoal/goal/${GOAL_ID}/leaderboard`, json({ GoalId: GOAL_ID, Total: 0, Page: 1, Limit: 20, HasMore: false }));
      const emptyBoard = await ctx.call('GetCommunityGoalLeaderboard', GOAL_ID);
      ctx.check(emptyBoard.Items.length === 0 && emptyBoard.Around.length === 0 && emptyBoard.Me === null, 'missing leaderboard lists become []/null');
      ctx.route(`GET /CommunityGoal/goal/${GOAL_ID}/leaderboard`, json({ GoalId: GOAL_ID, Items: [{ Place: 1, Name: 'Old', Score: 5 }], Total: 1, Page: 1, Limit: 20, HasMore: false }));
      const oldRow = (await ctx.call('GetCommunityGoalLeaderboard', GOAL_ID)).Items[0];
      ctx.check(oldRow.Best === 0 && oldRow.BestStrikeId === null, 'a row without Best reads 0, without BestStrikeId null');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Quests and loadout: boards, grants, claim, ack, signed facts, facts on results, loadout, error codes',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', config(mod));
      await ctx.call('GetQuests');
      ctx.check(/not authenticated/.test(ctx.lastError()?.message), 'quests need sign-in');
      const others = await ctx.call('GetLoadouts', [USER_ID, RIVAL_ID]);
      ctx.check(lastRequest(ctx).headers.Authorization === undefined && lastRequest(ctx).headers['X-User-Key'] === PUB, 'loadouts of others before sign-in: game key only');
      ctx.check(others.length === 2 && others[0].Worn.paint === 900 && Object.keys(others[1].Worn).length === 0, 'loadouts mapped, null Worn becomes {}');
      ctx.check(others[0].WornCodes.banner === 'banner_vanguard' && Object.keys(others[1].WornCodes).length === 0, 'worn codes mapped, missing WornCodes becomes {}, null players dropped');
      const catalog = await ctx.call('GetCosmeticCatalog');
      ctx.check(lastRequest(ctx).url === `${API}/Cosmetics/catalog` && lastRequest(ctx).headers.Authorization === undefined && lastRequest(ctx).headers['X-User-Key'] === PUB, 'catalog before sign-in: game key only');
      ctx.check(catalog.Cosmetics.length === 2 && catalog.Cosmetics[0].Rarity === 'Rare' && catalog.Cosmetics[1].Name === null && catalog.Cosmetics[1].Rarity === null, 'catalog mapped, null entries dropped');

      await ctx.call('Authentication', PLATFORM_TOKEN);
      const quests = await ctx.call('GetQuests');
      ctx.check(lastRequest(ctx).url === `${API}/Quests` && lastRequest(ctx).headers.Authorization === `Bearer ${JWT}`, 'quests url and token');
      const [daily, rank] = quests.Boards;
      ctx.check(daily.Kind === 'rotating' && daily.Period === 'd20261204' && daily.NextResetAt === '2026-12-05T00:00:00Z' && daily.Data.icon === 'orders', 'rotating board mapped');
      ctx.check(daily.Quests[1].Rewards.length === 0 && daily.Quests[1].Have === 2 && daily.Quests[1].Data.order === 2, 'null Rewards become []');
      ctx.check(rank.CurrentTier === 'rank_recruit' && rank.Title === null && rank.Data === null, 'track board mapped');
      const hunter = rank.Quests[0];
      ctx.check(hunter.Title === null && hunter.Text === null && hunter.CompletedAt === null && hunter.Data === null && hunter.Rewards[0].ItemId === 901 && hunter.Rewards[0].Name === null,
        'missing quest fields become null');
      ctx.check(hunter.Rewards[0].Code === null && hunter.Rewards[0].AlreadyOwned === false && hunter.Rewards[1].Code === 'paint_pathfinder' && hunter.Rewards[1].AlreadyOwned === true,
        'cosmetic reward: Code and AlreadyOwned, defaults for other rewards');
      ctx.check(quests.Metrics.orders_done === 1 && quests.NewGrants[0].Id === QUEST_GRANT_ID && quests.NewGrants[0].Delivery === 'Pending', 'metrics and grants mapped');

      const claim = await ctx.call('ClaimQuest', 'rank_hunter');
      ctx.check(lastRequest(ctx).method === 'POST' && lastBody(ctx).QuestId === 'rank_hunter' && !('Period' in lastBody(ctx)), 'claim without a period');
      ctx.check(claim.Grant.Title === null && claim.Grant.Rewards.length === 0 && claim.Grant.Delivery === 'None', 'claimed grant: null fields mapped');
      await ctx.call('ClaimQuest', 'daily_arena', 'd20261204');
      ctx.check(lastBody(ctx).Period === 'd20261204', 'claim with a period');

      const acked = await ctx.call('AckQuests', [QUEST_GRANT_ID]);
      ctx.check(acked === 1 && lastBody(ctx).Ids[0] === QUEST_GRANT_ID, 'ack');
      const before = ctx.requests.length;
      ctx.check((await ctx.call('AckQuests', [])) === 0, 'empty ack');
      ctx.expectRequests(before, 'empty ack makes no request');

      const REPORT = 'AB12CD34-0000-4000-8000-00000000F00D';
      const facts = await ctx.call('ReportQuestFacts', [{ Key: 'game.laser_win', Dims: { weapon: 'laser', bad: { x: 1 }, n: 2, inf: Infinity } }, { Key: 'game.laser_win', Value: 3 }], { reportId: REPORT });
      const body = lastBody(ctx);
      const report = REPORT.toLowerCase();
      ctx.check(body.Ref === report && body.Hash === serverHmac(body.EncryptedData, payloadHmacKey(PRIV)), 'facts report: lowercased ref, hash with the private key');
      const sent = JSON.parse(serverDecrypt(body.EncryptedData, payloadAesKey(report, PRIV)));
      ctx.check(sent.Ref === report && sent.Facts.length === 2 && sent.Facts[0].Dims.weapon === 'laser' && sent.Facts[0].Dims.n === 2 &&
        !('bad' in sent.Facts[0].Dims) && !('inf' in sent.Facts[0].Dims) && !('Value' in sent.Facts[0]) && sent.Facts[1].Value === 3 && !('Dims' in sent.Facts[1]),
        'facts encrypted with the report id as salt; dims cleaned');
      ctx.check(facts.ReportId === report && facts.Accepted === 1 && facts.Dropped === 1 && facts.Completed[0] === 'daily_lasers', 'facts result mapped');
      await ctx.call('ReportQuestFacts', [{ Key: 'game.x' }]);
      ctx.check(/^[0-9a-f-]{36}$/.test(lastBody(ctx).Ref), 'a report id is made when none is passed');

      const n = ctx.requests.length;
      for (const bad of [[], [{ Key: '' }], [{ Key: 'game.x', Value: -1 }], [{ Key: 'game.x', Value: 1.5 }], Array.from({ length: 33 }, () => ({ Key: 'game.x' }))]) {
        await ctx.call('ReportQuestFacts', bad);
        ctx.check(ctx.lastError()?.isQuestError && ctx.lastError()?.code === mod.QuestErrorCode.InvalidFacts, 'invalid facts refused');
      }
      await ctx.call('ReportQuestFacts', [{ Key: 'game.x' }], { reportId: 'not-a-guid' });
      ctx.check(ctx.lastError()?.code === mod.QuestErrorCode.InvalidFacts, 'reportId must be a GUID');
      ctx.expectRequests(n, 'invalid facts make no request');

      ctx.route('POST /Quests/fact', json({ Error: 'InvalidSignature', Message: 'Bad hash' }, 400));
      await ctx.call('ReportQuestFacts', [{ Key: 'game.x' }], { reportId: REPORT });
      ctx.check(ctx.lastError()?.code === mod.QuestErrorCode.InvalidSignature && ctx.lastError()?.reportId === report, 'a failed report carries its id');

      // Facts ride on signed results.
      const start = await ctx.call('StartGoalAttempt', GOAL_ID);
      await ctx.call('CompleteGoalAttempt', start.Attempt, 10, { facts: [{ Key: 'game.boss_hit', Value: 2 }] });
      const goalPayload = JSON.parse(serverDecrypt(lastBody(ctx).EncryptedData, payloadAesKey(GOAL_ATTEMPT_ID, PRIV)));
      ctx.check(goalPayload.Facts[0].Key === 'game.boss_hit' && goalPayload.Facts[0].Value === 2, 'facts on a goal attempt');
      await ctx.call('CompleteGoalAttempt', start.Attempt, 10, { facts: [] });
      ctx.check(!('Facts' in JSON.parse(serverDecrypt(lastBody(ctx).EncryptedData, payloadAesKey(GOAL_ATTEMPT_ID, PRIV)))), 'empty facts left out');
      await ctx.call('CompletePractice', 100, { facts: [{ Key: 'game.no_damage' }] });
      const practicePayload = JSON.parse(serverDecrypt(lastBody(ctx).Data, practiceAesKey(USER_ID, PRIV)));
      ctx.check(practicePayload.Facts[0].Key === 'game.no_damage' && practicePayload.Score === 100, 'facts on a practice run');
      const m = ctx.requests.length;
      await ctx.call('ReportGhostResult', GHOST_MATCH_ID, mod.GhostOutcome.Win, null, null, [{ Key: 'game.x', Value: -5 }]);
      ctx.check(ctx.lastError()?.isQuestError && ctx.lastError()?.code === mod.QuestErrorCode.InvalidFacts, 'invalid facts on a ghost report refused');
      ctx.expectRequests(m, 'nothing sent');

      const loadout = await ctx.call('GetLoadout');
      ctx.check(loadout.Slots.length === 3 && loadout.Slots[0].ItemId === 900 && loadout.Slots[1].ItemId === null && loadout.Slots[1].Owned.length === 0, 'loadout mapped, null Owned becomes [], null slots dropped');
      ctx.check(loadout.Slots[0].Code === null && loadout.Slots[1].Code === 'banner_vanguard' && loadout.Slots[2].Code === null && loadout.Slots[2].OwnedCodes.length === 0, 'worn and owned codes mapped');
      ctx.check(loadout.Cosmetics.length === 2 && loadout.Cosmetics[0].SourceRef === 'rank_hunter' && loadout.Cosmetics[1].Source === 'admin' && loadout.Cosmetics[1].SourceRef === null, 'owned cosmetics mapped');
      const worn = await ctx.call('SetLoadout', 'paint', 901);
      ctx.check(lastRequest(ctx).method === 'PUT' && lastBody(ctx).Slot === 'paint' && lastBody(ctx).ItemId === 901 && !('Code' in lastBody(ctx)) && worn.Slots[0].ItemId === 901, 'set loadout: no Code for an item');
      await ctx.call('SetLoadout', 'paint', null);
      ctx.check(lastBody(ctx).ItemId === null && !('Code' in lastBody(ctx)), 'take a slot off');
      const cosmetic = await ctx.call('SetLoadout', 'paint', 'paint_pathfinder');
      ctx.check(lastBody(ctx).Code === 'paint_pathfinder' && lastBody(ctx).ItemId === null && cosmetic.Slots[0].Code === 'paint_pathfinder' && cosmetic.Cosmetics.length === 0, 'wear a cosmetic by code');
      await ctx.call('SetLoadout', 'paint', '');
      ctx.check(lastBody(ctx).ItemId === null && !('Code' in lastBody(ctx)), 'an empty code takes the slot off');
      await ctx.call('ClearLoadout', 'trail');
      ctx.check(lastRequest(ctx).method === 'PUT' && lastBody(ctx).Slot === 'trail' && lastBody(ctx).ItemId === null && !('Code' in lastBody(ctx)), 'clear a slot');
      const k = ctx.requests.length;
      await ctx.call('ClearLoadout', '');
      ctx.check(ctx.lastError()?.isQuestError && ctx.lastError()?.code === mod.QuestErrorCode.SlotNotFound, 'an empty slot is refused');
      ctx.expectRequests(k, 'an empty slot makes no request');

      const failures = [
        ['GET /Quests', 'GetQuests', [], json({ Error: 'QuestsDisabled', Message: 'Off' }, 400), mod.QuestErrorCode.QuestsDisabled],
        ['POST /Quests/claim', 'ClaimQuest', ['x'], json({ Error: 'NotClaimable', Message: 'No' }, 400), mod.QuestErrorCode.NotClaimable],
        ['POST /Quests/ack', 'AckQuests', [[QUEST_GRANT_ID]], text('Bad Gateway', 502), mod.QuestErrorCode.Unknown],
        ['GET /Loadout', 'GetLoadout', [], json({ Error: 'LoadoutDisabled', Message: 'None' }, 400), mod.QuestErrorCode.LoadoutDisabled],
        ['PUT /Loadout', 'SetLoadout', ['paint', 5], json({ Error: 'ItemNotOwned', Message: 'No' }, 400), mod.QuestErrorCode.ItemNotOwned],
        ['PUT /Loadout', 'SetLoadout', ['paint', 'Bad Code'], json({ Error: 'InvalidRequest', Message: 'Bad code' }, 400), mod.QuestErrorCode.InvalidRequest],
        ['PUT /Loadout', 'ClearLoadout', ['paint'], json({ Error: 'Busy', Message: 'Slow down' }, 429), mod.QuestErrorCode.Busy],
        ['GET /Cosmetics/catalog', 'GetCosmeticCatalog', [], json({ Error: 'LoadoutDisabled', Message: 'None' }, 400), mod.QuestErrorCode.LoadoutDisabled],
        ['POST /Loadout/players', 'GetLoadouts', [[1]], json({ Error: 'BrandNewCode', Message: 'Future' }, 400), mod.QuestErrorCode.Unknown],
      ];
      for (const [route, method, args, failure, code] of failures) {
        ctx.route(route, failure);
        await ctx.call(method, ...args);
        ctx.check(ctx.lastError()?.isQuestError === true && ctx.lastError()?.code === code && ctx.lastError()?.reportId === null, `${method}: ${code}`);
      }
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'In-app purchases: products, buy with a made or given id, settle, history, error codes carry the id',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', config(mod));
      await ctx.call('Authentication', PLATFORM_TOKEN);

      const shop = await ctx.call('GetPurchaseProducts');
      ctx.check(lastRequest(ctx).url === `${API}/Purchases/products` && lastRequest(ctx).headers.Authorization === `Bearer ${JWT}`, 'products url and token');
      const [pack, reroll, big] = shop.Products;
      ctx.check(pack.Price === '100' && pack.Currency === 'PLAYR' && pack.Available === true && pack.MaxPerPlayer === 1 && pack.Purchased === 0, 'product mapped');
      ctx.check(pack.MaxPerRun === null && pack.PurchasedThisRun === 0 && pack.GrantedByGame === false, 'product without a per-run limit');
      ctx.check(reroll.MaxPerRun === 3 && reroll.PurchasedThisRun === 3 && reroll.GrantedByGame === true && reroll.Available === false && reroll.Rewards.length === 0, 'per-run product mapped, may have no rewards');
      ctx.check(pack.Rewards[0].ItemId === 561 && pack.Rewards[0].IsShard === true && pack.Rewards[0].Quantity === 5, 'product rewards reuse the campaign reward shape');
      ctx.check(big.Price === null && big.Available === false && big.MaxPerPlayer === null && big.Name === '' && big.Description === null && big.Rewards.length === 0 && big.Purchased === 2,
        'sparse product: null price, no limit, [] rewards');
      ctx.check(big.MaxPerRun === null && big.PurchasedThisRun === 0 && big.GrantedByGame === false, 'sparse product: per-run fields default');

      await ctx.call('GetPurchaseProducts', 'run:1/a b');
      ctx.check(lastRequest(ctx).url === `${API}/Purchases/products?runId=${encodeURIComponent('run:1/a b')}`, 'run id is URL-encoded in the products query');
      await ctx.call('GetPurchaseProducts', '');
      ctx.check(lastRequest(ctx).url === `${API}/Purchases/products`, 'an empty run id counts as none');
      await ctx.call('GetPurchaseProducts', null);
      ctx.check(lastRequest(ctx).url === `${API}/Purchases/products`, 'no run id, no query');

      const bought = await ctx.call('Purchase', 'starter_pack', PURCHASE_ID);
      ctx.check(lastRequest(ctx).method === 'POST' && lastRequest(ctx).url === `${API}/Purchases/buy` && lastBody(ctx).ProductKey === 'starter_pack' && lastBody(ctx).PurchaseId === PURCHASE_ID, 'buy with a given id');
      ctx.check(bought.PurchaseId === PURCHASE_ID && bought.Status === 'Delivered' && bought.Price === '100' && bought.BalanceAfter === '412.5' && bought.FailureReason === null, 'purchase mapped');
      ctx.check(bought.RunId === 'run-0001' && !('RunId' in lastBody(ctx)), 'purchase RunId mapped; no RunId sent when none given');
      await ctx.call('Purchase', 'extra_reroll', PURCHASE_ID, 'run-0001');
      ctx.check(lastBody(ctx).RunId === 'run-0001' && lastBody(ctx).ProductKey === 'extra_reroll' && lastBody(ctx).PurchaseId === PURCHASE_ID, 'buy with a run id');
      await ctx.call('Purchase', 'extra_reroll', null, '');
      ctx.check(!('RunId' in lastBody(ctx)), 'an empty run id counts as none');
      ctx.route('POST /Purchases/buy', json({ ...PURCHASE, RunId: null }));
      ctx.check((await ctx.call('Purchase', 'starter_pack', PURCHASE_ID)).RunId === null, 'purchase RunId null stays null');
      ctx.route('POST /Purchases/buy', json({ ...PURCHASE, RunId: undefined }));
      ctx.check((await ctx.call('Purchase', 'starter_pack', PURCHASE_ID)).RunId === null, 'missing purchase RunId becomes null');
      ctx.route('POST /Purchases/buy', json(PURCHASE));
      ctx.check(bought.Rewards[0].Source === 'Purchase' && bought.Rewards[0].Items[0].Name === 'Laser module' && bought.ChargedAt !== null && bought.DeliveredAt !== null && bought.RefundedAt === null, 'purchase rewards use the recent-reward shape');

      await ctx.call('Purchase', 'starter_pack');
      ctx.check(/^[0-9a-f-]{36}$/.test(lastBody(ctx).PurchaseId), 'an id is made when none is passed');
      await ctx.call('Purchase', 'starter_pack', '');
      ctx.check(/^[0-9a-f-]{36}$/.test(lastBody(ctx).PurchaseId), 'an empty id counts as none');
      const n = ctx.requests.length;
      await ctx.call('Purchase', '');
      ctx.check(ctx.lastError()?.isPurchaseError && ctx.lastError()?.code === mod.PurchaseErrorCode.ProductNotFound && /^[0-9a-f-]{36}$/.test(ctx.lastError()?.purchaseId), 'empty product key refused with an id');
      ctx.expectRequests(n, 'empty product key makes no request');

      const got = await ctx.call('GetPurchase', PURCHASE_ID);
      ctx.check(lastRequest(ctx).method === 'GET' && lastRequest(ctx).url === `${API}/Purchases/${PURCHASE_ID}` && got.Status === 'Delivered', 'get purchase');
      const odd = 'a b/c?d';
      ctx.route(`GET /Purchases/${encodeURIComponent(odd)}`, json({ ...PURCHASE, PurchaseId: odd, Status: 'Delivering', Rewards: null, ChargedAt: null }));
      const encoded = await ctx.call('GetPurchase', odd);
      ctx.check(lastRequest(ctx).url === `${API}/Purchases/${encodeURIComponent(odd)}` && encoded.Rewards.length === 0 && encoded.ChargedAt === null, 'purchase id is URL-encoded, null Rewards becomes []');

      const history = await ctx.call('GetPurchaseHistory');
      ctx.check(lastRequest(ctx).url === `${API}/Purchases/history?limit=20`, 'default history limit');
      ctx.check(history.Purchases.length === 2 && history.Purchases[1].Status === 'Refunded' && history.Purchases[1].Rewards.length === 0 &&
        history.Purchases[1].Price === null && history.Purchases[1].ProductKey === '', 'history mapped, sparse entry defaulted');
      ctx.check(history.Purchases[0].RunId === 'run-0001' && history.Purchases[1].RunId === null, 'history carries RunId, sparse entry null');
      await ctx.call('GetPurchaseHistory', 500);
      ctx.check(new URL(lastRequest(ctx).url).searchParams.get('limit') === '100', 'history limit clamped');
      await ctx.call('GetPurchaseHistory', 0);
      ctx.check(new URL(lastRequest(ctx).url).searchParams.get('limit') === '20', 'zero history limit falls back to 20');
      ctx.route('GET /Purchases/history', json({}));
      ctx.check((await ctx.call('GetPurchaseHistory')).Purchases.length === 0, 'missing Purchases becomes []');

      // Every refusal of the contract keeps its code, and the id of the call travels with it.
      const codes = ['ProductNotFound', 'ProductUnavailable', 'LimitReached', 'InsufficientFunds', 'KycRequired', 'NotLinked', 'ReloginRequired',
        'PaymentPending', 'PaymentUnavailable', 'PurchaseIdReused', 'PlayerNotFound'];
      for (const code of codes) {
        ctx.route('POST /Purchases/buy', json({ Error: code, Message: 'No' }, 400));
        await ctx.call('Purchase', 'starter_pack', PURCHASE_ID);
        ctx.check(ctx.lastError()?.isPurchaseError === true && ctx.lastError()?.code === mod.PurchaseErrorCode[code] && ctx.lastError()?.purchaseId === PURCHASE_ID, `buy: ${code} carries the id`);
      }
      ctx.route('POST /Purchases/buy', text('Bad Gateway', 502));
      await ctx.call('Purchase', 'starter_pack', PURCHASE_ID);
      ctx.check(ctx.lastError()?.code === mod.PurchaseErrorCode.Unknown && ctx.lastError()?.purchaseId === PURCHASE_ID, 'buy: an unreadable answer is Unknown and carries the id');
      ctx.route('POST /Purchases/buy', json({ Error: 'BrandNewCode', Message: 'Future' }, 400));
      await ctx.call('Purchase', 'starter_pack', PURCHASE_ID);
      ctx.check(ctx.lastError()?.code === mod.PurchaseErrorCode.Unknown, 'an unknown code is Unknown');
      ctx.route('POST /Purchases/buy', networkError());
      await ctx.call('Purchase', 'starter_pack', PURCHASE_ID);
      ctx.check(ctx.lastError()?.isPurchaseError === true && ctx.lastError()?.code === mod.PurchaseErrorCode.Unknown && ctx.lastError()?.purchaseId === PURCHASE_ID, 'buy: a network error is Unknown and carries the id');
      await ctx.call('Purchase', 'starter_pack');
      ctx.check(ctx.lastError()?.isPurchaseError === true && /^[0-9a-f-]{36}$/.test(ctx.lastError()?.purchaseId) && ctx.lastError()?.purchaseId === lastBody(ctx).PurchaseId,
        'the made id is the one that failed, and the one that was sent');

      ctx.route(`GET /Purchases/${PURCHASE_ID}`, json({ Error: 'PurchaseNotFound', Message: 'No' }, 400));
      await ctx.call('GetPurchase', PURCHASE_ID);
      ctx.check(ctx.lastError()?.isPurchaseError === true && ctx.lastError()?.code === mod.PurchaseErrorCode.PurchaseNotFound && ctx.lastError()?.purchaseId === PURCHASE_ID, 'GetPurchase: PurchaseNotFound carries the id');
      ctx.route('GET /Purchases/products', json({ Error: 'NotLinked', Message: 'No account' }, 400));
      await ctx.call('GetPurchaseProducts');
      ctx.check(ctx.lastError()?.isPurchaseError === true && ctx.lastError()?.code === mod.PurchaseErrorCode.NotLinked && ctx.lastError()?.purchaseId === null, 'products: NotLinked, no id');
      ctx.route('GET /Purchases/history', text('oops', 500));
      await ctx.call('GetPurchaseHistory');
      ctx.check(ctx.lastError()?.code === mod.PurchaseErrorCode.Unknown && ctx.lastError()?.purchaseId === null, 'history: Unknown, no id');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Config validation rejects before any request and keeps the previous config',
    async run(ctx) {
      const { mod } = ctx;
      await ctx.call('Initialize', tokenConfig(mod));
      const n = ctx.requests.length;
      await ctx.call('Initialize', config(mod, { privateGameKey: PUB + PRIV }));
      await ctx.call('Initialize', config(mod, { privateGameKey: PRIV + '\n' }));
      await ctx.call('Initialize', undefined);
      await ctx.call('Initialize', config(mod, { privateGameKey: 'short' }));
      ctx.expectRequests(n, 'rejected configs make no request');
      await ctx.call('GetBalance', false);
      ctx.check(lastRequest(ctx).headers['X-User-Key'] === PUB && lastRequest(ctx).url.startsWith(API), 'old config still in use');
    },
  },

  // -------------------------------------------------------------------------------------------
  {
    name: 'Payload signer: LocalPayloadSigner, keyless Initialize, failed and throwing signers, sessions, server headers',
    async run(ctx) {
      const { mod } = ctx;
      const K = mod.PayloadKind;
      const L = ctx.cls('LocalPayloadSigner');
      for (const [kind, id] of [[K.Practice, '4242'], [K.Practice, '123456789'], [K.Room, 'sess-9f3a2b1c-0000'],
        [K.Tournament, 'score-uuid-0001-aaaa'], [K.Campaign, 'attempt-0001'], [K.Ghost, GHOST_MATCH_ID], [K.CommunityGoal, GOAL_ATTEMPT_ID]]) {
        await ctx.step(`Salt ${kind} ${id}`, () => L.Salt(kind, id));
      }
      const local = new L(PRIV);
      await ctx.step('LocalPayloadSigner.Sign', () => local.Sign(K.Room, 'sess-9f3a2b1c-0000', '{"Score":1}'));
      const blob = await ctx.step('LocalPayloadSigner.EncryptSession', () => local.EncryptSession(String(USER_ID), SAVED_STATE));
      ctx.check(blob === SAVED_SESSION.Data, 'EncryptSession produces the saved-session blob');
      ctx.check((await ctx.step('LocalPayloadSigner.DecryptSession', () => local.DecryptSession(String(USER_ID), blob))) === SAVED_STATE, 'DecryptSession restores it');

      // The game's signer: signs with the same key, records every call, and fails on demand.
      const calls = [];
      let mode = 'sign';
      const inner = new mod.LocalPayloadSigner(PRIV);
      const answer = async (method, args) => {
        calls.push([method, mode, ...args]);
        if (mode === 'null') return null;
        if (mode === 'empty') return method === 'Sign' ? { Data: '', Hash: 'h' } : '';
        if (mode === 'throw') throw new Error('signer offline');
        return inner[method](...args);
      };
      const signer = {
        Sign: (...args) => answer('Sign', args),
        EncryptSession: (...args) => answer('EncryptSession', args),
        DecryptSession: (...args) => answer('DecryptSession', args),
      };
      const { privateGameKey, ...keyless } = tokenConfig(mod);
      await ctx.call('Initialize', { ...keyless, payloadSigner: signer });
      ctx.check(privateGameKey === PRIV && ctx.requests.length === 4, 'keyless config authenticates like a key config');

      const sessionId = 'sess-9f3a2b1c-0000';
      ctx.sdk.RecordEvent_Client('jump');
      ctx.sdk.RecordCollected_Client('chest_1');
      for (const failing of ['null', 'empty', 'throw']) {
        mode = failing;
        const before = ctx.requests.length;
        await ctx.call('EndRoomSP', ROOM_A.id, sessionId, 10, USER_ID);
        ctx.check(ctx.requests.length === before, `${failing}: nothing sent`);
        await ctx.call('GetCurrentSessionEvents_Client');
        await ctx.call('GetCurrentSessionCollected_Client');
      }
      mode = 'sign';
      await ctx.call('EndRoomSP', ROOM_A.id, sessionId, 10, USER_ID);
      ctx.check(lastRequest(ctx).url.includes('/Rooms/end-room-sp'), 'signed room result sent');

      mode = 'null';
      await ctx.call('ResultTournament_Client', TOURNAMENT_ID, 'score-uuid-0001-aaaa', 5, true);
      await ctx.call('CompletePractice', 77);
      await ctx.call('StartCampaignLevel', 'level-0002');
      await ctx.call('CompleteCampaignLevel', { score: 1 });
      ctx.check(ctx.lastError()?.isCampaignError && ctx.lastError().code === 'Unknown', 'campaign: CampaignError Unknown');
      ctx.check(ctx.sdk.GetActiveCampaignAttempt() !== null, 'campaign attempt kept');
      await ctx.call('ReportGhostResult', GHOST_MATCH_ID.toUpperCase(), mod.GhostOutcome.Win);
      ctx.check(ctx.lastError()?.isGhostError && ctx.lastError().code === 'Unknown', 'ghost: GhostError Unknown');
      await ctx.call('CompleteGoalAttempt', { AttemptId: GOAL_ATTEMPT_ID.toUpperCase(), GoalId: GOAL_ID }, 3);
      ctx.check(ctx.lastError()?.isCommunityGoalError && ctx.lastError().code === 'Unknown', 'goal: CommunityGoalError Unknown');
      mode = 'sign';
      await ctx.call('ResultTournament_Client', TOURNAMENT_ID, 'score-uuid-0001-aaaa', 5, true);
      await ctx.call('CompletePractice', 77);
      await ctx.call('CompleteCampaignLevel', { score: 1 });
      await ctx.call('ReportGhostResult', GHOST_MATCH_ID.toUpperCase(), mod.GhostOutcome.Win);
      await ctx.call('CompleteGoalAttempt', { AttemptId: GOAL_ATTEMPT_ID.toUpperCase(), GoalId: GOAL_ID }, 3);

      // Sessions go through EncryptSession / DecryptSession.
      mode = 'null';
      await ctx.call('CreateSession_Client', '{"level":1}', mod.GameTypeEnum.Rooms, ROOM_A.id, 'sess-0007');
      await ctx.call('ReconnectToUnfinishedSession_Client', SAVED_SESSION.Id);
      await ctx.call('UpdateSession_Client', '{"level":2}');
      ctx.check(/No active client session/.test(ctx.lastError()?.message), 'a failed reconnect restores nothing');
      mode = 'sign';
      ctx.check((await ctx.call('ReconnectToUnfinishedSession_Client', SAVED_SESSION.Id)) === SAVED_STATE, 'reconnect decrypted by the signer');
      mode = 'empty';
      await ctx.call('UpdateSession_Client', '{"level":2}');
      mode = 'sign';
      await ctx.call('UpdateSession_Client', '{"level":2}');
      ctx.check(lastBody(ctx).Id === SAVED_SESSION.Id, 'the session survived the failed update');
      await ctx.call('CreateSession_Client', '{"level":1}', mod.GameTypeEnum.Rooms, ROOM_A.id, 'sess-0007');

      // Without a key there is no X-Server-Key.
      await ctx.call('ResultTournament_Server', TOURNAMENT_ID, 'score-uuid-0001-aaaa', 50, PLATFORM_ID, true);
      ctx.check(lastRequest(ctx).headers['X-Server-Key'] === undefined && lastRequest(ctx).headers['X-User-Key'] === PUB, 'no X-Server-Key');

      ctx.record('signer calls', calls);
    },
  },
];
