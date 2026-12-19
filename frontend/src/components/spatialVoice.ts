export const MAX_SPATIAL_PEERS = 7;
const SMOOTH_TIME_CONSTANT = 0.015;
const MAX_COORD = 1e5;

export type Vec3 = readonly [number, number, number];

export interface SpatialListenerPose {
  position: Vec3;
  forward: Vec3;
  up: Vec3;
}

export interface SpatialPeerConfig {
  position: Vec3;
  orientation?: Vec3;
  coneInnerAngle: number;
  coneOuterAngle: number;
  coneOuterGain: number;
  gain: number;
}

export interface SpatialConfig {
  enabled: boolean;
  panningModel: PanningModelType;
  distanceModel: DistanceModelType;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  listener?: SpatialListenerPose;
  peers?: Map<string, SpatialPeerConfig>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function parseFinite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

export function parseVec3(raw: unknown): Vec3 | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const [x, y, z] = raw;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' ||
      !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return null;
  }
  return [clamp(x, -MAX_COORD, MAX_COORD), clamp(y, -MAX_COORD, MAX_COORD), clamp(z, -MAX_COORD, MAX_COORD)];
}

export function normalizeVec3(vec: Vec3): Vec3 | null {
  const len = Math.hypot(vec[0], vec[1], vec[2]);
  if (!(len > 1e-6)) return null;
  return [vec[0] / len, vec[1] / len, vec[2] / len];
}

function isParallel(a: Vec3, b: Vec3): boolean {
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  return Math.hypot(cx, cy, cz) <= 1e-5;
}

function parseListener(raw: unknown): SpatialListenerPose | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const position = parseVec3(obj.position) ?? [0, 0, 0];
  const rawForward = parseVec3(obj.forward);
  const rawUp = parseVec3(obj.up);
  let forward = (rawForward && normalizeVec3(rawForward)) || ([0, 0, -1] as const);
  let up = (rawUp && normalizeVec3(rawUp)) || ([0, 1, 0] as const);
  if (isParallel(forward, up)) {
    forward = [0, 0, -1];
    up = [0, 1, 0];
  }
  return { position, forward, up };
}

