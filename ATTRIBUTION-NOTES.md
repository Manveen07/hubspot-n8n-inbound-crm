# Attribution notes (feature 4, 23 Nov 2026)

1. **How it works:** `normalizeUtm()` in `route.js` cleans the form's UTMs into a short fixed list (`RULES.md`); `attribution()` writes `last_touch_*` on every submission and `first_touch_*` only when the "Find contact" search shows the contact has no `first_touch_source` yet.
2. **What breaks (race):** first touch is "check, then write", and HubSpot search lags a few seconds behind writes, so two forms from the same new person within those seconds can both write first touch, and the second one wins.
3. **What breaks (bypass and history):** the fields are free text in HubSpot, so a CSV import or a manual edit can write "LinkedIn " straight past the cleaning; contacts made before 23 Nov get their first touch from their next form, not their real first visit.
4. **How I'd know:** a weekly count of `first_touch_source` and `last_touch_source` values outside the list (`google, linkedin, meta, bing, email, other, direct`) should be 0, and any contact whose `first_touch_at` is later than its `createdate` by more than a minute is a back-filled or raced first touch.
5. **How it's tested:** 4 unit tests (cleaning, a google-then-LinkedIn case, first-touch-once, a 20-lead replay with new UTMs) and the live replay, which re-sends 5 leads from new channels and reads HubSpot back on a third pass.
