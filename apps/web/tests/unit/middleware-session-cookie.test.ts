import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// G-070: the browser Supabase client (@supabase/ssr) reads the session from
// document.cookie. When the middleware refreshes the token it must not write
// the cookie back as HttpOnly, or the browser loses the session.

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: { cookies: { setAll: (c: { name: string; value: string; options: Record<string, unknown> }[]) => void } },
  ) => {
    return {
      auth: {
        getUser: async () => {
          opts.cookies.setAll([
            { name: "sb-test-auth-token", value: "refreshed", options: { path: "/", maxAge: 3600 } },
          ]);
          return { data: { user: { id: "coach-1", app_metadata: {} } } };
        },
      },
    };
  },
}));

beforeEach(() => {
  process.env["NEXT_PUBLIC_SUPABASE_URL"] = "https://example.supabase.co";
  process.env["NEXT_PUBLIC_SUPABASE_ANON_KEY"] = "anon";
});

describe("G-070 refreshed session cookie stays readable by the browser client", () => {
  it("does not set HttpOnly on the Supabase auth cookie", async () => {
    const { middleware } = await import("@/middleware");
    const req = new NextRequest("https://theclientarchitecture.com/dashboard", {
      headers: { host: "theclientarchitecture.com" },
    });
    const res = await middleware(req);
    const cookie = res.cookies.get("sb-test-auth-token");
    expect(cookie?.value).toBe("refreshed");
    expect(cookie?.httpOnly ?? false).toBe(false);
    expect(cookie?.sameSite).toBe("lax");
  });
});
