/**
 * Clean-room CJK-Bigram + ASCII pre-tokenizer and safe query builder
 * for SQLite FTS5 (`tokenize='unicode61'`).
 */

const CJK_RUN_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const SEGMENT_REGEX =
  /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+|[a-z0-9]+/g;
const SAFE_FTS5_TOKEN_REGEX =
  /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff a-z0-9]+$/;

/**
 * Extracts normalized search tokens from arbitrary multilingual text:
 * - NFKC normalize + lowercase
 * - CJK runs emit overlapping 2-character bigrams (and a 1-char fallback for 1-char segments)
 * - ASCII alphanumeric words emit tokens with length >= 2
 */
export function extractFts5Tokens(text: string): string[] {
  if (!text) {
    return [];
  }
  const normalized = text.normalize("NFKC").toLowerCase();
  const tokens: string[] = [];

  for (const match of normalized.matchAll(SEGMENT_REGEX)) {
    const seg = match[0];
    if (!seg) {
      continue;
    }
    const firstCode = seg.charCodeAt(0);
    const isAsciiAlphaNum =
      (firstCode >= 0x30 && firstCode <= 0x39) ||
      (firstCode >= 0x61 && firstCode <= 0x7a);

    if (isAsciiAlphaNum) {
      if (seg.length >= 2) {
        tokens.push(seg);
      }
      continue;
    }

    if (seg.length === 1) {
      tokens.push(seg);
      continue;
    }

    for (let i = 0; i < seg.length - 1; i += 1) {
      tokens.push(seg.slice(i, i + 2));
    }
  }

  return tokens;
}

function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

function isAsciiAlphaNumCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x61 && code <= 0x7a)
  );
}

/**
 * Extracts normalized index tokens for SQLite FTS5 (`unicode61`):
 * - NFKC normalize + lowercase
 * - CJK runs with length >= 2 emit ALL overlapping 2-character bigrams AND
 *   distinct 1-character CJK unigrams so both multi-char and 1-char CJK
 *   queries (`MATCH '"中"'`) execute directly against FTS5 without `LIKE` scans.
 * - CJK runs with length === 1 emit the 1-character CJK unigram.
 * - ASCII alphanumeric words emit tokens with length >= 2.
 */
export function extractFts5IndexTokens(text: string): string[] {
  if (!text) {
    return [];
  }
  const normalized = text.normalize("NFKC").toLowerCase();
  const len = normalized.length;
  const tokens: string[] = [];
  const seenCjkUnigrams = new Set<string>();

  let i = 0;
  while (i < len) {
    const code = normalized.charCodeAt(i);
    if (isAsciiAlphaNumCode(code)) {
      const start = i;
      i += 1;
      while (i < len && isAsciiAlphaNumCode(normalized.charCodeAt(i))) {
        i += 1;
      }
      if (i - start >= 2) {
        tokens.push(normalized.slice(start, i));
      }
      continue;
    }

    if (isCjkCodePoint(code)) {
      const start = i;
      i += 1;
      while (i < len && isCjkCodePoint(normalized.charCodeAt(i))) {
        i += 1;
      }
      const runLen = i - start;
      if (runLen === 1) {
        const ch = normalized.charAt(start);
        if (!seenCjkUnigrams.has(ch)) {
          seenCjkUnigrams.add(ch);
          tokens.push(ch);
        }
      } else {
        for (let j = start; j < i - 1; j += 1) {
          tokens.push(normalized.slice(j, j + 2));
        }
        for (let j = start; j < i; j += 1) {
          const ch = normalized.charAt(j);
          if (!seenCjkUnigrams.has(ch)) {
            seenCjkUnigrams.add(ch);
            tokens.push(ch);
          }
        }
      }
      continue;
    }

    i += 1;
  }

  return tokens;
}

/**
 * Produces space-separated pre-tokenized text (CJK bigrams + distinct 1-char CJK
 * unigrams + >=2-char ASCII words) ready for SQLite FTS5 (`unicode61`) indexing.
 */
export function tokenizeForFtsIndex(text: string): string {
  return extractFts5IndexTokens(text).join(" ");
}

/**
 * Produces space-separated pre-tokenized text ready for SQLite FTS5 (`unicode61`)
 * so both 1-character ("中") and multi-character ("杭州", "滨江", "转租", "徒步", "应援")
 * Chinese terms recall cleanly via FTS5.
 */
export function tokenizeForFts5(text: string): string {
  return tokenizeForFtsIndex(text);
}

/**
 * Extracts CJK character n-grams of a given size (helper for feature hashing).
 */
export function extractCjkNgrams(text: string, n: number): string[] {
  if (!text || n < 1) {
    return [];
  }
  const normalized = text.normalize("NFKC").toLowerCase();
  const grams: string[] = [];
  for (const match of normalized.matchAll(CJK_RUN_REGEX)) {
    const seg = match[0];
    if (!seg || seg.length < n) {
      continue;
    }
    for (let i = 0; i <= seg.length - n; i += 1) {
      grams.push(seg.slice(i, i + n));
    }
  }
  return grams;
}

/**
 * Builds a syntax-safe SQLite FTS5 `MATCH` expression from untrusted user input.
 * Deduplicates sanitized tokens, quotes every token to neutralize FTS5 operators
 * (`AND`, `OR`, `NOT`, `NEAR`, `*`, `:`, `^`, `"`, `()`, `-`), and joins with ` OR `.
 */
export function buildFts5MatchQuery(
  queryText: string,
  maxTokens = 16,
): string {
  const limit = Math.floor(maxTokens);
  if (!queryText || limit <= 0) {
    return "";
  }

  const rawTokens = extractFts5Tokens(queryText);
  const seen = new Set<string>();
  const safeTerms: string[] = [];

  for (const token of rawTokens) {
    const sanitized = token.replace(/[^\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaffa-z0-9]/g, "");
    if (!sanitized || !SAFE_FTS5_TOKEN_REGEX.test(sanitized)) {
      continue;
    }
    if (seen.has(sanitized)) {
      continue;
    }
    seen.add(sanitized);
    safeTerms.push(`"${sanitized}"`);
    if (safeTerms.length >= limit) {
      break;
    }
  }

  return safeTerms.join(" OR ");
}
