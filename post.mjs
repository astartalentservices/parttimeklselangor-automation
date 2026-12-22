// @parttimeklselangor posting pipeline — Google Sheet queue -> 3-theme 9:16 PNG -> IG Story (Graph API v21.0) + Threads (Class A only)
// Usage: node post.mjs            (live: renders, commits PNG, publishes)
//        node post.mjs --dry      (renders PNGs + prints payloads only; no git, no Meta API, state untouched)
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const DRY = process.argv.includes('--dry');
const SHEET_ID = process.env.SHEET_ID || '1Bmq2zk-Le97JLmLEBUVinHV3ScBVosPGnwr481ex0kI';
const CSV_FILE = process.env.CSV_FILE; // local CSV for dry-run tests
const IG_USER_ID = process.env.IG_USER_ID;
const IG_TOKEN = process.env.IG_ACCESS_TOKEN;
const IG_HOST = process.env.IG_GRAPH_HOST || 'graph.facebook.com';
const THREADS_USER_ID = process.env.THREADS_USER_ID;
const THREADS_TOKEN = process.env.THREADS_ACCESS_TOKEN;
const REPO = process.env.GITHUB_REPOSITORY;
const BRANCH = process.env.GITHUB_REF_NAME || 'main';
const MAX_AGE_DAYS = Number(process.env.MAX_AGE_DAYS ?? 1);
const MAX_PER_RUN = DRY ? Math.max(1, Number(process.env.MAX_PER_RUN || 2)) : Math.min(3, Math.max(1, Number(process.env.MAX_PER_RUN || 2))); // hard cap 3 per slot: never burst
const GAP_MIN = Number(process.env.STORY_GAP_MIN_MS || 45000);
const GAP_MAX = Number(process.env.STORY_GAP_MAX_MS || 90000);
const STATE_FILE = process.env.STATE_FILE || 'state.json';
const STOP_FILE = process.env.SAFETY_STOP_FILE || 'safety_stop.json';
const OUT_DIR = DRY ? (process.env.DRY_OUT_DIR || 'out') : 'stories';
const GIT = 'git -c user.name=parttimeklselangor-bot -c user.email=bot@users.noreply.github.com';
const THEMES = ['dark', 'light', 'navy'];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const mytDate = (d = new Date()) => new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
const mytStamp = (d = new Date()) => {
  const t = new Date(d.getTime() + 8 * 3600e3).toISOString();
  return t.slice(0, 10) + ' ' + t.slice(11, 16) + ' MYT';
};
const mytHour = (d = new Date()) => new Date(d.getTime() + 8 * 3600e3).getUTCHours();
const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);

// ---------- CSV (RFC 4180) ----------
export function parseCsv(text) {
  const rows = []; let row = [], field = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim() !== ''));
}

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const COLS = {
  id: 'jobid', postDate: 'postdate', cls: 'class', slot: 'slot', theme: 'theme', area: 'area',
  title: 'jobtitle', pay: 'payrate', venue: 'venue', date: 'date', hours: 'workinghours',
  requirements: 'requirements', paymentTerm: 'paymentterm', contactName: 'contactname',
  contactWa: 'contactwhatsapp', ig: 'publishigstory', threads: 'publishthreads',
  threadsLink: 'threadslinkreply', status: 'status',
};
function toJobs(rows) {
  if (!rows.length) return [];
  const header = rows[0].map(norm);
  const idx = {};
  for (const [k, prefix] of Object.entries(COLS)) idx[k] = header.findIndex(h => h.startsWith(prefix));
  const missing = Object.entries(idx).filter(([, v]) => v < 0).map(([k]) => k);
  if (missing.length) throw new Error('Queue sheet missing columns: ' + missing.join(', '));
  return rows.slice(1).map((r, n) => {
    const o = { row: n + 2 };
    for (const k of Object.keys(COLS)) o[k] = String(r[idx[k]] ?? '').replace(/\s+/g, ' ').trim();
    o.cls = o.cls.toUpperCase().replace(/^CLASS\s*/, '').trim();
    return o;
  });
}

function normalizeDate(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); // dd/mm/yyyy (Malaysia)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}
const BLACKLIST = [/刷单/, /打字员/, /稳赚不赔/, /躺赚/, /暴富/, /零门槛日入过千/, /easy money/i, /fast cash/i,
  /guaranteed income/i, /secret job/i, /\bmlm\b/i, /pyramid scheme/i, /crypto/i, /casino/i, /gambling/i, /\bloan/i,
  /(upfront|registration|deposit|training)\s+fee/i, /deposit required/i];
