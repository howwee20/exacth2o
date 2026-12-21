import { supabase } from "../supabase";
import { PortalHomeButton } from "../product/PortalHomeButton";
import { AlertTriangle, ArrowRight, Mail } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, formatSettingsTimestamp, mailtoUrl, supportDetailValue, supportExcerpt, supportRequestTypeLabel, supportStatusLabel } from "../portalFormat";
import { type QuoteRequestRow, type SalesSupportData, type SupportMessageRow, type SupportThreadRow } from "../portalTypes";
import { setPortalQuery, usePortalQueryValue } from "../portalRoute";
import { supabaseCrmStore, type CrmStore } from "./crmStore";
import type { PipelineSummary } from "./pipeline";

// The pipeline loads when it is opened. Its address is `crm` (and `lead`) beside `view=support`,
// so a refresh or Back returns to the same place; neither key carries a name, an email or a note.
const ResearchView = lazy(() => import("./ResearchView"));
const SalesPipelineView = lazy(() => import("./SalesPipelineView"));
// Keep example data and the prototype out of release bundles.
const crmPreview = import.meta.env.DEV && import.meta.env.VITE_CRM_PREVIEW === "true";
const PipelinePreview = crmPreview ? lazy(() => import("./PipelinePreview")) : null;

export type SupportSelectedDetail = {
  title: string;
  subtitle: string;
  messageLabel: string;
  message: string;
  replyHref: string;
  rows: Array<{ label: string; value: string }>;
};

export function SalesSupportDetailDrawer({
  detail,
  onClose,
}: {
  detail: SupportSelectedDetail | null;
  onClose: () => void;
}) {
  if (!detail) return null;

  return (
    <>
      <button
        type="button"
        className="health-detail-scrim"
        aria-label="Close selected sales support detail"
        onClick={onClose}
      />
      <aside className="health-selected-detail support-selected-detail" aria-label="Sales support detail">
        <header>
          <div>
            <p>{detail.subtitle}</p>
            <h2>{detail.title}</h2>
          </div>
          <button type="button" onClick={onClose}>Close</button>
        </header>
        <div className="health-selected-detail-rows">
          {detail.rows.map((row, index) => (
            <div className="health-selected-detail-row" key={`${row.label}-${index}`}>
              <span>{row.label}</span>
              <strong>{row.value}</strong>
            </div>
          ))}
        </div>
        <section className="support-detail-message">
          <h3>{detail.messageLabel}</h3>
          <p>{detail.message}</p>
        </section>
        <a className="settings-primary-button support-detail-reply" href={detail.replyHref}>
          <Mail size={15} />
          Reply
        </a>
      </aside>
    </>
  );
}

