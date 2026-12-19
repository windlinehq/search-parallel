import type { PluginContext, SecretMetadata, SecretScope } from "@windline/sdk";

const sameScope = (left: SecretScope | undefined, right: SecretScope | undefined) =>
  left?.kind === right?.kind && (left?.kind !== "plugin" || (right?.kind === "plugin" && left.plugin === right.plugin));

export function vault() {
  const values = new Map<string, string>();
  const metadata = new Map<string, SecretMetadata>();
  const providers = ["vault"];
  const scopes = {
    providers: () => providers,
    async call(scope: string, provider: string, method: string, input?: Record<string, unknown>) {
      if (scope !== "secret@1" || provider !== "vault" || !providers.includes(provider)) throw new Error("Wrong provider");
      if (method === "describe") return { id: provider, label: "Test vault", readOnly: false, supportsVersioning: true };
      if (method === "list") {
        const filter = input ?? {};
        return [...metadata.values()].filter((entry) =>
          sameScope(entry.scope, filter.scope as SecretScope | undefined) &&
          entry.name.startsWith(String(filter.prefix ?? "")),
        );
      }
      const entry = [...metadata.values()].find((item) =>
        input?.id ? item.id === input.id : item.name === input?.name && sameScope(item.scope, input?.scope as SecretScope | undefined),
      );
      if (method === "getMetadata") return entry ?? null;
      if (method === "get" && entry) return { metadata: entry, value: values.get(entry.id) };
      if (method === "put" && input?.ifNotExists) {
        if (entry) throw new Error("SECRET_CONFLICT");
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const created: SecretMetadata = {
          id,
          name: String(input.name),
          provider,
          scope: input.scope as SecretScope,
          version: 1,
          createdAt: now,
          updatedAt: now,
          ...(typeof input.description === "string" ? { description: input.description } : {}),
        };
        metadata.set(id, created);
        values.set(id, String(input.value));
        return created;
      }
      if (method === "rotate" && entry) {
        if (input?.expectedVersion !== entry.version) throw new Error("SECRET_CONFLICT");
        const next = { ...entry, version: entry.version + 1, updatedAt: new Date().toISOString() };
        metadata.set(entry.id, next);
        values.set(entry.id, String(input.newValue));
        return next;
      }
      if (method === "delete" && entry) {
        metadata.delete(entry.id);
        return { deleted: values.delete(entry.id) };
      }
      throw new Error("Unexpected secret operation.");
    },
  } as unknown as PluginContext["scopes"];
  return { values, metadata, providers, scopes };
}
