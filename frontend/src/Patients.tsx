import { queryOptions, useQuery } from "@tanstack/react-query";
import { Activity, Pill, Search } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api, withQuery } from "./api.ts";
import { benchmarkDate, formatDate, formatNumber, medicationCodes, patientName, sampleStart, titleCase } from "./format.ts";
import { usePager } from "./paging.ts";
import type { Cursor, Page } from "./paging.ts";
import { PageHeading, Pagination, Panel, QueryFeedback } from "./ui.tsx";

type Patient = { patientId: number; firstName: string | null; lastName: string | null; dateOfBirth: string | null; facilityIds: string[] };
type TimelineEvent = {
  eventId: string; eventType: string; eventDate: string; facilityId: string; facilityName: string;
  patientSourceId: string; receivedAt: string | null; sourceFileId: number; sourceRecordOrdinal: number | null;
  details: Record<string, string | number | null>;
};
const blank = { name: "", id: "", facilityId: "" };
const timelinePageSize = 20;

function timelineOptions(patientId: string, cursor?: Cursor) {
  return queryOptions({
    queryKey: ["timeline", patientId, cursor],
    queryFn: ({ signal }) => api<Page<TimelineEvent> & { patientId: number }>(
      withQuery(`/patients/${patientId}/timeline`, { cursor, limit: timelinePageSize }), { signal }),
  });
}

function eventDescription(event: TimelineEvent) {
  const value = event.details;
  if (event.eventType === "observation") return `${value.testCode} · ${value.value} ${value.unit}`;
  if (event.eventType === "dispense") return `${value.medicationCode} · ${value.daysSupply} days supplied`;
  return titleCase(String(value.type ?? value.status ?? event.eventType).toLowerCase());
}

function PatientOverview({ page }: { page: Page<TimelineEvent> }) {
  const groups = [
    { label: "Latest visit", events: page.items.filter((event) => event.eventType === "encounter").slice(0, 1) },
    { label: "Recent lab and vital results", events: page.items.filter((event) => event.eventType === "observation").slice(0, 3) },
    { label: "Recent medication dispenses", events: page.items.filter((event) => event.eventType === "dispense").slice(0, 2) },
  ];
  const hasOlderRecords = page.nextCursor !== null;
  return <section className="patient-overview" aria-labelledby="patient-overview-heading">
    <h3 id="patient-overview-heading">Patient overview</h3>
    {hasOlderRecords && <p className="muted">Based on the {timelinePageSize} most recent timeline events.</p>}
    <div className="patient-overview-grid">
      {groups.map(({ label, events }) => <div key={label} className="patient-overview-group">
        <h4>{label}</h4>
        {events.length ? <ul>
          {events.map((event) => <li key={event.eventId}>
            <strong>{eventDescription(event)}</strong>
            <span><time dateTime={event.eventDate}>{formatDate(event.eventDate)}</time> · {event.facilityName}</span>
          </li>)}
        </ul> : <p className="muted">{hasOlderRecords ? "None in recent events" : "None recorded"}</p>}
      </div>)}
    </div>
  </section>;
}

function Coverage({ patientId }: { patientId: string }) {
  const [draft, setDraft] = useState({ medicationCode: medicationCodes[0], start: sampleStart, end: benchmarkDate });
  const [applied, setApplied] = useState<typeof draft>();
  const result = useQuery({
    queryKey: ["coverage", patientId, applied], enabled: Boolean(applied),
    queryFn: ({ signal }) => api<{ coveredDays: number; medicationCode: string }>(
      withQuery(`/patients/${patientId}/medication-coverage`, applied ?? {}), { signal }),
  });
  return <details className="coverage">
    <summary><Pill size={17} /> Medication coverage</summary>
    <form className="filters" onSubmit={(event) => { event.preventDefault(); setApplied(draft); }}>
      <label>Medication<select value={draft.medicationCode} onChange={(event) => setDraft({ ...draft, medicationCode: event.target.value })}>
        {medicationCodes.map((code) => <option key={code}>{code}</option>)}
      </select></label>
      <label>Start date<input required type="date" value={draft.start} onChange={(event) => setDraft({ ...draft, start: event.target.value })} /></label>
      <label>End date<input required type="date" value={draft.end} onChange={(event) => setDraft({ ...draft, end: event.target.value })} /></label>
      <button type="submit">Calculate</button>
    </form>
    {applied && <QueryFeedback pending={result.isPending} error={result.error} retry={result.refetch}>
      {result.data && <p className="coverage-result"><strong>{formatNumber(result.data.coveredDays)}</strong> unique covered days · {result.data.medicationCode}</p>}
    </QueryFeedback>}
  </details>;
}

