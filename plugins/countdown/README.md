# countdown

"36 days until Christmas", in big digits. Send it once and forget it: the pager notices when the date changes and redraws on its own, so the number ticks down by itself after midnight.

```sh
deskpager countdown 2026-12-25 Christmas
deskpager countdown 2027-03-14 "Mom's birthday" --json
```

Add `-p 4` to keep it above everyday messages. Dates that have already been are refused.

Each label gets its own `replace_key` (`countdown:<label>`), so sending the same label again updates it instead of stacking a second one. The packet expires at the end of the day itself, after a day of "TODAY".

To remove one early: `deskpager rm "countdown:Christmas"`.

## What it adds

- layout `countdown`, reads `data.date` (YYYY-MM-DD) and `data.label`
- filter `days_until`: whole days from today to a date, never below 0. Date-only strings count in the pager's local time.

Use the filter in your own layouts too:

```json
{ "type": "text", "text": "{{data.date | days_until}} sleeps to go" }
```

Or send the packet by hand from anywhere:

```json
{ "layout": "countdown", "replace_key": "countdown:Launch", "data": { "date": "2026-12-01", "label": "Launch" } }
```

Preview it without a pager:

```sh
deskpager preview -l countdown -d date=2026-12-25 -d label=Christmas --frame -o countdown.png
```
