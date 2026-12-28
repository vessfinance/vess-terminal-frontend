import { useLayoutEffect, useRef, useState } from 'react';
import Coin from './Coin.jsx';
import { Figure } from './motion.jsx';
import { wholeSteps } from '../terminal/lev.js';

// Shared pieces of the calm layout: big amounts, one route line, a comparison that folds open, one button.
export const grouped = (value) => {
  const [whole, fraction] = String(value ?? '').split('.');
  if (!/^\d+$/.test(whole)) return String(value ?? '');
  return BigInt(whole).toLocaleString('en-US') + (fraction == null ? '' : '.' + fraction);
};
export const amountText = (n, digits = 4) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: digits }) : '—';

// Stands in for something that is still loading, in the place and size it will have, so nothing jumps when it arrives.
export const Bone = ({ w, kind = '' }) => (
  <i className={('bone ' + kind).trim()} aria-hidden="true" style={w ? { width: w } : undefined} />
);
const WIDTHS = [
  ['6.6em', '4.4em'],
  ['4.8em', '5.6em'],
  ['7.4em', '4em'],
  ['5.4em', '5em'],
  ['6em', '4.6em'],
];
// The rows of a list before it is known what is in them. `label` is for people who cannot see them.
export function Skeleton({ rows = 3, icon, detail, label }) {
  return (
    <div>
      <span className="sr-only" role="status">
        {label}
      </span>
      {WIDTHS.slice(0, rows).map(([name, cell]) => (
        <div className="line" key={name} aria-hidden="true">
          <span className={icon ? 'with-icon' : undefined}>
            {icon && <Bone kind="round" />}
            <span>
              <b>
                <Bone w={name} />
              </b>
              <small className="only-phone">
                <Bone w="8em" />
              </small>
              {detail && (
                <small>
                  <Bone w={cell} />
                </small>
              )}
            </span>
          </span>
          {[cell, '4.6em', '4em', '3.2em'].map((w, i) => (
            <span key={i}>
              <Bone w={w} />
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
export const FootBones = () => (
  <div className="foot" aria-hidden="true">
    <p>
      <Bone w="96%" />
      <br />
      <Bone w="58%" />
    </p>
    <Bone kind="pill" />
  </div>
);

export function Modes({ label, items }) {
  return (
    <nav className="modes" aria-label={label}>
      {items.map(([href, text, on]) => (
        <a key={href} href={href} data-word={text} aria-current={on ? 'page' : undefined}>
          {text}
        </a>
      ))}
    </nav>
  );
}

// A real number input, so the trading modules can read it by id. The grouped figure sits on top until it is edited.
export function Amount({ id, label, initial = '', result = false, onInput, unit, loading }) {
  const ref = useRef(null);
  const [text, setText] = useState(String(initial));
  // Other modules can write to the input. Follow it on every render.
  useLayoutEffect(() => {
    if (ref.current.value !== text) setText(ref.current.value);
  });
  return (
    <div className={'figure' + (result ? ' result' : '') + (text.length > 7 ? ' long' : '')}>
      {loading && (
        <strong>
          <Bone />
        </strong>
      )}
      <span className="figure-in" hidden={loading}>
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
export function Result({ children, bad, unit, loading }) {
  const length = typeof children === 'string' ? children.length : 0;
  if (loading)
    return (
      <div className="figure result">
        <strong>
          <Bone />
        </strong>
        {unit}
      </div>
    );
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
// The figure under a slider, for someone who knows exactly what they want. Out of reach, it goes to the nearest end.
function Typed({ label, value, min, max, onChange }) {
  const [text, setText] = useState(null);
  const send = (n) => n > 0 && onChange(Math.min(Math.max(n, min), max));
  return (
    <span className="typed">
      <input
        inputMode="decimal"
        autoComplete="off"
        aria-label={label + ', typed'}
        value={text ?? (Number.isFinite(value) ? String(+value.toFixed(2)) : '')}
        onChange={(e) => {
          const next = e.target.value.replace(',', '.');
          if (!/^\d{0,4}(\.\d{0,2})?$/.test(next)) return;
          setText(next);
          if (+next >= min && +next <= max) onChange(+next);
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
        onBlur={() => {
          if (text) send(+text);
          setText(null);
        }}
      />
      ×
    </span>
  );
}
// typed: what comes after the figure, when it can be typed as well.
// typed: a leverage. The slider moves by whole numbers and the figure under it takes anything in between.
export function Slider({ id, label, value, min, max, step, left, right, onChange, loading, typed }) {
  const range = typed ? wholeSteps(min, max) : { min, max };
  return (
    <div className="dial">
      <input
        type="range"
        id={id}
        aria-label={label}
        min={range.min}
        max={range.max}
        step={typed ? 1 : step}
        value={Math.min(Math.max(value, range.min), range.max)}
        disabled={loading}
        onChange={(e) => onChange(Math.min(Math.max(+e.target.value, min), max))}
      />
      <div>
        <span>
          {loading ? <Bone w="9em" /> : left}
          {!loading && typed && <Typed {...{ label, min, max, onChange }} value={typed.value ?? value} />}
          {!loading && typed?.after}
        </span>
        <span>{loading ? <Bone w="4.4em" /> : right}</span>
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
