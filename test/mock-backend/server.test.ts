import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMockBackend } from "../../mock-backend/server.js";
import { close, getJson, listen, rawRequest } from "../helpers/http.js";

const server = http.createServer(createMockBackend());
let port: number;
beforeAll(async () => {
  port = await listen(server);
});
afterAll(() => close(server));

async function mutate(mode: unknown) {
  return rawRequest(port, "/__mutate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ mode })),
  });
}

describe("mock backend", () => {
  it("serves users and products", async () => {
    expect(await getJson(port, "/users/1")).toMatchObject({ id: 1, name: "Asha", age: expect.any(Number) });
    expect(await getJson(port, "/users")).toHaveLength(10);
    expect(await getJson(port, "/products/2")).toMatchObject({ id: 2, title: "Product 2" });
    expect((await rawRequest(port, "/users/999")).status).toBe(404);
  });

  it("applies each mutation to user responses", async () => {
    await mutate("age_to_string");
    expect(await getJson(port, "/users/1")).toMatchObject({ age: expect.any(String) });

    await mutate("rename_name");
    const renamed = (await getJson(port, "/users/1")) as Record<string, unknown>;
    expect(renamed).not.toHaveProperty("name");
    expect(renamed).toHaveProperty("fullName", "Asha");

    await mutate("age_null");
    expect(await getJson(port, "/users/1")).toMatchObject({ age: null });

    await mutate("drop_field");
    expect(await getJson(port, "/users/1")).not.toHaveProperty("email");

    await mutate("new_field");
    expect(await getJson(port, "/users/1")).toHaveProperty("nickname");

    await mutate("none");
    expect(await getJson(port, "/users/1")).toMatchObject({ name: "Asha", email: "asha@example.com" });
  });

  it("rejects unknown modes", async () => {
    expect((await mutate("explode")).status).toBe(400);
    expect(await getJson(port, "/__mutate")).toMatchObject({ mutation: "none" });
  });
});
