import { COUNTRIES } from './countries.js';
import { key, unseal } from './seal.js';

const $ = id => document.getElementById(id);
const make = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const day = iso => new Date(`${iso}T12:00:00`);
const long = iso => day(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const slashes = iso => iso.split('-').reverse().join('/');
const country = code => COUNTRIES[code] ?? code;
const SEX = { F: 'Female', M: 'Male', X: 'X or not stated' };

// label, what is shown, what is copied
const rows = p => [
  ['Surname', p.surname],
  ['Given names', p.given],
  ['Passport no.', p.number],
  ['Nationality', country(p.nationality)],
  ['Date of birth', long(p.birthDate), slashes(p.birthDate)],
  ['Sex', SEX[p.sex]],
  ['Expiry date', long(p.expiryDate), slashes(p.expiryDate)],
  ['Issued by', country(p.issuer)],
].filter(r => r[1]);

async function copy(text, button, label = button) {
  try { await navigator.clipboard.writeText(text); } catch { return prompt('Copy this:', text); }
  const before = label.textContent;
  label.textContent = 'Copied';
  setTimeout(() => { label.textContent = before; }, 1200);
}

function card(p) {
  const article = make('article', {}, make('h2', { textContent: `${p.given} ${p.surname}`.trim() }));
  const months = (day(p.expiryDate) - Date.now()) / 2.63e9;
  if (months < 6) article.append(make('p', { className: 'warn', textContent: months < 0 ? 'This passport has expired' : `Expires in ${Math.max(1, Math.round(months))} month${Math.round(months) > 1 ? 's' : ''}. Check the entry rules.` }));
  for (const [label, shown, copied = shown] of rows(p)) {
    const tag = make('em', { textContent: 'Copy' });
    const row = make('button', { className: 'row' }, make('span', { textContent: label }), make('b', { textContent: shown, className: label === 'Passport no.' ? 'ocr' : '' }), tag);
    row.onclick = () => copy(copied, row, tag);
    article.append(row);
  }
  const all = make('button', { className: 'main', textContent: 'Copy all' });
  all.onclick = () => copy(rows(p).map(([label, shown, copied = shown]) => `${label}: ${copied}`).join('\n'), all);
  article.append(all);
  return article;
}

let friendLink = '', count = -1, misses = 0, off = false, timer;
async function refresh() {
  clearTimeout(timer);
  try {
    const reply = await fetch(`${location.pathname}/entries`);
    if (!reply.ok) throw new Error(reply.status);
    const { entries, friend, offAt } = await reply.json();
    misses = 0;
    friendLink = `${location.origin}${friend}${location.hash}`;
    $('until').textContent = `If you forget, it deletes everything by itself on ${new Date(offAt).toLocaleString('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit' })}.`;
    if (entries.length !== count) {
      count = entries.length;
      const people = new Map(); // sending the same passport twice replaces the first
      for (const e of entries) { const p = await unseal(e.sealed).catch(() => null); if (p) { people.delete(p.number); people.set(p.number, p); } }
      $('list').replaceChildren(...[...people.values()].map(card));
      if (people.size) {
        $('title').textContent = people.size === 1 ? '1 passport' : `${people.size} passports`;
        $('hint').textContent = 'Tap a line to copy it. Dates copy as day/month/year.';
      }
    }
  } catch {
    if (off) return;
    if (++misses === 3) $('hint').textContent = 'Can’t reach the app. Check it’s still running and that you’re online.';
  }
  clearTimeout(timer);
  if (!off) timer = setTimeout(refresh, document.hidden ? 15000 : 3000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !off) refresh(); });

$('share').onclick = async () => {
  const text = 'I need your passport details. Open this on your phone with your passport to hand, and the camera reads them:';
  if (navigator.share) { try { return await navigator.share({ text, url: friendLink }); } catch (e) { if (e.name === 'AbortError') return; } }
  copy(`${text}\n${friendLink}`, $('share'));
};

$('off').onclick = async () => {
  const button = $('off');
  if (!button.classList.contains('sure')) {
    button.classList.add('sure');
    button.textContent = 'Tap again to delete for good';
    return setTimeout(() => { if (!off) { button.classList.remove('sure'); button.textContent = 'Delete everything and switch off'; } }, 4000);
  }
  off = true;
  clearTimeout(timer);
  await fetch(`${location.pathname}/off`, { method: 'POST' }).catch(() => {});
  $('list').replaceChildren();
  $('title').textContent = 'Deleted and switched off';
  $('hint').textContent = 'Nothing was kept, and both links have stopped working.';
  $('share').remove();
  document.querySelector('footer').remove();
};

if (key) refresh();
else { $('title').textContent = 'This link is incomplete'; $('hint').textContent = 'Copy it again from where the app is running, including everything after the #.'; $('share').remove(); document.querySelector('footer').remove(); }
