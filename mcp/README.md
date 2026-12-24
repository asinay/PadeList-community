# PadeList MCP

Connect your AI assistant (Claude Desktop, Cursor, Antigravity, Gemini CLI, etc.) to your **PadeList** club — **stays 100% on Firebase's free Spark plan** (no Blaze / Cloud Functions required).

> **Architecture note:** This folder (`mcp/`) is completely isolated from the web app. To remove it, delete `mcp/`. To migrate to Firebase Blaze / Cloud Run later, swap `StdioServerTransport` in `src/index.mjs` for `StreamableHTTPServerTransport` while keeping `src/tools.mjs` unchanged.

## Prerequisites
- **Node.js >= 20** (check with `node -v`)
- **Git**

## 1. Install & Sign In (2 minutes)

Clone the public community repo (or ask your AI assistant to set it up from this guide):

```bash
git clone https://github.com/asinay/PadeList-community.git
cd PadeList-community/mcp
npm install
npm run login
```

Enter your PadeList email and password once. Your refresh token is saved locally in `~/.padelist-mcp/session.json` (`0600`). To switch accounts later, re-run `npm run login`.

*(If you normally sign in with Google, set a password once via PadeList's **Forgot password** link on `/login` so you can sign in from the CLI.)*

## 2. Add to Your AI Client

Add this to your MCP config (e.g., Claude Desktop `claude_desktop_config.json`, Cursor `.cursor/mcp.json`, or Antigravity `mcp_config.json`):

```json
{
  "mcpServers": {
    "padelist": {
      "command": "node",
      "args": ["/ABS/PATH/TO/PadeList-community/mcp/src/index.mjs"],
      "env": {
        "PADELIST_CLUB": "padel-boston",
        "PADELIST_GROUP": "padelist"
      }
    }
  }
}
```

- **`PADELIST_CLUB`**: Your club slug from the URL (defaults to `"padel-boston"`).
- **`PADELIST_GROUP`**: Your group slug from the URL (defaults to `"padelist"`).
- **`PADELIST_NO_TELEMETRY`**: Optional — set `"1"` to opt out of aggregate Firestore read-count telemetry.
- **Rate limits:** Tool data is cached for 2 minutes and capped at 60 live refreshes/day (`~/.padelist-mcp/usage.json`) to protect your club's free Firestore quota.
- **Windows paths:** Use forward slashes (`"C:/path/to/PadeList-community/mcp/src/index.mjs"`) or escaped backslashes (`"C:\\\\path\\\\..."`) in JSON.

## 3. Verify & Test

1. Run the local unit tests inside `mcp/`:
   ```bash
   npm test
   ```
2. Restart your AI client so it reloads the MCP config.
3. Try these prompts:
   - *"What are my upcoming PadeList games?"*
   - *"What's on the weekly poll right now?"*
   - *"Show my PadeList stats and my head-to-head against [teammate]."*
   - *"Report a feature request to the PadeList community repo."*

## 4. Available Tools
- **`get_my_upcoming_games`** — Your upcoming locked court lineups and pickup games (pass `includeAllClubGames: true` for all club courts).
- **`get_weekly_poll`** — Active Weekly Poll slots, confirmed/waitlist counts, and your vote status.
- **`respond_to_poll`** — Vote `'in'`, `'maybe'`, or `'out'` on specific poll slots (requires explicit user confirmation; preserves queue-order timestamps).
- **`request_replacement`** — Request or cancel a replacement on your locked court lineup (uses optimistic concurrency so Captain edits are never overwritten).
- **`get_player_stats`** — Confirmed W–L, recent form, tiebreak clutch, comebacks, top partner, and rival.
- **`get_head_to_head`** — Opponents & partners W–L–D record + recent shared matches.
- **`report_bug_or_feature`** — Submit a bug report or feature request to `asinay/PadeList-community` (auto-creates via `GITHUB_TOKEN` if set, or returns a 1-click pre-filled GitHub issue URL).
