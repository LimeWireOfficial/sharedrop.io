import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './fixture.mjs';
test('cutover keeps existing Classic leases alive without creating new Classic rooms', async () => {
  const f = fixture(),
    origin = 'https://example.invalid',
    room = randomUUID(),
    ticket = randomUUID(),
    peer = randomUUID();
  const call = (kind, owner, body, t) =>
    f.handle(
      new Request(origin + '/api/' + kind, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          ...(t ? { 'X-ShareDrop-Ticket': t } : {}),
        },
        body: JSON.stringify(body),
      }),
      owner
    );
  const join = { room, label: 'Brave Fox', avatar: '/assets/images/avatars/36.svg' };
  assert.equal((await call('join', 'alice', join)).status, 410);
  f.ds.insert('leases', {
    room,
    owner: 'alice',
    ticket,
    peer,
    inbox: randomUUID(),
    ready: true,
    label: 'Brave Fox',
    avatar: join.avatar,
    expires: Date.now() + 60000,
    messages: 0,
    window: Date.now(),
  });
  const live = await call('presence', 'alice', {}, ticket);
  assert.equal(live.status, 200);
  assert.equal((await live.json()).peers[0].uuid, peer);
  assert.equal((await call('presence', 'bob', {}, ticket)).status, 410);
  const joined = await (await call('join', 'bob', join)).json();
  assert.ok(joined.ticket);
  await call('presence', 'bob', {}, joined.ticket);
  assert.equal(
    (
      await call(
        'signal',
        'alice',
        {
          type: 'OFFER',
          dst: joined.peer,
          payload: { type: 'data', connectionId: 'dc_1', sdp: { type: 'offer', sdp: 'v=0' } },
        },
        ticket
      )
    ).status,
    200
  );
  assert.equal(f.sent[0].channel, joined.channel);
  await call('leave', 'alice', {}, ticket);
  await call('leave', 'bob', {}, joined.ticket);
  assert.equal((await call('join', 'alice', join)).status, 410);
});
