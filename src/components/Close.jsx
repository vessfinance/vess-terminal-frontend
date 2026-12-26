// The same way out of every window.
export default function Close(props) {
  return (
    <button type="button" className="shut" aria-label="Close" {...props}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m6 6 12 12M18 6 6 18" />
      </svg>
    </button>
  );
}
