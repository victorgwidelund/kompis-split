import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { Avatar } from "../../components/Avatar";
import { DialogHeader, Modal } from "../../components/Modal";
import type { Category, InvitationResult, Trip, User } from "../../types/models";
import { copyText, swishPaymentUrl } from "../../utils/browser";
import { formatDate, formatMoney, formatPercent, kronorToOre } from "../../utils/format";
import type { PaymentPreset } from "./TripPage";

export function InviteDialog({ open, tripId, onClose, notify }: { open: boolean; tripId: number; onClose: () => void; notify: (message: string) => void }) {
  const [invitation, setInvitation] = useState<InvitationResult | null>(null);
  const create = async () => { try { const payload = await api<{ invitation: InvitationResult }>(`/api/trips/${tripId}/invitations`, { method: "POST", body: {} }); setInvitation({ ...payload.invitation, path: new URL(payload.invitation.path, location.origin).href }); } catch (error) { notify(error instanceof Error ? error.message : "Kunde inte skapa inbjudan"); } };
  return <Modal open={open} onClose={onClose}><DialogHeader eyebrow="Dela gruppen" title="Bjud in till gruppen" onClose={onClose} /><p className="muted">Samma länk och QR-kod fungerar för hela gänget – dela den fritt, det behövs inte en ny per person. Gäller i 14 dagar och för upp till 20 personer.</p><button className="button primary wide" type="button" onClick={() => void create()}>Skapa säker inbjudan</button>{invitation && <div className="invite-output"><div className="invite-qr"><img src={invitation.qrDataUrl} alt="QR-kod för gruppens inbjudan" /><strong>Skanna för att gå med</strong><small>Öppna mobilkameran och rikta den mot koden. Fungerar för alla ni bjuder in.</small></div><label>Inbjudningslänk<input readOnly value={invitation.path} /></label><button className="button dark wide" onClick={() => void copyText(invitation.path).then(() => notify("Inbjudningslänken kopierades"))}>Kopiera länk</button>{invitation.expiresAt && <p className="muted">Gäller till {formatDate(invitation.expiresAt)} eller tills 20 personer har gått med.</p>}</div>}</Modal>;
}

export function PersonDialog({ open, trip, onClose, onSaved, notify }: { open: boolean; trip: Trip; onClose: () => void; onSaved: () => Promise<void>; notify: (message: string) => void }) {
  const [results, setResults] = useState<User[]>([]); const [heading, setHeading] = useState(""); const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [addedCount, setAddedCount] = useState(0); const [mode, setMode] = useState<"users" | "guest">("users");
  const searchTimer = useRef(0); const searchRequestId = useRef(0); const searchInputRef = useRef<HTMLInputElement>(null); const guestFormRef = useRef<HTMLFormElement>(null);
  const loadContacts = useCallback(() => api<{ contacts: User[] }>("/api/contacts").then((payload) => { setResults(payload.contacts); setHeading("Sparade kontakter"); }).catch((caught) => notify(caught instanceof Error ? caught.message : "Kunde inte läsa kontakter")), [notify]);
  useEffect(() => { if (!open) return; setAddedCount(0); setMode("users"); setError(""); void loadContacts(); }, [open, loadContacts]);
  const search = (query: string) => {
    window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => {
      const requestId = ++searchRequestId.current;
      const request = query.trim().length < 2 ? api<{ contacts: User[] }>("/api/contacts").then((p) => ({ users: p.contacts, heading: "Sparade kontakter" })) : api<{ users: User[] }>(`/api/users/search?q=${encodeURIComponent(query.trim())}`).then((p) => ({ users: p.users, heading: "Sökresultat" }));
      void request.then((payload) => { if (requestId !== searchRequestId.current) return; setResults(payload.users); setHeading(payload.heading); });
    }, 250);
  };
  const added = new Set(trip.participants.filter((participant) => !participant.removedAt).map((participant) => participant.userId).filter(Boolean)); const available = results.filter((user) => !added.has(user.id));
  // Deliberately does not close after a successful add -- adding a whole group one person at a
  // time used to mean reopening this dialog from scratch for every single friend. It now stays
  // open so the next search or guest entry is ready immediately; the user closes it when done.
  const add = async (body: Record<string, unknown>, success: string) => {
    if (busy) return; setBusy(true); setError("");
    try {
      await api(`/api/trips/${trip.id}/participants`, { method: "POST", body });
      await onSaved(); notify(success); setAddedCount((count) => count + 1);
      guestFormRef.current?.reset();
      if (searchInputRef.current) searchInputRef.current.value = "";
      await loadContacts();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Kunde inte lägga till personen"); }
    finally { setBusy(false); }
  };
  // The contact list used to live in a 220px scroll box nested inside the dialog's own scroll, which
  // was fiddly on a phone. Registered users and guests are now separate modes, so the list gets the
  // whole dialog and scrolls with it.
  return <Modal open={open} onClose={onClose}><DialogHeader eyebrow="Fyll på gänget" title="Lägg till vänner" onClose={onClose} /><p className="muted">Lägg till så många ni vill – dialogen stannar öppen mellan varje.{addedCount > 0 && ` ${addedCount} ${addedCount === 1 ? "person tillagd" : "personer tillagda"} hittills.`}</p>
    <div className="expense-filter person-mode" role="group" aria-label="Vem vill du lägga till?"><button type="button" className={mode === "users" ? "active" : ""} aria-pressed={mode === "users"} onClick={() => setMode("users")}>Registrerad användare</button><button type="button" className={mode === "guest" ? "active" : ""} aria-pressed={mode === "guest"} onClick={() => setMode("guest")}>Gäst utan konto</button></div>
    {mode === "users" ? <><label>Sök<input ref={searchInputRef} type="search" placeholder="Namn eller e-post" autoComplete="off" onChange={(event) => search(event.target.value)} /></label><div className="contact-results">{heading && <p className="result-heading">{heading}</p>}{available.length ? available.map((user, index) => <button className="contact-result" key={user.id} type="button" disabled={busy} onClick={() => void add({ userId: user.id }, `${user.name} lades till`)}><Avatar name={user.name} index={index} userId={user.id} /><span><strong>{user.name}</strong><small>{user.email}</small></span><b aria-hidden="true">＋</b></button>) : <small className="muted">Ingen tillgänglig användare hittades. Saknas personen? Lägg till hen som gäst.</small>}</div><p className="form-error" role="alert">{error}</p></>
      : <form className="nested-form" ref={guestFormRef} onSubmit={(event) => { event.preventDefault(); void add(Object.fromEntries(new FormData(event.currentTarget)), "Gästen lades till"); }}><label>Namn<input name="name" placeholder="Vännens namn" maxLength={60} required /></label><label>Swish-nummer<input name="swishPhone" inputMode="tel" placeholder="070 123 45 67" /><small>Valfritt. Behövs för förifylld Swish-betalning.</small></label><p className="form-error" role="alert">{error}</p><button className="button primary wide" type="submit" disabled={busy}>{busy ? "Lägger till…" : "＋ Lägg till gäst"}</button></form>}
    <button className="button ghost wide" type="button" onClick={onClose}>Klar</button></Modal>;
}

