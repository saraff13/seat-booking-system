# Seat Booking System

**Live URL:** [https://seat-booking-system.up.railway.app/](https://seat-booking-system.up.railway.app/) — this deployment will be disabled, so it may stop responding.

A local seat-booking app for learning concurrency, Redis holds, Postgres transactions, and live seat updates.

There is no login. Each browser profile gets a random session ID in `localStorage`. Use a normal window and an Incognito window to act as two users.

## Stack

- Backend: Node.js, Express, TypeScript, `pg`, `ioredis`
- Web: React, Vite, TanStack Query
- Local services: PostgreSQL 16 and Redis 7 via Docker Compose

## Local setup

Requires Node.js 20+ and Docker Desktop.

Copy the local template, then install and start. `.env.example` is safe to commit. `.env` is ignored.

```bash
cp .env.example .env
npm install
npm install --prefix backend
npm install --prefix web
npm run dev
```

- UI: [http://localhost:5173](http://localhost:5173)
- API: [http://localhost:3001](http://localhost:3001)
- Health: [http://localhost:3001/health](http://localhost:3001/health)

`npm run services:down` stops Postgres and Redis.

## API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/events` | List events with available seat counts |
| `GET` | `/api/events/:eventId/seats` | Seat map merged with Redis holds |
| `POST` | `/api/events/:eventId/holds` | Hold seats. Requires `X-Session-Id` |
| `DELETE` | `/api/events/:eventId/holds/:seatId` | Release one owned hold |
| `DELETE` | `/api/events/:eventId/holds` | Release every hold for this session |
| `POST` | `/api/events/:eventId/bookings` | Confirm held seats. Requires `Idempotency-Key` |
| `GET` | `/api/events/:eventId/stream?sessionId=` | SSE seat updates |
| `GET` | `/health` | Postgres and Redis health |

## Concurrency check

With the API running:

```bash
npm run test:concurrency
```

The script checks three cases:

- Twenty parallel holds for one seat: exactly one success
- Twelve parallel bookings from the same session with different keys: exactly one success
- Twelve parallel bookings with the same `Idempotency-Key`: one booking, replayed by the rest

## Deployment

Deploy on Railway as **3 services** in one project, matching the Free plan limit:

1. **PostgreSQL** — **Add → Database → PostgreSQL**. This uses the project's one volume.
2. **Redis** — **Add → Database → Redis**. Railway creates the Redis service and a private `REDIS_URL` with a password. Keep this service private: do not add Public Access / a TCP proxy. The web service reaches it on the private network.
3. **Web** — this repo. Railpack builds the UI and API. One process serves both.

On the web service, set:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `REDIS_URL` | `${{Redis.REDIS_URL}}` |
| `BASE_URL` | `https://seat-booking-system.up.railway.app` |

Use the Redis service's actual name if it is not `Redis`.

`PORT` is provided by Railway. `npm start` runs migrations, then starts the server. Health checks use `/health`.

Free-plan notes:

- Free plan allows one volume. Postgres keeps that volume. If Redis also tries to attach a volume, remove the Redis volume; holds are temporary and can be lost on restart.
- Redis is private by default and includes a password in `REDIS_URL`. Leave Public Access off.
- The web service sleeps after idle time. The first request after sleep can take a few seconds, and the seat map refetches when the live stream reconnects.
- The Free plan allows one project. This app needs that project for the web service, Postgres, and Redis.
