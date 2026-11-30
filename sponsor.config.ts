import { defineConfig, tierPresets } from 'sponsorkit';

/**
 * SponsorKit configuration for Qedium (https://github.com/Qedium).
 *
 * The wall is refreshed by `.github/workflows/sponsors.yml` and rendered to
 * `sponsorkit/sponsors.svg`, which is embedded in the organization profile.
 */

// Afdian settles in CNY while SponsorKit tiers on USD; use one exchange rate for
// both the provider and the tier thresholds so they line up exactly.
const CNY_PER_USD = 6.5;
const cny = (amount: number): number => amount / CNY_PER_USD;

export default defineConfig({
  // Only Afdian is wired up today. Add 'github' / 'opencollective' / 'kofi' here
  // together with the matching config block below to enable more channels.
  providers: ['afdian'],

  afdian: {
    // userId / token come from SPONSORKIT_AFDIAN_USER_ID / SPONSORKIT_AFDIAN_TOKEN.
    exchangeRate: CNY_PER_USD,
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
  // kofi: {
  //   // verificationToken: process.env.SPONSORKIT_KOFI_VERIFICATION_TOKEN,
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
      preset: tierPresets.xl,
    },
    {
      title: '¥50 · Gold',
      monthlyDollars: cny(50),
      preset: tierPresets.large,
    },
    {
      title: '¥15 · Silver',
      monthlyDollars: cny(15),
      preset: tierPresets.medium,
    },
    {
      title: '¥5 · Bronze',
      monthlyDollars: cny(5),
      preset: tierPresets.base,
    },
    {
      // One-time tips and amounts below ¥5 fall back here.
      title: 'Backers',
      preset: tierPresets.small,
    },
  ],
});
