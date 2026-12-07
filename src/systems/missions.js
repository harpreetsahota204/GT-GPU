// Story + mission ladder: Garage -> Seed -> Series A -> IPO. Distinct heist verbs:
// on-foot dock grab, vehicular courier takedown (ram), timed demo-day run with a passenger, the Series A talent war
// (box in a rival lab's poaching van: poach.js), data-center rack lift.
import * as THREE from 'three';
import { ZONE, acrossStreet } from '../world/band.js';
import { NPC, Loot, makeMarker } from '../entities/npc.js';
import { input } from '../core/input.js';
import { groundY } from '../core/physics.js';
import { Vehicle } from '../entities/vehicle.js';
import { LaneAI } from './traffic.js';
import { Poach, BOX_TIME } from './poach.js';
import { updateMarkerVisibility } from './markerOcclusion.js';
import { settings, keyLabel } from '../core/settings.js';

export const CAST = {
  vc: { name: 'Vance Capitale · VC', avatar: 'business-male-01', idle: 'm-idle-neutral-03', talk: 'm-gestic-talk-neutral-02', color: '#3EE6FF' },
  anon: { name: '@gpu_whale · anon', avatar: 'male-adult-04', idle: 'm-idle-look-around-01', talk: 'm-gestic-talk-nervous-01', color: '#9B6BFF' },
  hype: { name: 'Blaze · hype beast', avatar: 'male-adult-07', idle: 'm-idle-shake-leg-01', talk: 'm-gestic-talk-excited-01', color: '#FF5A5F' },
  recruiter: { name: 'Priya Poach · recruiter', avatar: 'business-female-01', idle: 'f-idle-neutral-04', talk: 'f-gestic-talk-self-assured-01', color: '#F2C14E' },
  doomer: { name: 'Dr. Ada Doom · safety', avatar: 'female-adult-03', idle: 'f-idle-nervous-01', talk: 'f-gestic-talk-sad-01', color: '#7FD1AE' },
};

export const STAGES = ['GARAGE', 'SEED', 'SERIES A', 'IPO'];

/** The player's bound interact key, as shown in prompts and the objective line (F by default). */
const interactKey = () => keyLabel(settings.actionCode('interact'));
/** Prompt text from the pure state machine (which says E) shown with the bound key. */
const keyed = (text) => text.replace('<b>E</b>', `<b>${interactKey()}</b>`);

// ---------------------------------------------------------------------------------------------
// Pure mission state machine: transition tables + predicates over a plain state snapshot.
// The class below owns spawning, dialogue text, HUD and scene effects; update() asks
// evaluateFrame() what the current step permits and stepTransition() where it leads next.
// Keeping this here (rather than a new module) preserves the public surface of missions.js.
// ---------------------------------------------------------------------------------------------

/** Talk step -> step handed to on dismissal of the final dialogue line. talkDoomer is conditional. */
export const TALK_DONE_STEP = Object.freeze({
  talkVC: 'grabGPU',
  talkAnon: 'ram',
  talkHype: 'demoDay',
  talkRecruiter: 'talkDoomer',
});

/**
 * HUD prompt shown when the player is close enough to talk. The `E` is a placeholder for the interact key: the HUD
 * draws these through `keyed()`, which swaps in the key the player actually has bound (F by default).
 */
export const TALK_PROMPT = Object.freeze({
  talkVC: '<b>E</b> Talk to Vance',
  talkAnon: '<b>E</b> Talk to @gpu_whale',
  talkHype: '<b>E</b> Talk to Blaze',
  talkRecruiter: '<b>E</b> Talk to Priya',
  talkDoomer: '<b>E</b> Talk to Dr. Doom',
});

const TALK_NPC = Object.freeze({
  talkVC: 'vc',
  talkAnon: 'anon',
  talkHype: 'hype',
  talkRecruiter: 'recruiter',
  talkDoomer: 'doomer',
});

const GRAB_TARGET = Object.freeze({ grabGPU: 'dockGPU', grabCrate: 'crate', rack: 'rackLoot' });

/** Grab step -> step reached once the loot is taken. */
export const GRAB_DONE_STEP = Object.freeze({
  grabGPU: 'escape',
  grabCrate: 'deliver2',
  rack: 'deliver3',
});

/** Delivery step -> step reached once the drop zone accepts the cargo. */
export const DROP_DONE_STEP = Object.freeze({
  deliver1: 'talkAnon',
  deliver2: 'talkHype',
  deliver3: 'free',
});

/** Where a busted player respawns the cargo, per step. */
export const CAPTURE_RESPAWN_STEP = Object.freeze({
  escape: 'grabGPU',
  deliver1: 'grabGPU',
  deliver2: 'grabCrate',
  deliver3: 'rack',
});

/** Demo Day outcomes: arriving closes Series A; the timer running out sends Blaze home. */
export const DEMO_DAY = Object.freeze({ timeoutStep: 'talkHype', arrivalStep: 'talkRecruiter' });

/** True when a and b are closer than r metres on the ground plane. */
export function near(a, b, r) {
  return !!a && !!b && Math.hypot(a.x - b.x, a.z - b.z) < r;
}