export function SalesSupportView({
  data,
  loading,
  error,
  onBackHome,
  onDeleteQuote,
  projectId = null,
  userId = null,
}: {
  data: SalesSupportData;
  loading: boolean;
  error: string | null;
  onBackHome: () => void;
  onDeleteQuote: (quoteId: string) => Promise<void>;
  /** The project whose leads the pipeline shows, and who is using it. Without them there is no pipeline. */
  projectId?: string | null;
  userId?: string | null;
}) {
  const area = usePortalQueryValue("crm");
  const pipelineOpen = Boolean(area);
  const liveStore = useMemo(() => !crmPreview && projectId ? supabaseCrmStore(projectId) : null, [projectId]);
  const [previewStore, setPreviewStore] = useState<CrmStore | null>(null);
  useEffect(() => {
    if (!crmPreview) return;
    let current = true;
    void import("./crmFixtureStore").then(module => { if (current) setPreviewStore(module.previewCrmStore()); });
    return () => { current = false; };
  }, []);
  const crmStore = crmPreview ? previewStore : liveStore;
  // The tile's three counts. `null` is "not known": still loading, or the read failed. Never a zero.
  const [pipeline, setPipeline] = useState<{ store: CrmStore; summary: PipelineSummary } | null>(null);
  useEffect(() => {
    if (!crmStore || pipelineOpen) return;
    let current = true;
    const read = () => void crmStore.summary().then(
      summary => { if (current) setPipeline({ store: crmStore, summary }); },
      () => { if (current) setPipeline(null); },
    );
    read();
    const stop = crmStore.subscribe(read);
    return () => { current = false; stop(); };
  }, [crmStore, pipelineOpen]);
  const counts = pipeline && pipeline.store === crmStore ? pipeline.summary : null;
  const openPipeline = () => setPortalQuery({ crm: "pipeline", lead: null }, { push: true });
  const closePipeline = () => { setPortalQuery({ crm: null, lead: null }, { push: true }); window.scrollTo?.(0, 0); };
  const [selectedDetail, setSelectedDetail] = useState<SupportSelectedDetail | null>(null);
  const [deletingQuoteId, setDeletingQuoteId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deletingRef = useRef(false);

  async function deleteQuote(quote: QuoteRequestRow) {
    if (deletingRef.current || !window.confirm(`Delete the quote request from ${quote.name} and its conversation? This cannot be undone.`)) return;
    deletingRef.current = true;
    setDeletingQuoteId(quote.id);
    setDeleteError(null);
    try {
      await onDeleteQuote(quote.id);
      setSelectedDetail(null);
    } catch (err) {
      setDeleteError(errorMessage(err));
    } finally {
      deletingRef.current = false;
      setDeletingQuoteId(null);
    }
  }

  const [retrying, setRetrying] = useState<string | null>(null);
  const [retryResults, setRetryResults] = useState<Record<string, {sent: boolean; message: string}>>({});
  async function retrySalesEmail(quote: QuoteRequestRow) {
    if (retrying) return;
    setRetrying(quote.id);
    let sent = false;
    let message = "Not confirmed";
    try {
      const {data: result, error} = await supabase.functions.invoke("submit-quote", {body:{action:"retry_sales_email", requestId:quote.id}});
      sent = !error && result?.ok === true && !result.warning;
      if (sent) message = "Email sent";
    } catch {
      message = "Email service not reached";
    } finally {
      setRetryResults(previous => ({...previous, [quote.id]:{sent,message}}));
      setRetrying(null);
    }
  }

  const supportThreads = data.threads.filter((item) => item.request_type !== "quote" && item.source !== "quote");
  const messagesByThread = useMemo(() => {
    const messages = new Map<string, SupportMessageRow>();
    data.messages
      .slice()
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .forEach((message) => {
        if (!messages.has(message.thread_id)) messages.set(message.thread_id, message);
      });
    return messages;
  }, [data.messages]);
  const openQuotes = data.quotes.filter((item) => item.status !== "closed" && item.status !== "won" && item.status !== "lost");
  const openThreads = supportThreads.filter((item) => item.status !== "closed" && item.status !== "won" && item.status !== "lost");
  const newItems = [
    ...data.quotes.filter((item) => (item.status ?? "new") === "new"),
    ...supportThreads.filter((item) => item.status === "new"),
  ];
  const latestUpdated = [
    ...data.quotes.map((item) => item.updated_at ?? item.created_at),
    ...supportThreads.map((item) => item.last_message_at ?? item.updated_at ?? item.created_at),
  ]
    .filter(Boolean)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] ?? null;

  function selectQuote(quote: QuoteRequestRow) {
    setSelectedDetail({
      title: quote.application,
      subtitle: "Quote",
      messageLabel: "Message",
      message: supportDetailValue(quote.message),
      replyHref: mailtoUrl(quote.email, `ExactH2O quote: ${quote.application}`),
      rows: [
        { label: "Customer", value: supportDetailValue(quote.name) },
        { label: "Email", value: supportDetailValue(quote.email) },
        { label: "Phone", value: supportDetailValue(quote.phone) },
        { label: "Organization", value: supportDetailValue(quote.organization) },
        { label: "Application", value: supportDetailValue(quote.application) },
        { label: "Timeline", value: supportDetailValue(quote.timeline) },
        { label: "Submitted", value: formatSettingsTimestamp(quote.created_at) },
        { label: "Sales email", value: quote.notification_status === "sent" ? "Sent" : supportDetailValue(quote.notification_status) },
        ...(quote.notification_status === "failed" ? [{ label: "Delivery detail", value: supportDetailValue(quote.notification_error) }] : []),
        { label: "Updated", value: formatSettingsTimestamp(quote.updated_at) },
        { label: "Status", value: supportStatusLabel(quote.status ?? "new") },
        { label: "Priority", value: supportStatusLabel(quote.priority ?? "normal") },
      ],
    });
  }

  function selectThread(thread: SupportThreadRow) {
    const message = messagesByThread.get(thread.id);
    setSelectedDetail({
      title: thread.subject,
      subtitle: "Email",
      messageLabel: "Message",
      message: supportDetailValue(message?.body_text ?? thread.last_message_preview),
      replyHref: mailtoUrl(thread.customer_email, thread.subject),
      rows: [
        { label: "Customer", value: supportDetailValue(thread.customer_name) },
        { label: "Email", value: supportDetailValue(thread.customer_email) },
        { label: "Phone", value: supportDetailValue(thread.customer_phone) },
        { label: "Organization", value: supportDetailValue(thread.customer_organization) },
        { label: "Type", value: supportRequestTypeLabel(thread.request_type) },
        { label: "Source", value: supportStatusLabel(thread.source) },
        { label: "Status", value: supportStatusLabel(thread.status) },
        { label: "Priority", value: supportStatusLabel(thread.priority) },
        { label: "Created", value: formatSettingsTimestamp(thread.created_at) },
        { label: "Last message", value: formatSettingsTimestamp(thread.last_message_at) },
        { label: "Last from", value: supportDetailValue(thread.last_message_from_email ?? message?.from_email) },
        { label: "Message subject", value: supportDetailValue(message?.subject ?? thread.last_message_subject) },
        { label: "Thread ID", value: thread.id },
      ],
    });
  }

  if ((area === "prospects" || area === "grants") && liveStore && projectId && userId) {
    return <Suspense fallback={<p role="status">Loading…</p>}>
      <ResearchView key={area} area={area} projectId={projectId} userId={userId} store={liveStore} onBack={closePipeline} />
    </Suspense>;
  }
  if (pipelineOpen && (PipelinePreview || (liveStore && userId))) {
    return <Suspense fallback={<p role="status">Loading sales pipeline…</p>}>
      {PipelinePreview ? <PipelinePreview onBack={closePipeline} />
        : <SalesPipelineView store={liveStore!} userId={userId!} onBack={closePipeline} allowAsOf={import.meta.env.DEV} />}
    </Suspense>;
  }

  const reply = (email: string, subject: string) => <a href={mailtoUrl(email, subject)}>Reply</a>;
  return (
    <section className="sales-support-main px-admin-page" aria-label="Sales and support">
      <SalesSupportDetailDrawer detail={selectedDetail} onClose={() => setSelectedDetail(null)} />
      <PortalHomeButton onClick={onBackHome} />
      <header className="px-admin-head">
        <h1 className="px-title">Sales &amp; support</h1>
        <p role="status">{loading ? "Loading…" : [`${openQuotes.length} open ${openQuotes.length === 1 ? "quote" : "quotes"}`, `${openThreads.length} open ${openThreads.length === 1 ? "email" : "emails"}`,
          `${newItems.length} new`, latestUpdated ? `Updated ${formatSettingsTimestamp(latestUpdated)}` : null].filter(Boolean).join(" · ")}</p>
      </header>

      <div className="px-admin-tiles">
      {crmStore ? <button type="button" className="px-admin-tile" onClick={openPipeline} aria-label="Open sales pipeline">
        <span className="px-admin-tile-head"><strong>Sales pipeline</strong><ArrowRight size={16} aria-hidden="true" /></span>
        <span className="px-admin-stats">
          <span><strong>{counts ? counts.openLeads : "—"}</strong><span>Open leads</span></span>
          <span><strong>{counts ? counts.dueNow : "—"}</strong><span>Due now</span></span>
          <span><strong>{counts ? counts.quotesSent : "—"}</strong><span>Quotes sent</span></span>
        </span>
      </button> : null}

      {liveStore && userId ? (["prospects", "grants"] as const).map(key =>
        <button key={key} type="button" className="px-admin-tile"
          onClick={() => setPortalQuery({ crm: key, lead: null }, { push: true })}>
          <span className="px-admin-tile-head"><strong>{key === "prospects" ? "Prospects" : "Grant proposals"}</strong><ArrowRight size={16} aria-hidden="true" /></span>
          <span className="px-section-label">{key === "prospects" ? "Contacts, funding and research" : "Inclusions, submissions and awards"}</span>
        </button>) : null}
      </div>
      {deleteError || error ? (
        <div className="banner error">
          <AlertTriangle size={18} />
          {deleteError || error}
        </div>
      ) : null}

      <section aria-label="Quotes">
        <h2 className="px-section-label">Quotes · {data.quotes.length}</h2>
        <div className="px-table-wrap px-quiet-table"><table className="px-table">
          <thead><tr><th>Application</th><th>Customer</th><th>Organization</th><th>Submitted</th><th>Status</th><th aria-label="Actions" /></tr></thead>
          <tbody>{data.quotes.length ? data.quotes.map((quote) => {
            const failed = quote.notification_status === "failed" && !retryResults[quote.id]?.sent;
            return <tr key={quote.id}>
              <td><button type="button" className="px-admin-open" onClick={() => selectQuote(quote)}>{quote.application}</button><small>{supportExcerpt(quote.message)}</small></td>
              <td>{quote.name}<small>{quote.email}</small></td>
              <td>{quote.organization || "—"}</td>
              <td>{formatSettingsTimestamp(quote.created_at)}</td>
              <td>{supportStatusLabel(quote.status ?? "new")}{failed ? <small className="is-fault">Email failed</small> : null}
                {retryResults[quote.id] ? <small role="status">{retryResults[quote.id].message}</small> : null}
                {failed ? <button type="button" className="px-admin-retry" disabled={Boolean(retrying)} onClick={() => void retrySalesEmail(quote)}>{retrying === quote.id ? "Retrying…" : "Retry email"}</button> : null}</td>
              <td className="px-admin-actions">
                {reply(quote.email, `ExactH2O quote: ${quote.application}`)}
                <button type="button" disabled={deletingQuoteId !== null} onClick={() => void deleteQuote(quote)} aria-label={`Delete quote request from ${quote.name}`}>
                  {deletingQuoteId === quote.id ? "Deleting…" : "Delete"}</button>
              </td>
            </tr>;
          }) : <tr><td colSpan={6}>None</td></tr>}</tbody>
        </table></div>
      </section>

      <section aria-label="Emails">
        <h2 className="px-section-label">Emails · {supportThreads.length}</h2>
        <div className="px-table-wrap px-quiet-table"><table className="px-table">
          <thead><tr><th>Subject</th><th>Customer</th><th>Organization</th><th>Last message</th><th>Status</th><th aria-label="Actions" /></tr></thead>
          <tbody>{supportThreads.length ? supportThreads.map((thread) => <tr key={thread.id}>
            <td><button type="button" className="px-admin-open" onClick={() => selectThread(thread)}>{thread.subject}</button>
              <small>{thread.last_message_preview ? supportExcerpt(thread.last_message_preview) : `${supportRequestTypeLabel(thread.request_type)} · ${thread.source === "email" ? "Email" : "Website"}`}</small></td>
            <td>{thread.customer_name || thread.customer_email}{thread.customer_name ? <small>{thread.customer_email}</small> : null}</td>
            <td>{thread.customer_organization || "—"}</td>
            <td>{formatSettingsTimestamp(thread.last_message_at)}</td>
            <td>{supportStatusLabel(thread.status)}</td>
            <td className="px-admin-actions">{reply(thread.customer_email, thread.subject)}</td>
          </tr>) : <tr><td colSpan={6}>None</td></tr>}</tbody>
        </table></div>
      </section>
    </section>
  );
}
