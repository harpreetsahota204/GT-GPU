// Grand Theft GPU — entry point: builds San Silicon, then starts the fixed-step game loop.
import { createRenderer } from '../core/renderer.js';
import { initPhysics, groundY, phys } from '../core/physics.js';
import { buildCity, finishCity } from '../world/city.js';
import { createSky } from '../world/sky.js';
import { startGameLoop } from '../core/loop.js';
import { TEST_MODE, DEBUG } from '../core/config.js';
import { input, initInput } from '../core/input.js';
import { Founder } from '../entities/founder.js';
import { CameraRig } from '../systems/camera.js';
import { RoadNet } from '../world/roadnet.js';
import { buildStreets, buildCrossings, fillRoadJoins } from '../world/streetmesh.js';
import { ZONE, acrossStreet } from '../world/band.js';
import { loadJSON } from '../core/assets.js';
import { Events } from '../utils/events.js';
import { PlayerControl } from '../systems/player.js';
import { Traffic } from '../systems/traffic.js';
import { Vehicle } from '../entities/vehicle.js';
import { buildProps } from '../world/props.js';
import { FootGraph, Peds } from '../systems/peds.js';
import { buildPedNavMesh } from '../world/pednav.js';
import { HUD } from '../ui/hud.js';
import { Minimap } from '../ui/minimap.js';
import { PauseMenu } from '../ui/pause.js';
import { Missions } from '../systems/missions.js';
import { Heat } from '../systems/heat.js';
import { AudioSys } from '../systems/audio.js';
import { FX, lampHalos } from '../systems/fx.js';
import { buildBounds } from '../world/bounds.js';
import { buildLandmarks } from '../world/landmarks.js';
import { buildHorizon } from '../world/horizon.js';
import { wireFeedback } from '../systems/feedback.js';
import { buildCableCar } from '../systems/tram.js';
import { buildMicromobility } from '../world/micromobility.js';
import { Ride } from '../systems/ride.js';
import { Intro } from '../systems/intro.js';
import { prefetchBoot } from '../core/prefetch.js';
import { buildDistrictIndex, districtAt } from '../world/district.js';
import { installSessionState } from '../systems/sessionState.js';

// Test-only modules are loaded on demand. A normal production boot neither downloads nor
// parses the harness; ?test=1 pulls these chunks in parallel before the world is built.
const [testkeys, selftest, telemetry, chasebot, kerbride, tramProbe, tramKeys, looseKeys, frontage, launchwatch] = TEST_MODE
  ? await Promise.all([
      import('../harness/testkeys.js'),
      import('../harness/selftest.js'),
      import('../harness/telemetry.js'),
      import('../harness/chasebot.js'),
      import('../harness/kerbride.js'),
      import('../harness/tramProbe.js'),
      import('../harness/tramKeys.js'),
      import('../harness/looseKeys.js'),
      import('../harness/frontage.js'),
      import('../harness/launchwatch.js'),
    ])
  : [];