const yes = v => /^(y|yes|true|1)$/i.test(String(v || '').trim());
const no = v => /^(n|no|false|0)$/i.test(String(v || '').trim());

async function loadQueue() {
  let raw;
  if (CSV_FILE) raw = readFileSync(CSV_FILE, 'utf8');
  else {
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv`, { redirect: 'follow' });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || !/csv/i.test(ct)) throw new Error(`Sheet CSV fetch failed: HTTP ${r.status} (${ct}). Is the sheet shared "Anyone with the link can view"?`);
    raw = await r.text();
  }
  return toJobs(parseCsv(raw));
}

// ---------- Slot logic ----------
function detectSlotMode() {
  const env = String(process.env.SLOT_MODE || 'auto').toLowerCase();
  if (['peak', 'off-peak', 'all'].includes(env)) return env;
  const h = mytHour();
  if ((h >= 12 && h <= 13) || (h >= 18 && h <= 21)) return 'peak';
  return 'off-peak';
}

function orderForSlot(jobs, mode) {
  const a = jobs.filter(j => j.cls === 'A'), b = jobs.filter(j => j.cls === 'B');
  const prefer = (list, want) => [...list.filter(j => norm(j.slot).startsWith(want)), ...list.filter(j => !norm(j.slot).startsWith(want))];
  if (mode === 'peak') return [...prefer(a, 'peak'), ...prefer(b, 'offpeak')];
  if (mode === 'off-peak') return [...prefer(b, 'offpeak'), ...prefer(a, 'peak')];
  return jobs;
}

// ---------- Safety ----------
const RISK_CODES = [4, 17, 32, 613];
const RISK_WORDS = [/action blocked/i, /restricted/i, /suspicious/i, /checkpoint/i, /spam/i, /community standards/i,
  /try again later/i, /unusual/i, /captcha/i, /rate limit/i];

class MetaError extends Error {
  constructor(platform, step, status, body) {
    const err = body?.error || {};
    super(`${platform} ${step} failed: HTTP ${status} ${JSON.stringify(err.code !== undefined ? err : body)}`);
    this.platform = platform; this.step = step; this.code = err.code; this.subcode = err.error_subcode;
    this.raw = JSON.stringify(body);
  }
}

let consecutiveFailures = 0;
let lastAction = 'startup';
let remaining = [];

function readJson(file, fallback) { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback; }

function alertBlock(info) {
  return [
    '🚨 URGENT — META SAFETY STOP',
    `- **触发时间（MYT）**：${info.triggeredAt}`,
    `- **涉及平台与账号**：${info.platform} @parttimeklselangor`,
    `- **触发原因与原话/报错码**：${info.reason}`,
    `- **暂停前最后一个动作**：${info.lastAction}`,
    `- **已冻结的任务清单**：${info.frozenJobs.length ? info.frozenJobs.join(', ') : '(none)'}`,
    '- **建议人工处理步骤**：暂停所有发布 24–72 小时；在 Meta Business Suite / Account Status 检查 @parttimeklselangor 是否有警告或限制；人工核查 token 与登录环境。只有 Jonathan 或 Salimah 回复「确认安全，恢复执行」后，才把 safety_stop.json 改回 "stopped": false。',
  ].join('\n');
}

function tripSafetyStop(platform, reason) {
  const info = {
    stopped: true, triggeredAt: mytStamp(), platform, reason, lastAction,
    frozenJobs: remaining.map(j => `${j.id} (${j.title})`),
    reset: 'Set "stopped": false only after Jonathan/Salimah reply 确认安全，恢复执行',
  };
  writeFileSync(STOP_FILE, JSON.stringify(info, null, 2));
  console.error('\n' + alertBlock(info) + '\n');
  if (!DRY) commitFiles([STOP_FILE, STATE_FILE], 'META SAFETY STOP');
}

function checkRisk(e) {
  if (!(e instanceof MetaError)) return null;
  if (RISK_CODES.includes(Number(e.code))) return `Meta error code ${e.code}${e.subcode ? '/' + e.subcode : ''}: ${e.raw}`;
  const w = RISK_WORDS.find(re => re.test(e.raw));
  if (w) return `Meta warning text matched "${e.raw.match(w)[0]}": ${e.raw}`;
  return null;
}

function commitFiles(files, msg) {
  const list = files.filter(f => existsSync(f)).map(f => `"${f}"`).join(' ');
  if (!list) return;
  try {
    execSync(`git add ${list}`, { stdio: 'inherit' });
    try { execSync('git diff --cached --quiet'); return; } catch {}
    execSync(`${GIT} commit -m "${msg}" && git pull --rebase --autostash && git push`, { stdio: 'inherit' });
  } catch (e) { console.error('git commit/push failed:', e.message); }
}

// ---------- Meta APIs ----------
async function call(platform, step, method, url, params, token) {
  const qs = new URLSearchParams({ ...params, access_token: token });
  const r = await fetch(method === 'GET' ? `${url}?${qs}` : url, {
    method, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: method === 'GET' ? undefined : qs,
  });
  let j = {};
  try { j = await r.json(); } catch { j = { error: { message: 'non-JSON response' } }; }
  if (!r.ok || j.error) throw new MetaError(platform, step, r.status, j);
  return j;
}

async function publishStory(imageUrl) {
  const base = `${/^127\.0\.0\.1|^localhost/.test(IG_HOST) ? 'http' : 'https'}://${IG_HOST}/v21.0`; // http only for local mock tests
  const c = await call('IG', 'create story container', 'POST', `${base}/${IG_USER_ID}/media`, { image_url: imageUrl, media_type: 'STORIES' }, IG_TOKEN);
  for (let i = 0; i < 20; i++) {
    const s = await call('IG', 'container status', 'GET', `${base}/${c.id}`, { fields: 'status_code' }, IG_TOKEN);
    if (s.status_code === 'FINISHED') break;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new MetaError('IG', 'container status', 200, { error: { message: 'Media status ' + s.status_code } });
    await sleep(3000);
  }
  return call('IG', 'media_publish', 'POST', `${base}/${IG_USER_ID}/media_publish`, { creation_id: c.id }, IG_TOKEN);
}

async function threadsCreate(params) {
  const base = process.env.THREADS_API_BASE || 'https://graph.threads.net/v1.0'; // override only for local mock tests
  const c = await call('Threads', 'create container', 'POST', `${base}/${THREADS_USER_ID}/threads`, params, THREADS_TOKEN);
  await sleep(5000); // let Threads finish processing the container
  return call('Threads', 'threads_publish', 'POST', `${base}/${THREADS_USER_ID}/threads_publish`, { creation_id: c.id }, THREADS_TOKEN);
}

function threadsText(j) {
  const lines = [`🔥 ASTAR DIRECT${j.area ? ' · ' + j.area.toUpperCase() : ''}`, '', j.title, ''];
  if (j.pay) lines.push(`💰 Pay: ${j.pay}`);
  if (j.venue) lines.push(`📍 Venue: ${j.venue}`);
  if (j.date) lines.push(`📅 Date: ${j.date}`);
  if (j.hours) lines.push(`⏰ Time: ${j.hours}`);
  if (j.requirements) lines.push(`✅ Requirements: ${j.requirements}`);
  lines.push(`💳 Payment: ${j.paymentTerm || '30–35 days after job completion'}`);
  const contact = [j.contactName, j.contactWa].filter(Boolean).join(' · ');
  if (contact) lines.push('', `📲 Apply via WhatsApp: ${contact}`);
  return lines.join('\n').replace(/#/g, '');
}
function threadsReplyText(link) {
  return `Interested in more ASTAR Direct part-time jobs? Check our upcoming jobs here: ${link}`;
}

async function waitUrl(url) {
  for (let i = 0; i < 20; i++) {
    const r = await fetch(url, { method: 'GET' });
    if (r.ok) return;
    await sleep(3000);
  }
  throw new Error('Image URL not reachable: ' + url);
}

// ---------- Render ----------
async function renderCard(page, job, theme, file) {
  await page.goto(pathToFileURL(path.resolve('templates', theme + '.html')).href, { waitUntil: 'load' });
  const fit = await page.evaluate(j => window.renderJob(j), job);
  await page.evaluate(() => document.fonts.ready);
  await page.locator('#s').screenshot({ path: file });
  return fit;
}

// ---------- Main ----------
const stop = readJson(STOP_FILE, { stopped: false });
if (stop.stopped) {
  console.error('\n' + alertBlock({ ...stop, frozenJobs: stop.frozenJobs || [] }) + '\n');
  console.error('safety_stop.json is active — nothing posted. Waiting for 确认安全，恢复执行.');
  process.exit(0);
}

const state = readJson(STATE_FILE, { lastThemeIndex: -1, posted: {} });
state.posted ||= {};
const today = process.env.TODAY_OVERRIDE || mytDate();
const mode = detectSlotMode();

const all = await loadQueue();
const skipped = [];
const eligible = all.filter(j => {
  const why = [];
  if (j.status.toLowerCase() !== 'ready') why.push(`status="${j.status}"`);
  if (/^SAMPLE/i.test(j.id)) why.push('sample Job ID');
  if (!j.id) why.push('missing Job ID');
  if (!['A', 'B'].includes(j.cls)) why.push(`unknown class "${j.cls}"`);
  const d = normalizeDate(j.postDate);
  const age = d ? dayDiff(today, d) : NaN;
  if (!d || !(age >= 0 && age <= MAX_AGE_DAYS)) why.push(`post date "${j.postDate}" outside today..-${MAX_AGE_DAYS}d`);
  if (no(j.ig) && !(j.cls === 'A' && yes(j.threads))) why.push('nothing to publish');
  const blText = [j.title, j.pay, j.venue, j.requirements].join(' ');
  const bl = BLACKLIST.find(re => re.test(blText));
  if (bl) why.push(`NEEDS_REVIEW: blacklist phrase "${blText.match(bl)[0]}"`);
  if (why.length) { skipped.push(`row ${j.row} ${j.id || '(no id)'}: ${why.join('; ')}`); return false; }
  return true;
});
console.log(`${today} MYT | slot mode: ${mode} | queue rows: ${all.length} | eligible: ${eligible.length}${DRY ? ' | DRY RUN' : ''}`);
for (const s of skipped) console.log('  skip', s);

const ordered = orderForSlot(eligible, mode);
const batch = [];
for (const j of ordered) {
  const st = state.posted[j.id] || {};
  const wantIg = !no(j.ig) && !st.ig;
  const wantThreads = j.cls === 'A' && yes(j.threads) && !st.threads;
  if (j.cls === 'B' && yes(j.threads)) console.log(`  note ${j.id}: Class B is IG Story only — Threads request ignored`);
  if (!wantIg && !wantThreads) { console.log(`  skip ${j.id}: already posted`); continue; }
  batch.push({ ...j, wantIg, wantThreads });
  if (batch.length >= MAX_PER_RUN) break;
}
const notSelected = ordered.filter(j => !batch.some(b => b.id === j.id) && !(state.posted[j.id]?.ig));
console.log(`Selected ${batch.length} job(s) (MAX_PER_RUN=${MAX_PER_RUN}): ${batch.map(j => j.id + '/' + j.cls).join(', ') || '-'}`);
if (!batch.length) process.exit(0);

if (!DRY && batch.some(j => j.wantIg) && (!IG_USER_ID || !IG_TOKEN)) {
  console.error('IG_USER_ID / IG_ACCESS_TOKEN not set — aborting before any post.');
  process.exit(1);
}
const threadsReady = !!(THREADS_USER_ID && THREADS_TOKEN);

mkdirSync(OUT_DIR, { recursive: true });
const launchOpts = {};
if (process.env.BROWSER_CHANNEL) launchOpts.channel = process.env.BROWSER_CHANNEL;
else if (!process.env.CI && existsSync('/usr/bin/google-chrome')) launchOpts.executablePath = '/usr/bin/google-chrome';
const browser = await chromium.launch(launchOpts);
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });

