import { useLayoutEffect, useRef, useState } from 'react';
import Coin from './Coin.jsx';
import { Figure } from './motion.jsx';

// Shared pieces of the calm layout: big amounts, one route line, a comparison that folds open, one button.
export const grouped = (value) => {
  const [whole, fraction] = String(value ?? '').split('.');
  if (!/^\d+$/.test(whole)) return String(value ?? '');
  return BigInt(whole).toLocaleString('en-US') + (fraction == null ? '' : '.' + fraction);
};
export const amountText = (n, digits = 4) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: digits }) : '—';

export function Modes({ label, items }) {
  return (
    <nav className="modes" aria-label={label}>
      {items.map(([href, text, on]) => (
        <a key={href} href={href} aria-current={on ? 'page' : undefined}>
          {text}
        </a>
      ))}
    </nav>
  );
}

// A real number input, so the trading modules can read it by id. The grouped figure sits on top until it is edited.
export function Amount({ id, label, initial = '', result = false, onInput, unit }) {
  const ref = useRef(null);
  const [text, setText] = useState(String(initial));
  // Other modules can write to the input. Follow it on every render.
  useLayoutEffect(() => {
    if (ref.current.value !== text) setText(ref.current.value);
  });
  return (
    <div className={'figure' + (result ? ' result' : '') + (text.length > 7 ? ' long' : '')}>
      <span className="figure-in">
        <input
          ref={ref}
          id={id}
          type="number"
          min="0"
          step="any"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          defaultValue={initial}
          aria-label={label}
          onInput={(e) => {
            setText(e.target.value);
            onInput?.(e);
          }}
        />
        <span aria-hidden="true">{text ? grouped(text) : '0'}</span>
      </span>
      {unit}
    </div>
  );
}
export function setAmount(id, value) {
  const input = document.getElementById(id);
  input.value = String(value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
export function Result({ children, bad, unit }) {
  const length = typeof children === 'string' ? children.length : 0;
  return (
    <div className={'figure result' + (bad ? ' bad' : '') + (length > 8 ? ' long' : '')}>
      {typeof children === 'string' ? <Figure>{children}</Figure> : <strong>{children}</strong>}
      {unit}
    </div>
  );
}
export function Unit({ value, options, onChange, label }) {
  if (!options || options.length < 2) return <span className="unit-text">{value}</span>;
  return (
    <select
      className="unit"
      aria-label={label || 'Token'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </select>
  );
}
export function Examples({ id, values }) {
  return values.map((v) => (
    <button type="button" className="text" key={v} onClick={() => setAmount(id, v)}>
      {v.toLocaleString('en-US')}
    </button>
  ));
}
export function Slider({ id, label, value, min, max, step, left, right, onChange }) {
  return (
    <div className="dial">
      <input
        type="range"
        id={id}
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={Math.min(Math.max(value, min), max)}
        onChange={(e) => onChange(+e.target.value)}
      />
      <div>
        <span>{left}</span>
        <span>{right}</span>
      </div>
    </div>
  );
}
export function Head({ columns }) {
  return (
    <div className="line head" aria-hidden="true">
      {columns.map((c) => (
        <span key={c}>{c}</span>
      ))}
    </div>
  );
}
// cells: name, two middle columns that fold under the name on phones, then two figures. icon: the asset the row is about.
export function Line({ rowKey, icon, logo, name, detail, cells, phone, onClick, note, className = '', ...rest }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag type={onClick ? 'button' : undefined} className={'line ' + className} onClick={onClick} {...rest}>
      <span className={icon ? 'with-icon' : undefined}>
        {icon && <Coin symbol={icon} src={logo} key={icon} />}
        <span>
          <b>{name}</b>
          <small className="only-phone">{phone || [cells[0], cells[1]].filter(Boolean).join(', ')}</small>
          {detail && <small>{detail}</small>}
          {note}
        </span>
      </span>
      {cells.map((c, i) => (
        <span key={i}>{c}</span>
      ))}
    </Tag>
  );
}
export function Fold({ open, id, children }) {
  return (
    <div className={'fold' + (open ? ' open' : '')} id={id} inert={!open}>
      <div>{children}</div>
    </div>
  );
}
export function Section({ title, action, children, ...rest }) {
  return (
    <section className="part" {...rest}>
      <div className="part-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
export function Go({ id, busy, disabled, onClick, children }) {
  return (
    <button type="button" className="go" id={id} disabled={disabled || busy} onClick={onClick} aria-live="polite">
      {busy ? 'Confirm in your wallet' : children}
      {busy && <i aria-hidden="true" />}
    </button>
  );
}
// Label and value pairs in two columns.
export function Facts({ items }) {
  return (
    <dl className="pairs">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