const { renderer, camera, scene, composer } = createRenderer();
initInput(renderer.domElement);
prefetchBoot(); // the startup chain's downloads, started now so they overlap the work below (core/prefetch.js)
await initPhysics();
const sky = createSky(scene, renderer);
const city = await buildCity(scene);
const [streetsData, pathsData, poisData] = await Promise.all([loadJSON('sf-city/streets.json'), loadJSON('sf-city/paths.json'), loadJSON('sf-city/pois.json')]);
const net = new RoadNet(streetsData, city.footprints);
city.streetStats = buildStreets(net, scene, city.ground);
city.fillStats = fillRoadJoins(net, city.meshes.roads, city.ground).fillStats; // asphalt round the outside of bends, in the city's own roads mesh
// Refresh the query BVH before the boot-time ground rays. buildCrossings drops a stripe when its
// ground ray misses, and the world has never stepped by this point, so without this the crossing
// quads were silently skipped (0 of ~7.6k stripes were ever built).
phys.world.step();
city.crossingStats = buildCrossings(pathsData, net, scene);
await document.fonts.load('64px "Bebas Neue"').catch(() => {});
// facades + building colliders from the set-back footprints: after the step, so each storefront finds the paving in
// front of its wall (facades.js), then a second step so later ground rays see the buildings as before
finishCity(city, net, scene);
phys.world.step();
// Spawn: the sidewalk of 2nd Street between Natoma and Minna, facing up toward downtown.
const sEdge = net.nearestEdge(8, -84, 60);
{ // mid-block on the Natoma -> Minna block, so car, VC and GPU sit inside the block
  const p = net.sample(sEdge.e, 20, {});
  sEdge.qx = p.x; sEdge.qz = p.z; sEdge.s = 20; sEdge.dx = p.dx; sEdge.dz = p.dz;
}
const sYaw = Math.atan2(sEdge.dx, sEdge.dz);
const spawn = { fx: Math.sin(sYaw), fz: Math.cos(sYaw), half: sEdge.e.half };
spawn.rx = -spawn.fz; spawn.rz = spawn.fx;
spawn.x = sEdge.qx + spawn.rx * (sEdge.e.half + ZONE.walk); spawn.z = sEdge.qz + spawn.rz * (sEdge.e.half + ZONE.walk);
// keep mission spots clear: the dock GPU (same placement rule as Missions.init) and Vance
const along = (a, lat) => ({ x: spawn.x + spawn.fx * a + spawn.rx * lat, z: spawn.z + spawn.fz * a + spawn.rz * lat });
const gpuSpot = along(21, -acrossStreet(spawn.half, ZONE.walk, ZONE.walk)), vcSpot = along(15, 1.3); // the far sidewalk's walk line
const avoidZones = [{ x: spawn.x + spawn.fx * 10, z: spawn.z + spawn.fz * 10, r: 13 },
  { ...gpuSpot, r: 5, all: true }, { ...vcSpot, r: 2.5, all: true },
  { ...along(21, -(spawn.half + 0.8)), r: 4, all: true }, // and the kerb you cross to reach the pallet
  { ...Missions.prototype.pickHQ.call({ g: { net }, spawn }), r: 8 }]; // HQ zone + its NPCs: no park bed
const props = await buildProps(net, scene, avoidZones, { paths: pathsData, streets: streetsData });
// parked bikes, scooters and bike-share docks (rideable: systems/ride.js), kept clear of the same mission spots
const micro = await buildMicromobility(net, scene, props, { avoid: avoidZones, spawn });
const bounds = buildBounds(scene, city.bounds);
buildLandmarks(scene);
buildHorizon(scene);
phys.world.step();

