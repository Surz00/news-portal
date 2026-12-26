import { createClient } from "@sanity/client";
import { createHash, randomUUID } from "node:crypto";

const PROJECT_ID = process.env.SANITY_PROJECT_ID || "yer1iozn";
const DATASET = process.env.SANITY_DATASET || "production";
const API_VERSION = process.env.SANITY_API_VERSION || "2025-02-19";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const MAX_DRAFTS_PER_RUN = Number(process.env.MAX_DRAFTS_PER_RUN || 5);

const FEEDS = [
  {
    region: "himachal",
    name: "Google News — Himachal Pradesh",
    url: "https://news.google.com/rss/search?q=Himachal+Pradesh&hl=hi&gl=IN&ceid=IN:hi",
  },
  {
    region: "chamba",
    name: "Google News — Chamba, Himachal Pradesh",
    url: "https://news.google.com/rss/search?q=Chamba+Himachal&hl=hi&gl=IN&ceid=IN:hi",
  },
  {
    region: "national",
    name: "Google News — India",
    url: "https://news.google.com/rss?hl=hi&gl=IN&ceid=IN:hi",
  },
];

function decodeEntities(value = "") {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function textOnly(value = "") {
  return decodeEntities(value)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function readTag(xml, tag) {
  const match = xml.match(new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i"));
  return match ? textOnly(match[1]) : "";
}

function parseRss(xml, feed) {
  const items = [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)];
  return items.map(([_, item]) => {
    const sourceMatch = item.match(/<source(?:\s[^>]*)?>([\s\S]*?)<\/source>/i);
    const rawLink = readTag(item, "link");
    let url = rawLink;
    try {
      const parsed = new URL(rawLink);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") url = "";
    } catch {
      url = "";
    }
    const dateText = readTag(item, "pubDate");
    const publishedAt = dateText && !Number.isNaN(Date.parse(dateText))
      ? new Date(dateText).toISOString()
      : null;

    return {
      region: feed.region,
      feedName: feed.name,
      title: readTag(item, "title"),
      description: readTag(item, "description"),
      url,
      publisher: sourceMatch ? textOnly(sourceMatch[1]) : feed.name,
      publishedAt,
    };
  }).filter((item) => item.title && item.url);
}

async function fetchFeed(feed) {
  const response = await fetch(feed.url, {
    headers: { "user-agent": "TazaTruthNewsDraftBot/1.0 (RSS discovery; contact: editor@tazatruth.com)" },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`RSS request failed (${response.status}) for ${feed.name}`);
  return parseRss(await response.text(), feed);
}

function stableId(url) {
  return createHash("sha256").update(url).digest("hex").slice(0, 24);
}

function makePortableText(paragraphs) {
  return paragraphs
    .map((paragraph) => String(paragraph || "").trim())
    .filter(Boolean)
    .map((text) => ({
      _type: "block",
      _key: randomUUID().replace(/-/g, "").slice(0, 12),
      style: "normal",
      markDefs: [],
      children: [{
        _type: "span",
        _key: randomUUID().replace(/-/g, "").slice(0, 12),
        text,
        marks: [],
      }],
    }));
}

function getResponseText(response) {
  return (response.output || [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content || [])
    .filter((item) => item.type === "output_text")
    .map((item) => item.text)
    .join("\n");
}

async function prepareDrafts(stories, categories) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      instructions: [
        "You are an assistant to the Hindi-language newsroom Taza Truth.",
        "Prepare editorial drafts, never publish or claim that facts are independently verified.",
        "Use only facts explicitly present in each supplied RSS title and description.",
        "Do not invent names, dates, places, numbers, quotes, causes, official statements or outcomes.",
        "Do not reproduce source wording. Write a concise original Hindi news brief.",
        "If the supplied information is too thin to support a responsible article, set readyForReview to false and explain why.",
        "Use 3 to 5 short paragraphs. Attribute the reporting to the supplied publisher in editorialNotes.",
        "Do not imply that Taza Truth independently reported or verified the story.",
        "Return a JSON object with an articles array. Each item must contain sourceUrl, readyForReview, title, slug, excerpt, categorySlug, paragraphs, editorialNotes.",
        "The excerpt must be 50 to 160 characters. The slug must be short lowercase Latin characters separated by hyphens.",
        "categorySlug must exactly match one of the supplied existing category slugs.",
      ].join(" "),
      input: JSON.stringify({
        categories: categories.map(({ title, slug }) => ({ title, slug })),
        stories,
      }),
      text: { format: { type: "json_object" } },
    }),
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(`OpenAI API error ${response.status}: ${JSON.stringify(payload).slice(0, 1200)}`);
  }

  const output = getResponseText(payload);
  if (!output) throw new Error("OpenAI returned no text output.");
  const parsed = JSON.parse(output);
  return Array.isArray(parsed.articles) ? parsed.articles : [];
}

