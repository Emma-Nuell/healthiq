import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Play, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, downloadCsv, json, withQuery } from "./api.ts";
import { benchmarkDate, formatDate, formatNumber, patientName, sampleStart, testCodes } from "./format.ts";
import { usePager } from "./paging.ts";
import type { Page } from "./paging.ts";
import { Notice, PageHeading, Pagination, Panel, QueryFeedback, Table } from "./ui.tsx";

type Comparison = "=" | ">" | ">=" | "<" | "<=";
type RuleKind = "latestLab" | "age" | "dateOfBirth" | "sex" | "missedAppointment" | "noVisitWithin";
type DateWindow = { start: string; end: string };
type Expression =
  | { kind: "group"; operator: "AND" | "OR"; rules: Expression[] }
  | { kind: "latestLab"; testCode: string; operator: Comparison; value: number; window?: DateWindow }
  | { kind: "age"; operator: Comparison; value: number }
  | { kind: "dateOfBirth"; operator: Comparison; value: string }
  | { kind: "sex"; operator: "="; value: string }
  | { kind: "missedAppointment"; window?: DateWindow }
  | { kind: "noVisitWithin"; days: number };
type DraftRule = {
  id: string; kind: RuleKind; operator: Comparison; value: string; testCode: string; days: string;
  dateFiltered: boolean; start: string; end: string;
};
type DraftGroup = { id: string; kind: "group"; operator: "AND" | "OR"; rules: DraftNode[] };
type DraftNode = DraftRule | DraftGroup;
type CohortRun = { id: number; definitionId: number; referenceDate: string; count: number };
type CohortPatient = { patientId: number; firstName: string | null; lastName: string | null; dateOfBirth: string | null };
const labels: Record<RuleKind, string> = {
  latestLab: "Latest lab result", age: "Age", dateOfBirth: "Date of birth", sex: "Sex",
  missedAppointment: "Missed appointment", noVisitWithin: "No recent visit",
};
const comparisonOptions: [Comparison, string][] = [
  ["=", "Equal to"], [">", "Greater than"], [">=", "At least"], ["<", "Less than"], ["<=", "At most"],
];

function newRule(kind: RuleKind = "latestLab", id: string = crypto.randomUUID()): DraftRule {
  const defaults: Record<RuleKind, string> = {
    latestLab: "8", age: "18", dateOfBirth: "2000-01-01", sex: "F", missedAppointment: "", noVisitWithin: "",
  };
  return { id, kind, operator: ">=", value: defaults[kind], testCode: "HBA1C", days: "120",
    dateFiltered: false, start: sampleStart, end: benchmarkDate };
}

function newGroup(): DraftGroup {
  return { id: crypto.randomUUID(), kind: "group", operator: "AND", rules: [newRule()] };
}

function toExpression(node: DraftNode): Expression {
  if (node.kind === "group") return { kind: "group", operator: node.operator, rules: node.rules.map(toExpression) };
  const { kind, operator, testCode, value, days, dateFiltered, start, end } = node;
  const window = dateFiltered ? { start, end } : undefined;
  switch (kind) {
    case "latestLab": return { kind, testCode, operator, value: Number(value), window };
    case "age": return { kind, operator, value: Number(value) };
    case "dateOfBirth": return { kind, operator, value };
    case "sex": return { kind, operator: "=", value };
    case "missedAppointment": return { kind, window };
    case "noVisitWithin": return { kind, days: Number(days) };
  }
}

function fromExpression(expression: Expression): DraftNode {
  if (expression.kind === "group") {
    return { id: crypto.randomUUID(), kind: "group", operator: expression.operator, rules: expression.rules.map(fromExpression) };
  }
  const draft = newRule(expression.kind);
  if ("operator" in expression) draft.operator = expression.operator;
  if ("value" in expression) draft.value = String(expression.value);
  if ("testCode" in expression) draft.testCode = expression.testCode;
  if ("days" in expression) draft.days = String(expression.days);
  if ("window" in expression && expression.window) {
    draft.dateFiltered = true;
    Object.assign(draft, expression.window);
  }
  return draft;
}

