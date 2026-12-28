import { SELF, env } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import { createSession } from "../src/services/auth";

const me = (token: string) => SELF.fetch("https://test.local/api/auth/me", { headers: { Authorization: `Bearer ${token}` } });

describe("sign out of all devices", () => {
  test("ends every session of the caller and leaves other people signed in", async () => {
    await env.DB.prepare(
      `INSERT INTO users (id, email, name, role_id, status) VALUES (901, 'zz-all@test.local', 'ZZ', 1, 'active'), (902, 'zz-other@test.local', 'ZZ', 1, 'active')`,
    ).run();
    const phone = await createSession(env, 901);
    const laptop = await createSession(env, 901);
    const other = await createSession(env, 902);
    expect((await me(laptop)).status).toBe(200);

    const res = await SELF.fetch("https://test.local/api/auth/logout-all", { method: "POST", headers: { Authorization: `Bearer ${phone}` } });
    expect(res.status).toBe(200);
    expect((await me(phone)).status).toBe(401);
    expect((await me(laptop)).status).toBe(401);
    expect((await me(other)).status).toBe(200);
  });
});
