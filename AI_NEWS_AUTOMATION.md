# Taza Truth — AI news draft automation

This workflow collects recent RSS headlines and short descriptions for Himachal Pradesh, Chamba and India, asks the OpenAI Responses API to prepare original Hindi editorial drafts, and saves them as **Sanity drafts** in the existing `yer1iozn/production` dataset.

It does not publish articles. An editor must review each draft in Sanity Studio, verify facts against the original reporting, add a properly licensed image, and publish manually.

## Safety and editorial rules

- RSS feeds are used for story discovery and short source context, not as permission to republish publishers' articles.
- The AI is instructed to use only facts present in the supplied RSS title/description and to skip stories with insufficient detail.
- Each draft stores its source URL, publisher, source publication date, AI-generated flag and editorial review notes.
- The script checks existing posts by source URL and uses a stable document ID to reduce duplicates.
- Drafts use Sanity's `drafts.` ID namespace. Existing published documents are not updated.
- The existing frontend and published post schema fields are preserved. The featured image remains required for publication; add a licensed image during editorial review.

## Required GitHub Actions secrets

In GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:

1. `SANITY_API_TOKEN` — a Sanity API token with write access to the `production` dataset.
2. `OPENAI_API_KEY` — an OpenAI API key with API billing enabled.

Never commit either secret to the repository or put them in the React frontend.

Optional repository variable:

- `OPENAI_MODEL` — model ID available to your OpenAI API project. If omitted, the script uses `gpt-4.1-mini`.

## Schedule

The workflow runs at minute 0 every two hours (UTC), and can also be started manually from **Actions → Prepare AI news drafts → Run workflow**. GitHub scheduled workflows run from the default branch and may be delayed during periods of high GitHub Actions load.

## First test

1. Merge the feature branch only after reviewing the pull request.
2. Add the two required GitHub secrets.
3. In **Actions**, run the workflow manually.
4. Check the workflow logs for the number of drafts created.
5. Open Sanity Studio for project `yer1iozn`, dataset `production`, and inspect the drafts.
6. Verify source links and facts, add a licensed image, edit as needed, then publish manually.

## RSS discovery feeds

- Google News RSS search: Himachal Pradesh (Hindi)
- Google News RSS search: Chamba, Himachal Pradesh (Hindi)
- Google News India RSS (Hindi)

These feeds are discovery sources, not guarantees of accuracy or republication rights. Check the original publisher's terms and reporting before publishing.
