import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api, json, restoreSession, useSession } from "./api.ts";
import { Notice, PageHeading, Panel } from "./ui.tsx";

export function Accounts() {
  const { session } = useSession();
  const [email, setEmail] = useState("");
  const [id, setId] = useState("");
  const [permission, setPermission] = useState("reviewer");
  const [grant, setGrant] = useState("grant");
  const invite = useMutation({
    mutationFn: () => api<{ invitationUrl: string }>("/auth/invitations", json("POST", { email })),
  });
  const update = useMutation({
    mutationFn: () => api(`/auth/accounts/${id}/permissions`, json("PATCH", { [permission]: grant === "grant" })),
    onSuccess: () => {
      if (Number(id) === session?.account.id) void restoreSession();
    },
  });
  return <>
    <PageHeading title="Account access" description="Create invitation links and manage account permissions." />
    <Panel title="Invite a user">
      <form className="filters" onSubmit={(event) => { event.preventDefault(); invite.mutate(); }}>
        <label>Email address<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <button className="button-primary" type="submit" disabled={invite.isPending}>Create invitation</button>
      </form>
      <Notice error={invite.error}>{invite.isSuccess ? "Invitation created. Share the link within 24 hours." : undefined}</Notice>
      {invite.data && <label>Invitation link<input readOnly value={invite.data.invitationUrl} onFocus={(event) => event.target.select()} /></label>}
    </Panel>
    <Panel title="Change permissions">
      <form className="filters" onSubmit={(event) => { event.preventDefault(); update.mutate(); }}>
        <label>Account ID<input required inputMode="numeric" pattern="[1-9][0-9]*" value={id} onChange={(event) => setId(event.target.value)} /></label>
        <label>Permission<select value={permission} onChange={(event) => setPermission(event.target.value)}>
          <option value="reviewer">Reviewer</option><option value="importAdmin">Import administrator</option></select></label>
        <label>Action<select value={grant} onChange={(event) => setGrant(event.target.value)}>
          <option value="grant">Grant</option><option value="revoke">Revoke</option></select></label>
        <button type="submit" className="button-primary" disabled={update.isPending}>Save permission</button>
      </form>
      <Notice error={update.error}>{update.isSuccess ? "Permission updated. It is reflected after session renewal." : undefined}</Notice>
    </Panel>
  </>;
}
