import {
  configPermissions,
  secretPermissions,
  type ConfigAction,
  type ConfigDetails,
  type ConfigInvocation,
  type ConfigQuery,
  type PluginContext,
  type SecretMetadata,
  type SecretProviderInfo,
} from "@windline/sdk";
import { isSecretReference, parseSecretReference, type Config } from "./config";

const secretName = "search-parallel-api-key";
const secretScope = (plugin: string) => ({ kind: "plugin" as const, plugin });
const secretPermission = (context: PluginContext, operation: "read" | "write" | "list" | "rotate") =>
  secretPermissions.plugin(context.name, operation);
const pluginPrincipal = (context: PluginContext) => `plugin:${context.name}`;

async function secretCall<T>(context: PluginContext, providerName: string, method: string, input?: unknown): Promise<T> {
  return (await context.scopes.call("secret@1", providerName, method, ...(input === undefined ? [] : [input]))) as T;
}

function hasPermission(context: PluginContext, permission: string, userId?: string): boolean {
  return context.permissions.check(
    userId !== undefined ? { userId, permission } : { principal: pluginPrincipal(context), permission },
  ).allowed;
}

export async function resolveApiKey(context: PluginContext, config: Config): Promise<string | undefined> {
  if (config.apiKeySecret) {
    const reference = parseSecretReference(config.apiKeySecret);
    if (!reference) throw new Error("Configured API key reference is invalid.");
    const providers = context.scopes.providers("secret@1");
    const providerName = reference.provider ?? (providers.length === 1 ? providers[0] : undefined);
    if (!providerName || !providers.includes(providerName)) throw new Error("Configured API key secret is unavailable.");
    try {
      const result = await secretCall<{ value?: unknown }>(context, providerName, "get", { id: reference.id });
      if (typeof result.value !== "string" || !result.value.trim()) throw new Error();
      return result.value.trim();
    } catch {
      throw new Error("Could not read the configured API key secret.");
    }
  }
  const value = process.env[config.apiKeyEnv]?.trim();
  return value || undefined;
}

async function listManagedKeys(context: PluginContext): Promise<Array<{ provider: string; metadata: SecretMetadata }>> {
  if (!hasPermission(context, secretPermission(context, "list"))) return [];
  const result: Array<{ provider: string; metadata: SecretMetadata }> = [];
  for (const providerName of context.scopes.providers("secret@1")) {
    try {
      const entries = await secretCall<SecretMetadata[]>(context, providerName, "list", {
        scope: secretScope(context.name),
        prefix: secretName,
      });
      for (const metadata of entries) {
        if (
          metadata?.name === secretName &&
          metadata.scope?.kind === "plugin" &&
          metadata.scope.plugin === context.name &&
          typeof metadata.id === "string"
        )
          result.push({ provider: providerName, metadata });
      }
    } catch {
      // A missing or unavailable optional secret provider contributes no choices.
    }
  }
  return result;
}

async function writableProviders(context: PluginContext): Promise<string[]> {
  if (!hasPermission(context, secretPermission(context, "write"))) return [];
  const names: string[] = [];
  for (const providerName of context.scopes.providers("secret@1")) {
    try {
      const info = await secretCall<SecretProviderInfo | null>(context, providerName, "describe");
      if (info?.readOnly === true) continue;
      names.push(providerName);
    } catch {
      // A provider without describe() can still be checked by the write call itself.
      names.push(providerName);
    }
  }
  return names;
}

function actionFor(providers: string[]): ConfigAction | undefined {
  if (!providers.length) return undefined;
  return {
    id: "store-api-key",
    title: "Store Parallel API key",
    description: "Save or rotate a key in secret@1. The key is never returned to clients.",
    group: "Connection",
    input: {
      type: "object",
      additionalProperties: false,
      required: ["provider", "apiKey"],
      properties: {
        provider: { type: "string", title: "Secret provider", enum: providers },
        apiKey: { type: "string", title: "API key", minLength: 1, maxLength: 65_536, writeOnly: true },
      },
    },
  };
}

export async function describeConfiguration(context: PluginContext, query: ConfigQuery): Promise<ConfigDetails> {
  const listed = await listManagedKeys(context);
  const options: NonNullable<ConfigDetails["options"]>[string][number][] = [
    { value: null, label: "Use environment variable" },
    ...listed.map(({ provider: providerName, metadata }) => ({
      value: `secret:${metadata.id}:${providerName}`,
      label: `Parallel API key (${providerName})`,
    })),
  ];

  const committed = context.config.get().apiKeySecret;
  if (
    isSecretReference(committed) &&
    !options.some((option) => option.value === committed)
  )
    options.push({ value: committed, label: "Current configured secret" });

  const providers = hasPermission(context, configPermissions.action(context.name, "store-api-key"), query.userId)
    ? await writableProviders(context)
    : [];
  const action = actionFor(providers);
  return {
    options: { parallelApiKeys: options },
    actions: action ? [action] : [],
  };
}

export async function runConfigurationAction(context: PluginContext, invocation: ConfigInvocation): Promise<void> {
  if (invocation.id !== "store-api-key") throw new Error("Unknown Parallel search configuration action.");
  if (!hasPermission(context, configPermissions.action(context.name, invocation.id), invocation.userId))
    throw new Error("You are not allowed to change the Parallel API key.");

  const input = invocation.input;
  const providerName = input.provider;
  const apiKey = input.apiKey;
  if (
    typeof providerName !== "string" ||
    typeof apiKey !== "string" ||
    !apiKey.trim() ||
    /[\r\n]/.test(apiKey)
  )
    throw new Error("Enter a nonempty API key and choose an available secret provider.");

  const available = await writableProviders(context);
  if (!available.includes(providerName)) throw new Error("Selected secret provider is unavailable or read-only.");
  const scope = secretScope(context.name);
  let metadata: SecretMetadata | null;
  try {
    metadata = await secretCall<SecretMetadata | null>(context, providerName, "getMetadata", {
      name: secretName,
      scope,
    });
  } catch {
    throw new Error("Could not check the existing Parallel API key.");
  }

  if (metadata && !hasPermission(context, secretPermission(context, "rotate")))
    throw new Error("Parallel API key rotation is not permitted.");

  try {
    let saved: SecretMetadata;
    if (metadata) {
      saved = await secretCall<SecretMetadata>(context, providerName, "rotate", {
        name: secretName,
        scope,
        newValue: apiKey.trim(),
        expectedVersion: metadata.version,
      });
    } else {
      saved = await secretCall<SecretMetadata>(context, providerName, "put", {
        name: secretName,
        scope,
        value: apiKey.trim(),
        description: "Parallel Search API key",
        ifNotExists: true,
      });
    }
    const check = await secretCall<{ value?: unknown }>(context, providerName, "get", { id: saved.id });
    if (typeof check.value !== "string" || check.value !== apiKey.trim()) throw new Error();
  } catch {
    context.config.invalidate();
    throw new Error("Could not store the Parallel API key in the selected secret provider.");
  }
  context.config.invalidate();
}
