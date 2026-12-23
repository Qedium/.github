#!/usr/bin/env node
/**
 * PR 描述双语与防摆设门禁（PR Body Gate，零外部依赖，Node 24+ 原生运行）：
 * 强制要求非机器人、非 `human:fast-track` 豁免的 PR 正文同时包含英文说明与简体中文说明；
 * 若使用 `<details><summary>简体中文</summary>` 折叠块，必须置顶在英文正文 / `## Summary` 之前，
 * 并拦截空描述、模板占位符与未勾选/缺失复选框。
 */
import process from 'node:process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const BOT_AUTHORS = new Set(['dependabot[bot]', 'renovate[bot]', 'github-actions[bot]']);
export const FAST_TRACK_LABEL = 'human:fast-track';

const TEMPLATE_PLACEHOLDERS = [
  '一段话说清楚：改了什么、为什么改、用户能感知到什么变化',
  'Describe what changed, why it matters, and any org-wide governance impact in English.',
  'Describe what changed, why it matters, and any user-visible impact in English.',
  'Describe what changed, why it matters, and any user-visible or org-wide impact in English.',
  '用简体中文简述改了什么、为什么改',
] as const;

export interface PrBodyVerdict {
  readonly ok: boolean;
  readonly skipped?: boolean;
  readonly errors: readonly string[];
}

export function parsePrLabels(env: Readonly<Record<string, string | undefined>>): string[] {
  const labels = new Set<string>();
  const rawJson = (env.PR_LABELS_JSON ?? '').trim();
  if (rawJson) {
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) {
            labels.add(item.trim());
          } else if (
            item &&
            typeof item === 'object' &&
            'name' in item &&
            typeof (item as { readonly name?: unknown }).name === 'string'
          ) {
            const name = (item as { readonly name: string }).name.trim();
            if (name) labels.add(name);
          }
        }
      }
    } catch {
      // Ignore malformed JSON and fall back to PR_LABELS
    }
  }

  const rawList = (env.PR_LABELS ?? '').trim();
  if (rawList) {
    for (const part of rawList.split(/[,\r\n]+/)) {
      const trimmed = part.trim();
      if (trimmed) labels.add(trimmed);
    }
  }

  return [...labels];
}

const hasFastTrackLabel = (labels?: readonly string[]): boolean =>
  (labels ?? []).some((label) => label.trim().toLowerCase() === FAST_TRACK_LABEL);

const stripHtmlComments = (raw: string): string => {
  let cur = raw;
  for (;;) {
    const start = cur.indexOf('<!--');
    if (start === -1) break;
    const end = cur.indexOf('-->', start + 4);
    if (end === -1) {
      cur = cur.slice(0, start);
      break;
    }
    cur = cur.slice(0, start) + cur.slice(end + 3);
  }
  return cur;
};

const stripNonProseTokens = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/https?:\/\/[^\s)>]+/g, ' ')
    .replace(/<\/?[A-Za-z][A-Za-z0-9-]*\b[^>]*>/g, ' ');

const countNonWhitespace = (text: string): number => text.replace(/\s+/g, '').length;

const SUMMARY_HEADING_RE = /^##\s+(?:变更摘要|Summary)(?=$|\s)/im;
const ZH_DETAILS_RE =
  /<details>\s*<summary>[^<\n]*简体中文[^<\n]*<\/summary>([\s\S]*?)<\/details>/i;
const CJK_CHAR_RE = /[\u4e00-\u9fff]/g;
const ENGLISH_WORD_RE = /\b[A-Za-z]{3,}\b/g;

const MIN_ENGLISH_WORDS = 3;
const MIN_CHINESE_CHARS = 4;

