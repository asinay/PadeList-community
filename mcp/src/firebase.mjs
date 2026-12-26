import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FIREBASE_PROJECT_ID = process.env.PADELIST_FIREBASE_PROJECT_ID || "padelist-club";
const FIREBASE_API_KEY = process.env.PADELIST_FIREBASE_API_KEY || "AIzaSyDGyS8h2ALUco_Q5b7EMTIg2a5-NIF2978";
const DEFAULT_CLUB_SLUG = process.env.PADELIST_CLUB || "padel-boston";
const DEFAULT_GROUP_SLUG = process.env.PADELIST_GROUP || "padelist";
const CONTEXT_CACHE_TTL_MS = 120_000;
const DAILY_REFRESH_LIMIT = Math.max(10, Number(process.env.PADELIST_DAILY_LIMIT || 60));
const contextCache = new Map();
let lastMcpTelemetryAt = 0;

export function getUsageFilePath() {
  return path.join(os.homedir(), ".padelist-mcp", "usage.json");
}

function consumeDailyRefreshQuota() {
  const file = getUsageFilePath();
  const today = new Date().toISOString().slice(0, 10);
  let state = { date: today, count: 0 };
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed?.date === today && Number.isFinite(parsed.count)) {
        state.count = parsed.count;
      }
    }
  } catch {}
  if (state.count >= DAILY_REFRESH_LIMIT) {
    throw new Error(
      `Daily assistant refresh limit reached (${DAILY_REFRESH_LIMIT}/day). Cached data remains available, and your quota resets at midnight UTC.`
    );
  }
  state.count += 1;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
  } catch {}
}

function reportMcpReads(auth, clubSlug, byCollection, cacheHits) {
  if (process.env.PADELIST_NO_TELEMETRY === "1") return;
  const totalReads = Object.values(byCollection).reduce((s, n) => s + n, 0);
  if (totalReads === 0 && cacheHits === 0) return;
  if (totalReads === 0 && Date.now() - lastMcpTelemetryAt < 60_000) return;
  lastMcpTelemetryAt = Date.now();
  const fsStr = (v) => ({ stringValue: String(v || "") });
  fetch(
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID
    )}/databases/(default)/documents/client_errors`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(auth?.idToken ? { Authorization: `Bearer ${auth.idToken}` } : {}),
      },
      body: JSON.stringify({
        fields: {
          source: fsStr("read_telemetry"),
          code: fsStr("mcp_reads"),
          message: fsStr(`${totalReads} reads (${cacheHits} cached)`),
          route: fsStr("mcp"),
          clubSlug: fsStr(clubSlug),
          userEmail: fsStr(auth?.email || ""),
          detail: fsStr(JSON.stringify({ totalReads, cacheHits, byCollection }).slice(0, 500)),
          createdAt: fsStr(new Date().toISOString()),
        },
      }),
    }
  ).catch(() => {});
}

export function getSessionFilePath() {
  return path.join(os.homedir(), ".padelist-mcp", "session.json");
}

export function defaultPollConfig() {
  const now = new Date();
  const monday = new Date(now);
  const day = monday.getDay();
  const diffToMon = day === 0 ? 1 : day === 1 ? 0 : 8 - day;
  monday.setDate(monday.getDate() + diffToMon);
  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  const fmtDay = (d) =>
    d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() - 1);
  const weekId = monday.toISOString().slice(0, 10);
  return {
    id: `poll-${weekId}`,
    title: `Padel Week of ${monday.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`,
    deadline: `${fmtDay(sunday)} · 6:00 PM ET`,
    closed: false,
    slots: [
      { id: "mon", date: monday.toISOString().slice(0, 10), label: fmtDay(monday), timeWindow: "8:00–9:30 PM", venue: "Padel Boston", capacity: 12 },
      { id: "thu", date: thursday.toISOString().slice(0, 10), label: fmtDay(thursday), timeWindow: "8:00–9:30 PM", venue: "Padel Boston", capacity: 12 },
    ],
  };
}

export function scopeKeyFor(clubSlug = DEFAULT_CLUB_SLUG, groupSlug = DEFAULT_GROUP_SLUG) {
  const c = String(clubSlug || DEFAULT_CLUB_SLUG).trim().toLowerCase();
  const g = String(groupSlug || DEFAULT_GROUP_SLUG).trim().toLowerCase();
  return `${c}__${g}`;
}

export async function signInWithEmailPassword(email, password) {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: String(email).trim(),
        password: String(password),
        returnSecureToken: true,
      }),
    }
  );
  const data = await res.json();
  if (!res.ok || !data.idToken || !data.refreshToken) {
    throw new Error(data?.error?.message || "Invalid email or password.");
  }
  const session = {
    email: String(data.email || email).toLowerCase(),
    localId: data.localId,
    refreshToken: data.refreshToken,
    savedAt: new Date().toISOString(),
  };
  const file = getSessionFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(session, null, 2), { mode: 0o600 });
  return { ...session, idToken: data.idToken };
}

async function exchangeRefreshToken(refreshToken) {
  const res = await fetch(
    `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    }
  );
  const data = await res.json();
  if (!res.ok || !data.id_token) {
    throw new Error("Saved session expired. Run `npm run login` inside `mcp/` again.");
  }
  return {
    idToken: data.id_token,
    refreshToken: data.refresh_token || refreshToken,
    localId: data.user_id,
  };
}

