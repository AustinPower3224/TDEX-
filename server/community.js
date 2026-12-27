import crypto from 'node:crypto';
import { dbGet, dbAll, dbRun, now } from './db.js';
import { config, chainById } from './config.js';
import { notifyCommunityRequest } from './telegram.js';

// Community takeovers / listing edits.
// A paid listing is permanent; if its team/community is gone, anyone can propose updated info.
// Nothing changes on the coin page until the admin approves the request from /admin.

const bad = (status, error) => Object.assign(new Error(error), { status });
const paidListingSql = `SELECT * FROM orders WHERE kind = 'info' AND chain = ? AND lower(token_address) = lower(?)
  AND paid_at IS NOT NULL AND status IN ('approved','started','live','done') ORDER BY paid_at DESC LIMIT 1`;
const REQUEST_KINDS = new Set(['takeover', 'edit']);
const TEXT_FIELDS = { description: 1000, website: 300, twitter: 300, telegram: 300 };
const MERGE_FIELDS = ['description', 'website', 'twitter', 'telegram', 'logo', 'banner'];
const URL_FIELDS = new Set(['website', 'twitter', 'telegram']);

const MIME = {
  'image/png': { ext: 'png', check: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  'image/jpeg': { ext: 'jpg', check: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', check: (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
};

const isHttpUrl = (v) => /^https?:\/\/[^\s<>"']+$/i.test(v);
const parseDetails = (row) => {
  let d = {};
  try { d = JSON.parse(row.details || '{}'); } catch { /* corrupt */ }
  return { fields: d.fields && typeof d.fields === 'object' ? d.fields : {}, reason: d.reason || '', contact: d.contact || '' };
};
const publicRequest = (row) => {
  const d = parseDetails(row);
  return {
    id: row.id, chain: row.chain, tokenAddress: row.token_address, symbol: row.symbol, name: row.name,
    kind: row.kind, status: row.status, details: d, note: row.note,
    createdAt: row.created_at, reviewedAt: row.reviewed_at,
  };
};

/** Only the fields a community request is allowed to replace, validated. Missing keys stay untouched. */
function proposedFields(body) {
  const out = {};
  const src = body && typeof body === 'object' ? body : {};
  for (const [key, max] of Object.entries(TEXT_FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(src, key) || src[key] === undefined) continue;
    const value = String(src[key] ?? '').trim().slice(0, max);
    if (URL_FIELDS.has(key) && value && !isHttpUrl(value)) {
      throw bad(400, `The ${key} link must start with http:// or https://.`);
    }
    out[key] = value;
  }
  return out;
}

export function registerCommunity(app) {
  const requireAdmin = (req) => {
    const key = req.headers['x-admin-key'];
    if (!config.adminKey || key !== config.adminKey) throw bad(403, 'Admin key required.');
  };

  // Public summary for a coin page (no request contents are exposed).
  app.get('/api/community/:chain/:address', async (req) => {
    const chain = chainById(req.params.chain);
    if (!chain) throw bad(400, 'Unsupported chain.');
    const address = String(req.params.address || '').trim();
    const rows = await dbAll(`SELECT status, kind, created_at, reviewed_at FROM community_requests
      WHERE chain = ? AND lower(token_address) = lower(?) ORDER BY created_at DESC LIMIT 50`, chain.id, address);
    const pending = rows.filter((r) => r.status === 'pending').length;
    const approved = rows.filter((r) => r.status === 'approved');
    const last = approved[0] || null;
    return {
      chain: chain.id,
      tokenAddress: address,
      pending,
      approvedCount: approved.length,
      lastApproved: last ? { at: last.reviewed_at, kind: last.kind } : null,
      lastRequestAt: rows[0]?.created_at || null,
    };
  });

  // Create a takeover / edit request. No login needed; a human reviews every request before it goes live.
  app.post('/api/community-requests', { config: { rateLimit: { max: 8, timeWindow: '10 minutes' } } }, async (req) => {
    const body = req.body || {};
    const chain = chainById(body.chain);
    if (!chain) throw bad(400, 'Unsupported chain.');
    const address = String(body.address || '').trim();
    if (!address) throw bad(400, 'Missing coin address.');
    const kind = String(body.kind || 'takeover');
    if (!REQUEST_KINDS.has(kind)) throw bad(400, 'Unknown request type.');

    const reason = String(body.reason ?? '').trim().slice(0, 500);
    if (reason.length < 10) throw bad(400, 'Tell us why in a few words (at least 10 characters).');
    const contact = String(body.contact ?? '').trim().slice(0, 200);
    const fields = proposedFields(body);

    const listing = await dbGet(paidListingSql, chain.id, address);
    if (!listing) throw bad(400, 'This coin does not have a paid listing yet. Only listed coins can be updated by the community.');

    if (kind === 'edit') {
      const cur = JSON.parse(listing.details || '{}');
      const changed = Object.keys(fields).some((k) => String(cur[k] ?? '') !== String(fields[k] ?? ''));
      if (!changed) throw bad(400, 'Nothing changed — edit at least one field (or pick "Community takeover" instead).');
    }

    // light anti-spam: a few open requests per coin and a daily cap per connection
    const open = await dbGet(`SELECT COUNT(*) AS n FROM community_requests WHERE chain = ? AND lower(token_address) = lower(?) AND status = 'pending'`, chain.id, listing.token_address);
    if (Number(open?.n || 0) >= 3) throw bad(429, 'This coin already has several requests waiting for review. Please try again later.');
    const ipHash = crypto.createHash('sha256').update(`${req.ip}|${config.sessionSecret}`).digest('hex').slice(0, 32);
    const mine = await dbGet('SELECT COUNT(*) AS n FROM community_requests WHERE ip_hash = ? AND created_at > ?', ipHash, now() - 24 * 60 * 60 * 1000);
    if (Number(mine?.n || 0) >= 8) throw bad(429, 'Too many requests from this connection today. Try again tomorrow.');

    const id = crypto.randomUUID();
    const ts = now();
    const details = { fields, reason, contact };
    await dbRun(`INSERT INTO community_requests (id, chain, token_address, symbol, name, kind, status, details, ip_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    id, chain.id, listing.token_address, listing.symbol || '', listing.name || '', kind, JSON.stringify(details), ipHash, ts);

    const row = await dbGet('SELECT * FROM community_requests WHERE id = ?', id);
    const out = publicRequest(row);
    // ping the admin chat so the request does not sit unseen (fire and forget)
    notifyCommunityRequest(out).catch(() => {});
    return out;
  });

  // Optional logo / banner for a pending request (uploaded right after the request is created, same as checkout images).
  app.post('/api/community-requests/:id/images/:kind', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const kind = req.params.kind;
    if (kind !== 'logo' && kind !== 'banner') throw bad(400, 'Unknown image kind.');
    const row = await dbGet('SELECT * FROM community_requests WHERE id = ?', req.params.id);
    if (!row) throw bad(404, 'Request not found.');
    if (row.status !== 'pending') throw bad(409, 'This request has already been reviewed.');
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const mime = MIME[type];
    if (!mime) throw bad(415, 'Image must be PNG, JPEG or WebP.');
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad(400, 'Empty image.');
    if (buf.length > config.maxUploadBytes[kind]) throw bad(413, `Image is too large (max ${Math.round(config.maxUploadBytes[kind] / 1024 / 1024)} MB).`);
    if (!mime.check(buf)) throw bad(415, 'File content does not match its type.');

    const name = `${kind}-c-${crypto.randomBytes(10).toString('hex')}.${mime.ext}`;
    await dbRun('INSERT OR REPLACE INTO uploads (name, content_type, bytes, created_at) VALUES (?, ?, ?, ?)',
      name, type, new Uint8Array(buf), now());
    const details = parseDetails(row);
    details.fields[kind] = `/uploads/${name}`;
    await dbRun('UPDATE community_requests SET details = ? WHERE id = ?', JSON.stringify(details), row.id);
    return { url: details.fields[kind] };
  });

  // ---------- admin review ----------
  app.get('/api/admin/community-requests', async (req) => {
    requireAdmin(req);
    const rows = await dbAll('SELECT * FROM community_requests ORDER BY created_at DESC LIMIT 200');
    return rows.map(publicRequest);
  });

  app.post('/api/admin/community-requests/:id/:action', async (req) => {
    requireAdmin(req);
    const { id, action } = req.params;
    if (action !== 'approve' && action !== 'reject') throw bad(400, 'Unknown action.');
    const row = await dbGet('SELECT * FROM community_requests WHERE id = ?', id);
    if (!row) throw bad(404, 'Request not found.');
    if (row.status !== 'pending') throw bad(409, `This request was already ${row.status}.`);
    const note = String(req.body?.note || '').slice(0, 300);
    const ts = now();

    if (action === 'reject') {
      await dbRun(`UPDATE community_requests SET status = 'rejected', note = ?, reviewed_at = ? WHERE id = ?`, note, ts, id);
      return publicRequest(await dbGet('SELECT * FROM community_requests WHERE id = ?', id));
    }

    const listing = await dbGet(paidListingSql, row.chain, row.token_address);
    if (!listing) throw bad(409, 'This coin has no active paid listing to update.');
    const { fields } = parseDetails(row);
    const cur = JSON.parse(listing.details || '{}');
    const next = { ...cur };
    for (const k of MERGE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(fields, k) && fields[k] !== undefined) next[k] = fields[k];
    }
    next.communityUpdatedAt = ts;
    next.communityKind = row.kind;
    await dbRun('UPDATE orders SET details = ?, updated_at = ? WHERE id = ?', JSON.stringify(next), ts, listing.id);
    await dbRun(`UPDATE community_requests SET status = 'approved', note = ?, reviewed_at = ? WHERE id = ?`, note, ts, id);
    return publicRequest(await dbGet('SELECT * FROM community_requests WHERE id = ?', id));
  });
}
