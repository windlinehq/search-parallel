import { run } from "./cli";
import type { ConfigExtension, ConfigRecord, PluginContext, PluginDefinition, ToolsScopeProvider } from "@windline/sdk";
import { extra } from "./extra";
import { readConfig, validateConfig } from "./config";
import { tools } from "./runs";
import { describeConfiguration, runConfigurationAction } from "./secrets";

let context: PluginContext | undefined;
let state:
  | { tools: ReturnType<typeof tools>; stopConfigListener: () => void }
  | undefined;

function bind<T extends object>(keys: readonly (keyof T & string)[], select: (ready: NonNullable<typeof state>) => T) {
  return Object.fromEntries(
    keys.map((key) => [
      key,
      (...args: unknown[]) => {
        if (!state) throw new Error("Search is unavailable.");
        const scope = select(state);
        return Reflect.apply(scope[key] as Function, scope, args);
      },
    ]),
  );
}

async function emitToolsChanged(
  plugin: PluginContext,
  nextValues: ConfigRecord,
  previousValues: ConfigRecord,
): Promise<void> {
  const next = readConfig(nextValues);
  const previous = readConfig(previousValues);
  const enableChanged = next.researchEnabled !== previous.researchEnabled;
  if (!enableChanged && next.researchEffort === previous.researchEffort) return;
  const enabled = next.researchEnabled;
  await plugin
    .emit(
      "tools@1",
      "ToolsChanged",
      {
        provider: plugin.name,
        reason: enableChanged ? (enabled ? "added" : "removed") : "updated",
        added: enableChanged && enabled ? [extra.name] : [],
        removed: enableChanged && !enabled ? [extra.name] : [],
      },
      undefined,
      { editableFields: [] },
    )
    .catch(() => {});
}

const config: ConfigExtension = {
  validate: validateConfig,
  async describe(query) {
    return context ? describeConfiguration(context, query) : {};
  },
  async action(invocation) {
    if (!context) throw new Error("Parallel Search is unavailable.");
    await runConfigurationAction(context, invocation);
  },
};

export default {
  run,
  config,
  scopes: {
    "tools@1": bind<ToolsScopeProvider>(
      ["listTools", "getTool", "invokeTool", "cancelToolRun", "getToolRun", "listToolRuns"],
      (ready) => ready.tools.scope,
    ),
  },
  async init(plugin: PluginContext) {
    context = plugin;
    const runtime = tools(plugin);
    const stopConfigListener = plugin.config.onChange((next, previous) =>
      emitToolsChanged(plugin, next, previous),
    );
    state = { tools: runtime, stopConfigListener };
  },
  async unload() {
    const ready = state;
    state = undefined;
    context = undefined;
    ready?.stopConfigListener();
    await ready?.tools.close();
  },
} satisfies PluginDefinition;
