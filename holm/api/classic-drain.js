// Compatibility for previously issued Classic room leases (from the separately
// maintained Classic adapter at 65111b4). Never create a new Classic room.

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const uuid = (v) => typeof v === 'string' && UUID.test(v);
const ttl = 60000;
const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
const fail = (status, error) => json({ error }, status);
const view = (p) => ({ uuid: p.peer, label: p.label, avatarUrl: p.avatar, peer: { id: p.peer } });
const channel = (p) => `private:sd-${p.inbox}`;
const text = (v, max) => typeof v === 'string' && v.length <= max;

// Construct the wire message rather than forwarding arbitrary JSON or trusting src.
function signal(data, peer) {
  const { type, payload: p, dst } = data;
  if (
    !uuid(dst) ||
    !p ||
    (type !== 'ERROR' && p.type !== 'data') ||
    !text(p.connectionId, 96) ||
    !/^dc_[a-zA-Z0-9]+$/.test(p.connectionId)
  )
    return null;
  const payload = { connectionId: p.connectionId, type: 'data' };
  if (type === 'OFFER' || type === 'ANSWER') {
    if (!p.sdp || p.sdp.type !== type.toLowerCase() || !text(p.sdp.sdp, 24000)) return null;
    payload.sdp = { type: p.sdp.type, sdp: p.sdp.sdp };
    if (type === 'OFFER')
      Object.assign(payload, { label: 'file', reliable: true, serialization: 'none', metadata: {} });
  } else if (type === 'CANDIDATE') {
    const c = p.candidate;
    if (
      !c ||
      !text(c.candidate, 2048) ||
      !(c.sdpMid == null || text(c.sdpMid, 100)) ||
      !(
        c.sdpMLineIndex == null ||
        (Number.isInteger(c.sdpMLineIndex) && c.sdpMLineIndex >= 0 && c.sdpMLineIndex < 256)
      )
    )
      return null;
    payload.candidate = {
      candidate: c.candidate,
      sdpMid: c.sdpMid ?? null,
      sdpMLineIndex: c.sdpMLineIndex ?? null,
    };
  } else if (type === 'ERROR') {
    Object.assign(payload, { type: 'failed', message: 'Peer connection failed' });
  } else return null;
  return { type, src: peer, dst, payload };
}

export default {
  async fetch(req, env) {
    const h = env.holm,
      url = new URL(req.url),
      path = url.pathname;
    const action = path.slice(5);
    if (req.method !== 'POST') return fail(405, 'Method not allowed');
    const member = h.auth.getMember();
    if (!member) return fail(401, 'Sign in to join');
    if (req.headers.get('Origin') !== url.origin) return fail(403, 'Same-origin request required');
    if (req.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
      return fail(415, 'JSON required');
    if (Number(req.headers.get('Content-Length')) > 32768) return fail(413, 'Message too large');
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > 32768) return fail(413, 'Message too large');
    let body;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return fail(400, 'Invalid JSON');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Invalid request');
    const ds = h.app.ds,
      now = Date.now(),
      owner = member.id;
    if (action === 'join') {
      if (
        !uuid(body.room) ||
        !text(body.label, 48) ||
        !/^[a-zA-Z][a-zA-Z ]*$/.test(body.label) ||
        !text(body.avatar, 40) ||
        !/^\/assets\/images\/avatars\/\d{1,3}\.svg$/.test(body.avatar)
      )
        return fail(400, 'Invalid room or avatar');
      const row = {
        room: body.room,
        label: body.label,
        avatar: body.avatar,
        owner,
        peer: crypto.randomUUID(),
        ticket: crypto.randomUUID(),
        inbox: crypto.randomUUID(),
        ready: false,
        expires: now + ttl,
        window: now,
        messages: 0,
      };
      const joined = ds.transaction((tx) => {
        tx.delete('leases', { expires: { $lte: now } });
        if (!tx.count('leases', { room: row.room, expires: { $gt: now } })) return 'retired';
        if (
          tx.count('leases', {}) >= 256 ||
          tx.count('leases', { room: row.room }) >= 16 ||
          tx.count('leases', { owner }) >= 8
        )
          return false;
        tx.insert('leases', row);
        return true;
      });
      if (joined === 'retired') return fail(410, 'Classic room retired. Reload to pair with a code.');
      if (!joined) return fail(429, 'Room or peer limit reached');
      h.realtime.grant(owner, channel(row), { ttlMs: ttl });
      return json({ peer: row.peer, ticket: row.ticket, channel: channel(row) });
    }
    const ticket = req.headers.get('X-ShareDrop-Ticket');
    if (!UUID.test(ticket)) return fail(403, 'Invalid peer session');
    const match = { owner, ticket, expires: { $gt: now } };
    if (action === 'leave') {
      const mine = ds.findOne('leases', match);
      if (mine) {
        ds.delete('leases', { id: mine.id });
        h.realtime.revoke(owner, channel(mine));
      }
      return json({ left: true });
    }
    if (action === 'presence') {
      const result = ds.transaction((tx) => {
        const mine = tx.findOne('leases', match);
        if (!mine) return null;
        tx.update('leases', { id: mine.id }, { $set: { expires: now + ttl, ready: true } });
        return {
          mine,
          peers: tx
            .find('leases', { room: mine.room, ready: true, expires: { $gt: now } }, { limit: 16 })
            .map(view),
        };
      });
      if (!result) return fail(410, 'Peer session expired');
      h.realtime.grant(owner, channel(result.mine), { ttlMs: ttl });
      return json({ peers: result.peers });
    }
    const delivery = ds.transaction((tx) => {
      const mine = tx.findOne('leases', match);
      if (!mine || !mine.ready) return { status: 410 };
      const message = signal(body, mine.peer);
      if (!message || message.dst === mine.peer) return { status: 400 };
      const dest = tx.findOne('leases', {
        peer: message.dst,
        room: mine.room,
        ready: true,
        expires: { $gt: now },
      });
      if (!dest) return { status: 404 };
      const reset = now - mine.window >= 10000;
      if (!reset && mine.messages >= 128) return { status: 429 };
      tx.update(
        'leases',
        { id: mine.id },
        { $set: { window: reset ? now : mine.window, messages: reset ? 1 : mine.messages + 1 } }
      );
      return { channel: channel(dest), data: { sender: view(mine), message } };
    });
    if (delivery.status) return fail(delivery.status, 'Signal not delivered');
    h.realtime.broadcast(delivery.channel, delivery.data);
    return json({ sent: true });
  },
};
