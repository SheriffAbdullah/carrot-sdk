import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IdleSession, isCarrotError } from '../src/index.js';
import { MockTransport } from '../src/testing.js';

const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function factory(): { open: () => Promise<MockTransport>; opened: MockTransport[] } {
  const opened: MockTransport[] = [];
  return {
    opened,
    open: async () => {
      const t = new MockTransport({ respond: () => [Uint8Array.of(0x1e)] });
      opened.push(t);
      return t;
    },
  };
}

test('IdleSession closes the link after idleMs and reopens on the next run', async () => {
  const f = factory();
  const s = new IdleSession({ open: f.open, idleMs: 30 });
  assert.equal(await s.run((p) => p.getAutoOff()), 30);
  assert.equal(s.connected, true);
  await tick(80);
  assert.equal(s.connected, false);
  assert.equal(await s.run((p) => p.getAutoOff()), 30);
  assert.equal(f.opened.length, 2);
  await s.close();
});

test('IdleSession keeps one link while runs overlap or follow quickly', async () => {
  const f = factory();
  const s = new IdleSession({ open: f.open, idleMs: 50 });
  await Promise.all([s.run((p) => p.getAutoOff()), s.run((p) => p.getAutoOff())]);
  await tick(20);
  await s.run((p) => p.getAutoOff());
  assert.equal(f.opened.length, 1);
  await s.close();
});

test('IdleSession rejects runs after close and bad idleMs', async () => {
  const f = factory();
  const s = new IdleSession({ open: f.open });
  await s.close();
  await assert.rejects(s.run(async () => 1), (e) => isCarrotError(e) && e.code === 'transport');
  assert.throws(() => new IdleSession({ open: f.open, idleMs: -1 }), (e) => isCarrotError(e) && e.code === 'invalid-argument');
});
