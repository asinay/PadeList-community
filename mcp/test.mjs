import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { computeHeadToHeadStats, computeStats, dedupeAndQueueSlot, registerPadeListTools } from "./src/tools.mjs";

const p1 = { id: "m1", name: "Alex Rivera", level: "intermediate" };
const p2 = { id: "m2", name: "Jordan Kim", level: "intermediate" };
const p3 = { id: "m3", name: "Sam Patel", level: "intermediate" };
const p4 = { id: "m4", name: "Taylor Brooks", level: "intermediate" };

const matches = [
  {
    id: "g1",
    status: "confirmed",
    played_at: "2026-12-21",
    winner: "draw",
    score_text: "6-1, 1-6",
    team_a: [p1, p2],
    team_b: [p3, p4],
    sets: [{ a: 6, b: 1 }, { a: 1, b: 6 }],
  },
  {
    id: "g2",
    status: "confirmed",
    played_at: "2026-12-21",
    winner: "team_b",
    score_text: "5-7, 1-6",
    team_a: [p1, p3],
    team_b: [p2, p4],
    sets: [{ a: 5, b: 7 }, { a: 1, b: 6 }],
  },
];

const stats = computeStats(p1, matches);
assert.equal(stats.played, 2);
assert.equal(stats.draws, 1);
assert.equal(stats.losses, 1);

const h2h = computeHeadToHeadStats(p1, p2, matches);
assert.equal(h2h.partners.draws, 1);
assert.equal(h2h.opponents.losses, 1);

const q = dedupeAndQueueSlot(
  [
    { voterToken: "t1", voterName: "Alex", voterPhone: "6175551234", choices: { s1: "in" }, updatedAt: "2026-12-22T07:00:00Z" },
    { voterToken: "t2", voterName: "Alex", voterPhone: "6175551234", choices: { s1: "in" }, updatedAt: "2026-12-22T10:00:00Z" },
  ],
  "s1",
  12
);
assert.equal(q.confirmed.length, 1);

const registered = {};
const fakeServer = {
  tool(name, _desc, _schema, handler) {
    registered[name] = handler;
  },
};
registerPadeListTools(
  fakeServer,
  async () => ({
    clubSlug: "padel-boston",
    me: p2,
    members: [p1, { id: "m5", name: "Alex Chen", level: "intermediate" }, p2, p3, p4],
    matchLogs: matches,
    games: [
      { id: "g-mine", title: "My Pickup", status: "booked", start: "2099-01-01T20:00:00Z", end: "2099-01-01T21:30:00Z", venue: "Padel Boston" },
      { id: "g-other", title: "Other Pickup", status: "booked", start: "2099-01-02T20:00:00Z", end: "2099-01-02T21:30:00Z", venue: "Padel Boston" },
    ],
    entries: [{ game: "g-mine", member: p2.id, status: "confirmed" }],
    pollLineups: [
      {
        slotLabel: "Monday",
        timeWindow: "8:00 PM",
        venue: "Padel Boston",
        courts: [
          { courtNumber: 1, players: [{ name: p2.name }, { name: p1.name }] },
          { courtNumber: 2, players: [{ name: p3.name }, { name: p4.name }] },
        ],
        waitlist: [],
      },
    ],
  }),
  {
    submitPollVote: async ({ votes }) => ({ ok: true, votes }),
    updateLineupReplacement: async ({ slotId, cancel, reason }) => ({
      slotId: slotId || "mon-1930",
      status: cancel ? "canceled" : "requested",
      reason,
    }),
  }
);
const ambig = await registered.get_head_to_head({ opponentName: "Alex" });
assert.ok(ambig.content[0].text.includes("Alex Rivera") && ambig.content[0].text.includes("Alex Chen"));

const myGamesRes = JSON.parse((await registered.get_my_upcoming_games({})).content[0].text);
assert.equal(myGamesRes.upcomingGames.length, 1);
assert.equal(myGamesRes.upcomingGames[0].id, "g-mine");
assert.equal(myGamesRes.lineups[0].courts.length, 1);
assert.equal(myGamesRes.lineups[0].courts[0].courtNumber, 1);

const unconfirmedVote = await registered.respond_to_poll({ votes: { "mon-1930": "in" }, confirmedWithUser: false });
assert.ok(unconfirmedVote.content[0].text.includes("Action paused"));

const confirmedVote = JSON.parse(
  (await registered.respond_to_poll({ votes: { "mon-1930": "in" }, confirmedWithUser: true })).content[0].text
);
assert.equal(confirmedVote.ok, true);

const replRes = JSON.parse(
  (await registered.request_replacement({ slotId: "mon-1930", reason: "Work travel", confirmedWithUser: true })).content[0].text
);
assert.equal(replRes.status, "requested");

const bugRes = JSON.parse(
  (await registered.report_bug_or_feature({ kind: "bug", title: "Test issue", description: "Something broke when testing." })).content[0].text
);
assert.ok(bugRes.issueUrl.startsWith("https://github.com/asinay/PadeList-community/issues/new?"));
assert.ok(bugRes.issueUrl.includes("labels=bug"));

// Guard 1: Every registered MCP tool must be documented in mcp/README.md
const readmeText = fs.readFileSync(path.join(import.meta.dirname, "README.md"), "utf8");
for (const toolName of Object.keys(registered)) {
  assert.ok(readmeText.includes(toolName), `mcp/README.md must document tool "${toolName}"`);
}
assert.ok(readmeText.includes("PADELIST_GROUP"), "mcp/README.md must document PADELIST_GROUP");
assert.ok(readmeText.includes("npm test"), "mcp/README.md must include verification command");

// Guard 2: No real player names or private emails/passwords may ever appear in mcp/ public files
const forbiddenPatterns = [
  /Eran\s+Nadir/i,
  /Eran\s+Shavelsky/i,
  /Michael\s+Ben\s+Aharon/i,
  /Uzi\s+Ailon/i,
  /Lior\s+Shoval/i,
  /asinay@gmail\.com/i,
  /padelist\.test/i,
];
for (const rel of ["README.md", "test.mjs", "src/index.mjs", "src/tools.mjs", "src/firebase.mjs"]) {
  const txt = fs.readFileSync(path.join(import.meta.dirname, rel), "utf8");
  for (const re of forbiddenPatterns) {
    assert.ok(!re.test(txt), `Privacy guard failed: ${rel} matched ${re}`);
  }
}

// Guard 3: Schema-sync — key club poll/match fields in app/ must also be handled in mcp/src/firebase.mjs
const mcpFirebaseText = fs.readFileSync(path.join(import.meta.dirname, "src", "firebase.mjs"), "utf8");
for (const field of ["activePoll", "extraPolls", "pollLineups", "matchLogs"]) {
  assert.ok(mcpFirebaseText.includes(field), `mcp/src/firebase.mjs must handle club field "${field}"`);
}

console.log("PASS: mcp tools stats, H2H, my upcoming games filtering, poll voting, replacements, bug/feature reporting, doc-sync, schema-sync, and privacy guards.");
