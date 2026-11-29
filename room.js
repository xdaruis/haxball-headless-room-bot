import { createDebouncedQueue } from './rosterQueue.js';
import { saveRoomAdmins } from './config.js';

/* VARIABLES */

const FONT_FORMAT = {
    bold: 'bold',
}
/* ROOM */

const cfg = globalThis.roomConfig;
const identityStore = globalThis.identityStore;
const configFile = cfg.configFile ?? null;
const roomName = cfg.roomName;
const maxPlayers = cfg.maxPlayers;
const roomPublic = cfg.public;
const token = cfg.token;

var roomWebhook = cfg.roomWebhook;
var gameWebhook = cfg.gameWebhook;
var fetchRecordingVariable = cfg.fetchRecording;
var timeLimit = cfg.timeLimit;
var scoreLimit = cfg.scoreLimit;

var gameConfig = {
    roomName: roomName,
    maxPlayers: maxPlayers,
    public: roomPublic,
    noPlayer: true,
};

if (
    cfg.geo &&
    typeof cfg.geo.code === 'string' &&
    typeof cfg.geo.lat === 'number' &&
    typeof cfg.geo.lon === 'number'
) {
    gameConfig.geo = {
        code: cfg.geo.code,
        lat: cfg.geo.lat,
        lon: cfg.geo.lon,
    };
}

if (typeof token == 'string' && token.length == 39) {
    gameConfig.token = token;
}

var room = globalThis.HBInit(gameConfig);

var stadiumCatalog = globalThis.stadiumCatalog ?? [];
var currentStadium = '';

room.setScoreLimit(scoreLimit);
room.setTimeLimit(timeLimit);
room.setTeamsLock(true);
room.setKickRateLimit(6, 0, 0);

var masterPassword = 10000 + getRandomInt(90000);
var roomPassword = '';

/* OPTIONS */

// golden-goal OT minutes after regulation tie; 0 = instant draw at full time
var drawTimeLimit = typeof cfg.drawTimeLimit === 'number' ? cfg.drawTimeLimit : 1;
var teamSize = cfg.teamSize;
var stadiumKeys = cfg.stadiumKeys;
var maxAdmins = cfg.maxAdmins;
var disableBans = cfg.disableBans;
var debugMode = cfg.debugMode;
var kickoffAfkWarnSeconds = typeof cfg.kickoffAfkWarnSeconds === 'number' ? cfg.kickoffAfkWarnSeconds : 10;
var kickoffAfkForfeitSeconds = typeof cfg.kickoffAfkForfeitSeconds === 'number' ? cfg.kickoffAfkForfeitSeconds : 20;
var kickoffAfkWindowSeconds = typeof cfg.kickoffAfkWindowSeconds === 'number' ? cfg.kickoffAfkWindowSeconds : 30;
var forfeitGraceSeconds = typeof cfg.forfeitGraceSeconds === 'number' ? cfg.forfeitGraceSeconds : 10;
var afkInactivitySeconds = typeof cfg.afkInactivitySeconds === 'number' ? cfg.afkInactivitySeconds : 12;
var afkMinDurationMinutes = typeof cfg.afkMinDurationMinutes === 'number' ? cfg.afkMinDurationMinutes : 1;
var afkMaxDurationMinutes = typeof cfg.afkMaxDurationMinutes === 'number' ? cfg.afkMaxDurationMinutes : 30;
var afkCooldownMinutes = typeof cfg.afkCooldownMinutes === 'number' ? cfg.afkCooldownMinutes : 10;
const AFK_EXPIRE_GRACE_SECONDS = 60;
const AFK_EXPIRE_FINAL_WARN_SECONDS = 15;
var chooseTime = typeof cfg.chooseTimeSeconds === 'number' ? cfg.chooseTimeSeconds : 10;
var discordLink = typeof cfg.discordLink === 'string' ? cfg.discordLink.trim() : '';
// Public Discord reminder needs both thresholds, so a busy room hears it at most every ~4 matches / 15 min.
const DISCORD_REMINDER_MATCHES = 4;
const DISCORD_REMINDER_MINUTES = 15;
var matchesSinceDiscordReminder = 0;
var lastDiscordReminderAt = Date.now();
// Anti-bot: spam bots arrive on fresh auths with 0 wins. 0 disables either check.
var chatMinWins = typeof cfg.chatMinWins === 'number' ? cfg.chatMinWins : 2;
var captchaSeconds = typeof cfg.captchaSeconds === 'number' ? cfg.captchaSeconds : 60;
const CAPTCHA_MAX_ATTEMPTS = 3;
const CAPTCHA_REMIND_SECONDS = 15;
/** Text-only messages re-send the prompt at most this often (bots spamming text just hit the timeout). */
const CAPTCHA_REPROMPT_MIN_MS = 5000;
// No per-player country in HaxBall, so the regional languages are all shown at once; the digits read the same everywhere.
const CAPTCHA_PROMPT_LINES = [
    (code) => `🇷🇴 Scrie ${code} în chat ca să joci`,
    (code) => `🇷🇺 Напиши ${code} в чат, чтобы играть`,
    (code) => `🇵🇱 Wpisz ${code} na czacie, aby grać`,
    (code) => `🇭🇺 Írd be a chatbe: ${code}, hogy játszhass`,
    (code) => `🇧🇬 Напиши ${code} в чата, за да играеш`,
    (code) => `🇷🇸 Ukucaj ${code} u čet da igraš`,
];
// Plural forms assume the default chatMinWins of 2.
const CHAT_LOCK_LINES = [
    (n, wins) => `🔒 Chat unlocks after ${n} wins (you have ${wins}). Next message = kick. Commands work: !help`,
    (n) => `🇷🇴 Chatul se deblochează după ${n} victorii. Următorul mesaj = kick.`,
    (n) => `🇷🇺 Чат откроется после ${n} побед. Следующее сообщение = кик.`,
    (n) => `🇵🇱 Czat odblokuje się po ${n} wygranych. Następna wiadomość = kick.`,
    (n) => `🇭🇺 A chat ${n} győzelem után nyílik meg. A következő üzenet = kick.`,
    (n) => `🇧🇬 Чатът се отключва след ${n} победи. Следващо съобщение = кик.`,
    (n) => `🇷🇸 Čet se otključava posle ${n} pobede. Sledeća poruka = kick.`,
];
var captchaPending = new Map(); // player id -> { code, attempts, timeout, remind, deadline, lastPromptAt }; benched in spec until solved
var captchaPassedAuths = new Set(); // until restart, so a reconnect is not asked again
var chatLockWarned = new Set(); // player ids warned once; their next locked message kicks

var defaultSlowMode = 0.5;
var chooseModeSlowMode = 1;
var slowMode = defaultSlowMode;
var SMSet = new Set();

var hideClaimMessage = true;
var mentionPlayersUnpause = true;

/* OBJECTS */

class Goal {
    constructor(time, team, striker, assist) {
        this.time = time;
        this.team = team;
        this.striker = striker;
        this.assist = assist;
    }
}

class Game {
    constructor() {
        this.date = Date.now();
        this.scores = room.getScores();
        this.playerComp = getStartingLineups();
        this.compIndex = buildCompIndex(this.playerComp);
        this.goals = [];
        this.rec = room.startRecording();
        this.touchArray = [];
    }
}

class PlayerComposition {
    constructor(player, auth, timeEntry, timeExit) {
        this.player = player;
        this.auth = auth;
        this.timeEntry = timeEntry;
        this.timeExit = timeExit;
        this.inactivityTicks = 0;
        this.GKTicks = 0;
        this.goalsScoredTeam = 0;
        this.goalsConcededTeam = 0;
    }
}

class MutePlayer {
    constructor(name, id, auth) {
        this.id = MutePlayer.incrementId();
        this.name = name;
        this.playerId = id;
        this.auth = auth;
        this.unmuteTimeout = null;
    }

    static incrementId() {
        if (!this.latestId) this.latestId = 1
        else this.latestId++
        return this.latestId
    }

    setDuration(minutes) {
        this.unmuteTimeout = setTimeout(() => {
            room.sendAnnouncement(
                `Unmuted. Can chat again.`,
                this.playerId,
                announcementColor,
                FONT_FORMAT.bold,
                HaxNotification.CHAT
            );
            this.remove();
        }, minutes * 60 * 1000);
        muteArray.add(this);
    }

    remove() {
        clearTimeout(this.unmuteTimeout);
        this.unmuteTimeout = null;
        muteArray.removeById(this.id);
    }
}

class MuteList {
    constructor() {
        this.list = [];
    }

    add(mutePlayer) {
        this.list.push(mutePlayer);
        return mutePlayer;
    }

    getById(id) {
        var index = this.list.findIndex(mutePlayer => mutePlayer.id === id);
        if (index !== -1) {
            return this.list[index];
        }
        return null;
    }

    getByPlayerId(id) {
        var index = this.list.findIndex(mutePlayer => mutePlayer.playerId === id);
        if (index !== -1) {
            return this.list[index];
        }
        return null;
    }

    getByAuth(auth) {
        var index = this.list.findIndex(mutePlayer => mutePlayer.auth === auth);
        if (index !== -1) {
            return this.list[index];
        }
        return null;
    }

    removeById(id) {
        var index = this.list.findIndex(mutePlayer => mutePlayer.id === id);
        if (index !== -1) {
            this.list.splice(index, 1);
        }
    }

    removeByAuth(auth) {
        var index = this.list.findIndex(mutePlayer => mutePlayer.auth === auth);
        if (index !== -1) {
            this.list.splice(index, 1);
        }
    }
}

class BallTouch {
    constructor(player, time, goal, position) {
        this.player = player;
        this.time = time;
        this.goal = goal;
        this.position = position;
    }
}

class HaxStatistics {
    constructor(playerName = '') {
        this.playerName = playerName;
        this.games = 0;
        this.wins = 0;
        this.winrate = '0.00%';
        this.playtime = 0;
        this.goals = 0;
        this.assists = 0;
        this.CS = 0;
        this.ownGoals = 0;
    }
}

/* PLAYERS */

const Team = { SPECTATORS: 0, RED: 1, BLUE: 2 };
const State = { PLAY: 0, PAUSE: 1, STOP: 2 };
const Role = { PLAYER: 0, ADMIN_TEMP: 1, ADMIN_PERM: 2, MASTER: 3 };
const HaxNotification = { NONE: 0, CHAT: 1, MENTION: 2 };
const Situation = { STOP: 0, KICKOFF: 1, PLAY: 2, GOAL: 3 };

var gameState = State.STOP;
var playSituation = Situation.STOP;
var goldenGoal = false;

var playersAll = [];
var players = [];
var teamRed = [];
var teamBlue = [];
var teamSpec = [];

var teamRedStats = [];
var teamBlueStats = [];

var banList = [];

/* STATS */

var possession = [0, 0];
var actionZoneHalf = [0, 0];
var lastWinner = Team.SPECTATORS;
var streak = 0;
var pendingRebalance = false;
var pendingRebalanceFormat = null; // '2x2' | '3x3' cached at trigger — currentMatchFormat is null by reconcile time

const MATCH_FORMATS = ['1x1', '2x2', '3x3'];
const LEADERBOARD_TOP_HINT = '!top 2x2 · !elo · !stats · !ranks';
const ELO_DEFAULT = 1000;
const ELO_K = 24;
const ELO_PLACEMENT_GAMES = 10;
const ELO_TRUST_FLOOR = 0.33;
/** Compact ladder anchored at ELO_DEFAULT — tuned for ~200-player pools, not LoL-scale ceilings. */
const ELO_LADDER_BASE = ELO_DEFAULT;
const ELO_DIVISION_SPAN = 20;
const LOL_APEX_BASE = 1280;
const LOL_GRANDMASTER_BASE = 1320;
const CHALLENGER_SLOTS_PER_FORMAT = 3;
/** Forfeit tuning — 2× leaver / 0.5× winner on 90-Elo divisions; scale down with compact span. */
const ELO_FORFEIT_SPAN_REF = 90;
const ELO_FORFEIT_LEAVER_MULT = 1 + (ELO_DIVISION_SPAN / ELO_FORFEIT_SPAN_REF);
const ELO_FORFEIT_WINNER_MULT = 1 - 0.5 * (ELO_DIVISION_SPAN / ELO_FORFEIT_SPAN_REF);
/** Late sub who loses after playing less than this share of the match jumps the spec queue next match. */
const SUB_PRIORITY_MAX_SHARE = 0.5;
/** Coins come only from counted ranked matches, so fresh alts start with nothing to bet or bid. */
const COINS_PER_GAME = 5;
const COINS_PER_WIN = 5;
const COINS_PER_MVP = 10;
/** MVP score = 3·goals + 2·assists + 2·CS − 2·own goals; below this nobody stood out enough. */
const MVP_MIN_SCORE = 3;
const BET_MIN_STAKE = 10;
const BET_MAX_STAKE = 200;
/** Bets close at the first goal or after this much match time, whichever comes first. */
const BET_WINDOW_SECONDS = 30;
/** Win probability is clamped before computing payouts, capping a bet at ~6.7× its stake. */
const BET_ODDS_MIN = 0.15;
const BET_ODDS_MAX = 0.85;
const SKIP_MIN_BID = 100;
/** A mid-match leaver who rejoins within this window goes back to his team at his last position (match paused meanwhile). */
const RECONNECT_HOLD_SECONDS = 5;
const LOL_TIERS = [
    { name: 'Silver', emoji: '🥈', color: 0xc0c0c0 },
    { name: 'Gold', emoji: '🥇', color: 0xffca28 },
    { name: 'Platinum', emoji: '🍀', color: 0x26c6da },
    { name: 'Diamond', emoji: '💎', color: 0x42a5f5 },
];
const LOL_DIVISIONS = ['III', 'II', 'I'];
const LOL_APEX = [
    { name: 'Master', emoji: '🔮', color: 0xab47bc },
    { name: 'Grandmaster', emoji: '⚔', color: 0xef5350 },
    { name: 'Challenger', emoji: '👑', color: 0xffd54f },
];
const LOL_DIVISION_COUNT = LOL_TIERS.length * LOL_DIVISIONS.length;
var challengerAuthsByFormat = Object.fromEntries(MATCH_FORMATS.map((f) => [f, new Set()]));
const LADDER_VERSION = 2;
const LEGACY_LADDER = {
    span: 90,
    apexSpan: 90,
    divisionCount: 28,
    divisions: ['IV', 'III', 'II', 'I'],
    /** Iron/Bronze → Silver; Emerald → Diamond */
    tierToNew: [0, 0, 0, 1, 2, 3, 3],
};
const ELO_UNRANKED = {
    unranked: true,
    label: '🌀 Unranked',
    short: 'Unranked',
    emoji: '🌀',
    tierName: 'Unranked',
    color: 0x9e9e9e,
    tierIndex: 999,
};

function helpMore(cmd) {
    return `Bad command.\nMore: !help ${cmd}`;
}

var currentMatchFormat = null;

/* AUTH */

var authArray = [];
var adminList = [...cfg.admins];
var masterList = [...cfg.masters];

var masterSet = new Set();
var adminAuthSet = new Set();

function rebuildRoleSets() {
    masterSet = new Set(masterList);
    adminAuthSet = new Set(adminList.map((a) => a[0]));
}

rebuildRoleSets();

/* VOTE BAN */
const VOTEBAN_MIN_CONNS = 4;          // distinct connections (real people) required in room
const VOTEBAN_WINDOW_MS = 45000;      // time to gather all yes votes
const VOTEBAN_DURATION_MS = 300000;   // 5 min ban
const VOTEBAN_COOLDOWN_MS = 180000;   // 3 min between vote bans
const VOTEBAN_NEED_PLAYERS_MSG = `Need at least ${VOTEBAN_MIN_CONNS} players on different networks (not same IP/WiFi).`;

/* REJOIN ABUSE GUARD — leave twice within the window = short temp ban (stops lobby format flicker). */
const REJOIN_BAN_WINDOW_MS = 180000;   // 3 min: two leaves inside this window trigger the ban
const REJOIN_BAN_DURATION_MS = 180000; // 3 min temp ban

/* COMMANDS */

var commands = {
    help: {
        aliases: ['commands'],
        roles: Role.PLAYER,
        desc: `
All commands. One command: !help <name>
Example: !help bb`,
        function: helpCommand,
    },
    claim: {
        aliases: [],
        roles: Role.PLAYER,
        desc: false,
        function: masterCommand,
    },
    afk: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `
Go AFK. Spec: immediate. On team: queued until match ends.
Min ${afkMinDurationMinutes} min · wait ${afkCooldownMinutes} min between uses.
Stay AFK as long as you want while the room is quiet; once it fills past half you have up to ${afkMaxDurationMinutes} min, then type !afk within ${AFK_EXPIRE_GRACE_SECONDS}s or get kicked.`,
        function: afkCommand,
    },
    afks: {
        aliases: ['afklist'],
        roles: Role.PLAYER,
        desc: `List of AFK players.`,
        function: afkListCommand,
    },
    ignore: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `Hide a player's public, team, and private chat. !ignore #ID`,
        function: ignoreCommand,
    },
    unignore: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `
Show a player's chat again.
!unignore #ID  or  !unignore <number from !ignored>`,
        function: unignoreCommand,
    },
    ignored: {
        aliases: ['ignorelist'],
        roles: Role.PLAYER,
        desc: `List ignored players. Online players show their current #ID.`,
        function: ignoredCommand,
    },
    bb: {
        aliases: ['bye', 'gn', 'cya'],
        roles: Role.PLAYER,
        desc: `Leave room fast. Recommended.`,
        function: leaveCommand,
    },
    discord: {
        aliases: ['dc'],
        roles: Role.PLAYER,
        desc: discordLink ? `Discord invite link — report problems or chat with the community.` : false,
        function: discordCommand,
    },
    me: {
        aliases: ['stat', 'stats'],
        roles: Role.PLAYER,
        desc: `
Your stats. !stats or !stats 1x1 / 2x2 / 3x3`,
        function: globalStatsCommand,
    },
    rename: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `Change name on leaderboard. !rename [name]`,
        function: renameCommand,
    },
    games: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `Top 5 games. Optional: !games 2x2`,
        function: statsLeaderboardCommand,
    },
    wins: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `Top 5 wins. Optional: !wins 2x2`,
        function: statsLeaderboardCommand,
    },
    goals: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `Top 5 goals. Optional: !goals 2x2`,
        function: statsLeaderboardCommand,
    },
    assists: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `Top 5 assists. Optional: !assists 2x2`,
        function: statsLeaderboardCommand,
    },
    cs: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `Top 5 clean sheets (GK). Optional: !cs 2x2`,
        function: statsLeaderboardCommand,
    },
    playtime: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `Top 5 play time. Optional: !playtime 2x2`,
        function: statsLeaderboardCommand,
    },
    elo: {
        aliases: ['rank'],
        roles: Role.PLAYER,
        desc: `Top 5 Elo. Uses lobby format if omitted. Optional: !elo 2x2`,
        function: statsLeaderboardCommand,
    },
    mvps: {
        aliases: ['mvp'],
        roles: Role.PLAYER,
        desc: `Top 5 match MVPs (2x2 / 3x3). Optional: !mvps 3x3`,
        function: statsLeaderboardCommand,
    },
    coins: {
        aliases: ['bal', 'wallet'],
        roles: Role.PLAYER,
        desc: `
Your coins. Earn +${COINS_PER_GAME} per ranked game, +${COINS_PER_WIN} per win, +${COINS_PER_MVP} for MVP.
Spend them on !bet and !skip.`,
        function: coinsCommand,
    },
    bet: {
        aliases: [],
        roles: Role.PLAYER,
        desc: `
Spectators only. Bet coins on a team at the kickoff odds.
!bet red 50 · !bet blue 20 · !bet — odds and your bet
${BET_MIN_STAKE}-${BET_MAX_STAKE} coins, one bet per match, closes at the first goal or after ${BET_WINDOW_SECONDS}s.
Draw or cancelled match → bet returned.`,
        function: betCommand,
    },
    skip: {
        aliases: ['skipline'],
        roles: Role.PLAYER,
        desc: `
Bid coins to jump the spec queue. Highest bid goes first.
!skip (${SKIP_MIN_BID}) · !skip 250 — raise · !skip cancel
Coins are only spent when the skip puts you in a match. No two skips in a row.`,
        function: skipCommand,
    },
    ranks: {
        aliases: ['tiers'],
        roles: Role.PLAYER,
        desc: `Elo rank tiers — compact ladder, same thresholds per format.`,
        function: ranksCommand,
    },
    top: {
        aliases: ['lb', 'leaderboard'],
        roles: Role.PLAYER,
        desc: `
Top 5 wins by format: ${LEADERBOARD_TOP_HINT}
Also: !stats 2x2 · !wins 2x2 · !goals 2x2`,
        function: topCommand,
    },
    voteban: {
        aliases: ['vb'],
        roles: Role.PLAYER,
        desc: `
Start a 5 min vote ban. !voteban #ID
Example: !voteban #3
${VOTEBAN_NEED_PLAYERS_MSG}
Everyone else must type !yes within 45s.`,
        function: voteBanCommand,
    },
    yes: {
        aliases: ['voteyes'],
        roles: Role.PLAYER,
        desc: `Vote yes on a running vote ban. Alts on the same network count as one vote.`,
        function: voteYesCommand,
    },
    map: {
        aliases: ['maps'],
        roles: Role.ADMIN_TEMP,
        desc: `
Map list or load map. Game must be stopped.
!map — list · !map 2 — load map #2`,
        function: mapCommand,
    },
    rr: {
        aliases: [],
        roles: Role.ADMIN_TEMP,
        desc: `Restart game.`,
        function: restartCommand,
    },
    rrs: {
        aliases: [],
        roles: Role.ADMIN_TEMP,
        desc: `Swap teams and restart.`,
        function: restartSwapCommand,
    },
    swap: {
        aliases: ['s'],
        roles: Role.ADMIN_TEMP,
        desc: `Swap red/blue. Game must be stopped.`,
        function: swapCommand,
    },
    kickred: {
        aliases: ['kickr'],
        roles: Role.ADMIN_TEMP,
        desc: `Kick all red team. Optional reason after command.`,
        function: kickTeamCommand,
    },
    kickblue: {
        aliases: ['kickb'],
        roles: Role.ADMIN_TEMP,
        desc: `Kick all blue team. Optional reason after command.`,
        function: kickTeamCommand,
    },
    kickspec: {
        aliases: ['kicks'],
        roles: Role.ADMIN_TEMP,
        desc: `Kick all spectators. Optional reason after command.`,
        function: kickTeamCommand,
    },
    mute: {
        aliases: ['m'],
        roles: Role.ADMIN_TEMP,
        desc: `
Mute player chat. Default ${muteDuration} min.
!mute #ID [minutes]
Example: !mute #3 20`,
        function: muteCommand,
    },
    unmute: {
        aliases: ['um'],
        roles: Role.ADMIN_TEMP,
        desc: `
Unmute player.
!unmute #ID  or  !unmute <number from !mutes>
Example: !unmute #300 · !unmute 8`,
        function: unmuteCommand,
    },
    mutes: {
        aliases: [],
        roles: Role.ADMIN_TEMP,
        desc: `List muted players.`,
        function: muteListCommand,
    },
    clearbans: {
        aliases: [],
        roles: Role.MASTER,
        desc: `Unban all. Or: !clearbans <ban ID>`,
        function: clearbansCommand,
    },
    bans: {
        aliases: ['banlist'],
        roles: Role.MASTER,
        desc: `List banned players and IDs.`,
        function: banListCommand,
    },
    admins: {
        aliases: ['adminlist'],
        roles: Role.MASTER,
        desc: `List permanent admins.`,
        function: adminListCommand,
    },
    setadmin: {
        aliases: ['admin'],
        roles: Role.MASTER,
        desc: `
Give admin. !setadmin #ID
Example: !setadmin #3`,
        function: setAdminCommand,
    },
    setpermadmin: {
        aliases: ['permadmin'],
        roles: Role.MASTER,
        desc: `
Give permanent admin (saved to config). !setpermadmin #ID
Example: !setpermadmin #3`,
        function: setPermAdminCommand,
    },
    removeadmin: {
        aliases: ['unadmin'],
        roles: Role.MASTER,
        desc: `
Remove admin (saved to config). !removeadmin #ID  or  !removeadmin <number from !admins>
Example: !removeadmin #300 · !removeadmin 2`,
        function: removeAdminCommand,
    },
    password: {
        aliases: ['pw'],
        roles: Role.MASTER,
        desc: `
Set room password. !password <text>
Remove password: !password (empty)`,
        function: passwordCommand,
    },
    whois: {
        aliases: [],
        roles: Role.MASTER,
        desc: `Alt lookup. !whois #ID — shared WiFi, multi-IP, ranks.`,
        function: whoisCommand,
    },
};

/* GAME */

var lastTouches = Array(2).fill(null);
var lastTeamTouched;
var tickBallPosition = null;

var speedCoefficient = 100 / (5 * (0.99 ** 60 + 1));
var ballSpeed = 0;
var playerRadius = 15;
var ballRadius = 10;
var triggerDistance = playerRadius + ballRadius + 0.01;
var triggerDistanceSq = triggerDistance * triggerDistance;
var touchArrayMax = 5;

/* COLORS */

var welcomeColor = 0xc4ff65;
var announcementColor = 0xffefd6;
var infoColor = 0xbebebe;
var privateMessageColor = 0xffc933;
var redColor = 0xff4c4c;
var blueColor = 0x62cbff;
var warningColor = 0xffa135;
var errorColor = 0xa40000;
var successColor = 0x75ff75;
var defaultColor = null;

/* AUXILIARY */

var checkTimeVariable = false;
var checkStadiumVariable = true;
var endGameVariable = false;
var rankedForfeit = false;
var forfeitAuth = null;
var forfeitReason = null;
var formatBrokenMatch = false;
var matchLeavers = [];
var matchSubAuths = new Set();        // auths that joined a team after the forfeit grace window
var subPriorityIds = new Set();       // ids of late subs who lost — first in the pool on the next arrange
// Bets and skip bids only reserve coins; the record changes at settlement / skip use, so a restart or leave loses nothing.
var matchNumber = 0;                  // ++ on every game start; skip cooldown is measured in matches
var matchOdds = null;                 // { red, blue } win probabilities frozen at kickoff
var matchBets = new Map();            // auth → { auth, name, team, stake }
var skipBids = new Map();             // auth → { amount, at }
var skipUsedFor = new Map();          // auth → matchNumber the last used skip got them into
var skipPlacedAuths = new Set();      // auths the queue put on a team via their bid; charged at kickoff if still on a team
var reconnectHolds = new Map();       // auth → { player, team, position, timer } while a leaver may still reconnect
var reconnectPaused = false;          // game paused by a reconnect hold; released by cancelFillWait
var forfeitExemptLeaveIds = new Set();
var cancelGameVariable = false;
var kickFetchVariable = false;

var chooseMode = false;
var timeOutCap;
var capLeft = false;

var AFKSet = new Set();
var AFKQueuedSet = new Set();
var AFKMinSet = new Set();
var AFKCooldownSet = new Set();
var afkStartTime = new Map();   // playerId -> AFK entry timestamp
var afkMaxTimers = new Map();   // playerId -> max-duration timeout handle (absent = indefinite)

var voteBan = null;                   // { targetId, targetAuth, targetConn, targetName, yesConns:Set, timeout }
var voteBanCooldownUntil = 0;
var voteBannedAuths = new Map();      // auth -> expiry ms
var voteBannedConns = new Map();      // conn -> expiry ms

var recentLeaveTimes = new Map();     // auth|conn -> last leave/kick ts
var leaveBannedAuths = new Map();     // auth -> expiry ms
var leaveBannedConns = new Map();     // conn -> expiry ms
var guardExemptIds = new Set();       // ids bounced by the guard itself (don't re-count their leave)

var muteArray = new MuteList();
var muteDuration = 5;

var arranging = false;
var pendingStartMs = 2000;
var applyingTeams = false;
var lastSpecTime = new Map();

/* Deferred cleanup of per-id state (authArray, lastSpecTime) — ranked stats read leavers' auths after match end, so prune only once the game is stopped. */
var departedPlayerIds = new Set();
var pruneDepartedTimeout = null;

function schedulePruneDeparted(delayMs = 5000) {
    clearTimeout(pruneDepartedTimeout);
    pruneDepartedTimeout = setTimeout(pruneDepartedPlayers, delayMs);
}

function pruneDepartedPlayers() {
    pruneDepartedTimeout = null;
    if (departedPlayerIds.size === 0) return;
    if (gameState !== State.STOP) {
        schedulePruneDeparted(10000);
        return;
    }
    for (var id of departedPlayerIds) {
        delete authArray[id];
        lastSpecTime.delete(id);
        forfeitExemptLeaveIds.delete(id);
        guardExemptIds.delete(id);
    }
    departedPlayerIds.clear();
}

var stopTimeout;
var startTimeout;
var unpauseTimeout;
var fillTimeout;
var waitingForFill = false;
var kickOffTeam = Team.RED;
var kickoffWarnTimeout = null;
var kickoffWatchTimeout = null;
var kickoffClearTimeout = null;
var kickoffClockAtStart = 0;
var kickoffWatching = false;
var kickoffWatchPaused = false;
var kickoffPausedAt = 0;
var kickoffWarnFired = false;
var kickoffWarnDeadline = 0;
var kickoffForfeitDeadline = 0;
var kickoffClearDeadline = 0;
var emptyPlayer = {
    id: 0,
};
loadStadiumByKey(stadiumKeys.solo);

var game = new Game();

/* FUNCTIONS */

/* AUXILIARY FUNCTIONS */

function getDate() {
    let d = new Date();
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString();
}

/* MATH FUNCTIONS */

function getRandomInt(max) {
    // returns a random number between 0 and max-1
    return Math.floor(Math.random() * Math.floor(max));
}

function pointDistance(p1, p2) {
    var dx = p1.x - p2.x;
    var dy = p1.y - p2.y;
    return Math.sqrt(dx * dx + dy * dy);
}

function pointDistanceSq(p1, p2) {
    var dx = p1.x - p2.x;
    var dy = p1.y - p2.y;
    return dx * dx + dy * dy;
}

/* TIME FUNCTIONS */

function getHoursStats(time) {
    return Math.floor(time / 3600);
}

function getMinutesGame(time) {
    var t = Math.floor(time / 60);
    return `${Math.floor(t / 10)}${Math.floor(t % 10)}`;
}

function getMinutesReport(time) {
    return Math.floor(Math.round(time) / 60);
}

function getMinutesEmbed(time) {
    var t = Math.floor(Math.round(time) / 60);
    return `${Math.floor(t / 10)}${Math.floor(t % 10)}`;
}

function getMinutesStats(time) {
    return Math.floor(time / 60) - getHoursStats(time) * 60;
}

function getSecondsGame(time) {
    var t = Math.floor(time - Math.floor(time / 60) * 60);
    return `${Math.floor(t / 10)}${Math.floor(t % 10)}`;
}

