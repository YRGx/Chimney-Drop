import { DurableObject } from 'cloudflare:workers';

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const TOP = 100, RUN_LIFE = 3 * 3600e3;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    return env.BOARD.get(env.BOARD.idFromName('main')).fetch(req);
  },
};

export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.hits = new Map(); // address -> requests this minute; memory only, never stored
    this.sql.exec(`CREATE TABLE IF NOT EXISTS players(id TEXT PRIMARY KEY, name TEXT, tag TEXT UNIQUE, score INT, houses INT, at INT);
      CREATE INDEX IF NOT EXISTS by_score ON players(score DESC, at);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, at INT);`);
  }
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0]; }
  limited(req) {
    const now = Math.floor(Date.now() / 60000), ip = req.headers.get('cf-connecting-ip') || 'local';
    if (this.minute !== now) { this.minute = now; this.hits.clear(); }
    const n = (this.hits.get(ip) || 0) + 1; this.hits.set(ip, n); return n > 600;
  }
  board(id) {
    const rows = this.sql.exec('SELECT id,name,score,houses FROM players ORDER BY score DESC, at LIMIT ?', TOP).toArray();
    const me = id && this.one('SELECT name,score,at FROM players WHERE id=?', id);
    return {
      top: rows.map(r => ({ name: r.name, score: r.score, houses: r.houses, me: r.id === id })),
      players: this.one('SELECT COUNT(*) n FROM players').n,
      me: me ? { name: me.name, score: me.score, rank: 1 + this.one('SELECT COUNT(*) n FROM players WHERE score>? OR (score=? AND at<?)', me.score, me.score, me.at).n } : null,
    };
  }
  async fetch(req) {
    if (this.limited(req)) return json({ error: 'Too many tries. Wait a minute.' }, 429);
    const path = new URL(req.url).pathname, now = Date.now();
    if (path === '/api/board' && req.method === 'GET') return json(this.board(req.headers.get('x-player')));
    if (req.method !== 'POST') return json({ error: 'Not found' }, 404);
    if (path === '/api/run') {
      this.sql.exec('DELETE FROM runs WHERE at<?', now - RUN_LIFE);
      const id = crypto.randomUUID(); this.sql.exec('INSERT INTO runs VALUES(?,?)', id, now); return json({ run: id });
    }
    let b; try { b = JSON.parse((await req.text()).slice(0, 2000)); } catch { b = null; }
    if (!b || typeof b !== 'object') return json({ error: 'Bad request' }, 400);
    if (path === '/api/remove') { // owner only: POST {name} with the ADMIN_KEY secret
      if (!this.env.ADMIN_KEY || req.headers.get('x-admin') !== this.env.ADMIN_KEY) return json({ error: 'Not found' }, 404);
      return json({ removed: this.sql.exec('DELETE FROM players WHERE tag=? RETURNING id', String(b.name).toLowerCase()).toArray().length });
    }
    if (path !== '/api/score') return json({ error: 'Not found' }, 404);

    const name = String(b.name ?? '').trim().replace(/\s+/g, ' '), id = String(b.player ?? '');
    if (!/^[0-9a-f-]{36}$/.test(id)) return json({ error: 'Bad request' }, 400);
    if (!/^(@\w{1,15}|[\p{L}\p{N}](?:[\p{L}\p{N} _.-]{0,18}[\p{L}\p{N}_.])?)$/u.test(name))
      return json({ error: 'Use 1 to 20 letters or numbers, or an X @username.', field: 'name' }, 400);
    const { score, houses, secs } = b, run = this.one('SELECT at FROM runs WHERE id=?', String(b.run));
    // A run must have really started here, lasted as long as it claims, and score what the game can score.
    // This stops casual cheating, not a determined one.
    const ok = run && [score, houses].every(n => Number.isInteger(n) && n >= 0) && Number.isFinite(secs) &&
      score > 0 && score >= houses && score <= houses * 2 && houses <= secs * 1.4 + 3 && secs <= (now - run.at) / 1000 + 2;
    if (!ok) return json({ error: "That run couldn't be checked, so it wasn't saved." }, 422);
    const tag = name.toLowerCase(), owner = this.one('SELECT id FROM players WHERE tag=?', tag);
    if (owner && owner.id !== id) return json({ error: 'That name is taken. Try another.', field: 'name' }, 409);
    this.sql.exec('DELETE FROM runs WHERE id=?', String(b.run));
    const old = this.one('SELECT score FROM players WHERE id=?', id);
    if (!old) this.sql.exec('INSERT INTO players VALUES(?,?,?,?,?,?)', id, name, tag, score, houses, now);
    else {
      this.sql.exec('UPDATE players SET name=?,tag=? WHERE id=?', name, tag, id);
      if (score > old.score) this.sql.exec('UPDATE players SET score=?,houses=?,at=? WHERE id=?', score, houses, now, id);
    }
    return json(this.board(id));
  }
}
