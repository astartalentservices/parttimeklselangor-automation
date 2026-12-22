// Shared renderer for navy / dark / light IG Story templates (1080x1920, 240px top/bottom safe zones)
const ICONS = {
  venue: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.6"/></svg>',
  date: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  hours: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  req: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.8"/><path d="M4.8 20c.8-3.8 3.7-6 7.2-6s6.4 2.2 7.2 6"/></svg>',
  pay: '<svg viewBox="0 0 24 24"><rect x="3" y="6.5" width="18" height="12" rx="2.5"/><path d="M3 10.5h18"/><circle cx="16.5" cy="14.5" r="1.4"/></svg>',
};
const SAFE_TOP = 240, SAFE_BOTTOM = 1920 - 240;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function titleHtml(t) {
  t = String(t || '').trim();
  const m = t.match(/^(.{3,}?)\s+[—–-]\s+(.+)$/);
  if (m && t.length <= 60) return esc(m[1]) + '<span>' + esc(m[2]) + '</span>';
  return esc(t);
}
function payHtml(p) {
  p = String(p || '').trim();
  const m = p.match(/^(.*?)\s*\/\s*(.+)$/);
  if (m) return esc(m[1]) + '<small>/ ' + esc(m[2].toUpperCase()) + '</small>';
  return esc(p);
}

window.renderJob = async function (job) {
  const isB = String(job.cls).toUpperCase() === 'B';
  document.body.classList.toggle('classB', isB);
  document.body.classList.toggle('classA', !isB);
  document.getElementById('classBadge').textContent = isB ? 'KL/SELANGOR JOB INTEL' : 'ASTAR DIRECT';
  document.getElementById('area').textContent = String(job.area || 'KL').toUpperCase();
  document.getElementById('title').innerHTML = titleHtml(job.title);
  document.getElementById('pay').innerHTML = payHtml(job.pay);

  const rows = [
    ['venue', 'Venue', job.venue],
    ['date', 'Date', job.date],
    ['hours', 'Working Hours', job.hours],
    ['req', 'Requirements', job.requirements],
  ];
  if (!isB) rows.push(['pay', 'Payment Term', job.paymentTerm || '30–35 days after job completion']);
  const isTiles = !!document.querySelector('.tiles');
  document.getElementById('rows').innerHTML = rows.filter(r => String(r[2] || '').trim()).map(r => {
    const wide = isTiles && (r[0] === 'venue' || r[0] === 'req' || r[0] === 'pay') ? ' wide' : '';
    return '<div class="' + (isTiles ? 'tile' : 'row') + wide + '"><div class="ic">' + ICONS[r[0]] + '</div>' +
      '<div class="tx"><div class="l">' + r[1] + '</div><div class="v">' + esc(r[2]) + '</div></div></div>';
  }).join('');

  const tag = document.getElementById('payTag');
  if (tag) tag.textContent = job.tag || '';
  const kicker = document.getElementById('kicker');
  if (kicker) kicker.textContent = job.tag ? 'NOW HIRING · ' + String(job.tag).toUpperCase() : 'NOW HIRING';

  const name = String(job.contactName || '').trim(), wa = String(job.contactWa || '').trim();
  document.getElementById('contact').textContent = [name, wa].filter(Boolean).join(' · ');

  await document.fonts.ready;
  return fitContent();
};

// Auto-fit: shrink text if content overflows the safe area or any text clips horizontally.
function fitContent() {
  const root = document.getElementById('fit');
  const targets = [...root.querySelectorAll('h1, .tx .v, .amt, .apply .v, .disc, .kicker, .side .t')];
  const base = new Map(targets.map(e => [e, parseFloat(getComputedStyle(e).fontSize)]));
  const smalls = [...root.querySelectorAll('.amt small')].map(e => [e, parseFloat(getComputedStyle(e).fontSize)]);
  let scale = 1;
  const problems = () => {
    const issues = [];
    if (root.scrollHeight > root.clientHeight + 1) issues.push('vertical');
    // flex children must not be squeezed below their natural height, and overflow:hidden boxes must not clip their content
    for (const k of root.querySelectorAll('*')) {
      const cs = getComputedStyle(k);
      if (cs.display === 'none' || cs.position === 'absolute') continue;
      if (!/(hidden|clip)/.test(cs.overflowY + ' ' + cs.overflowX)) continue;
      const kr = k.getBoundingClientRect();
      for (const c of k.querySelectorAll('*')) {
        const cr = c.getBoundingClientRect();
        if (!cr.height) continue;
        if (cr.bottom > kr.bottom + 2 || cr.top < kr.top - 2) { issues.push('clipY:' + (k.className || k.tagName)); break; }
        if (cr.right > kr.right + 2 || cr.left < kr.left - 2) { issues.push('clipX:' + (k.className || k.tagName)); break; }
      }
    }
    const rr = root.getBoundingClientRect();
    const kids = [...root.querySelectorAll('*')].filter(e => e.offsetParent !== null || getComputedStyle(e).position === 'absolute');
    for (const k of kids) {
      const r = k.getBoundingClientRect();
      if (r.height && (r.top < SAFE_TOP - 0.5 || r.bottom > SAFE_BOTTOM + 0.5)) { issues.push('safezone'); break; }
    }
    if (rr.top < SAFE_TOP - 0.5 && root.id === 'fit') {}
    for (const e of targets) {
      if (e.scrollWidth > e.clientWidth + 1) { issues.push('horizontal:' + (e.id || e.className)); }
    }
    return issues;
  };
  let issues = problems();
  while (issues.length && scale > 0.6) {
    scale = Math.round((scale - 0.03) * 100) / 100;
    for (const [e, b] of base) e.style.fontSize = (b * scale).toFixed(2) + 'px';
    for (const [e, b] of smalls) e.style.fontSize = (b * scale).toFixed(2) + 'px';
    issues = problems();
  }
  const fonts = ['Montserrat', 'Plus Jakarta Sans', 'Noto Sans SC'].map(f => f + ':' + document.fonts.check('700 40px "' + f + '"'));
  return { scale, ok: issues.length === 0, issues, fonts, rootBox: [Math.round(root.getBoundingClientRect().top), Math.round(root.getBoundingClientRect().bottom)] };
}