function getSecondsReport(time) {
    var t = Math.round(time);
    return Math.floor(t - getMinutesReport(t) * 60);
}

function getSecondsEmbed(time) {
    var t = Math.round(time);
    var t2 = Math.floor(t - Math.floor(t / 60) * 60);
    return `${Math.floor(t2 / 10)}${Math.floor(t2 % 10)}`;
}

function getTimeGame(time) {
    return `[${getMinutesGame(time)}:${getSecondsGame(time)}]`;
}

function getTimeEmbed(time) {
    return `[${getMinutesEmbed(time)}:${getSecondsEmbed(time)}]`;
}

function getTimeStats(time) {
    if (getHoursStats(time) > 0) {
        return `${getHoursStats(time)}h${getMinutesStats(time)}m`;
    } else {
        return `${getMinutesStats(time)}m`;
    }
}

function getGoalGame() {
    return game.scores.red + game.scores.blue;
}

/* REPORT FUNCTIONS */

function findFirstNumberCharString(str) {
    let str_number = str[str.search(/[0-9]/g)];
    return str_number === undefined ? "0" : str_number;
}

function getIdReport() {
    var d = new Date();
    return `${d.getFullYear() % 100}${d.getMonth() < 9 ? '0' : ''}${d.getMonth() + 1}${d.getDate() < 10 ? '0' : ''}${d.getDate()}${d.getHours() < 10 ? '0' : ''}${d.getHours()}${d.getMinutes() < 10 ? '0' : ''}${d.getMinutes()}${d.getSeconds() < 10 ? '0' : ''}${d.getSeconds()}${findFirstNumberCharString(roomName)}`;
}

function getRecordingName(game) {
    let d = new Date();
    let redCap = game.playerComp[0][0] != undefined ? game.playerComp[0][0].player.name : 'Red';
    let blueCap = game.playerComp[1][0] != undefined ? game.playerComp[1][0].player.name : 'Blue';
    let day = d.getDate() < 10 ? '0' + d.getDate() : d.getDate();
    let month = d.getMonth() < 10 ? '0' + (d.getMonth() + 1) : (d.getMonth() + 1);
    let year = d.getFullYear() % 100 < 10 ? '0' + (d.getFullYear() % 100) : (d.getFullYear() % 100);
    let hour = d.getHours() < 10 ? '0' + d.getHours() : d.getHours();
    let minute = d.getMinutes() < 10 ? '0' + d.getMinutes() : d.getMinutes();
    return `${day}-${month}-${year}-${hour}h${minute}-${redCap}vs${blueCap}.hbr2`;
}

/** Fire-and-forget JSON webhook post — never throws into the game loop. */
function postWebhook(url, payload) {
    if (!url) return;
    fetch(url, {
        method: 'POST',
        body: JSON.stringify(payload),
        headers: { 'Content-Type': 'application/json' },
    }).catch((err) => console.error('[webhook] post failed:', err?.message ?? err));
}

function fetchRecording(game) {
    if (gameWebhook != "") {
        let form = new FormData();
        form.append(null, new File([game.rec], getRecordingName(game), { "type": "text/plain" }));
        form.append("payload_json", JSON.stringify({
            "username": roomName
        }));

        fetch(gameWebhook, {
            method: 'POST',
            body: form,
        }).catch((err) => console.error('[webhook] recording upload failed:', err?.message ?? err));
    }
}

/* FEATURE FUNCTIONS */

var aliasToCommand = (function () {
    const map = new Map();
    for (const [key, value] of Object.entries(commands)) {
        for (let alias of value.aliases) {
            map.set(alias, key);
        }
    }
    return map;
})();

function getCommand(commandStr) {
    if (commands.hasOwnProperty(commandStr)) return commandStr;
    return aliasToCommand.get(commandStr) ?? false;
}

function buildCompIndex(playerComp) {
    // auth -> PlayerComposition. Blue inserted first so red overwrites it,
    // preserving the original red-priority lookup order.
    const index = new Map();
    for (let c of playerComp[1]) index.set(c.auth, c);
    for (let c of playerComp[0]) index.set(c.auth, c);
    return index;
}

function rebuildCompIndex() {
    game.compIndex = buildCompIndex(game.playerComp);
}

function getPlayerAuth(player) {
    if (player == null) return null;
    return authArray[player.id]?.[0] ?? player.auth ?? null;
}

function getPlayerConn(player) {
    if (player == null) return null;
    return authArray[player.id]?.[1] ?? player.conn ?? null;
}

function getPlayerComp(player) {
    if (player == null || player.id == 0) return null;
    var auth = getPlayerAuth(player);
    if (!auth) return null;
    return game.compIndex.get(auth) ?? null;
}

function getTeamArray(team, includeAFK = true) {
    if (team == Team.RED) return teamRed;
    if (team == Team.BLUE) return teamBlue;
    if (includeAFK) {
      return playersAll.filter((p) => p.team === Team.SPECTATORS);
    }
    return teamSpec;
}

function recipientIgnoresSender(recipient, sender) {
    return identityStore.isIgnoring(getPlayerAuth(recipient), getPlayerAuth(sender));
}

function sendAnnouncementTeam(message, team, sender, color, style, mention) {
    for (let recipient of team) {
        if (recipientIgnoresSender(recipient, sender)) continue;
        room.sendAnnouncement(message, recipient.id, color, style, mention);
    }
}

function teamChat(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    var emoji = player.team == Team.RED ? '🔴' : player.team == Team.BLUE ? '🔵' : '⚪';
    var record = loadPlayerRecordFor(player);
    var message = `${emoji} Team · ${getRankChatPrefix(player, record)} ${player.name}: ${msgArray.join(' ')}`;
    var team = getTeamArray(player.team, true);
    var rank = getPlayerRankForLobby(player, record);
    var color = player.team == Team.RED ? redColor : player.team == Team.BLUE ? blueColor : rank.color;
    var style = null;
    var mention = HaxNotification.CHAT;
    sendAnnouncementTeam(message, team, player, color, style, mention);
}