const gy = groundY(spawn.x, spawn.z) ?? 8;
const founder = await Founder.create(scene, spawn.x, gy, spawn.z, sYaw);
Founder.net = net; // hit reactions: splat against walls
const rig = new CameraRig(camera);
rig.yaw = sYaw;
const game = {
  net, scene, camera, renderer, composer, city, founder, rig, sky, mode: 'foot', vehicles: [], events: new Events(), pathsData, streetsData, poisData, props, bounds,
  phys, groundY, spawn, hitstop: 0,
};
// Neighbourhood tags for pedestrian motion (world/district.js): built once from the map data the game already
// holds, so the crowd can pick an idle/loiter deck for wherever a person is standing.
game.district = buildDistrictIndex({ footprints: city.footprints, streets: streetsData, pois: poisData, parks: props.P.lawn, spawn });
game.districtAt = (x, z) => districtAt(game.district, x, z);
// Only test mode and ?debug=1 expose the game object; a normal production load keeps it private.
if (TEST_MODE || DEBUG) window.__game = game;
founder.events = game.events; // landing thud / camera settle (feedback.js)
game.input = input;
game.player = new PlayerControl(game);
game.micro = micro;
game.ride = new Ride(game, micro);
if (TEST_MODE) { // ride proof lines: where it started and ended, how far, how fast (Shift and not), how long on the carriageway
  const at = (q) => `${q.x.toFixed(1)},${q.z.toFixed(1)}`;
  game.events.on('rideStart', (it) => console.error(`RIDE start ${it.kind} at ${at(it)}`));
  game.events.on('rideEnd', (it) => {
    const r = game.ride.trip, w = micro.tpl[it.kind].wheels[0];
    console.error(`RIDE end ${it.kind} at ${at(it)} ridden ${r.dist.toFixed(1)} m in ${r.t.toFixed(1)} s, max ${r.vmax.toFixed(1)} m/s, throttle ${r.thr.toFixed(1)} s, sprint ${r.sprint.toFixed(1)} s, front wheel blocked ${r.blocked.toFixed(1)} s, capsule held ${r.stuck.toFixed(1)} s (groups ${r.stuckBy}), worst wrist-to-grip ${((r.grip || 0) * 100).toFixed(1)} cm (out of reach by ${((r.short || 0) * 100).toFixed(1)} cm, shoulder-to-grip fwd/up/out ${r.shortV || "-"}, arm ${game.ride.arm ? (game.ride.arm.lU + game.ride.arm.lF).toFixed(2) : "-"} m), worst ankle-to-pedal ${it.kind === 'bike' ? ((r.pedal || 0) * 100).toFixed(1) : "-"} cm (leg ${it.kind === 'bike' && game.ride.leg ? (game.ride.leg.lT + game.ride.leg.lC).toFixed(2) : "-"} m), wheel r ${w.r.toFixed(3)} m drawn ${micro.rigTurns(it.kind).toFixed(1)} turns (rolling ${(r.dist / (2 * Math.PI * w.r)).toFixed(1)}), carriageway ${r.road.toFixed(1)} s, sidewalk ${r.walk.toFixed(1)} s, founder at ${at(founder.cur)}`);
  });
  game.events.on('rideCrash', (sp) => console.error(`RIDE crash at ${sp.toFixed(1)} m/s`));
  game.events.on('exitCar', (car) => { // the drive just ended: top speed and pickup, Shift boost held or not
    const t = game.player.trip, f = (v) => (v < 0 ? '-' : v.toFixed(2));
    console.error(`DRIVE end ${car.kind} ${t.t.toFixed(1)} s, max ${t.vmax.toFixed(1)} m/s, Shift boost ${t.boost.toFixed(1)} s, 0-15 m/s ${f(t.t15)} s, 0-20 m/s ${f(t.t20)} s`);
  });
  game.events.on('rideDock', (it, d) => {
    const st = micro.items.filter((q) => q.kind === 'dock' && Math.hypot(q.x - d.x, q.z - d.z) < 4.5);
    console.error(`REDOCK ${it.kind} into the dock at ${at(d)}; station ${st.length} docks, ${st.filter((q) => q.occupied).length} filled`);
  });
}
game.hud = new HUD();
const intro = TEST_MODE ? null : new Intro(game, gpuSpot);
game.intro = intro;
game.minimap = new Minimap(game.hud.mctx, net, city.footprints, city.meshes.terrain);
game.fx = new FX(scene);
game.halos = lampHalos(scene, props.lampList);
game.audio = new AudioSys();
game.heat = new Heat(game);
props.stream(founder.cur, true);
micro.stream(founder.cur, true);
if (TEST_MODE) {
  console.error('PACKPROPS ' + JSON.stringify(props.packStats));
  console.error('MICRO ' + JSON.stringify(micro.stats));
  // exact render cost of the parked fleet: the same frame drawn with and without its BatchedMesh (logging only)
  setTimeout(() => {
    const draw = () => { renderer.info.reset(); composer.render(); return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles }; };
    const on = draw(); micro.mesh.visible = false; const off = draw(); micro.mesh.visible = true;
    console.error('MICROCOST ' + JSON.stringify({ calls: on.calls - off.calls, tris: on.tris - off.tris, shown: micro.stats.shown, multiDraw: !!renderer.extensions.get('WEBGL_multi_draw') }));
  }, 6000);
}

