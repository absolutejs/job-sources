import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { manifest } from "../src/manifest";

describe("manifest schemas", () => {
  test("settings is a typebox 1.x object schema", () => {
    expect(Type.IsObject(manifest.settings)).toBe(true);
    expect(Value.Default(manifest.settings, {})).toEqual({});
  });

  test("every tool input is a typebox 1.x schema", () => {
    const tools: ReadonlyArray<{ name: string; input: unknown }> =
      "tools" in manifest && Array.isArray(manifest.tools) ? manifest.tools : [];
    for (const tool of tools) {
      expect({
        tool: tool.name,
        recognised: Type.IsObject(tool.input) || Type.IsUnion(tool.input),
      }).toEqual({ tool: tool.name, recognised: true });
    }
  });
});
