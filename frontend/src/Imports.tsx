import { useMutation, useQuery } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useState } from "react";
import { api, withQuery } from "./api.ts";
import { formatNumber, titleCase } from "./format.ts";
import { usePager } from "./paging.ts";
import { Notice, PageHeading, Pagination, Panel, QueryFeedback, Status, Table } from "./ui.tsx";

const entities = ["facilities", "source_patients", "encounters", "observations", "medication_dispenses", "appointments"];
type ImportJob = {
  job_id: number; original_filename: string; entity: string; status: string; processed_rows: number;
  accepted_rows: number; inserted_rows: number; skipped_rows: number; rejected_rows: number;
  error_message: string | null; attempts: { attempt_number: number; started_at: string; outcome: string | null; error_code: string | null }[];
};
type ImportErrors = {
  items: { record_ordinal: number; source_record_id: string | null; error_code: string; message: string }[];
  next_after: number | null;
};

function JobDetails({ jobId }: { jobId: number }) {
  const pager = usePager();
  const job = useQuery({
    queryKey: ["job", jobId], queryFn: ({ signal }) => api<ImportJob>(`/jobs/${jobId}`, { signal }),
    refetchInterval: (query) => ["queued", "running"].includes(query.state.data?.status ?? "") ? 2200 : false,
  });
  const errors = useQuery({
    queryKey: ["import-errors", jobId, pager.after, job.data?.rejected_rows], enabled: Boolean(job.data?.rejected_rows),
    queryFn: ({ signal }) => api<ImportErrors>(withQuery(`/imports/${jobId}/errors`, { after: pager.after, limit: 20 }), { signal }),
  });
  const data = job.data;
  return <Panel title={`Job #${jobId}`} action={data && <Status value={data.status} />}>
    <QueryFeedback pending={job.isPending} error={job.error} retry={job.refetch}>
      {data && <>
        <p className="record-title"><strong>{data.original_filename}</strong> · {titleCase(data.entity)}</p>
        <div className="job-counts">{[
          ["Processed", data.processed_rows], ["Accepted", data.accepted_rows], ["Inserted", data.inserted_rows],
          ["Skipped", data.skipped_rows], ["Rejected", data.rejected_rows],
        ].map(([label, value]) => <div key={label}><span>{label}</span><strong>{formatNumber(Number(value))}</strong></div>)}</div>
        <Notice error={data.error_message ? new Error(data.error_message) : undefined} />
        <h3>Attempt history</h3>
        <QueryFeedback empty={!data.attempts.length ? "The worker has not claimed this job yet." : undefined}>
          <Table columns={["Attempt", "Started (UTC)", "Outcome", "Error"]}>
            {data.attempts.map((attempt) => <tr key={attempt.attempt_number}><td>{attempt.attempt_number}</td>
              <td>{attempt.started_at}</td><td><Status value={attempt.outcome ?? "running"} /></td><td>{attempt.error_code ?? "—"}</td></tr>)}
          </Table>
        </QueryFeedback>
        <h3>Rejected rows</h3>
        {!data.rejected_rows ? <QueryFeedback empty="No rejected rows have been recorded." /> :
          <QueryFeedback pending={errors.isPending} error={errors.error} retry={errors.refetch}
            empty={errors.data && !errors.data.items.length ? "No rejected rows on this page." : undefined}>
            <Table columns={["Row", "Source ID", "Reason", "Details"]}>
              {errors.data?.items.map((row) => <tr key={row.record_ordinal}><td>{row.record_ordinal}</td>
                <td>{row.source_record_id ?? "—"}</td><td><code>{row.error_code}</code></td><td>{row.message}</td></tr>)}
            </Table>
          </QueryFeedback>}
        <Pagination pager={pager} next={errors.data?.next_after} />
      </>}
    </QueryFeedback>
  </Panel>;
}

export function Imports() {
  const [source, setSource] = useState("");
  const [entity, setEntity] = useState(entities[0]);
  const [file, setFile] = useState<File>();
  const [jobInput, setJobInput] = useState("");
  const [jobId, setJobId] = useState<number>();
  const [notice, setNotice] = useState("");
  const upload = useMutation({
    mutationFn: (uploadFile: File) => {
      const extension = uploadFile.name.split(".").at(-1)?.toLowerCase();
      if (extension !== "csv" && extension !== "json") throw new Error("Choose a .csv or .json file.");
      return api<{ id: number; reused: boolean }>(withQuery("/imports", { source: source.trim(), entity }), {
        method: "POST", headers: { "Content-Type": extension === "csv" ? "text/csv" : "application/json", "X-File-Name": uploadFile.name },
        body: uploadFile,
      });
    },
    onSuccess: ({ id, reused }) => { setJobId(id); setJobInput(String(id)); setNotice(reused ? `Opened existing job #${id}.` : `Job #${id} queued.`); },
  });
  return <>
    <PageHeading title="Imports and jobs" description="Upload a source file and monitor processing, retries, and rejected rows." />
    <Panel title="Upload a source file">
      <form className="filters upload-form" onSubmit={(event) => { event.preventDefault(); if (file) upload.mutate(file); }}>
        <label>Source identifier<input required pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}" placeholder="Example: facility-a" value={source}
          onChange={(event) => setSource(event.target.value)} /></label>
        <label>Entity<select value={entity} onChange={(event) => setEntity(event.target.value)}>
          {entities.map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}</select></label>
        <label>CSV or JSON file<input required type="file" accept=".csv,.json,text/csv,application/json"
          onChange={(event) => setFile(event.target.files?.[0])} /></label>
        <button type="submit" className="button-primary" disabled={upload.isPending || !file}><Upload size={16} />{upload.isPending ? "Uploading…" : "Upload"}</button>
      </form>
      <Notice error={upload.error}>{notice}</Notice>
    </Panel>
    <Panel title="Find a job">
      <form className="filters" onSubmit={(event) => { event.preventDefault(); const id = Number(jobInput); if (Number.isSafeInteger(id) && id > 0) setJobId(id); }}>
        <label>Job ID<input required inputMode="numeric" pattern="[1-9][0-9]*" placeholder="Enter job ID" value={jobInput}
          onChange={(event) => setJobInput(event.target.value)} /></label>
        <button type="submit">Open job</button>
      </form>
    </Panel>
    {jobId && <JobDetails key={jobId} jobId={jobId} />}
  </>;
}
