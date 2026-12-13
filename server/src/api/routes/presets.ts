import type { FastifyInstance } from "fastify";
import { applyConfig } from "../applyConfig.js";
import { ConfigSchema, PresetSchema, type Preset } from "../../config/schema.js";

export async function presetRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get("/api/presets", async () => {
    return fastify.ctx.config.presets;
  });

  fastify.post<{ Body: unknown }>("/api/presets", async (request, reply) => {
    const parseResult = PresetSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.code(400).send({ error: parseResult.error.format() });
    }

    const newPreset = parseResult.data;
    const existing = fastify.ctx.config.presets.find((p) => p.id === newPreset.id);
    if (existing) {
      return reply.code(409).send({ error: `Preset with ID "${newPreset.id}" already exists` });
    }

    const updatedPresets = [...fastify.ctx.config.presets, newPreset];
    const newConfig = { ...fastify.ctx.config, presets: updatedPresets };
    applyConfig(fastify.ctx, newConfig);

    return reply.code(201).send(newPreset);
  });

  fastify.put<{ Params: { id: string }; Body: Partial<Preset> }>("/api/presets/:id", async (request, reply) => {
    const { id } = request.params;
    const index = fastify.ctx.config.presets.findIndex((p) => p.id === id);
    if (index === -1) {
      return reply.code(404).send({ error: `Preset "${id}" not found` });
    }

    const current = fastify.ctx.config.presets[index];
    const updated = { ...current, ...(request.body || {}), id };
    const parseResult = PresetSchema.safeParse(updated);
    if (!parseResult.success) {
      return reply.code(400).send({ error: parseResult.error.format() });
    }

    const updatedPresets = [...fastify.ctx.config.presets];
    updatedPresets[index] = parseResult.data;
    const newConfig = { ...fastify.ctx.config, presets: updatedPresets };
    const configValidation = ConfigSchema.safeParse(newConfig);
    if (!configValidation.success) {
      return reply.code(400).send({ error: configValidation.error.issues[0]?.message ?? "Preset change conflicts with library configuration" });
    }
    applyConfig(fastify.ctx, configValidation.data);

    return reply.send(parseResult.data);
  });

  fastify.post("/api/presets/restore-defaults", async () => {
    const { DEFAULT_PRESETS } = await import("../../config/schema.js");
    // Merge all default presets, keeping any custom user presets with different IDs
    const merged = [...DEFAULT_PRESETS];
    for (const p of fastify.ctx.config.presets) {
      if (!merged.some((m) => m.id === p.id)) {
        merged.push(p);
      }
    }
    const newConfig = { ...fastify.ctx.config, presets: merged };
    applyConfig(fastify.ctx, newConfig);
    return fastify.ctx.config.presets;
  });

  fastify.delete<{ Params: { id: string } }>("/api/presets/:id", async (request, reply) => {
    const { id } = request.params;
    const filtered = fastify.ctx.config.presets.filter((p) => p.id !== id);
    if (filtered.length === fastify.ctx.config.presets.length) {
      return reply.code(404).send({ error: `Preset "${id}" not found` });
    }
    const usedBy = fastify.ctx.config.libraries
      .filter((l) => l.presetId === id || l.rules?.some((r) => r.action.type === "preset" && r.action.presetId === id))
      .map((l) => l.name);
    if (usedBy.length > 0) {
      return reply.code(409).send({ error: `Preset "${id}" is used by: ${usedBy.join(", ")}. Pick another preset for these libraries first.` });
    }

    const newConfig = { ...fastify.ctx.config, presets: filtered };
    const configValidation = ConfigSchema.safeParse(newConfig);
    if (!configValidation.success) {
      return reply.code(409).send({ error: configValidation.error.issues[0]?.message ?? "Preset cannot be removed while referenced by config" });
    }
    applyConfig(fastify.ctx, configValidation.data);

    return reply.send({ success: true, id });
  });
}
