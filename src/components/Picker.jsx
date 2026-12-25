import { useEffect, useId, useRef, useState } from 'react';
import Coin from './Coin.jsx';

// The one way to choose an asset anywhere in the app: logo and name on the button, a floating list of rows.
// Each option: { value, name?, detail?, figure?, small?, group? }. Options arrive in the order they should show.
export default function Picker({ id, label, value, options, onChange, text }) {
  const own = useId().replace(/\W/g, ''),
    menuId = 'pick' + own;
  const button = useRef(null),
    menu = useRef(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e) => !menu.current?.contains(e.target) && menu.current?.hidePopover();
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  function place(e) {
    if (e.newState !== 'open') return;
    const box = button.current.getBoundingClientRect(),
      width = Math.min(360, innerWidth - 24),
      below = innerHeight - box.bottom,
      above = below < 300 && box.top > below;
    // Hang from the side that has room.
    const left = box.left + width > innerWidth - 12 ? box.right - width : box.left - 14;
    Object.assign(menu.current.style, {
      width: width + 'px',
      left: Math.max(12, Math.min(left, innerWidth - width - 12)) + 'px',
      top: above ? 'auto' : box.bottom + 8 + 'px',
      bottom: above ? innerHeight - box.top + 8 + 'px' : 'auto',
      maxHeight: Math.min(420, (above ? box.top : below) - 24) + 'px',
    });
  }
  // React 19 has no beforetoggle type for every browser, so it is bound directly.
  useEffect(() => {
    const el = menu.current;
    const toggled = (e) => {
      setOpen(e.newState === 'open');
      if (e.newState === 'open')
        (el.querySelector('[aria-selected=true]') || el.querySelector('[role=option]'))?.focus();
    };
    el.addEventListener('beforetoggle', place);
    el.addEventListener('toggle', toggled);
    return () => {
      el.removeEventListener('beforetoggle', place);
      el.removeEventListener('toggle', toggled);
    };
  }, []);
  const move = (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const all = [...menu.current.querySelectorAll('[role=option]')],
      at = all.indexOf(document.activeElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    all[Math.max(0, Math.min(all.length - 1, next))]?.focus();
  };
  const groups = [];
  for (const o of options) {
    if (!groups.length || groups.at(-1).title !== o.group) groups.push({ title: o.group, rows: [] });
    groups.at(-1).rows.push(o);
  }
  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        className={'picker' + (text ? ' plain' : '')}
        aria-label={text ? label : label + ', ' + value}
        aria-haspopup="listbox"
        aria-expanded={open}
        popoverTarget={menuId}
      >
        {!text && <Coin symbol={value} key={value} />}
        <span>{text || options.find((o) => o.value === value)?.name || value}</span>
        <svg viewBox="0 0 12 8" aria-hidden="true">
          <path d="M1 1.5l5 5 5-5" />
        </svg>
      </button>
      <div ref={menu} id={menuId} popover="auto" className="picker-menu" onKeyDown={move}>
        {groups.map((g, i) => (
          <div role="listbox" aria-label={g.title || label} key={i}>
            {g.title && <p>{g.title}</p>}
            {g.rows.map((o) => (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={o.value === value}
                onClick={() => {
                  menu.current.hidePopover();
                  if (o.value !== value) onChange(o.value);
                }}
              >
                <Coin symbol={o.value} />
                <span>
                  <b>{o.name || o.value}</b>
                  {o.detail && <small>{o.detail}</small>}
                </span>
                <span>
                  {o.figure}
                  {o.small && <small>{o.small}</small>}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
