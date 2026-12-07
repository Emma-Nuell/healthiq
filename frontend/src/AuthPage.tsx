import { Activity, ShieldCheck } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { acceptInvite, signIn } from "./api.ts";
import { Notice } from "./ui.tsx";

export function Brand() {
  return <div className="brand"><span className="brand-icon"><Activity size={23} /></span><span>Health<span className="brand-iq">IQ</span></span></div>;
}

export function AuthPage({ invitation = false, setupError }: { invitation?: boolean; setupError?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [accepted, setAccepted] = useState(false);
  const token = invitation ? new URLSearchParams(window.location.hash.slice(1)).get("token") : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setPending(true);
    try {
      if (invitation) {
        await acceptInvite(token ?? "", password);
        window.history.replaceState(null, "", window.location.pathname);
        setAccepted(true);
      } else {
        await signIn(email, password);
      }
      setPassword("");
    } catch (failure) { setError(failure); }
    finally { setPending(false); }
  }

  return <main className="auth-layout">
    <section className="auth-aside">
      <Brand />
      <div className="auth-aside-copy">
        <div className="auth-aside-icon"><Activity size={32} /></div>
        <h1>Facility reporting and review</h1>
        <p>Review patient histories and monitor reporting across facilities.</p>
      </div>
      <p className="auth-aside-footer"><ShieldCheck size={17} /> Synthetic data workspace</p>
    </section>
    <section className="auth-content">
      <div className="auth-form-shell">
        <h2>{invitation ? "Accept your invitation" : "Sign in to HealthIQ"}</h2>
        <p>{invitation ? "Set a password for your named account." : "Use your named account to open the reporting workspace."}</p>
        <Notice error={error ?? (setupError ? new Error(setupError) : undefined)} />
        {accepted ? <>
          <Notice>Account created. You can now sign in.</Notice>
          <Link to="/" className="button button-primary">Continue to sign in</Link>
        </> : invitation && !token ? <>
          <Notice error={new Error("Open the full invitation link from your administrator.")} />
          <Link to="/" className="button">Back to sign in</Link>
        </> : <form className="stack-form" onSubmit={submit}>
          {!invitation && <label>Email address<input required type="email" autoComplete="username"
            value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>}
          <label>Password<input required type="password" minLength={invitation ? 12 : undefined}
            autoComplete={invitation ? "new-password" : "current-password"} value={password}
            onChange={(event) => setPassword(event.target.value)} /></label>
          <button className="button-primary" type="submit" disabled={pending}>
            {pending ? "Please wait…" : invitation ? "Create account" : "Sign in"}
          </button>
        </form>}
      </div>
    </section>
  </main>;
}
