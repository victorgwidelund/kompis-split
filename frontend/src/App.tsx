import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api/client";
import { BrandMark } from "./components/BrandMark";
import { BugReportDialog } from "./components/BugReportDialog";
import { FriendInviteDialog, NewTripDialog } from "./components/GlobalDialogs";
import { Shell } from "./components/Shell";
import { Toast } from "./components/Toast";
import { AdminPage } from "./features/admin/AdminPage";
import { AuthScreen, type AuthMode } from "./features/auth/AuthScreen";
import { DashboardPage } from "./features/dashboard/DashboardPage";
import { FriendsPage } from "./features/friends/FriendsPage";
import { GroupsPage } from "./features/groups/GroupsPage";
import { GuidePage } from "./features/guide/GuidePage";
import { MorePage } from "./features/more/MorePage";
import { hasUnseenNews, markNewsSeen } from "./features/news/news";
import { NewsDialog } from "./features/news/NewsDialog";
import { QuickTabDialog } from "./features/quick-tabs/QuickTabDialog";
import { QuickTabPage } from "./features/quick-tabs/QuickTabPage";
import { QuickTabsListPage } from "./features/quick-tabs/QuickTabsListPage";
import { StatisticsPage } from "./features/statistics/StatisticsPage";
import { ExpenseDialog } from "./features/trips/ExpenseDialog";
import { CategoryDialog, InviteDialog, PaymentDialog, PersonDialog, TripSettingsDialog } from "./features/trips/TripDialogs";
import { TripPage, type PaymentPreset, type TripDialog } from "./features/trips/TripPage";
import { useIsMobile } from "./hooks/useIsMobile";
import { enablePush, pushSupported, registerServiceWorker } from "./pushNotifications";
import type { AdminResponse, Category, DashboardResponse, Expense, InvitationPreview, InvitationResult, OcrBenchmarkJob, QuickTab, QuickTabSummary, ReminderResult, SessionResponse, StatisticsResponse, Trip, User, View } from "./types/models";

const guestUser: User = { id: 0, email: "", name: "Gäst", swishPhone: null, isAdmin: false, notificationsEnabled: false };

