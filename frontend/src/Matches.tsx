import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScanLine } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, json, withQuery } from "./api.ts";
import { formatDate, formatNumber, patientName, titleCase } from "./format.ts";
import { usePager } from "./paging.ts";
import type { Page } from "./paging.ts";
import { Notice, PageHeading, Pagination, Panel, QueryFeedback, Status, Table } from "./ui.tsx";

type CandidatePatient = { id: string; patientId: number; firstName: string | null; lastName: string | null; dateOfBirth: string | null; facilityName: string };
type Candidate = {
  id: number; score: number; priority: string; status: string; reason: string | null;
  leftPatient: CandidatePatient; rightPatient: CandidatePatient;
  evidence: { name: { firstNamePoints: number; lastNamePoints: number }; birthDate: string; birthDatePoints: number; contactMatch: boolean; contactPoints: number };
};
type MatchRun = { id: number; status: string; compared: number; eligible: number; failureCode: string | null };

function CandidateName({ patient }: { patient: CandidatePatient }) {
  return <><Link to={`/patients/${patient.patientId}`}><strong>{patientName(patient.firstName, patient.lastName)}</strong></Link>
    <span className="cell-meta">{patient.facilityName} · {patient.id}</span>
    <span className="cell-meta">Born {formatDate(patient.dateOfBirth)}</span></>;
}

function Review({ candidate, onDecision }: { candidate: Candidate; onDecision: (message: string) => void }) {
  const [reason, setReason] = useState("");
  const decision = useMutation({
    mutationFn: (choice: string) => api(`/patients/match-candidates/${candidate.id}`, json("PATCH", { decision: choice, reason })),
    onSuccess: (_, choice) => onDecision(choice === "confirm" ? "Patient link confirmed." : "Candidate rejected."),
  });
  if (candidate.status !== "pending") return <p>{candidate.reason ?? "—"}</p>;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const control = (event.nativeEvent as SubmitEvent).submitter;
    if (control instanceof HTMLButtonElement && reason.trim()) decision.mutate(control.value);
  }
  return <form className="review-form" onSubmit={submit}>
    <label><span className="sr-only">Review reason for candidate {candidate.id}</span>
      <input required maxLength={1000} placeholder="Review reason" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
    <div className="button-row"><button type="submit" value="confirm" className="button-primary" disabled={decision.isPending}>Confirm link</button>
      <button type="submit" value="reject" disabled={decision.isPending}>Reject</button></div>
    <Notice error={decision.error} />
  </form>;
}

export function Matches() {
  const [status, setStatus] = useState("pending");
  const [runId, setRunId] = useState<number>();
  const [notice, setNotice] = useState("");
  const pager = usePager();
  const client = useQueryClient();
  const candidates = useQuery({
    queryKey: ["candidates", status, pager.after],
    queryFn: ({ signal }) => api<Page<Candidate>>(withQuery("/patients/match-candidates", { status, cursor: pager.after, limit: 12 }), { signal }),
  });
  const run = useQuery({
    queryKey: ["match-run", runId], enabled: runId !== undefined,
    queryFn: ({ signal }) => api<MatchRun>(`/patients/match-runs/${runId}`, { signal }),
    refetchInterval: (query) => ["succeeded", "failed"].includes(query.state.data?.status ?? "") ? false : 2200,
  });
  const scan = useMutation({
    mutationFn: () => api<{ id: number }>("/patients/match-runs", { method: "POST" }),
    onSuccess: ({ id }) => { setRunId(id); setNotice("Match scan queued."); },
  });
  return <>
    <PageHeading title="Match review" description="Review possible duplicate identities and record a decision."
      action={<button className="button-primary" disabled={scan.isPending || ["queued", "running"].includes(run.data?.status ?? "")} onClick={() => scan.mutate()}>
        <ScanLine size={16} /> {scan.isPending ? "Queueing…" : "Run match scan"}</button>} />
    <Notice error={scan.error ?? run.error}>{notice}</Notice>
    {run.data && <Panel title={`Scan #${run.data.id}`} action={<Status value={run.data.status} />}>
      <div className="inline-summary"><span>{formatNumber(run.data.compared)} pairs compared</span>
        <span>{formatNumber(run.data.eligible)} candidates eligible</span>{run.data.failureCode && <span>{run.data.failureCode}</span>}
        <button onClick={() => { pager.reset(); void client.invalidateQueries({ queryKey: ["candidates"] }); }}>Refresh candidates</button>
      </div>
    </Panel>}
    <Panel title="Review queue" action={<label className="inline-label">Status<select value={status} onChange={(event) => { setStatus(event.target.value); pager.reset(); }}>
      <option value="pending">Pending</option><option value="confirmed">Confirmed</option><option value="rejected">Rejected</option>
    </select></label>}>
      <QueryFeedback pending={candidates.isPending} error={candidates.error} retry={candidates.refetch}
        empty={candidates.data && !candidates.data.items.length ? `No ${status} candidates.` : undefined}>
        <Table columns={["First record", "Second record", "Evidence", "Decision"]}>
          {candidates.data?.items.map((candidate) => <tr key={candidate.id}>
            <td><CandidateName patient={candidate.leftPatient} /></td><td><CandidateName patient={candidate.rightPatient} /></td>
            <td><strong>{formatNumber(candidate.score)} points</strong>
              {candidate.priority === "dob_conflict" && <span className="cell-meta danger-text">Birth-date conflict</span>}
              <details><summary>Why this match?</summary>
                <div className="cell-meta">Names +{candidate.evidence.name.firstNamePoints + candidate.evidence.name.lastNamePoints}</div>
                <div className="cell-meta">Birth date {titleCase(candidate.evidence.birthDate)} ({candidate.evidence.birthDatePoints})</div>
                <div className="cell-meta">Contact {candidate.evidence.contactMatch ? "matches" : "unconfirmed"} (+{candidate.evidence.contactPoints})</div>
              </details>
            </td><td><Review candidate={candidate} onDecision={(message) => {
              setNotice(message); pager.reset(); void client.invalidateQueries({ queryKey: ["candidates"] });
              void client.invalidateQueries({ queryKey: ["patients"] });
              void client.invalidateQueries({ queryKey: ["timeline"] });
            }} /></td>
          </tr>)}
        </Table>
      </QueryFeedback>
      <Pagination pager={pager} next={candidates.data?.nextCursor} />
    </Panel>
  </>;
}
