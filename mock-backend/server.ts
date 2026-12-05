import { pathToFileURL } from "node:url";
import express from "express";

/**
 * A small fake API for demos and tests.
 *
 * POST /__mutate { "mode": "age_to_string" } changes how /users responses
 * look, the way a real backend might change "silently" after a deploy.
 */

export const MUTATIONS = ["none", "age_to_string", "rename_name", "age_null", "drop_field", "new_field"] as const;
export type Mutation = (typeof MUTATIONS)[number];

interface User {
  id: number;
  name: string;
  email: string;
  age: number;
  address: { city: string; zip: string };
  tags: string[];
  /** Only some users have a phone: Drift should learn this field as optional. */
  phone?: string;
  /** Sometimes null: Drift should learn this field as nullable. */
  manager: { id: number; name: string } | null;
}

const CITIES = ["Pune", "Bengaluru", "Chennai", "Hyderabad", "Delhi"];
const NAMES = ["Asha", "Ravi", "Meera", "Kabir", "Isha", "Arjun", "Diya", "Vikram", "Neha", "Rohan"];

const USERS: User[] = NAMES.map((name, i) => {
  const id = i + 1;
  return {
    id,
    name,
    email: `${name.toLowerCase()}@example.com`,
    age: 22 + ((i * 7) % 30),
    address: { city: CITIES[i % CITIES.length]!, zip: String(411000 + id) },
    tags: i % 3 === 0 ? [] : ["beta", "mobile"].slice(0, i % 3),
    ...(id % 2 === 0 ? { phone: `+91-98000-000${id.toString().padStart(2, "0")}` } : {}),
    manager: id === 1 ? null : { id: 1, name: "Asha" },
  };
});

const PRODUCTS = [1, 2, 3, 4, 5].map((id) => ({
  id,
  title: `Product ${id}`,
  price: 199 + id * 100,
  inStock: id % 2 === 1,
  ratings: [{ user: "Ravi", stars: 4 }, { user: "Meera", stars: 5 }].slice(0, id % 3),
}));

/** What a user looks like on the wire under a given mutation. */
export function applyMutation(user: User, mutation: Mutation): Record<string, unknown> {
  const body: Record<string, unknown> = { ...user };
  switch (mutation) {
    case "age_to_string":
      body.age = String(user.age);
      break;
    case "rename_name":
      delete body.name;
      body.fullName = user.name;
      break;
    case "age_null":
      body.age = null;
      break;
    case "drop_field":
      delete body.email;
      break;
    case "new_field":
      body.nickname = user.name.slice(0, 3);
      break;
    case "none":
      break;
  }
  return body;
}

export function createMockBackend(): express.Express {
  let mutation: Mutation = "none";
  const app = express();
  app.use(express.json());

  app.get("/users", (_req, res) => {
    res.json(USERS.map((user) => applyMutation(user, mutation)));
  });

  app.get("/users/:id", (req, res) => {
    const user = USERS.find((u) => u.id === Number(req.params.id));
    if (!user) {
      res.status(404).json({ error: "user not found" });
      return;
    }
    res.json(applyMutation(user, mutation));
  });

  app.get("/products/:id", (req, res) => {
    const product = PRODUCTS.find((p) => p.id === Number(req.params.id));
    if (!product) {
      res.status(404).json({ error: "product not found" });
      return;
    }
    res.json(product);
  });

  app.get("/__mutate", (_req, res) => {
    res.json({ mutation, available: MUTATIONS });
  });

  app.post("/__mutate", (req, res) => {
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (!MUTATIONS.includes(mode as Mutation)) {
      res.status(400).json({ error: `mode must be one of: ${MUTATIONS.join(", ")}` });
      return;
    }
    mutation = mode as Mutation;
    console.log(`[mock-backend] mutation is now "${mutation}"`);
    res.json({ mutation });
  });

  return app;
}

// Run directly: node dist/mock-backend/server.js
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 5000);
  createMockBackend().listen(port, () => {
    console.log(`[mock-backend] listening on http://localhost:${port}`);
    console.log(`[mock-backend] change responses with: POST /__mutate {"mode": "${MUTATIONS.slice(1).join('" | "')}"}`);
  });
}
