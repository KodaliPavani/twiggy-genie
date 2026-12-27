import { FormEvent, useState } from "react";
import { Sparkles } from "lucide-react";
import { apiRequest } from "./api";

type Props = { api: string; onAuthenticated: () => Promise<boolean> };

export default function AuthView({ api, onAuthenticated }: Props) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (mode === "signup" && password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const response = await apiRequest(api, `/api/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify(mode === "signup"
          ? { name, email, password, confirm_password: confirmPassword, city, address }
          : { email, password })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Authentication failed.");
      if (!await onAuthenticated()) throw new Error("Could not verify the authenticated session.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Authentication failed.");
    } finally {
      setLoading(false);
    }
  }

  return <main className="auth-page">
    <section className="auth-card">
      <div className="auth-brand"><span><Sparkles size={20}/></span><strong>Twiggy Genie</strong></div>
      <h1>{mode === "login" ? "Welcome back" : "Create your account"}</h1>
      <p>{mode === "login" ? "Sign in to continue to your food assistant." : "Your profile keeps recommendations and delivery details personal."}</p>
      <form onSubmit={submit}>
        {mode === "signup" && <>
          <label>Full name<input autoComplete="name" required minLength={2} maxLength={100} value={name} onChange={event => setName(event.target.value)}/></label>
          <label>City<input autoComplete="address-level2" required maxLength={100} value={city} onChange={event => setCity(event.target.value)}/></label>
          <label>Delivery address<textarea autoComplete="street-address" required minLength={5} maxLength={300} value={address} onChange={event => setAddress(event.target.value)}/></label>
        </>}
        <label>Email<input type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)}/></label>
        <label>Password<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={8} maxLength={128} value={password} onChange={event => setPassword(event.target.value)}/></label>
        {mode === "signup" && <label>Confirm password<input type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)}/></label>}
        {error && <div className="form-error" role="alert">{error}</div>}
        <button className="primary-button" disabled={loading}>{loading ? "Please wait..." : mode === "login" ? "Log in" : "Create account"}</button>
      </form>
      <div className="auth-switch">
        {mode === "login" ? "New to Twiggy Genie?" : "Already have an account?"}
        <button onClick={() => { setError(""); setMode(mode === "login" ? "signup" : "login"); }}>
          {mode === "login" ? "Sign up" : "Log in"}
        </button>
      </div>
    </section>
  </main>;
}