let publishedAny = false;
let exitCode = 0;
const dryReport = [];
const heldJobs = [];

async function handleFailure(e, job, platform) {
  const risk = checkRisk(e);
  consecutiveFailures++;
  console.error(`FAILED ${platform} ${job.id}: ${e.message}`);
  if (risk || consecutiveFailures >= 2) {
    await browser.close();
    tripSafetyStop(platform, risk || `${consecutiveFailures} consecutive publish failures — last: ${e.message}`);
    process.exit(2);
  }
}

for (let i = 0; i < batch.length; i++) {
  const job = batch[i];
  remaining = [...batch.slice(i), ...notSelected];
  let theme;
  const forced = norm(job.theme);
  if (THEMES.includes(forced)) theme = forced;
  else { state.lastThemeIndex = (Number(state.lastThemeIndex ?? -1) + 1) % THEMES.length; theme = THEMES[state.lastThemeIndex]; }

  const safeId = job.id.replace(/[^A-Za-z0-9_-]/g, '_');
  const file = `${OUT_DIR}/${normalizeDate(job.postDate) || today}-${safeId}.png`;
  const fit = await renderCard(page, job, theme, file);
  if (!fit.ok) {
    console.error(`  HOLD ${job.id}: card content does not fit safely (${fit.issues.join(', ')}) — not posted, please shorten the text in the sheet`);
    heldJobs.push(job.id);
    continue;
  }
  console.log(`rendered ${file} | theme=${theme} | class=${job.cls} | fit scale=${fit.scale} ok=${fit.ok} fonts=${fit.fonts.join(',')}${fit.issues.length ? ' issues=' + fit.issues.join(',') : ''}`);

  const threadsAllowed = job.cls === 'A' && job.wantThreads;
  const tText = threadsAllowed ? threadsText(job) : null;
  const tReply = threadsAllowed && job.threadsLink ? threadsReplyText(job.threadsLink) : null;

  if (DRY) {
    dryReport.push({ job: job.id, cls: job.cls, theme, file, fit });
    console.log(`  [DRY] IG Story: ${job.wantIg ? 'POST /' + (IG_USER_ID || '{IG_USER_ID}') + '/media media_type=STORIES image_url=https://raw.githubusercontent.com/' + (REPO || '{repo}') + '/' + BRANCH + '/stories/' + path.basename(file) + ' -> media_publish' : 'skip'}`);
    if (job.cls !== 'A') console.log(`  [DRY] Threads: BLOCKED — Class B is IG Story only (sheet says Publish Threads?=${job.threads || 'blank'})`);
    else if (!job.wantThreads) console.log(`  [DRY] Threads: skip (Publish Threads?=${job.threads || 'blank'} or already posted)`);
    else {
      console.log(`  [DRY] Threads: POST /{THREADS_USER_ID}/threads media_type=TEXT -> threads_publish${threadsReady ? '' : ' (Threads secrets not set yet — would be skipped gracefully)'}`);
      console.log('  ----- Threads body -----\n' + tText.split('\n').map(l => '  | ' + l).join('\n') + '\n  ------------------------');
      if (tReply) console.log(`  [DRY] Threads self-reply (after 5s, reply_to_id=<postId>): ${tReply}`);
    }
    continue;
  }

  if (i > 0 && publishedAny) {
    const gap = Math.round(GAP_MIN + Math.random() * Math.max(0, GAP_MAX - GAP_MIN));
    console.log(`spacing ${Math.round(gap / 1000)}s before next job`);
    await sleep(gap);
  }

  state.posted[job.id] ||= {};
  if (job.wantIg) {
    try {
      lastAction = `publish IG Story for ${job.id}`;
      execSync(`git add "${file}" && (${GIT} commit -m "story ${safeId}" || true) && git pull --rebase --autostash && git push`, { stdio: 'inherit' });
      const url = `${process.env.IMAGE_BASE_URL || `https://raw.githubusercontent.com/${REPO}/${BRANCH}`}/stories/${path.basename(file)}`;
      await waitUrl(url);
      const res = await publishStory(url);
      state.posted[job.id].ig = { at: mytStamp(), media: res.id, theme };
      consecutiveFailures = 0; publishedAny = true;
      console.log('posted IG Story', job.id, res.id);
    } catch (e) {
      state.posted[job.id].igError = e.message;
      writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
      if (e instanceof MetaError) await handleFailure(e, job, 'IG');
      else { console.error('FAILED IG', job.id, e.message); consecutiveFailures++; if (consecutiveFailures >= 2) { await browser.close(); tripSafetyStop('IG', `${consecutiveFailures} consecutive failures — last: ${e.message}`); process.exit(2); } }
      exitCode = 1;
      writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
      continue; // never post Threads for a job whose Story failed
    }
  }

  if (threadsAllowed) {
    if (!threadsReady) console.log(`Threads secrets not set — skipping Threads for ${job.id} (IG unaffected)`);
    else {
      try {
        lastAction = `publish Threads post for ${job.id}`;
        const res = await threadsCreate({ media_type: 'TEXT', text: tText });
        state.posted[job.id].threads = { at: mytStamp(), id: res.id };
        consecutiveFailures = 0; publishedAny = true;
        console.log('posted Threads', job.id, res.id);
        if (tReply) {
          await sleep(5000);
          lastAction = `publish Threads self-reply for ${job.id}`;
          const rep = await threadsCreate({ media_type: 'TEXT', text: tReply, reply_to_id: res.id });
          state.posted[job.id].threads.reply = rep.id;
          console.log('posted Threads reply', job.id, rep.id);
        }
      } catch (e) {
        state.posted[job.id].threadsError = e.message;
        writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
        await handleFailure(e, job, 'Threads');
        exitCode = 1;
      }
    }
  }
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}
await browser.close();

if (DRY) {
  writeFileSync(path.join(OUT_DIR, 'dry-run-report.json'), JSON.stringify({ today, mode, selected: dryReport }, null, 2));
  console.log('DRY RUN complete — no git, no Meta API calls, state.json untouched.');
} else {
  commitFiles([STATE_FILE, STOP_FILE], 'update posting state');
}
if (heldJobs.length) console.error('Held (not posted): ' + heldJobs.join(', '));
process.exit(exitCode || (heldJobs.length ? 1 : 0));