function playerChat(player, message) {
    var msgArray = message.split(/ +/);
    var playerTargetIndex = playersAll.findIndex(
        (p) => p.name.replaceAll(' ', '_') == msgArray[0].substring(2)
    );
    if (playerTargetIndex == -1) {
        room.sendAnnouncement(
            `Player not found. Check name.`,
            player.id,
            errorColor,
            null,
            null
        );
        return false;
    }
    var playerTarget = playersAll[playerTargetIndex];
    if (player.id == playerTarget.id) {
        room.sendAnnouncement(
            `Cannot PM yourself.`,
            player.id,
            errorColor,
            null,
            null
        );
        return false;
    }
    if (recipientIgnoresSender(playerTarget, player)) {
        room.sendAnnouncement(
            `Message not delivered.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return false;
    }
    var senderPrefix = getRankChatPrefix(player, loadPlayerRecordFor(player));
    var messageFrom = `📝 PM · ${senderPrefix} ${player.name} → ${playerTarget.name}: ${msgArray.slice(1).join(' ')}`;

    var messageTo = `📝 PM · ${senderPrefix} ${player.name}: ${msgArray.slice(1).join(' ')}`;

    room.sendAnnouncement(
        messageFrom,
        player.id,
        privateMessageColor,
        null,
        HaxNotification.CHAT
    );
    room.sendAnnouncement(
        messageTo,
        playerTarget.id,
        privateMessageColor,
        null,
        HaxNotification.CHAT
    );
}

/* PHYSICS FUNCTIONS */

function calculateStadiumVariables() {
    if (checkStadiumVariable && teamRed.length + teamBlue.length > 0) {
        checkStadiumVariable = false;
        setTimeout(() => {
            let ballDisc = room.getDiscProperties(0);
            let playerDisc = room.getPlayerDiscProperties(teamRed.concat(teamBlue)[0].id);
            if (ballDisc != null) {
                ballRadius = ballDisc.radius;
            }
            if (playerDisc != null) {
                playerRadius = playerDisc.radius;
            }
            triggerDistance = ballRadius + playerRadius + 0.01;
            triggerDistanceSq = triggerDistance * triggerDistance;
            if (ballDisc != null) {
                speedCoefficient = 100 / (5 * ballDisc.invMass * (ballDisc.damping ** 60 + 1));
            }
        }, 1);
    }
}

function checkGoalKickTouch(array, index, goal) {
    if (array != null && array.length >= index + 1) {
        var obj = array[index];
        if (obj != null && obj.goal != null && obj.goal == goal) return obj;
    }
    return null;
}

function pushBallTouch(player, time, ballPosition) {
    var goalIdx = getGoalGame();
    var touch = new BallTouch(player, time, goalIdx, ballPosition);
    game.touchArray.push(touch);
    if (game.touchArray.length > touchArrayMax) {
        game.touchArray.splice(0, game.touchArray.length - touchArrayMax);
    }
    lastTouches[0] = touch;
    lastTouches[1] = checkGoalKickTouch(game.touchArray, game.touchArray.length - 2, goalIdx);
}

/* BUTTONS */

function swapButton() {
    updateTeams();
    applyingTeams = true;
    for (let player of teamBlue) {
        room.setPlayerTeam(player.id, Team.RED);
    }
    for (let player of teamRed) {
        room.setPlayerTeam(player.id, Team.BLUE);
    }
    applyingTeams = false;
    updateTeams();
}

/* COMMAND FUNCTIONS */

/* PLAYER COMMANDS */

function leaveCommand(player, message) {
    room.kickPlayer(player.id, 'Bye!', false);
}

function discordCommand(player, message) {
    if (!discordLink) {
        room.sendAnnouncement(
            'No Discord link set for this room.',
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    room.sendAnnouncement(
        `💬 Got any problems? Join Discord: ${discordLink}`,
        player.id,
        infoColor,
        null,
        HaxNotification.CHAT
    );
}

function helpCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length == 0) {
        var commandString = 'Commands:';
        for (const [key, value] of Object.entries(commands)) {
            if (value.desc && value.roles == Role.PLAYER) commandString += ` !${key},`;
        }
        commandString = commandString.substring(0, commandString.length - 1) + '.\n';
        if (getRole(player) >= Role.ADMIN_TEMP) {
            commandString += `\nAdmin:`;
            for (const [key, value] of Object.entries(commands)) {
                if (value.desc && value.roles == Role.ADMIN_TEMP) commandString += ` !${key},`;
            }
            if (commandString.slice(commandString.length - 1) == ':')
                commandString += ` None,`;
            commandString = commandString.substring(0, commandString.length - 1) + '.\n';
        }
        if (getRole(player) >= Role.MASTER) {
            commandString += `\nMaster:`;
            for (const [key, value] of Object.entries(commands)) {
                if (value.desc && value.roles == Role.MASTER) commandString += ` !${key},`;
            }
            if (commandString.slice(commandString.length - 1) == ':') commandString += ` None,`;
            commandString = commandString.substring(0, commandString.length - 1) + '.\n';
        }
        commandString += "\nOne command: !help <name>";
        room.sendAnnouncement(
            commandString,
            player.id,
            infoColor,
            null,
            HaxNotification.CHAT
        );
    } else if (msgArray.length >= 1) {
        var commandName = getCommand(msgArray[0].toLowerCase());
        if (
            commandName != false &&
            commands[commandName].desc != false &&
            commands[commandName].roles <= getRole(player)
        )
            room.sendAnnouncement(
                `!${commandName}:\n${commands[commandName].desc}`,
                player.id,
                infoColor,
                null,
                HaxNotification.CHAT
            );
        else
            room.sendAnnouncement(
                `Unknown command. Type: !help`,
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
    }
}

function ignoreCommand(player, message) {
    var ownerAuth = getPlayerAuth(player);
    var token = message.split(/ +/)[1];
    var target = resolveVoteBanTarget(token);
    if (!ownerAuth || target == null) {
        room.sendAnnouncement(
            `No player with that ID.\n${helpMore('ignore')}`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var targetAuth = getPlayerAuth(target);
    if (!targetAuth) {
        room.sendAnnouncement(
            `Cannot ignore this player.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (targetAuth === ownerAuth) {
        room.sendAnnouncement(
            `Cannot ignore yourself.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (identityStore.isIgnoring(ownerAuth, targetAuth)) {
        room.sendAnnouncement(
            `${target.name} is already ignored.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (identityStore.ignoreLimitReached(ownerAuth)) {
        room.sendAnnouncement(
            `Ignore limit reached (${identityStore.ignoreLimit}).`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (!identityStore.ignoreAuth(ownerAuth, targetAuth)) {
        room.sendAnnouncement(
            `Could not ignore this player.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    room.sendAnnouncement(
        `Ignored: ${target.name}`,
        player.id,
        announcementColor,
        null,
        HaxNotification.CHAT
    );
}

function ignoredOnlineByAuth() {
    var onlineByAuth = new Map();
    for (var onlinePlayer of playersAll) {
        var auth = getPlayerAuth(onlinePlayer);
        if (auth) onlineByAuth.set(auth, onlinePlayer);
    }
    return onlineByAuth;
}

function ignoredCommand(player, message) {
    var ignoredAuths = identityStore.listIgnoredAuths(getPlayerAuth(player));
    if (ignoredAuths.length === 0) {
        room.sendAnnouncement(
            `No ignored players.`,
            player.id,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var onlineByAuth = ignoredOnlineByAuth();
    var lines = ['Ignored players:'];
    for (var i = 0; i < ignoredAuths.length; i++) {
        var auth = ignoredAuths[i];
        var online = onlineByAuth.get(auth);
        var name = online?.name ?? identityStore.latestName(auth);
        lines.push(`${i + 1}. ${name}${online ? ` — ONLINE #${online.id}` : ''}`);
    }
    lines.push('Remove: !unignore #ID or !unignore <number>');
    announcePrivateChunks(player.id, lines, infoColor);
}

function unignoreCommand(player, message) {
    var ownerAuth = getPlayerAuth(player);
    var token = message.split(/ +/)[1];
    var targetAuth = null;
    var targetName = null;
    if (token?.[0] === '#') {
        var target = resolveVoteBanTarget(token);
        if (target != null) {
            targetAuth = getPlayerAuth(target);
            targetName = target.name;
        }
    } else if (/^\d+$/.test(token ?? '')) {
        var ignoredAuths = identityStore.listIgnoredAuths(ownerAuth);
        var index = parseInt(token, 10) - 1;
        if (index >= 0 && index < ignoredAuths.length) {
            targetAuth = ignoredAuths[index];
            targetName = ignoredOnlineByAuth().get(targetAuth)?.name ?? identityStore.latestName(targetAuth);
        }
    }
    if (!ownerAuth || !targetAuth) {
        room.sendAnnouncement(
            helpMore('unignore'),
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (!identityStore.unignoreAuth(ownerAuth, targetAuth)) {
        room.sendAnnouncement(
            `${targetName ?? 'Player'} is not ignored.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    room.sendAnnouncement(
        `Unignored: ${targetName ?? identityStore.latestName(targetAuth)}`,
        player.id,
        announcementColor,
        null,
        HaxNotification.CHAT
    );
}

function globalStatsCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    var formatFilter = normalizeFormatArg(msgArray[0]) || getPlayerMatchFormat(player);
    var auth = authArray[player.id][0];
    var record = loadPlayerRecord(auth, player.name);
    if (!hasPlayedAnyFormat(record)) {
        var displayFormat = getPlayerMatchFormat(player);
        var rankLine = displayFormat
            ? `${displayFormat}: ${formatPlayerElo(record, displayFormat, auth)}`
            : `${formatPlayerElo(record, '2x2', auth)}`;
        room.sendAnnouncement(
            `No ranked games yet.\n\n` +
                `${rankLine}\n\n` +
                `Play one full ${displayFormat || 'ranked'} match to get placed.\n` +
                `Try: !ranks`,
            player.id,
            infoColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var statsString = printPlayerRecord(record, formatFilter, auth);
    room.sendAnnouncement(
        statsString,
        player.id,
        infoColor,
        null,
        HaxNotification.CHAT
    );
}

function renameCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    var auth = authArray[player.id][0];
    if (localStorage.getItem(auth)) {
        var record = loadPlayerRecord(auth, player.name);
        if (msgArray.length == 0) {
            record.playerName = player.name;
        } else {
            record.playerName = msgArray.join(' ');
        }
        savePlayerRecord(auth, record);
        identityStore.recordName(auth, record.playerName);
        room.sendAnnouncement(
            `You successfully renamed to ${record.playerName}!`,
            player.id,
            successColor,
            null,
            HaxNotification.CHAT
        );
    } else {
        room.sendAnnouncement(
            `No games in this room yet.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function statsLeaderboardCommand(player, message) {
    var parts = message.split(/ +/);
    var key = parts[0].substring(1).toLowerCase();
    if (key === 'rank') key = 'elo';
    if (key === 'mvp') key = 'mvps';
    var formatFilter = normalizeFormatArg(parts[1]) || (key === 'elo' ? getPlayerMatchFormat(player) : null);
    printRankings(key, player.id, formatFilter);
}

function ranksCommand(player, message) {
    var formatFilter = normalizeFormatArg(message.split(/ +/)[1]) || getLobbyMatchFormat();
    var span = ELO_DIVISION_SPAN;
    var base = ELO_LADDER_BASE;
    var perTier = span * LOL_DIVISIONS.length;
    var lines = [
        '🏅 Rank ladder (compact)',
        `${span} Elo per division  ·  ±${ELO_K} typical swing per match`,
        '',
        `🥈 Silver     ${base}+   ← new players (${ELO_DEFAULT} Elo)`,
        `🥇 Gold       ${base + perTier}+`,
        `🍀 Platinum   ${base + perTier * 2}+`,
        `💎 Diamond    ${base + perTier * 3}+`,
        `🔮 Master     ${LOL_APEX_BASE}+`,
        `⚔ Grandmaster ${LOL_GRANDMASTER_BASE}+`,
        `👑 Challenger  top ${CHALLENGER_SLOTS_PER_FORMAT} per format · GM+`,
        '',
        `${ELO_UNRANKED.emoji} Unranked until your first full match`,
        `🛡 Placement: first ${ELO_PLACEMENT_GAMES} games = 2× Elo swing`,
        `🛡 Elo board needs ${ELO_PLACEMENT_GAMES}+ games`,
        `⛔ Leave/AFK after ${forfeitGraceSeconds}s = forfeit · ~${ELO_FORFEIT_LEAVER_MULT.toFixed(1)}× loss (even if subbed)`,
        `🛡 Late sub: no Elo loss · win Elo × time played`,
        `👋 !bb counts as ragequit`,
    ];
    if (formatFilter) lines.push(`📍 ${formatFilter} rank shown in chat for this lobby size`);
    lines.push(`💡 !stats · !elo ${formatFilter || '2x2'}`);
    room.sendAnnouncement(
        lines.join('\n'),
        player.id,
        infoColor,
        null,
        HaxNotification.CHAT
    );
}

function topCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    var formatFilter = normalizeFormatArg(msgArray[0]);
    if (!formatFilter) {
        room.sendAnnouncement(
            `📊 Leaderboards by format:\n` +
                `  !top 1x1 · !top 2x2 · !top 3x3\n` +
                `  !elo · !stats · !ranks`,
            player.id,
            infoColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    printFormatTop(formatFilter, player.id);
}

function coinsCommand(player, message) {
    var auth = getPlayerAuth(player);
    if (!auth) return;
    var coins = getCoins(loadPlayerRecord(auth, player.name));
    var reserved = reservedCoins(auth);
    room.sendAnnouncement(
        `🪙 ${coins} coins` + (reserved > 0 ? ` · ${reserved} reserved (bet/skip)` : '') + `\n` +
            `Earn: +${COINS_PER_GAME} per ranked game · +${COINS_PER_WIN} win · +${COINS_PER_MVP} MVP\n` +
            `Spend: !bet red|blue <coins> (spec) · !skip [coins] (min ${SKIP_MIN_BID})`,
        player.id,
        infoColor,
        null,
        HaxNotification.CHAT
    );
}

function teamEmoji(team) {
    return team === Team.RED ? '🔴' : '🔵';
}

function betSideFromArg(arg) {
    var lower = (arg || '').toLowerCase();
    if (lower === 'red' || lower === 'r') return Team.RED;
    if (lower === 'blue' || lower === 'b') return Team.BLUE;
    return null;
}

function betOddsForTeam(odds, team) {
    return team === Team.RED ? odds.red : odds.blue;
}

/** Caller must check a game is running — room.getScores() is null when stopped. */
function betsOpen() {
    return !endGameVariable && game.goals.length === 0 && room.getScores().time < BET_WINDOW_SECONDS;
}

function betCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    var auth = getPlayerAuth(player);
    if (!auth) return;
    var noMatch = matchOdds == null || gameState === State.STOP;
    if (msgArray.length === 0) {
        var bet = matchBets.get(auth);
        var lines = noMatch
            ? ['🎲 No match to bet on right now.']
            : [
                `🎲 Odds  ${formatOddsLine(matchOdds)}`,
                bet
                    ? `Your bet: ${bet.stake}🪙 on ${teamEmoji(bet.team)}`
                    : betsOpen()
                        ? `!bet red|blue <${BET_MIN_STAKE}-${BET_MAX_STAKE}> — spectators only`
                        : 'Bets closed for this match.',
            ];
        lines.push(`🪙 ${availableCoins(auth)} free · !coins`);
        room.sendAnnouncement(lines.join('\n'), player.id, infoColor, null, HaxNotification.CHAT);
        return;
    }
    var side = betSideFromArg(msgArray[0]);
    var stake = Number(msgArray[1]);
    var error = null;
    if (side == null || !Number.isInteger(stake)) {
        error = `Usage: !bet red|blue <${BET_MIN_STAKE}-${BET_MAX_STAKE}>  e.g. !bet red 50`;
    } else if (noMatch) {
        error = 'No match to bet on right now.';
    } else if (!betsOpen()) {
        error = `Bets closed — they close at the first goal or after ${BET_WINDOW_SECONDS}s.`;
    } else if (player.team !== Team.SPECTATORS) {
        error = 'Only spectators can bet.';
    } else if (matchBets.has(auth)) {
        error = 'One bet per match.';
    } else if (stake < BET_MIN_STAKE || stake > BET_MAX_STAKE) {
        error = `Bet between ${BET_MIN_STAKE} and ${BET_MAX_STAKE} coins.`;
    } else {
        updateTeams();
        var conn = getPlayerConn(player);
        var available = availableCoins(auth);
        if (conn && [...teamRed, ...teamBlue].some((p) => getPlayerConn(p) === conn)) {
            error = "Can't bet on a match your network is playing in.";
        } else if (stake > available) {
            error = `Not enough coins — ${available} free. Earn coins by playing: !coins`;
        }
    }
    if (error) {
        room.sendAnnouncement(error, player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    matchBets.set(auth, { auth, name: player.name, team: side, stake });
    var payout = Math.floor(stake * betMultiplier(betOddsForTeam(matchOdds, side)));
    room.sendAnnouncement(
        `🎲 ${stake}🪙 on ${teamEmoji(side)} · pays ${payout} if ${side === Team.RED ? 'red' : 'blue'} wins`,
        player.id,
        successColor,
        null,
        HaxNotification.CHAT
    );
    room.sendAnnouncement(
        `🎲 ${player.name} bet on ${teamEmoji(side)}`,
        null,
        announcementColor,
        null,
        HaxNotification.NONE
    );
}

/** Freezes the bets synchronously so onGameStop never sees them; record I/O is deferred off the tick. */
function settleBets(winner) {
    var bets = [...matchBets.values()];
    var odds = matchOdds;
    matchBets.clear();
    matchOdds = null;
    if (bets.length === 0 || odds == null) return;
    var valid = winner !== Team.SPECTATORS && isRankedGameComplete();
    setTimeout(() => {
        if (!valid) {
            for (let bet of bets) sendPrivateToAuth(bet.auth, '🎲 Bet returned — no result', infoColor);
            return;
        }
        var won = 0;
        var lost = 0;
        for (let bet of bets) {
            var record = loadPlayerRecord(bet.auth, bet.name);
            var coins = getCoins(record);
            if (bet.team === winner) {
                var profit = Math.floor(bet.stake * betMultiplier(betOddsForTeam(odds, bet.team))) - bet.stake;
                record.coins = coins + profit;
                won++;
                sendPrivateToAuth(bet.auth, `🎲 Bet won: +${profit}🪙 (balance ${record.coins})`, successColor);
            } else {
                record.coins = Math.max(0, coins - bet.stake);
                lost++;
                sendPrivateToAuth(bet.auth, `🎲 Bet lost: −${bet.stake}🪙 (balance ${record.coins})`, warningColor);
            }
            savePlayerRecord(bet.auth, record);
        }
        room.sendAnnouncement(
            `🎲 Bets: ${won} won · ${lost} lost`,
            null,
            announcementColor,
            null,
            HaxNotification.NONE
        );
    }, 0);
}

function returnOpenBets(reason) {
    for (let bet of matchBets.values()) sendPrivateToAuth(bet.auth, `🎲 Bet returned — ${reason}`, infoColor);
    matchBets.clear();
}

function skipBidRank(auth) {
    var own = skipBids.get(auth);
    var rank = 1;
    for (let [otherAuth, bid] of skipBids) {
        if (otherAuth === auth) continue;
        if (bid.amount > own.amount || (bid.amount === own.amount && bid.at < own.at)) rank++;
    }
    return rank;
}

function skipCommand(player, message) {
    var arg = message.split(/ +/)[1]?.toLowerCase();
    var auth = getPlayerAuth(player);
    if (!auth) return;
    var current = skipBids.get(auth);
    if (arg === 'cancel') {
        if (!current) {
            room.sendAnnouncement('No skip bid to cancel.', player.id, errorColor, null, HaxNotification.CHAT);
            return;
        }
        if (skipPlacedAuths.has(auth)) {
            room.sendAnnouncement(
                "Your skip already got you in — it's charged at kickoff.",
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
            return;
        }
        skipBids.delete(auth);
        room.sendAnnouncement(
            `🎟 Skip bid cancelled — ${current.amount}🪙 free again.`,
            player.id,
            infoColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (arg == null && current) {
        room.sendAnnouncement(
            `🎟 Your bid: ${current.amount}🪙 · #${skipBidRank(auth)} of ${skipBids.size} bidders\n` +
                `!skip <more> to raise · !skip cancel`,
            player.id,
            infoColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var amount = arg == null ? SKIP_MIN_BID : Number(arg);
    var error = null;
    if (!Number.isInteger(amount)) {
        error = `Usage: !skip [coins] (min ${SKIP_MIN_BID}) · !skip cancel`;
    } else if (player.team !== Team.SPECTATORS || AFKSet.has(player.id) || captchaPending.has(player.id)) {
        error = 'Only spectators waiting in line can skip.';
    } else if (skipUsedFor.has(auth) && skipUsedFor.get(auth) >= matchNumber) {
        error = 'No two skips in a row — wait for the next match to start.';
    } else if (amount < SKIP_MIN_BID) {
        error = `Minimum bid is ${SKIP_MIN_BID}🪙.`;
    } else if (current && amount <= current.amount) {
        error = `Raise above your bid of ${current.amount}🪙, or !skip cancel.`;
    } else {
        var available = availableCoins(auth);
        if (amount - (current?.amount ?? 0) > available) {
            error = `Not enough coins — ${available} free. Earn coins by playing: !coins`;
        } else if (!current) {
            updateTeams();
            if (teamSpec.slice().sort(compareSpecQueue)[0]?.id === player.id) {
                error = "You're already first in line.";
            }
        }
    }
    if (error) {
        room.sendAnnouncement(error, player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    skipBids.set(auth, { amount, at: current?.at ?? Date.now() });
    room.sendAnnouncement(
        `🎟 ${player.name} bids ${amount}🪙 to skip the line (!skip <more> to outbid)`,
        null,
        announcementColor,
        null,
        HaxNotification.CHAT
    );
}

/**
 * Marks bidders that queue order put on a team; captain picks / Elo rebalance / live fills don't count.
 * Charging waits for kickoff: a pre-kickoff leave can rebuild the roster and bench them again.
 */
function markSkipPlacements(placedPlayers) {
    for (let p of placedPlayers) {
        var auth = getPlayerAuth(p);
        var bid = auth ? skipBids.get(auth) : null;
        if (!bid) continue;
        skipPlacedAuths.add(auth);
        room.sendAnnouncement(
            `🎟 Your skip got you in — ${bid.amount}🪙 charged at kickoff`,
            p.id,
            infoColor,
            null,
            HaxNotification.CHAT
        );
    }
}

/** Kickoff: charge only marked bidders still on a team; a benched one keeps the bid and their place in line. */
function chargeSkipPlacements() {
    for (let auth of skipPlacedAuths) {
        var bid = skipBids.get(auth);
        var player = [...teamRed, ...teamBlue].find((p) => getPlayerAuth(p) === auth);
        if (!bid || !player) continue;
        skipBids.delete(auth);
        var record = loadPlayerRecord(auth, player.name);
        record.coins = Math.max(0, getCoins(record) - bid.amount);
        savePlayerRecord(auth, record);
        // Bidding reopens once the next match starts.
        skipUsedFor.set(auth, matchNumber);
        room.sendAnnouncement(`🎟 Line skip used (−${bid.amount}🪙)`, player.id, successColor, null, HaxNotification.CHAT);
    }
    skipPlacedAuths.clear();
}

/** Room under 50% capacity — AFK can sit indefinitely while it's this quiet. Reads cached playersAll (refreshed by updateTeams on every join/leave/team event) instead of re-serializing the engine player list. */
function roomUnderHalf() {
    return playersAll.length < maxPlayers / 2;
}

function clearAfkMaxTimer(id) {
    if (afkMaxTimers.has(id)) {
        clearTimeout(afkMaxTimers.get(id));
        afkMaxTimers.delete(id);
    }
}

/** Admins/masters skip AFK min, cooldown, and auto-expire. */
function isAfkTimerExempt(player) {
    if (!player) return false;
    var auth = getPlayerAuth(player);
    return player.admin || (auth != null && (masterSet.has(auth) || adminAuthSet.has(auth)));
}

/** Player still online, AFK and not exempt — otherwise drop the expiry chain. */
function afkExpiryTarget(pid) {
    var p = room.getPlayer(pid);
    if (p == null || !AFKSet.has(pid) || isAfkTimerExempt(p)) {
        afkMaxTimers.delete(pid);
        return null;
    }
    return p;
}

function warnAfkExpiry(pid, text) {
    room.sendAnnouncement(text, pid, warningColor, FONT_FORMAT.bold, HaxNotification.MENTION);
}

/** AFK past the max in a busy room: never auto un-AFK (they'd be dropped into a match and lose Elo) — warn twice, then kick. */
function armAfkMaxTimer(id) {
    var player = room.getPlayer(id);
    if (isAfkTimerExempt(player)) return;
    clearAfkMaxTimer(id);
    var started = afkStartTime.get(id) ?? Date.now();
    var remaining = Math.max(0, afkMaxDurationMinutes * 60 * 1000 - (Date.now() - started));
    afkMaxTimers.set(id, setTimeout((pid) => {
        if (afkExpiryTarget(pid) == null) return;
        warnAfkExpiry(
            pid,
            `⏰ AFK limit (${afkMaxDurationMinutes} min) reached — type !afk within ${AFK_EXPIRE_GRACE_SECONDS}s to come back, or you'll be kicked.`
        );
        afkMaxTimers.set(pid, setTimeout(() => {
            if (afkExpiryTarget(pid) == null) return;
            warnAfkExpiry(pid, `⏰ ${AFK_EXPIRE_FINAL_WARN_SECONDS}s left — type !afk or you'll be kicked (AFK).`);
            afkMaxTimers.set(pid, setTimeout(() => {
                if (afkExpiryTarget(pid) == null) return;
                afkMaxTimers.delete(pid);
                // Idle-spectator cleanup, not leave abuse — keep it out of the rejoin guard.
                guardExemptIds.add(pid);
                room.kickPlayer(pid, 'AFK too long', false);
            }, AFK_EXPIRE_FINAL_WARN_SECONDS * 1000));
        }, (AFK_EXPIRE_GRACE_SECONDS - AFK_EXPIRE_FINAL_WARN_SECONDS) * 1000));
    }, remaining, id));
}

function clearAfkState(id) {
    clearAfkMaxTimer(id);
    afkStartTime.delete(id);
}

/** Re-evaluate AFK max timers as the room fills/empties: indefinite while under half, timed once busy. */
function reconcileAfkTimers() {
    if (roomUnderHalf()) {
        for (var id of AFKSet) clearAfkMaxTimer(id);
    } else {
        for (var id of AFKSet) {
            var p = room.getPlayer(id);
            if (isAfkTimerExempt(p)) {
                clearAfkMaxTimer(id);
                continue;
            }
            if (!afkMaxTimers.has(id)) armAfkMaxTimer(id);
        }
    }
}

function startAfkTimers(playerId, isAdmin) {
    var player = room.getPlayer(playerId);
    if (isAdmin || isAfkTimerExempt(player)) return;
    AFKMinSet.add(playerId);
    AFKCooldownSet.add(playerId);
    afkStartTime.set(playerId, Date.now());
    setTimeout((id) => { AFKMinSet.delete(id); }, afkMinDurationMinutes * 60 * 1000, playerId);
    setTimeout((id) => { AFKCooldownSet.delete(id); }, afkCooldownMinutes * 60 * 1000, playerId);
    if (!roomUnderHalf()) armAfkMaxTimer(playerId);
}

function enterAfkMode(player, reconcile = true) {
    AFKQueuedSet.delete(player.id);
    AFKSet.add(player.id);
    skipBids.delete(getPlayerAuth(player));
    skipPlacedAuths.delete(getPlayerAuth(player));
    startAfkTimers(player.id, player.admin);
    room.setPlayerTeam(player.id, Team.SPECTATORS);
    room.sendAnnouncement(
        `😴 ${player.name} is AFK.`,
        null,
        announcementColor,
        null,
        null
    );
    updateTeams();
    if (reconcile) handlePlayersLeave();
}

function applyQueuedAfk() {
    if (AFKQueuedSet.size === 0) return;
    var queued = [...AFKQueuedSet];
    AFKQueuedSet.clear();
    for (let id of queued) {
        var p = room.getPlayer(id);
        if (p == null) continue;
        enterAfkMode(p, false);
    }
}

function afkCommand(player, message) {
    if (AFKQueuedSet.has(player.id)) {
        AFKQueuedSet.delete(player.id);
        room.sendAnnouncement(
            `AFK queue cancelled.`,
            player.id,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (player.team == Team.SPECTATORS || players.length == 1) {
        if (AFKSet.has(player.id)) {
            if (AFKMinSet.has(player.id)) {
                room.sendAnnouncement(
                    `AFK min ${afkMinDurationMinutes} min. Wait.`,
                    player.id,
                    errorColor,
                    null,
                    HaxNotification.CHAT
                );
            } else {
                AFKSet.delete(player.id);
                clearAfkState(player.id);
                room.sendAnnouncement(
                    `🌅 ${player.name} is back (not AFK).`,
                    null,
                    announcementColor,
                    null,
                    null
                );
                updateTeams();
                handlePlayersJoin();
            }
        } else {
            if (AFKCooldownSet.has(player.id)) {
                room.sendAnnouncement(
                    `AFK cooldown: ${afkCooldownMinutes} min. Wait.`,
                    player.id,
                    errorColor,
                    null,
                    HaxNotification.CHAT
                );
            } else {
                enterAfkMode(player);
            }
        }
    } else if (gameState !== State.STOP) {
        if (AFKCooldownSet.has(player.id)) {
            room.sendAnnouncement(
                `AFK cooldown: ${afkCooldownMinutes} min. Wait.`,
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
            return;
        }
        AFKQueuedSet.add(player.id);
        room.sendAnnouncement(
            `😴 AFK queued — spec when this match ends.\n!afk again to cancel.`,
            player.id,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
    } else {
        room.sendAnnouncement(
            `Cannot AFK on a team. Go to spec first.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function afkListCommand(player, message) {
    if (AFKSet.size == 0 && AFKQueuedSet.size == 0) {
        room.sendAnnouncement(
            "😴 No AFK players.",
            player.id,
            announcementColor,
            null,
            null
        );
        return;
    }
    var lines = [];
    if (AFKSet.size > 0) {
        var names = [];
        AFKSet.forEach((id) => {
            var p = room.getPlayer(id);
            if (p != null) names.push(p.name);
        });
        if (names.length > 0) lines.push(`😴 AFK: ${names.join(', ')}`);
    }
    if (AFKQueuedSet.size > 0) {
        var queued = [];
        AFKQueuedSet.forEach((id) => {
            var p = room.getPlayer(id);
            if (p != null) queued.push(p.name);
        });
        if (queued.length > 0) lines.push(`⏳ AFK queued: ${queued.join(', ')}`);
    }
    room.sendAnnouncement(lines.join('\n'), player.id, announcementColor, null, null);
}

function masterCommand(player, message) {
    console.log(`player ${player.name} is trying to claim the room`);
    return;
    var msgArray = message.split(/ +/).slice(1);
    if (parseInt(msgArray[0]) == masterPassword) {
        if (!masterList.includes(authArray[player.id][0])) {
            room.setPlayerAdmin(player.id, true);
            adminList = adminList.filter((a) => a[0] != authArray[player.id][0]);
            masterList.push(authArray[player.id][0]);
            rebuildRoleSets();
            room.sendAnnouncement(
                `${player.name} is now master!`,
                null,
                announcementColor,
                null,
                HaxNotification.CHAT
            );
        } else {
            room.sendAnnouncement(
                `Already master.`,
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
        }
    }
}

/* ADMIN COMMANDS */

function restartCommand(player, message) {
    instantRestart();
}

function restartSwapCommand(player, message) {
    room.stopGame();
    swapButton();
    scheduleStart(10);
}

function swapCommand(player, message) {
    if (playSituation == Situation.STOP) {
        swapButton();
        room.sendAnnouncement(
            '✔️ Teams swapped.',
            null,
            announcementColor,
            null,
            null
        );
    } else {
        room.sendAnnouncement(
            `Stop game first.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function kickTeamCommand(player, message) {
    var msgArray = message.split(/ +/);
    var reasonString = `Team kick by ${player.name}`;
    if (msgArray.length > 1) {
        reasonString = msgArray.slice(1).join(' ');
    }
    if (['!kickred', '!kickr'].includes(msgArray[0].toLowerCase())) {
        for (let i = 0; i < teamRed.length; i++) {
            setTimeout(() => {
                forfeitExemptLeaveIds.add(teamRed[0].id);
                room.kickPlayer(teamRed[0].id, reasonString, false);
            }, i * 20)
        }
    } else if (['!kickblue', '!kickb'].includes(msgArray[0].toLowerCase())) {
        for (let i = 0; i < teamBlue.length; i++) {
            setTimeout(() => {
                forfeitExemptLeaveIds.add(teamBlue[0].id);
                room.kickPlayer(teamBlue[0].id, reasonString, false);
            }, i * 20)
        }
    } else if (['!kickspec', '!kicks'].includes(msgArray[0].toLowerCase())) {
        for (let i = 0; i < teamSpec.length; i++) {
            setTimeout(() => {
                forfeitExemptLeaveIds.add(teamSpec[0].id);
                room.kickPlayer(teamSpec[0].id, reasonString, false);
            }, i * 20)
        }
    }
}

function findStadiumByKey(key) {
    return stadiumCatalog.find((s) => s.key === key);
}

function findStadiumById(id) {
    return stadiumCatalog.find((s) => s.id === id);
}

function loadStadium(stadium, announceId = 0) {
    if (!stadium) return false;
    room.setCustomStadium(stadium.data);
    room.setScoreLimit(stadium.scoreLimit ?? scoreLimit);
    room.setTimeLimit(stadium.timeLimit ?? timeLimit);
    currentStadium = stadium.key;
    if (announceId !== 0) {
        room.sendAnnouncement(
            `Loaded: ${stadium.name}`,
            announceId,
            successColor,
            null,
            HaxNotification.CHAT
        );
    }

    // Set custom team colors
    const TEAM_ID = { red: 1, blue: 2 };
    const teamColorConfig = {
        red: 0xbc0000,
        blue: 0x0069b9,
    };
    const white = 0xffffff;

    room.setTeamColors(TEAM_ID.red, 0, white, [teamColorConfig.red]);
    room.setTeamColors(TEAM_ID.blue, 0, white, [teamColorConfig.blue]);
    return true;
}

function loadStadiumByKey(key) {
    return loadStadium(findStadiumByKey(key));
}

function mapCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    if (stadiumCatalog.length === 0) {
        room.sendAnnouncement(
            'No maps in folder.',
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (msgArray.length === 0) {
        var list = stadiumCatalog.map((s) => {
            var limit = s.scoreLimit ?? scoreLimit;
            return `#${s.id} ${s.name} (${limit === 0 ? '∞' : limit}g)`;
        }).join(' | ');
        room.sendAnnouncement(
            `Maps> ${list}`,
            player.id,
            infoColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (gameState != State.STOP) {
        room.sendAnnouncement(
            'Stop game first.',
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var idx = parseInt(msgArray[0]);
    if (isNaN(idx) || idx < 1 || idx > stadiumCatalog.length) {
        room.sendAnnouncement(
            `Bad map number. !map (1-${stadiumCatalog.length})`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    loadStadium(findStadiumById(idx), player.id);
}

function muteCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length > 0) {
        if (msgArray[0].length > 0 && msgArray[0][0] == '#') {
            msgArray[0] = msgArray[0].substring(1, msgArray[0].length);
            if (room.getPlayer(parseInt(msgArray[0])) != null) {
                var playerMute = room.getPlayer(parseInt(msgArray[0]));
                var minutesMute = muteDuration;
                if (msgArray.length > 1 && parseInt(msgArray[1]) > 0) {
                    minutesMute = parseInt(msgArray[1]);
                }
                if (!playerMute.admin) {
                    var muteObj = new MutePlayer(playerMute.name, playerMute.id, authArray[playerMute.id][0]);
                    muteObj.setDuration(minutesMute);
                    room.sendAnnouncement(
                        `Muted: ${playerMute.name} (${minutesMute} min)`,
                        null,
                        announcementColor,
                        null,
                        null
                    );
                } else {
                    room.sendAnnouncement(
                        `Cannot mute admin.`,
                        player.id,
                        errorColor,
                        null,
                        HaxNotification.CHAT
                    );
                }
            } else {
                room.sendAnnouncement(
                    `No player with that ID.\n${helpMore('mute')}`,
                    player.id,
                    errorColor,
                    null,
                    HaxNotification.CHAT
                );
            }
        } else {
            room.sendAnnouncement(
                helpMore('mute'),
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
        }
    } else {
        room.sendAnnouncement(
            helpMore('mute'),
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function unmuteCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length > 0) {
        if (msgArray[0].length > 0 && msgArray[0][0] == '#') {
            msgArray[0] = msgArray[0].substring(1, msgArray[0].length);
            if (room.getPlayer(parseInt(msgArray[0])) != null) {
                var playerUnmute = room.getPlayer(parseInt(msgArray[0]));
                if (muteArray.getByPlayerId(playerUnmute.id) != null) {
                    var muteObj = muteArray.getByPlayerId(playerUnmute.id);
                    muteObj.remove()
                    room.sendAnnouncement(
                        `Unmuted: ${playerUnmute.name}`,
                        null,
                        announcementColor,
                        null,
                        HaxNotification.CHAT
                    );
                } else {
                    room.sendAnnouncement(
                        `Player not muted.`,
                        player.id,
                        errorColor,
                        null,
                        HaxNotification.CHAT
                    );
                }
            } else {
                room.sendAnnouncement(
                    `No player with that ID.\n${helpMore('unmute')}`,
                    player.id,
                    errorColor,
                    null,
                    HaxNotification.CHAT
                );
            }
        } else if (msgArray[0].length > 0 && parseInt(msgArray[0]) > 0 && muteArray.getById(parseInt(msgArray[0])) != null) {
            var playerUnmute = muteArray.getById(parseInt(msgArray[0]));
            playerUnmute.remove();
            room.sendAnnouncement(
                `${playerUnmute.name} — unmuted`,
                null,
                announcementColor,
                null,
                HaxNotification.CHAT
            );
        } else {
            room.sendAnnouncement(
                helpMore('unmute'),
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
        }
    } else {
        room.sendAnnouncement(
            helpMore('unmute'),
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function muteListCommand(player, message) {
    if (muteArray.list.length == 0) {
        room.sendAnnouncement(
            "🔇 No muted players.",
            player.id,
            announcementColor,
            null,
            null
        );
        return false;
    }
    var cstm = '🔇 Muted: ';
    for (let mute of muteArray.list) {
        cstm += mute.name + `[${mute.id}], `;
    }
    cstm = cstm.substring(0, cstm.length - 2) + '.';
    room.sendAnnouncement(
        cstm,
        player.id,
        announcementColor,
        null,
        null
    );
}

/* REJOIN ABUSE GUARD */

/** Record ANY exit (leave, bb, AFK kick, pick timeout, kickoff forfeit, etc.); second within the window triggers a short temp ban (auth + conn). */
function registerLeaveForRejoinGuard(player) {
    if (guardExemptIds.has(player.id)) {
        guardExemptIds.delete(player.id);
        return;
    }
    var auth = getPlayerAuth(player);
    var conn = getPlayerConn(player);
    var key = auth || conn;
    if (!key) return;
    var now = Date.now();
    var prev = recentLeaveTimes.get(key);
    if (prev != null && now - prev <= REJOIN_BAN_WINDOW_MS) {
        recentLeaveTimes.delete(key);
        var expiry = now + REJOIN_BAN_DURATION_MS;
        if (auth) leaveBannedAuths.set(auth, expiry);
        if (conn) leaveBannedConns.set(conn, expiry);
        setTimeout(() => {
            if (auth) leaveBannedAuths.delete(auth);
            if (conn) leaveBannedConns.delete(conn);
        }, REJOIN_BAN_DURATION_MS);
        room.sendAnnouncement(
            `⛔ ${player.name} left too often — ${Math.round(REJOIN_BAN_DURATION_MS / 60000)} min rejoin cooldown.`,
            null,
            warningColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    recentLeaveTimes.set(key, now);
    setTimeout(() => {
        if (recentLeaveTimes.get(key) === now) recentLeaveTimes.delete(key);
    }, REJOIN_BAN_WINDOW_MS);
}

/* VOTE BAN */

/** Distinct connections among active (non-AFK) players, optionally excluding one connection (alts on a shared conn collapse to 1). */
function distinctConns(playerList, excludeConn) {
    var conns = new Set();
    for (var p of playerList) {
        if (AFKSet.has(p.id) || captchaPending.has(p.id)) continue;
        var conn = getPlayerConn(p);
        if (conn == null) continue;
        if (excludeConn != null && conn === excludeConn) continue;
        conns.add(conn);
    }
    return conns;
}

/** Connections allowed to decide the active vote: everyone except the target's connection. */
function voteBanEligibleConns() {
    if (voteBan == null) return new Set();
    return distinctConns(room.getPlayerList(), voteBan.targetConn);
}

function resolveVoteBanTarget(token) {
    if (token == null || token.length < 2 || token[0] !== '#') return null;
    var id = parseInt(token.substring(1), 10);
    if (Number.isNaN(id)) return null;
    return room.getPlayer(id);
}

function voteBanProgress() {
    var eligible = voteBanEligibleConns();
    var have = 0;
    for (var c of eligible) if (voteBan.yesConns.has(c)) have++;
    return { have, needed: eligible.size };
}

function checkVoteBan() {
    if (voteBan == null) return;
    var eligible = voteBanEligibleConns();
    if (eligible.size === 0) return;
    for (var c of eligible) {
        if (!voteBan.yesConns.has(c)) return;
    }
    executeVoteBan();
}

function clearVoteBan() {
    if (voteBan != null) clearTimeout(voteBan.timeout);
    voteBan = null;
}

function registerVoteBanned(auth, conn) {
    var now = Date.now();
    var expiry = now + VOTEBAN_DURATION_MS;
    if (auth) voteBannedAuths.set(auth, expiry);
    if (conn) voteBannedConns.set(conn, expiry);
    voteBanCooldownUntil = now + VOTEBAN_COOLDOWN_MS;
    setTimeout(() => {
        if (auth) voteBannedAuths.delete(auth);
        if (conn) voteBannedConns.delete(conn);
    }, VOTEBAN_DURATION_MS);
}

function executeVoteBan() {
    var vb = voteBan;
    clearVoteBan();
    registerVoteBanned(vb.targetAuth, vb.targetConn);
    room.sendAnnouncement(
        `⛔ ${vb.targetName} vote banned for 5 min.`,
        null,
        errorColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
    if (room.getPlayer(vb.targetId) != null) {
        room.kickPlayer(vb.targetId, 'Vote banned (5 min)', true);
    }
    setTimeout(() => {
        room.clearBan(vb.targetId);
        banList = banList.filter((b) => b[1] !== vb.targetId);
        room.sendAnnouncement(
            `✅ ${vb.targetName} vote ban expired.`,
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
    }, VOTEBAN_DURATION_MS);
}

function voteBanCommand(player, message) {
    if (voteBan != null) {
        room.sendAnnouncement(
            `🗳️ Vote ban already running on ${voteBan.targetName}. Type !yes.`,
            player.id,
            warningColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var now = Date.now();
    if (now < voteBanCooldownUntil) {
        room.sendAnnouncement(
            `Vote ban on cooldown. Wait ${Math.ceil((voteBanCooldownUntil - now) / 1000)}s.`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length === 0) {
        room.sendAnnouncement(helpMore('voteban'), player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    var target = resolveVoteBanTarget(msgArray[0]);
    if (target == null) {
        room.sendAnnouncement(
            `No player with that ID.\n${helpMore('voteban')}`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (target.id === player.id) {
        room.sendAnnouncement(`Cannot vote ban yourself.`, player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    if (getRole(target) >= Role.ADMIN_TEMP) {
        room.sendAnnouncement(`Cannot vote ban staff.`, player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    var roomConns = distinctConns(room.getPlayerList(), null);
    if (roomConns.size < VOTEBAN_MIN_CONNS) {
        room.sendAnnouncement(
            VOTEBAN_NEED_PLAYERS_MSG,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var targetConn = getPlayerConn(target);
    if (getPlayerConn(player) === targetConn) {
        room.sendAnnouncement(`You share a network with them — can't vote ban.`, player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    voteBan = {
        targetId: target.id,
        targetAuth: getPlayerAuth(target),
        targetConn: targetConn,
        targetName: target.name,
        yesConns: new Set(),
        timeout: null,
    };
    var starterConn = getPlayerConn(player);
    if (starterConn) voteBan.yesConns.add(starterConn);
    voteBan.timeout = setTimeout(() => {
        if (voteBan == null) return;
        var failName = voteBan.targetName;
        clearVoteBan();
        room.sendAnnouncement(
            `🗳️ Vote ban on ${failName} failed (not enough yes votes).`,
            null,
            warningColor,
            null,
            HaxNotification.CHAT
        );
    }, VOTEBAN_WINDOW_MS);
    var progress = voteBanProgress();
    room.sendAnnouncement(
        `🗳️ ${player.name} started a vote ban on ${target.name} (#${target.id})\n` +
            `Everyone else: type !yes (${progress.have}/${progress.needed}, ${Math.round(VOTEBAN_WINDOW_MS / 1000)}s)\n` +
            `Same network/IP counts as one player.`,
        null,
        warningColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
    checkVoteBan();
}

function voteYesCommand(player, message) {
    if (voteBan == null) {
        room.sendAnnouncement(`No vote ban running.`, player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    var conn = getPlayerConn(player);
    if (conn == null) return;
    if (conn === voteBan.targetConn) {
        room.sendAnnouncement(`You share a network with them — can't vote.`, player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    voteBan.yesConns.add(conn);
    var targetName = voteBan.targetName;
    checkVoteBan();
    if (voteBan != null) {
        var progress = voteBanProgress();
        room.sendAnnouncement(
            `🗳️ ${progress.have}/${progress.needed} yes to ban ${targetName}`,
            null,
            warningColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function handleVoteBanLeave(player) {
    if (voteBan == null) return;
    if (player.id === voteBan.targetId) {
        var vb = voteBan;
        clearVoteBan();
        registerVoteBanned(vb.targetAuth, vb.targetConn);
        room.sendAnnouncement(
            `⛔ ${vb.targetName} left during the vote — banned 5 min on return.`,
            null,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    checkVoteBan();
}

/* MASTER COMMANDS */

function announcePrivateChunks(playerId, lines, color) {
    const MAX = 200;
    var buf = '';
    for (var line of lines) {
        if (buf.length > 0 && buf.length + line.length + 1 > MAX) {
            room.sendAnnouncement(buf, playerId, color, null, HaxNotification.CHAT);
            buf = line;
        } else {
            buf = buf ? buf + '\n' + line : line;
        }
    }
    if (buf) room.sendAnnouncement(buf, playerId, color, null, HaxNotification.CHAT);
}

function sortWithFirst(set, first) {
    return [...set].sort((a, b) => (a === first ? -1 : b === first ? 1 : a.localeCompare(b)));
}

function shortToken(value, edge = 6) {
    if (!value) return '?';
    if (value.length <= edge * 2 + 1) return value;
    return `${value.slice(0, edge)}…${value.slice(-edge)}`;
}

function liveIdentityLinks() {
    var links = [];
    for (var p of playersAll) {
        var a = authArray[p.id]?.[0];
        var c = authArray[p.id]?.[1];
        if (a && c) links.push({ auth: a, conn: c });
    }
    return links;
}

function whoisOnlineByAuth() {
    var onlineByAuth = new Map();
    for (var p of playersAll) {
        var a = authArray[p.id]?.[0];
        if (a) onlineByAuth.set(a, p);
    }
    return onlineByAuth;
}

function whoisAuthConns(cluster) {
    var authToConns = new Map();
    for (var a of cluster.auths) {
        var conns = new Set(identityStore.connsByAuth(a));
        for (var p of playersAll) {
            if (authArray[p.id]?.[0] === a && authArray[p.id]?.[1]) conns.add(authArray[p.id][1]);
        }
        authToConns.set(a, conns);
    }
    return authToConns;
}

function whoisConnAuths(cluster) {
    var connToAuths = new Map();
    var allConns = new Set(cluster.conns);
    for (var a of cluster.auths) {
        for (var c of identityStore.connsByAuth(a)) allConns.add(c);
        for (var p of playersAll) {
            if (authArray[p.id]?.[0] === a && authArray[p.id]?.[1]) allConns.add(authArray[p.id][1]);
        }
    }
    for (var c of allConns) {
        var auths = new Set(identityStore.authsByConn(c));
        for (var p of playersAll) {
            if (authArray[p.id]?.[1] === c) auths.add(authArray[p.id][0]);
        }
        connToAuths.set(c, auths);
    }
    return connToAuths;
}

function formatWhoisWifiAccount(account, onlineByAuth) {
    var online = onlineByAuth.get(account.auth);
    var names = account.names.map((name) => (online && online.name === name ? `${name}*` : name)).join(', ');
    if (!names) names = online?.name ?? '?';
    return `${names} (${shortToken(account.auth, 6)})`;
}

function formatWhoisRankLine(auth) {
    var record = loadPlayerRecord(auth, identityStore.latestName(auth));
    return MATCH_FORMATS.map((f) => {
        var fs = record.formats[f];
        if (!fs || fs.games < 1) return `${f} ${ELO_UNRANKED.emoji}`;
        var elo = getFormatElo(record, f);
        var rank = getEloRank(elo, { format: f, auth });
        return `${f} ${rank.emoji} ${rank.short} ${elo}`;
    }).join(' · ');
}

function formatWhoisNameHistory(auth, onlineByAuth) {
    var names = identityStore.getNameHistory(auth);
    if (names.length === 0 && onlineByAuth.has(auth)) {
        return onlineByAuth.get(auth).name;
    }
    return names
        .map((n) => {
            var online = onlineByAuth.get(auth);
            return online && online.name === n.name ? `${n.name}*` : n.name;
        })
        .join(', ');
}

function sortWhoisAuths(auths, seedAuth, onlineByAuth) {
    return [...auths].sort((a, b) => {
        if (a === seedAuth) return -1;
        if (b === seedAuth) return 1;
        var aOnline = onlineByAuth.has(a);
        var bOnline = onlineByAuth.has(b);
        if (aOnline !== bOnline) return aOnline ? -1 : 1;
        return identityStore.latestName(a).localeCompare(identityStore.latestName(b));
    });
}

function whoisCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length === 0) {
        room.sendAnnouncement(helpMore('whois'), player.id, errorColor, null, HaxNotification.CHAT);
        return;
    }
    var target = resolveVoteBanTarget(msgArray[0]);
    if (target == null) {
        room.sendAnnouncement(
            `No player with that ID.\n${helpMore('whois')}`,
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    var auth = authArray[target.id]?.[0];
    var conn = authArray[target.id]?.[1];
    var cluster = identityStore.getLinkedCluster(auth, conn, liveIdentityLinks());
    var onlineByAuth = whoisOnlineByAuth();
    var authToConns = whoisAuthConns(cluster);
    var connToAuths = whoisConnAuths(cluster);

    var sharedWifi = [...connToAuths.entries()].filter(([, auths]) => auths.size >= 2);
    var multiIp = [...authToConns.entries()].filter(([, conns]) => conns.size >= 2);

    var lines = [];
    var targetOnline = onlineByAuth.has(auth) ? ' · ONLINE' : '';
    lines.push(`── WHOIS: ${target.name} (#${target.id})${targetOnline} ──`);
    lines.push(
        `🔗 ${cluster.auths.size} account${cluster.auths.size === 1 ? '' : 's'} · ` +
            `${cluster.conns.size} network${cluster.conns.size === 1 ? '' : 's'}`
    );

    if (sharedWifi.length > 0) {
        lines.push('');
        lines.push(`⚠ SAME WIFI — ${sharedWifi.length} shared network${sharedWifi.length === 1 ? '' : 's'}`);
        sharedWifi.sort((a, b) => (a[0] === conn ? -1 : b[0] === conn ? 1 : a[0].localeCompare(b[0])));
        for (var wifiEntry of sharedWifi) {
            var wifiConn = wifiEntry[0];
            var accounts = identityStore.getConnAccounts(wifiConn);
            if (accounts.length === 0) {
                var wifiAuths = wifiEntry[1];
                accounts = sortWhoisAuths(wifiAuths, auth, onlineByAuth).map((a) => ({
                    auth: a,
                    names: [identityStore.latestName(a)],
                }));
            }
            var wifiLabels = accounts.map((account) => formatWhoisWifiAccount(account, onlineByAuth));
            lines.push(`  ${shortToken(wifiConn, 8)} → ${wifiLabels.join(' | ')}`);
        }
    }

    if (multiIp.length > 0) {
        lines.push('');
        lines.push(`⚠ MULTI-IP — ${multiIp.length} account${multiIp.length === 1 ? '' : 's'} on multiple networks`);
        for (var [roamAuth, roamConns] of multiIp.sort((a, b) =>
            a[0] === auth ? -1 : b[0] === auth ? 1 : identityStore.latestName(a[0]).localeCompare(identityStore.latestName(b[0]))
        )) {
            var roamMark = onlineByAuth.has(roamAuth) ? '*' : '';
            var roamIpList = sortWithFirst(roamConns, conn)
                .map((c) => shortToken(c, 8))
                .join(', ');
            lines.push(`  ${identityStore.latestName(roamAuth)}${roamMark} → ${roamIpList}`);
        }
    }

    if (cluster.auths.size <= 1 && cluster.conns.size <= 1 && sharedWifi.length === 0) {
        lines.push('');
        lines.push('No linked accounts recorded yet.');
    }

    lines.push('');
    lines.push('── Accounts ──');
    var authsSorted = sortWhoisAuths(cluster.auths, auth, onlineByAuth);
    for (var i = 0; i < authsSorted.length; i++) {
        var aKey = authsSorted[i];
        var displayName = onlineByAuth.get(aKey)?.name ?? identityStore.latestName(aKey);
        var onlineTag = onlineByAuth.has(aKey) ? ' · ONLINE' : '';
        var nameHistory = formatWhoisNameHistory(aKey, onlineByAuth);
        var ipList = sortWithFirst(authToConns.get(aKey) ?? new Set(), conn)
            .map((c) => shortToken(c, 8))
            .join(', ');

        lines.push(`#${i + 1} ${displayName}${onlineTag}`);
        lines.push(`  auth ${shortToken(aKey, 8)}`);
        lines.push(`  ${formatWhoisRankLine(aKey)}`);
        if (nameHistory && nameHistory !== displayName) lines.push(`  names: ${nameHistory}`);
        lines.push(`  IPs (${authToConns.get(aKey)?.size ?? 0}): ${ipList || '?'}`);
        if (i < authsSorted.length - 1) lines.push('');
    }

    announcePrivateChunks(player.id, lines, infoColor);
}

function clearbansCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length == 0) {
        room.clearBans();
        room.sendAnnouncement(
            '✔️ All bans cleared.',
            null,
            announcementColor,
            null,
            null
        );
        banList = [];
    } else if (msgArray.length == 1) {
        if (parseInt(msgArray[0]) > 0) {
            var ID = parseInt(msgArray[0]);
            room.clearBan(ID);
            if (banList.length != banList.filter((p) => p[1] != ID).length) {
                room.sendAnnouncement(
                    `✔️ Unbanned: ${banList.filter((p) => p[1] == ID)[0][0]}`,
                    null,
                    announcementColor,
                    null,
                    null
                );
            } else {
                room.sendAnnouncement(
                    `No ban for that ID.\n${helpMore('clearbans')}`,
                    player.id,
                    errorColor,
                    null,
                    HaxNotification.CHAT
                );
            }
            banList = banList.filter((p) => p[1] != ID);
        } else {
            room.sendAnnouncement(
                `Bad ban ID.\n${helpMore('clearbans')}`,
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
        }
    } else {
        room.sendAnnouncement(
            helpMore('clearbans'),
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function banListCommand(player, message) {
    if (banList.length == 0) {
        room.sendAnnouncement(
            "📢 No banned players.",
            player.id,
            announcementColor,
            null,
            null
        );
        return false;
    }
    var cstm = '📢 Banned: ';
    for (let ban of banList) {
        cstm += ban[0] + `[${ban[1]}], `;
    }
    cstm = cstm.substring(0, cstm.length - 2) + '.';
    room.sendAnnouncement(
        cstm,
        player.id,
        announcementColor,
        null,
        null
    );
}

function adminListCommand(player, message) {
    if (adminList.length == 0) {
        room.sendAnnouncement(
            "📢 No admins.",
            player.id,
            announcementColor,
            null,
            null
        );
        return false;
    }
    var cstm = '📢 Admins: ';
    for (let i = 0; i < adminList.length; i++) {
        cstm += adminList[i][1] + `[${i}], `;
    }
    cstm = cstm.substring(0, cstm.length - 2) + '.';
    room.sendAnnouncement(
        cstm,
        player.id,
        announcementColor,
        null,
        null
    );
}

function persistAdminList() {
    if (!configFile) {
        console.warn('[config] config.json missing — admin list not saved');
        return Promise.resolve(false);
    }
    return saveRoomAdmins(configFile, adminList).catch((err) => {
        console.error('[config] failed to save admins:', err);
        return false;
    });
}

function announceAdminPersist(byPlayer, playerName, saved, added) {
    if (saved) {
        room.sendAnnouncement(
            added
                ? `${playerName} is now permanent admin. Saved to config.`
                : `${playerName} — admin removed. Saved to config.`,
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    room.sendAnnouncement(
        added
            ? `${playerName} is now permanent admin.`
            : `${playerName} — admin removed.`,
        null,
        announcementColor,
        null,
        HaxNotification.CHAT
    );
    room.sendAnnouncement(
        'Config save failed — check server logs.',
        byPlayer.id,
        errorColor,
        null,
        HaxNotification.CHAT
    );
}

function promotePermanentAdmin(byPlayer, playerAdmin) {
    var auth = authArray[playerAdmin.id][0];
    if (adminList.map((a) => a[0]).includes(auth)) {
        room.sendAnnouncement(
            `Already permanent admin.`,
            byPlayer.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (masterList.includes(auth)) {
        room.sendAnnouncement(
            `Already master.`,
            byPlayer.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    room.setPlayerAdmin(playerAdmin.id, true);
    adminList.push([auth, playerAdmin.name]);
    rebuildRoleSets();
    persistAdminList().then((saved) => {
        announceAdminPersist(byPlayer, playerAdmin.name, saved, true);
    });
}

function setPermAdminByIdCommand(player, message, helpKey) {
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length > 0) {
        if (msgArray[0].length > 0 && msgArray[0][0] == '#') {
            msgArray[0] = msgArray[0].substring(1, msgArray[0].length);
            if (room.getPlayer(parseInt(msgArray[0])) != null) {
                promotePermanentAdmin(player, room.getPlayer(parseInt(msgArray[0])));
            } else {
                room.sendAnnouncement(
                    `No player with that ID.\n${helpMore(helpKey)}`,
                    player.id,
                    errorColor,
                    null,
                    HaxNotification.CHAT
                );
            }
        } else {
            room.sendAnnouncement(
                helpMore(helpKey),
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
        }
    } else {
        room.sendAnnouncement(
            helpMore(helpKey),
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function setPermAdminCommand(player, message) {
    setPermAdminByIdCommand(player, message, 'setpermadmin');
}

function setAdminCommand(player, message) {
    setPermAdminByIdCommand(player, message, 'setadmin');
}

function removePermanentAdmin(byPlayer, auth) {
    var entry = adminList.find((a) => a[0] == auth);
    if (entry == null) return false;
    adminList = adminList.filter((a) => a[0] != auth);
    rebuildRoleSets();
    persistAdminList().then((saved) => {
        announceAdminPersist(byPlayer, entry[1], saved, false);
    });
    return true;
}

function removeAdminCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length > 0) {
        if (msgArray[0].length > 0 && msgArray[0][0] == '#') {
            msgArray[0] = msgArray[0].substring(1, msgArray[0].length);
            if (room.getPlayer(parseInt(msgArray[0])) != null) {
                var playerAdmin = room.getPlayer(parseInt(msgArray[0]));

                if (adminList.map((a) => a[0]).includes(authArray[playerAdmin.id][0])) {
                    room.setPlayerAdmin(playerAdmin.id, false);
                    removePermanentAdmin(player, authArray[playerAdmin.id][0]);
                } else {
                    room.sendAnnouncement(
                        `Not a permanent admin.`,
                        player.id,
                        errorColor,
                        null,
                        HaxNotification.CHAT
                    );
                }
            } else {
                room.sendAnnouncement(
                    `No player with that ID.\n${helpMore('removeadmin')}`,
                    player.id,
                    errorColor,
                    null,
                    HaxNotification.CHAT
                );
            }
        } else if (msgArray[0].length > 0 && parseInt(msgArray[0]) < adminList.length) {
            var index = parseInt(msgArray[0]);
            var playerAdmin = adminList[index];
            if (playersAll.findIndex((p) => authArray[p.id][0] == playerAdmin[0]) != -1) {
                // check if there is the removed admin in the room
                var indexRem = playersAll.findIndex((p) => authArray[p.id][0] == playerAdmin[0]);
                room.setPlayerAdmin(playersAll[indexRem].id, false);
            }
            adminList.splice(index, 1);
            rebuildRoleSets();
            persistAdminList().then((saved) => {
                announceAdminPersist(player, playerAdmin[1], saved, false);
            });
        } else {
            room.sendAnnouncement(
                helpMore('removeadmin'),
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
        }
    } else {
        room.sendAnnouncement(
            helpMore('removeadmin'),
            player.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
    }
}

function passwordCommand(player, message) {
    var msgArray = message.split(/ +/).slice(1);
    if (msgArray.length > 0) {
        if (msgArray.length == 1 && msgArray[0] == '') {
            roomPassword = '';
            room.setPassword(null);
            room.sendAnnouncement(
                `Password removed.`,
                player.id,
                announcementColor,
                null,
                HaxNotification.CHAT
            );
        }
        roomPassword = msgArray.join(' ');
        room.setPassword(roomPassword);
        room.sendAnnouncement(
            `Password set: ${roomPassword}`,
            player.id,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
    } else {
        if (roomPassword != '') {
            roomPassword = '';
            room.setPassword(null);
            room.sendAnnouncement(
                `Password removed.`,
                player.id,
                announcementColor,
                null,
                HaxNotification.CHAT
            );
        } else {
            room.sendAnnouncement(
                `No password set.\n${helpMore('password')}`,
                player.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
        }
    }
}

/* GAME FUNCTIONS */

function kickoffAfkEnabled() {
    var scores = room.getScores();
    return scores != null && scores.timeLimit !== 0;
}

function clearKickoffWatchTimeoutsOnly() {
    clearTimeout(kickoffWarnTimeout);
    clearTimeout(kickoffWatchTimeout);
    clearTimeout(kickoffClearTimeout);
    kickoffWarnTimeout = null;
    kickoffWatchTimeout = null;
    kickoffClearTimeout = null;
}

function clearKickoffWatch() {
    clearKickoffWatchTimeoutsOnly();
    kickoffWatching = false;
    kickoffWatchPaused = false;
    kickoffPausedAt = 0;
    kickoffWarnFired = false;
    kickoffWarnDeadline = 0;
    kickoffForfeitDeadline = 0;
    kickoffClearDeadline = 0;
}

/** Single confirm path: kickoff really started → disarm watch, resume PLAY. Every clock-advance detection funnels through here. */
function confirmKickoffStarted() {
    if (!kickoffWatching) return;
    clearKickoffWatch();
    playSituation = Situation.PLAY;
}

/** Real kickoff = match clock advanced past kickoffClockAtStart (not onPlayerBallKick / proximity). */
function checkKickoffStarted() {
    if (!kickoffWatching || kickoffWatchPaused) return;
    var scores = game != undefined ? game.scores : room.getScores();
    if (scores == null || scores.time === kickoffClockAtStart) return;
    confirmKickoffStarted();
}

function kickoffWarnHandler() {
    kickoffWarnTimeout = null;
    if (gameState !== State.PLAY || !kickoffWatching || kickoffWatchPaused) return;
    var warnScores = room.getScores();
    if (warnScores != null && warnScores.time !== kickoffClockAtStart) {
        confirmKickoffStarted();
        return;
    }
    kickoffWarnFired = true;
    var teamName = kickOffTeam === Team.RED ? 'Red' : 'Blue';
    room.sendAnnouncement(
        `⛔ ${teamName} — kick off in ${kickoffAfkForfeitSeconds - kickoffAfkWarnSeconds}s or forfeit`,
        null,
        warningColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
}

function kickoffForfeitHandler() {
    kickoffWatchTimeout = null;
    if (gameState !== State.PLAY || !kickoffWatching || kickoffWatchPaused) return;
    var scores = room.getScores();
    if (scores != null && scores.time === kickoffClockAtStart) {
        forfeitKickoffTeam();
    } else {
        confirmKickoffStarted();
    }
}

/** Safety-net window close (kickoffAfkWindowSeconds). Confirms kickoff if clock secretly advanced; otherwise just disarms the watch (no forfeit) — real kick still fixes playSituation later via onPlayerBallKick. */
function kickoffWindowExpiredHandler() {
    kickoffClearTimeout = null;
    if (!kickoffWatching || kickoffWatchPaused) return;
    var scores = room.getScores();
    if (scores != null && scores.time !== kickoffClockAtStart) {
        confirmKickoffStarted();
    } else {
        clearKickoffWatch();
    }
}

function scheduleKickoffWatchTimers() {
    clearKickoffWatchTimeoutsOnly();
    if (!kickoffWatching || kickoffWatchPaused) return;
    var now = Date.now();
    var clearLeft = kickoffClearDeadline - now;
    if (clearLeft <= 0) {
        kickoffWindowExpiredHandler();
        return;
    }
    kickoffClearTimeout = setTimeout(kickoffWindowExpiredHandler, clearLeft);

    var forfeitLeft = kickoffForfeitDeadline - now;
    if (forfeitLeft <= 0) {
        kickoffForfeitHandler();
        return;
    }
    kickoffWatchTimeout = setTimeout(kickoffForfeitHandler, forfeitLeft);

    if (!kickoffWarnFired) {
        var warnLeft = kickoffWarnDeadline - now;
        if (warnLeft <= 0) {
            kickoffWarnHandler();
        } else {
            kickoffWarnTimeout = setTimeout(kickoffWarnHandler, warnLeft);
        }
    }
}

function pauseKickoffWatch() {
    if (!kickoffWatching || kickoffWatchPaused) return;
    kickoffWatchPaused = true;
    kickoffPausedAt = Date.now();
    clearKickoffWatchTimeoutsOnly();
}

function resumeKickoffWatch() {
    if (!kickoffWatching || !kickoffWatchPaused) return;
    if (kickoffPausedAt > 0) {
        var pausedMs = Date.now() - kickoffPausedAt;
        kickoffWarnDeadline += pausedMs;
        kickoffForfeitDeadline += pausedMs;
        kickoffClearDeadline += pausedMs;
        kickoffPausedAt = 0;
    }
    kickoffWatchPaused = false;
    if (gameState !== State.PLAY || !kickoffAfkEnabled()) {
        clearKickoffWatch();
        return;
    }
    scheduleKickoffWatchTimers();
}

function forfeitKickoffTeam() {
    if (gameState === State.STOP) return;
    var winner = opponentTeam(kickOffTeam);
    var name = kickOffTeam === Team.RED ? 'Red' : 'Blue';
    clearKickoffWatch();
    rankedForfeit = true;
    forfeitReason = 'AFK';
    updateTeams();
    var kickoffPlayers = kickOffTeam === Team.RED ? [...teamRed] : [...teamBlue];
    if (kickoffPlayers.length > 0) forfeitAuth = getPlayerAuth(kickoffPlayers[0]);
    room.sendAnnouncement(
        `⛔ ${name} kickoff timeout — forfeit (ranked)`,
        null,
        warningColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
    endGame(winner);
    for (var p of kickoffPlayers) {
        forfeitExemptLeaveIds.add(p.id);
        room.kickPlayer(p.id, 'Kickoff AFK', false);
    }
    stopTimeout = setTimeout(() => room.stopGame(), 100);
}

/** Kickoff team must start play within kickoffAfkForfeitSeconds or match clock stays frozen → forfeit. */
function startKickoffWatch(team) {
    clearKickoffWatch();
    if (gameState === State.STOP || !kickoffAfkEnabled()) return;
    kickOffTeam = team;
    kickoffClockAtStart = room.getScores().time;
    kickoffWatching = true;
    kickoffWatchPaused = false;
    kickoffWarnFired = false;
    var now = Date.now();
    kickoffWarnDeadline = now + kickoffAfkWarnSeconds * 1000;
    kickoffForfeitDeadline = now + kickoffAfkForfeitSeconds * 1000;
    kickoffClearDeadline = now + kickoffAfkWindowSeconds * 1000;
    scheduleKickoffWatchTimers();
}

function checkTime() {
    const scores = room.getScores();
    if (game != undefined) game.scores = scores;
    if (Math.abs(scores.time - scores.timeLimit) <= 0.01 && scores.timeLimit != 0 && playSituation == Situation.PLAY) {
        if (scores.red != scores.blue) {
            if (!checkTimeVariable) {
                checkTimeVariable = true;
                setTimeout(() => {
                    checkTimeVariable = false;
                }, 3000);
                scores.red > scores.blue ? endGame(Team.RED) : endGame(Team.BLUE);
                stopTimeout = setTimeout(() => {
                    room.stopGame();
                }, 2000);
            }
            return;
        }
        if (drawTimeLimit != 0) {
            if (!goldenGoal) {
                goldenGoal = true;
                room.sendAnnouncement(
                    `⚽ Golden goal — next goal wins (${drawTimeLimit} min OT)`,
                    null,
                    announcementColor,
                    FONT_FORMAT.bold,
                    HaxNotification.CHAT
                );
            }
        }
    }
    if (Math.abs(scores.time - drawTimeLimit * 60 - scores.timeLimit) <= 0.01 && scores.timeLimit != 0) {
        if (!checkTimeVariable) {
            checkTimeVariable = true;
            setTimeout(() => {
                checkTimeVariable = false;
            }, 10);
            endGame(Team.SPECTATORS);
            room.stopGame();
            goldenGoal = false;
        }
    }
}

/** Single entry point for auto-starting a game. Clears any pending start (avoids stale double-starts) and locks `arranging` until kickoff. */
function scheduleStart(ms) {
    arranging = true;
    pendingStartMs = ms;
    clearTimeout(startTimeout);
    startTimeout = setTimeout(() => {
        room.startGame();
    }, ms);
}

function instantRestart() {
    room.stopGame();
    scheduleStart(10);
}

function resumeGame() {
    scheduleStart(1000);
    setTimeout(() => {
        room.pauseGame(false);
    }, 500);
}

/** Ranked forfeit applies after a 30s grace window — leave/AFK inside it = unranked restart. */
function isRankedForfeitEligible() {
    if (gameState === State.STOP || !currentMatchFormat || !game?.scores) return false;
    return game.scores.time >= forfeitGraceSeconds;
}

function opponentTeam(team) {
    return team === Team.RED ? Team.BLUE : Team.RED;
}

function formatSideSize(format) {
    if (!format) return 0;
    var m = format.match(/^(\d)x\1$/);
    return m ? parseInt(m[1], 10) : 0;
}

/** Both sides below the format the match started as (1v1 included): the map can't shrink mid-game, so the match must end or restart. */
function isLiveFormatBroken() {
    if (!currentMatchFormat || gameState === State.STOP) return false;
    var required = formatSideSize(currentMatchFormat);
    if (required < 2) return false;
    return teamRed.length < required || teamBlue.length < required;
}

/** Grace-window leaver: match continues but player exits before forfeitGraceSeconds — no Elo, no game counted. Stats roster only; playerComp stays intact for playtime/goal attribution (credited via orphan path, games unchanged). */
function removeFromEloRosters(player) {
    var auth = getPlayerAuth(player);
    if (!auth) return;
    teamRedStats = teamRedStats.filter((p) => getPlayerAuth(p) !== auth);
    teamBlueStats = teamBlueStats.filter((p) => getPlayerAuth(p) !== auth);
}

function recordMatchLeaver(player, reason) {
    if (!currentMatchFormat || gameState === State.STOP) return;
    if (player.team !== Team.RED && player.team !== Team.BLUE) return;
    if (!isRankedForfeitEligible()) return;
    var auth = getPlayerAuth(player);
    if (!auth || matchLeavers.some((l) => l.auth === auth)) return;
    matchLeavers.push({
        auth,
        name: player.name,
        team: player.team,
        reason,
    });
}

/** Joined a team past the grace window — Elo-shielded on a loss, win scaled by time played (see applyRankedStats). */
function markLateSub(player, auth) {
    matchSubAuths.add(auth);
    if (matchLeavers.some((l) => l.auth === auth)) return;
    room.sendAnnouncement(
        '🛡 Subbed in — no Elo loss if your team loses · a win gives Elo × time played',
        player.id,
        announcementColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
}

/** Final leave handling: grace roster removal, leaver record, then spec fill first or ranked forfeit, then reconcile. */
function processMatchLeave(player, exemptForfeit) {
    if (
        gameState !== State.STOP &&
        (player.team === Team.RED || player.team === Team.BLUE) &&
        !isRankedForfeitEligible()
    ) {
        removeFromEloRosters(player);
    }
    if (!exemptForfeit && gameState !== State.STOP) {
        recordMatchLeaver(player, 'left');
    }
    var trySpecFillFirst = !exemptForfeit
        && gameState !== State.STOP
        && (player.team === Team.RED || player.team === Team.BLUE)
        && canFillFromSpecLive();
    if (!exemptForfeit && gameState !== State.STOP && !trySpecFillFirst && tryRankedForfeit(player, 'left')) {
        updateTeams();
        updateAdmins();
        return;
    }
    updateTeams();
    updateAdmins();
    handlePlayersLeave();
}

/** Only plain mid-match leaves from a team get the reconnect window; kicks are settled in onPlayerKicked. */
function canHoldForReconnect(player, exemptForfeit) {
    if (exemptForfeit || gameState === State.STOP || endGameVariable || chooseMode) return false;
    if (player.team !== Team.RED && player.team !== Team.BLUE) return false;
    return !!getPlayerAuth(player);
}

function startReconnectHold(player) {
    var auth = getPlayerAuth(player);
    // Not yet rebuilt: teamRed/teamBlue still hold the leaver with the position sampled on the last tick.
    var last = teamRed.concat(teamBlue).find((p) => p.id === player.id);
    var hold = {
        player,
        team: player.team,
        position: last?.position ? { x: last.position.x, y: last.position.y } : null,
        timer: null,
    };
    hold.timer = setTimeout(() => {
        if (reconnectHolds.get(auth) !== hold) return;
        reconnectHolds.delete(auth);
        processMatchLeave(hold.player, false);
    }, RECONNECT_HOLD_SECONDS * 1000);
    reconnectHolds.set(auth, hold);
    // haxball.js fires onPlayerKicked synchronously after onPlayerLeave; by the microtask a kick has dropped the hold.
    queueMicrotask(() => {
        if (reconnectHolds.get(auth) !== hold) return;
        if (!waitingForFill && !reconnectPaused) room.pauseGame(true);
        reconnectPaused = true;
        room.sendAnnouncement(
            `⏳ ${player.name} left — ${RECONNECT_HOLD_SECONDS}s to reconnect`,
            null,
            warningColor,
            null,
            HaxNotification.CHAT
        );
    });
}

/** Removes and returns the hold for a leaver id, if any. */
function takeReconnectHold(playerId) {
    for (var [auth, hold] of reconnectHolds) {
        if (hold.player.id !== playerId) continue;
        clearTimeout(hold.timer);
        reconnectHolds.delete(auth);
        return hold;
    }
    return null;
}

/** Same auth back inside the window: same team, last position, no leave recorded. */
function restoreReconnect(player, hold) {
    clearTimeout(hold.timer);
    reconnectHolds.delete(player.auth);
    var side = hold.team === Team.RED ? teamRed : teamBlue;
    var other = hold.team === Team.RED ? teamBlue : teamRed;
    var required = formatSideSize(currentMatchFormat);
    var slotOpen = required > 0 ? side.length < required : side.length < other.length;
    if (gameState === State.STOP || endGameVariable || !slotOpen) {
        processMatchLeave(hold.player, false);
        return;
    }
    room.setPlayerTeam(player.id, hold.team);
    if (hold.position) {
        room.setPlayerDiscProperties(player.id, { x: hold.position.x, y: hold.position.y, xspeed: 0, yspeed: 0 });
    }
    room.sendAnnouncement(
        `🔄 ${player.name} reconnected — back in position`,
        null,
        announcementColor,
        null,
        HaxNotification.CHAT
    );
}

/** The match ends while someone is still held: he didn't make it back, so settle him as a leaver before the stats snapshot. */
function flushReconnectHolds() {
    for (var hold of reconnectHolds.values()) {
        clearTimeout(hold.timer);
        if (!isRankedForfeitEligible()) removeFromEloRosters(hold.player);
        else recordMatchLeaver(hold.player, 'left');
    }
    reconnectHolds.clear();
}

function clearReconnectHolds() {
    for (var hold of reconnectHolds.values()) clearTimeout(hold.timer);
    reconnectHolds.clear();
    reconnectPaused = false;
}

/** Late subs who lost after playing under SUB_PRIORITY_MAX_SHARE of the match go first next match (captain in pick lobbies). */
function markSubPriority(winner, matchTime) {
    updateTeams();
    subPriorityIds.clear();
    var leaverAuths = new Set(matchLeavers.map((l) => l.auth));
    var names = [];
    for (let p of [...teamRed, ...teamBlue]) {
        if (p.team === winner) continue;
        var auth = getPlayerAuth(p);
        if (!auth || !matchSubAuths.has(auth) || leaverAuths.has(auth)) continue;
        if (getSubPlayShare(auth, matchTime) >= SUB_PRIORITY_MAX_SHARE) continue;
        subPriorityIds.add(p.id);
        names.push(p.name);
    }
    if (names.length === 0) return;
    room.sendAnnouncement(
        `⭐ ${names.join(', ')} subbed in late — first in line next match`,
        null,
        announcementColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
}

function handleFormatBrokenMatch() {
    if (endGameVariable || gameState === State.STOP || !isLiveFormatBroken()) return;
    cancelFillWait();
    if (!isRankedForfeitEligible() || matchLeavers.length < 1) {
        if (desiredStadiumKey() !== currentStadium) {
            // instantRestart would kick off on the old map; a plain stop lets the post-stop arrange load the smaller one.
            room.sendAnnouncement(
                `↘ Not enough players for ${currentMatchFormat} — restarting on a smaller map`,
                null,
                warningColor,
                null,
                HaxNotification.CHAT
            );
            room.stopGame();
        } else if (!chooseMode) instantRestart();
        else room.stopGame();
        return;
    }
    formatBrokenMatch = true;
    rankedForfeit = true;
    forfeitReason = 'left';
    forfeitAuth = matchLeavers[0].auth;
    var scores = room.getScores();
    var winner = Team.SPECTATORS;
    if (scores.red > scores.blue) winner = Team.RED;
    else if (scores.blue > scores.red) winner = Team.BLUE;
    room.sendAnnouncement(
        `⛔ ${currentMatchFormat} roster broken — leavers penalized · remaining players Elo unchanged`,
        null,
        warningColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
    endGame(winner);
    stopTimeout = setTimeout(() => room.stopGame(), 100);
}

/** Leave / AFK forfeit — award ranked Elo to both sides (leaver included via stats roster). */
function tryRankedForfeit(forfeitingPlayer, reason) {
    if (endGameVariable || !isRankedForfeitEligible()) return false;
    if (forfeitingPlayer.team !== Team.RED && forfeitingPlayer.team !== Team.BLUE) return false;

    rankedForfeit = true;
    forfeitAuth = getPlayerAuth(forfeitingPlayer);
    forfeitReason = reason;
    var winner = opponentTeam(forfeitingPlayer.team);
    endGame(winner);
    var penaltyNote =
        reason === 'left' ? ` · ~${ELO_FORFEIT_LEAVER_MULT.toFixed(1)}× leave loss` :
        reason === 'AFK' ? ` · ~${ELO_FORFEIT_LEAVER_MULT.toFixed(1)}× AFK loss` : '';
    room.sendAnnouncement(
        `⛔ ${forfeitingPlayer.name} ${reason} — ${winner === Team.RED ? '🔴 Red' : '🔵 Blue'} wins (ranked)${penaltyNote}`,
        null,
        infoColor,
        FONT_FORMAT.bold,
        HaxNotification.MENTION
    );
    cancelFillWait();
    stopTimeout = setTimeout(() => room.stopGame(), 100);
    return true;
}

function endGame(winner) {
    flushReconnectHolds();
    const scores = room.getScores();
    game.scores = scores;
    lastWinner = winner;
    endGameVariable = true;
    if (winner == Team.RED) {
        streak++;
        room.sendAnnouncement(
            `🔴 Red wins  ${scores.red}-${scores.blue}  ·  streak ${streak}`,
            null,
            redColor,
            null,
            HaxNotification.CHAT
        );
    } else if (winner == Team.BLUE) {
        streak = 1;
        room.sendAnnouncement(
            `🔵 Blue wins  ${scores.blue}-${scores.red}  ·  streak ${streak}`,
            null,
            blueColor,
            null,
            HaxNotification.CHAT
        );
    } else {
        streak = 0;
        room.sendAnnouncement(
            '💤 Draw — golden goal OT expired · Elo unchanged',
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
    }
    let possessionTotal = possession[0] + possession[1];
    let possessionRedPct = possessionTotal > 0 ? (possession[0] / possessionTotal) * 100 : 50;
    let possessionBluePct = 100 - possessionRedPct;
    let possessionString = `Possession  🔴 ${possessionRedPct.toFixed(0)}%  ·  🔵 ${possessionBluePct.toFixed(0)}%`;
    let actionTotal = actionZoneHalf[0] + actionZoneHalf[1];
    let actionRedPct = actionTotal > 0 ? (actionZoneHalf[0] / actionTotal) * 100 : 50;
    let actionBluePct = 100 - actionRedPct;
    let actionString = `Attack zone  🔴 ${actionRedPct.toFixed(0)}%  ·  🔵 ${actionBluePct.toFixed(0)}%`;
    let CSString = getCSString(scores);
    room.sendAnnouncement(
        `📊 Match stats\n` +
        `${possessionString}\n` +
        `${actionString}\n` +
        `${CSString}`,
        null,
        announcementColor,
        null,
        HaxNotification.NONE
    );
    if (winner !== Team.SPECTATORS && streak % 3 === 0 && isRebalanceEligible(currentMatchFormat)) {
        pendingRebalance = true;
        pendingRebalanceFormat = currentMatchFormat;
        room.sendAnnouncement(
            `⚖️ ${streak}-win streak — teams rebalanced by Elo next match`,
            null,
            announcementColor,
            FONT_FORMAT.bold,
            HaxNotification.CHAT
        );
    }
    markSubPriority(winner, scores.time);
    scheduleRankedStats();
    settleBets(winner);
    // Queued after the ranked results timer so the reminder prints below them.
    setTimeout(maybeRemindDiscord, 0);
}

/* CHOOSING FUNCTIONS */

function activateChooseMode() {
    chooseMode = true;
    slowMode = chooseModeSlowMode;
    room.sendAnnouncement(
        `🐢 Slow mode: ${chooseModeSlowMode}s (pick)`,
        null,
        announcementColor,
        null,
        HaxNotification.CHAT
    );
}

function deactivateChooseMode() {
    chooseMode = false;
    clearTimeout(timeOutCap);
    if (slowMode != defaultSlowMode) {
        slowMode = defaultSlowMode;
        room.sendAnnouncement(
            `🐢 Slow mode: ${defaultSlowMode}s (normal)`,
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
    }
}

/** Per-team target for current player count (caps at config teamSize). 4-5p => 2, 6+ => 3, etc. */
function getEffectiveSize() {
    return Math.min(teamSize, Math.floor(players.length / 2));
}

/** Both teams reached the effective target size — leftover players stay in spec. */
function teamsFull() {
    var e = getEffectiveSize();
    return teamRed.length >= e && teamBlue.length >= e;
}

/** A captain still owes a pick: a team is below target and someone waits in spec. */
function needCaptainPick() {
    var e = getEffectiveSize();
    return teamSpec.length > 0 && (teamRed.length < e || teamBlue.length < e);
}

/** Choose mode done once both teams are full at the effective size. */
function chooseComplete() {
    return chooseMode && teamsFull();
}

function afterTopButtonAtFivePlayers() {
    updateTeams();
    if (teamSpec.length > 0) {
        activateChooseMode();
        choosePlayer();
    } else {
        deactivateChooseMode();
        scheduleStart(2000);
    }
}

/** Format used to rank Elo during captain picks — lobby target size, falling back to the live match format. */
function getChooseModeFormat() {
    return getLobbyMatchFormat() || currentMatchFormat || '2x2';
}

function getSpecPlayerElo(player, format) {
    var auth = getPlayerAuth(player);
    return auth ? getFormatElo(loadPlayerRecord(auth, player.name), format) : ELO_DEFAULT;
}

/** Index of the highest-Elo spec player. Ties resolve to whoever is earlier in the queue. */
function pickTopEloIndex(format) {
    var bestIdx = -1;
    var bestElo = -Infinity;
    for (let i = 0; i < teamSpec.length; i++) {
        var elo = getSpecPlayerElo(teamSpec[i], format);
        if (elo > bestElo) {
            bestElo = elo;
            bestIdx = i;
        }
    }
    return bestIdx;
}

function getSpecList(player, captainPick) {
    if (player == null) return null;
    var format = getChooseModeFormat();
    var body = '';
    for (let i = 0; i < teamSpec.length; i++) {
        var p = teamSpec[i];
        var record = loadPlayerRecordFor(p);
        var rank = getPlayerRankForFormat(p, format, record);
        var elo = record ? getFormatElo(record, format) : ELO_DEFAULT;
        var rankStr = rank.unranked ? `${rank.emoji} · ${ELO_DEFAULT}` : `${rank.emoji} ${rank.short} · ${elo}`;
        body += `${i + 1}. ${p.name} — ${rankStr}\n`;
    }
    var n = teamSpec.length;
    var hint = n > 1 ? `Type 1–${n} · elo · random · bottom` : 'Type 1 to pick';
    var title = captainPick ? `⭐ Pick a teammate (${format})` : `👥 Pick list (${format})`;
    room.sendAnnouncement(
        `${title}\n\n${body}${hint}`,
        player.id,
        infoColor,
        captainPick ? FONT_FORMAT.bold : null,
        captainPick ? HaxNotification.MENTION : HaxNotification.CHAT
    );
}

function choosePlayer() {
    clearTimeout(timeOutCap);
    if (!needCaptainPick()) {
        deactivateChooseMode();
        resumeGame();
        return;
    }
    let captain;
    if (teamRed.length <= teamBlue.length && teamRed.length != 0) {
        captain = teamRed[0];
    } else if (teamBlue.length < teamRed.length && teamBlue.length != 0) {
        captain = teamBlue[0];
    }
    if (captain != null) {
        getSpecList(captain, true);
        timeOutCap = setTimeout(
            (player) => {
                if (gameState !== State.STOP || !chooseMode || !needCaptainPick()) return;
                room.sendAnnouncement(
                    `⏰ ${chooseTime / 2 | 0}s left — type a number or you'll be kicked`,
                    player.id,
                    warningColor,
                    FONT_FORMAT.bold,
                    HaxNotification.MENTION
                );
                timeOutCap = setTimeout(
                    (player) => {
                        if (gameState !== State.STOP || !chooseMode || !needCaptainPick()) return;
                        room.kickPlayer(
                            player.id,
                            "Pick timeout",
                            false
                        );
                    },
                    chooseTime * 500,
                    captain
                );
            },
            chooseTime * 1000,
            captain
        );
    }
}

/** Resolve a captain's keyword/number to a teamSpec index. recognized=false means "not a pick attempt" (falls through to normal chat). */
function resolveChoosePickIndex(keyword) {
    var lower = keyword.toLowerCase();
    if (lower === 'top') return { idx: 0, recognized: true };
    if (lower === 'elo' || lower === 'auto') return { idx: pickTopEloIndex(getChooseModeFormat()), recognized: true };
    if (lower === 'random' || lower === 'rand') return { idx: getRandomInt(teamSpec.length), recognized: true };
    if (lower === 'bottom' || lower === 'bot') return { idx: teamSpec.length - 1, recognized: true };
    var n = Number.parseInt(keyword);
    if (!Number.isNaN(n)) {
        return { idx: n >= 1 && n <= teamSpec.length ? n - 1 : -1, recognized: true };
    }
    return { idx: -1, recognized: false };
}

function pickLabelForKeyword(lower, pickedName) {
    if (lower === 'top') return 'Top';
    if (lower === 'elo' || lower === 'auto') return 'Elo';
    if (lower === 'random' || lower === 'rand') return 'Random';
    if (lower === 'bottom' || lower === 'bot') return 'Bottom';
    return pickedName;
}

/** Applies one captain's pick keyword to the given team. Returns true if the message was consumed as a pick attempt. */
function applyChoosePick(captain, team, keyword) {
    var result = resolveChoosePickIndex(keyword);
    if (!result.recognized) return false;
    var picked = result.idx >= 0 ? teamSpec[result.idx] : null;
    if (picked == null) {
        room.sendAnnouncement(
            `Bad number. Check list.`,
            captain.id,
            errorColor,
            FONT_FORMAT.bold,
            HaxNotification.CHAT
        );
        return true;
    }
    room.setPlayerTeam(picked.id, team);
    clearTimeout(timeOutCap);
    room.sendAnnouncement(
        `${captain.name} picked: ${pickLabelForKeyword(keyword.toLowerCase(), picked.name)}`,
        null,
        announcementColor,
        null,
        HaxNotification.CHAT
    );
    return true;
}

function chooseModeFunction(player, message) {
    var msgArray = message.split(/ +/);
    if (player.id == teamRed[0].id || player.id == teamBlue[0].id) {
        if (teamRed.length <= teamBlue.length && player.id == teamRed[0].id) {
            return applyChoosePick(player, Team.RED, msgArray[0]);
        }
        if (teamRed.length > teamBlue.length && player.id == teamBlue[0].id) {
            return applyChoosePick(player, Team.BLUE, msgArray[0]);
        }
    }
}

function checkCaptainLeave(player) {
    if (
        (teamRed.findIndex((red) => red.id == player.id) == 0 && chooseMode && teamRed.length <= teamBlue.length) ||
        (teamBlue.findIndex((blue) => blue.id == player.id) == 0 && chooseMode && teamBlue.length < teamRed.length)
    ) {
        choosePlayer();
        capLeft = true;
        setTimeout(() => {
            capLeft = false;
        }, 10);
    }
}

function slowModeFunction(player, message) {
    if (!player.admin) {
        if (!SMSet.has(player.id)) {
            SMSet.add(player.id);
            setTimeout(
                (number) => {
                    SMSet.delete(number);
                },
                slowMode * 1000,
                player.id
            );
        } else {
            return true;
        }
    }
    return false;
}

/* ANTI-BOT */

function isAntiBotExempt(player) {
    return getRole(player) >= Role.ADMIN_TEMP;
}

function needsJoinCaptcha(player, record) {
    if (captchaSeconds <= 0 || isAntiBotExempt(player)) return false;
    if (player.auth && captchaPassedAuths.has(player.auth)) return false;
    return totalWins(record) === 0;
}

function startJoinCaptcha(player) {
    var pending = {
        code: String(1000 + getRandomInt(9000)),
        attempts: 0,
        deadline: Date.now() + captchaSeconds * 1000,
        lastPromptAt: 0,
        timeout: null,
        remind: null,
    };
    pending.timeout = setTimeout(() => {
        if (!captchaPending.has(player.id)) return;
        clearInterval(pending.remind);
        room.kickPlayer(player.id, 'Anti-bot check not solved in time', false);
    }, captchaSeconds * 1000);
    // A single prompt scrolls away under join spam or goes unread; repeat it until solved.
    pending.remind = setInterval(() => sendJoinCaptchaPrompt(player), CAPTCHA_REMIND_SECONDS * 1000);
    captchaPending.set(player.id, pending);
}

function buildCaptchaPrompt(code, secondsLeft, header = '') {
    return [
        ...(header ? [header] : []),
        `🤖 ANTI-BOT — type ${code} in chat to play (${secondsLeft}s)`,
        ...CAPTCHA_PROMPT_LINES.map((line) => line(code)),
    ].join('\n');
}

function sendJoinCaptchaPrompt(player, header = '') {
    var pending = captchaPending.get(player.id);
    if (!pending) return;
    pending.lastPromptAt = Date.now();
    var secondsLeft = Math.max(0, Math.ceil((pending.deadline - Date.now()) / 1000));
    room.sendAnnouncement(
        buildCaptchaPrompt(pending.code, secondsLeft, header),
        player.id,
        warningColor,
        FONT_FORMAT.bold,
        HaxNotification.MENTION
    );
}

/** True when the message was a captcha attempt. Kick paths keep the entry so the player stays benched until onPlayerLeave. */
function handleCaptchaAnswer(player, message) {
    var pending = captchaPending.get(player.id);
    if (!pending) return false;
    // Digits only, so "4821.", "4 8 2 1" or "cod 4821" pass.
    var digits = message.replace(/\D/g, '');
    if (digits === pending.code) {
        clearTimeout(pending.timeout);
        clearInterval(pending.remind);
        captchaPending.delete(player.id);
        var auth = authArray[player.id]?.[0];
        if (auth) captchaPassedAuths.add(auth);
        room.sendAnnouncement(
            `✅ Verified — welcome!` + (chatMinWins > 0 ? ` Chat unlocks after ${chatMinWins} wins; commands work now.` : ''),
            player.id,
            successColor,
            FONT_FORMAT.bold,
            HaxNotification.CHAT
        );
        sendJoinWelcome(player);
        updateTeams();
        handlePlayersJoin();
        return true;
    }
    // Greetings or "?" from someone who can't read the prompt are not tries; only a wrong number is.
    if (digits === '') {
        if (Date.now() - pending.lastPromptAt >= CAPTCHA_REPROMPT_MIN_MS) sendJoinCaptchaPrompt(player);
        return true;
    }
    pending.attempts++;
    if (pending.attempts >= CAPTCHA_MAX_ATTEMPTS) {
        clearTimeout(pending.timeout);
        clearInterval(pending.remind);
        room.kickPlayer(player.id, 'Anti-bot check failed', false);
        return true;
    }
    sendJoinCaptchaPrompt(player, `❌ ${pending.attempts}/${CAPTCHA_MAX_ATTEMPTS}`);
    return true;
}

/** True when the chat message is blocked: the first locked message warns, the next one kicks. */
function blockLockedChat(player) {
    if (chatMinWins <= 0 || isAntiBotExempt(player)) return false;
    // An unrecognised pick text falls through to chat, so a captain's typo must not kick mid-pick.
    if (chooseMode && (player.id === teamRed[0]?.id || player.id === teamBlue[0]?.id)) return false;
    var record = loadPlayerRecordFor(player);
    var wins = record ? totalWins(record) : 0;
    if (wins >= chatMinWins) return false;
    if (chatLockWarned.has(player.id)) {
        // onPlayerLeave runs before onPlayerKicked: mark now so the team is not forfeited, same as an admin kick.
        forfeitExemptLeaveIds.add(player.id);
        room.kickPlayer(player.id, `Chat locked until ${chatMinWins} wins`, false);
        return true;
    }
    chatLockWarned.add(player.id);
    room.sendAnnouncement(
        CHAT_LOCK_LINES.map((line) => line(chatMinWins, wins)).join('\n'),
        player.id,
        errorColor,
        FONT_FORMAT.bold,
        HaxNotification.MENTION
    );
    return true;
}

function clearAntiBotState(playerId) {
    clearTimeout(captchaPending.get(playerId)?.timeout);
    clearInterval(captchaPending.get(playerId)?.remind);
    captchaPending.delete(playerId);
    chatLockWarned.delete(playerId);
}

/* PLAYER FUNCTIONS */

/* Rebuild teamRed / teamBlue / teamSpec from room. Call on join, leave, team change, and before bot team buttons — not onGameTick. Admin UI drags fire onPlayerTeamChange too. */
function updateTeams() {
    playersAll = room.getPlayerList();
    players = [];
    teamRed = [];
    teamBlue = [];
    teamSpec = [];
    for (let p of playersAll) {
        if (AFKSet.has(p.id) || captchaPending.has(p.id)) continue;
        players.push(p);
        if (p.team == Team.RED) teamRed.push(p);
        else if (p.team == Team.BLUE) teamBlue.push(p);
        else teamSpec.push(p);
    }
}

function updateAdmins(excludedPlayerID = 0) {
    if (players.length != 0 && players.filter((p) => p.admin).length < maxAdmins) {
        let playerArray = players.filter((p) => p.id != excludedPlayerID && !p.admin);
        let arrayID = playerArray.map((player) => player.id);
        room.setPlayerAdmin(Math.min(...arrayID), true);
    }
}

function getRole(player) {
    var auth = authArray[player.id][0];
    return (
        masterSet.has(auth) * 2 +
        adminAuthSet.has(auth) * 1 +
        player.admin * 1
    );
}

function ghostKickHandle(oldP, newP) {
    var teamArrayId = getTeamArray(oldP.team, true).map((p) => p.id);
    teamArrayId.splice(teamArrayId.findIndex((id) => id == oldP.id), 1, newP.id);

    // onPlayerLeave runs before onPlayerKicked, so mark now: a reconnect is not a match leave (it still counts toward the rejoin guard).
    forfeitExemptLeaveIds.add(oldP.id);
    room.kickPlayer(oldP.id, 'Reconnect', false);
    room.setPlayerTeam(newP.id, oldP.team);
    room.setPlayerAdmin(newP.id, oldP.admin);
    room.reorderPlayers(teamArrayId, true);

    if (oldP.team != Team.SPECTATORS && playSituation != Situation.STOP) {
        var discProp = room.getPlayerDiscProperties(oldP.id);
        room.setPlayerDiscProperties(newP.id, discProp);
    }
}

/* ACTIVITY FUNCTIONS */

function handleActivityPlayer(player) {
    let pComp = getPlayerComp(player);
    if (pComp != null) {
        if (debugMode) return;
        pComp.inactivityTicks++;
        if (pComp.inactivityTicks == 60 * ((2 / 3) * afkInactivitySeconds)) {
            room.sendAnnouncement(
                `⛔ ${player.name} — move or chat in ${Math.floor(afkInactivitySeconds / 3)} sec or kick (AFK)`,
                player.id,
                warningColor,
                FONT_FORMAT.bold,
                HaxNotification.MENTION
            );
            return;
        }
        if (pComp.inactivityTicks >= 60 * afkInactivitySeconds) {
            pComp.inactivityTicks = 0;
            recordMatchLeaver(player, 'AFK');
            room.kickPlayer(player.id, 'AFK', false);
        }
    }
}

function handleActivityPlayerTeamChange(changedPlayer) {
    if (changedPlayer.team == Team.SPECTATORS) {
        let pComp = getPlayerComp(changedPlayer);
        if (pComp != null) pComp.inactivityTicks = 0;
    }
}

function handleActivityStop() {
    for (let player of players) {
        let pComp = getPlayerComp(player);
        if (pComp != null) pComp.inactivityTicks = 0;
    }
}

function handleActivity() {
    if (gameState === State.PLAY && players.length > 1) {
        for (let player of teamRed) {
            handleActivityPlayer(player);
        }
        for (let player of teamBlue) {
            handleActivityPlayer(player);
        }
    }
}

/* LINEUP FUNCTIONS */

function getStartingLineups() {
    var compositions = [[], []];
    for (let player of teamRed) {
        compositions[0].push(
            new PlayerComposition(player, authArray[player.id][0], [0], [])
        );
    }
    for (let player of teamBlue) {
        compositions[1].push(
            new PlayerComposition(player, authArray[player.id][0], [0], [])
        );
    }
    return compositions;
}

function handleLineupChangeTeamChange(changedPlayer) {
    if (gameState != State.STOP) {
        var playerLineup;
        if (changedPlayer.team == Team.RED) {
            // player gets in red team
            var redLineupAuth = game.playerComp[0].map((p) => p.auth);
            var ind = redLineupAuth.findIndex((auth) => auth == authArray[changedPlayer.id][0]);
            if (ind != -1) {
                // Player goes back in
                playerLineup = game.playerComp[0][ind];
                if (playerLineup.timeExit.includes(game.scores.time)) {
                    // gets subbed off then in at the exact same time -> no sub
                    playerLineup.timeExit = playerLineup.timeExit.filter((t) => t != game.scores.time);
                } else {
                    playerLineup.timeEntry.push(game.scores.time);
                }
            } else {
                playerLineup = new PlayerComposition(
                    changedPlayer,
                    authArray[changedPlayer.id][0],
                    [game.scores.time],
                    []
                );
                game.playerComp[0].push(playerLineup);
            }
        } else if (changedPlayer.team == Team.BLUE) {
            // player gets in blue team
            var blueLineupAuth = game.playerComp[1].map((p) => p.auth);
            var ind = blueLineupAuth.findIndex((auth) => auth == authArray[changedPlayer.id][0]);
            if (ind != -1) {
                // Player goes back in
                playerLineup = game.playerComp[1][ind];
                if (playerLineup.timeExit.includes(game.scores.time)) {
                    // gets subbed off then in at the exact same time -> no sub
                    playerLineup.timeExit = playerLineup.timeExit.filter((t) => t != game.scores.time);
                } else {
                    playerLineup.timeEntry.push(game.scores.time);
                }
            } else {
                playerLineup = new PlayerComposition(
                    changedPlayer,
                    authArray[changedPlayer.id][0],
                    [game.scores.time],
                    []
                );
                game.playerComp[1].push(playerLineup);
            }
        }
        if (teamRed.some((r) => r.id == changedPlayer.id)) {
            // player leaves red team
            var redLineupAuth = game.playerComp[0].map((p) => p.auth);
            var ind = redLineupAuth.findIndex((auth) => auth == authArray[changedPlayer.id][0]);
            playerLineup = game.playerComp[0][ind];
            if (playerLineup.timeEntry.includes(game.scores.time)) {
                // gets subbed off then in at the exact same time -> no sub
                if (game.scores.time == 0) {
                    game.playerComp[0].splice(ind, 1);
                } else {
                    playerLineup.timeEntry = playerLineup.timeEntry.filter((t) => t != game.scores.time);
                }
            } else {
                playerLineup.timeExit.push(game.scores.time);
            }
        } else if (teamBlue.some((r) => r.id == changedPlayer.id)) {
            // player leaves blue team
            var blueLineupAuth = game.playerComp[1].map((p) => p.auth);
            var ind = blueLineupAuth.findIndex((auth) => auth == authArray[changedPlayer.id][0]);
            playerLineup = game.playerComp[1][ind];
            if (playerLineup.timeEntry.includes(game.scores.time)) {
                // gets subbed off then in at the exact same time -> no sub
                if (game.scores.time == 0) {
                    game.playerComp[1].splice(ind, 1);
                } else {
                    playerLineup.timeEntry = playerLineup.timeEntry.filter((t) => t != game.scores.time);
                }
            } else {
                playerLineup.timeExit.push(game.scores.time);
            }
        }
        rebuildCompIndex();
    }
}

function handleLineupChangeLeave(player) {
    if (playSituation != Situation.STOP) {
        if (player.team == Team.RED) {
            // player gets in red team
            var redLineupAuth = game.playerComp[0].map((p) => p.auth);
            var ind = redLineupAuth.findIndex((auth) => auth == authArray[player.id][0]);
            var playerLineup = game.playerComp[0][ind];
            if (playerLineup.timeEntry.includes(game.scores.time)) {
                // gets subbed off then in at the exact same time -> no sub
                if (game.scores.time == 0) {
                    game.playerComp[0].splice(ind, 1);
                } else {
                    playerLineup.timeEntry = playerLineup.timeEntry.filter((t) => t != game.scores.time);
                }
            } else {
                playerLineup.timeExit.push(game.scores.time);
            }
        } else if (player.team == Team.BLUE) {
            // player gets in blue team
            var blueLineupAuth = game.playerComp[1].map((p) => p.auth);
            var ind = blueLineupAuth.findIndex((auth) => auth == authArray[player.id][0]);
            var playerLineup = game.playerComp[1][ind];
            if (playerLineup.timeEntry.includes(game.scores.time)) {
                // gets subbed off then in at the exact same time -> no sub
                if (game.scores.time == 0) {
                    game.playerComp[1].splice(ind, 1);
                } else {
                    playerLineup.timeEntry = playerLineup.timeEntry.filter((t) => t != game.scores.time);
                }
            } else {
                playerLineup.timeExit.push(game.scores.time);
            }
        }
        rebuildCompIndex();
    }
}

/* TEAM BALANCE FUNCTIONS */

/** Stadium key for the current player count: solo / duel / small / full. */
function desiredStadiumKey() {
    if (players.length <= 1) return stadiumKeys.solo;
    var e = getEffectiveSize();
    if (e <= 1) return stadiumKeys.duel;
    if (e === 2) return stadiumKeys.small;
    return stadiumKeys.full;
}

/** Max players per side for the current headcount (1 for 1v1/duel, 2 for 2v2, etc.). */
function getTargetSideSize() {
    var N = players.length;
    if (N <= 1) return 0;
    return Math.min(teamSize, Math.floor(N / 2));
}

/** Full 2v2 or 3v3 only — match format matches headcount and everyone is on a team (no specs). */
function isRebalanceEligible(format) {
    if (!format || format === '1x1') return false;
    var sideSize = formatSideSize(format);
    if (sideSize < 2) return false;
    updateTeams();
    var need = 2 * sideSize;
    return players.length === need
        && teamRed.length === sideSize
        && teamBlue.length === sideSize
        && teamSpec.length === 0;
}

/** Winner-stay if someone from the winning side is still in the room (not full lobby required). */
function canUseWinnerStay(winner) {
    if (winner === Team.SPECTATORS) return false;
    updateTeams();
    var E = getTargetSideSize();
    if (E < 1) return false;
    var winSide = winner === Team.RED ? teamRed : teamBlue;
    return winSide.length > 0;
}

/** Spec queue order: late-sub priority first, then highest skip bid (earliest on ties), then longest wait in spec. */
function compareSpecQueue(a, b) {
    var bidA = skipBids.get(getPlayerAuth(a));
    var bidB = skipBids.get(getPlayerAuth(b));
    return Number(subPriorityIds.has(b.id)) - Number(subPriorityIds.has(a.id)) ||
        (bidB?.amount ?? 0) - (bidA?.amount ?? 0) ||
        (bidA?.at ?? 0) - (bidB?.at ?? 0) ||
        (lastSpecTime.get(a.id) || 0) - (lastSpecTime.get(b.id) || 0);
}

/** Lobby only: map + teams + optional kickoff. */
function arrangeRoster(winner) {
    updateTeams();
    skipPlacedAuths.clear();
    var N = players.length;
    if (N === 0) {
        room.stopGame();
        return;
    }
    var key = desiredStadiumKey();
    if (currentStadium !== key) loadStadiumByKey(key);
    if (N === 1) {
        applyingTeams = true;
        room.setPlayerTeam(players[0].id, Team.RED);
        applyingTeams = false;
        updateTeams();
        scheduleStart(2000);
        return;
    }
    var useWinnerStay = canUseWinnerStay(winner);
    if (!useWinnerStay) winner = Team.SPECTATORS;
    var E = getTargetSideSize();
    // Winners always take red slots next (Haxball / Wazarr convention); blue win = blues → red.
    var redKeep = useWinnerStay
        ? (winner === Team.RED ? teamRed : teamBlue).slice(0, E)
        : [];
    var blueKeep = [];
    var keptIds = new Set(redKeep.map((p) => p.id));
    var pool = players.filter((p) => !keptIds.has(p.id));
    var now = Date.now();
    for (var p of pool) {
        if (p.team !== Team.SPECTATORS) lastSpecTime.set(p.id, now++);
    }
    pool.sort(compareSpecQueue);
    var isCaptainPick = E >= 2 && N - 2 * E > 0 && players.length >= 2 * teamSize - 1;
    var redTarget = isCaptainPick ? 1 : E;
    var blueTarget = isCaptainPick ? 1 : E;
    var red = redKeep.slice();
    var blue = blueKeep.slice();
    for (var p of pool) {
        if (red.length >= redTarget && blue.length >= blueTarget) break;
        if (red.length < redTarget && red.length <= blue.length) red.push(p);
        else if (blue.length < blueTarget) blue.push(p);
        else red.push(p);
    }
    var playIds = new Set([...red, ...blue].map((p) => p.id));
    var spec = players.filter((p) => !playIds.has(p.id));
    markSkipPlacements([...red, ...blue].filter((p) => !keptIds.has(p.id)));
    applyingTeams = true;
    for (var rp of red) room.setPlayerTeam(rp.id, Team.RED);
    for (var bp of blue) room.setPlayerTeam(bp.id, Team.BLUE);
    for (var sp of spec) room.setPlayerTeam(sp.id, Team.SPECTATORS);
    applyingTeams = false;
    updateTeams();
    if (isCaptainPick) {
        setTimeout(() => {
            updateTeams();
            activateChooseMode();
            choosePlayer();
        }, 100);
    } else {
        if (chooseMode) deactivateChooseMode();
        scheduleStart(2000);
    }
}

/** Anti-snowball: silently rebalance both teams by Elo via snake draft. Bypasses winner-stay for one restart. */
function rebalanceTeamsByElo() {
    skipPlacedAuths.clear();
    var format = pendingRebalanceFormat;
    if (!format || !isRebalanceEligible(format)) {
        pendingRebalance = false;
        pendingRebalanceFormat = null;
        requestArrange(Team.SPECTATORS);
        return;
    }
    var E = formatSideSize(format);
    var ranked = players.map((p) => {
        var auth = getPlayerAuth(p);
        var elo = auth ? getFormatElo(loadPlayerRecord(auth, p.name), format) : ELO_DEFAULT;
        return { player: p, elo };
    });
    ranked.sort((a, b) => b.elo - a.elo);
    var picked = ranked.slice(0, 2 * E);
    var red = [];
    var blue = [];
    // Snake draft (R, B, B, R, R, B, …) keeps team-average Elo near-equal.
    for (var i = 0; i < picked.length; i++) {
        var toBlue = i % 4 === 1 || i % 4 === 2;
        if (toBlue && blue.length < E) blue.push(picked[i].player);
        else if (!toBlue && red.length < E) red.push(picked[i].player);
        else if (red.length < E) red.push(picked[i].player);
        else blue.push(picked[i].player);
    }
    var playIds = new Set([...red, ...blue].map((p) => p.id));
    var now = Date.now();
    var spec = players.filter((p) => !playIds.has(p.id));
    for (var sp of spec) lastSpecTime.set(sp.id, now++);
    applyingTeams = true;
    for (var rp of red) room.setPlayerTeam(rp.id, Team.RED);
    for (var bp of blue) room.setPlayerTeam(bp.id, Team.BLUE);
    for (var spp of spec) room.setPlayerTeam(spp.id, Team.SPECTATORS);
    applyingTeams = false;
    updateTeams();
    streak = 0;
    pendingRebalance = false;
    pendingRebalanceFormat = null;
    endGameVariable = false;
    if (chooseMode) deactivateChooseMode();
    var key = desiredStadiumKey();
    if (currentStadium !== key) loadStadiumByKey(key);
    scheduleStart(2000);
}

function requestArrange(winner) {
    updateTeams();
    if (players.length === 0) {
        room.stopGame();
        return;
    }
    if (gameState !== State.STOP) {
        room.stopGame();
        setTimeout(() => arrangeRoster(winner), 100);
    } else {
        arrangeRoster(winner);
    }
}

function cancelFillWait() {
    clearTimeout(fillTimeout);
    if (waitingForFill || reconnectPaused) {
        waitingForFill = false;
        reconnectPaused = false;
        room.pauseGame(false);
    }
}

/** During live play, may specs replace a missing player? Never in 1v1. */
function canFillFromSpecLive() {
    if (gameState === State.STOP || endGameVariable) return false;
    if (currentMatchFormat === '1x1') return false;
    var required = currentMatchFormat ? formatSideSize(currentMatchFormat) : 0;
    if (required < 2) return false;
    updateTeams();
    return teamSpec.length > 0;
}

/** Live short-handed: fill from spec if possible, else 10s pause then win for fuller side → stop → lobby map downgrade. */
function handleLiveShortHanded() {
    if (endGameVariable) return;
    updateTeams();
    var diff = teamRed.length - teamBlue.length;
    if (diff === 0) {
        if (isLiveFormatBroken()) {
            handleFormatBrokenMatch();
            return;
        }
        cancelFillWait();
        return;
    }
    if (teamSpec.length > 0 && canFillFromSpecLive()) {
        var shortTeam = diff > 0 ? Team.BLUE : Team.RED;
        var need = Math.abs(diff);
        applyingTeams = true;
        for (var i = 0; i < need && i < teamSpec.length; i++) {
            room.setPlayerTeam(teamSpec[i].id, shortTeam);
        }
        applyingTeams = false;
        // setPlayerTeam is queued in haxball.js: judge the fill after the moves apply, not on the stale lists.
        queueMicrotask(() => {
            if (endGameVariable || gameState === State.STOP) return;
            updateTeams();
            if (teamRed.length !== teamBlue.length) {
                startFillWait();
                return;
            }
            if (isLiveFormatBroken()) {
                handleFormatBrokenMatch();
                return;
            }
            room.sendAnnouncement(
                '✅ Spec joined team.',
                null,
                announcementColor,
                null,
                HaxNotification.CHAT
            );
            cancelFillWait();
        });
        return;
    }
    startFillWait();
}

/** Pause, then after 10 s the fuller side wins unless the teams evened out meanwhile. */
function startFillWait() {
    if (!waitingForFill) {
        waitingForFill = true;
        room.pauseGame(true);
        room.sendAnnouncement(
            '⏳ Team missing player. Wait 10 sec…\nOr fuller team wins.',
            null,
            warningColor,
            FONT_FORMAT.bold,
            HaxNotification.CHAT
        );
    }
    clearTimeout(fillTimeout);
    fillTimeout = setTimeout(() => {
        updateTeams();
        if (gameState === State.STOP) {
            waitingForFill = false;
            return;
        }
        if (players.length <= 1) {
            waitingForFill = false;
            return;
        }
        if (teamRed.length === teamBlue.length) {
            if (isLiveFormatBroken()) {
                handleFormatBrokenMatch();
                return;
            }
            cancelFillWait();
            return;
        }
        waitingForFill = false;
        if (isRankedForfeitEligible()) {
            rankedForfeit = true;
            if (matchLeavers.length > 0) {
                forfeitAuth = matchLeavers[0].auth;
                forfeitReason = matchLeavers[0].reason;
            }
        }
        endGame(teamRed.length > teamBlue.length ? Team.RED : Team.BLUE);
        stopTimeout = setTimeout(() => room.stopGame(), 100);
    }, 10000);
}

/** Single entry: join / leave / kick / stop → debounced reconcile. */
function reconcileRoster() {
    if (applyingTeams) return;
    updateTeams();
    var N = players.length;
    if (N === 0) {
        room.stopGame();
        var emptyStadium = findStadiumByKey(currentStadium);
        room.setScoreLimit(emptyStadium?.scoreLimit ?? scoreLimit);
        room.setTimeLimit(emptyStadium?.timeLimit ?? timeLimit);
        return;
    }

    if (gameState !== State.STOP) {
        if (chooseMode) return;
        if (endGameVariable) return;
        // Held slot: no spec fill / short-handed logic until the leaver reconnects or the hold expires.
        if (reconnectHolds.size > 0) return;
        if (N <= 1) {
            cancelFillWait();
            room.stopGame();
            return;
        }
        if (N <= 2 && (teamRed.length === 0 || teamBlue.length === 0)) {
            cancelFillWait();
            room.stopGame();
            return;
        }
        // Short-handed / broken format before 0-0 stadium downgrade — otherwise a leave at 0-0 skips fill.
        if (teamRed.length !== teamBlue.length || isLiveFormatBroken()) {
            handleLiveShortHanded();
            return;
        }
        var scores = room.getScores();
        var isZeroZero = scores != null && scores.red === 0 && scores.blue === 0;
        if ((currentStadium === stadiumKeys.solo && N >= 2) || (isZeroZero && desiredStadiumKey() !== currentStadium)) {
            cancelFillWait();
            room.stopGame();
            return;
        }
        cancelFillWait();
        return;
    }

    if (chooseMode) {
        if (chooseComplete()) {
            deactivateChooseMode();
            resumeGame();
            return;
        }
        if (needCaptainPick()) {
            choosePlayer();
            return;
        }
        // Mid-pick (join/leave/AFK edge case) — never fall through to requestArrange.
        return;
    }

    if (pendingRebalance) {
        rebalanceTeamsByElo();
        return;
    }

    var winner = endGameVariable && canUseWinnerStay(lastWinner) ? lastWinner : Team.SPECTATORS;
    if (endGameVariable) endGameVariable = false;
    requestArrange(winner);
}

var rosterQueue = createDebouncedQueue(reconcileRoster, 50);

function scheduleRosterReconcile() {
    rosterQueue.schedule();
}

function cancelPendingStart() {
    arranging = false;
    clearTimeout(startTimeout);
}

/** Both sides at format target — spec/AFK/join-to-spec only; no full arrangeRoster. */
function canKeepTeamsOnPreStartDelta() {
    updateTeams();
    var E = getTargetSideSize();
    if (E < 1) return false;
    return teamRed.length === E && teamBlue.length === E;
}

/** A team player left during the pre-kickoff countdown: keep the picked sides and patch only the gap. */
function repairPreStartRoster() {
    updateTeams();
    var E = getTargetSideSize();
    if (E < 1) {
        scheduleRosterReconcile();
        return;
    }
    var red = teamRed.slice();
    var blue = teamBlue.slice();
    // Headcount dropped a format (no spare spec): bench whoever came off spec most recently, never the captain.
    var benched = [];
    for (var side of [red, blue]) {
        while (side.length > E) {
            var benchIdx = 1;
            for (var i = 2; i < side.length; i++) {
                if ((lastSpecTime.get(side[i].id) || 0) >= (lastSpecTime.get(side[benchIdx].id) || 0)) benchIdx = i;
            }
            benched.push(side.splice(benchIdx, 1)[0]);
        }
    }
    var spec = teamSpec.slice().sort(compareSpecQueue);
    var need = (E - red.length) + (E - blue.length);
    if (need > spec.length) {
        scheduleRosterReconcile();
        return;
    }
    if (need > 0 && E >= 2 && spec.length > need) {
        // Synchronous on purpose: a tick with neither arranging nor chooseMode set lets a join trigger a full re-arrange.
        activateChooseMode();
        choosePlayer();
        return;
    }
    var fills = spec.slice(0, need);
    var redFills = fills.slice(0, E - red.length);
    var blueFills = fills.slice(redFills.length);
    markSkipPlacements(fills);
    applyingTeams = true;
    for (var bp of benched) room.setPlayerTeam(bp.id, Team.SPECTATORS);
    for (var rp of redFills) room.setPlayerTeam(rp.id, Team.RED);
    for (var blp of blueFills) room.setPlayerTeam(blp.id, Team.BLUE);
    applyingTeams = false;
    updateTeams();
    if (fills.length > 0) {
        room.sendAnnouncement(
            `✅ ${fills.map((p) => p.name).join(', ')} fills the empty slot`,
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
    }
    if (benched.length > 0) {
        room.sendAnnouncement(
            `↩ ${benched.map((p) => p.name).join(', ')} to spec — ${E}v${E} now`,
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
    }
    var key = desiredStadiumKey();
    if (currentStadium !== key) loadStadiumByKey(key);
    scheduleStart(2000);
}

function handlePlayersJoin() {
    if (arranging) {
        cancelPendingStart();
        if (chooseMode) {
            // fall through — pick refresh only
        } else if (canKeepTeamsOnPreStartDelta()) {
            scheduleStart(pendingStartMs);
            return;
        } else {
            scheduleRosterReconcile();
            return;
        }
    }
    if (chooseMode) {
        if (teamSize >= 3 && players.length == 6) {
            setTimeout(() => {
                loadStadiumByKey(stadiumKeys.full);
            }, 5);
        }
        if (chooseComplete()) {
            deactivateChooseMode();
            resumeGame();
        } else if (needCaptainPick()) {
            choosePlayer();
        } else {
            getSpecList(teamRed.length <= teamBlue.length ? teamRed[0] : teamBlue[0]);
        }
        return;
    }
    scheduleRosterReconcile();
}

function handlePlayersLeave() {
    if (arranging) {
        cancelPendingStart();
        if (chooseMode) {
            // fall through — pick logic below
        } else if (canKeepTeamsOnPreStartDelta()) {
            scheduleStart(pendingStartMs);
            return;
        } else {
            repairPreStartRoster();
            return;
        }
    }
    if (chooseMode) {
        if (teamSize >= 2 && players.length == 5) {
            setTimeout(() => {
                    loadStadiumByKey(stadiumKeys.small);
            }, 5);
        }
        if (teamRed.length == 0 || teamBlue.length == 0) {
            if (teamSpec.length > 0) {
                applyingTeams = true;
                room.setPlayerTeam(teamSpec[0].id, teamRed.length == 0 ? Team.RED : Team.BLUE);
                applyingTeams = false;
            }
            scheduleRosterReconcile();
            return;
        }
        if (Math.abs(teamRed.length - teamBlue.length) == teamSpec.length) {
            deactivateChooseMode();
            var shortTeam = teamRed.length > teamBlue.length ? Team.BLUE : Team.RED;
            applyingTeams = true;
            for (var sp of teamSpec) room.setPlayerTeam(sp.id, shortTeam);
            applyingTeams = false;
            updateTeams();
            resumeGame();
            return;
        }
        if (streak == 0 && gameState == State.STOP) {
            if (Math.abs(teamRed.length - teamBlue.length) == 2) {
                var teamIn = teamRed.length > teamBlue.length ? teamRed : teamBlue;
                room.setPlayerTeam(teamIn[teamIn.length - 1].id, Team.SPECTATORS)
            }
        }
        if (chooseComplete()) {
            deactivateChooseMode();
            resumeGame();
            return;
        }

        if (capLeft) {
            choosePlayer();
        } else {
            getSpecList(teamRed.length <= teamBlue.length ? teamRed[0] : teamBlue[0]);
        }
    }
    scheduleRosterReconcile();
}

function handlePlayersTeamChange(byPlayer) {
    if (applyingTeams) return;
    if (chooseMode && byPlayer == null) {
        if (Math.abs(teamRed.length - teamBlue.length) == teamSpec.length) {
            deactivateChooseMode();
            var shortTeam = teamRed.length > teamBlue.length ? Team.BLUE : Team.RED;
            applyingTeams = true;
            for (var sp of teamSpec) room.setPlayerTeam(sp.id, shortTeam);
            applyingTeams = false;
            updateTeams();
            resumeGame();
            return;
        } else if (teamsFull()) {
            deactivateChooseMode();
            resumeGame();
        } else {
            choosePlayer();
        }
    }
}

function handlePlayersStop(byPlayer) {
    scheduleRosterReconcile();
}

/* STATS FUNCTIONS */

/* GK FUNCTIONS */

function handleGKTeam(team) {
    if (team == Team.SPECTATORS) {
        return null;
    }
    let teamArray = team == Team.RED ? teamRed : teamBlue;
    let playerGK = teamArray.reduce((prev, current) => {
        if (current.position == null) return prev;
        if (prev == null || prev.position == null) return current;
        if (team == Team.RED) {
            return prev.position.x < current.position.x ? prev : current;
        }
        return prev.position.x > current.position.x ? prev : current;
    }, null);
    if (playerGK == null) return null;
    let playerCompGK = getPlayerComp(playerGK);
    return playerCompGK;
}

function handleGK() {
    let redGK = handleGKTeam(Team.RED);
    if (redGK != null) {
        redGK.GKTicks++;
    }
    let blueGK = handleGKTeam(Team.BLUE);
    if (blueGK != null) {
        blueGK.GKTicks++;
    }
}

function getGK(team) {
    if (team == Team.SPECTATORS) {
        return null;
    }
    let teamArray = team == Team.RED ? game.playerComp[0] : game.playerComp[1];
    let playerGK = teamArray.reduce((prev, current) => {
        return (prev?.GKTicks > current.GKTicks) ? prev : current
    }, null);
    return playerGK;
}

function getCS(scores) {
    let playersNameCS = [];
    let redGK = getGK(Team.RED);
    let blueGK = getGK(Team.BLUE);
    if (redGK != null && scores.blue == 0) {
        playersNameCS.push(redGK.player.name);
    }
    if (blueGK != null && scores.red == 0) {
        playersNameCS.push(blueGK.player.name);
    }
    return playersNameCS;
}

function getCSString(scores) {
    let playersCS = getCS(scores);
    if (playersCS.length == 0) {
        return "🥅 No clean sheet";
    } else if (playersCS.length == 1) {
        return `🥅 ${playersCS[0]} — clean sheet (0 goals against)`;
    } else {
        return `🥅 ${playersCS[0]} & ${playersCS[1]} — clean sheet`;
    }
}

/* GLOBAL STATS FUNCTIONS */

/**
 * haxball.js player objects carry a position copy, so teamRed/teamBlue go stale between roster updates.
 * Refresh positions in place each tick (no full updateTeams rebuild); a player already gone keeps his last spot.
 */
function refreshFieldPositions() {
    var list = room.getPlayerList();
    for (var team of [teamRed, teamBlue]) {
        for (var p of team) {
            for (var q of list) {
                if (q.id === p.id) {
                    p.position = q.position;
                    break;
                }
            }
        }
    }
}

function getLastTouchOfTheBall() {
    const ballPosition = tickBallPosition;
    let playerTouch = null;
    let minDistSq = triggerDistanceSq;
    for (let team of [teamRed, teamBlue]) {
        for (let player of team) {
            if (player.position == null) continue;
            var distanceToBallSq = pointDistanceSq(player.position, ballPosition);
            if (distanceToBallSq < triggerDistanceSq) {
                if (distanceToBallSq < minDistSq) {
                    minDistSq = distanceToBallSq;
                    playerTouch = player;
                }
            }
        }
    }
    if (playerTouch != null) {
        if (lastTouches[0] == null || lastTouches[0].player.id != playerTouch.id) {
            pushBallTouch(playerTouch, game.scores.time, ballPosition);
        }
        lastTeamTouched = playerTouch.team;
    }
}

function getBallSpeed() {
    var ballProp = room.getDiscProperties(0);
    return Math.sqrt(ballProp.xspeed ** 2 + ballProp.yspeed ** 2) * speedCoefficient;
}

function getGameStats() {
    if (playSituation == Situation.PLAY && gameState == State.PLAY) {
        lastTeamTouched == Team.RED ? possession[0]++ : possession[1]++;
        var ballPosition = tickBallPosition;
        ballPosition.x < 0 ? actionZoneHalf[0]++ : actionZoneHalf[1]++;
        handleGK();
    }
}

/* GOAL ATTRIBUTION FUNCTIONS */

function getGoalAttribution(team) {
    var goalAttribution = Array(2).fill(null);
    if (lastTouches[0] != null) {
        if (lastTouches[0].player.team == team) {
            // Direct goal scored by player
            if (lastTouches[1] != null && lastTouches[1].player.team == team) {
                goalAttribution = [lastTouches[0].player, lastTouches[1].player];
            } else {
                goalAttribution = [lastTouches[0].player, null];
            }
        } else {
            // Own goal
            goalAttribution = [lastTouches[0].player, null];
        }
    }
    return goalAttribution;
}

function getGoalString(team) {
    var goalString;
    var scores = game.scores;
    var goalAttribution = getGoalAttribution(team);
    if (goalAttribution[0] != null) {
        if (goalAttribution[0].team == team) {
            if (goalAttribution[1] != null && goalAttribution[1].team == team) {
                goalString = `⚽ ${getTimeGame(scores.time)} Goal: ${goalAttribution[0].name} · Assist: ${goalAttribution[1].name} · ${ballSpeed.toFixed(2)} km/h`;
                game.goals.push(
                    new Goal(
                        scores.time,
                        team,
                        goalAttribution[0],
                        goalAttribution[1]
                    )
                );
            } else {
                goalString = `⚽ ${getTimeGame(scores.time)} Goal: ${goalAttribution[0].name} · ${ballSpeed.toFixed(2)} km/h`;
                game.goals.push(
                    new Goal(scores.time, team, goalAttribution[0], null)
                );
            }
        } else {
            goalString = `😂 ${getTimeGame(scores.time)} Own goal: ${goalAttribution[0].name} · ${ballSpeed.toFixed(2)} km/h`;
            game.goals.push(
                new Goal(scores.time, team, goalAttribution[0], null)
            );
        }
    } else {
        goalString = `⚽ ${getTimeGame(scores.time)} Goal for ${team == Team.RED ? 'red' : 'blue'} · ${ballSpeed.toFixed(2)} km/h`;
        game.goals.push(
            new Goal(scores.time, team, null, null)
        );
    }

    return goalString;
}

/* ROOM STATS FUNCTIONS */

function emptyFormatStats() {
    return {
        games: 0,
        wins: 0,
        winrate: '0.0%',
        playtime: 0,
        goals: 0,
        assists: 0,
        CS: 0,
        ownGoals: 0,
        mvps: 0,
        elo: ELO_DEFAULT,
    };
}

function newPlayerRecord(playerName) {
    var formats = {};
    for (let f of MATCH_FORMATS) {
        formats[f] = emptyFormatStats();
    }
    return { playerName: playerName, formats: formats, ladderVersion: LADDER_VERSION, coins: 0 };
}

function legacyDivisionToNewIndex(divLabel) {
    if (divLabel === 'I') return 2;
    if (divLabel === 'II') return 1;
    return 0;
}

function eloFromCompactDivIndex(divIndex, progress) {
    var start = ELO_LADDER_BASE + divIndex * ELO_DIVISION_SPAN;
    var p = Math.max(0, Math.min(1, progress));
    return Math.round(start + p * Math.max(0, ELO_DIVISION_SPAN - 1));
}

/** Map v1 ladder Elo → v2 while keeping the same tier/division label where possible. */
function migrateLegacyElo(oldElo) {
    var clamped = Math.max(0, Math.floor(oldElo));
    var legacyApexBase = LEGACY_LADDER.divisionCount * LEGACY_LADDER.span;

    if (clamped >= legacyApexBase + 2 * LEGACY_LADDER.apexSpan) {
        return LOL_GRANDMASTER_BASE;
    }
    if (clamped >= legacyApexBase + LEGACY_LADDER.apexSpan) {
        return LOL_GRANDMASTER_BASE;
    }
    if (clamped >= legacyApexBase) {
        return LOL_APEX_BASE;
    }

    var oldDivIndex = Math.min(
        LEGACY_LADDER.divisionCount - 1,
        Math.floor(clamped / LEGACY_LADDER.span)
    );
    var oldTierIndex = Math.floor(oldDivIndex / LEGACY_LADDER.divisions.length);
    var oldDivLabel = LEGACY_LADDER.divisions[oldDivIndex % LEGACY_LADDER.divisions.length];
    var oldDivStart = oldDivIndex * LEGACY_LADDER.span;
    var progress = (clamped - oldDivStart) / LEGACY_LADDER.span;

    var newTierIndex = LEGACY_LADDER.tierToNew[oldTierIndex];
    var newDivIndex = newTierIndex * LOL_DIVISIONS.length + legacyDivisionToNewIndex(oldDivLabel);

    return Math.min(LOL_APEX_BASE - 1, eloFromCompactDivIndex(newDivIndex, progress));
}

function migratePlayerRecordLadder(record) {
    if ((record.ladderVersion ?? 1) >= LADDER_VERSION) return false;
    for (let f of MATCH_FORMATS) {
        var fs = record.formats[f];
        if (fs && fs.games > 0) {
            fs.elo = migrateLegacyElo(fs.elo);
        }
    }
    record.ladderVersion = LADDER_VERSION;
    return true;
}

function migrateAllPlayerLadderRecords() {
    var migrated = 0;
    for (var [key, raw] of localStorage.entries()) {
        if (key.length !== 43) continue;
        if (!raw) continue;
        try {
            var parsed = JSON.parse(raw);
            if (!parsed.formats) continue;
            if (migratePlayerRecordLadder(parsed)) {
                savePlayerRecord(key, parsed);
                migrated++;
            }
        } catch (e) {
            /* skip corrupt rows */
        }
    }
    if (migrated > 0) {
        console.log(`Ladder v${LADDER_VERSION}: migrated ${migrated} player record(s)`);
    }
}

function loadPlayerRecord(auth, playerName) {
    return loadPlayerRecordFromRaw(auth, localStorage.getItem(auth), playerName);
}

function loadPlayerRecordFromRaw(auth, raw, playerName) {
    if (!raw) return newPlayerRecord(playerName);
    try {
        var parsed = JSON.parse(raw);
        if (parsed.formats) {
            for (let f of MATCH_FORMATS) {
                if (!parsed.formats[f]) parsed.formats[f] = emptyFormatStats();
                if (parsed.formats[f].elo === undefined) parsed.formats[f].elo = ELO_DEFAULT;
            }
            if (!parsed.playerName) parsed.playerName = playerName;
            if (migratePlayerRecordLadder(parsed)) {
                savePlayerRecord(auth, parsed);
            }
            return parsed;
        }
        var record = newPlayerRecord(parsed.playerName || playerName);
        if (parsed.games > 0) {
            var legacy = emptyFormatStats();
            for (let k of Object.keys(legacy)) {
                if (parsed[k] !== undefined) legacy[k] = parsed[k];
            }
            record.formats['3x3'] = legacy;
        }
        return record;
    } catch (e) {
        return newPlayerRecord(playerName);
    }
}

function savePlayerRecord(auth, record) {
    localStorage.setItem(auth, JSON.stringify(record));
    if (auth.length === 43) indexPlayerRecord(auth, record);
    statsVersion++;
}

function hasPlayedAnyFormat(record) {
    return MATCH_FORMATS.some((f) => record.formats[f].games > 0);
}

function totalWins(record) {
    return MATCH_FORMATS.reduce((sum, f) => sum + (record.formats[f]?.wins ?? 0), 0);
}

/* COINS */

function getCoins(record) {
    return record.coins ?? 0;
}

/** Coins held by an open bet or skip bid — not spendable elsewhere until released. */
function reservedCoins(auth) {
    return (skipBids.get(auth)?.amount ?? 0) + (matchBets.get(auth)?.stake ?? 0);
}

function availableCoins(auth) {
    return getCoins(loadPlayerRecord(auth, '')) - reservedCoins(auth);
}

function onlinePlayerByAuth(auth) {
    return playersAll.find((p) => getPlayerAuth(p) === auth) ?? null;
}

function sendPrivateToAuth(auth, message, color) {
    var player = onlinePlayerByAuth(auth);
    if (player == null) return;
    room.sendAnnouncement(message, player.id, color, null, HaxNotification.CHAT);
}

function normalizeFormatArg(arg) {
    if (!arg) return null;
    var a = arg.toLowerCase().replace('v', 'x');
    if (MATCH_FORMATS.includes(a)) return a;
    return null;
}

function formatKeyFromPlayerCounts(redCount, blueCount) {
    var n = Math.min(redCount, blueCount);
    if (redCount !== blueCount || n < 1 || n > 3) return null;
    return `${n}x${n}`;
}

function formatKeyFromTeamSizes() {
    return formatKeyFromPlayerCounts(teamRed.length, teamBlue.length);
}

/** Next/target format from lobby headcount — not the live game size. */
function getLobbyMatchFormat() {
    var e = getTargetSideSize();
    if (e <= 1) return '1x1';
    if (e === 2) return '2x2';
    if (e >= 3) return '3x3';
    return null;
}

/** Format for rank chat/stats default: on-field players use live game, specs use lobby target. */
function getPlayerMatchFormat(player) {
    if (
        gameState !== State.STOP &&
        currentMatchFormat &&
        player &&
        (player.team === Team.RED || player.team === Team.BLUE)
    ) {
        return currentMatchFormat;
    }
    return getLobbyMatchFormat() || currentMatchFormat || '2x2';
}

function getFormatElo(record, format) {
    return record.formats[format]?.elo ?? ELO_DEFAULT;
}

function buildLolRank(tier, division, elo, tierIndex) {
    var tierName = division ? `${tier.name} ${division}` : tier.name;
    return {
        unranked: false,
        label: `${tier.emoji} ${tierName}`,
        short: tierName,
        emoji: tier.emoji,
        tierName,
        division,
        color: tier.color,
        tierIndex,
    };
}

function ladderDivIndex(elo) {
    return Math.max(
        0,
        Math.min(
            LOL_DIVISION_COUNT - 1,
            Math.floor((Math.max(0, elo) - ELO_LADDER_BASE) / ELO_DIVISION_SPAN)
        )
    );
}

/** GM+ candidate pools per format, kept in memory so post-match updates never rescan the DB. */
var challengerCandidatesByFormat = Object.fromEntries(MATCH_FORMATS.map((f) => [f, new Map()]));

// Leaderboards read this in-memory copy of every record: a full DB scan + JSON.parse per command freezes the room (~100 ms at 50k players).
var statsIndex = new Map(); // auth -> { playerName, formats } (same shape as a record)
var statsVersion = 0; // bumped on every save; boardCache entries from an older version are stale
var boardCache = new Map(); // board key -> { version, rows }

function indexPlayerRecord(auth, record) {
    var formats = {};
    for (let f of MATCH_FORMATS) formats[f] = { ...record.formats[f] };
    statsIndex.set(auth, { playerName: record.playerName, formats });
}

function challengerCandidateEntry(format, record) {
    var fs = record?.formats?.[format];
    if (!fs || fs.games < ELO_PLACEMENT_GAMES) return null;
    var elo = fs.elo ?? ELO_DEFAULT;
    if (elo < LOL_GRANDMASTER_BASE) return null;
    return elo;
}

function recomputeChallengerSet(format) {
    var candidates = [...challengerCandidatesByFormat[format]].map(([auth, elo]) => ({ auth, elo }));
    candidates.sort((a, b) => b.elo - a.elo || a.auth.localeCompare(b.auth));
    var next = new Set();
    for (let j = 0; j < Math.min(CHALLENGER_SLOTS_PER_FORMAT, candidates.length); j++) {
        next.add(candidates[j].auth);
    }
    challengerAuthsByFormat[format] = next;
}

/** Startup only: single full pass over all records that fills statsIndex and the challenger pools. */
function rebuildStatsIndex() {
    for (let f of MATCH_FORMATS) challengerCandidatesByFormat[f] = new Map();
    for (var [auth, raw] of localStorage.entries()) {
        if (auth.length !== 43) continue;
        var record = loadPlayerRecordFromRaw(auth, raw, '');
        indexPlayerRecord(auth, record);
        for (let f of MATCH_FORMATS) {
            var elo = challengerCandidateEntry(f, record);
            if (elo != null) challengerCandidatesByFormat[f].set(auth, elo);
        }
    }
    for (let f of MATCH_FORMATS) recomputeChallengerSet(f);
}

/** Post-match: only touched records can change the top-3 — no DB scan. */
function updateChallengerSetsForRecords(format, recordByAuth) {
    var pool = challengerCandidatesByFormat[format];
    for (let entry of recordByAuth.values()) {
        var elo = challengerCandidateEntry(format, entry.record);
        if (elo != null) pool.set(entry.auth, elo);
        else pool.delete(entry.auth);
    }
    recomputeChallengerSet(format);
}

function isChallengerAuth(format, auth) {
    return Boolean(format && auth && challengerAuthsByFormat[format]?.has(auth));
}

function getEloRank(elo, options = {}) {
    var format = options.format ?? null;
    var auth = options.auth ?? null;
    var clamped = Math.max(0, Math.floor(elo));
    if (format && auth && clamped >= LOL_GRANDMASTER_BASE && isChallengerAuth(format, auth)) {
        return buildLolRank(LOL_APEX[2], null, clamped, 0);
    }
    if (clamped >= LOL_GRANDMASTER_BASE) {
        return buildLolRank(LOL_APEX[1], null, clamped, 1);
    }
    if (clamped >= LOL_APEX_BASE) {
        return buildLolRank(LOL_APEX[0], null, clamped, 2);
    }
    var divIndex = ladderDivIndex(clamped);
    var tier = LOL_TIERS[Math.floor(divIndex / LOL_DIVISIONS.length)];
    var division = LOL_DIVISIONS[divIndex % LOL_DIVISIONS.length];
    return buildLolRank(tier, division, clamped, LOL_DIVISION_COUNT - 1 - divIndex + LOL_APEX.length);
}

function formatRankPrefix(rank, elo) {
    if (rank.unranked) return `[${rank.emoji} Unranked • ${ELO_DEFAULT}]`;
    return `[${rank.emoji} ${rank.tierName} • ${elo}]`;
}

function formatRankDisplay(rank, elo) {
    if (rank.unranked) return `${rank.emoji} Unranked · starts at ${ELO_DEFAULT} Elo`;
    return `${rank.emoji} ${rank.tierName} · ${elo} Elo`;
}

function formatEloDelta(delta) {
    if (delta > 0) return `+${delta}`;
    if (delta < 0) return `${delta}`;
    return '±0';
}

function getNextRankProgress(elo, options = {}) {
    var format = options.format ?? null;
    var auth = options.auth ?? null;
    var clamped = Math.max(0, Math.floor(elo));
    if (isChallengerAuth(format, auth)) return null;
    if (clamped >= LOL_GRANDMASTER_BASE) {
        return { challengerOnly: true };
    }
    var nextBoundary;
    if (clamped >= LOL_APEX_BASE) {
        nextBoundary = LOL_GRANDMASTER_BASE;
    } else {
        var divIndex = ladderDivIndex(clamped);
        nextBoundary =
            divIndex >= LOL_DIVISION_COUNT - 1
                ? LOL_APEX_BASE
                : ELO_LADDER_BASE + (divIndex + 1) * ELO_DIVISION_SPAN;
    }
    var needed = nextBoundary - clamped;
    if (needed <= 0) return null;
    return { needed, next: getEloRank(nextBoundary, options) };
}

function formatProgressHint(elo, options = {}) {
    var progress = getNextRankProgress(elo, options);
    if (!progress) return '🏆 Top rank — keep winning';
    if (progress.challengerOnly) {
        return `👑 Top ${CHALLENGER_SLOTS_PER_FORMAT} on ${options.format || 'format'} board for Challenger`;
    }
    return `⬆ ${progress.needed} Elo to ${progress.next.emoji} ${progress.next.tierName}`;
}

function formatPlayerElo(record, format, auth = null) {
    var fs = record.formats[format];
    if (!fs || fs.games < 1) return formatRankDisplay(ELO_UNRANKED, ELO_DEFAULT);
    var elo = getFormatElo(record, format);
    return formatRankDisplay(getEloRank(elo, { format, auth }), elo);
}

function getEloRankTierIndex(elo, options = {}) {
    return getEloRank(elo, options).tierIndex;
}

function getPlayerRankForFormat(player, format, preloadedRecord = null) {
    var auth = authArray[player.id]?.[0];
    if (!auth) return ELO_UNRANKED;
    var record = preloadedRecord ?? loadPlayerRecord(auth, player.name);
    var fs = record.formats[format];
    if (!fs || fs.games < 1) return ELO_UNRANKED;
    return getEloRank(getFormatElo(record, format), { format, auth });
}

function getPlayerRankForLobby(player, preloadedRecord = null) {
    return getPlayerRankForFormat(player, getPlayerMatchFormat(player), preloadedRecord);
}

function getRankChatPrefix(player, preloadedRecord = null) {
    var format = getPlayerMatchFormat(player);
    var auth = authArray[player.id]?.[0];
    if (!auth) return formatRankPrefix(ELO_UNRANKED, ELO_DEFAULT);
    var record = preloadedRecord ?? loadPlayerRecord(auth, player.name);
    var fs = record.formats[format];
    if (!fs || fs.games < 1) return formatRankPrefix(ELO_UNRANKED, ELO_DEFAULT);
    var elo = getFormatElo(record, format);
    return formatRankPrefix(getEloRank(elo, { format, auth }), elo);
}

function getRankChatName(player, preloadedRecord = null) {
    return `${getRankChatPrefix(player, preloadedRecord)} ${player.name}`;
}

function getPublicChatColor(player, preloadedRecord = null) {
    return getPlayerRankForLobby(player, preloadedRecord).color ?? defaultColor;
}

function loadPlayerRecordFor(player) {
    var auth = authArray[player.id]?.[0];
    return auth ? loadPlayerRecord(auth, player.name) : null;
}

function broadcastPublicChat(player, message) {
    var record = loadPlayerRecordFor(player);
    var formattedMessage = `${getRankChatName(player, record)}: ${message}`;
    var color = getPublicChatColor(player, record);
    for (var recipient of playersAll) {
        if (recipientIgnoresSender(recipient, player)) continue;
        room.sendAnnouncement(
            formattedMessage,
            recipient.id,
            color,
            null,
            HaxNotification.CHAT
        );
    }
}

function announcePlayerJoin(player, preloadedRecord = null) {
    var auth = authArray[player.id][0];
    var format = getPlayerMatchFormat(player);
    var record = preloadedRecord ?? loadPlayerRecord(auth, player.name);
    room.sendAnnouncement(
        `➡️ ${getRankChatName(player, record)} joined (${format})`,
        null,
        welcomeColor,
        null,
        HaxNotification.CHAT
    );
}

/** hax-standard-elo win-probability helper (individual vs enemy team average). */
function haxStandardEloP1(elo, enemyTeamElo) {
    return 1 / (1 + Math.pow(10, (elo - enemyTeamElo) / 400));
}

function isRankedGameComplete() {
    if (!endGameVariable) return false;
    const scores = game.scores;
    // Forfeit eligibility was validated when the flag was set; game state is torn down by now.
    if (rankedForfeit) return true;
    return (
        (scores.timeLimit != 0 && scores.time >= (5 / 6) * scores.timeLimit) ||
        (scores.scoreLimit != 0 &&
            (scores.red == scores.scoreLimit || scores.blue == scores.scoreLimit)) ||
        (scores.timeLimit == 0 && scores.scoreLimit == 0 && scores.time > 0)
    );
}

function averageTeamEloFromRecords(players, format, recordByAuth) {
    var sum = 0;
    var count = 0;
    for (let player of players) {
        var auth = getPlayerAuth(player);
        if (!auth || !recordByAuth.has(auth)) continue;
        sum += getFormatElo(recordByAuth.get(auth).record, format);
        count++;
    }
    return count > 0 ? sum / count : ELO_DEFAULT;
}

function computeKickoffOdds(format) {
    var recordByAuth = new Map();
    for (let player of [...teamRed, ...teamBlue]) {
        var auth = getPlayerAuth(player);
        if (auth) recordByAuth.set(auth, { record: loadPlayerRecord(auth, player.name) });
    }
    var redElo = averageTeamEloFromRecords(teamRed, format, recordByAuth);
    var blueElo = averageTeamEloFromRecords(teamBlue, format, recordByAuth);
    // haxStandardEloP1(a, b) is the expected score of the side rated b.
    var pRed = haxStandardEloP1(blueElo, redElo);
    return { red: pRed, blue: 1 - pRed };
}

function betMultiplier(p) {
    return 1 / Math.min(BET_ODDS_MAX, Math.max(BET_ODDS_MIN, p));
}

function formatOddsLine(odds) {
    var redPct = Math.round(odds.red * 100);
    return `🔴 ${redPct}% ×${betMultiplier(odds.red).toFixed(2)}` +
        ` · 🔵 ${100 - redPct}% ×${betMultiplier(odds.blue).toFixed(2)}`;
}

function eloTrustFactorFromRecords(players, format, recordByAuth) {
    if (players.length < 1) return 1;
    var sum = 0;
    for (let player of players) {
        var auth = getPlayerAuth(player);
        if (!auth || !recordByAuth.has(auth)) continue;
        var games = recordByAuth.get(auth).record.formats[format].games;
        sum += Math.min(1, games / ELO_PLACEMENT_GAMES);
    }
    return sum / players.length;
}

function captureCleanSheetAuths(scores) {
    var auths = [];
    if (scores == null) return auths;
    var redGK = getGK(Team.RED);
    var blueGK = getGK(Team.BLUE);
    if (redGK != null && scores.blue === 0) auths.push(redGK.auth);
    if (blueGK != null && scores.red === 0) auths.push(blueGK.auth);
    return auths;
}

function emptyPlayerMatchStats() {
    return { goals: 0, assists: 0, ownGoals: 0, playtime: 0 };
}

/** Per-auth match totals frozen at whistle (goals/assists/playtime defer-safe). */
function capturePlayerStatsMap(matchTime) {
    var map = {};
    if (!game?.playerComp) return map;
    function capture(pComp) {
        if (pComp == null || !pComp.auth) return;
        map[pComp.auth] = {
            goals: getGoalsPlayer(pComp),
            assists: getAssistsPlayer(pComp),
            ownGoals: getOwnGoalsPlayer(pComp),
            playtime: getGametimePlayer(pComp, matchTime),
        };
    }
    for (let pComp of game.playerComp[0]) capture(pComp);
    for (let pComp of game.playerComp[1]) capture(pComp);
    return map;
}

function captureRankedStatsSnapshot() {
    if (!isRankedGameComplete()) return null;
    var redPlayers = getStatsRoster(Team.RED, teamRedStats);
    var bluePlayers = getStatsRoster(Team.BLUE, teamBlueStats);
    if (redPlayers.length < 1 && bluePlayers.length < 1) return null;
    var matchFormat = currentMatchFormat ||
        formatKeyFromPlayerCounts(redPlayers.length, bluePlayers.length);
    if (!matchFormat) return null;
    var scores = game.scores;
    var matchTime = scores?.time ?? 0;
    var subShareByAuth = {};
    for (let auth of matchSubAuths) subShareByAuth[auth] = getSubPlayShare(auth, matchTime);
    var redConnByAuth = captureConnByAuth(redPlayers);
    var blueConnByAuth = captureConnByAuth(bluePlayers);
    return {
        redPlayers,
        bluePlayers,
        matchFormat,
        rankedForfeit,
        forfeitAuth,
        forfeitReason,
        lastWinner,
        formatBrokenMatch,
        matchLeavers: matchLeavers.map((l) => ({ ...l })),
        cleanSheetAuths: captureCleanSheetAuths(scores),
        playerStatsByAuth: capturePlayerStatsMap(matchTime),
        subShareByAuth,
        redConnByAuth,
        blueConnByAuth,
        crossTeamSameConn: hasCrossTeamSameConnFromSnapshot(redConnByAuth, blueConnByAuth),
    };
}

function scheduleRankedStats() {
    var snapshot = captureRankedStatsSnapshot();
    if (!snapshot) return;
    setTimeout(() => applyRankedStats(snapshot), 0);
}

/**
 * One load + one save per player. Deferred off the game tick so match I/O does not hitch ping.
 * Anti-alt Elo: provisional K×2, trust dampening, forfeit scaling, floor 0.
 */
function applyRankedStats(snapshot) {
    var redPlayers = snapshot.redPlayers;
    var bluePlayers = snapshot.bluePlayers;
    var matchFormat = snapshot.matchFormat;
    var recordByAuth = new Map();

    function getEntry(player) {
        var auth = getPlayerAuth(player);
        if (!auth) return null;
        if (!recordByAuth.has(auth)) {
            var record = loadPlayerRecord(auth, player.name);
            recordByAuth.set(auth, {
                auth,
                record,
                placedNow: record.formats[matchFormat].games === 0,
            });
        }
        return recordByAuth.get(auth);
    }

    function saveAllRecords() {
        for (let entry of recordByAuth.values()) {
            savePlayerRecord(entry.auth, entry.record);
        }
    }

    var leaverByAuth = new Map(snapshot.matchLeavers.map((l) => [l.auth, l]));
    var subShareByAuth = snapshot.subShareByAuth;

    /** A leaver never gets the win, even if their team holds on after a sub fills in. */
    function wonMatch(auth, team) {
        return snapshot.lastWinner === team && !leaverByAuth.has(auth);
    }

    /** Late sub whose team didn't win: no Elo, game not counted — stats still credited via creditOrphanMatchStats. */
    function isShieldedSub(player, team) {
        var auth = getPlayerAuth(player);
        return auth != null && auth in subShareByAuth && !leaverByAuth.has(auth) && !wonMatch(auth, team);
    }

    var countedRed = redPlayers.filter((p) => !isShieldedSub(p, Team.RED));
    var countedBlue = bluePlayers.filter((p) => !isShieldedSub(p, Team.BLUE));
    var shieldedSubNames = [
        ...redPlayers.filter((p) => !countedRed.includes(p)),
        ...bluePlayers.filter((p) => !countedBlue.includes(p)),
    ].map((p) => p.name);

    for (let player of countedRed) {
        var entry = getEntry(player);
        if (!entry) continue;
        entry.record.playerName = entry.record.playerName || player.name;
        var playerStats = snapshot.playerStatsByAuth[entry.auth] || emptyPlayerMatchStats();
        applyGameToFormatStats(entry.record.formats[matchFormat], wonMatch(entry.auth, Team.RED), entry.auth, playerStats, snapshot);
    }
    for (let player of countedBlue) {
        var entry = getEntry(player);
        if (!entry) continue;
        entry.record.playerName = entry.record.playerName || player.name;
        var playerStats = snapshot.playerStatsByAuth[entry.auth] || emptyPlayerMatchStats();
        applyGameToFormatStats(entry.record.formats[matchFormat], wonMatch(entry.auth, Team.BLUE), entry.auth, playerStats, snapshot);
    }

    creditOrphanMatchStats(snapshot, matchFormat, countedRed, countedBlue, recordByAuth);

    if (!debugMode && snapshot.crossTeamSameConn) {
        saveAllRecords();
        room.sendAnnouncement(
            '⚠ Unranked match — same network on both teams. Elo unchanged.',
            null,
            warningColor,
            FONT_FORMAT.bold,
            HaxNotification.CHAT
        );
        return;
    }

    var eloChanges = [];
    if (snapshot.formatBrokenMatch && snapshot.matchLeavers.length > 0) {
        var redElo = averageTeamEloFromRecords(redPlayers, matchFormat, recordByAuth);
        var blueElo = averageTeamEloFromRecords(bluePlayers, matchFormat, recordByAuth);
        for (let leaver of snapshot.matchLeavers) {
            // Kickoff-roster leavers already got games++ above — reuse that entry instead of skipping their penalty.
            var existing = recordByAuth.get(leaver.auth);
            var record = existing ? existing.record : loadPlayerRecord(leaver.auth, leaver.name);
            record.playerName = record.playerName || leaver.name;
            var fs = record.formats[matchFormat];
            var placedNow = existing ? existing.placedNow : fs.games === 0;
            if (!existing) {
                fs.games++;
                fs.winrate = ((100 * fs.wins) / (fs.games || 1)).toFixed(1) + `%`;
            }
            var elo = getFormatElo(record, matchFormat);
            var rankOpts = { format: matchFormat, auth: leaver.auth };
            var oldRank = getEloRank(elo, rankOpts);
            var oldTier = getEloRankTierIndex(elo, rankOpts);
            var enemyElo = leaver.team === Team.RED ? blueElo : redElo;
            var provisional = fs.games <= ELO_PLACEMENT_GAMES;
            var k = provisional ? ELO_K * 2 : ELO_K;
            var p1 = haxStandardEloP1(elo, enemyElo);
            var delta = Math.round(-k * (1 - p1) * ELO_FORFEIT_LEAVER_MULT);
            var newElo = Math.max(0, elo + delta);
            delta = newElo - elo;
            fs.elo = newElo;
            recordByAuth.set(leaver.auth, { auth: leaver.auth, record, placedNow });
            eloChanges.push({
                auth: leaver.auth,
                name: leaver.name,
                delta,
                oldRank,
                newElo,
                oldTier,
                placedNow,
                rageQuit: true,
                forfeitReason: leaver.reason,
            });
        }
        saveAllRecords();
        finalizeRankedEloChanges(eloChanges, matchFormat, recordByAuth);
        announceRankedResults(eloChanges, matchFormat, snapshot.forfeitReason, { survivorsUnchanged: true });
        return;
    }

    var mvp = null;
    if (snapshot.lastWinner !== Team.SPECTATORS) {
        var winnerIsRed = snapshot.lastWinner === Team.RED;
        var winners = winnerIsRed ? countedRed : countedBlue;
        var losers = winnerIsRed ? countedBlue : countedRed;
        if (winners.length > 0 && losers.length > 0) {
            var winnerTeamElo = averageTeamEloFromRecords(winners, matchFormat, recordByAuth);
            var loserTeamElo = averageTeamEloFromRecords(losers, matchFormat, recordByAuth);
            var winnerTrust = eloTrustFactorFromRecords(winners, matchFormat, recordByAuth);
            var loserTrust = eloTrustFactorFromRecords(losers, matchFormat, recordByAuth);

            function applyEloChange(player, won, enemyTeamElo, enemyTrust) {
                var entry = getEntry(player);
                if (!entry) return;
                var record = entry.record;
                var fs = record.formats[matchFormat];
                var elo = getFormatElo(record, matchFormat);
                var rankOpts = { format: matchFormat, auth: entry.auth };
                var oldRank = getEloRank(elo, rankOpts);
                var oldTier = getEloRankTierIndex(elo, rankOpts);
                var provisional = fs.games <= ELO_PLACEMENT_GAMES;
                var k = provisional ? ELO_K * 2 : ELO_K;
                var scale = provisional ? 1 : Math.max(ELO_TRUST_FLOOR, enemyTrust);
                var leaver = leaverByAuth.get(entry.auth);
                var rageQuit = leaver != null ||
                    (!won && snapshot.forfeitAuth != null && entry.auth === snapshot.forfeitAuth);
                // Leavers eat the forfeit loss even when a spec filled their slot (no rankedForfeit then).
                if (rageQuit) scale *= ELO_FORFEIT_LEAVER_MULT;
                else if (snapshot.rankedForfeit) scale *= ELO_FORFEIT_WINNER_MULT;
                var subShare = won ? subShareByAuth[entry.auth] : undefined;
                if (subShare != null) scale *= subShare;
                var p1 = haxStandardEloP1(elo, enemyTeamElo);
                var raw = won ? k * p1 : -k * (1 - p1);
                var delta = Math.round(raw * scale);
                var newElo = Math.max(0, elo + delta);
                delta = newElo - elo;
                fs.elo = newElo;
                eloChanges.push({
                    auth: entry.auth,
                    name: player.name,
                    delta,
                    oldRank,
                    newElo,
                    oldTier,
                    placedNow: entry.placedNow,
                    rageQuit,
                    forfeitReason: leaver?.reason,
                    subShare,
                });
            }

            for (let player of losers) applyEloChange(player, false, winnerTeamElo, winnerTrust);
            // A leaver on the winning side still takes a loss, rated against the losing team.
            for (let player of winners) {
                applyEloChange(player, !leaverByAuth.has(getPlayerAuth(player)), loserTeamElo, loserTrust);
            }
        }
        mvp = pickMatchMvp(snapshot, winners.filter((p) => !leaverByAuth.has(getPlayerAuth(p))));
    }

    var coinNotices = [];
    function awardMatchCoins(player, team) {
        var entry = getEntry(player);
        if (!entry || leaverByAuth.has(entry.auth)) return;
        var isMvp = mvp != null && mvp.auth === entry.auth;
        var earned = COINS_PER_GAME + (wonMatch(entry.auth, team) ? COINS_PER_WIN : 0) + (isMvp ? COINS_PER_MVP : 0);
        entry.record.coins = getCoins(entry.record) + earned;
        if (isMvp) {
            var fs = entry.record.formats[matchFormat];
            fs.mvps = (fs.mvps ?? 0) + 1;
        }
        coinNotices.push({ auth: entry.auth, earned, balance: entry.record.coins });
    }
    for (let player of countedRed) awardMatchCoins(player, Team.RED);
    for (let player of countedBlue) awardMatchCoins(player, Team.BLUE);

    saveAllRecords();
    finalizeRankedEloChanges(eloChanges, matchFormat, recordByAuth);
    announceRankedResults(eloChanges, matchFormat, snapshot.forfeitReason, { shieldedSubNames, mvp });
    for (let notice of coinNotices) {
        sendPrivateToAuth(
            notice.auth,
            `🪙 +${notice.earned} coins (balance ${notice.balance}) · !bet · !skip`,
            successColor
        );
    }
}

/** Best performer on the winning side; none in 1x1 (the winner would always be it). */
function pickMatchMvp(snapshot, winners) {
    if (snapshot.matchFormat === '1x1') return null;
    var best = null;
    for (let player of winners) {
        var auth = getPlayerAuth(player);
        if (!auth) continue;
        var stats = snapshot.playerStatsByAuth[auth] || emptyPlayerMatchStats();
        var cs = snapshot.cleanSheetAuths.includes(auth);
        var score = 3 * stats.goals + 2 * stats.assists + (cs ? 2 : 0) - 2 * stats.ownGoals;
        var candidate = { auth, name: player.name, goals: stats.goals, assists: stats.assists, cs, score, playtime: stats.playtime };
        if (
            best == null ||
            candidate.score > best.score ||
            (candidate.score === best.score && candidate.goals > best.goals) ||
            (candidate.score === best.score && candidate.goals === best.goals && candidate.playtime > best.playtime)
        ) {
            best = candidate;
        }
    }
    if (best == null || best.score < MVP_MIN_SCORE) return null;
    return { auth: best.auth, name: best.name, goals: best.goals, assists: best.assists, cs: best.cs };
}

function finalizeRankedEloChanges(changes, format, recordByAuth) {
    updateChallengerSetsForRecords(format, recordByAuth);
    for (let c of changes) {
        if (!c.auth) continue;
        c.newRank = getEloRank(c.newElo, { format, auth: c.auth });
        c.newTier = c.newRank.tierIndex;
    }
}

function formatRankChangeTag(change) {
    if (change.placedNow) return ' · 🎖 placed';
    if (
        change.delta > 0 &&
        change.oldRank.tierName !== change.newRank.tierName &&
        change.newTier < change.oldTier
    ) {
        return ` · 🎉 ${change.oldRank.tierName} → ${change.newRank.tierName}`;
    }
    return '';
}

/** Single end-of-match Elo summary — deltas, ranks, promos/placements inline. */
function announceRankedResults(changes, format, forfeitReasonLabel, options = {}) {
    if (changes.length < 1 && !options.survivorsUnchanged) return;
    var reason = forfeitReasonLabel ?? forfeitReason;
    var lines = [`📊 ${format} Elo`];
    if (options.survivorsUnchanged) lines.push('On-field: no change');
    var sorted = [...changes].sort((a, b) => b.delta - a.delta);
    for (let c of sorted) {
        var forfeitTag = c.rageQuit
            ? ((c.forfeitReason ?? reason) === 'AFK'
                ? ` · ~${ELO_FORFEIT_LEAVER_MULT.toFixed(1)}× AFK`
                : ` · ~${ELO_FORFEIT_LEAVER_MULT.toFixed(1)}× leave`)
            : '';
        var subTag = c.subShare != null ? ` · 🔄 sub ${Math.round(c.subShare * 100)}%` : '';
        lines.push(
            `${c.name}  ${formatEloDelta(c.delta)}  →  ${formatRankDisplay(c.newRank, c.newElo)}` +
            `${formatRankChangeTag(c)}${forfeitTag}${subTag}`
        );
    }
    if (options.shieldedSubNames?.length) {
        lines.push(`🛡 Sub, no loss: ${options.shieldedSubNames.join(', ')}`);
    }
    if (options.mvp) {
        var m = options.mvp;
        lines.push(`⭐ MVP ${m.name} · ${m.goals}G ${m.assists}A${m.cs ? ' · CS' : ''} · +${COINS_PER_MVP}🪙`);
    }
    room.sendAnnouncement(
        lines.join('\n'),
        null,
        announcementColor,
        null,
        HaxNotification.NONE
    );
}

function applyGameToFormatStats(formatStats, won, auth, playerStats, snapshot) {
    formatStats.games++;
    if (won) formatStats.wins++;
    formatStats.winrate = ((100 * formatStats.wins) / (formatStats.games || 1)).toFixed(1) + `%`;
    formatStats.goals += playerStats.goals;
    formatStats.assists += playerStats.assists;
    formatStats.ownGoals += playerStats.ownGoals;
    formatStats.CS += snapshot.cleanSheetAuths.includes(auth) ? 1 : 0;
    formatStats.playtime += playerStats.playtime;
}

/** Sub / leaver with match stats but not on kickoff roster — credit stats without games++. */
function creditOrphanMatchStats(snapshot, matchFormat, redPlayers, bluePlayers, recordByAuth) {
    var rosterAuths = new Set();
    for (let player of redPlayers) {
        var auth = getPlayerAuth(player);
        if (auth) rosterAuths.add(auth);
    }
    for (let player of bluePlayers) {
        var auth = getPlayerAuth(player);
        if (auth) rosterAuths.add(auth);
    }
    for (let auth of Object.keys(snapshot.playerStatsByAuth)) {
        if (rosterAuths.has(auth)) continue;
        var playerStats = snapshot.playerStatsByAuth[auth];
        var hasStats = playerStats.goals > 0 || playerStats.assists > 0 ||
            playerStats.ownGoals > 0 || playerStats.playtime > 0;
        var hasCS = snapshot.cleanSheetAuths.includes(auth);
        if (!hasStats && !hasCS) continue;
        if (!recordByAuth.has(auth)) {
            var record = loadPlayerRecord(auth, '');
            recordByAuth.set(auth, {
                auth,
                record,
                placedNow: record.formats[matchFormat].games === 0,
            });
        }
        var fs = recordByAuth.get(auth).record.formats[matchFormat];
        fs.goals += playerStats.goals;
        fs.assists += playerStats.assists;
        fs.ownGoals += playerStats.ownGoals;
        fs.playtime += playerStats.playtime;
        if (hasCS) fs.CS += 1;
    }
}

/** Conn for roster player — auth must match slot (avoids recycled player.id false positives). */
function resolvePlayerConn(player) {
    var auth = getPlayerAuth(player);
    if (!auth) return null;
    var row = authArray[player.id];
    if (row && row[0] === auth && row[1]) {
        return { auth, conn: row[1] };
    }
    if (game?.compIndex) {
        var comp = game.compIndex.get(auth);
        if (comp?.player) {
            row = authArray[comp.player.id];
            if (row && row[0] === auth && row[1]) {
                return { auth, conn: row[1] };
            }
        }
    }
    if (player.conn) {
        return { auth, conn: player.conn };
    }
    return null;
}

function captureConnByAuth(players) {
    var map = {};
    for (let p of players) {
        var resolved = resolvePlayerConn(p);
        if (resolved) map[resolved.auth] = resolved.conn;
    }
    return map;
}

/** Same connection on red and blue rosters ⇒ likely alt on one network. Same-team shared WiFi OK. */
function hasCrossTeamSameConnFromSnapshot(redConnByAuth, blueConnByAuth) {
    var redConns = new Set(Object.values(redConnByAuth));
    for (let conn of Object.values(blueConnByAuth)) {
        if (conn && redConns.has(conn)) return true;
    }
    return false;
}

/** Kickoff roster, or game compositions if arrays were cleared mid-rearrange. */
function getStatsRoster(team, storedRoster) {
    if (storedRoster.length > 0) return storedRoster;
    if (!game?.playerComp) return [];
    var comps = team === Team.RED ? game.playerComp[0] : game.playerComp[1];
    return comps.map((c) => c.player).filter((p) => p != null);
}

function getRecordStatValue(record, statKey, formatFilter) {
    statKey = statKey == 'cs' ? 'CS' : statKey;
    if (formatFilter) {
        return record.formats[formatFilter][statKey] ?? 0;
    }
    if (statKey === 'elo') {
        return 0;
    }
    var total = 0;
    for (let f of MATCH_FORMATS) {
        total += record.formats[f][statKey] ?? 0;
    }
    return total;
}

function hasFormatStat(record, statKey, formatFilter) {
    if (!formatFilter) return hasPlayedAnyFormat(record);
    var fs = record.formats[formatFilter];
    if (statKey === 'elo') return fs.games > 0;
    if (statKey === 'games') return fs.games > 0;
    return (fs[statKey] ?? 0) > 0;
}

/** Top 5 rows of a board; recomputed from statsIndex only after a stats save. */
function getCachedBoard(boardKey, computeSorted) {
    var cached = boardCache.get(boardKey);
    if (cached?.version === statsVersion) return cached.rows;
    var rows = computeSorted().slice(0, 5);
    boardCache.set(boardKey, { version: statsVersion, rows });
    return rows;
}

function printRankings(statKey, id = 0, formatFilter = null) {
    statKey = statKey == 'cs' ? 'CS' : statKey;
    if (statKey === 'elo' && !formatFilter) formatFilter = getLobbyMatchFormat();
    var leaderboard = getCachedBoard(`${statKey}|${formatFilter}`, () => {
        var rows = [];
        for (var [key, record] of statsIndex) {
            if (statKey === 'elo' && !formatFilter) continue;
            if (statKey === 'elo' && record.formats[formatFilter].games < ELO_PLACEMENT_GAMES) continue;
            if (!hasFormatStat(record, statKey, formatFilter)) continue;
            var value = getRecordStatValue(record, statKey, formatFilter);
            if (value > 0 || (statKey === 'games' && hasPlayedAnyFormat(record))) {
                if (statKey === 'elo') {
                    rows.push({ name: record.playerName, value, auth: key });
                } else {
                    rows.push([record.playerName, value]);
                }
            }
        }
        rows.sort(function (a, b) {
            var av = a.value ?? a[1];
            var bv = b.value ?? b[1];
            return bv - av;
        });
        return rows;
    });
    if (leaderboard.length < 1) {
        if (id != 0) {
            room.sendAnnouncement(
                formatFilter
                    ? statKey === 'elo'
                        ? `No ${formatFilter} ranked players yet.\nElo board needs ${ELO_PLACEMENT_GAMES}+ games.`
                        : `No ${formatFilter} stats yet.\nPlay a full match to appear here.`
                    : 'Not enough games yet.',
                id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
        }
        return;
    }
    var statLabels = {
        elo: 'Elo',
        wins: 'Wins',
        goals: 'Goals',
        assists: 'Assists',
        cs: 'Clean sheets',
        playtime: 'Play time',
        games: 'Games',
        mvps: 'MVPs',
    };
    var label = statLabels[statKey] || statKey.charAt(0).toUpperCase() + statKey.slice(1);
    if (formatFilter) label += ` · ${formatFilter}`;
    var limit = Math.min(5, leaderboard.length);
    var lines = [`── ${label} top ${limit} ──`];
    for (let i = 0; i < limit; i++) {
        let entry = leaderboard[i];
        let playerName = entry.name ?? entry[0];
        let playerStat = entry.value ?? entry[1];
        if (statKey == 'playtime') playerStat = getTimeStats(playerStat);
        if (statKey === 'elo') {
            var rank = getEloRank(playerStat, { format: formatFilter, auth: entry.auth });
            lines.push(`${rankMedal(i)} ${playerName}`);
            lines.push(`   ${formatRankDisplay(rank, playerStat)}`);
        } else {
            lines.push(`${rankMedal(i)} ${playerName} — ${playerStat}`);
        }
    }
    lines.push(`💡 ${LEADERBOARD_TOP_HINT}`);
    room.sendAnnouncement(
        lines.join('\n'),
        id,
        infoColor,
        null,
        HaxNotification.CHAT
    );
}

function printFormatTop(formatFilter, id = 0) {
    var leaderboard = getCachedBoard(`top|${formatFilter}`, () => {
        var rows = [];
        for (var record of statsIndex.values()) {
            var fs = record.formats[formatFilter];
            if (fs.games > 0) {
                rows.push({
                    name: record.playerName,
                    wins: fs.wins,
                    games: fs.games,
                    winrate: fs.winrate,
                    goals: fs.goals,
                });
            }
        }
        rows.sort(function (a, b) {
            return b.wins - a.wins || b.games - a.games || b.goals - a.goals;
        });
        return rows;
    });
    if (leaderboard.length == 0) {
        if (id != 0) {
            room.sendAnnouncement(
                `No ${formatFilter} games yet. Play to join board!\n${LEADERBOARD_TOP_HINT}`,
                id,
                infoColor,
                null,
                HaxNotification.CHAT
            );
        }
        return;
    }
    var limit = Math.min(5, leaderboard.length);
    var lines = [`── ${formatFilter} wins top ${limit} ──`];
    for (let i = 0; i < limit; i++) {
        var e = leaderboard[i];
        var losses = e.games - e.wins;
        lines.push(`${rankMedal(i)} ${e.name}`);
        lines.push(`   ${e.wins}W - ${losses}L (${e.winrate})  ·  ${e.goals} goals`);
    }
    lines.push(`💡 ${LEADERBOARD_TOP_HINT}`);
    room.sendAnnouncement(
        lines.join('\n'),
        id,
        infoColor,
        null,
        HaxNotification.CHAT
    );
}

/* GET STATS FUNCTIONS */

function getGamePlayerStats(player) {
    var stats = new HaxStatistics(player.name);
    var pComp = getPlayerComp(player);
    stats.goals += getGoalsPlayer(pComp);
    stats.assists += getAssistsPlayer(pComp);
    stats.ownGoals += getOwnGoalsPlayer(pComp);
    stats.playtime += getGametimePlayer(pComp);
    stats.CS += getCSPlayer(pComp);
    return stats;
}

function getGametimePlayer(pComp, matchTime) {
    if (pComp == null) return 0;
    var endTime = matchTime ?? game.scores?.time ?? 0;
    var timePlayer = 0;
    for (let j = 0; j < pComp.timeEntry.length; j++) {
        if (pComp.timeExit.length < j + 1) {
            timePlayer += endTime - pComp.timeEntry[j];
        } else {
            timePlayer += pComp.timeExit[j] - pComp.timeEntry[j];
        }
    }
    return Math.floor(timePlayer);
}

/** Share of the match (0–1) the player with this auth spent on the field. */
function getSubPlayShare(auth, matchTime) {
    if (!(matchTime > 0)) return 0;
    return Math.min(1, getGametimePlayer(game.compIndex?.get(auth), matchTime) / matchTime);
}

function getGoalsPlayer(pComp) {
    if (pComp == null) return 0;
    var goalPlayer = 0;
    for (let goal of game.goals) {
        if (goal.striker != null && goal.team === pComp.player.team) {
            if (authArray[goal.striker.id][0] == pComp.auth) {
                goalPlayer++;
            }
        }
    }
    return goalPlayer;
}

function getOwnGoalsPlayer(pComp) {
    if (pComp == null) return 0;
    var goalPlayer = 0;
    for (let goal of game.goals) {
        if (goal.striker != null && goal.team !== pComp.player.team) {
            if (authArray[goal.striker.id][0] == pComp.auth) {
                goalPlayer++;
            }
        }
    }
    return goalPlayer;
}

function getAssistsPlayer(pComp) {
    if (pComp == null) return 0;
    var assistPlayer = 0;
    for (let goal of game.goals) {
        if (goal.assist != null) {
            if (authArray[goal.assist.id][0] == pComp.auth) {
                assistPlayer++;
            }
        }
    }
    return assistPlayer;
}

function getGKPlayer(pComp) {
    if (pComp == null) return 0;
    let GKRed = getGK(Team.RED);
    if (pComp.auth == GKRed?.auth) {
        return Team.RED;
    }
    let GKBlue = getGK(Team.BLUE);
    if (pComp.auth == GKBlue?.auth) {
        return Team.BLUE;
    }
    return Team.SPECTATORS;
}

function getCSPlayer(pComp, cleanSheetAuths) {
    if (pComp == null) return 0;
    if (cleanSheetAuths) {
        return cleanSheetAuths.includes(pComp.auth) ? 1 : 0;
    }
    if (game.scores == null) return 0;
    if (getGKPlayer(pComp) == Team.RED && game.scores.blue == 0) {
        return 1;
    } else if (getGKPlayer(pComp) == Team.BLUE && game.scores.red == 0) {
        return 1;
    }
    return 0;
}

function actionReportCountTeam(goals, team) {
    let playerActionSummaryTeam = [];
    let indexTeam = team == Team.RED ? 0 : 1;
    let indexOtherTeam = team == Team.RED ? 1 : 0;
    for (let goal of goals[indexTeam]) {
        if (goal[0] != null) {
            if (playerActionSummaryTeam.find(a => a[0].id == goal[0].id)) {
                let index = playerActionSummaryTeam.findIndex(a => a[0].id == goal[0].id);
                playerActionSummaryTeam[index][1]++;
            } else {
                playerActionSummaryTeam.push([goal[0], 1, 0, 0]);
            }
            if (goal[1] != null) {
                if (playerActionSummaryTeam.find(a => a[0].id == goal[1].id)) {
                    let index = playerActionSummaryTeam.findIndex(a => a[0].id == goal[1].id);
                    playerActionSummaryTeam[index][2]++;
                } else {
                    playerActionSummaryTeam.push([goal[1], 0, 1, 0]);
                }
            }
        }
    }
    if (goals[indexOtherTeam].length == 0) {
        let playerCS = getGK(team)?.player;
        if (playerCS != null) {
            if (playerActionSummaryTeam.find(a => a[0].id == playerCS.id)) {
                let index = playerActionSummaryTeam.findIndex(a => a[0].id == playerCS.id);
                playerActionSummaryTeam[index][3]++;
            } else {
                playerActionSummaryTeam.push([playerCS, 0, 0, 1]);
            }
        }
    }

    playerActionSummaryTeam.sort((a, b) => (a[1] + a[2] + a[3]) - (b[1] + b[2] + b[3]));
    return playerActionSummaryTeam;
}

/* PRINT FUNCTIONS */

function rankMedal(placeIndex) {
    return ['🥇', '🥈', '🥉', '4️⃣', '5️⃣'][placeIndex] || `#${placeIndex + 1}`;
}

function sendJoinWelcome(player, preloadedRecord = null) {
    var auth = authArray[player.id][0];
    var record = preloadedRecord ?? loadPlayerRecord(auth, player.name);
    var lobbyFormat = getPlayerMatchFormat(player);
    var rankLine = lobbyFormat
        ? formatPlayerElo(record, lobbyFormat, auth)
        : 'Rank follows lobby size (1v1 / 2v2 / 3v3)';
    room.sendAnnouncement(
        `👋 Welcome, ${player.name}!\n\n` +
            `Your ${lobbyFormat || 'current'} rank\n` +
            `${rankLine}\n\n` +
            `Chat shows [Rank • Elo] before your name\n` +
            `Team chat: t message\n` +
            `Private: @@nick message\n\n` +
            `!stats  !elo  !ranks  !top 2v2\n` +
            `!rename — leaderboard name` +
            (discordLink ? `\n\n💬 Got any problems? Join Discord: ${discordLink}` : ''),
        player.id,
        welcomeColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
}

function maybeRemindDiscord() {
    if (!discordLink) return;
    matchesSinceDiscordReminder++;
    if (matchesSinceDiscordReminder < DISCORD_REMINDER_MATCHES) return;
    if (Date.now() - lastDiscordReminderAt < DISCORD_REMINDER_MINUTES * 60 * 1000) return;
    matchesSinceDiscordReminder = 0;
    lastDiscordReminderAt = Date.now();
    room.sendAnnouncement(
        `💬 Got any problems? Join our Discord: ${discordLink}`,
        null,
        infoColor,
        null,
        HaxNotification.NONE
    );
}

function sendLiveMatchSpecNotice(player) {
    if (gameState === State.STOP) return;
    updateTeams();
    // The join-time snapshot is always spec; a restored reconnect is already back on his team.
    if (room.getPlayer(player.id)?.team !== Team.SPECTATORS) return;
    room.sendAnnouncement(
        '⚽ Match in progress — hang tight.\nRoom auto-picks 1v1 / 2v2 / 3v3 by player count.',
        player.id,
        redColor,
        FONT_FORMAT.bold,
        HaxNotification.CHAT
    );
}

function printFormatStatsBlock(formatStats) {
    var statsString = '';
    for (let [key, value] of Object.entries(formatStats)) {
        if (key === 'elo') continue;
        if (key == 'playtime') value = getTimeStats(value);
        let reCamelCase = /([A-Z](?=[a-z]+)|[A-Z]+(?![a-z]))/g;
        let statName = key.replaceAll(reCamelCase, ' $1').trim();
        statsString += `${statName.charAt(0).toUpperCase() + statName.slice(1)}: ${value}, `;
    }
    return statsString.substring(0, statsString.length - 2);
}

function printPlayerRecord(record, formatFilter = null, auth = null) {
    if (formatFilter) {
        var fs = record.formats[formatFilter];
        var elo = getFormatElo(record, formatFilter);
        var rankOpts = { format: formatFilter, auth };
        var rank = fs.games < 1 ? ELO_UNRANKED : getEloRank(elo, rankOpts);
        if (fs.games < 1) {
            return (
                `── ${record.playerName} · ${formatFilter} ──\n\n` +
                `Rank   ${formatPlayerElo(record, formatFilter, auth)}\n\n` +
                `No counted games in this format yet.\n` +
                `Play a full match to get placed.\n\n` +
                `💡 ${LEADERBOARD_TOP_HINT}`
            );
        }
        var losses = fs.games - fs.wins;
        return (
            `── ${record.playerName} · ${formatFilter} ──\n\n` +
            `Rank     ${formatRankDisplay(rank, elo)}\n` +
            `Record   ${fs.wins}W - ${losses}L (${fs.winrate})\n` +
            `Goals    ${fs.goals}  ·  Assists ${fs.assists}  ·  CS ${fs.CS}  ·  MVP ${fs.mvps ?? 0}\n` +
            `${formatProgressHint(elo, rankOpts)}\n\n` +
            `💡 ${LEADERBOARD_TOP_HINT}`
        );
    }
    var lines = [`── ${record.playerName} ──`, ''];
    for (let f of MATCH_FORMATS) {
        var fmt = record.formats[f];
        if (fmt.games < 1) {
            lines.push(`${f}   ${formatPlayerElo(record, f, auth)}`);
            continue;
        }
        var fmtLosses = fmt.games - fmt.wins;
        var fmtElo = getFormatElo(record, f);
        lines.push(`${f}   ${formatRankDisplay(getEloRank(fmtElo, { format: f, auth }), fmtElo)}`);
        lines.push(`      ${fmt.wins}W-${fmtLosses}L · ${fmt.goals}G · ${fmt.assists}A`);
    }
    lines.push('', `💡 ${LEADERBOARD_TOP_HINT}`);
    return lines.join('\n');
}

function printPlayerStats(stats) {
    return printFormatStatsBlock(stats);
}

/* FETCH FUNCTIONS */

function fetchGametimeReport(game) {
    var fieldGametimeRed = {
        name: '🔴        **RED TEAM STATS**',
        value: '⌛ __**Game Time:**__\n\n',
        inline: true,
    };
    var fieldGametimeBlue = {
        name: '🔵       **BLUE TEAM STATS**',
        value: '⌛ __**Game Time:**__\n\n',
        inline: true,
    };
    var redTeamTimes = game.playerComp[0].map((p) => [p.player, getGametimePlayer(p)]);
    var blueTeamTimes = game.playerComp[1].map((p) => [p.player, getGametimePlayer(p)]);

    for (let time of redTeamTimes) {
        var minutes = getMinutesReport(time[1]);
        var seconds = getSecondsReport(time[1]);
        fieldGametimeRed.value += `> **${time[0].name}:** ${minutes > 0 ? `${minutes}m` : ''}` +
            `${seconds > 0 || minutes == 0 ? `${seconds}s` : ''}\n`;
    }
    fieldGametimeRed.value += `\n${blueTeamTimes.length - redTeamTimes.length > 0 ? '\n'.repeat(blueTeamTimes.length - redTeamTimes.length) : ''
        }`;
    fieldGametimeRed.value += '=====================';

    for (let time of blueTeamTimes) {
        var minutes = getMinutesReport(time[1]);
        var seconds = getSecondsReport(time[1]);
        fieldGametimeBlue.value += `> **${time[0].name}:** ${minutes > 0 ? `${minutes}m` : ''}` +
            `${seconds > 0 || minutes == 0 ? `${seconds}s` : ''}\n`;
    }
    fieldGametimeBlue.value += `\n${redTeamTimes.length - blueTeamTimes.length > 0 ? '\n'.repeat(redTeamTimes.length - blueTeamTimes.length) : ''
        }`;
    fieldGametimeBlue.value += '=====================';

    return [fieldGametimeRed, fieldGametimeBlue];
}

function fetchActionsSummaryReport(game) {
    var fieldReportRed = {
        name: '🔴        **RED TEAM STATS**',
        value: '📊 __**Player Stats:**__\n\n',
        inline: true,
    };
    var fieldReportBlue = {
        name: '🔵       **BLUE TEAM STATS**',
        value: '📊 __**Player Stats:**__\n\n',
        inline: true,
    };
    var goals = [[], []];
    for (let i = 0; i < game.goals.length; i++) {
        goals[game.goals[i].team - 1].push([game.goals[i].striker, game.goals[i].assist]);
    }
    var redActions = actionReportCountTeam(goals, Team.RED);
    if (redActions.length > 0) {
        for (let act of redActions) {
            fieldReportRed.value += `> **${act[0].team != Team.RED ? '[OG] ' : ''}${act[0].name}:**` +
                `${act[1] > 0 ? ` ${act[1]}G` : ''}` +
                `${act[2] > 0 ? ` ${act[2]}A` : ''}` +
                `${act[3] > 0 ? ` ${act[3]}CS` : ''}\n`;
        }
    }
    var blueActions = actionReportCountTeam(goals, Team.BLUE);
    if (blueActions.length > 0) {
        for (let act of blueActions) {
            fieldReportBlue.value += `> **${act[0].team != Team.BLUE ? '[OG] ' : ''}${act[0].name}:**` +
                `${act[1] > 0 ? ` ${act[1]}G` : ''}` +
                `${act[2] > 0 ? ` ${act[2]}A` : ''}` +
                `${act[3] > 0 ? ` ${act[3]}CS` : ''}\n`;
        }
    }

    fieldReportRed.value += `\n${blueActions.length - redActions.length > 0 ? '\n'.repeat(blueActions.length - redActions.length) : ''
        }`;
    fieldReportRed.value += '=====================';

    fieldReportBlue.value += `\n${redActions.length - blueActions.length > 0 ? '\n'.repeat(redActions.length - blueActions.length) : ''
        }`;
    fieldReportBlue.value += '=====================';

    return [fieldReportRed, fieldReportBlue];
}

function fetchSummaryEmbed(game) {
    var fetchEndgame = [fetchGametimeReport, fetchActionsSummaryReport];
    var logChannel = gameWebhook;
    var fields = [
        {
            name: '🔴        **RED TEAM STATS**',
            value: '=====================\n\n',
            inline: true,
        },
        {
            name: '🔵       **BLUE TEAM STATS**',
            value: '=====================\n\n',
            inline: true,
        },
    ];
    for (let i = 0; i < fetchEndgame.length; i++) {
        var fieldsReport = fetchEndgame[i](game);
        fields[0].value += fieldsReport[0].value + '\n\n';
        fields[1].value += fieldsReport[1].value + '\n\n';
    }
    fields[0].value = fields[0].value.substring(0, fields[0].value.length - 2);
    fields[1].value = fields[1].value.substring(0, fields[1].value.length - 2);

    var possR = possession[0] / (possession[0] + possession[1]);
    var possB = 1 - possR;
    var possRString = (possR * 100).toFixed(0).toString();
    var possBString = (possB * 100).toFixed(0).toString();
    var zoneR = actionZoneHalf[0] / (actionZoneHalf[0] + actionZoneHalf[1]);
    var zoneB = 1 - zoneR;
    var zoneRString = (zoneR * 100).toFixed(0).toString();
    var zoneBString = (zoneB * 100).toFixed(0).toString();
    var win = (game.scores.red > game.scores.blue) * 1 + (game.scores.blue > game.scores.red) * 2;
    var objectBodyWebhook = {
        embeds: [
            {
                title: `📝 MATCH REPORT #${getIdReport()}`,
                description:
                    `**${getTimeEmbed(game.scores.time)}** ` +
                    (win == 1 ? '**Red Team** ' : 'Red Team ') + game.scores.red +
                    ' - ' +
                    game.scores.blue + (win == 2 ? ' **Blue Team**' : ' Blue Team') +
                    '\n```c\nPossession: ' + possRString + '% - ' + possBString + '%' +
                    '\nAction Zone: ' + zoneRString + '% - ' + zoneBString + '%\n```\n\n',
                color: 9567999,
                fields: fields,
                footer: {
                    text: `Recording: ${getRecordingName(game)}`,
                },
                timestamp: new Date().toISOString(),
            },
        ],
        username: roomName
    };
    postWebhook(logChannel, objectBodyWebhook);
}

/* EVENTS */

/* PLAYER MOVEMENT */

room.onPlayerJoin = function (player) {
    authArray[player.id] = [player.auth, player.conn];
    if (player.auth) {
        identityStore.recordName(player.auth, player.name);
        if (player.conn) identityStore.recordLink(player.auth, player.conn, player.name);
        // console.log(player);
    }
    if (player.conn != null) {
        // playersAll predates this join; conns come from authArray (player objects lack .conn off-event).
        var sameConnPlayers = playersAll.filter((p) => p.id != player.id && authArray[p.id]?.[1] == player.conn);
        if (sameConnPlayers.length >= 4) {
            guardExemptIds.add(player.id);
            forfeitExemptLeaveIds.add(player.id);
            room.kickPlayer(player.id, 'Too many connections from this IP (max 4)', false);
            return;
        }
    }
    var nowJoin = Date.now();
    var authExp = voteBannedAuths.get(player.auth);
    var connExp = voteBannedConns.get(player.conn);
    if ((authExp && authExp > nowJoin) || (connExp && connExp > nowJoin)) {
        guardExemptIds.add(player.id);
        room.kickPlayer(player.id, 'Vote banned (5 min)', false);
        return;
    }
    var leaveAuthExp = leaveBannedAuths.get(player.auth);
    var leaveConnExp = leaveBannedConns.get(player.conn);
    if ((leaveAuthExp && leaveAuthExp > nowJoin) || (leaveConnExp && leaveConnExp > nowJoin)) {
        guardExemptIds.add(player.id);
        room.kickPlayer(player.id, 'Left too often — wait 3 min before rejoining', false);
        return;
    }
    postWebhook(roomWebhook, {
        content: `[${getDate()}] ➡️ JOIN (${playersAll.length + 1}/${maxPlayers})\n**` +
            `${player.name}** [${authArray[player.id][0]}] {${authArray[player.id][1]}}`,
        username: roomName,
    });
    var joinRecord = loadPlayerRecord(player.auth, player.name);
    // Before updateTeams so an unverified player is benched from the first roster pass (never auto-picked or auto-admined).
    var joinCaptcha = needsJoinCaptcha(player, joinRecord);
    if (joinCaptcha) startJoinCaptcha(player);
    updateTeams();
    // Unverified players see only the anti-bot prompt; the welcome follows once they solve it.
    if (!joinCaptcha) sendJoinWelcome(player, joinRecord);
    updateAdmins();
    if (masterSet.has(player.auth)) {
        room.sendAnnouncement(
            `Master joined: ${player.name}\n   ${formatPlayerElo(joinRecord, getLobbyMatchFormat() || '2x2', player.auth)}`,
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
        room.setPlayerAdmin(player.id, true);
    } else if (adminAuthSet.has(player.auth)) {
        room.sendAnnouncement(
            `Admin joined: ${player.name}\n   ${formatPlayerElo(joinRecord, getLobbyMatchFormat() || '2x2', player.auth)}`,
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
        room.setPlayerAdmin(player.id, true);
    } else {
        announcePlayerJoin(player, joinRecord);
    }
    if (joinCaptcha) sendJoinCaptchaPrompt(player);
    var sameAuthCheck = playersAll.filter((p) => p.id != player.id && authArray[p.id][0] == player.auth);
    if (sameAuthCheck.length > 0 && !debugMode) {
        var oldPlayerArray = playersAll.filter((p) => p.id != player.id && authArray[p.id][0] == player.auth);
        for (let oldPlayer of oldPlayerArray) {
            ghostKickHandle(oldPlayer, player);
        }
    } else if (reconnectHolds.has(player.auth)) {
        restoreReconnect(player, reconnectHolds.get(player.auth));
    }
    lastSpecTime.set(player.id, Date.now());
    reconcileAfkTimers();
    // A benched join changes no roster; skipping it stops bot floods from restarting the pre-kickoff countdown.
    if (!joinCaptcha) handlePlayersJoin();
    if (gameState !== State.STOP) {
        setTimeout(() => sendLiveMatchSpecNotice(player), 150);
    }
};

room.onPlayerTeamChange = function (changedPlayer, byPlayer) {
    if (changedPlayer.team === Team.SPECTATORS) {
        lastSpecTime.set(changedPlayer.id, Date.now());
    }
    handleLineupChangeTeamChange(changedPlayer);
    if (AFKSet.has(changedPlayer.id) && changedPlayer.team != Team.SPECTATORS) {
        room.setPlayerTeam(changedPlayer.id, Team.SPECTATORS);
        room.sendAnnouncement(
            `${changedPlayer.name} is AFK`,
            null,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    if (captchaPending.has(changedPlayer.id) && changedPlayer.team != Team.SPECTATORS) {
        room.setPlayerTeam(changedPlayer.id, Team.SPECTATORS);
        room.sendAnnouncement(
            `${changedPlayer.name} must pass the anti-bot check first`,
            null,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        return;
    }
    updateTeams();
    if (gameState != State.STOP) {
        if (changedPlayer.team != Team.SPECTATORS) {
            var statsRoster = changedPlayer.team == Team.RED ? teamRedStats : teamBlueStats;
            var changedAuth = getPlayerAuth(changedPlayer);
            if (!statsRoster.some((p) => getPlayerAuth(p) === changedAuth)) {
                statsRoster.push(changedPlayer);
                if (changedAuth && game.scores.time >= forfeitGraceSeconds) markLateSub(changedPlayer, changedAuth);
            }
            if (changedAuth && matchBets.has(changedAuth)) {
                matchBets.delete(changedAuth);
                room.sendAnnouncement(
                    '🎲 Bet cancelled — you joined a team',
                    changedPlayer.id,
                    infoColor,
                    null,
                    HaxNotification.CHAT
                );
            }
        }
    }
    handleActivityPlayerTeamChange(changedPlayer);
    handlePlayersTeamChange(byPlayer);
};


room.onPlayerLeave = function (player) {
    setTimeout(() => {
        if (!kickFetchVariable) {
            postWebhook(roomWebhook, {
                content: `[${getDate()}] ⬅️ LEAVE (${playersAll.length}/${maxPlayers})\n**${player.name}**` +
                    `[${authArray[player.id]?.[0]}] {${authArray[player.id]?.[1]}}`,
                username: roomName,
            });
        } else kickFetchVariable = false;
    }, 10);
    registerLeaveForRejoinGuard(player);
    AFKQueuedSet.delete(player.id);
    AFKSet.delete(player.id);
    clearAfkState(player.id);
    var wasBenched = captchaPending.has(player.id);
    clearAntiBotState(player.id);
    skipBids.delete(getPlayerAuth(player));
    skipPlacedAuths.delete(getPlayerAuth(player));
    reconcileAfkTimers();
    handleVoteBanLeave(player);
    handleLineupChangeLeave(player);
    checkCaptainLeave(player);
    var exemptForfeit = forfeitExemptLeaveIds.has(player.id);
    forfeitExemptLeaveIds.delete(player.id);
    if (wasBenched) {
        // Spec-only and never in `players`: nothing to re-balance, and the pre-kickoff countdown must not restart.
        updateTeams();
    } else if (canHoldForReconnect(player, exemptForfeit)) {
        startReconnectHold(player);
        updateTeams();
        updateAdmins();
    } else {
        processMatchLeave(player, exemptForfeit);
    }
    departedPlayerIds.add(player.id);
    schedulePruneDeparted();
};

room.onPlayerKicked = function (kickedPlayer, reason, ban, byPlayer) {
    if (reason === 'Reconnect' || reason === 'Pick timeout') {
        forfeitExemptLeaveIds.add(kickedPlayer.id);
    }
    if (byPlayer != null && byPlayer.id !== kickedPlayer.id) {
        forfeitExemptLeaveIds.add(kickedPlayer.id);
    }
    // Kicks never get a reconnect hold: settle the deferred leave now, with this kick's exemption known.
    var kickedHold = takeReconnectHold(kickedPlayer.id);
    if (kickedHold) processMatchLeave(kickedHold.player, forfeitExemptLeaveIds.has(kickedPlayer.id));
    if (forfeitExemptLeaveIds.has(kickedPlayer.id)) {
        // onPlayerLeave fires before onPlayerKicked, so an unheld exempt kick may already be logged as a match leaver.
        var kickedAuth = authArray[kickedPlayer.id]?.[0];
        matchLeavers = matchLeavers.filter((l) => l.auth !== kickedAuth);
    }
    kickFetchVariable = true;
    postWebhook(roomWebhook, {
        content: `[${getDate()}] ⛔ ${ban ? 'BAN' : 'KICK'} (${playersAll.length}/${maxPlayers})\n` +
            `**${kickedPlayer.name}** [${authArray[kickedPlayer.id]?.[0]}] {${authArray[kickedPlayer.id]?.[1]}} was ${ban ? 'banned' : 'kicked'}` +
            `${byPlayer != null ? ' by **' + byPlayer.name + '** [' + authArray[byPlayer.id]?.[0] + '] {' + authArray[byPlayer.id]?.[1] + '}' : ''}`,
        username: roomName,
    });
    if ((ban && ((byPlayer != null &&
        (byPlayer.id == kickedPlayer.id || getRole(byPlayer) < Role.MASTER)) || getRole(kickedPlayer) == Role.MASTER)) || disableBans
    ) {
        room.clearBan(kickedPlayer.id);
        return;
    }
    if (byPlayer != null && getRole(byPlayer) < Role.ADMIN_PERM) {
        room.sendAnnouncement(
            'Cannot kick/ban players.',
            byPlayer.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        room.setPlayerAdmin(byPlayer.id, false);
        return;
    }
    if (ban) banList.push([kickedPlayer.name, kickedPlayer.id]);
    scheduleRosterReconcile();
};

/* PLAYER ACTIVITY */

room.onPlayerChat = function (player, message) {
    if (gameState !== State.STOP && player.team != Team.SPECTATORS) {
        let pComp = getPlayerComp(player);
        if (pComp != null) pComp.inactivityTicks = 0;
    }
    let msgArray = message.split(/ +/);
    if (!hideClaimMessage || msgArray[0] != '!claim') {
        postWebhook(roomWebhook, {
            content: `[${getDate()}] 💬 CHAT\n**${player.name}** : ${message.replace('@', '@ ')}`,
            username: roomName,
        });
    }
    if (handleCaptchaAnswer(player, message)) return false;
    if (msgArray[0][0] == '!') {
        let command = getCommand(msgArray[0].slice(1).toLowerCase());
        if (command != false && commands[command].roles <= getRole(player)) commands[command].function(player, message);
        else
            room.sendAnnouncement(
                `Unknown command. Type: !help`,
                player.id,
                errorColor,
                FONT_FORMAT.bold,
                HaxNotification.CHAT
            );
        return false;
    }
    if (msgArray[0].toLowerCase() == 't') {
        if (!blockLockedChat(player)) teamChat(player, message);
        return false;
    }
    if (msgArray[0].substring(0, 2) === '@@') {
        if (!blockLockedChat(player)) playerChat(player, message);
        return false;
    }
    if (chooseMode && teamRed.length * teamBlue.length != 0) {
        var choosingMessageCheck = chooseModeFunction(player, message);
        if (choosingMessageCheck) return false;
    }
    if (blockLockedChat(player)) return false;
    if (slowMode > 0) {
        var filter = slowModeFunction(player, message);
        if (filter) return false;
    }
    if (!player.admin && muteArray.getByAuth(authArray[player.id][0]) != null) {
        room.sendAnnouncement(
            `Muted — cannot chat.`,
            player.id,
            errorColor,
            FONT_FORMAT.bold,
            HaxNotification.CHAT
        );
        return false;
    }
    broadcastPublicChat(player, message);
    return false;
};

room.onPlayerActivity = function (player) {
    if (gameState !== State.STOP) {
        let pComp = getPlayerComp(player);
        if (pComp != null) pComp.inactivityTicks = 0;
    }
};

room.onPlayerBallKick = function (player) {
    // Kickoff AFK clears only when match clock advances (checkKickoffStarted).
    // Fake near-ball kicks must not clear the watch.
    if (!kickoffWatching && playSituation == Situation.KICKOFF) {
        playSituation = Situation.PLAY;
    }
    if (playSituation != Situation.GOAL) {
        var ballPosition = room.getBallPosition();
        if (game.touchArray.length == 0 || player.id != game.touchArray[game.touchArray.length - 1].player.id) {
            lastTeamTouched = player.team;
            pushBallTouch(player, game.scores.time, ballPosition);
        }
    }
};

/* GAME MANAGEMENT */

room.onGameStart = function (byPlayer) {
    clearTimeout(startTimeout);
    cancelFillWait();
    clearReconnectHolds();
    if (chooseMode) deactivateChooseMode();
    arranging = false;
    if (byPlayer != null) clearTimeout(stopTimeout);
    game = new Game();
    possession = [0, 0];
    actionZoneHalf = [0, 0];
    gameState = State.PLAY;
    endGameVariable = false;
    rankedForfeit = false;
    forfeitAuth = null;
    forfeitReason = null;
    formatBrokenMatch = false;
    matchLeavers = [];
    matchSubAuths = new Set();
    subPriorityIds.clear();
    goldenGoal = false;
    playSituation = Situation.KICKOFF;
    lastTouches = Array(2).fill(null);
    lastTeamTouched = Team.SPECTATORS;
    teamRedStats = [];
    teamBlueStats = [];
    for (let player of teamRed) {
        teamRedStats.push(player);
    }
    for (let player of teamBlue) {
        teamBlueStats.push(player);
    }
    currentMatchFormat = formatKeyFromTeamSizes();
    matchNumber++;
    chargeSkipPlacements();
    matchBets.clear();
    matchOdds = currentMatchFormat && teamRed.length > 0 && teamBlue.length > 0
        ? computeKickoffOdds(currentMatchFormat)
        : null;
    if (currentMatchFormat) {
        room.sendAnnouncement(
            `⚔ Ranked ${currentMatchFormat} match — Elo & stats count for ${currentMatchFormat} only` +
                (matchOdds
                    ? `\n🎲 ${formatOddsLine(matchOdds)} — specs: !bet red|blue <coins> (first ${BET_WINDOW_SECONDS}s)`
                    : ''),
            null,
            announcementColor,
            null,
            HaxNotification.CHAT
        );
    }
    calculateStadiumVariables();
    startKickoffWatch(Team.RED);
};

room.onGameStop = function (byPlayer) {
    applyQueuedAfk();
    clearKickoffWatch();
    clearTimeout(stopTimeout);
    clearTimeout(unpauseTimeout);
    cancelFillWait();
    clearReconnectHolds();
    rosterQueue.cancel();
    if (byPlayer != null) clearTimeout(startTimeout);
    // endGame already settled a finished match; anything left was stopped early (rr, admin stop, abort).
    if (matchBets.size > 0) returnOpenBets('match cancelled');
    matchOdds = null;
    game.rec = room.stopRecording();
    if (
        !cancelGameVariable && game.playerComp[0].length + game.playerComp[1].length > 0 &&
        (
            (game.scores.timeLimit != 0 &&
                ((game.scores.time >= 0.5 * game.scores.timeLimit &&
                    game.scores.time < 0.75 * game.scores.timeLimit &&
                    game.scores.red != game.scores.blue) ||
                    game.scores.time >= 0.75 * game.scores.timeLimit)
            ) ||
            endGameVariable
        )
    ) {
        fetchSummaryEmbed(game);
        if (fetchRecordingVariable) {
            setTimeout((gameEnd) => { fetchRecording(gameEnd); }, 500, game);
        }
    }
    cancelGameVariable = false;
    gameState = State.STOP;
    playSituation = Situation.STOP;
    currentMatchFormat = null;
    updateTeams();
    handlePlayersStop(byPlayer);
    handleActivityStop();
};

room.onGamePause = function (byPlayer) {
    if (mentionPlayersUnpause && gameState == State.PAUSE) {
        if (byPlayer != null) {
            room.sendAnnouncement(
                `Paused by ${byPlayer.name}`,
                null,
                defaultColor,
                null,
                HaxNotification.NONE
            );
        } else {
            room.sendAnnouncement(
                `Game paused`,
                null,
                defaultColor,
                null,
                HaxNotification.NONE
            );
        }
    }
    clearTimeout(unpauseTimeout);
    gameState = State.PAUSE;
    pauseKickoffWatch();
};

room.onGameUnpause = function (byPlayer) {
    unpauseTimeout = setTimeout(() => {
        gameState = State.PLAY;
        resumeKickoffWatch();
    }, 2000);
    if (mentionPlayersUnpause) {
        if (byPlayer != null) {
            room.sendAnnouncement(
                `Unpaused by ${byPlayer.name}`,
                null,
                defaultColor,
                null,
                HaxNotification.NONE
            );
        } else {
            room.sendAnnouncement(
                `Game unpaused`,
                null,
                defaultColor,
                null,
                HaxNotification.NONE
            );
        }
    }
    if (chooseComplete()) {
        deactivateChooseMode();
    }
};

room.onTeamGoal = function (team) {
    const scores = room.getScores();
    game.scores = scores;
    playSituation = Situation.GOAL;
    ballSpeed = getBallSpeed();
    var goalString = getGoalString(team);
    for (let player of teamRed) {
        var playerComp = getPlayerComp(player);
        if (playerComp == null) continue;
        team == Team.RED ? playerComp.goalsScoredTeam++ : playerComp.goalsConcededTeam++;
    }
    for (let player of teamBlue) {
        var playerComp = getPlayerComp(player);
        if (playerComp == null) continue;
        team == Team.BLUE ? playerComp.goalsScoredTeam++ : playerComp.goalsConcededTeam++;
    }
    room.sendAnnouncement(
        goalString,
        null,
        team == Team.RED ? redColor : blueColor,
        null,
        HaxNotification.CHAT
    );
    postWebhook(roomWebhook, {
        content: `[${getDate()}] ${goalString}`,
        username: roomName,
    });
    if ((scores.scoreLimit != 0 && (scores.red == scores.scoreLimit || scores.blue == scores.scoreLimit)) || goldenGoal) {
        endGame(team);
        goldenGoal = false;
        stopTimeout = setTimeout(() => {
            room.stopGame();
        }, 1000);
    } else {
        startKickoffWatch(opponentTeam(team));
    }
};

room.onPositionsReset = function () {
    lastTouches = Array(2).fill(null);
    lastTeamTouched = Team.SPECTATORS;
    playSituation = Situation.KICKOFF;
};

/* MISCELLANEOUS */

room.onRoomLink = function (url) {
    console.log(`${url}\n`);
    postWebhook(roomWebhook, {
        content: `[${getDate()}] 🔗 LINK ${url}\nmasterPassword : ${masterPassword}`,
        username: roomName,
    });
};

room.onPlayerAdminChange = function (changedPlayer, byPlayer) {
    updateTeams();
    if (changedPlayer.admin) clearAfkMaxTimer(changedPlayer.id);
    if (!changedPlayer.admin && getRole(changedPlayer) >= Role.ADMIN_TEMP) {
        room.setPlayerAdmin(changedPlayer.id, true);
        return;
    }
    updateAdmins(byPlayer != null && !changedPlayer.admin && changedPlayer.id == byPlayer.id ? changedPlayer.id : 0);
};

room.onKickRateLimitSet = function (min, rate, burst, byPlayer) {
    if (byPlayer != null) {
        room.sendAnnouncement(
            `Kick rate must stay 6-0-0.`,
            byPlayer.id,
            errorColor,
            null,
            HaxNotification.CHAT
        );
        room.setKickRateLimit(6, 0, 0);
    }
};

room.onStadiumChange = function (newStadiumName, byPlayer) {
    if (byPlayer !== null) {
        if (getRole(byPlayer) < Role.MASTER && currentStadium != 'other') {
            room.sendAnnouncement(
                `Use !map to change stadium.`,
                byPlayer.id,
                errorColor,
                null,
                HaxNotification.CHAT
            );
            loadStadiumByKey(currentStadium);
        } else {
            room.sendAnnouncement(
                `Map changed. Use !map when done.`,
                byPlayer.id,
                infoColor,
                null,
                HaxNotification.CHAT
            );
            currentStadium = 'other';
        }
    }
    checkStadiumVariable = true;
};

room.onGameTick = function () {
    tickBallPosition = room.getBallPosition();
    refreshFieldPositions();
    checkTime();
    checkKickoffStarted();
    getLastTouchOfTheBall();
    getGameStats();
    handleActivity();
};

migrateAllPlayerLadderRecords();
rebuildStatsIndex();
