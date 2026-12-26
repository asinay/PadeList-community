import { z } from "zod";

const norm = (v) => String(v || "").trim().toLowerCase();
const last10 = (v) => String(v || "").replace(/\D/g, "").slice(-10);

export function dedupeAndQueueSlot(entries, slotId, capacity) {
  const deduped = new Map();
  for (const e of entries || []) {
    const p = e.voterPhone ? last10(e.voterPhone) : "";
    const n = e.voterName ? norm(e.voterName) : "";
    const key = p ? `p:${p}` : n ? `n:${n}` : `t:${e.voterToken}`;
    const prev = deduped.get(key);
    if (!prev || (e.updatedAt || "") >= (prev.updatedAt || "")) {
      deduped.set(key, e);
    }
  }
  const unique = Array.from(deduped.values());
  const inList = unique
    .filter((e) => e.choices?.[slotId] === "in")
    .sort((a, b) =>
      (a.slotTimestamps?.[slotId] || a.updatedAt || "").localeCompare(
        b.slotTimestamps?.[slotId] || b.updatedAt || ""
      )
    );
  return {
    confirmed: inList.slice(0, Math.max(1, capacity)),
    waitlist: inList.slice(Math.max(1, capacity)),
    maybe: unique.filter((e) => e.choices?.[slotId] === "maybe"),
    out: unique.filter((e) => e.choices?.[slotId] === "out"),
  };
}

function playerInTeam(team, member) {
  const mId = String(member.id || "");
  const mName = norm(member.name);
  return (team || []).some(
    (p) => (p.id && mId && String(p.id) === mId) || (p.name && mName && norm(p.name) === mName)
  );
}

export function computeStats(member, matches) {
  const confirmed = (matches || [])
    .filter((m) => m.status === "confirmed")
    .filter((m) => playerInTeam(m.team_a, member) || playerInTeam(m.team_b, member))
    .sort((a, b) => String(a.played_at || "").localeCompare(String(b.played_at || "")));

  let wins = 0;
  let losses = 0;
  let draws = 0;
  let setsWon = 0;
  let setsLost = 0;
  let tiebreaksWon = 0;
  let tiebreaksPlayed = 0;
  let comebacks = 0;
  const partnerMap = new Map();
  const rivalMap = new Map();
  const recentForm = [];

  for (const m of confirmed) {
    const onA = playerInTeam(m.team_a, member);
    const myTeam = onA ? m.team_a : m.team_b;
    const oppTeam = onA ? m.team_b : m.team_a;
    const isDraw = m.winner === "draw";
    const won = !isDraw && ((onA && m.winner === "team_a") || (!onA && m.winner === "team_b"));
    if (won) wins++;
    else if (isDraw) draws++;
    else losses++;

    recentForm.push({ date: m.played_at, result: isDraw ? "D" : won ? "W" : "L", score: m.score_text });

    const sets = m.sets || [];
    for (let i = 0; i < sets.length; i++) {
      const s = sets[i];
      const myG = onA ? s.a : s.b;
      const oppG = onA ? s.b : s.a;
      const setWon = myG > oppG;
      if (setWon) setsWon++;
      else setsLost++;
      const isSuper = Boolean(s.is_super_tiebreak || (i >= 2 && (s.a >= 10 || s.b >= 10)));
      if ((s.a === 7 && s.b === 6) || (s.a === 6 && s.b === 7) || isSuper) {
        tiebreaksPlayed++;
        if (setWon) tiebreaksWon++;
      }
    }
    if (sets.length >= 2) {
      const s1My = onA ? sets[0].a : sets[0].b;
      const s1Opp = onA ? sets[0].b : sets[0].a;
      if (s1My < s1Opp && won) comebacks++;
    }

    for (const p of myTeam) {
      if ((p.id && String(p.id) === String(member.id)) || norm(p.name) === norm(member.name)) continue;
      const k = p.id ? String(p.id) : norm(p.name);
      const cur = partnerMap.get(k) || { name: p.name, wins: 0, losses: 0 };
      if (won) cur.wins++;
      else if (!isDraw) cur.losses++;
      partnerMap.set(k, cur);
    }
    for (const p of oppTeam) {
      const k = p.id ? String(p.id) : norm(p.name);
      const cur = rivalMap.get(k) || { name: p.name, wins: 0, losses: 0 };
      if (won) cur.wins++;
      else if (!isDraw) cur.losses++;
      rivalMap.set(k, cur);
    }
  }

  const played = wins + losses + draws;
  const bestPartner = [...partnerMap.values()].sort((a, b) => b.wins - a.wins)[0] || null;
  const topRival = [...rivalMap.values()].sort((a, b) => b.wins + b.losses - (a.wins + a.losses))[0] || null;

  return {
    player: member.name,
    level: member.level,
    played,
    wins,
    losses,
    draws,
    winRatePct: played >= 3 ? Math.round((wins / played) * 100) : null,
    setsWon,
    setsLost,
    tiebreakRecord: tiebreaksPlayed ? `${tiebreaksWon}-${tiebreaksPlayed - tiebreaksWon}` : null,
    comebacks,
    bestPartner,
    topRival,
    recentForm: recentForm.slice(-5),
  };
}

