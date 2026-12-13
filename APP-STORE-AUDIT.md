# What would actually stop this app passing App Store review

> **Not applicable — decided 2026-12-13: this app is not being submitted to the App Store.**
>
> Kept because the analysis is still true, and because the list is what would have to change if that
> decision is ever revisited: LibGen, Z-Library and the video resolvers are the four rows that would block
> a submission, and the reader plus the eight legitimate sources are the part that would pass on its own.
> Everything the app does stays; nothing in `src/` needs to change because of this decision.
>
> What replaces review is **distribution** — see §6.

The watch party is not the risk — it is the one feature in the app that is entirely innocent. This is the
audit of the rest, in the order Apple is likely to care.

Written from the current tree (sources named in `src/app/index.tsx`, resolvers in
`src/services/videoSearch/`, WebViews in 3 files). Nothing here changes code.

---

## 1. The short answer

Two things in this app are **not a review risk but a review certainty**, and neither is the party:

1. **The app finds and downloads copyrighted books** — LibGen is a visible source and **enabled by
   default**, and Z-Library has a whole account section (37 references in `index.tsx`).
2. **The app streams and downloads copyrighted film and TV** by design: `Movies & TV` resolves TMDB ids
   through VidLink/VixSrc, whose catalogue is not licensed to you.

Everything else on the list is paperwork, or a setting.

---

## 2. The risk table

| # | What | Guideline | Verdict |
| --- | --- | --- | --- |
| 1 | LibGen search + download, on by default, named in the UI | **5.2 Intellectual Property**, **5.2.3 illegal file sharing** (downloads from third-party sources) | **Rejected** — this is the single clearest rejection in the app |
| 2 | Z-Library, with an account field | 5.2, 5.2.3 | **Rejected** even behind a toggle: the reviewer can turn it on |
| 3 | `Movies & TV` streaming via VidLink/VixSrc | **5.2.2 third-party content** — you must have permission to display it | **Rejected** — the app's core video feature resolves unlicensed streams |
| 4 | Download buttons for those video streams | 5.2.3 (no downloading media from third-party sources) | **Rejected** — the same rule, spelled out |
| 5 | The hidden WebView + in-app browser overlay (3 files) | **Age rating: "unrestricted web access"**; **1.1.1** if anything adult appears | **17+/18+ at best**, and the questionnaire forces you to say yes |
| 6 | No NSFW filtering anywhere (`is_nsfw` from iptv-org, `isPornographic` from the video API are ignored) | 1.1.1 objectionable content | **Rejected** if an adult channel or title reaches a reviewer's screen |
| 7 | No privacy policy, no App Privacy answers | 5.1.1 / App Store Connect requirement | **Blocked at submission** — all apps need a policy URL |
| 8 | TMDB / JustWatch data with no attribution | not Apple's rule; theirs | API key revocation, not rejection — but they will notice |
| 9 | Any feature that fails on the reviewer's network (the resolvers are geo- and rate-limited) | **2.1 completeness** | Rejection risk; `HANDOFF.md` already records this as unproven |
| 10 | EU trader status, age rating, contact info | App Store Connect requirements | Blocked at submission until filled in |

Rows 1–4 are the whole argument. Rows 5–6 are the difference between "17+" and "rejected". Rows 7–10 are
an afternoon of paperwork.

---

## 3. What in the app is already clean

Everything that does not touch the four rows above: the EPUB/PDF reader and its themes, bookmarks,
the document picker, the library, **Internet Archive, Open Library, Project Gutenberg, OAPEN, DOAB,
Wikisource, Wikimedia Commons, arXiv, Semantic Scholar, NASA, Google Books (free)**, and the live TV
portion that comes from a licensed service. Those are ordinary reader-app features and would pass on
their own.

That is worth saying plainly: **the app has a store-safe core.** It is the two shadow libraries and the
streaming resolver that are not.

---

## 4. Three realistic paths

**A. One build, store-safe.** Remove LibGen and Z-Library completely (not a toggle — delete the source,
the labels and the download path), and turn `Movies & TV` into a catalogue browser with **no playback and
no downloads** from third-party resolvers: posters, descriptions, and a link to the title's own TMDB
"where to watch" page, which resolves to licensed services. Keep the reader and the legitimate sources.
This is the only version that reliably passes, and it is a day of deletion plus a settings decision.

