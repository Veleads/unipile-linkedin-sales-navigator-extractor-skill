import { SALES_NAV_MAX_LIMIT, sleep } from "./unipile.js";
import {
  companyKey,
  detectSearchKind,
  leadKey,
  normalizeCompany,
  normalizeLead,
} from "./normalize.js";

function randInt(min, max) {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

/**
 * Pause like a person scrolling Sales Navigator.
 * First call of a run is short; later calls pick DELAY_MIN–DELAY_MAX,
 * with an occasional extra "reading" pause.
 */
export async function humanDelay(config, { first = false } = {}) {
  let ms;
  if (first) {
    ms = randInt(400, 1200);
  } else {
    ms = randInt(config.delayMinMs, config.delayMaxMs);
    if (Math.random() < 0.12) ms += randInt(4000, 10000);
  }

  const secs = (ms / 1000).toFixed(1);
  console.error(`  waiting ${secs}s…`);
  await sleep(ms);
}

/**
 * LinkedIn stops serving a single Sales Navigator search after this many
 * results, whatever `total_count` says. v1's cursor simply ran out there (a
 * 1,096-company search returned exactly 1,000); with v2's offset paging we stop
 * ourselves instead of asking for pages LinkedIn will not serve.
 */
export const SALES_NAV_RESULT_CAP = { people: 2500, companies: 1000 };

/** Consecutive pages that add nothing new before we assume offset is not moving. */
const MAX_STALE_PAGES = 3;

export async function extract({ client, config, url, count, onProgress }) {
  const kind = detectSearchKind(url);
  const normalize = kind === "people" ? normalizeLead : normalizeCompany;
  const keyOf = kind === "people" ? leadKey : companyKey;
  const limit = Math.min(config.pageLimit ?? SALES_NAV_MAX_LIMIT, SALES_NAV_MAX_LIMIT);
  const cap = SALES_NAV_RESULT_CAP[kind];
  const target = count ?? Infinity;
  const requested = count ?? null;

  const seen = new Set();
  const items = [];
  let offset = 0;
  let pages = 0;
  let stalePages = 0;
  let totalCount = null;

  while (items.length < target) {
    await humanDelay(config, { first: pages === 0 });

    const page = await client.search({ url, offset, limit });
    pages += 1;

    const pageItems = Array.isArray(page?.data)
      ? page.data
      : Array.isArray(page?.items)
        ? page.items
        : [];

    if (totalCount == null) {
      totalCount = page?.total_count ?? page?.paging?.total_count ?? null;
    }

    let added = 0;
    for (const raw of pageItems) {
      if (items.length >= target) break;
      const item = normalize(raw);
      const key = keyOf(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push(item);
      added += 1;
    }

    onProgress?.({
      kind,
      pages,
      returned: items.length,
      requested,
      totalCount,
      added,
      pageSize: pageItems.length,
    });

    // Advance by what came back, not by `limit`: v2's limit is a ceiling and a
    // page may hold fewer items.
    offset += pageItems.length;
    stalePages = added === 0 ? stalePages + 1 : 0;

    if (!pageItems.length || items.length >= target) break;
    if (totalCount != null && offset >= totalCount) break;
    if (offset >= cap) break;
    if (stalePages >= MAX_STALE_PAGES) {
      console.warn(
        `  ! ${MAX_STALE_PAGES} pages in a row added no new ${kind}; stopping at offset ${offset}.`,
      );
      break;
    }
  }

  return { kind, items, requested, totalCount, pages };
}
