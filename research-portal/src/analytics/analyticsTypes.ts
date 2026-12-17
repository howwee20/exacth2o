// Response shapes produced by supabase/functions/website-analytics/report-policy.mjs.
// The page reads two of the function's reports: "overview" and "acquisition".

export type Metric = { value: number; previous: number | null; change: number | null };

export type DayRow = {
  date: string;
  visitors: number;
  sessions: number;
  pageviews: number;
  inquiries: number;
  acceptedInquiries: number | null;
  partial: boolean;
};

export type OverviewData = {
  visitors: Metric;
  sessions: Metric;
  pageviews: Metric;
  engagedSessions: Metric;
  quotePageSessions: Metric;
  demoClicks: Metric;
  quoteClicks: Metric;
  demoInteractionSessions: Metric;
  formStartSessions: Metric;
  analyticsInquiries: Metric;
  acceptedInquiries: Metric | null;
  days: DayRow[];
};

export type OutcomeRow = { key: string; sessions: number; engaged: number; quoteSessions: number; inquirySessions: number };

export type AcquisitionData = {
  referrers: OutcomeRow[];
  campaigns: OutcomeRow[];
  landingPages: OutcomeRow[];
  devices: OutcomeRow[];
  canonicalCampaigns: Array<{ key: string; inquiries: number }> | null;
};
