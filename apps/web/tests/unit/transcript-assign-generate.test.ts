import { describe, it, expect, vi, beforeEach } from "vitest";

// G-008: assigning a transcript must start draft generation as the coach.
// The old server side fetch carried no cookie, so /api/drafts/generate
// answered 401 and no draft was ever made.

const afterTasks: (() => unknown)[] = [];
vi.mock("next/server", async (orig) => {
  const real = await orig<typeof import("next/server")>();
  return { ...real, after: (fn: () => unknown) => afterTasks.push(fn) };
});

const single = (data: unknown) => ({ maybeSingle: async () => ({ data }) });
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "coach-1" } } }) },
    from: (table: string) => {
      if (table === "transcripts") {
        return {
          select: () => ({ eq: () => ({ eq: () => single({ id: "t-1" }) }) }),
          update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
        };
      }
      return { select: () => ({ eq: () => single({ id: "11111111-1111-4111-8111-111111111111", name: "Anna" }) }) };
    },
  }),
}));

beforeEach(() => {
  afterTasks.length = 0;
});

describe("G-008 transcript assign starts draft generation as the coach", () => {
  it("forwards the coach's cookie to the generate route", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { POST } = await import("@/app/api/transcripts/[id]/assign/route");
    // A real Request drops "cookie" (forbidden header in undici); Next hands
    // route handlers the incoming cookie, so stand in with a plain object.
    const req = {
      url: "https://app.test/api/transcripts/t-1/assign",
      headers: new Headers({ "content-type": "application/json", cookie: "sb-x-auth-token=abc" }),
      json: async () => ({ leadId: "11111111-1111-4111-8111-111111111111" }),
    } as unknown as Request;
    const res = await POST(req, { params: Promise.resolve({ id: "t-1" }) });
    expect(res.status).toBe(200);
    for (const task of afterTasks) await task();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://app.test/api/drafts/generate");
    expect(new Headers(init.headers).get("cookie")).toBe("sb-x-auth-token=abc");
    vi.unstubAllGlobals();
  });
});
