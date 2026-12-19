import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PeerSlotPool,
  SpatialVoiceMixer,
  parseSpatialConfig,
} from '../src/components/spatialVoice.ts';

function makeParam(initial = 0) {
  return {
    value: initial,
    lastTarget: initial,
    setTargetAtTime(v) {
      this.value = v;
      this.lastTarget = v;
    },
  };
}

function makeMockAudioContext() {
  const destination = { id: 'destination' };
  const makeNode = (kind) => ({
    kind,
    connections: [],
    connect(target, outputIndex = 0) {
      this.connections.push({ target, outputIndex });
    },
    disconnect() {
      this.connections.length = 0;
    },
  });
  const gains = [];
  const panners = [];
  const listener = {
    positionX: makeParam(0),
    positionY: makeParam(0),
    positionZ: makeParam(0),
    forwardX: makeParam(0),
    forwardY: makeParam(0),
    forwardZ: makeParam(-1),
    upX: makeParam(0),
    upY: makeParam(1),
    upZ: makeParam(0),
  };
  const context = {
    currentTime: 1.5,
    destination,
    listener,
    createGain() {
      const node = { ...makeNode('gain'), gain: makeParam(1) };
      gains.push(node);
      return node;
    },
    createPanner() {
      const node = {
        ...makeNode('panner'),
        panningModel: 'equalpower',
        distanceModel: 'inverse',
        refDistance: 1,
        maxDistance: 10000,
        rolloffFactor: 1,
        coneInnerAngle: 360,
        coneOuterAngle: 360,
        coneOuterGain: 0,
        positionX: makeParam(0),
        positionY: makeParam(0),
        positionZ: makeParam(0),
        orientationX: makeParam(1),
        orientationY: makeParam(0),
        orientationZ: makeParam(0),
      };
      panners.push(node);
      return node;
    },
  };
  const worklet = makeNode('worklet');
  return { context, worklet, destination, gains, panners, listener };
}

test('parseSpatialConfig validates coordinates, normalizes orientation, ignores self and invalid entries', () => {
  const parsed = parseSpatialConfig({
    panningModel: 'HRTF',
    distanceModel: 'linear',
    refDistance: 2,
    maxDistance: 50,
    rolloffFactor: 2.5,
    listener: { position: [1, 2, 3], forward: [0, 0, -5], up: [0, 2, 0] },
    peers: {
      self: { position: [0, 0, 0] },
      bad: { position: [NaN, 0, 0] },
      alice: { position: [10, 0, -4], orientation: [3, 0, 4], coneInnerAngle: 60, coneOuterAngle: 120, coneOuterGain: 0.2, gain: 0.6 },
    },
  }, 'self');

  assert.ok(parsed);
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.panningModel, 'HRTF');
  assert.equal(parsed.distanceModel, 'linear');
  assert.equal(parsed.refDistance, 2);
  assert.equal(parsed.maxDistance, 50);
  assert.equal(parsed.rolloffFactor, 2.5);
  assert.deepEqual(parsed.listener, {
    position: [1, 2, 3],
    forward: [0, 0, -1],
    up: [0, 1, 0],
  });
  assert.equal(parsed.peers.size, 1);
  const alice = parsed.peers.get('alice');
  assert.deepEqual(alice.position, [10, 0, -4]);
  assert.deepEqual(alice.orientation, [0.6, 0, 0.8]);
  assert.equal(alice.coneInnerAngle, 60);
  assert.equal(alice.coneOuterAngle, 120);
  assert.equal(alice.coneOuterGain, 0.2);
  assert.equal(alice.gain, 0.6);

  // Degenerate parallel listener vectors fall back to canonical orientation.
  const degenerate = parseSpatialConfig({
    listener: { position: [0, 0, 0], forward: [0, 1, 0], up: [0, 1, 0] },
  }, 'self');
  assert.deepEqual(degenerate.listener.forward, [0, 0, -1]);
  assert.deepEqual(degenerate.listener.up, [0, 1, 0]);
  assert.equal(degenerate.peers, undefined);

  // Null or enabled:false disables spatialization.
  assert.equal(parseSpatialConfig(null, 'self').enabled, false);
  assert.equal(parseSpatialConfig({ enabled: false }, 'self').enabled, false);
});

test('PeerSlotPool allocates stable slots and evicts LRU peer when full', () => {
  const pool = new PeerSlotPool(2);
  assert.equal(pool.slotFor('a'), 0);
  assert.equal(pool.slotFor('b'), 1);
  assert.equal(pool.slotFor('a'), 0); // refreshes 'a'
  assert.equal(pool.slotFor('c'), 1); // evicts 'b'
  assert.equal(pool.get('b'), undefined);
  assert.equal(pool.get('a'), 0);
  assert.equal(pool.get('c'), 1);
});

test('SpatialVoiceMixer routes peers through HRTF PannerNode when spatialized and reverts cleanly when disabled', () => {
  const { context, worklet, destination, gains, panners, listener } = makeMockAudioContext();
  const mixer = new SpatialVoiceMixer(context, worklet, 3);

  // Initially direct to destination (mono compatible, zero coloration).
  assert.equal(worklet.connections.length, 3);
  assert.equal(gains[0].connections[0].target, destination);

  const slotAlice = mixer.ensurePeer('alice');
  const slotBob = mixer.ensurePeer('bob');
  assert.equal(slotAlice, 0);
  assert.equal(slotBob, 1);

  mixer.setVolumes(new Map([['alice', 0.5]]));
  assert.equal(gains[slotAlice].gain.value, 0.5);

  // Enable spatial audio for alice only; bob has no coordinates so stays direct.
  const spatial = parseSpatialConfig({
    panningModel: 'HRTF',
    distanceModel: 'inverse',
    refDistance: 2,
    maxDistance: 30,
    rolloffFactor: 1.5,
    listener: { position: [4, 1, -2], forward: [1, 0, 0], up: [0, 1, 0] },
    peers: {
      alice: { position: [8, 1, -2], gain: 0.8 },
    },
  }, 'self');
  mixer.setSpatial(spatial);

  assert.equal(listener.positionX.value, 4);
  assert.equal(listener.forwardX.value, 1);
  assert.equal(gains[slotAlice].connections[0].target, panners[slotAlice]);
  assert.equal(panners[slotAlice].connections[0].target, destination);
  assert.equal(panners[slotAlice].positionX.value, 8);
  assert.equal(panners[slotAlice].refDistance, 2);
  assert.equal(gains[slotAlice].gain.value, 0.4); // 0.5 volume * 0.8 spatial occlusion gain
  assert.equal(gains[slotBob].connections[0].target, destination);

  // Listener-only update preserves existing peer coordinates.
  mixer.setSpatial(parseSpatialConfig({
    listener: { position: [5, 1, -2], forward: [0, 0, -1], up: [0, 1, 0] },
  }, 'self'));
  assert.equal(listener.positionX.value, 5);
  assert.equal(gains[slotAlice].connections[0].target, panners[slotAlice]);

  // Disabling spatial reverts alice back to direct destination routing.
  mixer.setSpatial(null);
  assert.equal(gains[slotAlice].connections[0].target, destination);
  assert.equal(gains[slotAlice].gain.value, 0.5);

  mixer.close();
  assert.equal(gains[slotAlice].connections.length, 0);
  assert.equal(panners[slotAlice].connections.length, 0);
});
