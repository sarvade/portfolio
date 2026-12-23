# sarvade.github.io/portfolio

Personal site of Sai S Sarvade, data engineer. Built with [Astro](https://astro.build) and deployed to GitHub Pages by GitHub Actions.

Live: https://sarvade.github.io/portfolio/

## Run it locally

Requires Node 22.12 or newer.

```sh
npm install
npm run dev        # http://localhost:4321/portfolio/ (drafts are visible here)
npm run verify     # type-check, build, and check every internal link
npm run preview    # serve the production build
```

## Where things live

| To change… | Edit |
| --- | --- |
| Hero, experience, skills, about, education, contact links | `src/data/profile.ts` |
| A case study or project | `src/content/work/<slug>.mdx` (`featured: true` puts it on the home page; all appear on `/work/`) |
| A blog post | `src/content/blog/<slug>.md` |
| The résumé PDF | replace `public/Sai_Sarvade_Resume.pdf` (keep the name, or update `resume` in `profile.ts`) |
| Headshot | replace `src/assets/headshot.jpg` (4:5 portrait works best) |
| Colors, type scale, spacing | `src/styles/global.css` |
| Hero pipeline diagram labels | `pipeline` in `src/data/profile.ts` |
| At-a-glance card, optional "open to roles" line | `glance` and `hero.availability` in `src/data/profile.ts` |
| “Scale I work at” band under the hero | `scale` in `src/data/profile.ts` |
| Experience bullets shown before “Show all” (3 per job) | `shown: true` on highlights in `experience` in `src/data/profile.ts` |
| Typewriter roles | `hero.roles` in `src/data/profile.ts` |
| Hero headline (two lines, split at the first period) | `hero.headline` in `src/data/profile.ts`, then `scripts/og/og.html` and `python3 scripts/render-images.py` for the link preview |
| Colors of the animated name | `--spectrum` in `src/styles/global.css` (one list per theme) |
| Icons | `src/icons/*.svg` (Tabler Icons, MIT), used via `<Icon name="..." />` |

## Add a blog post

1. Copy `src/content/blog/_example-post.md` to `src/content/blog/my-post-slug.md`.
2. Fill in `title`, `description`, `pubDate`, `tags`, and write the post in Markdown (`.mdx` also works).
3. Remove `draft: true` (or set it to `false`).
4. Push to `main`.

The "Writing" section on the home page, the nav link, `/portfolio/blog/`, and the RSS feed (`/portfolio/rss.xml`) all appear automatically once at least one published post exists.

## Diagrams and charts in case studies

Case studies are MDX, so they can use the built-in components in `src/components/viz/`:

- `<Flow steps={[...]} title="..." />`: an architecture flow that stacks vertically on phones. Step `tone` can be `signal`, `caution` or `muted`.
- `<Compare title="..." rows={[...]} caption="..." />`: before/after bars drawn to one scale, values labeled. Add `scale="log"` for 10×+ gaps, or `max={236}` to draw bars as shares of a whole; a value of 0 draws no bar.
- `<Callout label="The call">...</Callout>`: highlights the judgment call.
- `<Architecture title="..." layers={[{ name: 'Source', nodes: [...] }, ...]} checks={{ nodes: [...] }} />`: a layered system diagram (source, compute, storage, serving, or the system's real path) with a band for the checks that guard it. Spans the full article width on case-study pages and stacks on phones.
- `<Tradeoffs items={[{ question, chose, over, why }]} />`: decisions as a small decision record. Only list alternatives that were really considered.

Blog posts can use the same components when written as `.mdx`, plus a few more:

- `<Matrix title="..." columns={[...]} rows={[[...], ...]} chips={{ Latest: 'signal' }} />`: a decision table that turns into one card per row on phones. Cell values listed in `chips` render as tone-colored labels.
- `<Partitions title="..." legend={[{ key, label, tone }]} rows={[{ label, cells: 'oooxn', marks: [3], note }]} axis={['Sep 1', 'Sep 30']} />`: one row per scenario, one cell per partition. Each character of `cells` is a legend key; `marks` (or `'all'`) draws rewritten cells taller. Label illustrative data in the caption.
- `<StateTrace title="..." lanes={[{ name, scope, steps: [{ when, text, tone }], outcome }]} />`: stored state over time, one lane per scope, side by side when there is room. `text` may contain `<code>`.
- `<Schema title="..." tables={[{ name, note, columns: [{ name, type, key, note, added }] }]} relation={{ label, cardinality }} />`: a data model, one card per table; `added` marks proposed columns.
- `<RerunResolver />`: the interactive Airflow 3.3 rerun-version ladder used in the Airflow reruns post. Its rules live in `rerun-resolver.ts`.
- `<DeleteScope caption="..." />`: an interactive Iceberg delete resolver used in the equality deletes post. Pick a commit, equality deletes or deletion vectors, and the spec's sequence-number rule or a wrong one, and every data row shows whether a delete hides it and why. Its scenario and rules live in `delete-scope.ts`.
- `<RowGroupScan caption="..." />`: an interactive Parquet file map used in the Parquet skipping post. Pick a file (sorted by date or shuffled) and a query, and a grid of 12 row groups by 6 columns shows which column chunks the reader reads and which it skips by projection and min/max statistics, with the bytes measured in the post's experiment. Column widths are each column's share of the file's bytes. Its real file metadata, measurements and rules live in `row-group-scan.ts`.
- `<VersionTimeline title="..." start="2026-01-01" end="2026-07-01" lanes={[{ name, note, versions: [{ label, from, to, current }] }]} probe={{ date, mode }} />`: the versions of one key in a Type 2 history as bars on a date axis, one lane per table, one row per version. A version without `to` is open. Rows that overlap, end before they start, or are one of several current rows are flagged in words and in orange. With `probe`, it is interactive: drag an event date and switch between `BETWEEN` and `>= and <` to see which rows the event joins to. Used in the SCD Type 2 post. Its logic lives in `version-timeline.ts`.
- `<SkewCheck caption="..." />`: an interactive Spark AQE skew join checker used in the data skew post. Pick the skew threshold, the advisory partition size and the number of map tasks that wrote the shuffle, and 8 measured join-task bars show the skew threshold, whether the hot partition counts as skewed, and the pieces Spark cuts it into. Its rules are ported from Spark 4.3.0 (OptimizeSkewedJoin, ShufflePartitionsUtil and MapStatus size rounding) and live in `skew-check.ts`, with the measured sizes.
- `<WindowFrame caption="..." />`: an interactive SQL window frame explorer used in the window functions post. Pick `SUM` or `LAST_VALUE`, the default frame, `ROWS ... CURRENT ROW` or a full-partition frame, and a current row in an 8-row orders table: the rows in the frame are highlighted, every row shows its result, and results that change when tied rows arrive in another order are flagged "varies" (computed by trying every order of every peer group). Without JavaScript it renders the default state as a complete table. Its data and rules live in `window-frame.ts`.
- `<WatermarkReplay caption="..." />`: an interactive high-watermark extract replay used in the incremental loads post. Pick no lookback, a 5 minute or a 15 minute lookback, and `MERGE` or append, and 3 extract runs over 8 source row versions (2 of them in long transactions) show each run's `WHERE` clause and watermark, what each run did with each version (read, re-read, not committed, skipped, missed, replaced), and which orders never reach the warehouse. Without JavaScript it renders the default state as a complete table. Its scenario and rules live in `watermark-replay.ts`; every outcome was checked against PostgreSQL 16 with real concurrent transactions.
- `<PartitionPlanner mode="read" caption="..." />` and `<PartitionPlanner mode="shuffle" caption="..." />`: an interactive Spark partition-count calculator used in the partition sizing post. In `read` mode, pick a table (the post's 8 real Parquet files, 1,000 tiny files or a 50 GB table), the number of cores and `maxPartitionBytes`, and it shows the split size formula with real numbers, the number of read tasks and waves, and one block per task. In `shuffle` mode, pick the shuffle size, cores, `spark.sql.shuffle.partitions` and the AQE setting, and it shows the AQE merge target and the tasks after coalescing (shuffle data spread evenly, no skew). Without JavaScript it renders the default state and a table of the real runs it was checked against. Its rules are ported from Spark 4.3.0 (FilePartition, CoalesceShufflePartitions and ShufflePartitionsUtil) and live in `partition-sizing.ts`; the read rules matched real Spark scan planning in 264 cases (11 file layouts x 24 settings).
- `<JoinFanout caption="..." />`: an interactive join fan-out explorer used in the fact table grain post. Pick a query over 2 orders, 4 order lines and 3 packages (lines only, lines joined to the order header, the header fee allocated to lines, lines joined to shipments, or drill across), and it shows the SQL, the grain of the result, every result row with repeated measure values flagged as copies, and each total next to the true value. Without JavaScript it renders the default query as a complete table. Its data and join logic live in `join-fanout.ts`; every total matched DuckDB 2.0.1 on the post's data and on 300 random datasets.
- `<NotInTrace caption="..." />`: an interactive SQL NULL explorer used in the NULLs post. Pick `NOT IN`, `NOT IN` with an `IS NOT NULL` filter, or `NOT EXISTS`, keep or delete a guest order whose `customer_id` is NULL, and pick a customer: every customer shows the condition's value (TRUE, FALSE or UNKNOWN) and whether `WHERE` keeps it, and a trace expands the condition for the picked customer term by term. Without JavaScript it renders the default state as a complete table. Its data and 3-valued logic live in `not-in-trace.ts`; every state matched DuckDB 2.0.1 and Spark 4.3.0 on the post's data, and DuckDB on 3,000 random lists with and without NULLs.
- `<CacheBreakEven caption="..." />`: an interactive Spark caching break-even chart used in the caching post. Pick how the DataFrame is built (a cheap filter and select, or a dedupe with a shuffle first) and how many actions use it (1 to 6), and 2 bars add up the measured seconds per action without and with `cache()`, with the first cached action, which also builds the cache, in the caution color. It shows both totals, the time saved or lost, the build cost and the break-even point. Without JavaScript it renders the default state and a table of every measured total. Its numbers are the median run of 3 real PySpark 4.3.0 runs per setup and live in `cache-break-even.ts`, with a test that checks them against the raw results.
- `<EventTimeReplay caption="..." />`: an interactive Spark Structured Streaming watermark replay used in the watermarks post. Pick a stream (normal, or one device with a bad clock), the `withWatermark` delay (0, 5, 10 or 15 minutes) and the output mode (append or update), and a table of micro-batches by 10-minute event-time windows shows the watermark in effect for each batch, every order counted, counted although older than the watermark, or dropped, closed windows hatched, `numRowsDroppedByWatermark`, where the watermark moves and what the sink receives, then each window's sink value next to a batch recount. Every combination is rendered at build time, so without JavaScript the default state reads as a complete table. Its scenario and rules are ported from Spark 4.3.0 (WatermarkTracker and StateStoreSaveExec) and live in `event-time-replay.ts`; every combination matched a real PySpark 4.3.0 run (16 runs).

Animated components play once when scrolled into view, and render static with reduced motion or without JavaScript.

Case studies end with **What broke, and what changed** (where something did) and **What I’d do differently now**.

## Add a project or case study

1. Copy `src/content/work/_example-project.md` to `src/content/work/my-project.md`.
2. Set `kind: project` (listed under "Projects") or `kind: case-study` (listed under "Selected work").
3. Fill in `headline` (the big figure in the list), optional `figures`, `tags`, and `links`.
4. Remove `draft: true` and push.

Files that start with `_` are ignored, so the examples stay as templates. To link a skill or an experience bullet to a case study, set its `work` field in `profile.ts` to the case study's file name (without `.md`); the build fails if that file doesn't exist.

## Deploy

Every push to `main` runs `.github/workflows/deploy.yml`: install, type-check, build, link check, then deploy to GitHub Pages. Pull requests run the same checks without deploying.

One-time setup: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

If the Actions tab still shows a **pages build and deployment** run (with Jekyll errors), the source is still set to "Deploy from a branch". Switch it to GitHub Actions; until then that old job fails without publishing anything, and this workflow's deploy stays live.

### Moving to a custom domain

In `astro.config.mjs`, set `site` to the new origin (e.g. `https://saisarvade.dev`) and `base` to `'/'`, add `public/CNAME` with the domain, then configure DNS as described in GitHub's Pages docs. Every link goes through `url()` in `src/lib/url.ts`, so nothing else needs to change.

## Email address

The address never appears as plain text in the HTML, JSON-LD or `resume.json`. `Contact.astro` shows it as text plus an @ icon and assembles the real address in the browser only when someone clicks Copy or Write to me. The résumé PDF is the one place it still appears in plain text.

## Other scripts

- `src/pages/resume.json.ts` publishes the résumé as data at `/portfolio/resume.json` ([JSON Resume](https://jsonresume.org/schema) format), generated from `profile.ts`. It never includes a phone number or email address.
- `scripts/check-links.mjs` checks every internal link and asset in `dist/`, including the `/portfolio/` base path and `#fragment` targets.
- `scripts/subset-font.py` rebuilds the trimmed Archivo font in `src/fonts/` (needs `pip install fonttools brotli`).
- `scripts/render-images.py` regenerates `public/og.png` and the PNG icons (needs Python Playwright).