function RuleEditor({ rule, change, remove }: {
  rule: DraftRule; change: (rule: DraftRule) => void; remove?: () => void;
}) {
  const compare = rule.kind === "latestLab" || rule.kind === "age" || rule.kind === "dateOfBirth";
  const dates = rule.kind === "latestLab" || rule.kind === "missedAppointment";
  return <div className="cohort-rule">
    <div className="rule-fields">
      <label>Condition<select value={rule.kind} onChange={(event) => change(newRule(event.target.value as RuleKind, rule.id))}>
        {Object.entries(labels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
      </select></label>
      {rule.kind === "latestLab" && <label>Test code<select value={rule.testCode} onChange={(event) => change({ ...rule, testCode: event.target.value })}>
        {testCodes.map((code) => <option key={code}>{code}</option>)}</select></label>}
      {compare && <label>Comparison<select value={rule.operator} onChange={(event) => change({ ...rule, operator: event.target.value as Comparison })}>
        {comparisonOptions.map(([operator, label]) => <option key={operator} value={operator}>{label}</option>)}</select></label>}
      {rule.kind === "dateOfBirth" && <label>Birth date<input required type="date" value={rule.value} onChange={(event) => change({ ...rule, value: event.target.value })} /></label>}
      {(rule.kind === "latestLab" || rule.kind === "age") && <label>{rule.kind === "age" ? "Years" : "Value"}
        <input required type="number" step={rule.kind === "age" ? "1" : "any"} min={rule.kind === "age" ? 0 : undefined}
          value={rule.value} onChange={(event) => change({ ...rule, value: event.target.value })} /></label>}
      {rule.kind === "sex" && <label>Source value<input required maxLength={32} value={rule.value} onChange={(event) => change({ ...rule, value: event.target.value })} /></label>}
      {rule.kind === "noVisitWithin" && <label>Lookback days<input required type="number" min="0" step="1" value={rule.days}
        onChange={(event) => change({ ...rule, days: event.target.value })} /></label>}
      {remove && <button type="button" className="icon-button" aria-label="Remove condition" onClick={remove}><Trash2 size={16} /></button>}
    </div>
    {dates && <div className="rule-date-row">
      <label className="check-label"><input type="checkbox" checked={rule.dateFiltered}
        onChange={(event) => change({ ...rule, dateFiltered: event.target.checked })} /> Limit to a date window</label>
      {rule.dateFiltered && <>
        <label>Start date<input type="date" required value={rule.start} onChange={(event) => change({ ...rule, start: event.target.value })} /></label>
        <label>End date<input type="date" required value={rule.end} onChange={(event) => change({ ...rule, end: event.target.value })} /></label>
      </>}
    </div>}
  </div>;
}

function GroupEditor({ group, change, depth = 1, remove }: {
  group: DraftGroup; change: (group: DraftGroup) => void; depth?: number; remove?: () => void;
}) {
  const replace = (id: string, node: DraftNode) => change({ ...group, rules: group.rules.map((item) => item.id === id ? node : item) });
  const append = (node: DraftNode) => change({ ...group, rules: [...group.rules, node] });
  return <fieldset className="rule-group">
    <legend>{depth === 1 ? "Match rules" : "Nested group"}</legend>
    <div className="group-head">
      <label className="inline-label">Match<select value={group.operator} onChange={(event) => change({ ...group, operator: event.target.value as "AND" | "OR" })}>
        <option value="AND">All (AND)</option><option value="OR">Any (OR)</option></select></label>
      {remove && <button type="button" onClick={remove}><Trash2 size={15} /> Remove group</button>}
    </div>
    {group.rules.map((node) => {
      const removeChild = group.rules.length > 1 ? () => change({ ...group, rules: group.rules.filter((item) => item.id !== node.id) }) : undefined;
      return node.kind === "group" ? <GroupEditor key={node.id} group={node} change={(next) => replace(node.id, next)} depth={depth + 1}
        remove={removeChild} /> : <RuleEditor key={node.id} rule={node} change={(next) => replace(node.id, next)} remove={removeChild} />;
    })}
    <div className="button-row group-actions">
      {depth < 8 && <button type="button" onClick={() => append(newRule())}><Plus size={15} /> Add condition</button>}
      {depth < 7 && <button type="button" onClick={() => append(newGroup())}><Plus size={15} /> Add group</button>}
    </div>
  </fieldset>;
}

function CohortResults({ run }: { run: CohortRun }) {
  const pager = usePager();
  const result = useQuery({
    queryKey: ["cohort-results", run.id, pager.after],
    queryFn: ({ signal }) => api<Page<CohortPatient>>(withQuery(`/cohorts/${run.id}/results`, { after: pager.after, limit: 20 }), { signal }),
  });
  const csv = useMutation({ mutationFn: () => downloadCsv(`/cohorts/${run.id}/export`, `cohort-${run.id}.csv`) });
  return <Panel title={`${formatNumber(run.count)} matching patient${run.count === 1 ? "" : "s"}`}
    action={<button disabled={csv.isPending} onClick={() => csv.mutate()}><Download size={16} /> Export CSV</button>}>
    <p className="muted">Execution #{run.id} · Definition #{run.definitionId} · Reference {formatDate(run.referenceDate)}</p>
    <Notice error={csv.error} />
    <QueryFeedback pending={result.isPending} error={result.error} retry={result.refetch}
      empty={result.data && !result.data.items.length ? "No patients matched this execution." : undefined}>
      <Table columns={["HealthIQ ID", "Patient", "Date of birth"]}>{result.data?.items.map((patient) => <tr key={patient.patientId}>
        <td><Link to={`/patients/${patient.patientId}`}>#{patient.patientId}</Link></td>
        <td>{patientName(patient.firstName, patient.lastName)}</td><td>{formatDate(patient.dateOfBirth)}</td>
      </tr>)}</Table>
    </QueryFeedback>
    <Pagination pager={pager} next={result.data?.nextCursor} />
  </Panel>;
}

export function Cohorts() {
  const [name, setName] = useState("Lab cohort");
  const [group, setGroup] = useState(newGroup);
  const [definition, setDefinition] = useState("");
  const [run, setRun] = useState<CohortRun>();
  const [notice, setNotice] = useState("");
  const execute = useMutation({
    mutationFn: (input: { name: string; expression: Expression } | { definitionId: number }) =>
      api<CohortRun>("/cohorts/execute", json("POST", input)),
    onSuccess: (result) => { setRun(result); setDefinition(String(result.definitionId)); setNotice(`Execution #${result.id} saved.`); },
  });
  const load = useMutation({
    mutationFn: (id: string) => api<{ name: string; expression: Expression }>(`/cohorts/definitions/${id}`),
    onSuccess: (data) => {
      const node = fromExpression(data.expression);
      setName(data.name);
      setGroup(node.kind === "group" ? node : { ...newGroup(), rules: [node] });
      setNotice(`Loaded definition #${definition}.`);
    },
  });
  const validDefinition = /^[1-9]\d*$/.test(definition) && Number.isSafeInteger(Number(definition));
  return <>
    <PageHeading title="Cohort builder" description="Combine conditions and save a reproducible patient list." />
    <Panel title="Saved definitions">
      <form className="filters" onSubmit={(event) => { event.preventDefault(); if (validDefinition) load.mutate(definition); }}>
        <label>Definition ID<input inputMode="numeric" placeholder="Enter definition ID" value={definition} onChange={(event) => setDefinition(event.target.value)} /></label>
        <button type="submit" disabled={!validDefinition || load.isPending}>Load definition</button>
        <button type="button" disabled={!validDefinition || execute.isPending} onClick={() => execute.mutate({ definitionId: Number(definition) })}>Run saved definition</button>
      </form>
      <Notice error={load.error} />
    </Panel>
    <Panel title="Build an expression">
      <form className="stack-form" onSubmit={(event) => { event.preventDefault(); execute.mutate({ name, expression: toExpression(group) }); }}>
        <label>Cohort name<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <GroupEditor group={group} change={setGroup} />
        <div className="button-row"><button type="submit" className="button-primary" disabled={execute.isPending}>
          <Play size={15} /> {execute.isPending ? "Executing…" : "Save and run"}
        </button></div>
      </form>
      <Notice error={execute.error}>{notice}</Notice>
    </Panel>
    {run && <CohortResults key={run.id} run={run} />}
  </>;
}
