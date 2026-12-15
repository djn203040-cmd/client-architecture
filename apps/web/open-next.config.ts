import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// The Client Architecture runs on Cloudflare Workers since 2026-12-15 (Vercel
// Hobby paused the team for Fluid CPU on 2026-12-14). Pages read live Supabase
// data per coach, so there is no ISR cache worth wiring up: the defaults are right.
export default defineCloudflareConfig();