export function computeHeadToHeadStats(playerA, playerB, matches) {
  const confirmed = (matches || [])
    .filter((m) => m.status === "confirmed")
    .sort((a, b) => String(b.played_at || "").localeCompare(String(a.played_at || "")));

  let againstWins = 0;
  let againstLosses = 0;
  let againstDraws = 0;
  let togetherWins = 0;
  let togetherLosses = 0;
  let togetherDraws = 0;
  const recentShared = [];

  for (const m of confirmed) {
    const aOnA = playerInTeam(m.team_a, playerA);
    const aOnB = playerInTeam(m.team_b, playerA);
    const bOnA = playerInTeam(m.team_a, playerB);
    const bOnB = playerInTeam(m.team_b, playerB);
    if ((!aOnA && !aOnB) || (!bOnA && !bOnB)) continue;

    const isDraw = m.winner === "draw";
    const aWon = !isDraw && ((aOnA && m.winner === "team_a") || (aOnB && m.winner === "team_b"));
    const outcome = isDraw ? "D" : aWon ? "W" : "L";

    if ((aOnA && bOnA) || (aOnB && bOnB)) {
      if (isDraw) togetherDraws++;
      else if (aWon) togetherWins++;
      else togetherLosses++;
      recentShared.push({ date: m.played_at, mode: "partners", outcome, score: m.score_text });
    } else {
      if (isDraw) againstDraws++;
      else if (aWon) againstWins++;
      else againstLosses++;
      recentShared.push({ date: m.played_at, mode: "opponents", outcome, score: m.score_text });
    }
  }

  return {
    playerA: playerA.name,
    playerB: playerB.name,
    opponents: { wins: againstWins, losses: againstLosses, draws: againstDraws },
    partners: { wins: togetherWins, losses: togetherLosses, draws: togetherDraws },
    recentShared: recentShared.slice(0, 5),
  };
}

function resolveMemberByName(members, query) {
  const q = norm(query);
  if (!q) return { match: null, ambiguous: [] };
  const exact = members.filter((m) => norm(m.name) === q);
  if (exact.length === 1) return { match: exact[0], ambiguous: [] };
  const starts = members.filter((m) => norm(m.name).startsWith(q));
  if (starts.length === 1) return { match: starts[0], ambiguous: [] };
  if (starts.length > 1) return { match: null, ambiguous: starts.map((m) => m.name) };
  const includes = members.filter((m) => norm(m.name).includes(q));
  if (includes.length === 1) return { match: includes[0], ambiguous: [] };
  if (includes.length > 1) return { match: null, ambiguous: includes.map((m) => m.name) };
  return { match: null, ambiguous: [] };
}