async function main() {
  if (!process.env.SANITY_API_TOKEN) throw new Error("Missing SANITY_API_TOKEN secret.");
  if (!process.env.OPENAI_API_KEY) throw new Error("Missing OPENAI_API_KEY secret.");

  const sanity = createClient({
    projectId: PROJECT_ID,
    dataset: DATASET,
    apiVersion: API_VERSION,
    token: process.env.SANITY_API_TOKEN,
    useCdn: false,
    perspective: "previewDrafts",
  });

  const categoryDocs = await sanity.fetch(
    '*[_type == "category"]{_id, title, "slug": slug.current}'
  );
  if (!categoryDocs.length) {
    throw new Error("No Sanity categories found. Add categories in Studio before running automation.");
  }

  const feedResults = await Promise.allSettled(FEEDS.map(fetchFeed));
  const allStories = feedResults.flatMap((result, index) => {
    if (result.status === "fulfilled") return result.value;
    console.error(`Feed failed: ${FEEDS[index].name}: ${result.reason}`);
    return [];
  });

  const cutoff = Date.now() - 72 * 60 * 60 * 1000;
  const seenUrls = new Set();
  const candidates = allStories
    .filter((story) => {
      if (!story.url || seenUrls.has(story.url)) return false;
      seenUrls.add(story.url);
      if (story.publishedAt && Date.parse(story.publishedAt) < cutoff) return false;
      return story.title.length >= 12 && story.description.length >= 80;
    })
    .slice(0, 18);

  if (!candidates.length) {
    console.log("No recent RSS stories with enough context were found.");
    return;
  }

  const unseen = [];
  for (const story of candidates) {
    const existing = await sanity.fetch(
      '*[_type == "post" && sourceUrl == $sourceUrl][0]._id',
      { sourceUrl: story.url }
    );
    if (!existing) unseen.push(story);
  }

  if (!unseen.length) {
    console.log("All candidate stories already exist in Sanity; no duplicate drafts created.");
    return;
  }

  const categories = categoryDocs
    .filter((category) => category.slug)
    .map((category) => ({ ...category, slug: category.slug }));

  const prepared = await prepareDrafts(unseen.slice(0, MAX_DRAFTS_PER_RUN), categories);
  const byUrl = new Map(unseen.map((story) => [story.url, story]));
  let created = 0;

  for (const article of prepared) {
    if (!article.readyForReview) {
      console.log(`Skipped low-information story: ${article.sourceUrl || "unknown"} — ${article.editorialNotes || "insufficient source detail"}`);
      continue;
    }

    const source = byUrl.get(article.sourceUrl);
    const category = categories.find((item) => item.slug === article.categorySlug);
    const paragraphs = Array.isArray(article.paragraphs)
      ? article.paragraphs.map((value) => String(value).trim()).filter(Boolean).slice(0, 6)
      : [];
    const excerpt = String(article.excerpt || "").trim().slice(0, 160);
    const title = String(article.title || "").trim().slice(0, 120);

    if (!source || !category || title.length < 10 || excerpt.length < 50 || paragraphs.length < 2) {
      console.log(`Skipped incomplete AI draft: ${article.sourceUrl || "unknown"}`);
      continue;
    }

    const id = stableId(source.url);
    const documentId = `ai-news-${id}`;
    const existingPublished = await sanity.getDocument(documentId);
    const existingDraft = await sanity.getDocument(`drafts.${documentId}`);
    if (existingPublished || existingDraft) {
      console.log(`Skipped existing document: ${source.url}`);
      continue;
    }

    const generatedSlug = String(article.slug || "").toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80);
    const slug = generatedSlug || `news-${id.slice(0, 10)}`;

    await sanity.create({
      _id: `drafts.${documentId}`,
      _type: "post",
      title,
      slug: { current: slug },
      excerpt,
      content: makePortableText(paragraphs),
      category: { _type: "reference", _ref: category._id },
      breaking: false,
      publishedAt: new Date().toISOString(),
      author: "Taza Truth News Desk",
      sourceUrl: source.url,
      sourceName: source.publisher || source.feedName,
      sourcePublishedAt: source.publishedAt || undefined,
      aiGenerated: true,
      editorialNotes: [
        "AI-PREPARED DRAFT — NOT PUBLISHED.",
        `Source: ${source.publisher || source.feedName}`,
        `Source headline: ${source.title}`,
        `Review before publication: verify all names, dates, locations, numbers and claims against the original source and independent reporting. Add a properly licensed image before publishing.`,
        String(article.editorialNotes || "").trim(),
      ].filter(Boolean).join("\n\n"),
    });

    created += 1;
    console.log(`Created Sanity draft: ${title} — ${source.url}`);
  }

  console.log(`Finished. Created ${created} unpublished draft(s); no published documents were changed.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
