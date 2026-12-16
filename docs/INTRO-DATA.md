# Intro & credits timestamps

Community skip timestamps for the title sequence and the credit roll, used by the "Skip intro" and "Next episode"
buttons in `videos.tsx`.

## Where the data comes from

[IntroDB](https://introdb.app) — crowdsourced, keyless for reads, published under the ODbL. Measured, not assumed:

```
GET https://api.introdb.app/segments?imdb_id=tt0944947&season=2&episode=1
    → { intro, recap, outro, post_credits }   start_sec/end_sec (and start_ms/end_ms),
                                              plus confidence and submission_count
```

The API is keyed by **IMDb id**, so the app resolves it first through the TMDB mirror's `/external_ids`, which does
send `Access-Control-Allow-Origin: *`.

## Coverage, measured over eight episodes

| Episode | intro | outro |
| --- | --- | --- |
| The Office S1E1 | 0–31 s | 1353–1400 s |
| Friends S1E1 | 0–47 s | 1360–1366 s |
| Game of Thrones S2E1 | 6–109 s | 3080–3164 s |
| Rick and Morty S1E1 | 128–160 s | 1295–1321 s |
| The Simpsons S1E1 | 123–213 s | — |
| Breaking Bad S1E1 | — | 3431–3500 s |
| Game of Thrones S1E1 | — | 3631–3699 s |
| Stranger Things S1E1 | 505–555 s ⚠ | 2774–2852 s |

So the data is genuinely useful and genuinely incomplete, with occasional outliers — hence the bounds in
`introSegments.ts`: a window under 4 s or over 2.5 minutes (intro) / 15 minutes (outro) is dropped rather than offered.
A missing window means **no button**, never a disabled one.

## Where the fetch happens

| Platform | Route | Why |
| --- | --- | --- |
| iPhone / Android | direct `fetch` | no same-origin policy on a phone |
| Web build | `tools/web-proxy` `/intro` | the API answers `Access-Control-Allow-Origin: https://introdb.app`, so a page on another origin is refused |

Both are keyless. Nothing here is load-bearing: no data, no proxy, an unlisted episode — the buttons simply do not
appear.

## How the buttons behave

- **Skip intro** seeks to `intro.end`. In a party that is a *shared* seek (the room is told immediately), so both
  people jump to the same frame.
- **Next episode** appears when the credits start and there is a next episode. It publishes the room's intent first, so
  a party moves together rather than each side resolving its own idea of "next".
- **The countdown** is the existing "Autoplay the next episode" preference in Playback settings — no new toggle. It
  ticks only while the film is playing, is cancelled by one tap for that credit roll, and lapses when the next episode
  starts.

## Contributing back

`POST /submit` needs a per-user API key; this app only reads.
