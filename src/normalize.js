/**
 * Unipile v2 search items (and the v1 shapes this CLI used to read) vary between
 * products and LinkedIn's own A/B'd payloads. Rather than binding to one
 * spelling, every field is resolved from a list of candidate paths and the
 * untouched item is kept as `_raw` so nothing is ever lost.
 */

function get(obj, path) {
  return path
    .split(".")
    .reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

function pick(item, paths) {
  for (const path of paths) {
    const value = get(item, path);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
}

/**
 * v2 `work_experience` lists roles with `ended_on` on past ones; v1's
 * `current_positions` held only current roles. Keep v1's meaning: the first
 * role with no end date, or nothing when every role has ended.
 */
function currentFromWorkExperience(list) {
  return list.find((entry) => entry && typeof entry === "object" && !entry.ended_on) ?? null;
}

/** Current position lives in a few different places depending on the API. */
function currentPosition(item) {
  let first;
  if (Array.isArray(item?.work_experience)) {
    first = currentFromWorkExperience(item.work_experience);
  } else {
    const candidates =
      pick(item, ["current_positions", "current_position", "positions", "experience"]) ?? [];
    const list = Array.isArray(candidates) ? candidates : [candidates];
    first = list.find(Boolean);
  }
  if (!first || typeof first !== "object") return {};

  // v2 nests the company as { id, name, ... }; v1 had flat company / company_id.
  const company = first.company && typeof first.company === "object" ? first.company : null;
  const companyId = company
    ? pick(company, ["id"])
    : pick(first, ["company_id", "companyId", "company_urn"]);

  return {
    company: company
      ? pick(company, ["name"])
      : pick(first, ["company", "company_name", "companyName", "organization"]),
    companyId: companyId != null ? String(companyId) : null,
    title: pick(first, ["role", "title", "position", "job_title"]),
    location: pick(first, ["location", "geo_region"]),
  };
}

/** v2 spells network distance by degree; the output keeps v1's DISTANCE_n. */
const V1_NETWORK_DISTANCE = {
  FIRST_DEGREE: "DISTANCE_1",
  SECOND_DEGREE: "DISTANCE_2",
  THIRD_DEGREE: "DISTANCE_3",
};

export function v1NetworkDistance(value) {
  if (value == null || value === "") return null;
  const key = String(value).toUpperCase();
  return V1_NETWORK_DISTANCE[key] ?? value;
}

/**
 * v2 Sales Navigator results carry only `display_name`. Split it at the first
 * space so first_name / last_name stay filled; multi-word first names land
 * partly in last_name.
 */
export function splitDisplayName(name) {
  const text = String(name ?? "").trim().replace(/\s+/g, " ");
  if (!text) return { first: null, last: null };
  const space = text.indexOf(" ");
  if (space === -1) return { first: text, last: null };
  return { first: text.slice(0, space), last: text.slice(space + 1) };
}

const PUBLIC_PROFILE_URL = /^https?:\/\/(?:[a-z]+\.)?linkedin\.com\/in\//i;

/** Output keeps v1's public https://www.linkedin.com/in/<slug> form. */
function profileUrl(item) {
  const publicUrl = pick(item, ["public_profile_url"]);
  if (publicUrl) return publicUrl;

  const direct = pick(item, ["profile_url", "public_url", "linkedin_url", "url"]);
  if (direct && PUBLIC_PROFILE_URL.test(String(direct))) return direct;

  const publicId = pick(item, ["public_identifier", "publicIdentifier"]);
  if (publicId) return `https://www.linkedin.com/in/${publicId}`;
  return direct ?? null;
}

function fullName(item) {
  const name = pick(item, ["name", "full_name", "fullName", "display_name"]);
  if (name) return name;

  const first = pick(item, ["first_name", "firstName"]);
  const last = pick(item, ["last_name", "lastName"]);
  return [first, last].filter(Boolean).join(" ") || null;
}

export function normalizeLead(item) {
  const position = currentPosition(item);
  const name = fullName(item);
  const explicitFirst = pick(item, ["first_name", "firstName"]);
  const explicitLast = pick(item, ["last_name", "lastName"]);
  const split =
    explicitFirst == null && explicitLast == null
      ? splitDisplayName(name)
      : { first: explicitFirst, last: explicitLast };

  return {
    name,
    first_name: split.first,
    last_name: split.last,
    headline: pick(item, ["headline", "summary", "title"]),
    location: pick(item, ["location", "geo_region", "region", "address"]),
    company: position.company ?? pick(item, ["company", "company_name"]),
    job_title: position.title ?? pick(item, ["role", "job_title"]),
    company_id: position.companyId ?? null,
    industry: pick(item, ["industry", "industry_name"]),
    profile_url: profileUrl(item),
    public_identifier: pick(item, ["public_identifier", "publicIdentifier"]),
    provider_id: pick(item, ["id", "member_id", "provider_id", "entity_urn"]),
    network_distance: v1NetworkDistance(
      pick(item, ["network_distance", "connection_degree", "distance"]),
    ),
    connections_count: pick(item, ["connections_count", "connectionsCount", "relations_count"]),
    shared_connections_count: pick(item, [
      "shared_connections_count",
      "sharedConnectionsCount",
      "shared_relations_count",
    ]),
    is_premium: pick(item, ["premium", "is_premium"]) ?? null,
    is_open_profile: pick(item, ["open_profile", "is_open_profile", "open_link"]) ?? null,
    profile_picture_url: pick(item, [
      "profile_picture_url",
      "profile_picture_url_large",
      "public_picture_url",
      "public_picture_url_large",
      "picture_url",
      "image_url",
    ]),
    _raw: item,
  };
}

/**
 * De-dupes on the most stable identifier available. Sales Navigator can return
 * the same person on overlapping pages when the underlying result set shifts.
 */
export function leadKey(lead) {
  return (
    lead.provider_id ||
    lead.public_identifier ||
    lead.profile_url ||
    `${lead.name ?? ""}|${lead.headline ?? ""}`
  );
}

/**
 * Company extract items keep v1's Sales Navigator URL
 * (https://www.linkedin.com/sales/company/<id>) as `profile_url`; v2's public
 * company URL stays in `_raw` and comes back as `linkedin_url` after
 * company-profile. `headcount` stays a string as in v1 (v2 sends a number).
 */
export function normalizeCompany(item) {
  const id = pick(item, ["id", "company_id", "companyId"]);
  const salesUrl = pick(item, ["sales_url"]);
  const otherUrl = pick(item, ["profile_url", "url", "linkedin_url", "company_url"]);
  const headcount = pick(item, ["headcount", "employee_count", "staff_count", "employees"]);

  return {
    id: id != null ? String(id) : null,
    name: pick(item, ["name", "display_name", "company_name", "companyName"]),
    profile_url:
      salesUrl || (id ? `https://www.linkedin.com/sales/company/${id}` : otherUrl ?? null),
    summary: pick(item, ["summary", "description", "about"]),
    industry: pick(item, ["industry", "industry_name"]),
    location: pick(item, ["location", "geo_region", "region", "headquarters"]),
    headcount: headcount != null && typeof headcount !== "object" ? String(headcount) : headcount,
    website: pick(item, ["website", "website_url", "domain"]),
    _raw: item,
  };
}

export function companyKey(company) {
  return company.id || company.profile_url || company.name || "";
}

function formatHqLocation(hq) {
  if (!hq || typeof hq !== "object") return null;
  const street = Array.isArray(hq.street)
    ? hq.street.filter(Boolean).join(", ")
    : hq.street;
  return [street, hq.city, hq.area, hq.postal_code, hq.country].filter(Boolean).join(", ") || null;
}

function headquarters(item) {
  const locations = item?.locations;
  if (!Array.isArray(locations) || !locations.length) return null;
  const hq = locations.find((loc) => loc?.is_headquarter) || locations[0];
  if (!hq || typeof hq !== "object") return null;
  // v2 sends `country_code` and a single `street` string; v1 output had
  // `country` and a `street` array.
  const street = hq.street == null ? null : Array.isArray(hq.street) ? hq.street : [hq.street];
  return {
    is_headquarter: Boolean(hq.is_headquarter),
    country: hq.country ?? hq.country_code ?? null,
    city: hq.city ?? null,
    postal_code: hq.postalCode ?? hq.postal_code ?? null,
    street,
    area: hq.area ?? null,
    description: hq.description ?? null,
  };
}

function lastRoundSummary(last) {
  if (!last || typeof last !== "object") return null;
  return {
    announced_on: last.announced_on ?? null,
    funding_type: last.funding_type ?? null,
    money_raised: last.money_raised ?? null,
    investors_count: last.investors_count ?? null,
    url: last.url ?? null,
  };
}

function crunchbaseSummary(item) {
  // v2: funding.crunchbase { company_url, rounds_count, last_round }.
  const v2 = item?.funding?.crunchbase;
  if (v2 && typeof v2 === "object") {
    return {
      company_url: v2.company_url ?? null,
      last_updated_at: v2.last_updated_at ?? null,
      rounds_count: v2.rounds_count ?? null,
      last_round: lastRoundSummary(v2.last_round),
    };
  }

  const cb = item?.crunchbase_funding;
  if (!cb || typeof cb !== "object") return null;
  const last = cb.rounds?.last_round;
  return {
    company_url: cb.company_url ?? null,
    last_updated_at: cb.last_updated_at ?? null,
    rounds_count: cb.rounds?.total_count ?? null,
    last_round: lastRoundSummary(last),
  };
}

function empty(value) {
  return value === undefined || value === null || value === "";
}

/** v1 rendered tenure as "3.8 years"; v2 sends the number of years. */
function formatTenure(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return `${value.toFixed(1)} years`;
  return String(value);
}

function profileInsights(item) {
  const v1 = item?.insights?.employeesCount ?? item?.insights?.employees_count;
  if (v1 && typeof v1 === "object") {
    return {
      employees_total: v1.totalCount ?? v1.total_count ?? null,
      average_tenure: v1.averageTenure ?? v1.average_tenure ?? null,
    };
  }
  // v2: insights { headcount, headcount_range, average_tenure, ... }.
  const v2 = item?.insights;
  if (!v2 || typeof v2 !== "object") return null;
  const total = v2.headcount ?? null;
  const tenure = formatTenure(v2.average_tenure);
  if (total == null && tenure == null) return null;
  return { employees_total: total, average_tenure: tenure };
}

/** v1 gave the founding year as "01/01/<year>"; v2 gives `establishment_year`. */
function foundationDate(item) {
  const v1 = pick(item, ["foundation_date"]);
  if (v1) return v1;
  const year = item?.establishment_year;
  return year != null && year !== "" ? `01/01/${year}` : null;
}

/** v2 has `is_claimable` (no admin yet) instead of v1's `claimed`. */
function claimed(item) {
  if (typeof item?.claimed === "boolean") return item.claimed;
  if (typeof item?.is_claimable === "boolean") return !item.is_claimable;
  return item?.claimed ?? null;
}

export function normalizeCompanyProfile(item) {
  const hq = headquarters(item);
  const industry = item?.industry;

  return {
    id: item?.id != null ? String(item.id) : null,
    name: pick(item, ["name"]),
    tagline: pick(item, ["tagline"]),
    description: pick(item, ["description"]),
    public_identifier: pick(item, ["public_identifier", "publicIdentifier"]),
    profile_url: pick(item, ["profile_url"]),
    logo: pick(item, ["logo", "public_picture_url"]),
    website: pick(item, ["website"]),
    phone: pick(item, ["phone"]),
    industry: industry ?? null,
    organization_type: pick(item, ["organization_type"]),
    foundation_date: foundationDate(item),
    employee_count: item?.employee_count ?? item?.insights?.headcount ?? null,
    employee_count_range: item?.employee_count_range ?? item?.insights?.headcount_range ?? null,
    followers_count: item?.followers_count ?? null,
    headquarters: hq,
    location: formatHqLocation(hq),
    claimed: claimed(item),
    insights: profileInsights(item),
    acquired_by: item?.acquired_by ?? null,
    crunchbase_funding: crunchbaseSummary(item),
    _raw: item,
  };
}

/**
 * Fill empty search fields from a profile, then add the extra firmographic
 * fields on the same object. Keeps the Sales Navigator `profile_url`.
 */
export function mergeCompanyProfile(item, profile) {
  const { _raw, ...fields } = profile;
  const merged = { ...item };

  if (empty(merged.website) && fields.website) merged.website = fields.website;
  if (empty(merged.location) && fields.location) merged.location = fields.location;
  if (empty(merged.headcount) && fields.employee_count != null) {
    merged.headcount = String(fields.employee_count);
  }
  if (empty(merged.summary) && fields.description) merged.summary = fields.description;
  if (empty(merged.industry) && fields.industry) {
    merged.industry = Array.isArray(fields.industry)
      ? fields.industry.join(", ")
      : fields.industry;
  }
  if (empty(merged.name) && fields.name) merged.name = fields.name;
  if (empty(merged.id) && fields.id) merged.id = fields.id;

  merged.tagline = fields.tagline ?? null;
  merged.public_identifier = fields.public_identifier ?? null;
  merged.linkedin_url = fields.profile_url ?? null;
  merged.logo = fields.logo ?? null;
  merged.phone = fields.phone ?? null;
  merged.organization_type = fields.organization_type ?? null;
  merged.foundation_date = fields.foundation_date ?? null;
  merged.employee_count = fields.employee_count ?? null;
  merged.employee_count_range = fields.employee_count_range ?? null;
  merged.followers_count = fields.followers_count ?? null;
  merged.headquarters = fields.headquarters ?? null;
  merged.claimed = fields.claimed ?? null;
  merged.insights = fields.insights ?? null;
  merged.acquired_by = fields.acquired_by ?? null;
  merged.crunchbase_funding = fields.crunchbase_funding ?? null;
  merged.description = fields.description ?? merged.summary ?? null;
  if (_raw) merged._raw_profile = _raw;
  return merged;
}

function jobCompany(item) {
  const raw = item?.company;
  if (!raw || typeof raw !== "object") return null;
  const id = pick(raw, ["id", "company_id"]);
  return {
    id: id != null ? String(id) : null,
    name: pick(raw, ["name", "company_name"]),
    public_identifier: pick(raw, ["public_identifier", "publicIdentifier"]),
    profile_url: pick(raw, ["profile_url", "url", "linkedin_url"]),
  };
}

export function jobKey(job) {
  return job.id || job.url || "";
}

export function normalizeJob(item) {
  const company = jobCompany(item);
  const workplace = pick(item, ["workplace_type", "presence", "work_type"]);
  const insights = item?.insights;
  const id = pick(item, ["id", "reference_id"]);

  return {
    id: id != null ? String(id) : null,
    title: pick(item, ["title", "job_title", "name"]),
    location: pick(item, ["location"]),
    url: pick(item, ["url", "job_url", "linkedin_url"]),
    posted_at: pick(item, ["posted_at", "listed_at", "created_at"]),
    workplace_type: Array.isArray(workplace) ? workplace[0] ?? null : workplace,
    easy_apply: item?.easy_apply ?? null,
    is_repost: item?.is_repost ?? item?.reposted ?? null,
    is_promoted: item?.is_promoted ?? item?.promoted ?? null,
    few_applicants: item?.few_applicants ?? null,
    benefits: Array.isArray(item?.benefits) ? item.benefits : null,
    insights: Array.isArray(insights) ? insights : null,
    company,
    _raw: item,
  };
}

const PEOPLE_PATH = /\/sales\/search\/people\/?$/i;
const COMPANY_PATH = /\/sales\/search\/compan(?:y|ies)\/?$/i;

/**
 * Infer people vs companies from a Sales Navigator search URL.
 * Throws with the accepted patterns if the URL is not one of those.
 */
export function detectSearchKind(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }

  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  if (PEOPLE_PATH.test(path)) return "people";
  if (COMPANY_PATH.test(path)) return "companies";

  throw new Error(
    `URL must be a Sales Navigator people or company search.\n` +
      `Accepted patterns:\n` +
      `  https://www.linkedin.com/sales/search/people?...\n` +
      `  https://www.linkedin.com/sales/search/company?...`,
  );
}
