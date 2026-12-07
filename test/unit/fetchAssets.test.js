import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { run } from '../../tools/fetch-assets.mjs';

function makeFs(files = {}) {
  const existing = new Set(Object.keys(files).map((p) => path.join('/fake', p)));
  const contents = new Map(Object.entries(files).map(([p, content]) => [path.join('/fake', p), content]));

  return {
    existsSync(p) {
      return existing.has(p);
    },

    readFileSync(p) {
      if (!contents.has(p)) {
        throw new Error(`File not found: ${p}`);
      }

      return contents.get(p);
    },

    writeFileSync(p, content) {
      existing.add(p);
      contents.set(p, content);
    },

    unlinkSync(p) {
      existing.delete(p);
      contents.delete(p);
    },
  };
}

function makeSpawn(downloadStatus = 0) {
  const calls = [];

  function spawn(cmd, args) {
    calls.push({ cmd, args });

    if (args[0] === '--version') {
      return { status: 0 };
    }

    return { status: downloadStatus };
  }

  return { spawn, calls };
}

function makeRun(files, argv, downloadStatus = 0) {
  const fs = makeFs(files);
  const { spawn, calls } = makeSpawn(downloadStatus);
  const logs = [];

  const code = run({
    argv,
    root: '/fake',
    fs,
    spawn,
    log: (message) => logs.push(message),
    error: (message) => logs.push(message),
  });

  return { code, calls, logs, fs };
}
const catalog = JSON.stringify({
  dataset: 'ds',
  revision: 'rev',
});

const tiers = JSON.stringify({
  tiers: {
    boot: {
      city: ['sf-city/streets.json'],
      rest: ['a.glb'],
    },
  },
});

function bootOnlyFiles() {
  return {
    'tools/catalog.json': catalog,
    'tools/asset-tiers.json': tiers,

    [path.join('public', 'assets', 'gt-gpu', 'sf-city', 'streets.json')]: '',
    [path.join('public', 'assets', 'gt-gpu', 'a.glb')]: '',
  };
}
test('--check --tier boot on a boot-only install returns 0', () => {
  const { code } = makeRun(bootOnlyFiles(), ['--check', '--tier', 'boot']);

  assert.equal(code, 0);
});
test('default --check on a boot-only install returns 1', () => {
  const { code } = makeRun(bootOnlyFiles(), ['--check']);

  assert.equal(code, 1);
});
test('default fetch on a boot-only install starts a download without --force', () => {
  const { calls } = makeRun(bootOnlyFiles(), []);

  const downloadCalls = calls.filter(({ args }) => args[0] === 'download');

  assert.equal(downloadCalls.length, 1);
});
test('--tier boot on a complete boot install does not call download', () => {
  const { calls } = makeRun(bootOnlyFiles(), ['--tier', 'boot']);

  const downloadCalls = calls.filter(({ args }) => args[0] === 'download');

  assert.equal(downloadCalls.length, 0);
});
test('successful full download creates the completion marker', () => {
  const { code, fs } = makeRun(bootOnlyFiles(), [], 0);

  const marker = path.join('/fake', 'public', 'assets', 'gt-gpu', '.full-fetch-complete');

  assert.equal(code, 0);
  assert.equal(fs.existsSync(marker), true);
});
test('failed full download does not create the completion marker', () => {
  const { code, fs } = makeRun(bootOnlyFiles(), [], 1);

  const marker = path.join('/fake', 'public', 'assets', 'gt-gpu', '.full-fetch-complete');

  assert.equal(code, 1);
  assert.equal(fs.existsSync(marker), false);
});
test('failed forced full download removes an old completion marker', () => {
  const files = {
    ...bootOnlyFiles(),
    [path.join('public', 'assets', 'gt-gpu', '.full-fetch-complete')]: '',
  };

  const { code, fs } = makeRun(files, ['--force'], 1);

  const marker = path.join('/fake', 'public', 'assets', 'gt-gpu', '.full-fetch-complete');

  assert.equal(code, 1);
  assert.equal(fs.existsSync(marker), false);
});
