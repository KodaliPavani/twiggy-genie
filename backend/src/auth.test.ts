import { describe, expect, it } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { createApp } from "./app.js";
import { db } from "./data/db.js";

const origin = "http://localhost:5173";
const password = "strong-password-24";

function signupPayload(email = `auth-${randomUUID()}@test.local`) {
  return { name: "Twiggy Tester", email, password, confirm_password: password, city: "Bengaluru", address: "10 Example Road" };
}

async function evaluationToken(app: ReturnType<typeof createApp>, diet = "veg", allergens: string[] = [], city = "Bengaluru") {
  const response = await request(app).post("/api/eval/token").send({ diet, allergens, city });
  expect(response.status).toBe(200);
  return response.body.token as string;
}

describe("Authentication and profile management", () => {
  it("signs up with a hashed password and rejects duplicate email addresses", async () => {
    const app = createApp();
    const payload = signupPayload();
    const response = await request(app).post("/api/auth/signup").send(payload);
    expect(response.status).toBe(201);
    expect(response.body.user).toMatchObject({ email: payload.email.toLowerCase(), name: payload.name });
    expect(response.body.token).toBeUndefined();
    expect(response.headers["set-cookie"][0]).toContain("HttpOnly");
    const user = db.prepare("SELECT password_hash FROM users WHERE email=?").get(payload.email) as { password_hash: string };
    expect(user.password_hash).not.toBe(password);
    expect(user.password_hash).toMatch(/^\$2[aby]\$/);

    const duplicate = await request(app).post("/api/auth/signup").send({ ...payload, email: payload.email.toUpperCase() });
    expect(duplicate.status).toBe(409);
    const longPassword = "a".repeat(73);
    const oversized = await request(app).post("/api/auth/signup").send({
      ...signupPayload(), password: longPassword, confirm_password: longPassword
    });
    expect(oversized.status).toBe(400);
  });

  it("logs in with normalized email and rejects incorrect passwords", async () => {
    const app = createApp();
    const payload = signupPayload();
    await request(app).post("/api/auth/signup").send(payload);
    const success = await request(app).post("/api/auth/login").send({ email: payload.email.toUpperCase(), password });
    expect(success.status).toBe(200);
    expect(success.body.user.email).toBe(payload.email.toLowerCase());
    expect(success.headers["set-cookie"][0]).toContain("HttpOnly");
    expect((await request(app).post("/api/auth/login").send({ email: payload.email, password: "incorrect-password" })).status).toBe(401);
  });

  it("protects the profile, saves all editable fields, and revokes sessions on logout", async () => {
    const app = createApp();
    const payload = signupPayload();
    const client = request.agent(app);
    const created = await client.post("/api/auth/signup").send(payload);
    expect(created.status).toBe(201);
    expect((await request(app).get("/api/profile")).status).toBe(401);
    const initial = await client.get("/api/profile");
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({ name: payload.name, email: payload.email.toLowerCase(), budget: null, budget_configured: false });
    expect(initial.body.password_hash).toBeUndefined();

    const updated = await client.put("/api/profile").set("Origin", origin).send({
      name: "Updated Tester", email: `updated-${payload.email}`, city: "Chennai",
      address: "22 New Delivery Street", diet: "jain", allergens: ["peanuts", "dairy"], budget: 500
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      name: "Updated Tester", city: "Chennai", address: "22 New Delivery Street",
      diet: "jain", allergens: ["peanuts", "dairy"], budget: 500, budget_configured: true
    });
    expect((await client.get("/api/profile")).body.email).toBe(`updated-${payload.email}`);

    const loggedOut = await client.post("/api/auth/logout").set("Origin", origin).send({});
    expect(loggedOut.status).toBe(200);
    expect((await client.get("/api/profile")).status).toBe(401);
    const loggedIn = await client.post("/api/auth/login").send({ email: `updated-${payload.email}`, password });
    expect(loggedIn.status).toBe(200);
    expect((await client.get("/api/profile")).body.address).toBe("22 New Delivery Street");
  });

  it("isolates cart and order reads and modifications between authenticated users", async () => {
    const app = createApp();
    const userAToken = await evaluationToken(app, "veg", [], "Mumbai");
    const userBToken = await evaluationToken(app);
    const userA = { Authorization: `Bearer ${userAToken}` };
    const userB = { Authorization: `Bearer ${userBToken}` };

    expect((await request(app).put("/api/cart/items/not-owned").set(userA).send({ quantity: 2 })).status).toBe(404);
    expect((await request(app).post("/api/orders/not-owned/cancel").set(userA).send()).status).toBe(404);
    const added = await request(app).post("/api/cart/items").set(userA).send({ dish_id: "D1382", quantity: 1 });
    expect(added.status).toBe(201);
    const itemId = added.body.items[0].cart_item_id;
    expect((await request(app).get("/api/cart").set(userB)).body.items).toHaveLength(0);
    expect((await request(app).put(`/api/cart/items/${itemId}`).set(userB).send({ quantity: 3 })).status).toBe(404);

    const preview = await request(app).post("/api/orders/preview").set(userA).send({});
    const placed = await request(app).post("/api/orders").set(userA).send({ confirmation_id: preview.body.confirmation_id });
    expect(placed.status).toBe(201);
    expect((await request(app).get("/api/orders").set(userB)).body).toHaveLength(0);
    expect((await request(app).get(`/api/orders/${placed.body.id}`).set(userB)).status).toBe(404);
    expect((await request(app).post(`/api/orders/${placed.body.id}/cancel`).set(userB).send()).status).toBe(404);
    expect((await request(app).post(`/api/orders/${placed.body.id}/cancel`).send()).status).toBe(401);
  });

  it("keeps evaluation users isolated and accepts their token at MCP", async () => {
    const app = createApp();
    const evaluationTokenValue = await evaluationToken(app, "veg", ["peanuts"]);
    const profile = await request(app).get("/api/profile").set("Authorization", `Bearer ${evaluationTokenValue}`);
    expect(profile.status).toBe(200);
    expect(profile.body).toMatchObject({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru" });
    const mcp = await request(app).post("/mcp").set("Authorization", `Bearer ${evaluationTokenValue}`)
      .set("Accept", "application/json, text/event-stream")
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(mcp.status).toBe(200);
    expect(mcp.text).toContain("search_restaurants");
  });

  it("enforces saved dietary and allergen restrictions in actual dish search and cart validation", async () => {
    const app = createApp();
    const token = await evaluationToken(app, "veg", ["peanut"]);
    const headers = { Authorization: `Bearer ${token}` };
    const search = await request(app).post("/api/agent/message").set(headers).send({ message: "Show me food" });
    expect(search.status).toBe(200);
    expect(search.body.options.every((dish: any) => dish.veg_type === "veg" && !dish.allergens.map(String).includes("peanut") && !dish.allergens.map(String).includes("peanuts"))).toBe(true);

    const matchingDish = db.prepare("SELECT id FROM dishes WHERE veg_type='veg' AND LOWER(allergens) LIKE '%peanut%' LIMIT 1").get() as { id: string } | undefined;
    if (matchingDish) {
      const rejected = await request(app).post("/api/cart/items").set(headers).send({ dish_id: matchingDish.id, quantity: 1 });
      expect(rejected.status).toBe(400);
      expect(rejected.body.error).toContain("allergen");
    }
  });
});
