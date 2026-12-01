/**
 * SponsorKit configuration for Qedium (https://github.com/Qedium).
 *
 * The wall is refreshed by `.github/workflows/sponsors.yml` and rendered to
 * `sponsorkit/sponsors.svg`, which is embedded in the organization profile.
 *
 * This file deliberately does not import from `sponsorkit`: CI runs the CLI via
 * `pnpm dlx sponsorkit@19`, so the package lives outside the repo's
 * `node_modules` and would not be resolvable from this config file.
 */

import { existsSync, readFileSync } from 'node:fs';
import process from 'node:process';

// Afdian settles in CNY while SponsorKit tiers on USD; use one exchange rate for
// both the provider and the tier thresholds so they line up exactly.
const CNY_PER_USD = 6.5;
const cny = (amount: number): number => amount / CNY_PER_USD;

const KOFI_DATA_FILE = './sponsorkit/kofi-events.json';

function hasKofiEvents(): boolean {
  try {
    if (!existsSync(KOFI_DATA_FILE)) return false;
    const parsed = JSON.parse(readFileSync(KOFI_DATA_FILE, 'utf8')) as { events?: unknown[] };
    return Array.isArray(parsed.events) && parsed.events.length > 0;
  } catch {
    return false;
  }
}

const activeProviders: string[] = [];
if (process.env.SPONSORKIT_AFDIAN_USER_ID?.trim() && process.env.SPONSORKIT_AFDIAN_TOKEN?.trim()) {
  activeProviders.push('afdian');
}
if (hasKofiEvents()) {
  activeProviders.push('kofi');
}

// Mirrors sponsorkit's `tierPresets` so avatars grow with the monthly amount.
const presets = {
  small: {
    avatar: { size: 35 },
    boxWidth: 38,
    boxHeight: 38,
    container: { sidePadding: 30 },
  },
  base: {
    avatar: { size: 40 },
    boxWidth: 48,
    boxHeight: 48,
    container: { sidePadding: 30 },
  },
  medium: {
    avatar: { size: 50 },
    boxWidth: 80,
    boxHeight: 90,
    container: { sidePadding: 20 },
    name: { maxLength: 10 },
  },
  large: {
    avatar: { size: 70 },
    boxWidth: 95,
    boxHeight: 115,
    container: { sidePadding: 20 },
    name: { maxLength: 16 },
  },
  xl: {
    avatar: { size: 90 },
    boxWidth: 120,
    boxHeight: 130,
    container: { sidePadding: 20 },
    name: { maxLength: 20 },
  },
};

export default {
  // Enable Afdian when credentials are set and Ko-fi once recorded events exist
  // (avoids an unnecessary currency-rate fetch when kofi-events.json is empty).
  providers: activeProviders.length > 0 ? activeProviders : ['afdian'],

  afdian: {
    // userId / token come from SPONSORKIT_AFDIAN_USER_ID / SPONSORKIT_AFDIAN_TOKEN.
    exchangeRate: CNY_PER_USD,
  },

  kofi: {
    // Ko-fi has no pull API, so events are appended to this file by
    // `scripts/kofi-append.ts` via `infra/kofi-relay/worker.js`
    // (`repository_dispatch: kofi`) or manual `workflow_dispatch`.
    dataFile: KOFI_DATA_FILE,
  },

  // Reserved for future channels — uncomment and fill in credentials to extend.
  // github: {
  //   login: 'Qedium',
  //   type: 'organization',
  // },
  // opencollective: {
  //   slug: 'qedium',
  // },
  // patreon: {
  //   // token: process.env.SPONSORKIT_PATREON_TOKEN,
  // },

  // Emit only the main SVG so the output directory stays clean.
  outputDir: 'sponsorkit',
  formats: ['svg'],
  renderer: 'tiers',
  width: 800,

  // Every tier is rendered. Avatar size grows with the monthly amount and the
  // highest tier (¥150) is pinned to the top because SponsorKit sorts tiers by
  // amount. Exactly one tier must omit `monthlyDollars` to act as the catch-all.
  tiers: [
    {
      title: '¥150 · Diamond',
      monthlyDollars: cny(150),
      preset: presets.xl,
    },
    {
      title: '¥50 · Gold',
      monthlyDollars: cny(50),
      preset: presets.large,
    },
    {
      title: '¥15 · Silver',
      monthlyDollars: cny(15),
      preset: presets.medium,
    },
    {
      title: '¥5 · Bronze',
      monthlyDollars: cny(5),
      preset: presets.base,
    },
    {
      // One-time tips and amounts below ¥5 fall back here.
      title: 'Backers',
      preset: presets.small,
    },
  ],
};
