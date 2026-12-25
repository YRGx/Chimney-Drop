# Chimney-Drop

`public/index.html` is the whole game. `src/worker.js` is the shared leaderboard (Cloudflare Worker with a Durable Object).

- Run locally: `npx wrangler@4 dev`
- Put it online: `npx wrangler@4 deploy`
- Remove a name: set a secret with `npx wrangler@4 secret put ADMIN_KEY`, then
  `curl -X POST https://YOUR-ADDRESS/api/remove -H "x-admin: YOUR-KEY" -d '{"name":"the name"}'`

Opened anywhere else, the game shows only the scores saved on that device.
X usernames are typed in, not verified.
