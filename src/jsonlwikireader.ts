import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

/**
 * Vendored implementation of fast-string-width and fast-string-truncated-width.
 * Licensed under MIT. Copyright (c) 2024-present Fabio Spampinato
 * https://github.com/fabiospampinato/fast-string-width
 * https://github.com/fabiospampinato/fast-string-truncated-width
 */

export interface TruncationOptions {
  limit?: number;
  ellipsis?: string;
  ellipsisWidth?: number;
}

export interface WidthOptions {
  controlWidth?: number;
  tabWidth?: number;
  emojiWidth?: number;
  regularWidth?: number;
  wideWidth?: number;
}

export interface TruncationResult {
  width: number;
  index: number;
  truncated: boolean;
  ellipsed: boolean;
}

const SURROGATE_PAIR_RE = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

// oxlint-disable-next-line no-control-regex
const ANSI_RE =
  // oxlint-disable-next-line no-control-regex
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]|\u001b\]8;[^;]*;.*?(?:\u0007|\u001b\u005c)/y;
// oxlint-disable-next-line no-control-regex
const CONTROL_RE = /[\x00-\x08\x0A-\x1F\x7F-\x9F]{1,1000}/y;
const CJKT_WIDE_RE =
  /(?:(?![\uFF61-\uFF9F\uFF00-\uFFEF])[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Tangut}]){1,1000}/uy;
const TAB_RE = /\t{1,1000}/y;
const EMOJI_RE =
  /[\u{1F1E6}-\u{1F1FF}]{2}|\u{1F3F4}[\u{E0061}-\u{E007A}]{2}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,3}\u{E007F}|(?:\p{Emoji}\uFE0F\u20E3?|\p{Emoji_Modifier_Base}\p{Emoji_Modifier}?|\p{Emoji_Presentation})(?:\u200D(?:\p{Emoji_Modifier_Base}\p{Emoji_Modifier}?|\p{Emoji_Presentation}|\p{Emoji}\uFE0F\u20E3?))*/uy;
const LATIN_RE = /(?:[\x20-\x7E\xA0-\xFF](?!\uFE0F)){1,1000}/y;
const MODIFIER_RE = /\p{M}+/gu;

const NO_TRUNCATION_OPTS: TruncationOptions = {
  limit: Infinity,
  ellipsis: "",
  ellipsisWidth: 0,
};

function getCodePointsLength(input: string): number {
  let surrogatePairsCount = 0;
  SURROGATE_PAIR_RE.lastIndex = 0;

  while (SURROGATE_PAIR_RE.test(input)) {
    surrogatePairsCount += 1;
  }

  return input.length - surrogatePairsCount;
}

function isFullWidth(codePoint: number): boolean {
  return (
    codePoint === 0x3000 ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6)
  );
}

function isWideNotCJKTNotEmoji(codePoint: number): boolean {
  return (
    codePoint === 0x231b ||
    codePoint === 0x2329 ||
    (codePoint >= 0x2ff0 && codePoint <= 0x2fff) ||
    (codePoint >= 0x3001 && codePoint <= 0x303e) ||
    (codePoint >= 0x3099 && codePoint <= 0x30ff) ||
    (codePoint >= 0x3105 && codePoint <= 0x312f) ||
    (codePoint >= 0x3131 && codePoint <= 0x318e) ||
    (codePoint >= 0x3190 && codePoint <= 0x31e3) ||
    (codePoint >= 0x31ef && codePoint <= 0x321e) ||
    (codePoint >= 0x3220 && codePoint <= 0x3247) ||
    (codePoint >= 0x3250 && codePoint <= 0x4dbf) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe52) ||
    (codePoint >= 0xfe54 && codePoint <= 0xfe66) ||
    (codePoint >= 0xfe68 && codePoint <= 0xfe6b) ||
    (codePoint >= 0x1f200 && codePoint <= 0x1f202) ||
    (codePoint >= 0x1f210 && codePoint <= 0x1f23b) ||
    (codePoint >= 0x1f240 && codePoint <= 0x1f248) ||
    (codePoint >= 0x20000 && codePoint <= 0x2fffd) ||
    (codePoint >= 0x30000 && codePoint <= 0x3fffd)
  );
}

