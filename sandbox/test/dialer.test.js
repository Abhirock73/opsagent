import test from 'node:test';
import assert from 'node:assert/strict';
import { canCall } from '../src/dialer.js';

test('allows calls inside the window', () => assert.equal(canCall('10:00').allowed, true));
test('blocks calls from 19:00', () => assert.equal(canCall('19:00').allowed, false));