export function parseSpatialConfig(
  raw: unknown,
  selfId: string,
  maxPeers = MAX_SPATIAL_PEERS,
): SpatialConfig | null {
  if (raw === null) {
    return {
      enabled: false,
      panningModel: 'HRTF',
      distanceModel: 'inverse',
      refDistance: 1,
      maxDistance: 10000,
      rolloffFactor: 1,
      peers: new Map(),
    };
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const enabled = obj.enabled !== false;
  const panningModel: PanningModelType = obj.panningModel === 'equalpower' ? 'equalpower' : 'HRTF';
  const distanceModel: DistanceModelType =
    obj.distanceModel === 'linear' || obj.distanceModel === 'exponential' ? obj.distanceModel : 'inverse';
  const refDistance = parseFinite(obj.refDistance, 1, 0.01, MAX_COORD);
  const maxDistance = parseFinite(obj.maxDistance, 10000, refDistance, 1e6);
  const rolloffFactor = parseFinite(obj.rolloffFactor, 1, 0, 100);
  const listener = parseListener(obj.listener);
  let peers: Map<string, SpatialPeerConfig> | undefined;

  if (enabled && 'peers' in obj && obj.peers && typeof obj.peers === 'object') {
    peers = new Map<string, SpatialPeerConfig>();
    for (const [id, entry] of Object.entries(obj.peers as Record<string, unknown>)) {
      if (id === selfId || !entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const position = parseVec3(item.position);
      if (!position) continue;
      const rawOrientation = parseVec3(item.orientation);
      const orientation = (rawOrientation && normalizeVec3(rawOrientation)) || undefined;
      const coneInnerAngle = parseFinite(item.coneInnerAngle, 360, 0, 360);
      const coneOuterAngle = parseFinite(item.coneOuterAngle, 360, coneInnerAngle, 360);
      const coneOuterGain = parseFinite(item.coneOuterGain, 0, 0, 1);
      const gain = parseFinite(item.gain, 1, 0, 1);
      peers.set(id, { position, orientation, coneInnerAngle, coneOuterAngle, coneOuterGain, gain });
      if (peers.size >= maxPeers) break;
    }
  }

  return {
    enabled,
    panningModel,
    distanceModel,
    refDistance,
    maxDistance,
    rolloffFactor,
    listener,
    peers,
  };
}

export class PeerSlotPool {
  private readonly slots = new Map<string, { slot: number; lastSeen: number }>();
  private readonly owners: Array<string | null>;
  private tick = 0;

  constructor(maxPeers = MAX_SPATIAL_PEERS) {
    this.owners = Array<string | null>(maxPeers).fill(null);
  }

  slotFor(id: string): number {
    this.tick++;
    const existing = this.slots.get(id);
    if (existing) {
      existing.lastSeen = this.tick;
      return existing.slot;
    }
    const free = this.owners.indexOf(null);
    let slot = free;
    if (slot === -1) {
      let oldestId = '';
      let oldestTick = Infinity;
      let oldestSlot = 0;
      for (const [peerId, info] of this.slots) {
        if (info.lastSeen < oldestTick) {
          oldestTick = info.lastSeen;
          oldestId = peerId;
          oldestSlot = info.slot;
        }
      }
      if (oldestId) this.slots.delete(oldestId);
      slot = oldestSlot;
    }
    this.owners[slot] = id;
    this.slots.set(id, { slot, lastSeen: this.tick });
    return slot;
  }

  get(id: string): number | undefined {
    return this.slots.get(id)?.slot;
  }

  entries(): IterableIterator<[string, { slot: number; lastSeen: number }]> {
    return this.slots.entries();
  }

  clear(): void {
    this.slots.clear();
    this.owners.fill(null);
  }
}

function setAudioParam(param: AudioParam | undefined, value: number, now: number): void {
  if (!param) return;
  if (typeof param.setTargetAtTime === 'function') {
    param.setTargetAtTime(value, now, SMOOTH_TIME_CONSTANT);
  } else {
    param.value = value;
  }
}

function applyListenerPose(listener: AudioListener, pose: SpatialListenerPose, now: number): void {
  const [px, py, pz] = pose.position;
  const [fx, fy, fz] = pose.forward;
  const [ux, uy, uz] = pose.up;
  if (listener.positionX) {
    setAudioParam(listener.positionX, px, now);
    setAudioParam(listener.positionY, py, now);
    setAudioParam(listener.positionZ, pz, now);
  } else if (typeof listener.setPosition === 'function') {
    listener.setPosition(px, py, pz);
  }
  if (listener.forwardX) {
    setAudioParam(listener.forwardX, fx, now);
    setAudioParam(listener.forwardY, fy, now);
    setAudioParam(listener.forwardZ, fz, now);
    setAudioParam(listener.upX, ux, now);
    setAudioParam(listener.upY, uy, now);
    setAudioParam(listener.upZ, uz, now);
  } else if (typeof listener.setOrientation === 'function') {
    listener.setOrientation(fx, fy, fz, ux, uy, uz);
  }
}

function applyPannerPose(panner: PannerNode, config: SpatialConfig, peer: SpatialPeerConfig, now: number): void {
  if (panner.panningModel !== config.panningModel) panner.panningModel = config.panningModel;
  if (panner.distanceModel !== config.distanceModel) panner.distanceModel = config.distanceModel;
  panner.refDistance = config.refDistance;
  panner.maxDistance = config.maxDistance;
  panner.rolloffFactor = config.rolloffFactor;
  panner.coneInnerAngle = peer.coneInnerAngle;
  panner.coneOuterAngle = peer.coneOuterAngle;
  panner.coneOuterGain = peer.coneOuterGain;

  const [px, py, pz] = peer.position;
  if (panner.positionX) {
    setAudioParam(panner.positionX, px, now);
    setAudioParam(panner.positionY, py, now);
    setAudioParam(panner.positionZ, pz, now);
  } else if (typeof panner.setPosition === 'function') {
    panner.setPosition(px, py, pz);
  }

  if (peer.orientation) {
    const [ox, oy, oz] = peer.orientation;
    if (panner.orientationX) {
      setAudioParam(panner.orientationX, ox, now);
      setAudioParam(panner.orientationY, oy, now);
      setAudioParam(panner.orientationZ, oz, now);
    } else if (typeof panner.setOrientation === 'function') {
      panner.setOrientation(ox, oy, oz);
    }
  }
}

interface SlotChain {
  gain: GainNode;
  panner: PannerNode;
  spatialized: boolean;
}

export class SpatialVoiceMixer {
  private readonly context: BaseAudioContext;
  private readonly pool: PeerSlotPool;
  private readonly chains: SlotChain[];
  private volumes = new Map<string, number>();
  private spatial: SpatialConfig | null = null;

  constructor(context: BaseAudioContext, worklet: AudioNode, maxPeers = MAX_SPATIAL_PEERS) {
    this.context = context;
    this.pool = new PeerSlotPool(maxPeers);
    this.chains = [];
    for (let slot = 0; slot < maxPeers; slot++) {
      const gain = context.createGain();
      const panner = context.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      worklet.connect(gain, slot);
      gain.connect(context.destination);
      this.chains.push({ gain, panner, spatialized: false });
    }
  }

  ensurePeer(id: string): number {
    const slot = this.pool.slotFor(id);
    this.syncPeer(id, slot);
    return slot;
  }

  setVolumes(volumes: ReadonlyMap<string, number>): void {
    this.volumes = new Map(volumes);
    this.syncAll();
  }

  setSpatial(config: SpatialConfig | null): void {
    if (!config || !config.enabled) {
      this.spatial = null;
      this.syncAll();
      return;
    }
    this.spatial = {
      ...config,
      listener: config.listener ?? this.spatial?.listener,
      peers: config.peers ?? this.spatial?.peers ?? new Map(),
    };
    if (this.spatial.listener) {
      applyListenerPose(this.context.listener, this.spatial.listener, this.context.currentTime);
    }
    this.syncAll();
  }

  private syncAll(): void {
    const assigned = new Set<number>();
    for (const [id, { slot }] of this.pool.entries()) {
      assigned.add(slot);
      this.syncPeer(id, slot);
    }
    const now = this.context.currentTime;
    for (let slot = 0; slot < this.chains.length; slot++) {
      if (assigned.has(slot)) continue;
      this.setRouting(this.chains[slot], false);
      setAudioParam(this.chains[slot].gain.gain, 1, now);
    }
  }

  private syncPeer(id: string, slot: number): void {
    const chain = this.chains[slot];
    if (!chain) return;
    const now = this.context.currentTime;
    const peerSpatial = this.spatial?.enabled ? this.spatial.peers?.get(id) : undefined;
    const volume = this.volumes.get(id) ?? 1;
    const effectiveGain = clamp(volume * (peerSpatial?.gain ?? 1), 0, 1);
    setAudioParam(chain.gain.gain, effectiveGain, now);

    if (this.spatial?.enabled && peerSpatial) {
      applyPannerPose(chain.panner, this.spatial, peerSpatial, now);
      this.setRouting(chain, true);
    } else {
      this.setRouting(chain, false);
    }
  }

  private setRouting(chain: SlotChain, spatialized: boolean): void {
    if (chain.spatialized === spatialized) return;
    chain.gain.disconnect();
    chain.panner.disconnect();
    if (spatialized) {
      chain.gain.connect(chain.panner);
      chain.panner.connect(this.context.destination);
    } else {
      chain.gain.connect(this.context.destination);
    }
    chain.spatialized = spatialized;
  }

  close(): void {
    this.pool.clear();
    for (const chain of this.chains) {
      chain.gain.disconnect();
      chain.panner.disconnect();
      chain.spatialized = false;
    }
  }
}
