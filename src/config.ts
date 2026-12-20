import type { ConfigRecord, ConfigValue } from "@windline/sdk";
import { provider } from "./provider";

export interface Config {
  baseUrl: string;
  apiKeyEnv: string;
  apiKeySecret?: string;
  mode: string;
  includeDomains: string[];
  excludeDomains: string[];
  researchEnabled: boolean;
  researchEffort: string;
  numResults: number;
  maxCharacters: number;
  timeoutMs: number;
  extendedTimeoutMs: number;
}

export const defaults: Config = {
  baseUrl: provider.baseUrl,
  apiKeyEnv: provider.keyEnv,
  mode: provider.defaultMode,
  includeDomains: [],
  excludeDomains: [],
  researchEnabled: true,
  researchEffort: "medium",
  numResults: 8,
  maxCharacters: 2000,
  timeoutMs: 30_000,
  extendedTimeoutMs: 120_000,
};

const efforts = ["low", "medium", "high"];
const domainsBounds = { numResults: [1, provider.maxResults], maxCharacters: [100, 50_000], timeoutMs: [1000, 300_000], extendedTimeoutMs: [1000, 300_000] } as const;
const secretReference = /^secret:([^:\s]+)(?::([^:\s]+))?$/;
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const BASE_URL_RE = /^https?:\/\/[^\s]+$/i;
const ENV_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const TRAILING_SLASH = /\/+$/;
const ALLOWED_CONFIG_KEYS = new Set([
  "baseUrl",
  "apiKeyEnv",
  "apiKeySecret",
  "mode",
  "includeDomains",
  "excludeDomains",
  "researchEnabled",
  "researchEffort",
  "numResults",
  "maxCharacters",
  "timeoutMs",
  "extendedTimeoutMs",
]);

type ParsedSecretRef = { id: string; provider?: string };
const configCache = new WeakMap<ConfigRecord, Config>();
const secretRefCache = new WeakMap<Config, ParsedSecretRef | null>();

export function isSecretReference(value: unknown): value is string {
  return typeof value === "string" && secretReference.test(value);
}

export function parseSecretReference(value: string): ParsedSecretRef | undefined {
  const match = secretReference.exec(value);
  return match ? { id: match[1]!, ...(match[2] ? { provider: match[2] } : {}) } : undefined;
}

export function getParsedSecretReference(config: Config): ParsedSecretRef | undefined {
  if (!config.apiKeySecret) return undefined;
  const cached = secretRefCache.get(config);
  if (cached !== undefined) return cached ?? undefined;
  const parsed = parseSecretReference(config.apiKeySecret);
  secretRefCache.set(config, parsed ?? null);
  return parsed;
}

function validDomains(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > 100) return false;
  return (
    value.every(
      (host) =>
        typeof host === "string" &&
        host.length > 0 &&
        host.length <= 255 &&
        host.split(".").every((part) => DOMAIN_LABEL.test(part)),
    ) && new Set(value.map((host) => host.toLowerCase())).size === value.length
  );
}

function validBaseUrl(value: unknown): value is string {
  if (typeof value !== "string" || !BASE_URL_RE.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** Validate full candidate slices before a config.toml commit or reload. */
export function validateConfig(values: ConfigRecord): void {
  for (const key of Object.keys(values)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) throw new Error("Unknown Parallel search configuration field.");
  }

  if (values.baseUrl !== undefined && !validBaseUrl(values.baseUrl))
    throw new Error("API base URL must be HTTP(S), without credentials, query, or fragment.");
  if (
    values.apiKeyEnv !== undefined &&
    (typeof values.apiKeyEnv !== "string" || !ENV_NAME_RE.test(values.apiKeyEnv))
  )
    throw new Error("API key environment variable name is invalid.");
  if (values.apiKeySecret !== undefined && !isSecretReference(values.apiKeySecret))
    throw new Error("API key secret must be a secret@1 reference such as secret:ID:PROVIDER.");
  if (values.mode !== undefined && (typeof values.mode !== "string" || !provider.modes.includes(values.mode)))
    throw new Error("Choose a supported search mode.");
  if (values.includeDomains !== undefined && !validDomains(values.includeDomains))
    throw new Error("Use up to 100 unique include hostnames without URLs or paths.");
  if (values.excludeDomains !== undefined && !validDomains(values.excludeDomains))
    throw new Error("Use up to 100 unique exclude hostnames without URLs or paths.");
  if (values.researchEnabled !== undefined && typeof values.researchEnabled !== "boolean")
    throw new Error("Enable web research must be true or false.");
  if (values.researchEffort !== undefined && (typeof values.researchEffort !== "string" || !efforts.includes(values.researchEffort)))
    throw new Error("Choose a supported research effort.");

  for (const [key, bounds] of Object.entries(domainsBounds)) {
    const value = values[key] as ConfigValue | undefined;
    if (value === undefined) continue;
    const [min, max] = bounds;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
      throw new Error(`${key} must be an integer from ${min} to ${max}.`);
  }
}

/** Resolve the SDK's explicit-only snapshot against plugin-owned defaults. */
export function readConfig(values: ConfigRecord): Config {
  const cached = configCache.get(values);
  if (cached) return cached;
  const stringValue = (key: "baseUrl" | "apiKeyEnv" | "mode" | "researchEffort", fallback: string) =>
    typeof values[key] === "string" ? (values[key] as string) : fallback;
  const numberValue = (key: keyof typeof domainsBounds, fallback: number) =>
    typeof values[key] === "number" ? (values[key] as number) : fallback;
  const domains = (key: "includeDomains" | "excludeDomains") =>
    Array.isArray(values[key]) ? [...(values[key] as string[])] : [];
  const apiKeySecret = typeof values.apiKeySecret === "string" ? values.apiKeySecret : undefined;
  const resolved: Config = {
    baseUrl: stringValue("baseUrl", defaults.baseUrl).replace(TRAILING_SLASH, ""),
    apiKeyEnv: stringValue("apiKeyEnv", defaults.apiKeyEnv),
    ...(apiKeySecret !== undefined ? { apiKeySecret } : {}),
    mode: stringValue("mode", defaults.mode),
    includeDomains: domains("includeDomains"),
    excludeDomains: domains("excludeDomains"),
    researchEnabled: typeof values.researchEnabled === "boolean" ? values.researchEnabled : defaults.researchEnabled,
    researchEffort: stringValue("researchEffort", defaults.researchEffort),
    numResults: numberValue("numResults", defaults.numResults),
    maxCharacters: numberValue("maxCharacters", defaults.maxCharacters),
    timeoutMs: numberValue("timeoutMs", defaults.timeoutMs),
    extendedTimeoutMs: numberValue("extendedTimeoutMs", defaults.extendedTimeoutMs),
  };
  configCache.set(values, resolved);
  secretRefCache.set(resolved, apiKeySecret ? (parseSecretReference(apiKeySecret) ?? null) : null);
  return resolved;
}
