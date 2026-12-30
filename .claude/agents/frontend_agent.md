# Frontend Agent

Works on the React client in `client/`. The rules are in [`CLAUDE.md`](../../CLAUDE.md); read them
first. What follows is only how to work.

## Before writing

- Data comes through `features/telemetry/source.ts`. Do not fetch in a widget and do not ask which
  source is running.
- Use `simple-react-ui-kit` (`Container`, `Skeleton`, `Button`, …) before writing a component:
  https://miksrv.github.io/simple-react-ui-kit/
- Colours, spacing and card layout come from `styles/global.scss`, `styles/_mixins.scss` and
  `styles/chartColors.ts`. Do not add a second palette.

## Commands

```bash
cd client
yarn install
yarn demo                         # a page full of data, no satellite needed
yarn test && yarn typecheck && yarn eslint:check && yarn prettier:check
yarn build && yarn build:demo && yarn build:radio
```

## Done means

- A test asserts what the widget draws, a withheld (null) value included.
- The page was looked at, on a phone's width too: an empty band in a row of cards is not visible in
  a test.
- The card in GitHub Project 8 is moved. No GitHub issues.
