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

/**
 * Produces space-separated pre-tokenized text ready for SQLite FTS5 (`unicode61`)
 * so 2-character Chinese terms ("杭州", "滨江", "转租", "徒步", "应援") recall cleanly.
 */
export function tokenizeForFts5(text: string): string {
  return extractFts5Tokens(text).join(" ");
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
