import { Component, createRef, useLayoutEffect, useRef } from 'react';

// Movement shared by every page. Always short, and only to show what changed. Off when the system asks for less motion.
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const EASE = 'cubic-bezier(0.32, 0.1, 0.16, 1)';

// Opens and closes what belongs to a row. What closes is gone at once for everything but the eye: a copy without ids
// folds away in its place, so no second form with the same fields is ever on the page.
export class Reveal extends Component {
  box = createRef();
  componentDidMount() {
    if (this.props.appear) this.slide(0, true);
  }
  getSnapshotBeforeUpdate(before) {
    const box = this.box.current;
    if (before.open === this.props.open) return null;
    const height = box.offsetHeight;
    if (this.props.open || still() || !height) return { height };
    const copy = document.createElement('div');
    copy.className = 'leaving';
    for (const child of box.children) if (child !== this.copy) copy.append(child.cloneNode(true));
    const fields = box.querySelectorAll('input, select');
    copy.querySelectorAll('input, select').forEach((field, i) => (field.value = fields[i].value));
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    copy.querySelectorAll('[role=status], [role=alert]').forEach((el) => el.removeAttribute('role'));
    copy.inert = true;
    copy.setAttribute('aria-hidden', 'true');
    return { height, copy };
  }
  componentDidUpdate(before, state, was) {
    if (!was) return;
    this.clear();
    if (this.props.open) return this.slide(was.height, true);
    if (!was.copy) return;
    this.copy = was.copy;
    this.box.current.append(was.copy);
    this.slide(was.height, false);
  }
  componentWillUnmount() {
    this.clear();
  }
  clear() {
    this.run?.cancel();
    this.run = null;
    this.copy?.remove();
    this.copy = null;
  }
  slide(from, opening) {
    const box = this.box.current,
      to = opening ? box.offsetHeight : 0;
    if (still() || !box.animate || from === to) return;
    const run = (this.run = box.animate(
      [
        { height: from + 'px', opacity: opening ? 0 : 1, overflow: 'clip' },
        { height: to + 'px', opacity: opening ? 1 : 0, overflow: 'clip' },
      ],
      { duration: opening ? 400 : 300, easing: EASE },
    ));
    run.onfinish = () => this.run === run && this.clear();
  }
  render() {
    return (
      <div className="reveal" ref={this.box}>
        {this.props.open && this.props.children}
      </div>
    );
  }
}

// Rows that changed places glide to the new one. Rows that were not there fade in.
export function useGlide(ref, keys) {
  const last = useRef(null);
  useLayoutEffect(() => {
    const rows = [...ref.current.querySelectorAll('[data-row]')],
      base = rows[0]?.offsetParent === ref.current.offsetParent ? ref.current.offsetTop : 0,
      now = new Map(rows.map((el) => [el.dataset.row, el.offsetTop - base])),
      before = last.current;
    last.current = now;
    // Nothing to compare with yet, or the page is out of sight.
    if (!before?.size || !rows[0]?.offsetParent || still()) return;
    if (![...before.values()].some(Boolean)) return;
    for (const el of rows) {
      const was = before.get(el.dataset.row),
        moved = was - now.get(el.dataset.row);
      // From far down the list, gliding would only be a streak.
      if (was === undefined || Math.abs(moved) > 400)
        el.animate({ opacity: [0, 1] }, { duration: 260, easing: 'ease-out' });
      else if (moved) el.animate({ translate: [`0 ${moved}px`, '0 0'] }, { duration: 420, easing: EASE });
    }
  }, [ref, keys]);
}

// The same words with another number in them count over to it. With `rise` it also counts up from
// nothing when it first shows. The last frame is always the exact text.
const NUMBER = /^([^\d]*)([\d,]*\d(?:\.\d+)?)([^\d]*)$/;
export function Figure({ children, rise, as: Tag = 'strong' }) {
  const ref = useRef(null),
    last = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current,
      to = NUMBER.exec(children),
      first = last.current === null,
      // "<1%" has nothing to count.
      from = first ? rise && to && to[1] !== '<' && [, to[1], '0', to[3]] : NUMBER.exec(last.current);
    last.current = children;
    if (!to || !from || to[1] !== from[1] || to[3] !== from[3] || !el.offsetParent || document.hidden || still())
      return;
    const a = +from[2].replaceAll(',', ''),
      b = +to[2].replaceAll(',', ''),
      digits = to[2].split('.')[1]?.length || 0;
    if (a === b) return;
    const options = { minimumFractionDigits: digits, maximumFractionDigits: digits };
    const node = el.firstChild,
      length = first ? 900 : 320,
      start = performance.now();
    let frame;
    const step = (t) => {
      const x = Math.min(1, Math.max(0, (t - start) / length)),
        text =
          x < 1 ? to[1] + (a + (b - a) * (1 - (1 - x) ** 3)).toLocaleString('en-US', options) + to[3] : children;
      node.nodeValue = text;
      // A change halfway goes on from the number on screen.
      last.current = text;
      if (x < 1) frame = requestAnimationFrame(step);
    };
    step(start);
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
    // Whether it rises is only asked the first time.
  }, [children]);
  return <Tag ref={ref}>{children}</Tag>;
}