function Timeline({ patientId, patient }: { patientId: string; patient?: Patient }) {
  const pager = usePager();
  const profile = useQuery({
    queryKey: ["patient", patientId], enabled: !patient && /^[1-9]\d*$/.test(patientId),
    queryFn: ({ signal }) => api<Page<Patient>>(withQuery("/patients", { id: patientId, limit: 1 }), { signal }),
  });
  const firstPage = useQuery(timelineOptions(patientId));
  const olderPage = useQuery({ ...timelineOptions(patientId, pager.after), enabled: pager.canGoBack });
  const result = pager.canGoBack ? olderPage : firstPage;
  const display = patient ?? profile.data?.items[0];
  const title = display ? patientName(display.firstName, display.lastName) : "Patient timeline";
  return <Panel title={title} action={firstPage.data && <span className="muted">HealthIQ #{firstPage.data.patientId}</span>}>
    {display && <p className="patient-context">Born {formatDate(display.dateOfBirth)} · {display.facilityIds.join(", ") || "No linked facilities"}</p>}
    {firstPage.data && firstPage.data.items.length > 0 && <PatientOverview page={firstPage.data} />}
    {display && <h3>Patient timeline</h3>}
    <QueryFeedback pending={result.isPending} error={result.error} retry={result.refetch}
      empty={result.data && !result.data.items.length ? "This patient has no recorded events." : undefined}>
      <ol className="timeline">
        {result.data?.items.map((event) => <li key={`${event.eventType}:${event.eventId}`}>
          <span className={`timeline-icon event-${event.eventType}`}><Activity size={17} /></span>
          <div>
            <div className="event-heading"><strong>{eventDescription(event)}</strong><time dateTime={event.eventDate}>{formatDate(event.eventDate)}</time></div>
            <p>{titleCase(event.eventType)} · {event.facilityName}</p>
            <details><summary>Source details</summary>
              <dl className="facts">
                <div><dt>Record ID</dt><dd>{event.eventId}</dd></div>
                <div><dt>Source patient</dt><dd>{event.patientSourceId}</dd></div>
                <div><dt>Received</dt><dd>{formatDate(event.receivedAt)}</dd></div>
                <div><dt>Import file</dt><dd>#{event.sourceFileId}{event.sourceRecordOrdinal == null ? "" : ` · Row ${event.sourceRecordOrdinal}`}</dd></div>
              </dl>
            </details>
          </div>
        </li>)}
      </ol>
    </QueryFeedback>
    <Pagination pager={pager} next={result.data?.nextCursor} />
    {result.data && <Coverage patientId={patientId} />}
  </Panel>;
}

export function Patients() {
  const { patientId } = useParams();
  const [draft, setDraft] = useState(blank);
  const [applied, setApplied] = useState(blank);
  const pager = usePager();
  const result = useQuery({
    queryKey: ["patients", applied, pager.after],
    queryFn: ({ signal }) => api<Page<Patient>>(withQuery("/patients", { ...applied, after: pager.after, limit: 20 }), { signal }),
  });
  const patient = result.data?.items.find((item) => String(item.patientId) === patientId);
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    pager.reset();
    setApplied({ id: draft.id.trim(), name: draft.name.trim(), facilityId: draft.facilityId.trim() });
  }
  return <>
    <PageHeading title="Patients" description="Find a patient and review their history across facilities." />
    <Panel className="filter-panel">
      <form className="filters" onSubmit={apply}>
        <label>Patient name<input placeholder="Search by name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>HealthIQ ID<input inputMode="numeric" pattern="[0-9]+" placeholder="Any ID" value={draft.id} onChange={(event) => setDraft({ ...draft, id: event.target.value })} /></label>
        <label>Facility ID<input placeholder="All facilities" value={draft.facilityId} onChange={(event) => setDraft({ ...draft, facilityId: event.target.value })} /></label>
        <button type="submit" className="button-primary"><Search size={16} /> Search</button>
      </form>
    </Panel>
    <div className="master-detail">
      <Panel title="Patient directory">
        <QueryFeedback pending={result.isPending} error={result.error} retry={result.refetch}
          empty={result.data && !result.data.items.length ? "No patients match this search." : undefined}>
          <ul className="record-list">{result.data?.items.map((item) => <li key={item.patientId}>
            <Link to={`/patients/${item.patientId}`} className={String(item.patientId) === patientId ? "selected" : ""}>
              <strong>{patientName(item.firstName, item.lastName)}</strong>
              <span>#{item.patientId} · {item.facilityIds.join(", ") || "No facilities"}</span>
            </Link>
          </li>)}</ul>
        </QueryFeedback>
        <Pagination pager={pager} next={result.data?.nextCursor} />
      </Panel>
      {patientId ? <Timeline key={patientId} patientId={patientId} patient={patient} /> :
        <Panel title="Patient timeline"><QueryFeedback empty="Select a patient to view their timeline." /></Panel>}
    </div>
  </>;
}
