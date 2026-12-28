// Every box for an amount, a price or a leverage takes digits and one decimal point: no minus, no "1e5", no letters.
const forNumbers = (el) =>
  el instanceof window.HTMLInputElement &&
  (el.type === 'number' || el.inputMode === 'decimal' || el.inputMode === 'numeric');
// "$1,234.50" and "-60" as plain figures.
export function plainNumber(text) {
  const kept = text.replace(/[^\d.,]/g, '');
  const point =
    kept.includes('.') || /^\d{1,3}(,\d{3})+$/.test(kept) ? kept.replace(/,/g, '') : kept.replace(',', '.');
  const [whole, ...rest] = point.split('.');
  return rest.length ? whole + '.' + rest.join('').replace(/,/g, '') : whole;
}
document.addEventListener(
  'beforeinput',
  (e) => {
    if (!forNumbers(e.target) || !e.data || /^[\d.,]$/.test(e.data)) return;
    const clean = plainNumber(e.data);
    if (clean === e.data) return;
    e.preventDefault();
    if (clean) document.execCommand('insertText', false, clean);
  },
  true,
);
// Some phone keyboards write first and tell later.
const write = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
document.addEventListener(
  'input',
  (e) => {
    if (forNumbers(e.target) && /[-+e]/i.test(e.target.value)) write.call(e.target, plainNumber(e.target.value));
  },
  true,
);
// A figure in a small box or inside a sentence. A click anywhere on it puts a blinking cursor behind the number, so it is
// clear that it can be changed. Selecting the number instead would hide the cursor.
const figure = (e) => e.target.closest?.('.typed, .typed-in')?.querySelector('input');
let fresh = null;
document.addEventListener('pointerdown', (e) => {
  const box = figure(e);
  fresh = box && box !== document.activeElement ? box : null;
});
document.addEventListener('click', (e) => {
  const box = figure(e);
  if (!box || box !== fresh) return;
  fresh = null;
  box.focus();
  if (box.selectionStart === box.selectionEnd) box.setSelectionRange(box.value.length, box.value.length);
});