// The founder's own car: kerbside, a few metres ahead on the spawn side.
{
  const dir = sEdge.e.oneway ? 1 : (spawn.fx * sEdge.dx + spawn.fz * sEdge.dz >= 0 ? 1 : -1);
  const s = (dir > 0 ? sEdge.s : sEdge.e.len - sEdge.s) + 9;
  const p = net.lanePose(sEdge.e, dir, net.lanesFor(sEdge.e, dir) - 1, s, {});
  const off = sEdge.e.half - 1.1 - Math.abs(net.laneOffset(sEdge.e, dir, net.lanesFor(sEdge.e, dir) - 1));
  p.x += -p.fz * off; p.z += p.fx * off;
  game.parkedCar = await Vehicle.create(scene, 'muscle', p.x, p.z, Math.atan2(p.fx, p.fz), { paint: 0xB85C38, role: 'parked' });
  game.vehicles.push(game.parkedCar);
}
game.traffic = new Traffic(game, 16);
await game.traffic.fillHero(sEdge);
await game.traffic.fill(founder.cur, 6);
game.tram = await buildCableCar(game, sEdge.e, sEdge.s, 45, 175);
if (TEST_MODE) {
  game.tram.probe = tramProbe.contactProbe(game, game.tram, game.tram.mesh, game.tram.colliders, game.tram.size);
  tramKeys.installSetupKeys(game, game.tram, game.tram.poseAt);
}
game.missions = new Missions(game, spawn);
await game.missions.init();
// The crowd streams in after the loading screen: its 27 bodies (1-5 MB each) and their atlas took seconds the
// player spent looking at the loading art. Loiterers wait for fill, which builds the crowd atlas every crowd body
// needs first (avatar.js atlasCrowdBodies). Everything that reads peds.list copes with it growing meanwhile.
const pedT0 = performance.now();
game.peds = new Peds(game, new FootGraph(pathsData, net), 22);
// The Space build enables a per-second world-state sampler for its dataset recorder (video +
// inputs + what the world was doing); every other build compiles it out entirely.
installSessionState(game);
const loiterSpots = []; // storefront groups on both sidewalks ahead of spawn (pairs face each other)
{
  const far = -acrossStreet(spawn.half, ZONE.walk, ZONE.walk); // the far side's walk line
  for (const [a, lat, face] of [[21, 1.4, 1], [22.2, 1.0, -1], [33, 1.3, 0], [12, far, 1], [13.1, far - 0.4, -1], [27, far, 0]]) {
    const p = along(a, lat);
    const yaw = face === 0 ? Math.atan2(-spawn.rx * Math.sign(lat), -spawn.rz * Math.sign(lat)) : Math.atan2(spawn.fx * face, spawn.fz * face);
    loiterSpots.push({ ...p, yaw });
  }
}
game.peds.fill(founder.cur, { x: spawn.fx, z: spawn.fz })
  .then(() => game.peds.addLoiterers(loiterSpots))
  // test mode: how varied the crowd looks from the spawn view, and how long the bodies took (logging only)
  .then(() => { if (TEST_MODE) console.error('PEDVARIETY ' + JSON.stringify({ ...game.peds.variety(founder.cur), loadMs: Math.round(performance.now() - pedT0) })); })
  .catch((err) => console.warn('crowd load', err));
// Pedestrian NavMesh (Yuka), generated by tools/navmesh.mjs from the street/path/building data: built after the
// first frames so it never delays the start. Until it is ready (or if it fails to load) everyone walks the
// FootGraph, which stays the default; for now only Peds.navTo walkers use the mesh.
// The navmesh is tracked with the source (not the asset dataset), so it follows the app base, not the asset origin.
setTimeout(() => loadJSON(import.meta.env.BASE_URL + 'assets/nav/ped-navmesh.json').then((d) => {
  const t = performance.now();
  game.pedNav = buildPedNavMesh(d);
  game.pedNavMs = Math.round(performance.now() - t);
  console.info(`[pednav] ${game.pedNav.regions.length} regions, ${d.stats.walkableM2} m2 walkable, built in ${game.pedNavMs} ms`);
}).catch((err) => console.warn('ped navmesh unavailable, walk graph only', err)), 1500);
wireFeedback(game);
game.pause = new PauseMenu(game);
if (TEST_MODE) {
  testkeys.setupTestKeys(game);
  looseKeys.installLooseTestKeys(game, props, input, groundY);
  frontage.installFrontageKeys(game, input);
  selftest.installSelfTest(game);
  launchwatch.installLaunchWatch(game); // logs LAUNCH/BUMP: what the player's car hit when it leaves the ground
  game.telemetry = new telemetry.Telemetry(game);
  game.chaseBot = new chasebot.ChaseBot(game);
  game.kerbRide = new kerbride.KerbRide(game);
  game.events.on('rideCrash', (sp) => game.kerbRide.onCrash(sp));
}

input.onKey((code) => {
  game.audio.unlock();
  game.hud.hideTitle();
  if (code === 'KeyN') sky.toggleNight();
  if (code === 'KeyQ' && game.player.car) { const track = game.audio.setRadio(game.audio.station + 1); if (track) game.hud.radio(track); }
});
window.addEventListener('pointerdown', () => { game.audio.unlock(); game.hud.hideTitle(); });

// Show the game: fade the loading card, then start the frame loop.
const ld = document.getElementById('loading');
if (ld) { ld.style.opacity = '0'; setTimeout(() => ld.remove(), 700); }
startGameLoop(game);
