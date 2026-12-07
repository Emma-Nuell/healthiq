import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { Bell, CloudUpload, FlaskConical, GitMerge, LayoutDashboard, LogOut, Settings2, UsersRound, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import { BrowserRouter, NavLink, Navigate, Route, Routes } from "react-router-dom";
import { Accounts } from "./Accounts.tsx";
import { Alerts } from "./Alerts.tsx";
import { restoreSession, signOut, useSession } from "./api.ts";
import type { Role } from "./api.ts";
import { AuthPage, Brand } from "./AuthPage.tsx";
import { Cohorts } from "./Cohorts.tsx";
import { Imports } from "./Imports.tsx";
import { Matches } from "./Matches.tsx";
import { Overview } from "./Overview.tsx";
import { Patients } from "./Patients.tsx";
import { Notice, PageHeading, Panel, QueryFeedback } from "./ui.tsx";

const navigation = [
  { to: "/", label: "Overview", icon: LayoutDashboard },
  { to: "/patients", label: "Patients", icon: UsersRound },
  { to: "/cohorts", label: "Cohorts", icon: Workflow },
  { to: "/matches", label: "Match review", icon: GitMerge },
  { to: "/imports", label: "Imports & jobs", icon: CloudUpload },
  { to: "/alerts", label: "Alerts", icon: Bell },
];

function AccessNote({ title, permission }: { title: string; permission: string }) {
  return <>
    <PageHeading title={title} description={`This page requires ${permission} permission.`} />
    <Panel><QueryFeedback empty="An account administrator can grant access." /></Panel>
  </>;
}

function WorkspaceLayout({ id, roles }: { id: number; roles: Role[] }) {
  const logout = useMutation({ mutationFn: signOut });
  const isReviewer = roles.includes("reviewer");
  const isImportAdmin = roles.includes("import_admin");
  const isAccountAdmin = roles.includes("account_admin");
  return <div className="workspace">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <aside className="sidebar">
        <NavLink to="/" className="brand-link" aria-label="HealthIQ overview"><Brand /></NavLink>
        <nav aria-label="Workspace">
          {navigation.map(({ to, label, icon: Icon }) => <NavLink key={to} to={to} end={to === "/"}>
            <Icon size={18} /> <span>{label}</span>
          </NavLink>)}
          {isAccountAdmin && <NavLink to="/accounts"><Settings2 size={18} /> <span>Account access</span></NavLink>}
        </nav>
      </aside>
      <div className="workspace-body">
        <header className="topbar">
          <span className="workspace-label"><FlaskConical size={17} /> Synthetic data</span>
          <div className="account-header"><span>Account #{id}</span>
            <button onClick={() => logout.mutate()} disabled={logout.isPending}><LogOut size={16} />
              <span>{logout.isPending ? "Signing out…" : "Sign out"}</span></button>
          </div>
        </header>
        <main id="main-content" className="main-content">
          <Notice error={logout.error} />
          <Routes>
            <Route path="/" element={<Overview />} />
            <Route path="/patients/:patientId?" element={<Patients />} />
            <Route path="/cohorts" element={<Cohorts />} />
            <Route path="/matches" element={isReviewer ? <Matches /> : <AccessNote title="Match review" permission="reviewer" />} />
            <Route path="/imports" element={isImportAdmin ? <Imports /> : <AccessNote title="Imports and jobs" permission="import administrator" />} />
            <Route path="/alerts" element={<Alerts canReview={isReviewer} />} />
            <Route path="/accounts" element={isAccountAdmin ? <Accounts /> : <AccessNote title="Account access" permission="account administrator" />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
  </div>;
}

function Workspace({ id, roles }: { id: number; roles: Role[] }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 8000 } } }));
  return <QueryClientProvider client={client}><WorkspaceLayout id={id} roles={roles} /></QueryClientProvider>;
}

function App() {
  const { session, restoring, error } = useSession();
  useEffect(() => { void restoreSession(); }, []);
  return <BrowserRouter><Routes>
    <Route path="/accept-invite" element={<AuthPage invitation />} />
    <Route path="*" element={restoring ? <main className="session-loading"><QueryFeedback pending /></main>
      : session ? <Workspace key={session.account.id} id={session.account.id} roles={session.account.roles} />
        : <AuthPage setupError={error} />} />
  </Routes></BrowserRouter>;
}

export default App;