const extractSummarySection = (strippedBody: string): string | null => {
  const match = /^##\s+(?:变更摘要|Summary)(?=$|\s)[^\r\n]*\r?\n([\s\S]*)/im.exec(strippedBody);
  if (!match) return null;
  const afterHeading = match[1] ?? '';
  const nextHeadingIdx = afterHeading.search(/^##\s+/m);
  return nextHeadingIdx >= 0 ? afterHeading.slice(0, nextHeadingIdx) : afterHeading;
};

export function evaluatePrBody(options: {
  readonly body: string;
  readonly author?: string;
  readonly labels?: readonly string[];
}): PrBodyVerdict {
  const author = (options.author ?? '').trim().toLowerCase();
  if (author && BOT_AUTHORS.has(author)) {
    return { ok: true, skipped: true, errors: [] };
  }

  if (hasFastTrackLabel(options.labels)) {
    return { ok: true, skipped: true, errors: [] };
  }

  const rawBody = options.body ?? '';
  const stripped = stripHtmlComments(rawBody);
  const errors: string[] = [];

  for (const placeholder of TEMPLATE_PLACEHOLDERS) {
    if (stripped.includes(placeholder)) {
      errors.push(`PR 描述仍残留未填写的默认模板占位文字：「${placeholder}」`);
      break;
    }
  }

  if (countNonWhitespace(stripped) < 15) {
    errors.push('PR 描述不能为空（去掉注释后至少需要 15 个非空白字符说明改动原因与内容）。');
  }

  if (SUMMARY_HEADING_RE.test(stripped)) {
    const summaryContent = extractSummarySection(stripped) ?? '';
    if (countNonWhitespace(summaryContent) < 10) {
      errors.push('PR 描述中的「变更摘要 / Summary」章节不能为空（至少需要 10 个非空白字符）。');
    }
  }

  const proseOnly = stripNonProseTokens(stripped);
  const englishWords = proseOnly.match(ENGLISH_WORD_RE) ?? [];
  const chineseChars = proseOnly.match(CJK_CHAR_RE) ?? [];

  if (englishWords.length < MIN_ENGLISH_WORDS) {
    errors.push(
      'PR 描述缺少英文正文内容（面向国际社区需提供英文摘要与变更要点，建议顶部放 `<details><summary>简体中文</summary>` 折叠块，随后紧接英文 `## Summary`）。',
    );
  }

  if (chineseChars.length < MIN_CHINESE_CHARS) {
    errors.push(
      'PR 描述缺少简体中文说明（请补充中文摘要，建议置顶放在 `<details><summary>简体中文</summary>...</details>` 折叠块中）。',
    );
  }

  const zhDetailsMatch = ZH_DETAILS_RE.exec(stripped);
  if (zhDetailsMatch) {
    const innerZh = (stripNonProseTokens(zhDetailsMatch[1] ?? '').match(CJK_CHAR_RE) ?? []).length;
    if (innerZh < MIN_CHINESE_CHARS) {
      errors.push('PR 描述中的 `<details><summary>简体中文</summary>` 折叠块不能为空或过短。');
    }
    const beforeDetails = stripped.slice(0, zhDetailsMatch.index);
    const beforeEnglishWords = stripNonProseTokens(beforeDetails).match(ENGLISH_WORD_RE) ?? [];
    if (SUMMARY_HEADING_RE.test(beforeDetails) || beforeEnglishWords.length >= MIN_ENGLISH_WORDS) {
      errors.push(
        'PR 描述中的 `<details><summary>简体中文</summary>` 折叠块必须置顶（放在 `## Summary` 与英文正文之前），不得塞在正文下方。',
      );
    }
  }

  const hasAnyCheckbox = /^\s*[-*]\s+\[[ xX]\]/m.test(stripped);
  const hasCheckedBox = /^\s*[-*]\s+\[[xX]\]/m.test(stripped);
  if (!hasCheckedBox) {
    if (hasAnyCheckbox) {
      errors.push(
        'PR 描述包含验证/自查复选框，但全部为未勾选 `[ ]`；请如实勾选已完成项 `[x]`（或说明原因）。',
      );
    } else {
      errors.push(
        'PR 描述缺少已勾选的验证/自查复选框 `- [x]`（禁止删光复选框以绕过验证清单）；请如实列出并勾选已完成项 `[x]`。',
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const body = process.env.PR_BODY ?? '';
  const author = process.env.PR_AUTHOR ?? '';
  const labels = parsePrLabels(process.env);
  const verdict = evaluatePrBody({ body, author, labels });

  if (verdict.skipped) {
    if (hasFastTrackLabel(labels)) {
      process.stdout.write(`PR Body Gate: 已跳过（命中 ${FAST_TRACK_LABEL} 标签豁免）。\n`);
    } else {
      process.stdout.write(`PR Body Gate: 已跳过自动化机器人（${author}）。\n`);
    }
  } else if (!verdict.ok) {
    process.stderr.write('[PR Body Gate Blocked] 请完善双语 PR 描述后再合入：\n');
    for (const err of verdict.errors) {
      process.stderr.write(`  - ${err}\n`);
    }
    process.stderr.write(
      '提示：直接在 GitHub 页面编辑并保存 PR 描述后，Workflow 会自动重跑本检查。\n',
    );
    process.exit(1);
  } else {
    process.stdout.write(
      'PR Body Gate: 通过（PR 描述已包含英汉双语说明，无模板摆设或全空复选框）。\n',
    );
  }
}
