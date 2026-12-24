# Login matching test vectors

`match-vectors.json` is one JSON array. Each case is:

- `page`: the page's origin as the browser reports it (`URL.origin`).
- `login`: the saved login's synced fields: `tertiaryValue` (its website, as typed) and
  `autofillOrigins` (linked websites, one per line, as "Fill and link" writes them).
- `expected`: `exact` (listed and filled on the page), `same-site` (only in a labelled
  "other logins for this site" list, after a click) or `none`.
- `note`: why, in a few words. Ignore it in code.

The rule: a login's sites are its website and its linked websites, each read as an https origin
(an https URL, a bare host such as `github.com`, or an http URL upgraded to https; never the
reverse). Exact is the same origin or its `www.` twin (bare registrable domain and `www.` of it,
same port). Same site is an equal registrable domain under the full Public Suffix List (private
section included). The page must be a canonical https origin.

Both apps test against this same file: Windows in `src-tauri/src/login_match.rs`, Android in its
matcher's unit test. Change the file in both repos together.

Android keeps its copy in `app/src/test/resources/autofill-vectors/match-vectors.json`
(`LoginMatchTest.kt`, `LoginMatchVectorsTest.kt`). The two files are the same.