/** Dialogue needs the founder on foot within 4.6 m of the NPC. */
export function talkable(here, npcPos, hasCar) {
  return !hasCar && near(here, npcPos, 4.6);
}

/** HQ drop ring: within 4.2 m, and in a car only when it is nearly stopped (null = on foot). */
export function inDropZone(here, hq, carSpeed = null) {
  return near(here, hq, 4.2) && (carSpeed === null || Math.abs(carSpeed) < 4);
}

/**
 * The single transition table. `event` is the trigger that fired this frame.
 * Returns the next step id, or null when the event does not apply to `step`.
 */
export function stepTransition(step, event, ctx = {}) {
  switch (event) {
    case 'talk':
      if (step === 'talkDoomer') return ctx.poachStarted ? 'poach' : 'rack';
      return TALK_DONE_STEP[step] || null;
    case 'grab':
      return GRAB_DONE_STEP[step] || null;
    case 'deliver':
      return DROP_DONE_STEP[step] || null;
    case 'captured':
      return CAPTURE_RESPAWN_STEP[step] || null;
    case 'demoArrived':
      return step === 'demoDay' ? DEMO_DAY.arrivalStep : null;
    case 'demoTimeout':
      return step === 'demoDay' ? DEMO_DAY.timeoutStep : null;
    case 'poachWon':
      return step === 'poach' ? 'rack' : null;
    default:
      return null;
  }
}

const NO_DECISION = Object.freeze({ kind: 'none', prompt: null, interact: false, next: null, target: null });

/**
 * What the current step allows this frame, from a plain snapshot.
 * state: { step, here, hasCar, carSpeed, heat, interact, demoT, lootTaken, poachStarted,
 *          positions: { vc, anon, hype, recruiter, doomer, dockGPU, crate, rackLoot, hq, demo, courier, poachVan } }
 * Returns { kind, prompt, interact, next, target }; `next` is the step reached if the action is taken.
 */
export function evaluateFrame(state) {
  const {
    step,
    here,
    hasCar = false,
    carSpeed = null,
    heat = 0,
    interact = false,
    demoT = 0,
    lootTaken = false,
    poachStarted = false,
  } = state;
  const pos = state.positions || {};

  const talkNpc = TALK_NPC[step];
  if (talkNpc) {
    if (!talkable(here, pos[talkNpc], hasCar)) return NO_DECISION;
    return {
      kind: 'talk',
      npc: talkNpc,
      prompt: TALK_PROMPT[step],
      interact: !!interact,
      next: stepTransition(step, 'talk', { poachStarted }),
      target: null,
    };
  }

  const grabKey = GRAB_TARGET[step];
  if (grabKey) {
    if (hasCar || lootTaken || !near(here, pos[grabKey], 4.2)) return NO_DECISION;
    return {
      kind: 'grab',
      prompt: '<b>E</b> Grab the GPU',
      interact: !!interact,
      next: stepTransition(step, 'grab'),
      target: null,
    };
  }

  if (step === 'escape') {
    return { kind: 'escape', prompt: null, interact: false, next: heat <= 0 ? 'deliver1' : null, target: null };
  }

  if (DROP_DONE_STEP[step]) {
    if (!inDropZone(here, pos.hq, hasCar ? carSpeed : null)) return NO_DECISION;
    if (heat > 0) {
      return {
        kind: 'deliverBlocked',
        prompt: 'Lose the heat before you drop it at HQ',
        interact: false,
        next: null,
        target: null,
      };
    }
    return { kind: 'deliver', prompt: null, interact: false, next: stepTransition(step, 'deliver'), target: null };
  }

  if (step === 'demoDay') {
    // Arrival wins over the clock: both can be true on the frame the timer expires inside the ring.
    if (near(here, pos.demo, 6)) {
      return { kind: 'demoArrived', prompt: null, interact: false, next: DEMO_DAY.arrivalStep, target: null };
    }
    if (demoT <= 0) {
      return { kind: 'demoTimeout', prompt: null, interact: false, next: DEMO_DAY.timeoutStep, target: null };
    }
    return NO_DECISION;
  }

  if (step === 'ram') return { kind: 'ram', prompt: null, interact: false, next: null, target: pos.courier || null };
  if (step === 'poach') return { kind: 'poach', prompt: null, interact: false, next: null, target: pos.poachVan || null };
  return NO_DECISION;
}

export class Missions {
  constructor(game, spawn) {
    this.g = game; this.spawn = spawn; this.cash = 1200; this.gpus = 0; this.stage = 0; this.crew = [];
    this.step = null; this.npcs = {}; this.dialog = null; this.loot = [];
    this.target = null; this.zone = null;
    // escape nav: the corner the chase wants you to take, and its marker (made on first use)
    this.escapePick = null; this.escapeNav = null; this.escapeT = 0;
  }

  // positions derived from the spawn street (kerbside on our side / the far side)
  along(ahead, lateral) {
    const s = this.spawn;
    return { x: s.x + s.fx * ahead + s.rx * lateral, z: s.z + s.fz * ahead + s.rz * lateral };
  }