export function getStringTruncatedWidth(
  input: string,
  truncationOptions: TruncationOptions = {},
  widthOptions: WidthOptions = {},
): TruncationResult {
  const limit = truncationOptions.limit ?? Infinity;
  const ellipsis = truncationOptions.ellipsis ?? "";
  const ellipsisWidth =
    truncationOptions.ellipsisWidth ??
    (ellipsis
      ? getStringTruncatedWidth(ellipsis, NO_TRUNCATION_OPTS, widthOptions)
          .width
      : 0);

  const ansiWidth = 0;
  const controlWidth = widthOptions.controlWidth ?? 0;
  const tabWidth = widthOptions.tabWidth ?? 8;

  const emojiWidth = widthOptions.emojiWidth ?? 2;
  const fullWidthWidth = 2;
  const regularWidth = widthOptions.regularWidth ?? 1;
  const wideWidth = widthOptions.wideWidth ?? fullWidthWidth;

  const parseBlocks: [RegExp, number][] = [
    [LATIN_RE, regularWidth],
    [ANSI_RE, ansiWidth],
    [CONTROL_RE, controlWidth],
    [TAB_RE, tabWidth],
    [EMOJI_RE, emojiWidth],
    [CJKT_WIDE_RE, wideWidth],
  ];

  let indexPrev = 0;
  let index = 0;
  const length = input.length;
  let lengthExtra = 0;
  let truncationEnabled = false;
  let truncationIndex = length;
  const truncationLimit = Math.max(0, limit - ellipsisWidth);
  let unmatchedStart = 0;
  let unmatchedEnd = 0;
  let width = 0;
  let widthExtra = 0;

  outer: while (true) {
    if (
      unmatchedEnd > unmatchedStart ||
      (index >= length && index > indexPrev)
    ) {
      const unmatched =
        input.slice(unmatchedStart, unmatchedEnd) ||
        input.slice(indexPrev, index);

      lengthExtra = 0;

      for (const char of unmatched.replaceAll(MODIFIER_RE, "")) {
        const codePoint = char.codePointAt(0) || 0;

        if (isFullWidth(codePoint)) {
          widthExtra = fullWidthWidth;
        } else if (isWideNotCJKTNotEmoji(codePoint)) {
          widthExtra = wideWidth;
        } else {
          widthExtra = regularWidth;
        }

        if (width + widthExtra > truncationLimit) {
          truncationIndex = Math.min(
            truncationIndex,
            Math.max(unmatchedStart, indexPrev) + lengthExtra,
          );
        }

        if (width + widthExtra > limit) {
          truncationEnabled = true;
          break outer;
        }

        lengthExtra += char.length;
        width += widthExtra;
      }

      unmatchedStart = unmatchedEnd = 0;
    }

    if (index >= length) {
      break outer;
    }

    for (let i = 0, l = parseBlocks.length; i < l; i++) {
      const [blockRe, blockWidth] = parseBlocks[i]!;

      blockRe.lastIndex = index;

      if (blockRe.test(input)) {
        lengthExtra =
          blockRe === CJKT_WIDE_RE
            ? getCodePointsLength(input.slice(index, blockRe.lastIndex))
            : blockRe === EMOJI_RE
              ? 1
              : blockRe.lastIndex - index;
        widthExtra = lengthExtra * blockWidth;

        if (width + widthExtra > truncationLimit) {
          truncationIndex = Math.min(
            truncationIndex,
            index + Math.floor((truncationLimit - width) / blockWidth),
          );
        }

        if (width + widthExtra > limit) {
          truncationEnabled = true;
          break outer;
        }

        width += widthExtra;
        unmatchedStart = indexPrev;
        unmatchedEnd = index;
        index = indexPrev = blockRe.lastIndex;

        continue outer;
      }
    }

    index += 1;
  }

  return {
    width: truncationEnabled ? truncationLimit : width,
    index: truncationEnabled ? truncationIndex : length,
    truncated: truncationEnabled,
    ellipsed: truncationEnabled && limit >= ellipsisWidth,
  };
}

export function fastStringWidth(
  input: string,
  options: WidthOptions = {},
): number {
  return getStringTruncatedWidth(input, NO_TRUNCATION_OPTS, options).width;
}

export type TextStyle = "bold" | "italic" | "link" | "post";

export interface WikiInlineNode {
  type: "text" | "bold" | "italic" | "link" | "post";
  text?: string;
  target?: string;
  children?: WikiInlineNode[];
}

