const cjkRunPattern = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const MAX_QUERY_TOKENS = 48;

export function ftsIndexContent(content: string): string {
  const cjkTokens = cjkNgramTokens(content);
  return cjkTokens.length ? `${content}\n${cjkTokens.join(" ")}` : content;
}

export function ftsQueryFor(query: string): string {
  const groups = ftsQueryGroups(query);
  const selected = new Set<string>();
  const order: number[] = [];
  for (let left = 0, right = groups.length - 1; left <= right; left += 1, right -= 1) {
    order.push(left);
    if (left !== right) order.push(right);
  }
  order.sort((left, right) => Number(isAsciiGroup(groups[right])) - Number(isAsciiGroup(groups[left])));
  for (let offset = 0; selected.size < MAX_QUERY_TOKENS && groups.some((group) => offset < group.length); offset += 1) {
    for (const index of order) {
      if (selected.size === MAX_QUERY_TOKENS) break;
      const token = groups[index][offset];
      if (token) selected.add(token);
    }
  }
  return [...selected].map((token) => /^\d+(?:\.\d+)+$/u.test(token)
    ? `(${token.split(".").join(" AND ")})`
    : `${escapeFtsToken(token)}*`).join(" OR ");
}

export function ftsQueryTokens(query: string): string[] {
  // Local-hash vectors retain this frequency stream; query allocation uses groups.
  const tokens: string[] = [];
  for (const token of query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
    const cjkTokens = cjkNgramTokens(token);
    tokens.push(...cjkTokens);
    tokens.push(...token.replace(cjkRunPattern, " ")
      .match(/[\p{L}\p{N}_]+/gu)?.flatMap((part) => part.split("_")) ?? []);
    if (!cjkTokens.length) tokens.push(...token.split("_"));
  }
  return tokens.map(escapeFtsToken).filter((token) => token.length > 1 && !isFtsOperatorToken(token));
}

export function ftsQueryGroups(query: string): string[][] {
  return (query.toLowerCase().match(/\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)+|[\p{L}\p{N}_]+/gu) ?? [])
    .map((token) => tokensForTerm(token))
    .filter((tokens) => tokens.length > 0);
}

function tokensForTerm(token: string): string[] {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(token)) return token.split("-");
  if (/^\d+(?:\.\d+)+$/u.test(token)) return [token];
  const tokens: string[] = [];
  const cjkTokens = cjkNgramTokens(token);
  tokens.push(...cjkTokens);

  const nonCjkText = token.replace(cjkRunPattern, " ");
  tokens.push(...nonCjkText
    .match(/[\p{L}\p{N}_]+/gu)
    ?.flatMap((part) => part.split("_")) ?? []);

  if (!cjkTokens.length) {
    tokens.push(...token.split("_"));
  }

  const unique = [...new Set(tokens
    .map(escapeFtsToken)
    .filter((token) => token.length > 1)
    .filter((token) => !isFtsOperatorToken(token)))];
  const ascii = unique.filter((part) => /^[a-z0-9_]+$/u.test(part));
  const cjk = unique.filter((part) => !/^[a-z0-9_]+$/u.test(part));
  const alternating: string[] = [];
  const bySize = [2, 3].map((size) => cjk.filter((part) => Array.from(part).length === size));
  const longest = Math.max(...bySize.map((parts) => parts.length), 0);
  for (let offset = 0; offset < longest; offset += 1) {
    for (const parts of bySize) {
      const index = offset % 2 === 0 ? Math.floor(offset / 2) : parts.length - 1 - Math.floor(offset / 2);
      if (offset < parts.length) alternating.push(parts[index]);
    }
  }
  return [...ascii, ...alternating];
}

function isAsciiGroup(tokens: string[]): boolean {
  return tokens.some((token) => /^[a-z0-9_.]+$/u.test(token));
}

function cjkNgramTokens(content: string): string[] {
  const tokens: string[] = [];
  for (const match of content.matchAll(cjkRunPattern)) {
    tokens.push(...ngrams(Array.from(match[0]), 2));
    tokens.push(...ngrams(Array.from(match[0]), 3));
  }
  return tokens;
}

function ngrams(chars: string[], size: number): string[] {
  if (chars.length < size) {
    return [];
  }
  const result: string[] = [];
  for (let index = 0; index <= chars.length - size; index += 1) {
    result.push(chars.slice(index, index + size).join(""));
  }
  return result;
}

function isFtsOperatorToken(token: string): boolean {
  return token === "and" || token === "or" || token === "not" || token === "near";
}

function escapeFtsToken(token: string): string {
  return token.replace(/[^\p{L}\p{N}_]/gu, "");
}