function hashView(): View {
  const trip = location.hash.match(/^#trip-(\d+)$/); if (trip) return { page: "trip", id: Number(trip[1]) };
  const quick = location.hash.match(/^#quick-tab-(\d+)$/); if (quick) return { page: "quick-tab", id: Number(quick[1]) };
  if (location.hash === "#groups") return { page: "groups" };
  if (location.hash === "#quick-tabs") return { page: "quick-tabs" };
  if (location.hash === "#friends") return { page: "friends" };
  if (location.hash === "#statistics") return { page: "statistics" };
  if (location.hash === "#more") return { page: "more" };
  if (location.hash === "#admin") return { page: "admin" };
  if (location.hash === "#guide") return { page: "guide" };
  return { page: "dashboard" };
}

function inviteToken(): string {
  const match = location.hash.match(/^#invite=(.+)$/); try { return match?.[1] ? decodeURIComponent(match[1]) : ""; } catch { return ""; }
}

function resetPasswordToken(): string {
  const match = location.hash.match(/^#reset-password=(.+)$/); try { return match?.[1] ? decodeURIComponent(match[1]) : ""; } catch { return ""; }
}

export default function App() {
  const isMobile = useIsMobile();
  const [loading, setLoading] = useState(true); const [user, setUser] = useState<User | null>(null); const [guestMode, setGuestMode] = useState(false); const [needsSetup, setNeedsSetup] = useState(false); const [version, setVersion] = useState("dev"); const [token, setToken] = useState(inviteToken); const [invitation, setInvitation] = useState<InvitationPreview | null>(null); const [authMode, setAuthMode] = useState<AuthMode>("login"); const [demoMode, setDemoMode] = useState(false); const [resetToken, setResetToken] = useState(resetPasswordToken); const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  // Push only ever makes sense for a real, non-demo account -- registering a subscription for a
  // demo session would be pointless (the whole point of demo mode is that nothing there is real).
  useEffect(() => { if (user && !guestMode && !demoMode) void registerServiceWorker(); }, [user, guestMode, demoMode]);
  const initialToken = useRef(token);
  const initialResetToken = useRef(resetToken);
  const [view, setView] = useState<View>({ page: "dashboard" }); const [dashboard, setDashboard] = useState<DashboardResponse | null>(null); const [quickTabs, setQuickTabs] = useState<QuickTabSummary[]>([]); const [categories, setCategories] = useState<Category[]>([]); const [trip, setTrip] = useState<Trip | null>(null); const [quickTab, setQuickTab] = useState<QuickTab | null>(null); const [statistics, setStatistics] = useState<StatisticsResponse | null>(null); const [admin, setAdmin] = useState<AdminResponse | null>(null);
  const [globalDialog, setGlobalDialog] = useState<"trip" | "quick" | "friend" | "bug" | null>(null); const [tripDialog, setTripDialog] = useState<TripDialog>(null); const [editingExpense, setEditingExpense] = useState<Expense | null>(null); const [editingExpenseReadOnly, setEditingExpenseReadOnly] = useState(false); const [paymentPreset, setPaymentPreset] = useState<PaymentPreset | null>(null); const [categoryOpen, setCategoryOpen] = useState(false); const [quickInvitation, setQuickInvitation] = useState<InvitationResult | null>(null); const [toast, setToast] = useState("");
  const notify = useCallback((message: string) => { setToast(message); window.setTimeout(() => setToast((current) => current === message ? "" : current), 2800); }, []);
  const refreshDashboard = useCallback(async () => { const [data, quick] = await Promise.all([api<DashboardResponse>("/api/dashboard"), api<{ quickTabs: QuickTabSummary[] }>("/api/quick-tabs")]); setDashboard(data); setQuickTabs(quick.quickTabs || []); }, []);
  const refreshCategories = useCallback(async () => { const payload = await api<{ categories: Category[] }>("/api/categories"); setCategories(payload.categories || []); }, []);
  const loadTrip = useCallback(async (id: number) => { const payload = await api<{ trip: Trip }>(`/api/trips/${id}`); setTrip(payload.trip); return payload.trip; }, []);
  const loadQuickTab = useCallback(async (id: number) => { const payload = await api<{ quickTab: QuickTab }>(`/api/quick-tabs/${id}`); setQuickTab(payload.quickTab); return payload.quickTab; }, []);
  const enterAuthenticated = useCallback(async (account: User, target?: View) => { setUser(account); setGuestMode(false); await Promise.all([refreshCategories(), refreshDashboard()]); const wanted = target || hashView(); if (wanted.page === "trip") await loadTrip(wanted.id); else if (wanted.page === "quick-tab") await loadQuickTab(wanted.id); else if (wanted.page === "statistics") setStatistics(await api<StatisticsResponse>("/api/statistics")); else if (wanted.page === "admin" && account.isAdmin) setAdmin(await api<AdminResponse>("/api/admin")); setView(wanted.page === "admin" && !account.isAdmin ? { page: "dashboard" } : wanted); }, [loadQuickTab, loadTrip, refreshCategories, refreshDashboard]);
  useEffect(() => { void (async () => {
    try {
      let preview: InvitationPreview | null = null;
      if (initialToken.current) { try { preview = (await api<{ invitation: InvitationPreview }>("/api/invitations/preview", { method: "POST", body: { token: initialToken.current } })).invitation; setInvitation(preview); } catch (error) { notify(error instanceof Error ? error.message : "Inbjudan är ogiltig"); setToken(""); history.replaceState(null, "", location.pathname); } }
      const session = await api<SessionResponse>("/api/session"); setVersion(session.version || "dev"); setNeedsSetup(session.needsSetup); setDemoMode(Boolean(session.demoMode)); setVapidPublicKey(session.vapidPublicKey);
      if (session.authenticated && session.user) {
        let target: View | undefined;
        if (initialToken.current) {
          const joined = await api<{ tripId?: number; quickTabId?: number }>("/api/invitations/join", { method: "POST", body: { token: initialToken.current } });
          if (joined.tripId) target = { page: "trip", id: joined.tripId };
          else if (joined.quickTabId) target = { page: "quick-tab", id: joined.quickTabId };
          setToken(""); setInvitation(null);
        }
        await enterAuthenticated(session.user, target);
      }
      else {
        const wanted = hashView();
        if (!preview && wanted.page === "quick-tab") { try { await loadQuickTab(wanted.id); setGuestMode(true); setView(wanted); } catch { setAuthMode("login"); } }
        else setAuthMode(session.needsSetup ? "setup" : initialResetToken.current ? "reset" : preview?.kind === "quick_tab" ? "quick-guest" : preview ? "register" : "login");
      }
    } catch (error) { notify(error instanceof Error ? error.message : "Appen kunde inte starta"); }
    finally { setLoading(false); }
  })(); }, [enterAuthenticated, loadQuickTab, notify]);
  useEffect(() => {
    const handleUnauthorized = () => { if (user || guestMode) window.location.reload(); };
    window.addEventListener("kompis:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("kompis:unauthorized", handleUnauthorized);
  }, [user, guestMode]);
  const navigate = useCallback(async (next: View) => {
    try {
      if (next.page === "trip") await loadTrip(next.id);
      if (next.page === "quick-tab") await loadQuickTab(next.id);
      if (next.page === "statistics") setStatistics(await api<StatisticsResponse>("/api/statistics"));
      if (next.page === "admin") setAdmin(await api<AdminResponse>("/api/admin"));
      setView(next); setQuickInvitation(null); const hash = next.page === "dashboard" ? "" : next.page === "trip" ? `#trip-${next.id}` : next.page === "quick-tab" ? `#quick-tab-${next.id}` : `#${next.page}`; history.replaceState(null, "", `${location.pathname}${hash}`);
    } catch (error) { notify(error instanceof Error ? error.message : "Kunde inte öppna sidan"); }
  }, [loadQuickTab, loadTrip, notify]);
  const finishAuth = async (account: User, target?: View, tokenAlreadyUsed = false) => {
    let next = target;
    if (token && !tokenAlreadyUsed && !next) { const joined = await api<{ tripId?: number; quickTabId?: number }>("/api/invitations/join", { method: "POST", body: { token } }); if (joined.tripId) next = { page: "trip", id: joined.tripId }; else if (joined.quickTabId) next = { page: "quick-tab", id: joined.quickTabId }; }
    setToken(""); setInvitation(null); history.replaceState(null, "", location.pathname); await enterAuthenticated(account, next || { page: "dashboard" });
  };
  const authenticate = async (mode: AuthMode, values: Record<string, string>) => {
    if (mode === "quick-guest") { const payload = await api<{ quickTabId: number }>("/api/quick-tabs/guest-join", { method: "POST", body: { ...values, token } }); setToken(""); setInvitation(null); setGuestMode(true); await loadQuickTab(payload.quickTabId); setView({ page: "quick-tab", id: payload.quickTabId }); history.replaceState(null, "", `${location.pathname}#quick-tab-${payload.quickTabId}`); return; }
    if (mode === "forgot") { await api("/api/auth/forgot-password", { method: "POST", body: { email: values.email } }); notify("Om adressen finns skickas ett mail med instruktioner"); setAuthMode("login"); return; }
    if (mode === "reset") { await api("/api/auth/reset-password", { method: "POST", body: { token: resetToken, password: values.password } }); setResetToken(""); history.replaceState(null, "", location.pathname); notify("Lösenordet uppdaterades. Logga in igen."); setAuthMode("login"); return; }
    const endpoint = mode === "setup" ? "/api/setup" : mode === "register" ? "/api/register" : "/api/login"; const payload = await api<{ user: User; tripId?: number; quickTabId?: number }>(endpoint, { method: "POST", body: mode === "register" ? { ...values, inviteToken: token } : values }); const target = payload.tripId ? { page: "trip", id: payload.tripId } as View : payload.quickTabId ? { page: "quick-tab", id: payload.quickTabId } as View : undefined; await finishAuth(payload.user, target, mode === "register");
  };
  const refreshTrip = useCallback(async () => { if (!trip) return; await Promise.all([loadTrip(trip.id), refreshDashboard()]); }, [loadTrip, refreshDashboard, trip]);
  const quickTabId = quickTab?.id;
  const refreshQuick = useCallback(async () => { if (!quickTabId) return; await loadQuickTab(quickTabId); }, [loadQuickTab, quickTabId]);
  const reloadAdmin = useCallback(async () => setAdmin(await api<AdminResponse>("/api/admin")), []);
  const openTripDialog = (dialog: TripDialog, expense?: Expense, payment?: PaymentPreset, readOnly?: boolean) => { setEditingExpense(expense || null); setEditingExpenseReadOnly(Boolean(readOnly)); setPaymentPreset(payment || null); setTripDialog(dialog); };
  const enterDemo = async () => { try { await api("/api/admin/demo/enter", { method: "POST", body: {} }); history.replaceState(null, "", location.pathname); location.reload(); } catch (error) { notify(error instanceof Error ? error.message : "Kunde inte starta demoläget"); } };
  const exitDemo = async () => { try { await api("/api/admin/demo/exit", { method: "POST", body: {} }); history.replaceState(null, "", location.pathname); location.reload(); } catch (error) { notify(error instanceof Error ? error.message : "Kunde inte avsluta demoläget"); } };
  const [pushPromptVisible, setPushPromptVisible] = useState(false);
  // Deliberately nags every session, not just once -- keeps reappearing on every fresh load
  // (and reappears mid-session if Inställningar's toggle gets switched off again) until push is
  // actually fully on: browser permission granted AND the account flag on. "Inte nu" only clears
  // local state, so it comes back next reload rather than being suppressed forever.
  useEffect(() => {
    if (!user || guestMode || demoMode || !vapidPublicKey || !pushSupported()) return;
    if (Notification.permission === "granted" && user.notificationsEnabled) return;
    setPushPromptVisible(true);
  }, [user, guestMode, demoMode, vapidPublicKey]);
  const dismissPushPrompt = () => setPushPromptVisible(false);
  const acceptPushPrompt = async () => {
    dismissPushPrompt();
    if (!vapidPublicKey) return;
    if (Notification.permission === "denied") return notify("Notiser är blockerade för sidan i webbläsaren. Ändra det i webbläsarens inställningar för att aktivera.");
    if (!(await enablePush(vapidPublicKey))) return notify("Kunde inte aktivera push-notiser");
    try { const result = await api<{ user: User }>("/api/notifications/settings", { method: "POST", body: { enabled: true } }); setUser(result.user); } catch { /* subscription is saved either way; the account flag can be fixed later in Inställningar */ }
    notify("Push-notiser aktiverade");
  };
  const viewRef = useRef(view);
  const tripRef = useRef(trip);
  const quickTabRef = useRef(quickTab);
  useEffect(() => { viewRef.current = view; }, [view]);
  useEffect(() => { tripRef.current = trip; }, [trip]);
  useEffect(() => { quickTabRef.current = quickTab; }, [quickTab]);
  // A backgrounded tab keeps its last-fetched data in memory forever otherwise -- tapping a push
  // notification (or just switching back from another app) resumes the SAME stale React state
  // instead of re-fetching, so a brand-new expense someone else just added looks "missing" until a
  // manual reload. `pageshow` also covers iOS Safari's back-forward-cache restore, which fires
  // neither `visibilitychange` nor a fresh mount.
  useEffect(() => {
    if (!user || guestMode || demoMode) return;
    const refreshOnResume = () => {
      if (document.visibilityState !== "visible") return;
      void refreshDashboard().catch(() => undefined);
      if (viewRef.current.page === "trip" && tripRef.current) void loadTrip(tripRef.current.id).catch(() => undefined);
      if (viewRef.current.page === "quick-tab" && quickTabRef.current) void loadQuickTab(quickTabRef.current.id).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", refreshOnResume);
    window.addEventListener("pageshow", refreshOnResume);
    return () => { document.removeEventListener("visibilitychange", refreshOnResume); window.removeEventListener("pageshow", refreshOnResume); };
  }, [user, guestMode, demoMode, refreshDashboard, loadTrip, loadQuickTab]);
  const [newsOpen, setNewsOpen] = useState(false);
  useEffect(() => { if (user && !guestMode && !demoMode && hasUnseenNews()) setNewsOpen(true); }, [user, guestMode, demoMode]);
  const closeNews = () => { markNewsSeen(); setNewsOpen(false); };
  if (loading) return <div className="login-screen"><div className="login-card"><BrandMark /><p className="eyebrow">Kompis Split</p><h1>Laddar…</h1></div></div>;
  if (!user && !guestMode) return <><AuthScreen mode={authMode} needsSetup={needsSetup} invitation={invitation} version={version} onModeChange={setAuthMode} onSubmit={authenticate} /><Toast message={toast} /></>;
  const shellUser = user || guestUser;
  const remindUnpaid = (tripId?: number) => api<ReminderResult>("/api/remind-unpaid", { method: "POST", body: { tripId } });
  return <>{demoMode && <div className="demo-banner" role="status"><strong>DEMOLÄGE</strong> – fiktiva uppgifter, ändringar sparas inte permanent <button type="button" className="button ghost small-button" onClick={() => void exitDemo()}>Avsluta demoläge</button></div>}
  {pushPromptVisible && <div className="push-prompt" role="status"><span>🔔 Vill du få push-notiser om nya utgifter, betalningar och grupper?</span><div className="push-prompt-actions"><button type="button" className="button ghost small-button" onClick={() => void acceptPushPrompt()}>Aktivera</button><button type="button" className="button ghost small-button" onClick={dismissPushPrompt}>Inte nu</button></div></div>}
  <Shell user={shellUser} version={version} trips={dashboard?.trips || []} view={view} guestMode={guestMode} onNavigate={(next) => void navigate(next)} onNewTrip={() => setGlobalDialog("trip")} onNewQuickTab={() => setGlobalDialog("quick")} onLogout={() => void api("/api/logout", { method: "POST", body: {} }).then(() => location.reload())} onReportBug={() => setGlobalDialog("bug")}>
    {view.page === "dashboard" && user && dashboard && <DashboardPage user={user} dashboard={dashboard} quickTabs={quickTabs} categories={categories} onNavigate={(next) => void navigate(next)} onNewTrip={() => setGlobalDialog("trip")} onNewQuickTab={() => setGlobalDialog("quick")} onInviteFriend={() => setGlobalDialog("friend")} onRemindUnpaid={() => remindUnpaid()} notify={notify} />}
    {view.page === "trip" && user && trip && <TripPage trip={trip} user={user} categories={categories} onBack={() => void navigate({ page: "dashboard" })} onRefresh={refreshTrip} onOpenDialog={openTripDialog} onRemindUnpaid={remindUnpaid} notify={notify} />}
    {view.page === "groups" && dashboard && <GroupsPage trips={dashboard.trips} onNavigate={(next) => void navigate(next)} onNewTrip={() => setGlobalDialog("trip")} />}
    {view.page === "quick-tab" && quickTab && <QuickTabPage tab={quickTab} initialInvitation={quickInvitation} guestMode={guestMode} onBack={() => void navigate({ page: "dashboard" })} onRefresh={refreshQuick} onChanged={setQuickTab} notify={notify} />}
    {view.page === "quick-tabs" && <QuickTabsListPage quickTabs={quickTabs} onNavigate={(next) => void navigate(next)} onNewQuickTab={() => setGlobalDialog("quick")} />}
    {view.page === "friends" && dashboard && <FriendsPage contacts={dashboard.contacts} onBack={() => void navigate({ page: "more" })} onInviteFriend={() => setGlobalDialog("friend")} />}
    {view.page === "statistics" && statistics && <StatisticsPage data={statistics} onBack={() => void navigate({ page: "dashboard" })} onRefresh={() => void api<StatisticsResponse>("/api/statistics").then(setStatistics)} />}
    {view.page === "more" && user && <MorePage user={user} version={version} vapidPublicKey={vapidPublicKey} onUserUpdate={setUser} onNavigate={(next) => void navigate(next)} onReportBug={() => setGlobalDialog("bug")} onOpenNews={() => setNewsOpen(true)} onLogout={() => void api("/api/logout", { method: "POST", body: {} }).then(() => location.reload())} notify={notify} />}
    {view.page === "guide" && user && <GuidePage isAdmin={user.isAdmin} onBack={() => void navigate(isMobile ? { page: "more" } : { page: "dashboard" })} />}
    {view.page === "admin" && admin && user && <AdminPage data={admin} currentUserId={user.id} demoMode={demoMode} onEnterDemo={() => void enterDemo()} onBack={() => void navigate(isMobile ? { page: "more" } : { page: "dashboard" })} onRefresh={() => void reloadAdmin()} onOpenTrip={(id) => void navigate({ page: "trip", id })} onUserUpdate={(id, update) => void api(`/api/admin/users/${id}`, { method: "PATCH", body: update }).then(reloadAdmin).then(() => notify("Kontot uppdaterades"))} onTripArchive={(id, archived) => void api(`/api/trips/${id}/archive`, { method: "POST", body: { archived } }).then(() => Promise.all([reloadAdmin(), refreshDashboard()])).then(() => notify("Gruppen uppdaterades"))} onTripRestore={(id) => void api(`/api/trips/${id}/trash`, { method: "POST", body: { deleted: false } }).then(() => Promise.all([reloadAdmin(), refreshDashboard()])).then(() => notify("Gruppen återställdes"))} onQuickTabDelete={(id) => void api(`/api/admin/quick-tabs/${id}`, { method: "DELETE" }).then(reloadAdmin).then(() => notify("Snabbnotan togs bort"))} onBugReportResolve={(id, resolved) => void api(`/api/admin/bug-reports/${id}/resolve`, { method: "POST", body: { resolved } }).then(reloadAdmin).then(() => notify(resolved ? "Markerad som löst" : "Markerad som olöst"))} onBugReportDelete={(id) => void api(`/api/admin/bug-reports/${id}`, { method: "DELETE" }).then(reloadAdmin).then(() => notify("Buggrapporten togs bort"))} onSavingsRateSave={(ratePercent) => api("/api/admin/savings-rate", { method: "POST", body: { ratePercent } }).then(reloadAdmin).then(() => notify("Sparräntan uppdaterades")) as Promise<void>} onEmailSettingsSave={(values) => api("/api/admin/email-settings", { method: "POST", body: values }).then(reloadAdmin).then(() => notify("E-postinställningarna sparades")) as Promise<void>} onEmailSettingsTest={(recipientEmail) => api<{ recipient: string }>("/api/admin/email-settings/test", { method: "POST", body: { recipientEmail } }).then((result) => `Testmail skickat till ${result.recipient}`)} onOcrBenchmarkRun={(mode) => api<{ available: boolean; job: OcrBenchmarkJob }>("/api/admin/ocr-benchmark", { method: "POST", body: { mode } })} onOcrBenchmarkStatus={() => api<{ available: boolean; job: OcrBenchmarkJob | null }>("/api/admin/ocr-benchmark")} />}
  </Shell>
  <NewTripDialog open={globalDialog === "trip"} onClose={() => setGlobalDialog(null)} onCreated={async (created) => { await refreshDashboard(); setTrip(created); setView({ page: "trip", id: created.id }); history.replaceState(null, "", `${location.pathname}#trip-${created.id}`); setTripDialog("invite"); notify("Gruppen skapades — bjud nu in gänget"); }} />
  <QuickTabDialog open={globalDialog === "quick"} onClose={() => setGlobalDialog(null)} notify={notify} onCreated={async (created, createdInvitation) => { setQuickTab(created); setQuickInvitation(createdInvitation); setView({ page: "quick-tab", id: created.id }); history.replaceState(null, "", `${location.pathname}#quick-tab-${created.id}`); await refreshDashboard(); notify("Snabbnotan är live – dela länken med gänget"); }} />
  <FriendInviteDialog key={globalDialog === "friend" ? "friend-open" : "friend-closed"} open={globalDialog === "friend"} onClose={() => setGlobalDialog(null)} notify={notify} />
  <BugReportDialog open={globalDialog === "bug"} version={version} onClose={() => setGlobalDialog(null)} notify={notify} />
  <NewsDialog open={newsOpen} onClose={closeNews} />
  {trip && user && <><InviteDialog open={tripDialog === "invite"} tripId={trip.id} onClose={() => setTripDialog(null)} notify={notify} /><TripSettingsDialog key={`settings-${trip.id}-${tripDialog === "settings"}`} open={tripDialog === "settings"} trip={trip} onClose={() => setTripDialog(null)} onSaved={refreshTrip} notify={notify} /><PersonDialog open={tripDialog === "person"} trip={trip} onClose={() => setTripDialog(null)} onSaved={refreshTrip} notify={notify} /><ExpenseDialog open={tripDialog === "expense"} trip={trip} categories={categories} expense={editingExpense} user={user} readOnly={editingExpenseReadOnly} onClose={() => setTripDialog(null)} onSaved={refreshTrip} onManageCategories={() => setCategoryOpen(true)} notify={notify} /><CategoryDialog open={categoryOpen} categories={categories} user={user} onClose={() => setCategoryOpen(false)} onChanged={setCategories} notify={notify} /><PaymentDialog key={paymentPreset ? `${paymentPreset.fromId}-${paymentPreset.toId}-${paymentPreset.amountCents}-${paymentPreset.partial ? "partial" : "full"}` : "none"} open={tripDialog === "payment"} trip={trip} preset={paymentPreset} onClose={() => setTripDialog(null)} onSaved={refreshTrip} /></>}
  <Toast message={toast} /></>;
}
