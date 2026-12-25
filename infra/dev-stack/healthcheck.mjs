// For docker-compose.hot.yml, whose images have no curl.
//   bun|node healthcheck.mjs <port>/<path>
const response = await fetch(`http://127.0.0.1:${process.argv[2]}`).catch(() => null);
process.exit(response?.ok ? 0 : 1);
