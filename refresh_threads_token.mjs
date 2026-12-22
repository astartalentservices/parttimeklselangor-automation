// Refresh the 60-day long-lived Threads token.
// Usage: THREADS_ACCESS_TOKEN=... node refresh_threads_token.mjs
// Prints only expiry info; the new token is written to refreshed_threads_token.txt (git-ignored)
// so it can be copied into the GitHub secret THREADS_ACCESS_TOKEN without appearing in logs.
// Recommended cadence: every ~45 days (token must be at least 24h old and not expired).
import { writeFileSync } from 'node:fs';

const token = process.env.THREADS_ACCESS_TOKEN;
if (!token) { console.error('THREADS_ACCESS_TOKEN is not set.'); process.exit(1); }

const url = new URL('https://graph.threads.net/refresh_access_token');
url.searchParams.set('grant_type', 'th_refresh_token');
url.searchParams.set('access_token', token);

const r = await fetch(url);
const j = await r.json().catch(() => ({}));
if (!r.ok || j.error || !j.access_token) {
  console.error('Threads token refresh failed:', JSON.stringify(j.error || j));
  process.exit(1);
}
writeFileSync('refreshed_threads_token.txt', j.access_token + '\n', { mode: 0o600 });
const days = j.expires_in ? Math.round(j.expires_in / 86400) : '?';
console.log('Threads token refreshed. Valid for ~' + days + ' days. New token saved to refreshed_threads_token.txt - update GitHub secret THREADS_ACCESS_TOKEN, then delete the file.');