export function CategoryDialog({ open, categories, user, onClose, onChanged, notify }: { open: boolean; categories: Category[]; user: User; onClose: () => void; onChanged: (categories: Category[]) => void; notify: (message: string) => void }) {
  const [error, setError] = useState("");
  const create = async (event: React.FormEvent<HTMLFormElement>) => { event.preventDefault(); const form = event.currentTarget; setError(""); try { const payload = await api<{ categories: Category[] }>("/api/categories", { method: "POST", body: Object.fromEntries(new FormData(form)) }); onChanged(payload.categories); form.reset(); notify("Kategorin skapades"); } catch (caught) { setError(caught instanceof Error ? caught.message : "Kunde inte skapa kategorin"); } };
  const archive = async (category: Category) => { try { const payload = await api<{ categories: Category[] }>(`/api/categories/${category.id}`, { method: "PATCH", body: { archived: !category.archivedAt } }); onChanged(payload.categories); notify(category.archivedAt ? "Kategorin återställdes" : "Kategorin arkiverades"); } catch (caught) { notify(caught instanceof Error ? caught.message : "Kunde inte uppdatera kategorin"); } };
  return <Modal open={open} onClose={onClose}><DialogHeader eyebrow="Ordning på notan" title="Hantera kategorier" onClose={onClose} /><form className="category-create" onSubmit={create}><label className="emoji-field">Emoji<input name="emoji" maxLength={16} defaultValue="🧾" required /></label><label className="grow">Namn<input name="name" maxLength={40} placeholder="t.ex. Fika" required /></label><button className="button primary" type="submit">Lägg till</button><p className="form-error" role="alert">{error}</p></form><div className="category-list">{categories.map((category) => { const canChange = !category.isBuiltin && (user.isAdmin || category.createdBy === user.id); return <article className={`category-row${category.archivedAt ? " category-archived" : ""}`} key={category.id}><span className="category-icon">{category.emoji}</span><span><strong>{category.name}</strong><small>{category.isBuiltin ? "Standardkategori" : category.archivedAt ? "Arkiverad" : "Egen kategori"}</small></span>{canChange && <button className="button ghost small-button" onClick={() => void archive(category)}>{category.archivedAt ? "Återställ" : "Arkivera"}</button>}</article>; })}</div><p className="muted">Arkiverade kategorier ligger kvar på gamla utgifter men kan inte väljas för nya.</p></Modal>;
}

