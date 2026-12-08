import assert from 'node:assert/strict';
import { test } from 'node:test';
import { P1_PROFILE, profileForModel } from '../src/profile.js';
import { DPI, NAME_PREFIX, WIDTH_DOTS } from '../src/protocol.js';

test('P1 profile matches the protocol constants', () => {
  assert.equal(P1_PROFILE.widthDots, WIDTH_DOTS);
  assert.equal(P1_PROFILE.dpi, DPI);
  assert.deepEqual(P1_PROFILE.bluetoothPrefixes, [NAME_PREFIX]);
  assert.equal(Math.round((P1_PROFILE.widthDots / P1_PROFILE.dpi) * 25.4 / 8) * 8, P1_PROFILE.widthMm);
});

test('P1 profile capabilities', () => {
  assert.equal(P1_PROFILE.id, 57);
  assert.deepEqual(P1_PROFILE.types, ['P1_JPHL48D', 'P1_JPHL48DZJ']);
  assert.deepEqual(P1_PROFILE.densityLevels, [0, 1, 2]);
  assert.equal(P1_PROFILE.paperFeedDots, 80);
  assert.deepEqual(P1_PROFILE.paperTypes, ['roll']);
  assert.equal(P1_PROFILE.supportsSpeed, false);
  assert.equal(P1_PROFILE.supportsGray, false);
  assert.equal(P1_PROFILE.supportsLabel, false);
});

test('profileForModel matches types exactly', () => {
  assert.equal(profileForModel('P1_JPHL48D'), P1_PROFILE);
  assert.equal(profileForModel('P1_JPHL48DZJ'), P1_PROFILE);
  assert.equal(profileForModel('P1'), undefined);
  assert.equal(profileForModel('p1_jphl48d'), undefined);
  assert.equal(profileForModel(''), undefined);
});