  async init() {
    const s = this.spawn, g = this.g;
    const vcP = this.along(15, 1.3);
    NPC.net = g.net; // hit reactions: wall splats and 'landed somewhere silly' checks
    this.npcs.vc = await NPC.create(g.scene, CAST.vc, vcP.x, vcP.z, Math.atan2(-s.fx, -s.fz) + 0.6);
    const gp = this.along(21, -acrossStreet(s.half, ZONE.walk, ZONE.walk));
    this.dockGPU = await Loot.create(g.scene, gp.x, gp.z);
    this.loot.push(this.dockGPU);
    // HQ garage: down the spawn street (≈120 m to the target, then snapped to the nearest street)
    this.hq = this.pickHQ();
    this.hqMarker = this.makeZone(this.hq, 0xB6F03C);
    // Keep the crew on the HQ's own sidewalk: move along the street tangent, never across it.
    // World-axis offsets put hype 1.9 m out in the carriageway (found by the pose audit).
    const near = (along) => ({ x: this.hq.x + this.hq.dx * along, z: this.hq.z + this.hq.dz * along });
    const an = near(4), hy = near(-3), re = near(1.5);
    this.npcs.anon = await NPC.create(g.scene, CAST.anon, an.x, an.z, 0);
    this.npcs.hype = await NPC.create(g.scene, CAST.hype, hy.x, hy.z, 1.2);
    this.npcs.recruiter = await NPC.create(g.scene, CAST.recruiter, re.x, re.z, 2.5);
    for (const k of ['anon', 'hype', 'recruiter']) this.npcs[k].group.visible = false;
    this.setStep('talkVC');
  }

  pickHQ() {
    const net = this.g.net;
    // a kerbside spot ~120 m from spawn along the street network
    const s = this.spawn;
    const want = { x: s.x - s.fx * 120, z: s.z - s.fz * 120 };
    const n = net.nearestEdge(want.x, want.z, 120) || net.nearestEdge(s.x, s.z, 50);
    const p = net.sample(n.e, n.e.len / 2, {});
    const off = n.e.half + ZONE.frontage;
    let x = p.x - p.dz * off, z = p.z + p.dx * off;
    if (net.insideBuilding(x, z, 0.5)) { x = p.x + p.dz * off; z = p.z - p.dx * off; }
    // dx/dz: the street tangent, so callers can offset actors along the sidewalk band.
    return { x, z, y: groundY(x, z) ?? p.y, dx: p.dx, dz: p.dz };
  }

