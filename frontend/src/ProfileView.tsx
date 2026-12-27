import { FormEvent, useEffect, useState } from "react";
import { ArrowLeft, LogOut, Sparkles } from "lucide-react";
import { apiRequest } from "./api";

type Profile = {
  user_id: string;
  name: string;
  email: string;
  city: string | null;
  address: string | null;
  lat:number|null;
  lng:number|null;
  diet: "veg" | "nonveg" | "jain" | "eggetarian";
  allergens: string[];
  budget: number | null;
  budget_configured: boolean;
};

type Props = { api: string; onBack: () => void; onLogout: () => void; onSaved: (profile: Profile) => void };
const allergenOptions = [
  ["peanut", "Peanuts"], ["milk", "Milk"], ["dairy", "Dairy"], ["gluten", "Gluten"],
  ["soy", "Soy"], ["egg", "Eggs"], ["shellfish", "Shellfish"], ["tree_nut", "Tree nuts"]
];

export default function ProfileView({ api, onBack, onLogout, onSaved }: Props) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [form, setForm] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    apiRequest(api, "/api/profile").then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load your profile.");
      setProfile(result);
      setForm({ ...result, allergens: [...result.allergens], budget: result.budget });
    }).catch(reason => setError(reason instanceof Error ? reason.message : "Could not load your profile."))
      .finally(() => setLoading(false));
  }, [api]);

  function update<K extends keyof Profile>(key: K, value: Profile[K]) {
    setForm(current => current ? { ...current, [key]: value } : current);
    setMessage("");
    setError("");
  }

  function toggleAllergen(value: string) {
    if (!form) return;
    update("allergens", form.allergens.includes(value)
      ? form.allergens.filter(item => item !== value)
      : [...form.allergens, value]);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setMessage("");
    setError("");
    try {
      const response = await apiRequest(api, "/api/profile", {
        method: "PUT",
        body: JSON.stringify({
          name: form.name,
          email: form.email,
          city: form.city,
          address: form.address,
          lat: form.lat ?? null,
          lng: form.lng ?? null,
          diet: form.diet,
          allergens: form.allergens,
          budget: form.budget === null || String(form.budget).trim() === "" ? null : Number(form.budget)
        })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save your profile.");
      setProfile(result);
      setForm({ ...result, allergens: [...result.allergens] });
      onSaved(result);
      setMessage("Your profile has been saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save your profile.");
    } finally {
      setSaving(false);
    }
  }

  function cancel() {
    if (profile) setForm({ ...profile, allergens: [...profile.allergens] });
    setMessage("");
    setError("");
    onBack();
  }

  if (loading) return <main className="profile-page"><div className="profile-card">Loading profile...</div></main>;
  if (!form) return <main className="profile-page"><div className="profile-card"><p className="form-error">{error}</p><button className="secondary-button" onClick={onBack}>Back to Genie</button></div></main>;

  return <main className="profile-page">
    <header className="profile-topbar"><div className="auth-brand"><span><Sparkles size={20}/></span><strong>Twiggy Genie</strong></div><div className="profile-top-actions"><button className="secondary-button" onClick={onBack}><ArrowLeft size={16}/> Back to chat</button><button className="secondary-button" onClick={onLogout}><LogOut size={16}/> Log out</button></div></header>
    <section className="profile-card">
      <h1>Your profile</h1>
      <p>Personalize food recommendations and delivery details.</p>
      <form onSubmit={save}>
        <div className="profile-fields">
          <label>Full name<input required minLength={2} maxLength={100} value={form.name} onChange={event => update("name", event.target.value)}/></label>
          <label>Email<input type="email" required maxLength={254} value={form.email} onChange={event => update("email", event.target.value)}/></label>
          <label>City<input maxLength={100} value={form.city || ""} onChange={event => update("city", event.target.value)}/></label>
          <label>Default food budget (₹)<input type="number" min="1" max="1000000" step="1" placeholder="No default limit" value={form.budget ?? ""} onChange={event => update("budget", event.target.value === "" ? null : Number(event.target.value))}/><small>Leave blank to have no default budget.</small></label>
          <label className="address-field">Delivery address<textarea maxLength={300} value={form.address || ""} onChange={event => update("address", event.target.value)}/></label>
          <label>Latitude (optional)<input type="number" min="-90" max="90" step="any" value={form.lat ?? ""} onChange={event => update("lat",event.target.value===""?null:Number(event.target.value))}/></label>
          <label>Longitude (optional)<input type="number" min="-180" max="180" step="any" value={form.lng ?? ""} onChange={event => update("lng",event.target.value===""?null:Number(event.target.value))}/></label>
          <label>Dietary preference<select value={form.diet} onChange={event => update("diet", event.target.value as Profile["diet"])}>
            <option value="veg">Vegetarian</option><option value="nonveg">Non-vegetarian</option>
            <option value="jain">Jain</option><option value="eggetarian">Eggetarian</option>
          </select></label>
        </div>
        <p className="location-help">Exact coordinates give more precise delivery availability and ETA. If left blank, Twiggy Genie uses an approximate city-center location derived from its restaurant dataset.</p>
        <fieldset className="allergen-fieldset"><legend>Allergens to avoid</legend><div className="allergen-options">
          {allergenOptions.map(([value, label]) => <label key={value}><input type="checkbox" checked={form.allergens.includes(value)} onChange={() => toggleAllergen(value)}/>{label}</label>)}
        </div></fieldset>
        {message && <div className="form-success" role="status">{message}</div>}
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="profile-actions"><button type="button" className="secondary-button" onClick={cancel}>Cancel</button><button className="primary-button" disabled={saving}>{saving ? "Saving..." : "Save changes"}</button></div>
      </form>
    </section>
  </main>;
}
