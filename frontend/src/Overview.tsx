import { useQuery } from "@tanstack/react-query";
import { Activity, Building2, CalendarDays, ClipboardList, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { api, withQuery } from "./api.ts";
import { benchmarkDate, formatDate, formatNumber, sampleStart } from "./format.ts";
import { usePager } from "./paging.ts";
import type { Page } from "./paging.ts";
import { PageHeading, Pagination, Panel, QueryFeedback, Table } from "./ui.tsx";

type Facility = {
  facilityId: string; facilityName: string; encounters: number; observations: number; appointments: number;
  missedAppointments: number; reportingDays: number; daysInWindow: number;
};
type Trend = { date: string; encounters: number; observations: number; missedAppointments: number };
const defaultFilters = { start: sampleStart, end: benchmarkDate, facilityId: "" };
const seriesLabels = { observations: "Accepted observations", encounters: "Encounters", missedAppointments: "Missed appointments" };

export function Overview() {
  const [draft, setDraft] = useState(defaultFilters);
  const [applied, setApplied] = useState(defaultFilters);
  const [series, setSeries] = useState<keyof typeof seriesLabels>("observations");
  const facilitiesPager = usePager();
  const trendsPager = usePager();
  const facilities = useQuery({
    queryKey: ["facilities", applied, facilitiesPager.after],
    queryFn: ({ signal }) => api<Page<Facility>>(withQuery("/analytics/facilities",
      { ...applied, after: facilitiesPager.after, limit: 30 }), { signal }),
  });
  const trends = useQuery({
    queryKey: ["trends", applied, trendsPager.after],
    queryFn: ({ signal }) => api<Page<Trend>>(withQuery("/analytics/trends", { ...applied, after: trendsPager.after, limit: 20 }), { signal }),
  });
  const refresh = useQuery({
    queryKey: ["refresh-status"],
    queryFn: ({ signal }) => api<{ pending: number; failed: number }>("/analytics/refresh-status", { signal }),
    refetchInterval: 12_000,
  });
  const rows = facilities.data?.items ?? [];
  const days = trends.data?.items ?? [];
  const ceiling = Math.max(1, ...days.map((day) => day[series]));
  const total = (field: "observations" | "encounters" | "missedAppointments") => rows.reduce((sum, row) => sum + row[field], 0);
  const metrics = [
    { title: "Accepted observations", value: total("observations"), icon: Activity, color: "blue" },
    { title: "Encounters", value: total("encounters"), icon: ClipboardList, color: "green" },
    { title: "Missed appointments", value: total("missedAppointments"), icon: CalendarDays, color: "orange" },
    { title: "Reporting facilities", value: rows.filter((row) => row.reportingDays > 0).length, icon: Building2, color: "purple" },
  ];

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setApplied({ ...draft, facilityId: draft.facilityId.trim() });
    facilitiesPager.reset();
    trendsPager.reset();
  }

  return <>
    <PageHeading title="Population overview" description="Facility activity and reporting across the selected period."
      action={<button onClick={() => { void facilities.refetch(); void trends.refetch(); void refresh.refetch(); }}><RefreshCw size={16} /> Refresh</button>} />
    <Panel className="filter-panel">
      <form className="filters" onSubmit={apply}>
        <label>Start date<input type="date" required value={draft.start} onChange={(event) => setDraft({ ...draft, start: event.target.value })} /></label>
        <label>End date<input type="date" required max={benchmarkDate} value={draft.end} onChange={(event) => setDraft({ ...draft, end: event.target.value })} /></label>
        <label>Facility ID<input placeholder="All facilities" value={draft.facilityId} onChange={(event) => setDraft({ ...draft, facilityId: event.target.value })} /></label>
        <button type="submit" className="button-primary">Apply filters</button>
      </form>
    </Panel>
    <div className="metric-grid" aria-label="Totals for the facilities on this page">
      {metrics.map(({ title, value, icon: Icon, color }) => <section className="panel metric" key={title}>
        <div className={`metric-icon metric-${color}`}><Icon size={20} /></div>
        <div><p>{title}</p><strong>{facilities.data ? formatNumber(value) : "—"}</strong></div>
      </section>)}
    </div>
    {(refresh.data?.pending || refresh.data?.failed) ? <div className="data-status" role="status">
      {refresh.data.pending} refreshes pending · {refresh.data.failed} failed
    </div> : null}
    <Panel title="Daily activity" className="chart-panel" action={<label className="inline-label">Indicator
      <select value={series} onChange={(event) => setSeries(event.target.value as keyof typeof seriesLabels)}>
        {Object.entries(seriesLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>}>
      <QueryFeedback pending={trends.isPending} error={trends.error} retry={trends.refetch}
        empty={trends.data && !days.length ? "No daily activity for this filter." : undefined}>
        {days.length > 0 && <p className="muted">{formatDate(days[0].date)} – {formatDate(days.at(-1)?.date)}</p>}
        <div className="chart" role="img" aria-label={seriesLabels[series] + ". " + days.map((day) => `${formatDate(day.date)}: ${day[series]}`).join(", ")}>
          <span className="chart-ceiling">{formatNumber(ceiling)}</span>
          <div className="chart-plot">
            {days.map((day) => <div className="bar-column" title={`${formatDate(day.date)} · ${formatNumber(day[series])}`} key={day.date}>
              <span className="chart-bar" style={{ height: `${100 * day[series] / ceiling}%` }} />
            </div>)}
          </div>
          <span className="chart-zero">0</span>
        </div>
      </QueryFeedback>
      <Pagination pager={trendsPager} next={trends.data?.nextCursor} />
    </Panel>
    <Panel title="Facility comparison" action={facilities.data?.nextCursor != null ? <span className="muted">Totals reflect this page</span> : undefined}>
      <QueryFeedback pending={facilities.isPending} error={facilities.error} retry={facilities.refetch}
        empty={facilities.data && !rows.length ? "No facilities match this filter." : undefined}>
        <Table columns={["Facility", "Observations", "Encounters", "Appointments", "Missed", "Reporting days"]}>
          {rows.map((row) => <tr key={row.facilityId}><td><strong>{row.facilityName}</strong><span className="cell-meta">{row.facilityId}</span></td>
            <td>{formatNumber(row.observations)}</td><td>{formatNumber(row.encounters)}</td>
            <td>{formatNumber(row.appointments)}</td><td>{formatNumber(row.missedAppointments)}</td>
            <td>{formatNumber(row.reportingDays)} / {formatNumber(row.daysInWindow)}</td></tr>)}
        </Table>
      </QueryFeedback>
      <Pagination pager={facilitiesPager} next={facilities.data?.nextCursor} />
    </Panel>
  </>;
}