export function PaymentDialog({ open, trip, preset, onClose, onSaved }: { open: boolean; trip: Trip; preset: PaymentPreset | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const toText = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");
  const [amount, setAmount] = useState(preset && !preset.partial ? toText(preset.amountCents) : "");
  if (!preset) return null;
  const person = (id: number) => trip.participants.find((item) => item.id === id);
  const receiver = person(preset.toId);
  const amountCents = kronorToOre(amount);
  const remainingCents = preset.amountCents - amountCents;
  const swish = receiver?.swishPhone && amountCents > 0 ? swishPaymentUrl(receiver.swishPhone, amountCents, trip.name) : "";
  const submit = async (event: React.FormEvent<HTMLFormElement>) => { event.preventDefault(); if (busy) return; setError(""); setBusy(true); try { await api(`/api/trips/${trip.id}/payments`, { method: "POST", body: { ...Object.fromEntries(new FormData(event.currentTarget)), fromId: preset.fromId, toId: preset.toId } }); await onSaved(); onClose(); } catch (caught) { setError(caught instanceof Error ? caught.message : "Kunde inte registrera betalningen"); } finally { setBusy(false); } };
  return <Modal open={open} onClose={onClose}><form onSubmit={submit}><DialogHeader eyebrow={preset.partial ? "Betala det du kan" : "Betalningen skickad?"} title={preset.partial ? "Betala en del" : "Registrera betalning"} onClose={onClose} /><p className="payment-route">{person(preset.fromId)?.name || "Okänd"} → {receiver?.name || "Okänd"}</p>
    {preset.partial && <div className="partial-choices" role="group" aria-label="Välj en del av skulden">{[25, 50, 75].map((percent) => { const part = Math.round(preset.amountCents * percent / 100); return <button className="button ghost small-button" type="button" key={percent} aria-pressed={amountCents === part} onClick={() => setAmount(toText(part))}>{percent} %</button>; })}</div>}
    <label>Belopp (SEK)<input name="amount" type="text" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value.replace(/[^\d.,]/g, ""))} readOnly={!trip.allowPartialPayments} required />{amountCents > 0 && remainingCents > 0 ? <small>Kvar att betala efteråt: {formatMoney(remainingCents)}</small> : preset.partial ? <small>Hela skulden är {formatMoney(preset.amountCents)}</small> : null}</label>
    <label>Anteckning<input name="note" maxLength={120} placeholder="Swish-betalning" /></label><p className="form-error" role="alert">{error}</p>
    {preset.partial && swish && <button className="button ghost wide partial-swish" type="button" onClick={() => { location.href = swish; }}>Öppna Swish med {formatMoney(amountCents)}</button>}
    <button className="button primary wide" type="submit" disabled={busy}>{busy ? "Registrerar…" : "Markera som betald"} <span>✓</span></button></form></Modal>;
}

export function TripSettingsDialog({ open, trip, onClose, onSaved, notify }: { open: boolean; trip: Trip; onClose: () => void; onSaved: () => Promise<void>; notify: (message: string) => void }) {
  const [partial, setPartial] = useState(trip.allowPartialPayments); const [interest, setInterest] = useState(trip.interest.enabled);
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (busy) return; setError(""); setBusy(true);
    try { await api(`/api/trips/${trip.id}/settings`, { method: "PATCH", body: { allowPartialPayments: partial, interestEnabled: interest } }); await onSaved(); notify("Inställningarna sparades"); onClose(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Kunde inte spara inställningarna"); }
    finally { setBusy(false); }
  };
  const example = Math.round(100_000 * trip.interest.ratePercent / 100);
  return <Modal open={open} onClose={onClose}><form onSubmit={submit}><DialogHeader eyebrow={trip.name} title="Gruppens inställningar" onClose={onClose} />
    <label className="setting-row"><input type="checkbox" checked={partial} onChange={(event) => setPartial(event.target.checked)} /><span><strong>Tillåt delbetalningar</strong><small>Den som inte kan betala allt på en gång kan betala en del. Resten ligger kvar som skuld.</small></span></label>
    <label className="setting-row"><input type="checkbox" checked={interest} onChange={(event) => setInterest(event.target.checked)} /><span><strong>Ränta på skulder</strong><small>Skulden växer med {formatPercent(trip.interest.ratePercent)} per år, som på ett sparkonto: ungefär {formatMoney(example)} om året på 1 000 kr. Räntan går till den som har lagt ut pengarna. De första {trip.interest.graceDays} dagarna är alltid räntefria.</small></span></label>
    <p className="muted">Alla i gruppen får en notis när räntan slås på eller av. Stänger du av den slutar skulderna växa, men ränta som redan har lagts på ligger kvar.</p>
    <p className="form-error" role="alert">{error}</p><button className="button primary wide" type="submit" disabled={busy}>{busy ? "Sparar…" : "Spara"}</button></form></Modal>;
}
