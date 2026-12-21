import { balanceUsd, quantity } from './format.js';
import { walletBalances, holding, networkBalance } from './balances.js';
import { terminalState } from './state.js';
import { Portfolio } from './portfolio.js';
import { networkLogo, isNative, img, trustedLogo } from './swap.js';
import { esc } from './app.js';

export function networkChoice(c) {
  return { value: c.id, network: c.id, label: c.name };
}
export function tokenChoice(t, value, verified) {
  return {
    token: t,
    value,
    label: t.symbol,
    logo: t.logoURI,
    address: t.address,
    detail: isNative(t)
      ? 'Native'
      : t.address.slice(0, 6) + '…' + t.address.slice(-4) + (verified ? '' : ' · unverified'),
  };
}

function decorate(c, balances) {
  if (c.network) {
    const logo = networkLogo(c.network);
    const funds = networkBalance([...(balances?.get(+c.network)?.values() || [])]);
    return { ...c, logo, ...funds, detail: [c.detail, funds.detail].filter(Boolean).join(' · ') };
  }
  if (!c.token) return c;
  const row = holding(balances, c.token);
  if (!trustedLogo(c.logo)) c = { ...c, logo: Portfolio.icon({ ...c.token, symbol: c.label }) };
  return row ? { ...c, rank: row.usd ?? 0, hint: quantity(row.exact), usd: balanceUsd(row.usd) } : c;
}

// Keep the dropdown inside its owning dialog. The popover handles Escape and outside clicks.
export function setPicker(button, choices, value, balances) {
  const networks = choices.some((c) => c.network);
  const tokens = choices.some((c) => c.token);
  let rows = choices;
  function select(value) {
    const item = choices.find((c) => String(c.value) === String(value)) || choices[0];
    button.value = item.value;
    const { logo } = decorate(item);
    const name = [item.label, !item.network && item.detail].filter(Boolean).join(' · ');
    button.innerHTML =
      (item.token || item.network ? img(logo, '', item.label) : '') +
      '<span>' +
      esc(name) +
      '</span>' +
      (item.rate ? '<small>' + esc(item.rate) + '</small>' : '');
  }
  select(value);
  let menu = button.popoverTargetElement;
  if (!menu) {
    menu = document.createElement('div');
    menu.id = button.id + 'Menu';
    menu.popover = 'auto';
    menu.className = 'choice-menu';
    menu.innerHTML = '<input type="search" autocomplete="off" autofocus><div></div>';
    button.after(menu);
    button.popoverTargetElement = menu;
  }
  const search = menu.firstElementChild,
    list = menu.lastElementChild;
  search.placeholder = networks ? 'Search networks' : tokens ? 'Search token or address' : 'Search';
  search.setAttribute('aria-label', search.placeholder);
  function show() {
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.value;
    const q = search.value.trim().toLowerCase();
    const selected = rows.find((c) => String(c.value) === button.value);
    const matches = q
      ? rows.filter((c) => [c.label, c.address, c.detail].join(' ').toLowerCase().includes(q))
      : rows;
    list.innerHTML = matches.length ? '' : '<small>No matches</small>';
    function append() {
      const start = list.childElementCount;
      list.insertAdjacentHTML(
        'beforeend',
        matches
          .slice(start, start + 100)
          .map(
            (c) => `<button type="button" class="sw-it${c === selected ? ' on' : ''}"
        data-value="${esc(c.value)}" aria-pressed="${c === selected}">
        ${c.logo || c.token || c.network ? img(c.logo, '', c.label) : ''}<span><b>${esc(c.label)}</b>${c.detail ? '<small>' + esc(c.detail) + '</small>' : ''}</span>
        ${c.hint || c.rate ? '<span class="num">' + esc(c.hint || c.rate) + (c.usd || (c.hint && c.rate) ? '<small>' + esc(c.usd || c.rate) + '</small>' : '') + '</span>' : ''}<i aria-hidden="true">${c === selected ? '✓' : ''}</i></button>`,
          )
          .join(''),
      );
    }
    append();
    list.scrollTop = 0;
    if (focused !== false)
      (Array.from(list.children).find((b) => b.dataset.value === focused) || search).focus({
        preventScroll: true,
      });
    list.onscroll = () => {
      if (list.childElementCount < matches.length && list.scrollHeight - list.scrollTop < list.clientHeight + 160)
        append();
    };
  }
  function update(data) {
    rows = choices
      .map((c) => decorate(c, data))
      .sort((a, b) => (b.rank != null) - (a.rank != null) || (b.rank ?? 0) - (a.rank ?? 0));
    show();
  }
  function populate() {
    update(balances);
    if (balances || !terminalState.account || !(networks || tokens)) return;
    const revision = terminalState.walletRevision;
    // A cached read can finish during beforetoggle, before :popover-open matches.
    walletBalances().then((data) => {
      if (revision === terminalState.walletRevision && menu.onbeforetoggle === open) update(data);
    });
  }
  function open(e) {
    if (e.newState !== 'open') return;
    const box = button.getBoundingClientRect(),
      below = innerHeight - box.bottom;
    const above = below < 310 && box.top > below;
    const width = Math.min(innerWidth - 24, Math.max(box.width, 352));
    Object.assign(menu.style, {
      width: width + 'px',
      left: Math.max(12, Math.min(box.left, innerWidth - width - 12)) + 'px',
      top: above ? 'auto' : box.bottom + 6 + 'px',
      bottom: above ? innerHeight - box.top + 6 + 'px' : 'auto',
      maxHeight: Math.min(370, (above ? box.top : below) - 18) + 'px',
    });
    search.value = '';
    populate();
  }
  menu.onbeforetoggle = open;
  if (menu.matches(':popover-open')) populate();
  search.oninput = show;
  menu.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target === search) return list.querySelector('button')?.click();
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if (e.key === 'ArrowDown')
      (e.target === search ? list.querySelector('button') : e.target.nextElementSibling)?.focus();
    else (e.target.previousElementSibling || search).focus();
  };
  list.onclick = (e) => {
    const option = e.target.closest('button');
    if (!option || button.disabled) return;
    menu.hidePopover();
    button.focus();
    if (button.value === option.dataset.value) return;
    select(option.dataset.value);
    button.dispatchEvent(new Event('change'));
  };
}