export async function getValidAuthSession() {
  if (process.env.PADELIST_REFRESH_TOKEN) {
    const refreshed = await exchangeRefreshToken(process.env.PADELIST_REFRESH_TOKEN);
    return {
      ...refreshed,
      email: (process.env.PADELIST_EMAIL || "").toLowerCase(),
    };
  }
  if (process.env.PADELIST_EMAIL && process.env.PADELIST_PASSWORD) {
    return signInWithEmailPassword(process.env.PADELIST_EMAIL, process.env.PADELIST_PASSWORD);
  }
  const file = getSessionFilePath();
  if (!fs.existsSync(file)) {
    throw new Error("Not signed in. Run `npm run login` inside `mcp/` in your terminal first.");
  }
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!stored?.refreshToken) {
    throw new Error("Invalid session file. Run `npm run login` inside `mcp/` again.");
  }
  const refreshed = await exchangeRefreshToken(stored.refreshToken);
  return {
    ...refreshed,
    email: String(stored.email || "").toLowerCase(),
  };
}

export async function loadClubContext({ clubSlug = DEFAULT_CLUB_SLUG, groupSlug = DEFAULT_GROUP_SLUG, force = false } = {}) {
  const auth = await getValidAuthSession();
  const key = scopeKeyFor(clubSlug, groupSlug);
  const cacheKey = `${key}::${auth.email || auth.localId}`;
  const cached = !force ? contextCache.get(cacheKey) : null;
  if (cached && Date.now() - cached.savedAt < CONTEXT_CACHE_TTL_MS) {
    reportMcpReads(auth, clubSlug, {}, 1);
    return cached.value;
  }
  consumeDailyRefreshQuota();
  const readCounts = {};
  const clubUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/(default)/documents/clubs/${encodeURIComponent(key)}`;

  let clubRes = await fetch(clubUrl, {
    headers: { Authorization: `Bearer ${auth.idToken}` },
  });
  if (!clubRes.ok && groupSlug === "padelist") {
    const fallbackUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID
    )}/databases/(default)/documents/clubs/${encodeURIComponent(clubSlug)}`;
    clubRes = await fetch(fallbackUrl, {
      headers: { Authorization: `Bearer ${auth.idToken}` },
    });
  }
  if (!clubRes.ok) {
    throw new Error(`Could not load club "${clubSlug}" (HTTP ${clubRes.status}).`);
  }
  const clubDoc = await clubRes.json();
  readCounts.mcp_clubs = 1;
  const payloadStr = clubDoc?.fields?.payload?.stringValue;
  if (!payloadStr) {
    throw new Error(`Club "${clubSlug}" has no data.`);
  }
  const club = JSON.parse(payloadStr);
  const members = (club.members || []).filter((m) => m.status === "active");
  const me = members.find(
    (m) =>
      (auth.email && String(m.email || "").toLowerCase() === auth.email) ||
      (auth.localId && String(m.id || "") === auth.localId)
  );
  if (!me) {
    throw new Error("Access denied: your account is not an approved active member of this club.");
  }

  let activePoll = club.activePoll;
  if (activePoll === undefined) {
    const pubUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID
    )}/databases/(default)/documents/club_public/${encodeURIComponent(key)}`;
    let pubRes = await fetch(pubUrl, {
      headers: { Authorization: `Bearer ${auth.idToken}` },
    }).catch(() => null);
    if ((!pubRes || !pubRes.ok) && groupSlug === "padelist") {
      pubRes = await fetch(
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
          FIREBASE_PROJECT_ID
        )}/databases/(default)/documents/club_public/${encodeURIComponent(clubSlug)}`,
        { headers: { Authorization: `Bearer ${auth.idToken}` } }
      ).catch(() => null);
    }
    let hasPublicPoll = false;
    if (pubRes?.ok) {
      readCounts.mcp_club_public = 1;
      const pubDoc = await pubRes.json();
      hasPublicPoll = Boolean(pubDoc?.fields && "activePollJson" in pubDoc.fields);
      const raw = pubDoc?.fields?.activePollJson?.stringValue;
      if (raw) {
        try {
          activePoll = JSON.parse(raw);
        } catch {
          activePoll = null;
        }
      }
    }
    if (!activePoll && !hasPublicPoll) {
      activePoll = defaultPollConfig();
    }
  }
  const extraPolls = Array.isArray(club.extraPolls) ? club.extraPolls : [];
  const allOpenPolls = [activePoll, ...extraPolls].filter(Boolean);
  const openPollIds = Array.from(new Set(allOpenPolls.map((p) => String(p.id))));

  let pollResponses = [];
  if (openPollIds.length > 0) {
    const queryUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID
    )}/databases/(default)/documents:runQuery`;
    const where =
      openPollIds.length === 1
        ? {
            fieldFilter: {
              field: { fieldPath: "pollId" },
              op: "EQUAL",
              value: { stringValue: openPollIds[0] },
            },
          }
        : {
            fieldFilter: {
              field: { fieldPath: "pollId" },
              op: "IN",
              value: { arrayValue: { values: openPollIds.slice(0, 10).map((id) => ({ stringValue: id })) } },
            },
          };
    const respRes = await fetch(queryUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "poll_responses" }],
          where,
          limit: 200,
        },
      }),
    }).catch(() => null);
    if (respRes?.ok) {
      const rows = await respRes.json();
      const docs = Array.isArray(rows) ? rows.map((r) => r?.document).filter(Boolean) : [];
      readCounts.mcp_poll_responses = Math.max(1, docs.length);
      pollResponses = docs
        .map((d) => {
          const f = d.fields || {};
          let choices = {};
          let slotTimestamps = {};
          try {
            choices = JSON.parse((f.choicesJson || f.choices)?.stringValue || "{}");
          } catch {}
          try {
            slotTimestamps = JSON.parse((f.slotTimestampsJson || f.slotTimestamps)?.stringValue || "{}");
          } catch {}
          return {
            pollId: f.pollId?.stringValue || "",
            club: f.club?.stringValue || DEFAULT_CLUB_SLUG,
            voterToken: f.voterToken?.stringValue || "",
            voterName: f.voterName?.stringValue || "",
            voterPhone: f.voterPhone?.stringValue || "",
            choices,
            slotTimestamps,
            updatedAt: f.updatedAt?.stringValue || "",
          };
        })
        .filter((r) => openPollIds.includes(r.pollId) && (r.club === key || (groupSlug === "padelist" && r.club === clubSlug)));
    }
  }

  // Strip private/sensitive fields before exposing to MCP tools
  const safeMembers = members.map((m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    level: m.level,
  }));

  const result = {
    clubSlug,
    groupSlug,
    me: { id: me.id, name: me.name, role: me.role, level: me.level },
    members: safeMembers,
    games: club.games || [],
    entries: club.entries || [],
    matchLogs: club.matchLogs || [],
    activePoll: activePoll || null,
    extraPolls,
    pollResponses,
    pollLineups: club.pollLineups || [],
  };
  contextCache.set(cacheKey, { savedAt: Date.now(), value: result });
  reportMcpReads(auth, clubSlug, readCounts, 0);
  return result;
}

export async function submitPollVote({
  clubSlug = DEFAULT_CLUB_SLUG,
  groupSlug = DEFAULT_GROUP_SLUG,
  pollId: requestedPollId,
  votes,
} = {}) {
  const auth = await getValidAuthSession();
  const ctx = await loadClubContext({ clubSlug, groupSlug });
  const allOpen = [ctx.activePoll, ...(ctx.extraPolls || [])].filter(Boolean);
  const poll = requestedPollId
    ? allOpen.find((p) => p.id === requestedPollId)
    : ctx.activePoll || allOpen[0];
  if (!poll || !poll.id) {
    throw new Error(requestedPollId ? `Open poll "${requestedPollId}" not found.` : "No active weekly poll right now.");
  }
  if (poll.closed) {
    throw new Error("This weekly poll is already closed.");
  }

  const key = scopeKeyFor(clubSlug, groupSlug);
  const pollId = String(poll.id);
  const validSlotIds = new Set((poll.slots || []).map((s) => s.id));
  for (const slotId of Object.keys(votes || {})) {
    if (!validSlotIds.has(slotId)) {
      throw new Error(`Unknown poll slot "${slotId}". Valid slots: ${Array.from(validSlotIds).join(", ")}`);
    }
  }

  const existing = (ctx.pollResponses || []).find(
    (r) =>
      r.pollId === pollId &&
      String(r.voterName || "").trim().toLowerCase() === String(ctx.me.name || "").trim().toLowerCase()
  );
  const voterToken =
    existing?.voterToken ||
    `mcp_${String(ctx.me.id || auth.localId || "player").replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const docId = `${pollId}__${voterToken}`;
  const ts = new Date().toISOString();

  const mergedChoices = { ...(existing?.choices || {}) };
  const mergedTs = { ...(existing?.slotTimestamps || {}) };
  for (const [slotId, ans] of Object.entries(votes || {})) {
    if (mergedChoices[slotId] !== ans) {
      mergedTs[slotId] = ts;
    } else if (!mergedTs[slotId]) {
      mergedTs[slotId] = ts;
    }
    mergedChoices[slotId] = ans;
  }

  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${auth.idToken}`,
  };
  const pingUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/(default)/documents/poll_pings/${encodeURIComponent(docId)}`;
  const respUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/(default)/documents/poll_responses/${encodeURIComponent(docId)}`;

  const [pingRes, respRes] = await Promise.all([
    fetch(pingUrl, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        fields: {
          pollId: { stringValue: pollId },
          club: { stringValue: key },
          voterToken: { stringValue: voterToken },
          choicesJson: { stringValue: JSON.stringify(mergedChoices) },
          slotTimestampsJson: { stringValue: JSON.stringify(mergedTs) },
          updatedAt: { stringValue: ts },
        },
      }),
    }),
    fetch(respUrl, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        fields: {
          pollId: { stringValue: pollId },
          club: { stringValue: key },
          voterToken: { stringValue: voterToken },
          voterName: { stringValue: ctx.me.name },
          voterPhone: { stringValue: "" },
          choicesJson: { stringValue: JSON.stringify(mergedChoices) },
          slotTimestampsJson: { stringValue: JSON.stringify(mergedTs) },
          respondedAt: { stringValue: existing?.updatedAt || ts },
          updatedAt: { stringValue: ts },
        },
      }),
    }),
  ]);

  if (!respRes.ok) {
    throw new Error(`Could not save poll vote (HTTP ${respRes.status}).`);
  }
  if (!pingRes.ok) {
    throw new Error(`Could not save poll ping (HTTP ${pingRes.status}).`);
  }
  contextCache.clear();

  return {
    pollId,
    title: poll.title,
    voterName: ctx.me.name,
    choices: mergedChoices,
    updatedAt: ts,
  };
}

export async function updateLineupReplacement({
  clubSlug = DEFAULT_CLUB_SLUG,
  groupSlug = DEFAULT_GROUP_SLUG,
  slotId,
  cancel = false,
  reason = "",
} = {}) {
  const auth = await getValidAuthSession();
  const key = scopeKeyFor(clubSlug, groupSlug);
  const clubUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/(default)/documents/clubs/${encodeURIComponent(key)}`;

  for (let attempt = 0; attempt < 3; attempt++) {
    const getRes = await fetch(clubUrl, {
      headers: { Authorization: `Bearer ${auth.idToken}` },
    });
    if (!getRes.ok) {
      throw new Error(`Could not load club "${clubSlug}" (HTTP ${getRes.status}).`);
    }
    const clubDoc = await getRes.json();
    const updateTime = clubDoc?.updateTime;
    const payloadStr = clubDoc?.fields?.payload?.stringValue;
    if (!payloadStr || !updateTime) {
      throw new Error(`Club "${clubSlug}" has no data.`);
    }
    const club = JSON.parse(payloadStr);
    const members = (club.members || []).filter((m) => m.status === "active");
    const me = members.find(
      (m) =>
        (auth.email && String(m.email || "").toLowerCase() === auth.email) ||
        (auth.localId && String(m.id || "") === auth.localId)
    );
    if (!me) {
      throw new Error("Access denied: your account is not an approved active member of this club.");
    }

    const lineups = club.pollLineups || [];
    const targetIdx = lineups.findIndex(
      (l) =>
        (!slotId || l.slotId === slotId) &&
        (l.courts || []).some((c) =>
          (c.players || []).some(
            (p) => String(p.name || "").trim().toLowerCase() === String(me.name || "").trim().toLowerCase()
          )
        )
    );
    if (targetIdx < 0) {
      throw new Error(
        slotId
          ? `You are not in a locked court for slot "${slotId}".`
          : "You are not currently assigned to any locked court lineup."
      );
    }

    const lineup = { ...lineups[targetIdx] };
    const matchedPlayer = (lineup.courts || [])
      .flatMap((c) => c.players || [])
      .find((p) => String(p.name || "").trim().toLowerCase() === String(me.name || "").trim().toLowerCase());
    const voterToken = matchedPlayer?.voterToken || `member:${me.id}`;
    const reqs = { ...(lineup.replacementRequests || {}) };

    if (cancel) {
      delete reqs[voterToken];
    } else {
      reqs[voterToken] = {
        voterToken,
        playerName: me.name,
        requestedAt: new Date().toISOString(),
        reason: String(reason || "").trim(),
      };
    }
    lineup.replacementRequests = reqs;
    club.pollLineups = lineups.map((l, idx) => (idx === targetIdx ? lineup : l));

    const patchUrl = `${clubUrl}?updateMask.fieldPaths=payload&currentDocument.updateTime=${encodeURIComponent(
      updateTime
    )}`;
    const patchRes = await fetch(patchUrl, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.idToken}`,
      },
      body: JSON.stringify({
        fields: {
          payload: { stringValue: JSON.stringify(club) },
        },
      }),
    });

    if (patchRes.status === 409 || patchRes.status === 412) {
      continue;
    }
    if (!patchRes.ok) {
      throw new Error(`Could not update replacement request (HTTP ${patchRes.status}).`);
    }
    contextCache.clear();

    return {
      slotId: lineup.slotId,
      slotLabel: lineup.slotLabel,
      playerName: me.name,
      status: cancel ? "canceled" : "requested",
      reason: cancel ? undefined : String(reason || "").trim() || undefined,
    };
  }
  throw new Error("Club lineup was updated concurrently. Please try again.");
}