**B. Two builds from one codebase.** A `STORE_SAFE` compile-time flag (the same mechanism as the party
flag) that removes rows 1–4 from the store binary: no LibGen, no Z-Library, no stream resolution, no
downloads. The full build — everything that is in the app today — goes out **outside** the store:
Android via an APK or EAS *internal distribution*, iOS via TestFlight or a sideloading tool. One codebase,
two targets, and no pretence that the store version is the whole app.

**C. Submit as it is.** Possible, and worth being blunt about: a binary whose visible sources include
LibGen and Z-Library, and whose video tab streams unlicensed content, is one of the rejection patterns
Apple applies most consistently, and a deliberate attempt to slip it through can cost more than the
submission — repeated rejection and, in the worst case, the developer account.

There is no fourth option where the same binary passes with those features hidden. The reviewer can
download the app and tap the buttons; "hidden" is not a review strategy, which is exactly why the party
flag was worth mentioning as a way to keep an *innocent* feature out of sight, and not a tool for this.

---

## 5. If you take path A, this is what changes

| Surface | Change |
| --- | --- |
| `SOURCES` in `index.tsx` | `libgen` and `zlibrary` entries deleted, not defaulted off; the download buttons for those rows go with them |
| Z-Library section | removed: account fields, auth state, the 37 references |
| `Movies & TV` | playback and download removed from the resolver path; the shelf, poster, description and episode list stay; a "where to watch" action opens the licensed-service link |
| WebView | either removed, or kept and declared as unrestricted web access in the age rating |
| NSFW | filter `is_nsfw` channels and any adult title out of both live and catalogue lists |
| Paperwork | privacy policy URL, App Privacy answers ("data not collected" is plausible — there are no accounts and no first-party analytics), age rating, contact, EU trader status |
| Reviewer notes | say what the app does, honestly, and name the legitimate sources |

## 6. What I would do

1. **Decide the binary question now**, before writing the party: is the store build the clean one, or is
   this an internally distributed app? Everything else — including how much of the party to build —
   depends on that answer.
2. If the store is the goal: do path A's deletions first. It is the cheapest work in the whole backlog and
   it is the only thing standing between this app and a submission.
3. Build the party behind its flag in either case. It costs nothing and is the one feature with no review
   exposure at all.
4. Keep the full build alive as path B's internal distribution if the shadow libraries are the point —
   just do not put that binary in front of a reviewer and expect a different result.

---

## 6. Not submitting: what replaces review

Without a store there is no reviewer, but there is still a question — **how does the app reach the person
you want to test it with?** It is the only gatekeeping left, and it differs by platform.

| Route | Who it works for | Caveats |
| --- | --- | --- |
| **Android APK** (`eas build -p android --profile preview`, internal distribution) | anyone with the file | none worth caring about; the simplest route by far |
| **iOS, registered device (ad hoc)** | up to 100 devices a year, added by UDID to the provisioning profile | needs a **paid** Apple Developer account; the profile must be rebuilt when a device is added |
| **iOS, TestFlight — internal testers** | up to 100 people you add to the App Store Connect team | no App Review, but they each need an Apple account on your App Store Connect |
| **iOS, TestFlight — external testers** | up to 10,000 via a public link | the first build goes through **beta App Review** — lighter than submission, but still a review pass |
| **iOS, sideloaded by the friend** (AltStore/SideStore) | anyone willing to install a helper app | re-signs every 7 days on a free Apple ID, yearly on a paid one |
| **Expo dev client** (`eas build --profile development`) | you, on your own devices | this is what the app already uses; it is not for handing to other people |

Two practical consequences of the decision:

- **The `development` and `preview` profiles in `eas.json` are all that is needed.** `preview` is already
  `distribution: "internal"`, so it is the profile for "give it to someone else" — Android now, iOS via ad
  hoc once their device is registered.
- **The party's `PARTY_ENABLED` flag stops being about review** and becomes ordinary build hygiene: a
  half-finished feature should not be visible just because the build is, but there is no reviewer to
  surprise, so turning it on is a decision about when it works, not about who is watching.
