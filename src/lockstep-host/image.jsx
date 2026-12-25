export default function Image({ unoptimized: _unoptimized, priority: _priority, alt = '', ...rest }) {
  return <img alt={alt} {...rest} />;
}
