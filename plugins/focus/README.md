# focus

A pomodoro style focus screen: minutes left in big digits, a bar that fills as the time goes, and what you said you'd work on.

```sh
deskpager focus 25 write the report
deskpager focus 50 --json
deskpager focus stop
```

The packet goes in at priority 4 with `replace_key: "focus"`, so it sits above normal messages and starting a new session replaces the old one. Its `ttl` is the length of the session, so it clears itself when time's up. `focus stop` removes it early.

It counts down in 5-minute steps (25, 20, 15, 10, 5, time's up), so a 25 minute session redraws the panel six times instead of twenty-five. E-paper needs rest between refreshes ([Waveshare's precautions](https://www.waveshare.com/wiki/2.13inch_e-Paper_HAT_Manual#Precautions)). On the laptop emulator you can have every minute with `"pluginOptions": { "focus": { "stepMinutes": 1 } }`; on a real panel, leave it.

## What it adds

- layout `focus`, reads `data.started_at`, `data.ends_at` (ISO times) and `data.task`
- filter `minutes_left`: minutes until an ISO time, rounded up to the next step (5 by default), never below 0
- filter `elapsed_pct`: 0 to 100. Give it the data object (`{{data | elapsed_pct}}`), which needs `started_at` and `ends_at`

Filter arguments in a layout are plain strings, which is why `elapsed_pct` takes the whole object rather than two paths.

Preview it without a pager:

```sh
deskpager preview -l focus -d started_at=2026-11-19T10:00:00Z -d ends_at=2026-11-19T10:25:00Z -d task="write the report" --frame -o focus.png
```

Those times are in the past, so you'll see "time's up" and a full bar. Use times around now to see minutes ticking down.
