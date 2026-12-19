import { describe, expect, it } from 'vitest';
import {
  buildPushArgs,
  buildSyncPrBody,
  replaceControlPlanePins,
  TARGET_REPOS,
} from './sync-cross-repo-pins.ts';

const OLD_SHA = '12dbcbf78d38ddc2e5e484d612506fe633928190';
const NEW_SHA = '3e3076109cf40caf3c05d146baeaf3ef38ede8f2';

describe('replaceControlPlanePins', () => {
  it('updates both reusable workflow uses and control_plane_ref pins', () => {
    const sample = [
      'jobs:',
      '  auto-merge:',
      `    uses: Qedium/.github/.github/workflows/auto-merge.yml@${OLD_SHA} # main`,
      '    with:',
      '      pr_number: "1"',
      `      control_plane_ref: ${OLD_SHA}`,
    ].join('\n');

    const res = replaceControlPlanePins(sample, NEW_SHA);
    expect(res.changed).toBe(true);
    expect(res.replacements).toBe(2);
    expect(res.previousShas).toEqual([OLD_SHA]);
    expect(res.content).toContain(`auto-merge.yml@${NEW_SHA} # main`);
    expect(res.content).toContain(`control_plane_ref: ${NEW_SHA}`);
    expect(res.content).not.toContain(OLD_SHA);
  });

  it('does not touch third-party action SHAs or already-synced pins', () => {
    const sample = [
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7',
      `    uses: Qedium/.github/.github/workflows/auto-merge.yml@${NEW_SHA} # main`,
      `      control_plane_ref: '${NEW_SHA}'`,
    ].join('\n');

    const res = replaceControlPlanePins(sample, NEW_SHA);
    expect(res.changed).toBe(false);
    expect(res.replacements).toBe(0);
    expect(res.content).toBe(sample);
  });

  it('rejects non-40-char target SHAs', () => {
    expect(() => replaceControlPlanePins('', 'main')).toThrow(/Invalid target 40-char/);
  });
});

describe('buildSyncPrBody', () => {
  it('generates bilingual summary with checked verification boxes', () => {
    const body = buildSyncPrBody('lean-init-ide', NEW_SHA, ['.github/workflows/auto-merge.yml']);
    expect(body).toContain('<summary>简体中文</summary>');
    expect(body).toContain('## Summary');
    expect(body).toContain('## Verification');
    expect(body).toContain('- [x] ');
    expect(body).toContain(NEW_SHA);
  });
});

describe('buildPushArgs', () => {
  it('uses explicit remote SHA for --force-with-lease when remote branch exists', () => {
    expect(buildPushArgs('chore/sync-cross-repo-pins', NEW_SHA)).toEqual([
      'push',
      `--force-with-lease=refs/heads/chore/sync-cross-repo-pins:${NEW_SHA}`,
      'origin',
      'HEAD:refs/heads/chore/sync-cross-repo-pins',
    ]);
  });

  it('uses plain branch push when remote branch does not exist yet', () => {
    expect(buildPushArgs('chore/sync-cross-repo-pins', '')).toEqual([
      'push',
      'origin',
      'HEAD:refs/heads/chore/sync-cross-repo-pins',
    ]);
  });
});

describe('TARGET_REPOS', () => {
  it('covers all four Qedium repositories including lean-techcore', () => {
    expect(TARGET_REPOS).toContain('lean-init-ide');
    expect(TARGET_REPOS).toContain('lean4-wasm');
    expect(TARGET_REPOS).toContain('lean-techcore');
    expect(TARGET_REPOS).toContain('.github');
  });
});
