import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, json, withQuery } from "./api.ts";
import { formatDate, testCodes } from "./format.ts";
import { usePager } from "./paging.ts";
import type { Page } from "./paging.ts";
import { Notice, PageHeading, Pagination, Panel, QueryFeedback, Status, Table } from "./ui.tsx";

type Alert = {
  id: number; patientId: number; ruleName: string; testCode: string; operator: string; threshold: number;
  triggerDate: string; windowStart: string; matchCount: number; status: string;
  acknowledgedAt: string | null; acknowledgedBy: number | null;
  evidence: { observationId: string; observedAt: string; value: number }[];
};

function MonitoringForm({ onSaved }: { onSaved: (notice: string) => void }) {
  const [draft, setDraft] = useState({ name: "", testCode: "HGB", operator: ">=", threshold: "11", minimumMatches: "2", windowDays: "7" });
  const create = useMutation({
    mutationFn: () => api<{ id: number }>("/monitoring/rules", json("POST", {
      ...draft, threshold: Number(draft.threshold), minimumMatches: Number(draft.minimumMatches), windowDays: Number(draft.windowDays),
    })),
    onSuccess: ({ id }) => { onSaved(`Rule #${id} saved. Refresh queued.`); setDraft({ ...draft, name: "" }); },
  });
  return <Panel><details>
    <summary className="panel-summary">Create a simulation rule</summary>
    <form className="filters monitoring-form" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
      <label>Rule name<input required maxLength={120} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Test code<select value={draft.testCode} onChange={(event) => setDraft({ ...draft, testCode: event.target.value })}>
        {testCodes.map((code) => <option key={code}>{code}</option>)}</select></label>
      <label>Comparison<select value={draft.operator} onChange={(event) => setDraft({ ...draft, operator: event.target.value })}>
        <option value=">=">At least</option><option value="<=">At most</option></select></label>
      <label>Value<input required type="number" step="any" value={draft.threshold}
        onChange={(event) => setDraft({ ...draft, threshold: event.target.value })} /></label>
      <label>Minimum matches<input required type="number" min="1" step="1" value={draft.minimumMatches}
        onChange={(event) => setDraft({ ...draft, minimumMatches: event.target.value })} /></label>
      <label>Window days<input required type="number" min="1" step="1" value={draft.windowDays}
        onChange={(event) => setDraft({ ...draft, windowDays: event.target.value })} /></label>
      <button type="submit" className="button-primary" disabled={create.isPending}>{create.isPending ? "Saving…" : "Create rule"}</button>
    </form>
    <Notice error={create.error} />
  </details></Panel>;
}

export function Alerts({ canReview }: { canReview: boolean }) {
  const [draft, setDraft] = useState({ status: "open", patientId: "" });
  const [filters, setFilters] = useState(draft);
  const [notice, setNotice] = useState("");
  const pager = usePager();
  const client = useQueryClient();
  const alerts = useQuery({
    queryKey: ["alerts", filters, pager.after],
    queryFn: ({ signal }) => api<Page<Alert>>(withQuery("/alerts", { ...filters, after: pager.after, limit: 15 }), { signal }),
  });
  const acknowledge = useMutation({
    mutationFn: (id: number) => api(`/alerts/${id}`, json("PATCH", { status: "acknowledged" })),
    onSuccess: (_, id) => { setNotice(`Alert #${id} acknowledged.`); pager.reset(); void client.invalidateQueries({ queryKey: ["alerts"] }); },
  });
  return <>
    <PageHeading title="Monitoring alerts" description="Inspect the observations that triggered a simulation rule."
      action={<span className="tag">Simulation only</span>} />
    <Panel className="filter-panel">
      <form className="filters" onSubmit={(event) => { event.preventDefault(); pager.reset(); setFilters(draft); }}>
        <label>Status<select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })}>
          <option value="open">Open</option><option value="acknowledged">Acknowledged</option><option value="">All statuses</option>
        </select></label>
        <label>HealthIQ ID<input inputMode="numeric" pattern="[1-9][0-9]*" placeholder="Any patient" value={draft.patientId}
          onChange={(event) => setDraft({ ...draft, patientId: event.target.value })} /></label>
        <button type="submit" className="button-primary">Apply filters</button>
        <button type="button" onClick={() => { void alerts.refetch(); }}>Refresh</button>
      </form>
    </Panel>
    {canReview && <MonitoringForm onSaved={setNotice} />}
    <Notice error={acknowledge.error}>{notice}</Notice>
    <Panel title="Alert queue">
      <QueryFeedback pending={alerts.isPending} error={alerts.error} retry={alerts.refetch}
        empty={alerts.data && !alerts.data.items.length ? "No alerts match the selected filters." : undefined}>
        <Table columns={["Rule", "Patient", "Trigger date", "Evidence", "Status"]}>
          {alerts.data?.items.map((item) => <tr key={item.id}>
            <td><strong>{item.ruleName}</strong><span className="cell-meta">{item.testCode} {item.operator} {item.threshold}</span></td>
            <td><Link to={`/patients/${item.patientId}`}>#{item.patientId}</Link></td>
            <td>{formatDate(item.triggerDate)}</td><td><details><summary>{item.matchCount} qualifying result{item.matchCount === 1 ? "" : "s"}</summary>
              <span className="cell-meta">Window starts {formatDate(item.windowStart)}</span>
              <ul className="evidence-list">{item.evidence.map((fact) => <li key={fact.observationId}>
                {fact.value} · {formatDate(fact.observedAt)}<span className="cell-meta">{fact.observationId}</span></li>)}</ul>
            </details></td>
            <td><Status value={item.status} />{item.acknowledgedAt && <span className="cell-meta">
              {formatDate(item.acknowledgedAt)} · Account #{item.acknowledgedBy}</span>}
              {canReview && item.status === "open" && <div className="cell-action"><button disabled={acknowledge.isPending}
                onClick={() => acknowledge.mutate(item.id)}>Acknowledge</button></div>}</td>
          </tr>)}
        </Table>
      </QueryFeedback>
      <Pagination pager={pager} next={alerts.data?.nextCursor} />
    </Panel>
  </>;
}
