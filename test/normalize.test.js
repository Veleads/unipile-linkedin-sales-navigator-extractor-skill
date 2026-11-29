import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mergeCompanyProfile,
  normalizeCompany,
  normalizeCompanyProfile,
  normalizeJob,
  normalizeLead,
  splitDisplayName,
  v1NetworkDistance,
} from "../src/normalize.js";
import {
  V1_COMPANY_KEYS,
  V1_JOB_KEYS,
  V1_LEAD_KEYS,
  V1_PROFILE_KEYS,
  companyItem,
  companyProfile,
  jobItem,
  peopleItem,
} from "./fixtures.js";

test("v2 Sales Navigator person maps to the v1 lead shape", () => {
  const lead = normalizeLead(peopleItem);
  assert.deepEqual(Object.keys(lead), V1_LEAD_KEYS);
  const { _raw, ...fields } = lead;
  assert.equal(_raw, peopleItem);
  assert.deepEqual(fields, {
    name: "Jane Mary Doe",
    first_name: "Jane",
    last_name: "Mary Doe",
    headline: "Head of Talent at Acme",
    location: "Berlin, Germany",
    company: "Acme",
    job_title: "Head of Talent",
    company_id: "2222",
    industry: "Staffing and Recruiting",
    profile_url: "https://www.linkedin.com/in/jane-doe-123",
    public_identifier: "jane-doe-123",
    provider_id: "ACwAAA_test_1",
    network_distance: "DISTANCE_2",
    connections_count: 500,
    shared_connections_count: 2,
    is_premium: true,
    is_open_profile: false,
    profile_picture_url: "https://media.licdn.com/dms/image/test",
  });
});

test("only an ended role means no current company, as with v1 current_positions", () => {
  const lead = normalizeLead({
    ...peopleItem,
    work_experience: [peopleItem.work_experience[0]],
  });
  assert.equal(lead.company, null);
  assert.equal(lead.company_id, null);
  assert.equal(lead.job_title, null);
});

test("a non-public profile_url falls back to the /in/<public_identifier> form", () => {
  const lead = normalizeLead({
    ...peopleItem,
    profile_url: "https://www.linkedin.com/sales/lead/ACwAAA_test_1,NAME_SEARCH",
  });
  assert.equal(lead.profile_url, "https://www.linkedin.com/in/jane-doe-123");
});

test("network distance and names", () => {
  assert.equal(v1NetworkDistance("FIRST_DEGREE"), "DISTANCE_1");
  assert.equal(v1NetworkDistance("THIRD_DEGREE"), "DISTANCE_3");
  assert.equal(v1NetworkDistance("OUT_OF_NETWORK"), "OUT_OF_NETWORK");
  assert.equal(v1NetworkDistance("DISTANCE_2"), "DISTANCE_2");
  assert.equal(v1NetworkDistance(null), null);
  assert.deepEqual(splitDisplayName("Cher"), { first: "Cher", last: null });
  assert.deepEqual(splitDisplayName("  "), { first: null, last: null });
});

test("v2 Sales Navigator company maps to the v1 company shape", () => {
  const company = normalizeCompany(companyItem);
  assert.deepEqual(Object.keys(company), V1_COMPANY_KEYS);
  const { _raw, ...fields } = company;
  assert.deepEqual(fields, {
    id: "2222",
    name: "Acme",
    profile_url: "https://www.linkedin.com/sales/company/2222",
    summary: "We recruit.",
    industry: "Staffing and Recruiting",
    location: "Berlin, Germany",
    headcount: "22",
    website: "https://acme.example",
  });
});

test("v2 company profile maps to the v1 profile shape", () => {
  const profile = normalizeCompanyProfile(companyProfile);
  assert.deepEqual(Object.keys(profile), V1_PROFILE_KEYS);
  const { _raw, ...fields } = profile;
  assert.deepEqual(fields, {
    id: "2222",
    name: "Acme",
    tagline: "Recruiting, done.",
    description: "We recruit.",
    public_identifier: "acme",
    profile_url: "https://www.linkedin.com/company/acme",
    logo: "https://media.licdn.com/dms/image/logo",
    website: "https://acme.example",
    phone: "+49 30 0000",
    industry: ["Staffing and Recruiting"],
    organization_type: null,
    foundation_date: "01/01/2014",
    employee_count: 75,
    employee_count_range: { from: 11, to: 50 },
    followers_count: 1234,
    headquarters: {
      is_headquarter: true,
      country: "DE",
      city: "Berlin",
      postal_code: "10115",
      street: ["Example Str. 1"],
      area: "Berlin",
      description: "HQ",
    },
    location: "Example Str. 1, Berlin, Berlin, 10115, DE",
    claimed: true,
    insights: { employees_total: 75, average_tenure: "3.8 years" },
    acquired_by: null,
    crunchbase_funding: {
      company_url: "https://crunchbase.example/acme",
      last_updated_at: null,
      rounds_count: 2,
      last_round: {
        announced_on: "05/01/2024",
        funding_type: "Series A",
        money_raised: { amount: 5000000, currency: "USD" },
        investors_count: 3,
        url: "https://crunchbase.example/round",
      },
    },
  });
});

test("company-profile merge keeps the Sales Navigator URL and fills from the profile", () => {
  const merged = mergeCompanyProfile(
    { ...normalizeCompany(companyItem), website: null, location: null },
    normalizeCompanyProfile(companyProfile),
  );
  assert.equal(merged.profile_url, "https://www.linkedin.com/sales/company/2222");
  assert.equal(merged.linkedin_url, "https://www.linkedin.com/company/acme");
  assert.equal(merged.website, "https://acme.example");
  assert.equal(merged.location, "Example Str. 1, Berlin, Berlin, 10115, DE");
  assert.equal(merged.employee_count, 75);
});

test("v2 job search result maps to the v1 job shape", () => {
  const job = normalizeJob(jobItem);
  assert.deepEqual(Object.keys(job), V1_JOB_KEYS);
  const { _raw, ...fields } = job;
  assert.deepEqual(fields, {
    id: "4000000001",
    title: "Recruiter",
    location: "Berlin, Germany",
    url: "https://www.linkedin.com/jobs/view/4000000001",
    posted_at: "2026-11-20T10:00:00.000Z",
    workplace_type: "hybrid",
    easy_apply: false,
    is_repost: false,
    is_promoted: true,
    few_applicants: true,
    benefits: null,
    insights: ["Be an early applicant"],
    company: {
      id: "2222",
      name: "Acme",
      public_identifier: "acme",
      profile_url: "https://www.linkedin.com/company/acme",
    },
  });
});