  makeZone(p, color) {
    const grp = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.RingGeometry(3.2, 3.6, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(1.4), transparent: true, opacity: 0.8, depthWrite: false }));
    ring.position.y = 0.08;
    const mk = makeMarker(color); mk.position.y = 2.2;
    grp.add(ring, mk);
    grp.position.set(p.x, (groundY(p.x, p.z) ?? p.y ?? 0), p.z);
    grp.userData.mk = mk;
    this.g.scene.add(grp);
    return grp;
  }

  stageName() { return STAGES[Math.min(this.stage, 3)]; }

  setStep(id) {
    this.step = id;
    const g = this.g;
    for (const n of Object.values(this.npcs)) n.marker.visible = false;
    if (this.zone && this.zone !== this.hqMarker) { g.scene.remove(this.zone); this.zone = null; }
    this.hqMarker.visible = false;
    if (this.escapeNav) this.escapeNav.visible = false;
    this.escapePick = null;
    const S = {
      talkVC: () => { this.npcs.vc.marker.visible = true; this.target = this.npcs.vc.pos; return ['Talk to the VC', `Walk up to <b>Vance</b> and press <b>${interactKey()}</b>`] },
      grabGPU: () => { this.target = this.dockGPU.pos; this.dockGPU.respawn(); return ['Steal the GPU off the loading dock', `Cross the street · <b>${interactKey()}</b> to grab`] },
      escape: () => { this.target = null; return ['Lose the lab security', `Get in your car (<b>${interactKey()}</b>) · break line of sight`] },
      deliver1: () => { this.hqMarker.visible = true; this.target = this.hq; return ['Bring the GPU to the garage HQ', 'Follow the arrow · stop in the ring'] },
      talkAnon: () => { this.showCrew(); this.npcs.anon.marker.visible = true; this.target = this.npcs.anon.pos; return ['Hear out the anon account', '<b>@gpu_whale</b> has a tip'] },
      ram: () => { this.target = this.courier ? this.courier.curP : null; return ['Take down the GPU courier van', `Ram it in a car · hits ${this.rams || 0}/3`] },
      grabCrate: () => { this.target = this.crate.pos; return ['Grab the dropped GPU crate', `<b>${interactKey()}</b> to grab`] },
      deliver2: () => { this.hqMarker.visible = true; this.target = this.hq; return ['Bring the crate to the garage', 'Lose any heat on the way'] },
      talkHype: () => { this.npcs.hype.marker.visible = true; this.target = this.npcs.hype.pos; return ['Talk to Blaze the hype beast', 'He wants a ride'] },
      demoDay: () => { this.zone = this.makeZone(this.demo, 0xFF5A5F); this.target = this.demo; return ['Drive Blaze to Demo Day', 'Beat the clock'] },
      talkRecruiter: () => { this.npcs.recruiter.marker.visible = true; this.target = this.npcs.recruiter.pos; return ['Meet the poacher recruiter', 'Series A needs talent'] },
      poach: () => { this.target = this.poach.van ? this.poach.van.curP : null; return [`Stop the ${this.poach.rivalDef.name} poaching van`, 'Get <b>in front</b> of it in its lane and box it in']; },
      talkDoomer: () => { this.npcs.doomer.marker.visible = true; this.target = this.npcs.doomer.pos; return ['Poach Dr. Ada Doom', 'Find her outside the lab'] },
      rack: () => { this.target = this.rackLoot.pos; return ['Lift a GPU from the data-center rack', 'Alarm trips on grab'] },
      deliver3: () => { this.hqMarker.visible = true; this.target = this.hq; return ['Get the rack GPU to HQ', 'Then ring the IPO bell'] },
      free: () => { this.target = null; return ['San Silicon is yours', 'Steal more GPUs · press N for night'] },
    };
    const [t, sub] = S[id]();
    this.objText = t; this.objSub = sub;
    g.events.emit('objective', id);
  }

  say(npc, lines, onDone) {
    this.dialog = { npc, lines, i: 0, onDone };
    this.g.mode = 'talk';
    this.g.events.emit('dialogue', true);
  }

  showCrew() { for (const k of ['anon', 'hype', 'recruiter']) this.npcs[k].group.visible = true; }

  async startCourier() {
    const g = this.g, net = g.net;
    const t = g.player.car ? g.player.car.curP : g.founder.cur;
    for (let k = 0; k < 40; k++) {
      const a = Math.random() * Math.PI * 2, r = 60 + Math.random() * 50;
      const n = net.nearestEdge(t.x + Math.cos(a) * r, t.z + Math.sin(a) * r, 30);
      if (!n || n.e.len < 25) continue;
      const dir = n.e.oneway ? 1 : (Math.random() < 0.5 ? 1 : -1);
      const sp = { e: n.e, dir, s: dir > 0 ? n.s : n.e.len - n.s };
      const p = net.lanePose(sp.e, sp.dir, 0, sp.s, {});
      const d = Math.hypot(p.x - t.x, p.z - t.z);
      if (d < 50 || d > 120 || g.traffic.seen(p.x, p.z)) continue;
      const v = await Vehicle.create(g.scene, 'van', p.x, p.z, Math.atan2(p.fx, p.fz), { paint: 0xF7F3E8, role: 'courier' });
      v.ai = new LaneAI(net, sp.e, sp.dir, 0, sp.s); v.ai.cruise = 13;
      const mk = makeMarker(0x3EE6FF); mk.position.y = v.tpl.size.y + 0.6; v.group.add(mk); v.marker = mk;
      g.vehicles.push(v);
      this.courier = v; this.rams = 0; this.ramCool = 0;
      return;
    }
  }

  onCollision(a, b, force) {
    // player car rams the courier
    const pc = this.g.player.car;
    const patrol = a?.kind === 'police' && a.role === 'traffic' ? a : b?.kind === 'police' && b.role === 'traffic' ? b : null;
    if (pc && patrol && (a === pc || b === pc) && force >= 3.5) {
      this.g.heat.add(1.5);
      this.g.heat.adopt(patrol);
      this.g.events.emit('toast', 'POLICE ALERTED', 'Break line of sight and lose the heat');
    }
    if (this.step === 'ram' && this.courier && pc && ((a === pc && b === this.courier) || (b === pc && a === this.courier)) && this.ramCool <= 0 && force > 0) {
      this.rams++; this.ramCool = 0.8;
      this.g.events.emit('ram', this.rams);
      this.objSub = `Ram it in a car · hits ${this.rams}/3`;
      this.g.heat.add(0.6);
      if (this.rams >= 3) this.dropCrate();
    }
    const pv = this.poach && this.poach.van;
    if (this.step === 'poach' && pv && pc && ((a === pc && b === pv) || (b === pc && a === pv)) && force > 0) this.poach.onHit();
  }

  async dropCrate() {
    const v = this.courier, g = this.g;
    const p = v.curP;
    const h = v.heading();
    const x = p.x - Math.sin(h) * 4, z = p.z - Math.cos(h) * 4;
    this.crate = await Loot.create(g.scene, x, z, { pallet: false });
    this.loot.push(this.crate);
    v.marker.visible = false; v.ai.cruise = 18;
    g.events.emit('toast', 'CARGO DROPPED', 'Grab the crate!');
    this.setStep('grabCrate');
  }

  addCash(n, why) { this.cash += n; this.g.events.emit('cash', n, why); }

  // Escape nav: the chase is won by breaking line of sight, so the objective points at the junction ahead on the
  // player's street and picks the branch whose exit no cruiser can see (a building in the way). Candidates are the
  // branches at that junction; each is judged by a line-of-sight ray from every cruiser to a point 22 m around its
  // corner, using the same 85 m sight rule the pursuit itself uses.
  pickEscapeTurn(here, fwd) {
    const g = this.g, net = g.net;
    const n = net.nearestEdge(here.x, here.z, 40);
    if (!n) return null;
    const sgn = fwd.x * n.dx + fwd.z * n.dz < 0 ? -1 : 1; // which way along the street the player is heading
    // walk past plain bends and short connector stubs to the first real junction: a degree-2 node's only branch is
    // the street continuing, which is not a turn worth pointing at (2nd/Folsom is reached through an 8 m stub)
    let node = sgn > 0 ? n.e.to : n.e.from, prev = n.e, branches = [];
    for (let k = 0; k < 16; k++) {
      const list = (net.adj.get(node) || []).filter((e) => e !== prev);
      const usable = list.filter((e) => e.len >= 12);
      if ((net.deg.get(node) || 0) >= 3 && usable.length) { branches = usable; break; }
      if (list.length !== 1) { branches = usable; break; } // dead end, or only stubs to choose from
      prev = list[0]; node = list[0].from === node ? list[0].to : list[0].from;
    }
    const np = net.nodePos(node);
    if (!np) return null;
    const inx = sgn * n.dx, inz = sgn * n.dz;
    let best = null, fewest = Infinity;
    for (const e2 of branches) {
      if (e2 === n.e || e2.len < 12) continue;
      const s = e2.from === node ? Math.min(22, e2.len - 2) : Math.max(e2.len - 22, 2);
      const q = net.sample(e2, s, {});
      const qy = groundY(q.x, q.z) ?? np.y;
      let seen = 0;
      for (const p of g.heat.pursuers) if (g.heat.hasLOS(p.curP, { x: q.x, y: qy, z: q.z }, p.collider)) seen++;
      if (seen >= fewest) continue;
      const ox = q.x - np.x, oz = q.z - np.z, l = Math.hypot(ox, oz) || 1;
      const cross = inx * (oz / l) - inz * (ox / l); // > 0: the branch bends right of the player's heading
      fewest = seen;
      best = { node, x: np.x, y: np.y, z: np.z, seen, street: e2.name, dir: cross > 0.3 ? 'right' : cross < -0.3 ? 'left' : 'straight' };
    }
    // a dead end with no branch to take: still mark the corner, without a direction
    return best || { node, x: np.x, y: np.y, z: np.z, seen: 0, street: '', dir: 'either' };
  }

  // Re-picked a few times a second, but holds the corner while it is still ahead of the player: near a junction the
  // road network snaps between tiny connector nodes, so a fresh pick each time flipped the instruction left/right
  // every couple of seconds. Once the corner is behind, the next junction ahead is picked.
  escapeNavUpdate(dt, here, fwd) {
    this.escapeT -= dt;
    if (this.escapeT > 0 && this.escapePick) return;
    this.escapeT = 0.8;
    const cur = this.escapePick;
    const ahead = cur ? (cur.x - here.x) * fwd.x + (cur.z - here.z) * fwd.z : -1;
    const dist = cur ? Math.hypot(cur.x - here.x, cur.z - here.z) : 0;
    const pick = cur && ahead > 2 && dist < 260 ? cur : this.pickEscapeTurn(here, fwd);
    if (!pick) {
      this.escapePick = null; if (this.escapeNav) this.escapeNav.visible = false; this.target = null;
      return;
    }
    this.escapePick = pick;
    const p = pick;
    // street-node y is a map datum, not the ground: everything here wants the paving height
    const gy = groundY(p.x, p.z) ?? p.y;
    if (!this.escapeNav) this.escapeNav = this.makeZone({ x: p.x, z: p.z, y: gy }, 0xF2C14E);
    this.escapeNav.position.set(p.x, gy, p.z);
    this.escapeNav.visible = true;
    this.target = { x: p.x, y: gy, z: p.z };
  }

  advanceStage() { this.stage++; this.g.events.emit('stage', this.stageName()); }

  // per frame
  update(dt) {
    const g = this.g, f = g.founder.cur;
    const here = g.player.car ? g.player.car.curP : f;
    if (this.ramCool > 0) this.ramCool -= dt;
    for (const n of Object.values(this.npcs)) n.update(dt, f, this.dialog && this.dialog.npc === n);
    for (const l of this.loot) l.update(dt);
    if (!settings.reducedMotion) {
      if (this.hqMarker.visible) this.hqMarker.userData.mk.rotation.y += dt * 2;
      if (this.escapeNav && this.escapeNav.visible) this.escapeNav.userData.mk.rotation.y += dt * 2;
    }
    // Markers follow the target, not the depth buffer: hide any whose line of sight a building blocks.
    const cam = g.camera.position;
    for (const n of Object.values(this.npcs)) if (n.group.visible) updateMarkerVisibility(g.net, cam, n.marker);
    for (const l of this.loot) if (l.group.visible) updateMarkerVisibility(g.net, cam, l.marker);
    if (this.hqMarker.visible) updateMarkerVisibility(g.net, cam, this.hqMarker.userData.mk);
    if (this.escapeNav && this.escapeNav.visible) updateMarkerVisibility(g.net, cam, this.escapeNav.userData.mk);
    if (this.courier && this.courier.marker) updateMarkerVisibility(g.net, cam, this.courier.marker);
    if (this.poach && this.poach.van && this.poach.van.marker) updateMarkerVisibility(g.net, cam, this.poach.van.marker);
    // dialogue
    if (this.dialog) {
      const d = this.dialog;
      const line = d.lines[d.i];
      g.hud.dialogue(line[0], line[1], `<b>${interactKey()}</b> ${d.i < d.lines.length - 1 ? 'continue' : line[2] || 'got it'}`);
      if (settings.actionHit('interact') || input.hit('KeyE') || input.hit('Enter') || input.hit('Space')) {
        d.i++;
        g.events.emit('talkBlip');
        if (d.i >= d.lines.length) {
          this.dialog = null; g.hud.dialogue(null); g.mode = 'foot'; g.events.emit('dialogue', false); d.onDone && d.onDone();
          // hand control back facing the next objective
          if (this.target) g.rig.turnToward(this.target.x, this.target.z, g.founder.cur);
        }
      }
      return;
    }
    const st = this.step;
    if (st === 'demoDay') this.demoT -= dt;
    const loot =
      st === 'grabGPU' ? this.dockGPU : st === 'grabCrate' ? this.crate : st === 'rack' ? this.rackLoot : null;
    // The pure state machine decides what this step allows; dialogue, loot and cash effects stay here.
    const d = evaluateFrame({
      step: st,
      here,
      hasCar: !!g.player.car,
      carSpeed: g.player.car ? g.player.car.speed : null,
      heat: g.heat.heat,
      // the remappable interact verb (F by default) plus E as the old alias; the pause card lists the bound key
      interact: input.hit('KeyE') || settings.actionHit('interact'),
      demoT: this.demoT || 0,
      lootTaken: !!(loot && loot.taken),
      positions: {
        vc: this.npcs.vc.pos,
        anon: this.npcs.anon.pos,
        hype: this.npcs.hype.pos,
        recruiter: this.npcs.recruiter.pos,
        doomer: this.npcs.doomer ? this.npcs.doomer.pos : null,
        dockGPU: this.dockGPU ? this.dockGPU.pos : null,
        crate: this.crate ? this.crate.pos : null,
        rackLoot: this.rackLoot ? this.rackLoot.pos : null,
        hq: this.hq,
        demo: this.demo,
        courier: this.courier ? this.courier.curP : null,
        poachVan: this.poach && this.poach.van ? this.poach.van.curP : null,
      },
    });

    if (d.kind === 'talk' && d.npc === 'vc') {
      g.hud.prompt(keyed(d.prompt));
      if (d.interact) this.say(this.npcs.vc, [
        ['Vance Capitale', 'You\'re the one pitching “agents that pitch agents”? Adorable. No compute, no term sheet.'],
        ['Vance Capitale', 'Hallucinate Labs just left a GPU on their loading dock. Across the street. <i>I never said that.</i>'],
        ['Vance Capitale', 'Grab it, lose their security, and get it to your garage. Then we talk valuation.', 'on it'],
      ], () => this.setStep(d.next));
    }
    if (d.kind === 'grab' && loot) {
      g.hud.prompt(keyed(d.prompt));
      if (d.interact) {
        loot.take(); this.gpus++;
        g.events.emit('grab');
        if (st === 'grabGPU') { g.heat.add(2); this.setStep(d.next); g.events.emit('toast', 'GPU ACQUIRED', 'Lab security is on you!'); }
        if (st === 'grabCrate') { g.heat.add(1); this.setStep(d.next); if (this.courier) { this.courier.role = 'traffic'; this.courier = null; } }
        if (st === 'rack') { g.heat.add(4); this.setStep(d.next); g.events.emit('toast', 'ALARM!', 'Heat 4 — drones incoming'); g.events.emit('alarm'); }
      }
    }
    if (d.kind === 'escape') {
      if (d.next) this.setStep(d.next);
      else {
        const car = g.player.car;
        if (car) {
          const v = car.body.linvel();
          const fwd = Math.hypot(v.x, v.z) > 1.5 ? v : { x: Math.sin(car.heading()), z: Math.cos(car.heading()) };
          this.escapeNavUpdate(dt, here, fwd);
        } else {
          this.escapePick = null; if (this.escapeNav) this.escapeNav.visible = false; this.target = null;
        }
        const p = this.escapePick;
        const turn = car && p && p.dir !== 'either' ? `<b>TURN ${p.dir.toUpperCase()}</b>${p.street ? ' onto ' + p.street : ''}` : null;
        this.objSub = !car ? `Get in your car (<b>${interactKey()}</b>) · break line of sight`
          : g.heat.anySeen ? (turn ? `${turn} — a building between you and them` : 'They see you — <b>corners, alleys, drifts</b> break their sight')
            : g.heat.droneSees ? 'The drone watches, but heat still drains — <b>keep moving</b>'
              : 'Out of sight… heat draining';
      }
    }
    if (d.kind === 'deliverBlocked') g.hud.prompt(keyed(d.prompt));
    else if (d.kind === 'deliver') {
      if (st === 'deliver1') {
        this.addCash(50000, 'Seed round: $50,000'); this.advanceStage(); this.setStep(d.next);
      } else if (st === 'deliver2') {
        this.addCash(120000, 'GPU flip: $120,000'); this.setStep(d.next);
      } else {
        this.addCash(2500000, 'IPO!'); this.advanceStage(); this.setStep(d.next);
        g.events.emit('ipo');
      }
    }
    if (d.kind === 'talk' && d.npc === 'anon') {
      g.hud.prompt(keyed(d.prompt));
      if (d.interact) this.say(this.npcs.anon, [
        ['@gpu_whale', 'ser. a courier van full of datacenter cards is doing laps of SoMa right now. white van. no escort.'],
        ['@gpu_whale', 'tap it three times and the back doors pop. i\'m just an anon with a feeling. not financial advice.', 'say less'],
      ], () => { this.startCourier(); this.setStep(d.next); });
    }
    if (d.kind === 'ram' && d.target) this.target = d.target;
    if (d.kind === 'talk' && d.npc === 'hype') {
      g.hud.prompt(keyed(d.prompt));
      if (d.interact) this.say(this.npcs.hype, [
        ['Blaze', 'BRO. Demo Day starts in like ninety seconds and my scooter got repo\'d by a robotaxi.'],
        ['Blaze', 'Get me to the Mosc-1 Center and I\'ll post your startup to my 400k followers. Thread incoming. 🧵', 'let\'s ride'],
      ], () => {
        this.demo = this.pickDemo(); this.demoT = 95; this.setStep(d.next); this.npcs.hype.group.visible = false;
      });
    }
    if (st === 'demoDay') {
      this.objSub = `Get there in <span class="num">${Math.max(0, Math.ceil(this.demoT))}</span>s ${g.player.car ? '' : `· get in a car (<b>${interactKey()}</b>)`}`;
      if (d.kind === 'demoArrived') {
        this.addCash(80000, 'Demo Day hype: $80,000');
        this.crew.push('Blaze'); g.heat.drainMul = 1.6;
        g.events.emit('toast', 'BLAZE JOINED THE CREW', 'Heat now drains faster');
        // back on the HQ's sidewalk, along the street tangent (never across it: see Missions.init)
        this.npcs.hype.group.visible = true;
        this.npcs.hype.group.position.set(this.hq.x + this.hq.dx * -3, this.npcs.hype.group.position.y, this.hq.z + this.hq.dz * -3);
        this.advanceStage(); // Demo Day closes the Series A (the IPO is the next stage up, at the rack delivery)
        this.setStep(d.next);
      } else if (d.kind === 'demoTimeout') {
        g.events.emit('toast', 'TOO LATE', 'Blaze is livetweeting your failure'); this.demoT = 95; this.npcs.hype.group.visible = true; this.setStep(d.next);
      }
    }
    if (d.kind === 'talk' && d.npc === 'recruiter') {
      g.hud.prompt(keyed(d.prompt));
      if (d.interact) this.say(this.npcs.recruiter, [
        ['Priya Poach', 'Your cap table is three GPUs and a dream. Series A investors want a <i>name</i>.'],
        ['Priya Poach', 'Dr. Ada Doom just rage-quit a frontier lab. She\'s outside the data center, warning pigeons about the singularity.', 'I\'ll find her'],
      ], async () => { await this.spawnDoomer(); this.setStep(d.next); });
    }
    if (d.kind === 'talk' && d.npc === 'doomer') {
      g.hud.prompt(keyed(d.prompt));
      if (d.interact) this.say(this.npcs.doomer, [
        ['Dr. Ada Doom', 'Let me guess. You want to "move fast". Everyone wants to move fast. Nobody wants to move <i>carefully</i>.'],
        ['You', 'We\'ll have an off switch. A big red one. Possibly two.'],
        ['Dr. Ada Doom', '…Fine. But first we need compute. That rack inside has a spare card. Grab it and I\'ll write the safety memo.'],
        ['Dr. Ada Doom', 'Oh no. ClosedAI just texted. MisAnthropic, ShallowBrain and Hallucinity are on hold. Their van is <i>here</i>.'],
        ['Dr. Ada Doom', 'I\'m weak. If they offer kombucha, I\'m getting in. Box that van in before it reaches their signing.', 'not on my cap table'],
      ], async () => {
        this.crew.push('Ada');
        this.poach = this.poach || new Poach(this);
        const started = await this.poach.start();
        this.setStep(stepTransition('talkDoomer', 'talk', { poachStarted: started }));
      });
    }
    if (d.kind === 'poach') this.updatePoach(dt);
  }

  // Series A talent war (poach.js): the box-in gauge on the objective line, and what winning or losing her costs.
  updatePoach(dt) {
    const g = this.g, P = this.poach, res = P.update(dt);
    if (P.van) this.target = P.van.curP;
    if (res === 'won') {
      const was = P.adaIn, R = P.rivalDef;
      P.release();
      g.audio && g.audio.play('chime', 0.8, 1.1); g.rig.shake(0.2, 0.25);
      this.addCash(150000, `Ada stays · ${R.name} offer void: $150,000`);
      const wrecked = P.wrecked;
      setTimeout(() => g.events.emit('toast', wrecked ? 'VAN WRECKED' : 'VAN BOXED IN', wrecked ? '“I\'m fine. The kombucha didn\'t make it.” — Ada' : was ? '“They promised equity in a vibe. I almost signed.” — Ada' : '“I wasn\'t going to get in. Probably.” — Ada'), 1800);
      this.setStep(stepTransition('poach', 'poachWon'));
      return;
    }
    if (res === 'signed') {
      const fee = Math.min(this.cash, 25000);
      this.cash -= fee;
      const { old, R } = P.nextRival();
      g.audio && g.audio.play('err', 0.8);
      g.events.emit('toast', `ADA SIGNED WITH ${old.name.toUpperCase()}`, `…and ${R.name} poached her at the door. -$${fee.toLocaleString('en-US')} recruiter fee`);
    }
    if (!P.van) return;
    const R = P.rivalDef, car = g.player.car;
    const pct = Math.round((100 * P.box) / BOX_TIME);
    this.objText = `Stop the ${R.name} poaching van`;
    this.objSub = !P.adaIn ? 'It\'s pulling up for Ada — <b>block its lane</b> before she gets in'
      : !car ? `Get in a car (<b>${interactKey()}</b>) · it's taking Ada to their signing`
        : P.box > 0 ? `BOXED IN <span class="num">${pct}%</span> — hold it there`
          : `Get <b>in front</b> of it in its lane and stop · signing in <span class="num">${Math.round(P.distLeft())}</span> m`;
  }

  pickDemo() {
    const net = this.g.net, s = this.spawn;
    for (const d of [420, 360, 300]) {
      for (let k = 0; k < 12; k++) {
        const a = k * 0.52;
        const x = this.hq.x + Math.cos(a) * d, z = this.hq.z + Math.sin(a) * d;
        const n = net.nearestEdge(x, z, 40);
        if (n && Math.abs(x) < 700 && Math.abs(z) < 1050) return { x: n.qx, z: n.qz, y: groundY(n.qx, n.qz) ?? 5 };
      }
    }
    return { x: s.x, z: s.z, y: 5 };
  }

  async spawnDoomer() {
    const g = this.g, fp = g.city.footprints;
    const dc = fp.filter((f) => f.type === 'data_center');
    const b = dc.length ? dc[0] : fp[Math.floor(fp.length / 2)];
    // Ada waits on a street a van can drive away along (the data center's own stub of Spear St is a one-way dead end,
    // which the Series A poaching van could only stop at): the nearest edge >= 40 m with a direction traffic may take,
    // on the kerb to the right of that direction (where the van pulls up), clear of the junction boxes at its ends.
    const net = g.net, traps = net.traps();
    let w = null, bd = 150, side = 0;
    for (const e of net.edges) {
      if (e.len < 40) continue;
      const open = (e.oneway ? [1] : [1, -1]).find((d) => !traps.has(`${e.id}:${d}`));
      if (!open) continue;
      const pr = net.project(e, b.cx, b.cz);
      if (pr.d >= bd) continue;
      const q = net.sample(e, Math.min(Math.max(pr.s, 14), e.len - 14), {});
      bd = pr.d; w = { e, qx: q.x, qz: q.z, dx: q.dx, dz: q.dz }; side = open;
    }
    if (!w) { w = net.nearestEdge(b.cx, b.cz, 150); side = w ? Math.sign((b.cx - w.qx) * -w.dz + (b.cz - w.qz) * w.dx) || 1 : 1; }
    let px = w ? w.qx : b.cx, pz = w ? w.qz : b.cz;
    if (w) {
      const off = w.e.half + ZONE.frontage;
      if (net.insideBuilding(px - w.dz * side * off, pz + w.dx * side * off, 0.6)) side = -side;
      px += -w.dz * side * off; pz += w.dx * side * off;
    }
    this.npcs.doomer = await NPC.create(g.scene, CAST.doomer, px, pz, 0);
    const rx = px + (w ? w.dx * 6 : 3), rz = pz + (w ? w.dz * 6 : 3);
    this.rackLoot = await Loot.create(g.scene, rx, rz, { pallet: true });
    this.loot.push(this.rackLoot);
    this.rackLoot.taken = false;
  }

  onCaptured() {
    const g = this.g;
    const lost = Math.round(this.cash * 0.2);
    this.cash -= lost;
    const next = stepTransition(this.step, 'captured');
    if (next === 'grabGPU') { this.gpus = Math.max(0, this.gpus - 1); this.setStep(next); }
    else if (next === 'grabCrate') { this.gpus = Math.max(0, this.gpus - 1); this.crate.respawn(); this.setStep(next); }
    else if (next === 'rack') { this.gpus = Math.max(0, this.gpus - 1); this.rackLoot.respawn(); this.setStep(next); }
    g.events.emit('toast', 'BUSTED', lost ? `Security fined you $${lost.toLocaleString('en-US')}` : 'They took the GPU back');
  }
}