export interface WikiBlockNode {
  type: "paragraph" | "heading" | "list" | "expand_start";
  level?: number;
  anchorId?: string;
  title?: string;
  content?: WikiInlineNode[];
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/**
 * Explicitly return to column 1 before advancing to the next row.
 * Bare LF is not reliable for cursor positioning in raw terminal mode.
 */
const ROW_END = "\r\n";

/**
 * Truncate bar text to a display-column budget.
 *
 */
function fitBarText(text: string, width: number): string {
  const limit = Math.max(0, Math.floor(width));
  if (limit === 0) return "";

  const fit = getStringTruncatedWidth(text, {
    limit,
    ellipsis: "…",
  });

  if (!fit.truncated) return text;

  return (
    text.slice(0, fit.index) + (fit.ellipsed ? "…" : "") + "\x1b[39m\x1b[22m"
  );
}

/**
 * Assemble a full-width bar, giving the right-hand label priority.
 * Both labels are clipped when necessary, so narrow terminals do not
 * overflow merely because a minimum padding space was forced.
 */
function formatBar(left: string, right: string, width: number): string {
  const columns = Math.max(0, Math.floor(width));
  if (columns === 0) return "";

  const fittedRight = fitBarText(right, columns);
  const rightWidth = fastStringWidth(fittedRight);
  const gap = rightWidth > 0 ? 1 : 0;
  const leftBudget = Math.max(0, columns - rightWidth - gap);
  const fittedLeft = fitBarText(left, leftBudget);

  const padding = Math.max(
    0,
    columns - fastStringWidth(fittedLeft) - rightWidth,
  );

  return fittedLeft + " ".repeat(padding) + fittedRight;
}

/**
 * Normalizes wiki titles by lowercasing and replacing spaces with underscores.
 * Local anchor tags (starting with #) bypass space-to-underscore conversion.
 */
function normalizeWikiTarget(target: string): string {
  if (target.startsWith("#") || target.toLowerCase().startsWith("dtext-")) {
    return target.toLowerCase();
  }
  return target.trim().toLowerCase().replace(/\s+/g, "_");
}

export function tokenizeInline(src: string): WikiInlineNode[] {
  const nodes: WikiInlineNode[] = [];
  let current = 0;

  while (current < src.length) {
    // Bold: [b]...[/b]
    if (src.startsWith("[b]", current)) {
      const end = src.indexOf("[/b]", current + 3);
      if (end !== -1) {
        const content = src.slice(current + 3, end);
        nodes.push({ type: "bold", children: tokenizeInline(content) });
        current = end + 4;
        continue;
      }
    }

    // Bold: <b>...</b>
    if (src.startsWith("<b>", current)) {
      const end = src.indexOf("</b>", current + 3);
      if (end !== -1) {
        const content = src.slice(current + 3, end);
        nodes.push({ type: "bold", children: tokenizeInline(content) });
        current = end + 4;
        continue;
      }
    }

    // Italic: [i]...[/i]
    if (src.startsWith("[i]", current)) {
      const end = src.indexOf("[/i]", current + 3);
      if (end !== -1) {
        const content = src.slice(current + 3, end);
        nodes.push({ type: "italic", children: tokenizeInline(content) });
        current = end + 4;
        continue;
      }
    }

    // Italic: <i>...</i>
    if (src.startsWith("<i>", current)) {
      const end = src.indexOf("</i>", current + 3);
      if (end !== -1) {
        const content = src.slice(current + 3, end);
        nodes.push({ type: "italic", children: tokenizeInline(content) });
        current = end + 4;
        continue;
      }
    }

    // Wiki Link: [[Target|Alias]] or [[Target]]
    if (src.startsWith("[[", current)) {
      const end = src.indexOf("]]", current + 2);
      if (end !== -1) {
        const content = src.slice(current + 2, end);
        const pipeIndex = content.indexOf("|");
        let target = content;
        let display = content;
        if (pipeIndex !== -1) {
          target = content.slice(0, pipeIndex).trim();
          display = content.slice(pipeIndex + 1).trim();
          if (display === "") display = target;
        }
        nodes.push({
          type: "link",
          target,
          children: [{ type: "text", text: display }],
        });
        current = end + 2;
        continue;
      }
    }

    // Textile Link: "Display":target
    if (src[current] === '"') {
      const closeQuote = src.indexOf('":', current + 1);
      if (closeQuote !== -1) {
        const display = src.slice(current + 1, closeQuote);
        let targetEnd = closeQuote + 2;
        while (targetEnd < src.length && !/\s/.test(src[targetEnd]!)) {
          targetEnd++;
        }
        const target = src.slice(closeQuote + 2, targetEnd);
        nodes.push({
          type: "link",
          target,
          children: [{ type: "text", text: display }],
        });
        current = targetEnd;
        continue;
      }
    }

    // Post Macro: !post #12345
    const postMatch = src.slice(current).match(/^!post\s+#(\d+)\b/i);
    if (postMatch) {
      const fullText = postMatch[0];
      const postId = postMatch[1]!;
      nodes.push({
        type: "post",
        text: `Post #${postId}`,
      });
      current += fullText.length;
      continue;
    }

    // Naked Post Reference: #12345
    const nakedPostMatch = src.slice(current).match(/^#(\d+)\b/);
    if (nakedPostMatch) {
      const fullText = nakedPostMatch[0];
      const postId = nakedPostMatch[1]!;
      nodes.push({
        type: "post",
        text: `Post #${postId}`,
      });
      current += fullText.length;
      continue;
    }

    // Accumulate standard plain text.
    // Stop at '[', '"', '<', '!', and '#' to evaluate formatting rules.
    const nextSpecial = src.slice(current + 1).search(/\[[bi[]|["<!#]/);
    const advance = nextSpecial === -1 ? src.length - current : nextSpecial + 1;
    const textContent = src.slice(current, current + advance);

    const lastNode = nodes[nodes.length - 1];
    if (lastNode && lastNode.type === "text") {
      lastNode.text += textContent;
    } else {
      nodes.push({ type: "text", text: textContent });
    }
    current += advance;
  }

  return nodes;
}

export function parseBlocks(body: string): WikiBlockNode[] {
  const rawLines = body.split(/\r?\n/);
  const blocks: WikiBlockNode[] = [];

  const headerAnchorPattern = /^h([1-6])#([\w-]+)\.\s*(.*)/;
  const headerPlainPattern = /^h([1-6])\.\s*(.*)/;
  const listPattern = /^(\*+)\s+(.*)/;
  const expandPattern = /^\[expand=(.*)\]/i;
  const endExpandPattern = /^\[\/expand\]/i;

  for (const line of rawLines) {
    const trimmed = line.trim();

    if (trimmed === "") {
      blocks.push({ type: "paragraph", content: [] });
      continue;
    }

    // Expand blocks
    const expandMatch = trimmed.match(expandPattern);
    if (expandMatch) {
      const title = expandMatch[1] ?? "Collapsible Details";
      blocks.push({ type: "expand_start", title });
      continue;
    }
    if (endExpandPattern.test(trimmed)) {
      continue;
    }

    // Headings with local anchors
    const headerAnchorMatch = trimmed.match(headerAnchorPattern);
    if (headerAnchorMatch) {
      const level = parseInt(headerAnchorMatch[1]!, 10);
      const anchorId = headerAnchorMatch[2] ?? "";
      const headerText = headerAnchorMatch[3] ?? "";
      blocks.push({
        type: "heading",
        level,
        anchorId,
        content: tokenizeInline(headerText),
      });
      continue;
    }

    // Plain headings
    const headerPlainMatch = trimmed.match(headerPlainPattern);
    if (headerPlainMatch) {
      const level = parseInt(headerPlainMatch[1]!, 10);
      const headerText = headerPlainMatch[2] ?? "";
      blocks.push({
        type: "heading",
        level,
        content: tokenizeInline(headerText),
      });
      continue;
    }

    // Bullet lists
    const listMatch = trimmed.match(listPattern);
    if (listMatch) {
      const level = (listMatch[1] ?? "*").length;
      const listContent = listMatch[2] ?? "";
      blocks.push({
        type: "list",
        level,
        content: tokenizeInline(listContent),
      });
      continue;
    }

    // Fallback standard paragraphs
    blocks.push({
      type: "paragraph",
      content: tokenizeInline(line),
    });
  }

  return blocks;
}

export interface Char {
  str: string;
  width: number;
  styles: Set<TextStyle>;
  linkTarget?: string;
}

export interface WrappedLine {
  chars: Char[];
  indent: string;
  anchorId?: string;
}

export function flattenInlineToChars(
  nodes: WikiInlineNode[],
  inheritedStyles = new Set<TextStyle>(),
  inheritedTarget?: string,
): Char[] {
  const chars: Char[] = [];

  for (const node of nodes) {
    const styles = new Set(inheritedStyles);
    let target = inheritedTarget;

    if (node.type === "bold") styles.add("bold");
    if (node.type === "italic") styles.add("italic");
    if (node.type === "post") styles.add("post");
    if (node.type === "link") {
      styles.add("link");
      target = node.target;
    }

    if ((node.type === "text" || node.type === "post") && node.text) {
      for (const { segment } of segmenter.segment(node.text)) {
        chars.push({
          str: segment,
          width: fastStringWidth(segment),
          styles,
          linkTarget: target,
        });
      }
    } else if (node.children) {
      chars.push(...flattenInlineToChars(node.children, styles, target));
    }
  }

  return chars;
}

export function wrapChars(chars: Char[], maxWidth: number): Char[][] {
  if (chars.length === 0) return [[]];

  const pureChars: Char[] = [];
  let pureText = "";

  for (const c of chars) {
    pureChars.push(c);
    pureText += c.str;
  }

  const isSpace = (s: string) => /^\s+$/.test(s);
  const isClosePunct = (s: string) =>
    /^[.,!?:;)\]}>”’。，、！？：；）】》」』\-"']+$/.test(s);
  const isOpenPunct = (s: string) => /^[([{<“‘「『【《]+$/.test(s);

  interface ChunkDef {
    text: string;
    chars: Char[];
    width: number;
    isWhitespace: boolean;
  }

  const chunks: ChunkDef[] = [];
  let currentText = "";
  let currentChars: Char[] = [];
  let currentWidth = 0;
  let pureCharIndex = 0;

  for (const { segment } of wordSegmenter.segment(pureText)) {
    const segmentChars: Char[] = [];
    let segWidth = 0;
    let accumulated = "";

    while (
      accumulated.length < segment.length &&
      pureCharIndex < pureChars.length
    ) {
      const pc = pureChars[pureCharIndex]!;
      segmentChars.push(pc);
      accumulated += pc.str;
      segWidth += pc.width;
      pureCharIndex++;
    }

    if (!currentText) {
      currentText = segment;
      currentChars = segmentChars;
      currentWidth = segWidth;
      continue;
    }

    let canBreak = false;
    const lastChar = currentText.slice(-1);

    if (isSpace(segment)) {
      canBreak = !isSpace(currentText);
    } else if (isSpace(currentText)) {
      canBreak = true;
    } else if (isClosePunct(segment)) {
      canBreak = false;
    } else if (isOpenPunct(lastChar)) {
      canBreak = false;
    } else if (
      (lastChar === '"' || lastChar === "'" || lastChar === "-") &&
      currentText.trim().length === 1
    ) {
      canBreak = false;
    } else if (isClosePunct(lastChar)) {
      canBreak = true;
    } else {
      canBreak = true;
    }

    if (canBreak) {
      chunks.push({
        text: currentText,
        chars: currentChars,
        width: currentWidth,
        isWhitespace: isSpace(currentText),
      });
      currentText = segment;
      currentChars = segmentChars;
      currentWidth = segWidth;
    } else {
      currentText += segment;
      currentChars.push(...segmentChars);
      currentWidth += segWidth;
    }
  }

  if (currentText) {
    chunks.push({
      text: currentText,
      chars: currentChars,
      width: currentWidth,
      isWhitespace: isSpace(currentText),
    });
  }

  const lines: Char[][] = [];
  let currentLine: Char[] = [];
  let currentLineWidth = 0;

  for (const chunk of chunks) {
    if (chunk.isWhitespace) {
      for (const c of chunk.chars) {
        if (c.str === "\n") {
          lines.push(currentLine);
          currentLine = [];
          currentLineWidth = 0;
        } else {
          if (currentLineWidth + c.width <= maxWidth) {
            currentLine.push(c);
            currentLineWidth += c.width;
          }
        }
      }
    } else {
      if (currentLineWidth > 0 && currentLineWidth + chunk.width > maxWidth) {
        lines.push(currentLine);
        currentLine = [];
        currentLineWidth = 0;
      }

      if (chunk.width > maxWidth || currentLineWidth + chunk.width > maxWidth) {
        for (const c of chunk.chars) {
          if (currentLineWidth + c.width > maxWidth) {
            lines.push(currentLine);
            currentLine = [];
            currentLineWidth = 0;
          }
          currentLine.push(c);
          currentLineWidth += c.width;
        }
      } else {
        currentLine.push(...chunk.chars);
        currentLineWidth += chunk.width;
      }
    }
  }

  if (currentLine.length > 0) lines.push(currentLine);
  return lines.length > 0 ? lines : [[]];
}

export function layoutBlocks(
  blocks: WikiBlockNode[],
  width: number,
): WrappedLine[] {
  const wrappedLines: WrappedLine[] = [];

  for (const block of blocks) {
    if (block.type === "paragraph") {
      if (block.content && block.content.length > 0) {
        const chars = flattenInlineToChars(block.content);
        const wrapped = wrapChars(chars, width - 4);
        wrappedLines.push(
          ...wrapped.map((lineChars) => ({
            chars: lineChars,
            indent: "  ",
          })),
        );
      } else {
        wrappedLines.push({ chars: [], indent: "" });
      }
    } else if (block.type === "expand_start") {
      const title = block.title ?? "Collapsible Details";
      const chars = flattenInlineToChars([
        { type: "bold", children: [{ type: "text", text: `▼ ${title}` }] },
      ]);
      wrappedLines.push({
        chars,
        indent: "  ",
      });
    } else if (block.type === "heading") {
      const rawChars = flattenInlineToChars(block.content ?? []);

      for (const c of rawChars) {
        c.styles.add("bold");
      }

      const wrapped = wrapChars(rawChars, width - 4);
      const blockLines: WrappedLine[] = wrapped.map((lineChars) => ({
        chars: lineChars,
        indent: "  ",
      }));

      if (blockLines[0] && block.anchorId) {
        blockLines[0].anchorId = block.anchorId;
      }

      wrappedLines.push({ chars: [], indent: "" });
      wrappedLines.push(...blockLines);
    } else if (block.type === "list") {
      const level = block.level ?? 1;
      const indentPadding = " ".repeat(level * 2 + 2) + "• ";
      const rawChars = flattenInlineToChars(block.content ?? []);
      const wrapped = wrapChars(rawChars, width - (level * 2 + 4));

      wrapped.forEach((lineChars, i) => {
        if (i === 0) {
          wrappedLines.push({
            chars: lineChars,
            indent: indentPadding,
          });
        } else {
          wrappedLines.push({
            chars: lineChars,
            indent: " ".repeat(indentPadding.length),
          });
        }
      });
    }
  }

  return wrappedLines;
}

export interface WikiEntry {
  id: number;
  created_at: string;
  updated_at: string;
  title: string;
  body: string;
  is_locked: boolean;
  other_names: string[];
  is_deleted: boolean;
  category_name: string;
  post_count: number;
}

type UIMode = "NORMAL" | "SEARCH" | "LINK_SELECT";

interface AppState {
  currentIndex: number | null;
  scrollOffset: number;
  activeMode: UIMode;
  historyStack: number[];
  searchQueryBuffer: string;
  linkSelectionIndex: number;
  terminalWidth: number;
  terminalHeight: number;
  statusMessage: string;
  statusTimeoutId: NodeJS.Timeout | null;
  searchResults: number[];
  currentSearchResultIndex: number;
}

const db: WikiEntry[] = [];
const titleToIndexMap = new Map<string, number>();
const lowercaseTitleToIndexMap = new Map<string, number>();
const aliasToIndexMap = new Map<string, number>();
const anchorToLineMap = new Map<string, number>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateAndNormalize(raw: unknown): WikiEntry | null {
  if (!isRecord(raw)) return null;

  const {
    id,
    created_at,
    updated_at,
    title,
    body,
    is_locked,
    other_names,
    is_deleted,
    category_name,
    post_count,
  } = raw;

  if (typeof id !== "number") return null;
  if (typeof created_at !== "string") return null;
  if (typeof updated_at !== "string") return null;
  if (typeof title !== "string") return null;
  if (typeof body !== "string") return null;
  if (typeof is_locked !== "boolean") return null;
  if (typeof is_deleted !== "boolean") return null;

  let verifiedNames: string[] = [];
  if (Array.isArray(other_names)) {
    verifiedNames = other_names.filter(
      (item): item is string => typeof item === "string",
    );
  }

  return {
    id,
    created_at,
    updated_at,
    title,
    body,
    is_locked,
    other_names: verifiedNames,
    is_deleted,
    category_name:
      typeof category_name === "string" ? category_name : "General",
    post_count: typeof post_count === "number" ? post_count : 0,
  };
}

async function loadDataset(filePath: string): Promise<void> {
  const fileStream = fs.createReadStream(filePath);
  const rl = readline.createInterface({
    input: fileStream,
    crlfDelay: Infinity,
  });

  let linesParsed = 0;
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    try {
      const parsed: unknown = JSON.parse(trimmed);
      const validEntry = validateAndNormalize(parsed);
      if (validEntry) {
        db.push(validEntry);
        const index = db.length - 1;

        titleToIndexMap.set(validEntry.title, index);
        lowercaseTitleToIndexMap.set(validEntry.title.toLowerCase(), index);

        for (const name of entryNames(validEntry)) {
          aliasToIndexMap.set(normalizeWikiTarget(name), index);
        }
        linesParsed++;
      }
    } catch {
      // Ignore parsing errors.
    }
  }

  if (linesParsed === 0) {
    throw new Error("No valid JSON wiki lines were successfully parsed.");
  }
}

function entryNames(entry: WikiEntry): string[] {
  return entry.other_names;
}

const state: AppState = {
  currentIndex: null,
  scrollOffset: 0,
  activeMode: "NORMAL",
  historyStack: [],
  searchQueryBuffer: "",
  linkSelectionIndex: 0,
  terminalWidth: Math.min(80, process.stdout.columns || 80),
  terminalHeight: process.stdout.rows || 24,
  statusMessage: "",
  statusTimeoutId: null,
  searchResults: [],
  currentSearchResultIndex: 0,
};

let formattedLinesCache: WrappedLine[] = [];
const visibleLinksCache: string[] = [];

function showStatus(msg: string): void {
  if (state.statusTimeoutId) {
    clearTimeout(state.statusTimeoutId);
  }
  state.statusMessage = msg;
  state.statusTimeoutId = setTimeout(() => {
    state.statusMessage = "";
    redraw();
  }, 4000);
}

function recomputePageWrap(): void {
  if (state.currentIndex === null) return;
  const entry = db[state.currentIndex];
  if (!entry) return;

  const parsedBlocks = parseBlocks(entry.body);
  formattedLinesCache = layoutBlocks(parsedBlocks, state.terminalWidth);

  if (entry.other_names.length > 0) {
    formattedLinesCache.push({ chars: [], indent: "" });
    formattedLinesCache.push({
      chars: [],
      indent: "\x1b[90m" + "─".repeat(state.terminalWidth) + "\x1b[39m",
    });

    const aliasHeadingNode: WikiInlineNode = {
      type: "bold",
      children: [{ type: "text", text: "Aliases / Alternate Titles:" }],
    };
    formattedLinesCache.push({
      chars: flattenInlineToChars([aliasHeadingNode]),
      indent: "  ",
    });

    for (const name of entry.other_names) {
      const normalizedName = normalizeWikiTarget(name);
      const targetExists =
        lowercaseTitleToIndexMap.has(normalizedName) ||
        aliasToIndexMap.has(normalizedName);

      const nameNode: WikiInlineNode = targetExists
        ? {
            type: "link",
            target: name,
            children: [{ type: "text", text: name }],
          }
        : { type: "text", text: name };

      formattedLinesCache.push({
        chars: flattenInlineToChars([nameNode]),
        indent: "    • ",
      });
    }
  }

  anchorToLineMap.clear();
  for (let i = 0; i < formattedLinesCache.length; i++) {
    const line = formattedLinesCache[i]!;
    if (line.anchorId) {
      const norm = line.anchorId.toLowerCase();
      anchorToLineMap.set(norm, i);
      anchorToLineMap.set(`#${norm}`, i);
      anchorToLineMap.set(`dtext-${norm}`, i);
      anchorToLineMap.set(`#dtext-${norm}`, i);
    }
  }
}

function jumpToEntry(index: number, storeHistory = true): void {
  if (index < 0 || index >= db.length) return;

  if (storeHistory && state.currentIndex !== null) {
    state.historyStack.push(state.currentIndex);
  }

  state.currentIndex = index;
  state.scrollOffset = 0;
  state.linkSelectionIndex = 0;
  recomputePageWrap();
  redraw();
}

function executeSearch(query: string): void {
  const normalized = normalizeWikiTarget(query);
  if (!normalized) return;

  const matches: number[] = [];

  const exact =
    lowercaseTitleToIndexMap.get(normalized) ?? aliasToIndexMap.get(normalized);
  if (exact !== undefined) {
    state.searchResults = [exact];
    state.currentSearchResultIndex = 0;
    jumpToEntry(exact);
    showStatus(`Showing matching entry: "${db[exact]!.title}"`);
    return;
  }

  for (let i = 0; i < db.length; i++) {
    const item = db[i]!;
    if (
      item.title.toLowerCase().includes(normalized) ||
      item.other_names.some((name) => name.toLowerCase().includes(normalized))
    ) {
      matches.push(i);
    }
  }

  if (matches.length === 0) {
    for (let i = 0; i < db.length; i++) {
      if (db[i]!.body.toLowerCase().includes(normalized)) {
        matches.push(i);
      }
    }
  }

  if (matches.length > 0) {
    state.searchResults = matches;
    state.currentSearchResultIndex = 0;
    jumpToEntry(matches[0]!);
    showStatus(`Found ${matches.length} matches.`);
  } else {
    showStatus(`No matches found for "${query}"`);
  }
}

function redraw(): void {
  if (state.currentIndex === null) return;

  const entry = db[state.currentIndex]!;
  const contentHeight = state.terminalHeight - 4;

  const maxScroll = Math.max(0, formattedLinesCache.length - contentHeight);
  if (state.scrollOffset > maxScroll) {
    state.scrollOffset = maxScroll;
  }

  let buffer = "\x1b[H\x1b[?25l";

  // 1. HEADER RENDERING
  const locks = entry.is_locked
    ? "\x1b[31m[LOCKED]\x1b[39m"
    : "\x1b[32m[FREE]\x1b[39m";
  const postInfo = entry.post_count > 0 ? ` | Posts: ${entry.post_count}` : "";
  const headerLeft = `\x1b[1m\x1b[35m${entry.title}\x1b[39m\x1b[22m (${entry.category_name}) ${locks}${postInfo}`;
  const headerRight = `[ID: ${entry.id}]`;

  const headerLine = formatBar(headerLeft, headerRight, state.terminalWidth);

  buffer += headerLine + ROW_END;
  buffer += "\x1b[90m" + "─".repeat(state.terminalWidth) + "\x1b[39m" + ROW_END;

  // 2. DETECTING ON-SCREEN LINKS
  visibleLinksCache.length = 0;
  const screenLinkCounter = { count: 0 };

  const visibleSlice = formattedLinesCache.slice(
    state.scrollOffset,
    state.scrollOffset + contentHeight,
  );

  let currentLinkTarget: string | undefined = undefined;
  for (const line of visibleSlice) {
    for (const char of line.chars) {
      if (char.linkTarget) {
        if (char.linkTarget !== currentLinkTarget) {
          visibleLinksCache.push(char.linkTarget);
          currentLinkTarget = char.linkTarget;
        }
      } else {
        currentLinkTarget = undefined;
      }
    }
    currentLinkTarget = undefined;
  }

  if (state.linkSelectionIndex >= visibleLinksCache.length) {
    state.linkSelectionIndex = Math.max(0, visibleLinksCache.length - 1);
  }

  for (let i = 0; i < contentHeight; i++) {
    const line = visibleSlice[i];
    if (line) {
      buffer += renderWrappedLine(
        line,
        state.activeMode === "LINK_SELECT" ? state.linkSelectionIndex : null,
        screenLinkCounter,
      );
    }
    buffer += "\x1b[K" + ROW_END;
  }

  // 3. STATUS BAR
  const scrollPct =
    formattedLinesCache.length > contentHeight
      ? Math.round((state.scrollOffset / maxScroll) * 100)
      : 100;
  const progressText = `[Scroll: ${scrollPct}%]`;
  const modeText = `\x1b[1m[MODE: ${state.activeMode}]\x1b[22m`;
  const infoText = `${modeText} | q Quit | / Search | Tab Links`;

  const statusLine = formatBar(infoText, progressText, state.terminalWidth);

  buffer += "\x1b[7m" + statusLine + "\x1b[27m" + ROW_END;

  // 4. DIALOG PANEL
  if (state.activeMode === "SEARCH") {
    buffer += `\x1b[33m/:\x1b[39m ${state.searchQueryBuffer}\x1b[K\x1b[?25h`;
  } else {
    const displayMsg = state.statusMessage
      ? `\x1b[93m${state.statusMessage}\x1b[39m`
      : "Press Backspace / Ctrl-O to navigate backward in history.";
    buffer += displayMsg + "\x1b[K";
  }

  process.stdout.write(buffer);
}

function renderWrappedLine(
  line: WrappedLine,
  highlightedIndex: number | null,
  linkCounter: { count: number },
): string {
  let output = line.indent;

  interface StyledSpan {
    text: string;
    styles: Set<TextStyle>;
    linkTarget?: string;
  }

  const spans: StyledSpan[] = [];
  let currentSpan: StyledSpan | null = null;

  for (const c of line.chars) {
    const activeSpan = currentSpan;
    if (
      !activeSpan ||
      ![...activeSpan.styles].every((s) => c.styles.has(s)) ||
      ![...c.styles].every((s) => activeSpan.styles.has(s)) ||
      activeSpan.linkTarget !== c.linkTarget
    ) {
      if (currentSpan) spans.push(currentSpan);
      currentSpan = {
        text: c.str,
        styles: new Set(c.styles),
        linkTarget: c.linkTarget,
      };
    } else {
      activeSpan.text += c.str;
    }
  }
  if (currentSpan) spans.push(currentSpan);

  let currentLinkTarget: string | undefined = undefined;

  for (const span of spans) {
    let prefix = "";
    let suffix = "";

    if (span.styles.has("bold")) {
      prefix += "\x1b[1m";
      suffix = "\x1b[22m" + suffix;
    }
    if (span.styles.has("italic")) {
      prefix += "\x1b[3m";
      suffix = "\x1b[23m" + suffix;
    }
    if (span.styles.has("post")) {
      prefix += "\x1b[32m\x1b[2m";
      suffix = "\x1b[22m\x1b[39m" + suffix;
    }

    if (span.styles.has("link") && span.linkTarget) {
      const target = span.linkTarget;
      const isAnchor =
        target.startsWith("#") || target.toLowerCase().startsWith("dtext-");
      const normalizedTarget = normalizeWikiTarget(target);

      const exists =
        isAnchor ||
        lowercaseTitleToIndexMap.has(normalizedTarget) ||
        aliasToIndexMap.has(normalizedTarget);

      const isNewLink = span.linkTarget !== currentLinkTarget;
      if (isNewLink) {
        currentLinkTarget = span.linkTarget;
      }

      const isSelected =
        highlightedIndex !== null && linkCounter.count === highlightedIndex;

      if (isNewLink) {
        linkCounter.count++;
      }

      if (isSelected) {
        prefix += "\x1b[7m\x1b[4m" + (exists ? "\x1b[36m" : "\x1b[91m");
        suffix = "\x1b[24m\x1b[39m\x1b[27m" + suffix;
      } else {
        prefix +=
          "\x1b[4m" +
          (exists ? (isAnchor ? "\x1b[33m" : "\x1b[36m") : "\x1b[90m\x1b[2m");
        suffix = "\x1b[24m\x1b[39m\x1b[22m" + suffix;
      }
    } else {
      currentLinkTarget = undefined;
    }

    output += prefix + span.text + suffix;
  }

  return output;
}

function handleNormalKeys(key: string): void {
  const contentHeight = state.terminalHeight - 4;
  const maxScroll = Math.max(0, formattedLinesCache.length - contentHeight);

  switch (key) {
    case "q":
    case "\u0003":
      shutdown();
      break;
    case "j":
    case "\u001b[B":
      if (state.scrollOffset < maxScroll) {
        state.scrollOffset++;
        redraw();
      }
      break;
    case "k":
    case "\u001b[A":
      if (state.scrollOffset > 0) {
        state.scrollOffset--;
        redraw();
      }
      break;
    case "d":
    case "\u0004":
      state.scrollOffset = Math.min(
        maxScroll,
        state.scrollOffset + Math.floor(contentHeight / 2),
      );
      redraw();
      break;
    case "u":
    case "\u0015":
      state.scrollOffset = Math.max(
        0,
        state.scrollOffset - Math.floor(contentHeight / 2),
      );
      redraw();
      break;
    case "\u0006":
    case " ":
    case "\u001b[6~":
      state.scrollOffset = Math.min(
        maxScroll,
        state.scrollOffset + contentHeight,
      );
      redraw();
      break;
    case "\u0002":
    case "\u001b[5~":
      state.scrollOffset = Math.max(0, state.scrollOffset - contentHeight);
      redraw();
      break;
    case "g":
      state.scrollOffset = 0;
      redraw();
      break;
    case "G":
      state.scrollOffset = maxScroll;
      redraw();
      break;
    case "/":
      state.activeMode = "SEARCH";
      state.searchQueryBuffer = "";
      redraw();
      break;
    case "\t":
      if (visibleLinksCache.length > 0) {
        state.activeMode = "LINK_SELECT";
        state.linkSelectionIndex = 0;
        redraw();
      } else {
        showStatus("No clickable links visible on screen.");
      }
      break;
    case "o":
    case "\x0f":
    case "\u007f":
    case "\b": {
      const prev = state.historyStack.pop();
      if (prev !== undefined) {
        jumpToEntry(prev, false);
      } else {
        showStatus("At oldest history index.");
      }
      break;
    }
    case "n":
      if (state.searchResults.length > 1) {
        state.currentSearchResultIndex =
          (state.currentSearchResultIndex + 1) % state.searchResults.length;
        jumpToEntry(
          state.searchResults[state.currentSearchResultIndex]!,
          false,
        );
        showStatus(
          `Match ${state.currentSearchResultIndex + 1} of ${state.searchResults.length}`,
        );
      }
      break;
    case "N":
      if (state.searchResults.length > 1) {
        state.currentSearchResultIndex =
          (state.currentSearchResultIndex - 1 + state.searchResults.length) %
          state.searchResults.length;
        jumpToEntry(
          state.searchResults[state.currentSearchResultIndex]!,
          false,
        );
        showStatus(
          `Match ${state.currentSearchResultIndex + 1} of ${state.searchResults.length}`,
        );
      }
      break;
  }
}

function handleSearchKeys(key: string): void {
  if (key === "\r" || key === "\n") {
    const q = state.searchQueryBuffer;
    state.activeMode = "NORMAL";
    executeSearch(q);
  } else if (key === "\u001b") {
    state.activeMode = "NORMAL";
    state.searchQueryBuffer = "";
    redraw();
  } else if (key === "\u007f" || key === "\b") {
    state.searchQueryBuffer = state.searchQueryBuffer.slice(0, -1);
    redraw();
  } else if (key.length === 1 && !key.startsWith("\u001b")) {
    state.searchQueryBuffer += key;
    redraw();
  }
}

function handleLinkKeys(key: string): void {
  switch (key) {
    case "\t":
    case "l":
    case "\u001b[C":
      state.linkSelectionIndex =
        (state.linkSelectionIndex + 1) % visibleLinksCache.length;
      redraw();
      break;
    case "\u001b[Z":
      state.linkSelectionIndex =
        (state.linkSelectionIndex - 1 + visibleLinksCache.length) %
        visibleLinksCache.length;
      redraw();
      break;
    case "h":
    case "\u001b[D":
      state.linkSelectionIndex =
        (state.linkSelectionIndex - 1 + visibleLinksCache.length) %
        visibleLinksCache.length;
      redraw();
      break;
    case "\r":
    case "\n": {
      const target = visibleLinksCache[state.linkSelectionIndex];
      if (target) {
        const isAnchor =
          target.startsWith("#") || target.toLowerCase().startsWith("dtext-");
        const normalizedTarget = normalizeWikiTarget(target);

        if (isAnchor) {
          const anchorLineIndex = anchorToLineMap.get(normalizedTarget);
          if (anchorLineIndex !== undefined) {
            state.scrollOffset = anchorLineIndex;
            state.activeMode = "NORMAL";
            redraw();
            showStatus(`Scrolled directly to anchor section: "${target}"`);
          } else {
            showStatus(
              `Local anchor section "${target}" could not be matched.`,
            );
          }
        } else {
          const index =
            lowercaseTitleToIndexMap.get(normalizedTarget) ??
            aliasToIndexMap.get(normalizedTarget);
          if (index !== undefined) {
            state.activeMode = "NORMAL";
            jumpToEntry(index);
          } else {
            showStatus(`Dead Link: Page target "${target}" does not exist.`);
          }
        }
      }
      break;
    }
    case "\u001b":
      state.activeMode = "NORMAL";
      redraw();
      break;
  }
}

function handleKey(key: string): void {
  if (state.activeMode === "NORMAL") {
    handleNormalKeys(key);
  } else if (state.activeMode === "SEARCH") {
    handleSearchKeys(key);
  } else if (state.activeMode === "LINK_SELECT") {
    handleLinkKeys(key);
  }
}

function shutdown(): void {
  process.stdout.write("\x1b[0m\x1b[?1049l\x1b[?25h");
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false);
  }
  process.exit(0);
}

async function main(): Promise<void> {
  const fileArg = process.argv[2];
  if (!fileArg) {
    console.error("Usage: jsonlwikireader <path-to-jsonl>");
    process.exit(1);
  }

  const resolved = path.resolve(fileArg);
  try {
    await fs.promises.access(resolved, fs.constants.R_OK);
  } catch {
    console.error(`Error: Cannot open or access file: ${resolved}`);
    process.exit(1);
  }

  process.stdout.write(
    "Loading database records into memory, please wait...\n",
  );
  const startTime = Date.now();

  try {
    await loadDataset(resolved);
  } catch (err) {
    console.error(
      "Fatal Load Error:",
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  }

  const duration = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`Loaded ${db.length} wiki records successfully in ${duration}s.`);

  process.stdout.write("\x1b[?1049h");
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);

  process.stdin.on("data", (chunk: Buffer) => {
    handleKey(chunk.toString("utf-8"));
  });

  process.stdout.on("resize", () => {
    state.terminalWidth = Math.min(80, process.stdout.columns || 80);
    state.terminalHeight = process.stdout.rows || 24;
    recomputePageWrap();
    redraw();
  });

  const initialIndex = lowercaseTitleToIndexMap.get("tag_groups");
  if (initialIndex !== undefined) {
    jumpToEntry(initialIndex, false);
  } else {
    jumpToEntry(0, false);
  }
}

main().catch((err) => {
  console.error("Fatal system execution crash:", err);
  shutdown();
});
