# Contributing

Report what is wrong and what you miss in the [issues](https://github.com/justinschmitz97/120fps/issues/new/choose).
For a security problem, see [SECURITY.md](SECURITY.md).

A fix can come as a pull request right away. Before you build something new, open an issue, so we can agree on it first.

## Set up

You need Node 22.12 or newer, pnpm 9.7 (`npm install -g pnpm@9.7.0`) and Chrome or Edge.
Without one of those browsers, run `pnpm exec playwright-core install --only-shell chromium` after the install.

```bash
git clone https://github.com/justinschmitz97/120fps.git
cd 120fps
pnpm install
pnpm build
```

To try your build, run it inside any project with components:

```bash
node <path to 120fps>/dist/bin.js src/Table.tsx
```

## Where things are

- `src`: the tool. What is in `src/runtime` runs inside the browser page.
- `specs`: what the tool does now. [The table there](specs/README.md) names the spec for nearly every source file.
- `test`: the tests, with example projects in `test/fixtures` and `test/frameworks`.
- `site`: the landing page, a package of its own. Install and test it in its folder.

Read the spec before you change a file, and change it together with the code. Delete from it what is no longer true.
A number in a spec with a name behind it, like 15 s (`HANG_MS`), has to match `src/limits.ts`. A test compares them.

## Test

| | |
|---|---|
| Quick tests, about half a minute | `pnpm test:fast` |
| Tests of one file, here `props.test.ts` | `pnpm exec vitest run props` |
| All tests | `pnpm test` |
| Formatting and types | `pnpm lint` |
| Correct the formatting | `pnpm exec prettier --write src test` |

Most tests measure in a real browser, so do not start two runs at once: they would disturb each other.
You do not have to run all of them. CI does that for every pull request, on Linux, Windows and macOS.

The tests for Solid, Svelte, Angular and Lit are skipped until you install the packages of that framework:

```bash
npm ci --prefix test/frameworks/svelte
pnpm exec vitest run svelte
```

Lit also needs `npm ci --prefix test/frameworks/lit/version-2`.

## Pull request

- One topic, with a test that fails without your change.
- If users notice the change, add it to [CHANGELOG.md](CHANGELOG.md).
- Commit messages say in a sentence what the change does, without a prefix: `Compile Sass files anew in every run`.

What you contribute is under the [MIT license](LICENSE) of the project. The [code of conduct](CODE_OF_CONDUCT.md) holds for everyone here.
