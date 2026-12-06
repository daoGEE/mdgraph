export const CONFIG_LIMITS = {
  indexMaxFileBytes: 50 * 1024 * 1024,
  searchDefaultLimit: 500,
  searchMaxDepth: 24,
  searchMaxContextChars: 1_000_000,
  searchHighFrequencyEntityThreshold: 1_000_000,
  embeddingDimensions: 16_384,
  embeddingTimeoutMs: 600_000,
  embeddingBatchSize: 1024
} as const;

export const MCP_LIMITS = {
  searchLimit: CONFIG_LIMITS.searchDefaultLimit,
  traceDepth: CONFIG_LIMITS.searchMaxDepth,
  contextMaxChars: CONFIG_LIMITS.searchMaxContextChars,
  jsonRpcLineBytes: 1024 * 1024
} as const;

export const JSON_ARTIFACT_LIMITS = {
  maxBytes: 50 * 1024 * 1024
} as const;
