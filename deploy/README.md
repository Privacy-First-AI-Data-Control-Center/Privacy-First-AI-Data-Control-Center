# Single-host control center

From the repository root, use a POSIX shell, Docker Engine with Compose v2 (`up --wait`), Buildx/BuildKit, registry/npm access and several GB free for image layers. No `.env`, host Node, existing database or AI client required. Use the launcher, not a legacy Docker builder: the Dockerfile-specific allowlists exclude unrelated files from build contexts.

## Local development

```sh
sh deploy/stack up
```

Open **http://127.0.0.1:8080** on this computer. Only Caddy publishes a port. This uses production builds and migrations, not hot reload. Loopback is not a phone endpoint. No demo user is seeded by Compose.

## Public HTTPS

Point a dedicated DNS name at the host, remove incorrect AAAA records, and make TCP 80 and 443 reachable directly by Caddy. Replace the example with your lowercase DNS name, without scheme, path or port:

```sh
sh deploy/stack up console.example.org
```

Caddy handles HTTP redirect, certificate issuance and renewal. The name sets the single HTTPS site and API CORS origin. Verify the certificate and readiness externally before distributing **https://console.example.org** as the trusted origin in the desktop release/profile. This stack does not publish or configure installers. Both phone and computer use the same public service outbound; never expose the desktop hook listener. Review self-registration, access controls, backups and host security before opening access.

## Operation and checks

```sh
python3 deploy/check.py                 # Compose rendering only, no secrets or containers
sh deploy/stack build                   # builds images; includes nginx -t
sh deploy/stack ps
curl -fsS http://127.0.0.1:8080/api/v1/health/ready
sh deploy/stack down                    # retains volumes
```

Append the same DNS name to `ps`, `build`, `config`, `down` and `up` for public mode. Public and dev have separate projects and data. **All public names use one project**; changing the name reconfigures that installation, not a new tenant. Re-run `up` after source changes. For bind-mounted configuration edits, use `down` then `up` to reload. Back up first. Do not remove volumes or use `down -v`.

On a clean test host, start dev, check all four long-lived services healthy (`init` exits successfully), and confirm the readiness response says database up. Register a synthetic account and workspace, open a deep SPA route directly, then `down` and `up` and verify the same data after sign-in. On a staging domain, repeat from a different network with `curl -fsS https://console.example.org/api/v1/health/ready` and a phone browser. Check HTTP redirects to HTTPS. Internal health checks cannot validate DNS, ACME, firewall or external browser trust.

## Boundaries

- PostgreSQL 16 initializes a non-superuser database owner on a **fresh** volume. The API runs `node dist/main.js` as `node`, `HOST=0.0.0.0` inside Docker on port 3000, `TYPEORM_MIGRATIONS_RUN=true`, synchronization disabled. Use one API instance. Do not attach a preexisting schema without reviewing migration history. Health gates check SQL login, API readiness, static index and the internal proxy path. Unhealthy status alone does not restart a running process.
- The one-shot initializer generates three independent 32-byte random values in separate Docker volumes, reused on restart. Only the database mounts the admin key among long-running services. API startup constructs `DATABASE_URL` and loads `JWT_SECRET` internally. Keys are readable by processes with the respective mounts; Docker administrators can read them. These volumes are not an encrypted vault. Secure the host and back up the database, exports, key and Caddy volumes together under encryption. Losing a key or replacing its volume does not rotate an existing database password. No automated backup, rotation or HA is provided.
- Vite uses `/api/v1` (`frontend/src/lib/api.ts`). Caddy forwards to Nginx, which serves the SPA and proxies only `/api/v1/` to Nest, without stripping the prefix. No cross-origin API configuration or public Swagger is needed. API and DB have internal networks only. External mail/OAuth is not configured; mail-dependent flows require separate integration and controlled egress.
- Nginx limits API traffic per Caddy peer IP to 15 requests/second (burst 40), with a second 20/minute limit (burst 10) for auth and pairing starts; excess returns 429. Caddy overwrites the client IP header. NAT users share limits; do not add an upstream proxy without revisiting trusted addresses. The backend socket-based pairing throttle also sees the shared Nginx peer. No distributed denial-of-service protection is implied.
- Long-lived service Docker logs and proxy request logging are disabled to avoid retaining request details. Use `ps` and readiness checks; troubleshoot failures in an isolated synthetic environment. Pin reviewed image digests and add sanitized monitoring before production. Keep secret material out of application source and public assets.
