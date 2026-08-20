# Hermes — AI Experiment & Developer Assistant

Hermes lets you hand an AI a real task on a real codebase — it inspects files, reasons, and reports back with findings and fixes. Not a chatbot — a developer on demand.

> Fork: `koyawel0694/cli` -> upstream `hdgg2429-star/cli`. PRs are welcome!

## Quick start

```bash
# 1. clone
git clone https://github.com/koyawel0694/cli.git  # or hdgg2429-star/cli
cd cli

# 2. backend
cp backend/.env.example backend/.env  # fill OPENAI_API_KEY / GEMINI_API_KEY etc.
cd backend && npm install && npm run dev  # http://localhost:4000

# 3. frontend (new terminal)
cd frontend && npm install && npm run dev  # http://localhost:5173 (proxies /api + /ws)

# 4. CLI
node cli/hermes.js --help
# or Windows: .\hermes.bat
# or macOS/Linux: ./hermes.sh
```

## Env

| file | var | purpose | default |
|------|-----|---------|---------|
| `backend/.env` | `OPENAI_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` | AI provider | — |
| `backend/.env` | `CORS_ORIGINS` | allowed origins (comma-separated) | `http://localhost:5173,http://localhost:4000` |
| `backend/.env` | `PUBLIC_URL` | HTTP-Referer for provider | `http://localhost:4000` |
| `frontend/.env` | `VITE_API_URL` | backend URL for built frontend | `http://localhost:4000` |
| `frontend/.env` | `VITE_WS_URL` | websocket URL | `ws://localhost:4000/ws` |
| `cli` | `HERMES_API` | backend URL for CLI | `http://localhost:4000` |

Copy examples: `cp backend/.env.example backend/.env && cp frontend/.env.example frontend/.env`

## Scripts

| where | cmd | what |
|-------|-----|------|
| root | `npm start` | run backend |
| root | `npm run dev` | run backend with watch |
| `backend/` | `npm test` | `node --test` |
| `backend/` | `npm run ai:test` | live AI test |
| `frontend/` | `npm run dev` | vite dev |
| `frontend/` | `npm run build` | vite build |

## Project map

- `cli/` — terminal client (`hermes.js` classic, `tui.js` interactive TUI)
- `backend/` — Express + WS server, skills, tools, experiments
- `frontend/` — React + Vite command center
- `landing/` / `login-page/` — static pages

See `Hermes.txt` for the product roadmap (Phases 1-7).

## License

MIT — see [LICENSE](LICENSE).
