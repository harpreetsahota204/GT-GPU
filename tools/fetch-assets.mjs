#!/usr/bin/env node

// Download the pinned game asset set into public/assets/gt-gpu.
//
// Assets are not stored in git. They live in the Hugging Face dataset recorded in
// tools/catalog.json (dataset + revision), which makes every checkout reproducible.
//
// Usage:
//   node tools/fetch-assets.mjs                  # download the full set (no-op if already present)
//   node tools/fetch-assets.mjs --check          # report presence without downloading
//   node tools/fetch-assets.mjs --force          # download even if the directory looks populated
//   node tools/fetch-assets.mjs --tier boot      # download only the spawn-area boot subset
//   node tools/fetch-assets.mjs --check --tier boot
//
// Tiers are recorded in tools/asset-tiers.json. The full set stays the default;
// --tier full is accepted as an explicit spelling of it.

import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function run({
  argv,
  root,
  fs = { existsSync, readFileSync, unlinkSync, writeFileSync },
  spawn = spawnSync,
  log = console.log,
  error = console.error,
}) {
  const TARGET = path.join(root, 'public/assets/gt-gpu');
  const FULL_FETCH_MARKER = path.join(TARGET, '.full-fetch-complete');

  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'tools/catalog.json'), 'utf8'));

  const { dataset, revision } = catalog;

  function readTiers() {
    const file = path.join(root, 'tools/asset-tiers.json');

    if (!fs.existsSync(file)) return { tiers: {} };

    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  const tierManifest = readTiers();

  /**
   * Value of `--name value` or `--name=value`, or undefined.
   */
  function option(name) {
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === name) return argv[i + 1] ?? '';
      if (argv[i].startsWith(`${name}=`)) {
        return argv[i].slice(name.length + 1);
      }
    }

    return undefined;
  }

  const has = (flag) => argv.includes(flag);

  /**
   * Resolve a tier to its explicit file list, or null for the full dataset.
   */
  function resolveTier(name) {
    if (name === 'full') return null;

    const tier = tierManifest.tiers?.[name];

    if (!tier) {
      const known = ['full', ...Object.keys(tierManifest.tiers || {})].join(', ');

      throw new Error(`unknown tier "${name}" (known: ${known})`);
    }

    const files = [...(tier.city || []), ...(tier.rest || [])];

    if (files.length === 0) {
      throw new Error(`tier "${name}" has no files`);
    }

    for (const f of files) {
      if (typeof f !== 'string' || path.isAbsolute(f) || f.split('/').includes('..')) {
        throw new Error(`tier "${name}" has an invalid path: ${f}`);
      }
    }

    return { name, files };
  }

  const requestedTier = option('--tier');

  let tier;

  try {
    tier = requestedTier === undefined ? null : resolveTier(requestedTier);
  } catch (e) {
    error(e.message);
    return 1;
  }

  const missing = tier ? tier.files.filter((f) => !fs.existsSync(path.join(TARGET, f))) : [];

  // The full-fetch marker is created only after a successful full dataset download.
  // A tier check independently tests every file the tier actually needs.
  function looksFetched() {
    return fs.existsSync(FULL_FETCH_MARKER);
  }

  log(`dataset:  ${dataset}`);
  log(`revision: ${revision}`);
  log(`target:   ${path.relative(root, TARGET)}`);
  log(`tier:     ${tier ? `${tier.name} (${tier.files.length} files)` : 'full (default)'}`);

  if (has('--check')) {
    if (tier) {
      if (missing.length === 0) {
        log(`status:   present — tier ${tier.name} complete (${tier.files.length}/${tier.files.length} files)`);
        return 0;
      }

      log(
        `status:   missing ${missing.length}/${tier.files.length} tier ${tier.name} files — run \`npm run assets:fetch -- --tier ${tier.name}\``,
      );

      for (const f of missing.slice(0, 10)) {
        log(`  - ${f}`);
      }

      if (missing.length > 10) {
        log(`  … and ${missing.length - 10} more`);
      }

      return 1;
    }

    if (looksFetched()) {
      log('status:   present');
      return 0;
    }

    log('status:   missing — run `npm run assets:fetch`');
    return 1;
  }

  if (!has('--force')) {
    if (tier && missing.length === 0) {
      log(`status:   tier ${tier.name} already present (use --force to re-download)`);
      return 0;
    }

    if (!tier && looksFetched()) {
      log('status:   already present (use --force to re-download)');
      return 0;
    }
  }

  // Explicit file paths for a tier; no file arguments means the whole dataset.
  const download = (cmd) =>
    spawn(
      cmd,
      [
        'download',
        dataset,
        ...(tier ? tier.files : []),
        '--repo-type',
        'dataset',
        '--revision',
        revision,
        '--local-dir',
        TARGET,
      ],
      { cwd: root, stdio: 'inherit' },
    );

  const cliHas = (cmd) => spawn(cmd, ['--version'], { stdio: 'ignore' }).status === 0;

  function runDownload(cmd) {
    // Invalidate an old full-fetch marker before attempting a new full download.
    if (!tier && fs.existsSync(FULL_FETCH_MARKER)) {
      fs.unlinkSync(FULL_FETCH_MARKER);
    }

    const r = download(cmd);
    const status = r.status ?? 1;

    if (status === 0 && !tier) {
      fs.writeFileSync(FULL_FETCH_MARKER, '');
    }

    return status;
  }

  if (cliHas('hf')) {
    return runDownload('hf');
  } else if (cliHas('huggingface-cli')) {
    return runDownload('huggingface-cli');
  }

  error('\nThe Hugging Face CLI is required. Install it, then re-run:\n');
  error('  python3 -m pip install -U "huggingface_hub[cli]"\n  npm run assets:fetch\n');

  return 1;
}

// Run directly when executed from the command line.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(run({ argv: process.argv.slice(2), root: ROOT }));
}
