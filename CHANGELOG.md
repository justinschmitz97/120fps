# Changelog

## 0.9.0

Rewritten from scratch. Breaking: options, report format and files of 0.8 gone.

from 0.8:
- `--compare <ref>` → `--vs <ref>`
- `--json <path>` → `--json > <path>`
- `--budget`, `--save-baseline` + `--check` in CI → `--vs origin/main`
- limits in config file → `--budget mount=50,update=16,interaction=100`
- `--init-fixture` → `--init`
- `X.fixture.tsx`, `X.fixture.vue` → `X.120fps.tsx`
- `--wrap <path>` → `120fps.setup.tsx` next to `package.json`

added:
- `npx 120fps` without arguments: measures components changed since last commit
- `--vs <ref>`: measures old and new version in turns, fails on what got slower
- findings name file and line in your code, with fix
- app's own providers, global styles and Tailwind picked up automatically
- errors and hangs located in your source

changed:
- times: main-thread ms on mid-range phone, production build
- exit code: 0 fine, 1 too slow or slower, 2 could not measure
- Node ≥ 22.12

removed:
- all options except `--vs`, `--json`, `--init`, `--budget`, `--version`,
  `--help`
- baseline files, config file, JavaScript API

## 0.8.0 and older

See `CHANGELOG.md` at commit `7358925`.
