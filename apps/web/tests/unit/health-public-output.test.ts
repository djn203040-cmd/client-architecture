import { describe, it, expect, vi, beforeEach } from "vitest";

// G-072: the public health check must not show raw dependency errors.

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: {
    from: () => ({
      select: () => ({
        limit: async () => ({ error: { message: "supabaseKey is required." } }),
      }),
    }),
  },
}));
vi.mock("@/lib/security/ratelimit", () => ({
  healthLimiter: {},
  enforce: async () => ({ success: true }),
  ipFromRequest: () => "1.2.3.4",
  rateLimitingConfigured: false,
  pingRateLimitStore: async () => false,
}));

beforeEach(() => {
  process.env["CRON_SECRET"] = "cron-secret";
});

describe("G-072 public health output", () => {
  it("shows only a status per dependency to the public", async () => {
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(new Request("https://x.test/api/health"));
    const body = (await res.json()) as { deps: Record<string, Record<string, unknown>> };
    expect(res.status).toBe(503);
    expect(body.deps["supabase"]).toEqual({ status: "down" });
    expect(JSON.stringify(body)).not.toContain("supabaseKey");
    expect(JSON.stringify(body)).not.toContain("not_configured");
  });
  it("shows details with the cron secret", async () => {
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(
      new Request("https://x.test/api/health", { headers: { authorization: "Bearer cron-secret" } }),
    );
    const body = (await res.json()) as { deps: Record<string, Record<string, unknown>> };
    expect(body.deps["supabase"]?.["error"]).toBe("supabaseKey is required.");
  });
});
