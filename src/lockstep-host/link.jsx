const routes = [
  [/^\/explore\/(.+)$/, '#yield/explore/$1'],
  [/^\/explore\/?$/, '#yield/explore'],
  [/^\/vaults\/(.+)$/, '#yield/vaults/$1'],
  [/^\/vaults\/?$/, '#yield'],
  [/^\/portfolio.*$/, '#yield/explore'],
  [/^\/docs.*$/, '#yield/explore'],
];
export const toHash = (href) => {
  const route = routes.find(([pattern]) => pattern.test(href));
  return route ? href.replace(route[0], route[1]) : href;
};
export default function Link({ href, children, prefetch: _prefetch, ...rest }) {
  return (
    <a href={toHash(String(href))} {...rest}>
      {children}
    </a>
  );
}