export function registerPadeListTools(server, getContext, actions = {}) {
  server.tool(
    "get_my_upcoming_games",
    "Get your upcoming locked court lineups and scheduled pickup games.",
    {
      clubSlug: z.string().optional().describe("Optional club slug (defaults to PADELIST_CLUB or padel-boston)"),
      groupSlug: z.string().optional().describe("Optional group slug (defaults to PADELIST_GROUP or padelist)"),
      includeAllClubGames: z.boolean().optional().describe("Set true to include all club courts/games, not just yours (default false)"),
    },
    async ({ clubSlug, groupSlug, includeAllClubGames = false }) => {
      const ctx = await getContext({ clubSlug, groupSlug });
      const nowMs = Date.now();
      const upcomingGames = (ctx.games || [])
        .filter((g) => ["booked", "proposed"].includes(g.status) && Date.parse(g.end || g.start) >= nowMs - 3600000)
        .map((g) => {
          const myEntry = (ctx.entries || []).find(
            (e) => e.game === g.id && e.member === ctx.me.id && ["confirmed", "offered", "waitlist", "interest"].includes(e.status)
          );
          return {
            id: g.id,
            title: g.title,
            status: g.status,
            myStatus: myEntry?.status || null,
            start: g.start,
            end: g.end,
            venue: g.venue,
            court: g.court || null,
            players: (ctx.entries || [])
              .filter((e) => e.game === g.id && e.status === "confirmed")
              .map((e) => ctx.members.find((m) => m.id === e.member)?.name || "Member"),
          };
        })
        .filter((g) => includeAllClubGames || Boolean(g.myStatus));

      const lineups = (ctx.pollLineups || [])
        .map((l) => {
          const mappedCourts = (l.courts || [])
            .filter((c) => c.players?.length)
            .map((c) => ({
              courtNumber: c.courtNumber,
              includesMe: c.players.some((p) => norm(p.name) === norm(ctx.me.name)),
              players: c.players.map((p) => p.name),
            }));
          const waitlist = (l.waitlist || []).map((w) => w.name);
          const onWaitlist = waitlist.some((wName) => norm(wName) === norm(ctx.me.name));
          const courts = includeAllClubGames ? mappedCourts : mappedCourts.filter((c) => c.includesMe);
          return {
            slotLabel: l.slotLabel,
            timeWindow: l.timeWindow,
            venue: l.venue,
            courts,
            ...(onWaitlist ? { onWaitlist: true } : {}),
            ...(includeAllClubGames || onWaitlist ? { waitlist } : {}),
          };
        })
        .filter((l) => includeAllClubGames || l.courts.length > 0 || l.onWaitlist);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ me: ctx.me.name, lineups, upcomingGames }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    "get_weekly_poll",
    "Get the active Weekly Poll slots, confirmed/waitlist counts, and whether you have voted.",
    {
      clubSlug: z.string().optional().describe("Optional club slug (defaults to PADELIST_CLUB or padel-boston)"),
      groupSlug: z.string().optional().describe("Optional group slug (defaults to PADELIST_GROUP or padelist)"),
    },
    async ({ clubSlug, groupSlug }) => {
      const ctx = await getContext({ clubSlug, groupSlug });
      const allOpen = [ctx.activePoll, ...(ctx.extraPolls || [])].filter(Boolean);
      if (!allOpen.length) {
        return { content: [{ type: "text", text: "No active weekly poll right now." }] };
      }
      const formatPoll = (p) => {
        const resps = (ctx.pollResponses || []).filter((r) => !r.pollId || r.pollId === p.id);
        const myVote = resps.find((r) => norm(r.voterName) === norm(ctx.me.name));
        return {
          pollId: p.id,
          title: p.title,
          closed: !!p.closed,
          deadline: p.deadline || null,
          myVoted: Boolean(myVote),
          slots: (p.slots || []).map((s) => {
            const q = dedupeAndQueueSlot(resps, s.id, s.capacity || 12);
            return {
              id: s.id,
              label: s.label,
              timeWindow: s.timeWindow,
              capacity: s.capacity || 12,
              myAnswer: myVote?.choices?.[s.id] || null,
              confirmedCount: q.confirmed.length,
              waitlistCount: q.waitlist.length,
              maybeCount: q.maybe.length,
              confirmedPlayers: q.confirmed.map((r) => r.voterName),
              waitlistPlayers: q.waitlist.map((r) => r.voterName),
            };
          }),
        };
      };
      const primary = formatPoll(allOpen[0]);
      const extraPolls = allOpen.slice(1).map(formatPoll);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              extraPolls.length ? { ...primary, extraPolls } : primary,
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    "get_player_stats",
    "Get W-L record, recent form, tiebreak clutch, comebacks, and top partner/rival for yourself or a club teammate.",
    {
      playerName: z.string().optional().describe("Player name (omit for your own stats)"),
      clubSlug: z.string().optional().describe("Optional club slug"),
      groupSlug: z.string().optional().describe("Optional group slug"),
    },
    async ({ playerName, clubSlug, groupSlug }) => {
      const ctx = await getContext({ clubSlug, groupSlug });
      let target = ctx.me;
      if (playerName) {
        const res = resolveMemberByName(ctx.members, playerName);
        if (res.ambiguous.length) {
          return {
            content: [
              {
                type: "text",
                text: `Multiple players match "${playerName}": ${res.ambiguous.join(", ")}. Please specify the full name.`,
              },
            ],
          };
        }
        target = res.match;
      }
      if (!target) {
        return { content: [{ type: "text", text: `Player "${playerName}" not found in ${ctx.clubSlug}.` }] };
      }
      const stats = computeStats(target, ctx.matchLogs);
      return { content: [{ type: "text", text: JSON.stringify(stats, null, 2) }] };
    }
  );

  server.tool(
    "get_head_to_head",
    "Compare Head-to-Head record (as opponents and as partners) between two players.",
    {
      opponentName: z.string().describe("Name of the player to compare against"),
      playerName: z.string().optional().describe("Optional first player (defaults to you)"),
      clubSlug: z.string().optional().describe("Optional club slug"),
      groupSlug: z.string().optional().describe("Optional group slug"),
    },
    async ({ opponentName, playerName, clubSlug, groupSlug }) => {
      const ctx = await getContext({ clubSlug, groupSlug });
      let playerA = ctx.me;
      if (playerName) {
        const resA = resolveMemberByName(ctx.members, playerName);
        if (resA.ambiguous.length) {
          return {
            content: [
              {
                type: "text",
                text: `Multiple players match "${playerName}": ${resA.ambiguous.join(", ")}. Please specify the full name.`,
              },
            ],
          };
        }
        playerA = resA.match;
      }
      const resB = resolveMemberByName(ctx.members, opponentName);
      if (resB.ambiguous.length) {
        return {
          content: [
            {
              type: "text",
              text: `Multiple players match "${opponentName}": ${resB.ambiguous.join(", ")}. Please specify the full name.`,
            },
          ],
        };
      }
      const playerB = resB.match;
      if (!playerA || !playerB) {
        return { content: [{ type: "text", text: "Could not find one or both players in the club." }] };
      }
      const h2h = computeHeadToHeadStats(playerA, playerB, ctx.matchLogs);
      return { content: [{ type: "text", text: JSON.stringify(h2h, null, 2) }] };
    }
  );

  server.tool(
    "respond_to_poll",
    "Submit your Weekly Poll vote for specific slot IDs. GUARDRAIL: Never guess or auto-vote 'in' for all slots. Only set confirmedWithUser=true after checking the user's calendar or receiving their explicit per-slot availability.",
    {
      votes: z
        .record(z.string(), z.enum(["in", "maybe", "out"]))
        .describe("Map of poll slotId to 'in', 'maybe', or 'out'"),
      confirmedWithUser: z
        .boolean()
        .describe("Must be true only after the user explicitly confirmed their availability for these slots"),
      pollId: z.string().optional().describe("Optional pollId when multiple polls are open (defaults to primary active poll)"),
      clubSlug: z.string().optional().describe("Optional club slug"),
      groupSlug: z.string().optional().describe("Optional group slug"),
    },
    async ({ votes, confirmedWithUser, pollId, clubSlug, groupSlug }) => {
      if (!confirmedWithUser) {
        return {
          content: [
            {
              type: "text",
              text: "Action paused: please confirm your exact slot-by-slot availability with the user (or check their calendar first) before submitting a poll vote.",
            },
          ],
        };
      }
      if (!votes || Object.keys(votes).length === 0) {
        return {
          content: [{ type: "text", text: "Please provide at least one slotId in `votes`." }],
        };
      }
      if (!actions.submitPollVote) {
        throw new Error("Poll voting handler is not configured.");
      }
      const res = await actions.submitPollVote({ clubSlug, groupSlug, pollId, votes });
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.tool(
    "request_replacement",
    "Request (or cancel) a replacement for your spot in a locked court lineup. Keeps your spot visible to Captains until replaced.",
    {
      slotId: z.string().optional().describe("Optional poll slotId (auto-detects your locked court if omitted)"),
      reason: z.string().max(200).optional().describe("Optional brief reason for needing a replacement"),
      cancel: z.boolean().optional().describe("Set true to cancel an existing replacement request (default false)"),
      confirmedWithUser: z
        .boolean()
        .describe("Must be true only after the user explicitly confirmed they want to request or cancel a replacement"),
      clubSlug: z.string().optional().describe("Optional club slug"),
      groupSlug: z.string().optional().describe("Optional group slug"),
    },
    async ({ slotId, reason, cancel = false, confirmedWithUser, clubSlug, groupSlug }) => {
      if (!confirmedWithUser) {
        return {
          content: [
            {
              type: "text",
              text: "Action paused: please confirm with the user before requesting or canceling a court replacement.",
            },
          ],
        };
      }
      if (!actions.updateLineupReplacement) {
        throw new Error("Replacement handler is not configured.");
      }
      const res = await actions.updateLineupReplacement({ clubSlug, groupSlug, slotId, cancel, reason });
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.tool(
    "report_bug_or_feature",
    "Prepare or submit a bug report or feature request to the public PadeList-community GitHub repository.",
    {
      kind: z.enum(["bug", "feature"]).describe("Report type: bug or feature"),
      title: z.string().min(3).max(150).describe("Short summary title"),
      description: z.string().min(5).max(3000).describe("Details, steps to reproduce (for bugs), or proposed behavior (for features)"),
      clubSlug: z.string().optional().describe("Optional club slug context"),
    },
    async ({ kind, title, description, clubSlug }) => {
      const repo = "asinay/PadeList-community";
      const label = kind === "bug" ? "bug" : "enhancement";
      const prefix = kind === "bug" ? "[Bug]" : "[Feature]";
      const fullTitle = title.startsWith("[") ? title : `${prefix} ${title}`;
      const body = [
        `### ${kind === "bug" ? "Bug Report" : "Feature Request"}`,
        "",
        description.trim(),
        "",
        "---",
        `Reported via PadeList MCP${clubSlug ? ` (club: ${clubSlug})` : ""}`,
      ].join("\n");

      const token = process.env.PADELIST_GITHUB_TOKEN || process.env.GITHUB_TOKEN || "";
      if (token) {
        try {
          const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
            method: "POST",
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${token}`,
              "User-Agent": "padelist-mcp",
            },
            body: JSON.stringify({ title: fullTitle, body, labels: [label] }),
          });
          if (res.ok) {
            const created = await res.json();
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      submitted: true,
                      issueNumber: created.number,
                      url: created.html_url,
                      title: created.title,
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }
        } catch {}
      }

      const params = new URLSearchParams({
        title: fullTitle,
        body,
        labels: label,
      });
      const issueUrl = `https://github.com/${repo}/issues/new?${params.toString()}`;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                submitted: false,
                actionRequired: "Open the pre-filled GitHub link below to submit the issue in one click (or set GITHUB_TOKEN in MCP env to auto-submit).",
                issueUrl,
                title: fullTitle,
                label,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );
}
