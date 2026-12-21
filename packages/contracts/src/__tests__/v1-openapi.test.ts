import { describe, expect, it } from "vitest";

import { buildV1OpenApi } from "../v1-openapi";

describe("OpenAPI da v1", () => {
  // O arquivo é o que a API serve. Mudou um schema? `vitest -u` regenera e o
  // diff do contrato aparece no PR.
  it("openapi-v1.json está em dia com os schemas", async () => {
    await expect(`${JSON.stringify(buildV1OpenApi(), null, 2)}\n`).toMatchFileSnapshot(
      "../../openapi-v1.json",
    );
  });

  it("toda referência aponta para um schema existente", () => {
    const document = buildV1OpenApi() as { components: { schemas: Record<string, unknown> } };
    const refs = [...JSON.stringify(document).matchAll(/"\$ref":"([^"]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref).toMatch(/^#\/components\/schemas\//);
      expect(document.components.schemas).toHaveProperty(ref.split("/").at(-1)!);
    }
  });
});
