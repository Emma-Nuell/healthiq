import { AlertCircle, Inbox, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { errorMessage } from "./api.ts";
import { titleCase } from "./format.ts";
import type { Cursor, usePager } from "./paging.ts";

export function PageHeading({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <header className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>{action}</header>;
}

export function Panel({ title, action, children, className = "" }: {
  title?: string; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return <section className={`panel ${className}`}>
    {(title || action) && <div className="panel-heading">{title && <h2>{title}</h2>}{action}</div>}
    {children}
  </section>;
}

export function QueryFeedback({ pending, error, empty, retry, children }: {
  pending?: boolean; error?: unknown; empty?: string; retry?: () => unknown; children?: ReactNode;
}) {
  if (pending) return <div className="feedback" role="status"><LoaderCircle className="spin" size={20} /> Loading…</div>;
  if (error) return <div className="feedback error-feedback" role="alert">
    <AlertCircle size={20} /><span>{errorMessage(error)}</span>{retry && <button onClick={() => retry()}>Retry</button>}
  </div>;
  if (empty) return <div className="feedback"><Inbox size={22} />{empty}</div>;
  return children;
}

export function Notice({ error, children }: { error?: unknown; children?: ReactNode }) {
  if (error) return <p className="notice notice-error" role="alert"><AlertCircle size={17} />{errorMessage(error)}</p>;
  return children ? <p className="notice" role="status">{children}</p> : null;
}

export function Status({ value }: { value: string }) {
  return <span className={`status status-${value}`}>{titleCase(value)}</span>;
}

export function Pagination({ pager, next }: { pager: ReturnType<typeof usePager>; next?: Cursor | null }) {
  if (!pager.canGoBack && next == null) return null;
  return <div className="pagination" aria-label="Pagination">
    <button disabled={!pager.canGoBack} onClick={pager.previous}>Previous</button>
    <button disabled={next == null} onClick={() => { if (next != null) pager.next(next); }}>Next</button>
  </div>;
}

export function Table({ columns, children }: { columns: string[]; children: ReactNode }) {
  return <div className="table-scroll"><table>
    <thead><tr>{columns.map((column) => <th scope="col" key={column}>{column}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>;
}
