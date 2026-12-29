import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { generateReviewToken } from "@/lib/review-token";
import { signGmailOAuthState, verifyGmailOAuthState } from "@/lib/gmail/auth";
import { signOAuthState as signSlackState, verifyOAuthState as verifySlackState } from "@/lib/slack/oauth";
import {
  signOAuthState as signCalendarState,
  verifyOAuthState as verifyCalendarState,
} from "@/lib/oauth/shared";

// G-004: every state secret can fall back to JWT_REVIEW_SECRET, so a review
// link (same base64url(json).hex format, no `t`) must never pass as an OAuth
// state, and one kind of state must never pass as another.

const ENV_KEYS = [
  "GMAIL_OAUTH_STATE_SECRET",
  "SLACK_OAUTH_STATE_SECRET",
  "CALENDAR_OAUTH_STATE_SECRET",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env["JWT_REVIEW_SECRET"] = "shared-fallback-secret";
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const reviewToken = () =>
  generateReviewToken({ draftId: "draft-1", coachId: "victim-coach", nonce: "n-1" });

describe("G-004 OAuth state cannot be forged from a review link", () => {
  it("rejects a review token as a Gmail state", () => {
    expect(verifyGmailOAuthState(reviewToken())).toBeNull();
  });
  it("rejects a review token as a Slack state", () => {
    expect(verifySlackState(reviewToken())).toBeNull();
  });
  it("rejects a review token as a calendar state", () => {
    expect(verifyCalendarState(reviewToken())).toBeNull();
  });
  it("rejects one kind of state used as another", () => {
    const slack = signSlackState({ coachId: "c1", t: Date.now() });
    expect(verifyGmailOAuthState(slack)).toBeNull();
    const gmail = signGmailOAuthState("c1");
    expect(verifySlackState(gmail)).toBeNull();
    expect(verifyCalendarState(gmail)).toBeNull();
  });
  it("still accepts a fresh state of the right kind", () => {
    expect(verifyGmailOAuthState(signGmailOAuthState("c1"))?.coachId).toBe("c1");
    expect(verifySlackState(signSlackState({ coachId: "c2", t: Date.now() }))?.coachId).toBe("c2");
    expect(verifyCalendarState(signCalendarState({ coachId: "c3", provider: "cal_com" }))?.coachId).toBe("c3");
  });
});
