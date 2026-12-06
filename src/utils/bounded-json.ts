import fs from "node:fs";
import { JSON_ARTIFACT_LIMITS } from "../config/limits.js";

export interface BoundedJsonOptions {
  maxBytes?: number;
}

export function readBoundedJsonFile(filePath: string, label = "JSON artifact", options: BoundedJsonOptions = {}): unknown {
  const maxBytes = options.maxBytes ?? JSON_ARTIFACT_LIMITS.maxBytes;
  const size = fs.statSync(filePath).size;
  if (size > maxBytes) {
    throw new Error(`${label} exceeds ${maxBytes} bytes.`);
  }
  return parseBoundedJsonString(fs.readFileSync(filePath, "utf8"), label, options);
}

export function parseBoundedJsonString(raw: string, label = "JSON artifact", options: BoundedJsonOptions = {}): unknown {
  const maxBytes = options.maxBytes ?? JSON_ARTIFACT_LIMITS.maxBytes;
  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    throw new Error(`${label} exceeds ${maxBytes} bytes.`);
  }
  return JSON.parse(raw) as unknown;
}
