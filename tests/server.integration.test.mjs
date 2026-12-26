import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import pg from "pg";
import { fileURLToPath } from "node:url";

const projectDirectory = fileURLToPath(new URL("..", import.meta.url));

function cookieFrom(response) {
  return String(response.headers.get("set-cookie") || "").split(";")[0];
}

test("accounts, invitations, authorization, archive and audit preserve the ledger", { timeout: 30_000 }, async () => {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) return test.skip("TEST_DATABASE_URL saknas");
  const databaseName = `kompis_split_test_${process.pid}_${Date.now()}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${databaseName}`);
  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${databaseName}`;
  const port = 20_000 + (process.pid % 20_000);
  const baseUrl = `http://127.0.0.1:${port}`;
  // A second connection to the same test database, open in parallel with the server's own pool, so
  // password-reset can be verified by checking the actual stored hash changed -- /api/login itself
  // is unusable for that check here since the earlier brute-force test already locks out this IP.
  const inspect = new pg.Client({ connectionString: databaseUrl.toString() });

  // A minimal stand-in for Microsoft Graph so the email-sending flow (admin test-send, the
  // forgot-password link, payment reminders) can be tested for real without touching the actual
  // Microsoft endpoints -- src/email.ts's GRAPH_TOKEN_BASE/GRAPH_API_BASE env vars redirect it here.
  const capturedEmails = [];
  const graphMock = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (/\/oauth2\/v2\.0\/token$/.test(request.url)) {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ access_token: "mock-graph-token", expires_in: 3600 }));
        return;
      }
      if (/\/v1\.0\/users\/[^/]+\/sendMail$/.test(request.url)) {
        capturedEmails.push({ url: request.url, authorization: request.headers.authorization, body: JSON.parse(body) });
        response.writeHead(202); response.end();
        return;
      }
      response.writeHead(404); response.end();
    });
  });
  await new Promise((resolve) => graphMock.listen(0, "127.0.0.1", resolve));
  const graphMockUrl = `http://127.0.0.1:${graphMock.address().port}`;

  let logs = "";
  const child = spawn(process.execPath, ["dist/server.js"], {
    cwd: projectDirectory,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "production",
      DATABASE_URL: databaseUrl.toString(),
      APP_PASSWORD: "bootstrap-secret-123",
      COOKIE_SECRET: "integration-cookie-secret-at-least-32-bytes",
      COOKIE_SECURE: "false",
      TRUST_PROXY: "false",
      APP_VERSION: "1.1",
      GRAPH_TOKEN_BASE: graphMockUrl,
      GRAPH_API_BASE: `${graphMockUrl}/v1.0`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });

  async function request(path, { method = "GET", body, cookie, origin = baseUrl } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    if (!["GET", "HEAD"].includes(method)) headers.Origin = origin;
    const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    return { response, payload };
  }

  try {
    await inspect.connect();
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try { const health = await request("/health"); if (health.response.ok) { ready = true; break; } } catch {}
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(ready, true, `Servern startade inte:\n${logs}`);

    const initial = await request("/api/session");
    assert.equal(initial.payload.needsSetup, true);
    assert.equal(initial.payload.version, "1.1");
    assert.match(initial.response.headers.get("permissions-policy"), /camera=\(self\)/);

    const indexResponse = await fetch(`${baseUrl}/`);
    const indexHtml = await indexResponse.text();
    assert.match(indexHtml, /href="\/styles\.css\?v=1\.1"/);
    const assetPath = indexHtml.match(/src="(\/assets\/index-[A-Za-z0-9_-]+\.js)"/)?.[1];
    assert.ok(assetPath, "Vite-manifestet ska referera till en hashad React-bundle");
    assert.equal(indexResponse.headers.get("cache-control"), "no-store");

    const appResponse = await fetch(`${baseUrl}${assetPath}`);
    assert.equal(appResponse.status, 200);
    assert.match(appResponse.headers.get("content-type"), /text\/javascript/);
    assert.equal(appResponse.headers.get("cache-control"), "public, max-age=31536000, immutable");

    const rejectedOrigin = await request("/api/setup", { method: "POST", origin: "https://evil.example", body: {} });
    assert.equal(rejectedOrigin.response.status, 403);

    const setup = await request("/api/setup", { method: "POST", body: { setupPassword: "bootstrap-secret-123", name: "Victor", email: "victor@example.test", password: "my-secure-password", swishPhone: "0701234567" } });
    assert.equal(setup.response.status, 201, JSON.stringify(setup.payload));
    assert.equal(setup.payload.user.isAdmin, true);
    const ownerCookie = cookieFrom(setup.response);
    assert.match(ownerCookie, /^kompis_session=/);
    const ownerSession = await request("/api/session", { cookie: ownerCookie });
    assert.equal(ownerSession.payload.authenticated, true, JSON.stringify(ownerSession.payload));

    const goodLogin = await request("/api/login", { method: "POST", body: { email: "victor@example.test", password: "my-secure-password" } });
    assert.equal(goodLogin.response.status, 200, JSON.stringify(goodLogin.payload));
    assert.match(cookieFrom(goodLogin.response), /^kompis_session=/);
    const wrongPassword = await request("/api/login", { method: "POST", body: { email: "victor@example.test", password: "nope-not-it" } });
    assert.equal(wrongPassword.response.status, 401);
    const unknownEmail = await request("/api/login", { method: "POST", body: { email: "nobody@example.test", password: "nope-not-it" } });
    assert.equal(unknownEmail.response.status, 401);
    assert.equal(unknownEmail.payload.error, wrongPassword.payload.error, "wrong password and unknown email must return the same generic message to avoid user enumeration");
    // Brute-force limiter is per-IP: drive it to the threshold, then confirm even a correct login is blocked.
    for (let attempt = 0; attempt < 7; attempt += 1) {
      await request("/api/login", { method: "POST", body: { email: "nobody@example.test", password: "nope-not-it" } });
    }
    const lockedOut = await request("/api/login", { method: "POST", body: { email: "nobody@example.test", password: "nope-not-it" } });
    assert.equal(lockedOut.response.status, 429, JSON.stringify(lockedOut.payload));
    const lockedOutForEveryone = await request("/api/login", { method: "POST", body: { email: "victor@example.test", password: "my-secure-password" } });
    assert.equal(lockedOutForEveryone.response.status, 429);

    const friendInvite = await request("/api/friend-invitations", { method: "POST", cookie: ownerCookie, body: {} });
    assert.equal(friendInvite.response.status, 201, JSON.stringify(friendInvite.payload));
    assert.match(friendInvite.payload.invitation.qrDataUrl, /^data:image\/png;base64,/);
    const friendPreview = await request("/api/invitations/preview", { method: "POST", body: { token: friendInvite.payload.invitation.token } });
    assert.equal(friendPreview.payload.invitation.kind, "friend");
    assert.equal(friendPreview.payload.invitation.tripName, null);

    const registration = await request("/api/register", { method: "POST", body: { inviteToken: friendInvite.payload.invitation.token, name: "Anna", email: "anna@example.test", password: "another-secure-password", swishPhone: "0709876543" } });
    assert.equal(registration.response.status, 201, JSON.stringify(registration.payload));
    assert.equal(registration.payload.tripId, null);
    const memberCookie = cookieFrom(registration.response);

    const created = await request("/api/trips", { method: "POST", cookie: ownerCookie, body: { name: "Sälen", startDate: "2026-12-10", endDate: "2026-12-13" } });
    assert.equal(created.response.status, 201, JSON.stringify(created.payload));
    const tripId = created.payload.trip.id;
    // Regression: POST /api/trips must not send its 201 response until the transaction has actually
    // committed. It used to call json() (which ends the response) from inside db.transaction's work
    // callback, before COMMIT ran -- so a client request that landed on a different pooled connection
    // right after receiving the response could still miss the just-created trip (this caused
    // intermittent CI failures: admin overview showing one trip short, and invitation creation on a
    // freshly created trip failing with 403 because trip_access wasn't visible yet). Querying on a
    // wholly separate connection (`inspect`, not the server's pool) immediately after the response
    // reproduces exactly that race if it regresses.
    const tripRowAfterCreate = await inspect.query("SELECT trip_id FROM trip_access WHERE trip_id = $1 AND user_id = $2", [tripId, setup.payload.user.id]);
    assert.equal(tripRowAfterCreate.rows.length, 1, "trip_access for the new trip must be committed and visible on another connection immediately after the 201 response");
    const invite = await request(`/api/trips/${tripId}/invitations`, { method: "POST", cookie: ownerCookie, body: {} });
    assert.equal(invite.response.status, 201, JSON.stringify(invite.payload));
    assert.match(invite.payload.invitation.qrDataUrl, /^data:image\/png;base64,/);
    const token = invite.payload.invitation.token;
    const preview = await request("/api/invitations/preview", { method: "POST", body: { token } });
    assert.equal(preview.payload.invitation.kind, "trip");
    assert.equal(preview.payload.invitation.tripName, "Sälen");
    const joinedTrip = await request("/api/invitations/join", { method: "POST", cookie: memberCookie, body: { token } });
    assert.equal(joinedTrip.payload.tripId, tripId);

    // IDOR: an ordinary authenticated user with no relationship to this trip must be rejected server-side,
    // never merely hidden client-side. Erik stays fully unrelated to tripId until later in this test.
    const erikFriendInvite = await request("/api/friend-invitations", { method: "POST", cookie: ownerCookie, body: {} });
    const erikRegistration = await request("/api/register", { method: "POST", body: { inviteToken: erikFriendInvite.payload.invitation.token, name: "Erik Utanför", email: "erik@example.test", password: "yet-another-secure-pw", swishPhone: "0705554433" } });
    assert.equal(erikRegistration.response.status, 201, JSON.stringify(erikRegistration.payload));
    const erikCookie = cookieFrom(erikRegistration.response);
    const erikId = erikRegistration.payload.user.id;
    const outsiderTripRead = await request(`/api/trips/${tripId}`, { cookie: erikCookie });
    assert.equal(outsiderTripRead.response.status, 403);
    const outsiderExpenseWrite = await request(`/api/trips/${tripId}/expenses`, { method: "POST", cookie: erikCookie, body: { title: "Smygutgift", amount: "10", payerId: 1, entries: [] } });
    assert.equal(outsiderExpenseWrite.response.status, 403);
    const outsiderParticipantWrite = await request(`/api/trips/${tripId}/participants`, { method: "POST", cookie: erikCookie, body: { name: "Inkräktare" } });
    assert.equal(outsiderParticipantWrite.response.status, 403);

    const memberDashboard = await request("/api/dashboard", { cookie: memberCookie });
    assert.equal(memberDashboard.payload.trips.length, 1);
    assert.equal(memberDashboard.payload.contacts[0].email, "victor@example.test");
    const forbiddenAdmin = await request("/api/admin", { cookie: memberCookie });
    assert.equal(forbiddenAdmin.response.status, 403);
    const contacts = await request("/api/contacts", { cookie: memberCookie });
    assert.equal(contacts.payload.contacts[0].email, "victor@example.test");
    const search = await request("/api/users/search?q=Vic", { cookie: memberCookie });
    assert.equal(search.payload.users[0].email, "victor@example.test");
    assert.equal(search.payload.users[0].isContact, true);
    assert.equal(search.payload.users[0].swishPhone, null, "users/search must never expose phone numbers of unrelated people");

    const forbiddenArchive = await request(`/api/trips/${tripId}/archive`, { method: "POST", cookie: memberCookie, body: { archived: true } });
    assert.equal(forbiddenArchive.response.status, 403);

    const trip = await request(`/api/trips/${tripId}`, { cookie: ownerCookie });
    assert.equal(trip.payload.trip.participants.length, 2);
    const [ownerParticipant, memberParticipant] = trip.payload.trip.participants;
    const defaultCategories = await request("/api/categories", { cookie: ownerCookie });
    assert.equal(defaultCategories.payload.categories.length, 5);
    const customCategory = await request("/api/categories", { method: "POST", cookie: ownerCookie, body: { name: "Fika", emoji: "☕" } });
    assert.equal(customCategory.response.status, 201, JSON.stringify(customCategory.payload));
    assert.match(customCategory.payload.createdSlug, /^custom-/);
    const customCategoryRecord = customCategory.payload.categories.find((item) => item.slug === customCategory.payload.createdSlug);
    assert.equal(customCategoryRecord.name, "Fika");
    const expense = await request(`/api/trips/${tripId}/expenses`, {
      method: "POST",
      cookie: ownerCookie,
      body: { title: "Middag", amount: "100.01", payerId: ownerParticipant.id, category: "food", splitMode: "equal", entries: [{ participantId: ownerParticipant.id, value: 1 }, { participantId: memberParticipant.id, value: 1 }] },
    });
    assert.equal(expense.response.status, 201, JSON.stringify(expense.payload));
    assert.equal(expense.payload.trip.totalCents, 10001);
    assert.equal(expense.payload.trip.expenses[0].expenseDate, null);
    assert.deepEqual(expense.payload.trip.expenses[0].shares.map((share) => share.amountCents), [5001, 5000]);

    // Regression: amount/split-value fields are plain text inputs (not type="number", which
    // silently rejects a comma decimal separator), so the server must accept the Swedish
    // comma-decimal format exactly like a period. Voided immediately after so it doesn't disturb
    // the trip's running totals used by assertions further down.
    const commaExpense = await request(`/api/trips/${tripId}/expenses`, {
      method: "POST", cookie: ownerCookie,
      body: { title: "Kommatest", amount: "45,50", payerId: ownerParticipant.id, category: "food", splitMode: "exact", entries: [{ participantId: ownerParticipant.id, value: "20,50" }, { participantId: memberParticipant.id, value: "25" }] },
    });
    assert.equal(commaExpense.response.status, 201, JSON.stringify(commaExpense.payload));
    const commaExpenseRecord = commaExpense.payload.trip.expenses.find((item) => item.title === "Kommatest");
    assert.equal(commaExpenseRecord.amountCents, 4550);
    assert.deepEqual(commaExpenseRecord.shares.map((share) => share.amountCents), [2050, 2500]);
    const commaExpenseVoided = await request(`/api/expenses/${commaExpenseRecord.id}`, { method: "DELETE", cookie: ownerCookie, body: {} });
    assert.equal(commaExpenseVoided.response.status, 200, JSON.stringify(commaExpenseVoided.payload));

    const memberCannotEdit = await request(`/api/expenses/${expense.payload.trip.expenses[0].id}`, {
      method: "PATCH",
      cookie: memberCookie,
      body: { title: "Manipulerad", amount: "75", payerId: memberParticipant.id, category: "other", splitMode: "equal", entries: [{ participantId: ownerParticipant.id, value: 1 }, { participantId: memberParticipant.id, value: 1 }] },
    });
    assert.equal(memberCannotEdit.response.status, 403);
    const edited = await request(`/api/expenses/${expense.payload.trip.expenses[0].id}`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: { title: "Middag uppdaterad", amount: "120.01", payerId: memberParticipant.id, expenseDate: "2026-12-11", category: customCategory.payload.createdSlug, splitMode: "exact", entries: [{ participantId: ownerParticipant.id, value: "60.01" }, { participantId: memberParticipant.id, value: "60.00" }] },
    });
    assert.equal(edited.response.status, 200, JSON.stringify(edited.payload));
    assert.equal(edited.payload.trip.totalCents, 12001);
    assert.equal(edited.payload.trip.expenses[0].title, "Middag uppdaterad");
    assert.equal(edited.payload.trip.expenses[0].payerId, memberParticipant.id);
    assert.deepEqual(edited.payload.trip.expenses[0].shares.map((share) => share.amountCents), [6001, 6000]);
    // Dates go out exactly as stored -- a timestamp here leaves the edit dialog's <input type="date"> blank.
    assert.equal(edited.payload.trip.expenses[0].expenseDate, "2026-12-11");
    assert.equal(edited.payload.trip.startDate, "2026-12-10");

    const statistics = await request("/api/statistics", { cookie: ownerCookie });
    assert.equal(statistics.response.status, 200, JSON.stringify(statistics.payload));
    assert.deepEqual(statistics.payload.summary, { expenseCount: 1, tripCount: 1, totalCents: 12001, averageCents: 12001 });
    assert.equal(statistics.payload.categories[0].name, "Fika");
    assert.equal(statistics.payload.categories[0].totalCents, 12001);
    assert.equal(statistics.payload.merchants[0].name, "Middag uppdaterad");
    assert.equal(statistics.payload.payers[0].name, memberParticipant.name);
    assert.equal(statistics.payload.trend[0].month, "2026-12");

    const quickTab = await request("/api/quick-tabs", {
      method: "POST", cookie: ownerCookie,
      body: { name: "Middag på Kajen", merchant: "Bistro Kajen", receiptDate: "2026-12-11", total: "150.01", items: [{ name: "Lager", quantity: 2, amount: "100.01" }, { name: "Pommes", quantity: 1, amount: "50.00" }] },
    });
    assert.equal(quickTab.response.status, 201, JSON.stringify(quickTab.payload));
    assert.equal(quickTab.payload.quickTab.items.length, 2);
    assert.deepEqual(quickTab.payload.quickTab.items.map((item) => ({ name: item.name, quantity: item.quantity, amountCents: item.amountCents })), [
      { name: "Lager", quantity: 2, amountCents: 10001 },
      { name: "Pommes", quantity: 1, amountCents: 5000 },
    ]);
    const quickTabId = quickTab.payload.quickTab.id;
    const quickPreview = await request("/api/invitations/preview", { method: "POST", body: { token: quickTab.payload.invitation.token } });
    assert.equal(quickPreview.payload.invitation.kind, "quick_tab");
    assert.equal(quickPreview.payload.invitation.quickTabName, "Middag på Kajen");

    // Regression: generating a second invitation must not revoke the first one. It used to — every
    // "Bjud in" click revoked whatever invitation was currently active, so the very first QR code
    // (the one auto-created at tab creation and likely already shared with the group) stopped working
    // the moment the owner reopened the tab and clicked "Bjud in" again for anyone who hadn't joined yet.
    const secondQuickTabInvite = await request(`/api/quick-tabs/${quickTabId}/invitations`, { method: "POST", cookie: ownerCookie, body: {} });
    assert.equal(secondQuickTabInvite.response.status, 201, JSON.stringify(secondQuickTabInvite.payload));
    assert.notEqual(secondQuickTabInvite.payload.invitation.token, quickTab.payload.invitation.token);
    const joinViaOriginalFirstInvite = await request("/api/quick-tabs/guest-join", {
      method: "POST", body: { token: quickTab.payload.invitation.token, name: "Först Ansluten", swishPhone: "0701110000" },
    });
    assert.equal(joinViaOriginalFirstInvite.response.status, 201, JSON.stringify(joinViaOriginalFirstInvite.payload));

    const anonymousQuickTab = await request(`/api/quick-tabs/${quickTabId}`);
    assert.equal(anonymousQuickTab.response.status, 401);
    const anonymousQuickTabEvents = await request(`/api/quick-tabs/${quickTabId}/events`);
    assert.equal(anonymousQuickTabEvents.response.status, 401);
    const outsiderQuickTabRead = await request(`/api/quick-tabs/${quickTabId}`, { cookie: erikCookie });
    assert.equal(outsiderQuickTabRead.response.status, 403);
    const outsiderQuickTabEvents = await request(`/api/quick-tabs/${quickTabId}/events`, { cookie: erikCookie });
    assert.equal(outsiderQuickTabEvents.response.status, 403);
    const guestJoin = await request("/api/quick-tabs/guest-join", {
      method: "POST", body: { token: quickTab.payload.invitation.token, name: "Erik Gäst", swishPhone: "0701112233" },
    });
    assert.equal(guestJoin.response.status, 201, JSON.stringify(guestJoin.payload));
    assert.equal(guestJoin.payload.quickTabId, quickTabId);
    const guestCookie = cookieFrom(guestJoin.response);
    assert.match(guestCookie, new RegExp(`^kompis_quick_guest_${quickTabId}=`));
    const guestDashboard = await request("/api/dashboard", { cookie: guestCookie });
    assert.equal(guestDashboard.response.status, 401);
    const joinedQuickTab = await request("/api/invitations/join", { method: "POST", cookie: memberCookie, body: { token: quickTab.payload.invitation.token } });
    assert.equal(joinedQuickTab.payload.quickTabId, quickTabId);
    const lagerItem = quickTab.payload.quickTab.items[0].id;
    const pommesItem = quickTab.payload.quickTab.items[1].id;
    await request(`/api/quick-tabs/${quickTabId}/claims`, { method: "POST", cookie: ownerCookie, body: { itemId: lagerItem, quantity: 1 } });
    const tooManyBeers = await request(`/api/quick-tabs/${quickTabId}/claims`, { method: "POST", cookie: memberCookie, body: { itemId: lagerItem, quantity: 2 } });
    assert.equal(tooManyBeers.response.status, 409);
    const memberClaims = await request(`/api/quick-tabs/${quickTabId}/claims`, { method: "POST", cookie: memberCookie, body: { itemId: lagerItem, quantity: 1 } });
    assert.equal(memberClaims.payload.quickTab.claimedCents, 10001);
    assert.equal(memberClaims.payload.quickTab.unclaimedCents, 5000);
    assert.equal(memberClaims.payload.quickTab.items[0].claimedQuantity, 2);
    assert.deepEqual(memberClaims.payload.quickTab.items[0].claims.map((claim) => claim.quantity), [1, 1]);
    assert.equal(memberClaims.payload.quickTab.members.find((item) => item.role === "owner").swishPhone, "+46701234567");
    assert.deepEqual(Object.fromEntries(memberClaims.payload.quickTab.personTotals.map((item) => [item.name, item.amountCents])), {
      Victor: 5001, "Erik Gäst": 0, Anna: 5000, "Först Ansluten": 0,
    });
    const guestClaims = await request(`/api/quick-tabs/${quickTabId}/claims`, { method: "POST", cookie: guestCookie, body: { itemId: pommesItem, quantity: 1 } });
    assert.equal(guestClaims.response.status, 200, JSON.stringify(guestClaims.payload));
    assert.equal(guestClaims.payload.quickTab.currentViewerKey.startsWith("g:"), true);
    assert.equal(guestClaims.payload.quickTab.claimedCents, 15001);
    assert.equal(guestClaims.payload.quickTab.unclaimedCents, 0);
    assert.deepEqual(Object.fromEntries(guestClaims.payload.quickTab.personTotals.map((item) => [item.name, item.amountCents])), {
      Victor: 5001, "Erik Gäst": 5000, Anna: 5000, "Först Ansluten": 0,
    });
    assert.equal(guestClaims.payload.quickTab.personTotals.find((item) => item.name === "Erik Gäst").swishPhone, "+46701112233");

    // Re-opening the same invitation link must reconnect the existing guest, not spawn a duplicate.
    const guestRejoin = await request("/api/quick-tabs/guest-join", {
      method: "POST", cookie: guestCookie, body: { token: quickTab.payload.invitation.token, name: "Erik Gäst", swishPhone: "0701112233" },
    });
    assert.equal(guestRejoin.response.status, 200, JSON.stringify(guestRejoin.payload));
    assert.equal(guestRejoin.payload.guest.id, guestJoin.payload.guest.id, "reopening the invitation link must reconnect the same guest, not create a new one");
    const afterRejoin = await request(`/api/quick-tabs/${quickTabId}`, { cookie: guestCookie });
    assert.equal(afterRejoin.payload.quickTab.members.filter((member) => member.name === "Erik Gäst").length, 1);
    assert.equal(afterRejoin.payload.quickTab.claimedCents, 15001, "the guest's existing claim must survive reopening the link");

    // Re-opening the same invitation link while already an authenticated member must also be idempotent.
    const memberRejoin = await request("/api/invitations/join", { method: "POST", cookie: memberCookie, body: { token: quickTab.payload.invitation.token } });
    assert.equal(memberRejoin.response.status, 200, JSON.stringify(memberRejoin.payload));
    const afterMemberRejoin = await request(`/api/quick-tabs/${quickTabId}`, { cookie: ownerCookie });
    assert.equal(afterMemberRejoin.payload.quickTab.members.filter((member) => member.name === "Anna").length, 1);

    // Payment tracking: Swish can't be verified by a non-merchant app, so this is trust-based --
    // only the owner (who actually receives the money) may mark someone as paid, not the payer
    // themselves and not other guests.
    const guestViewerKey = `g:${guestJoin.payload.guest.id}`;
    const memberViewerKey = `u:${registration.payload.user.id}`;
    const memberCannotMarkPaid = await request(`/api/quick-tabs/${quickTabId}/payments`, { method: "POST", cookie: memberCookie, body: { viewerKey: guestViewerKey, paid: true } });
    assert.equal(memberCannotMarkPaid.response.status, 403);
    const unknownViewerRejected = await request(`/api/quick-tabs/${quickTabId}/payments`, { method: "POST", cookie: ownerCookie, body: { viewerKey: "u:999999", paid: true } });
    assert.equal(unknownViewerRejected.response.status, 404);
    const guestMarkedPaid = await request(`/api/quick-tabs/${quickTabId}/payments`, { method: "POST", cookie: ownerCookie, body: { viewerKey: guestViewerKey, paid: true } });
    assert.equal(guestMarkedPaid.response.status, 200, JSON.stringify(guestMarkedPaid.payload));
    assert.ok(guestMarkedPaid.payload.quickTab.personTotals.find((item) => item.viewerKey === guestViewerKey).paidAt, "the guest must show as paid immediately");
    assert.equal(guestMarkedPaid.payload.quickTab.personTotals.find((item) => item.viewerKey === memberViewerKey).paidAt, null, "marking one person paid must not affect anyone else");
    const memberMarkedPaid = await request(`/api/quick-tabs/${quickTabId}/payments`, { method: "POST", cookie: ownerCookie, body: { viewerKey: memberViewerKey, paid: true } });
    assert.ok(memberMarkedPaid.payload.quickTab.personTotals.find((item) => item.viewerKey === memberViewerKey).paidAt);
    const guestReadsOwnPaidStatus = await request(`/api/quick-tabs/${quickTabId}`, { cookie: guestCookie });
    assert.ok(guestReadsOwnPaidStatus.payload.quickTab.personTotals.find((item) => item.viewerKey === guestViewerKey).paidAt, "a guest must be able to see their own paid status");
    const guestUnmarkedPaid = await request(`/api/quick-tabs/${quickTabId}/payments`, { method: "POST", cookie: ownerCookie, body: { viewerKey: guestViewerKey, paid: false } });
    assert.equal(guestUnmarkedPaid.payload.quickTab.personTotals.find((item) => item.viewerKey === guestViewerKey).paidAt, null, "unmarking must clear the paid status again");
    assert.ok(guestUnmarkedPaid.payload.quickTab.personTotals.find((item) => item.viewerKey === memberViewerKey).paidAt, "unmarking the guest must not affect the member's own paid status");

    const memberCannotCloseQuickTab = await request(`/api/quick-tabs/${quickTabId}/close`, { method: "POST", cookie: memberCookie, body: { closed: true } });
    assert.equal(memberCannotCloseQuickTab.response.status, 403);
    const closedQuickTab = await request(`/api/quick-tabs/${quickTabId}/close`, { method: "POST", cookie: ownerCookie, body: { closed: true } });
    assert.ok(closedQuickTab.payload.quickTab.closedAt);
    // The creator must always be able to generate a fresh invitation, even while the tab is closed
    // (e.g. to have it ready before reopening it later); only actually joining a closed tab is blocked.
    const reinviteAfterClose = await request(`/api/quick-tabs/${quickTabId}/invitations`, { method: "POST", cookie: ownerCookie, body: {} });
    assert.equal(reinviteAfterClose.response.status, 201, JSON.stringify(reinviteAfterClose.payload));
    assert.notEqual(reinviteAfterClose.payload.invitation.token, quickTab.payload.invitation.token);
    const joinClosedTabBlocked = await request("/api/quick-tabs/guest-join", {
      method: "POST", body: { token: reinviteAfterClose.payload.invitation.token, name: "Sen Gäst", swishPhone: "0701119999" },
    });
    assert.equal(joinClosedTabBlocked.response.status, 409);

    // Swedish characters must survive unmangled through validation, storage, and every API response —
    // participant names, expense titles, and quick-tab merchant/item names alike.
    const swedishParticipant = await request(`/api/trips/${tripId}/participants`, { method: "POST", cookie: ownerCookie, body: { name: "Åsa Öhman-Ångström", swishPhone: "0709998877" } });
    assert.equal(swedishParticipant.response.status, 201, JSON.stringify(swedishParticipant.payload));
    const addedSwedishParticipant = swedishParticipant.payload.trip.participants.find((item) => item.name === "Åsa Öhman-Ångström");
    assert.ok(addedSwedishParticipant, "participant name with å/ä/ö must round-trip exactly");
    const swedishExpense = await request(`/api/trips/${tripId}/expenses`, {
      method: "POST", cookie: ownerCookie,
      body: { title: "Räksmörgås, Öl och Blåbärspaj", amount: "3.00", payerId: ownerParticipant.id, category: "food", splitMode: "equal", entries: [{ participantId: ownerParticipant.id, value: 1 }] },
    });
    assert.equal(swedishExpense.response.status, 201, JSON.stringify(swedishExpense.payload));
    const swedishExpenseRecord = swedishExpense.payload.trip.expenses.find((item) => item.title === "Räksmörgås, Öl och Blåbärspaj");
    assert.ok(swedishExpenseRecord, "expense title with å/ä/ö must round-trip exactly");
    // Void it again immediately — this block only proves the round-trip, later totalCents assertions
    // assume the trip's earlier expense state.
    await request(`/api/expenses/${swedishExpenseRecord.id}`, { method: "DELETE", cookie: ownerCookie, body: {} });
    const swedishQuickTab = await request("/api/quick-tabs", {
      method: "POST", cookie: ownerCookie,
      body: { name: "Ångbåtsbryggan", merchant: "Ångbåtsbryggans Café", total: "189.00", items: [{ name: "Köttbullar med lingon", quantity: 2, amount: "189.00" }] },
    });
    assert.equal(swedishQuickTab.response.status, 201, JSON.stringify(swedishQuickTab.payload));
    assert.equal(swedishQuickTab.payload.quickTab.name, "Ångbåtsbryggan");
    assert.equal(swedishQuickTab.payload.quickTab.merchant, "Ångbåtsbryggans Café");
    assert.equal(swedishQuickTab.payload.quickTab.items[0].name, "Köttbullar med lingon");
    const rereadSwedishQuickTab = await request(`/api/quick-tabs/${swedishQuickTab.payload.quickTab.id}`, { cookie: ownerCookie });
    assert.equal(rereadSwedishQuickTab.payload.quickTab.items[0].name, "Köttbullar med lingon", "Swedish text must survive a fresh read from the database, not just an in-memory echo");
    const swedishSearch = await request(`/api/users/search?q=${encodeURIComponent("Öhman")}`, { cookie: ownerCookie });
    assert.deepEqual(swedishSearch.payload.users, [], "Åsa is a guest participant, not a registered user, so the Swedish-character search itself must still work without erroring");

    const quickTabList = await request("/api/quick-tabs", { cookie: memberCookie });
    assert.equal(quickTabList.payload.quickTabs[0].myClaimCount, 1);

    const archivedCategory = await request(`/api/categories/${customCategoryRecord.id}`, { method: "PATCH", cookie: ownerCookie, body: { archived: true } });
    assert.ok(archivedCategory.payload.categories.find((item) => item.id === customCategoryRecord.id).archivedAt);
    const rejectedArchivedCategory = await request(`/api/expenses/${expense.payload.trip.expenses[0].id}`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: { title: "Ska nekas", amount: "120.01", payerId: memberParticipant.id, category: customCategory.payload.createdSlug, splitMode: "equal", entries: [{ participantId: ownerParticipant.id, value: 1 }, { participantId: memberParticipant.id, value: 1 }] },
    });
    assert.equal(rejectedArchivedCategory.response.status, 400);

    // A real (tiny) PNG — the server re-normalizes every stored image with Sharp, so it must be
    // genuinely decodable, not just a valid magic-byte signature.
    const receiptBytes = Buffer.from("89504e470d0a1a0a0000000d4948445200000020000000200802000000fc18eda30000000970485973000003e8000003e801b57b526b00000031494441544889edd0310d000008c030fc9b0609bbf85a034b36fb6c048a45c9a26451b22859942c4a16258b9245e97dd1018b55f4a62fd707540000000049454e44ae426082", "hex");
    const receiptUploadResponse = await fetch(`${baseUrl}/api/expenses/${expense.payload.trip.expenses[0].id}/receipts`, {
      method: "POST",
      headers: { Cookie: ownerCookie, Origin: baseUrl, "Content-Type": "image/png", "X-File-Name": encodeURIComponent("middagskvitto.png") },
      body: receiptBytes,
    });
    const receiptUpload = await receiptUploadResponse.json();
    assert.equal(receiptUploadResponse.status, 201, JSON.stringify(receiptUpload));
    assert.equal(receiptUpload.trip.expenses[0].receipts.length, 1);
    const receiptId = receiptUpload.trip.expenses[0].receipts[0].id;
    // The server always re-encodes stored receipt images as normalized JPEG (strips metadata, caps
    // dimensions) regardless of the uploaded format, so the download is a JPEG, not a byte-identical PNG.
    assert.equal(receiptUpload.trip.expenses[0].receipts[0].fileName, "middagskvitto.jpg");
    assert.equal(receiptUpload.trip.expenses[0].receipts[0].mimeType, "image/jpeg");
    // Backend protection must never trust the client: correct magic bytes with an otherwise
    // malformed/undecodable body must be rejected, not silently stored as-is.
    const corruptImageBytes = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("this-is-not-a-real-png-body")]);
    const corruptUploadResponse = await fetch(`${baseUrl}/api/expenses/${expense.payload.trip.expenses[0].id}/receipts`, {
      method: "POST",
      headers: { Cookie: ownerCookie, Origin: baseUrl, "Content-Type": "image/png", "X-File-Name": "trasig.png" },
      body: corruptImageBytes,
    });
    assert.ok([413, 415].includes(corruptUploadResponse.status), `a correctly-signed but undecodable image must be rejected (413 or 415), not stored — got ${corruptUploadResponse.status}`);
    const downloadedReceipt = await fetch(`${baseUrl}/api/receipts/${receiptId}`, { headers: { Cookie: ownerCookie } });
    assert.equal(downloadedReceipt.headers.get("content-type"), "image/jpeg");
    const downloadedBytes = Buffer.from(await downloadedReceipt.arrayBuffer());
    assert.equal(downloadedBytes.subarray(0, 3).toString("hex"), "ffd8ff", "stored receipt must be a real, re-encoded JPEG");
    const outsiderReceiptRead = await request(`/api/receipts/${receiptId}`, { cookie: erikCookie });
    assert.equal(outsiderReceiptRead.response.status, 403);
    const memberCannotDeleteReceipt = await request(`/api/receipts/${receiptId}`, { method: "DELETE", cookie: memberCookie, body: {} });
    assert.equal(memberCannotDeleteReceipt.response.status, 403);

    const memberCannotVoid = await request(`/api/expenses/${expense.payload.trip.expenses[0].id}`, { method: "DELETE", cookie: memberCookie, body: {} });
    assert.equal(memberCannotVoid.response.status, 403);

    const voided = await request(`/api/expenses/${expense.payload.trip.expenses[0].id}`, { method: "DELETE", cookie: ownerCookie, body: {} });
    assert.equal(voided.response.status, 200);
    const afterVoid = await request(`/api/trips/${tripId}`, { cookie: ownerCookie });
    assert.equal(afterVoid.payload.trip.totalCents, 0);

    // contacts: saving a stranger is blocked until you actually share a trip or quick tab with them.
    const blockedContact = await request("/api/contacts", { method: "POST", cookie: memberCookie, body: { userId: erikId } });
    assert.equal(blockedContact.response.status, 403, JSON.stringify(blockedContact.payload));
    const erikJoinsTrip = await request(`/api/trips/${tripId}/participants`, { method: "POST", cookie: ownerCookie, body: { userId: erikId } });
    assert.equal(erikJoinsTrip.response.status, 201, JSON.stringify(erikJoinsTrip.payload));
    const allowedContact = await request("/api/contacts", { method: "POST", cookie: memberCookie, body: { userId: erikId } });
    assert.equal(allowedContact.response.status, 201, JSON.stringify(allowedContact.payload));

    // payments: only the payer, the recipient or a group manager can record one (bug report #10);
    // only its creator or a manager can void it.
    const erikCannotMarkOthersPaid = await request(`/api/trips/${tripId}/payments`, { method: "POST", cookie: erikCookie, body: { fromId: memberParticipant.id, toId: ownerParticipant.id, amount: "25.00" } });
    assert.equal(erikCannotMarkOthersPaid.response.status, 403, "a member outside the payment must not be able to mark it paid");
    const payment = await request(`/api/trips/${tripId}/payments`, { method: "POST", cookie: memberCookie, body: { fromId: memberParticipant.id, toId: ownerParticipant.id, amount: "25.00", note: "Swish" } });
    assert.equal(payment.response.status, 201, JSON.stringify(payment.payload));
    assert.equal(payment.payload.trip.payments[0].amountCents, 2500);
    const paymentId = payment.payload.trip.payments[0].id;
    const erikCannotVoidPayment = await request(`/api/payments/${paymentId}`, { method: "DELETE", cookie: erikCookie, body: {} });
    assert.equal(erikCannotVoidPayment.response.status, 403);
    const paymentVoided = await request(`/api/payments/${paymentId}`, { method: "DELETE", cookie: memberCookie, body: {} });
    assert.equal(paymentVoided.response.status, 200, JSON.stringify(paymentVoided.payload));

    // percentage split mode end-to-end through the HTTP API (the allocation math itself is covered in split.test.mjs).
    const percentageExpense = await request(`/api/trips/${tripId}/expenses`, { method: "POST", cookie: ownerCookie, body: { title: "Bensin", amount: "100", payerId: ownerParticipant.id, category: "travel", splitMode: "percentage", entries: [{ participantId: ownerParticipant.id, value: 60 }, { participantId: memberParticipant.id, value: 40 }] } });
    assert.equal(percentageExpense.response.status, 201, JSON.stringify(percentageExpense.payload));
    assert.deepEqual(percentageExpense.payload.trip.expenses[0].shares.map((share) => share.amountCents), [6000, 4000]);

    // concurrent receipt uploads on the same expense must never be able to exceed the per-expense cap.
    const concurrentReceipts = await Promise.all(Array.from({ length: 6 }, (_, index) => fetch(`${baseUrl}/api/expenses/${percentageExpense.payload.expenseId}/receipts`, {
      method: "POST",
      headers: { Cookie: ownerCookie, Origin: baseUrl, "Content-Type": "image/png", "X-File-Name": `race-${index}.png` },
      body: receiptBytes,
    })));
    const concurrentStatuses = concurrentReceipts.map((response) => response.status).sort((a, b) => a - b);
    assert.equal(concurrentStatuses.filter((status) => status === 201).length, 5, JSON.stringify(concurrentStatuses));
    assert.equal(concurrentStatuses.filter((status) => status === 409).length, 1, JSON.stringify(concurrentStatuses));

    const archived = await request(`/api/trips/${tripId}/archive`, { method: "POST", cookie: ownerCookie, body: { archived: true } });
    assert.ok(archived.payload.trip.archivedAt);
    const blockedWrite = await request(`/api/trips/${tripId}/payments`, { method: "POST", cookie: ownerCookie, body: { fromId: memberParticipant.id, toId: ownerParticipant.id, amount: "1" } });
    assert.equal(blockedWrite.response.status, 409);
    const memberCannotTrash = await request(`/api/trips/${tripId}/trash`, { method: "POST", cookie: memberCookie, body: { deleted: true } });
    assert.equal(memberCannotTrash.response.status, 403);
    const trashed = await request(`/api/trips/${tripId}/trash`, { method: "POST", cookie: ownerCookie, body: { deleted: true } });
    assert.equal(trashed.response.status, 200);
    const dashboardWithoutTrash = await request("/api/dashboard", { cookie: ownerCookie });
    assert.equal(dashboardWithoutTrash.payload.trips.length, 0);
    const hiddenTrip = await request(`/api/trips/${tripId}`, { cookie: ownerCookie });
    assert.equal(hiddenTrip.response.status, 404);
    const overviewWithTrash = await request("/api/admin", { cookie: ownerCookie });
    assert.ok(overviewWithTrash.payload.trips.find((item) => item.id === tripId).deletedAt);
    assert.equal(overviewWithTrash.payload.stats.deletedTripCount, 1);
    const untrashed = await request(`/api/trips/${tripId}/trash`, { method: "POST", cookie: ownerCookie, body: { deleted: false } });
    assert.equal(untrashed.response.status, 200);
    const restored = await request(`/api/trips/${tripId}/archive`, { method: "POST", cookie: ownerCookie, body: { archived: false } });
    assert.equal(restored.payload.trip.archivedAt, null);

    const privateTrip = await request("/api/trips", { method: "POST", cookie: memberCookie, body: { name: "Annas plan" } });
    assert.equal(privateTrip.response.status, 201, JSON.stringify(privateTrip.payload));
    assert.equal(privateTrip.payload.trip.startDate, null);
    const adminOverview = await request("/api/admin", { cookie: ownerCookie });
    assert.equal(adminOverview.response.status, 200, JSON.stringify(adminOverview.payload));
    assert.equal(adminOverview.payload.users.length, 3);
    assert.equal(adminOverview.payload.trips.length, 2);
    const adminCanOpenEveryTrip = await request(`/api/trips/${privateTrip.payload.trip.id}`, { cookie: ownerCookie });
    assert.equal(adminCanOpenEveryTrip.response.status, 200);
    assert.equal(adminCanOpenEveryTrip.payload.trip.role, "admin");

    // Bug reports: in-app reporting with automatic browser/context breadcrumbs and an optional
    // screenshot, so a future debugging session has real evidence instead of just "it didn't work".
    const bugReport = await request("/api/bug-reports", {
      method: "POST", cookie: memberCookie,
      body: { description: "Kunde inte markera betald på snabbnotan.", pageUrl: "http://example.test/#quick-tab-1", userAgent: "TestAgent/1.0", breadcrumbs: ["GET /api/quick-tabs/1 → 200", "POST /api/quick-tabs/1/payments → 403"] },
    });
    assert.equal(bugReport.response.status, 201, JSON.stringify(bugReport.payload));
    const bugReportId = bugReport.payload.id;
    const screenshotBytes = Buffer.from("89504e470d0a1a0a0000000d4948445200000020000000200802000000fc18eda30000000970485973000003e8000003e801b57b526b00000031494441544889edd0310d000008c030fc9b0609bbf85a034b36fb6c048a45c9a26451b22859942c4a16258b9245e97dd1018b55f4a62fd707540000000049454e44ae426082", "hex");
    const outsiderScreenshotUpload = await fetch(`${baseUrl}/api/bug-reports/${bugReportId}/screenshot`, {
      method: "POST", headers: { Cookie: ownerCookie, Origin: baseUrl, "Content-Type": "image/png" }, body: screenshotBytes,
    });
    assert.equal(outsiderScreenshotUpload.status, 403, "only the reporter may attach a screenshot to their own report");
    const ownScreenshotUpload = await fetch(`${baseUrl}/api/bug-reports/${bugReportId}/screenshot`, {
      method: "POST", headers: { Cookie: memberCookie, Origin: baseUrl, "Content-Type": "image/png" }, body: screenshotBytes,
    });
    assert.equal(ownScreenshotUpload.status, 201, JSON.stringify(await ownScreenshotUpload.json()));
    const adminOverviewWithBugReport = await request("/api/admin", { cookie: ownerCookie });
    const listedReport = adminOverviewWithBugReport.payload.bugReports.find((item) => item.id === bugReportId);
    assert.ok(listedReport, "the report must show up in the admin overview");
    assert.equal(listedReport.reporterName, "Anna");
    assert.equal(listedReport.hasScreenshot, true);
    assert.equal(listedReport.resolvedAt, null);
    assert.ok(listedReport.breadcrumbs.some((entry) => entry.includes("/api/quick-tabs/1/payments")), "breadcrumbs must be stored");
    const memberCannotResolveBugReport = await request(`/api/admin/bug-reports/${bugReportId}/resolve`, { method: "POST", cookie: memberCookie, body: { resolved: true } });
    assert.equal(memberCannotResolveBugReport.response.status, 403);
    const resolvedBugReport = await request(`/api/admin/bug-reports/${bugReportId}/resolve`, { method: "POST", cookie: ownerCookie, body: { resolved: true } });
    assert.equal(resolvedBugReport.response.status, 200, JSON.stringify(resolvedBugReport.payload));
    const bugReportScreenshotDownload = await fetch(`${baseUrl}/api/admin/bug-reports/${bugReportId}/screenshot`, { headers: { Cookie: ownerCookie } });
    assert.equal(bugReportScreenshotDownload.status, 200);
    assert.equal(bugReportScreenshotDownload.headers.get("content-type"), "image/jpeg");
    const memberCannotDeleteBugReport = await request(`/api/admin/bug-reports/${bugReportId}`, { method: "DELETE", cookie: memberCookie });
    assert.equal(memberCannotDeleteBugReport.response.status, 403);
    const deletedBugReport = await request(`/api/admin/bug-reports/${bugReportId}`, { method: "DELETE", cookie: ownerCookie });
    assert.equal(deletedBugReport.response.status, 200, JSON.stringify(deletedBugReport.payload));
    const missingBugReportDelete = await request(`/api/admin/bug-reports/${bugReportId}`, { method: "DELETE", cookie: ownerCookie });
    assert.equal(missingBugReportDelete.response.status, 404);

    // Admin email settings + Microsoft Graph test-send: only an admin may read or change them, the
    // client secret is write-only (GET never returns it, and omitting it on a resave keeps the old
    // one rather than clearing it), and a save/test round-trip actually talks to Graph (the mock).
    const memberCannotReadEmailSettings = await request("/api/admin/email-settings", { cookie: memberCookie });
    assert.equal(memberCannotReadEmailSettings.response.status, 403);
    const emailSettingsBeforeSave = await request("/api/admin/email-settings", { cookie: ownerCookie });
    assert.equal(emailSettingsBeforeSave.payload.configured, false);
    assert.equal(emailSettingsBeforeSave.payload.hasSecret, false);
    const memberCannotSaveEmailSettings = await request("/api/admin/email-settings", { method: "POST", cookie: memberCookie, body: { tenantId: "t", clientId: "c", clientSecret: "s", senderEmail: "no-reply@example.test" } });
    assert.equal(memberCannotSaveEmailSettings.response.status, 403);
    const emailSettingsSaved = await request("/api/admin/email-settings", { method: "POST", cookie: ownerCookie, body: { tenantId: "test-tenant", clientId: "test-client", clientSecret: "test-secret", senderEmail: "no-reply@example.test" } });
    assert.equal(emailSettingsSaved.response.status, 200, JSON.stringify(emailSettingsSaved.payload));
    assert.equal(emailSettingsSaved.payload.configured, true);
    assert.equal(emailSettingsSaved.payload.hasSecret, true);
    assert.equal(JSON.stringify(emailSettingsSaved.payload).includes("test-secret"), false, "the client secret must never be echoed back by the API");
    const emailSettingsResavedWithoutSecret = await request("/api/admin/email-settings", { method: "POST", cookie: ownerCookie, body: { tenantId: "test-tenant", clientId: "test-client", clientSecret: "", senderEmail: "no-reply@example.test" } });
    assert.equal(emailSettingsResavedWithoutSecret.payload.hasSecret, true, "omitting the secret on a resave must keep the existing one, not clear it");

    const memberCannotTestEmail = await request("/api/admin/email-settings/test", { method: "POST", cookie: memberCookie, body: {} });
    assert.equal(memberCannotTestEmail.response.status, 403);
    const testEmail = await request("/api/admin/email-settings/test", { method: "POST", cookie: ownerCookie, body: { recipientEmail: "victor@example.test" } });
    assert.equal(testEmail.response.status, 200, JSON.stringify(testEmail.payload));
    assert.equal(capturedEmails.length, 1, "the test-send must reach the mock Graph server exactly once");
    assert.equal(capturedEmails[0].authorization, "Bearer mock-graph-token");
    assert.equal(capturedEmails[0].body.message.toRecipients[0].emailAddress.address, "victor@example.test");
    assert.match(capturedEmails[0].body.message.subject, /testmail/i);

    // In-app OCR benchmark: admin-only (same pattern as email settings above), and a parser-mode run
    // (deterministic, no OCR/GPU) actually completes and reports sane, real numbers against the
    // committed corpus -- not just that the endpoint exists.
    const memberCannotReadOcrBenchmark = await request("/api/admin/ocr-benchmark", { cookie: memberCookie });
    assert.equal(memberCannotReadOcrBenchmark.response.status, 403);
    const memberCannotRunOcrBenchmark = await request("/api/admin/ocr-benchmark", { method: "POST", cookie: memberCookie, body: { mode: "parser" } });
    assert.equal(memberCannotRunOcrBenchmark.response.status, 403);
    const ocrBenchmarkStatusBeforeRun = await request("/api/admin/ocr-benchmark", { cookie: ownerCookie });
    assert.equal(ocrBenchmarkStatusBeforeRun.payload.available, true, "the benchmark corpus must be present in the test checkout");
    const finalBenchmarkRejected = await request("/api/admin/ocr-benchmark", { method: "POST", cookie: ownerCookie, body: { mode: "parser", split: "final" } });
    assert.equal(finalBenchmarkRejected.response.status, 400, "the admin API must never expose sealed final-evaluation truth");
    const arbitraryBenchmarkRejected = await request("/api/admin/ocr-benchmark", { method: "POST", cookie: ownerCookie, body: { mode: "parser", split: "../../private" } });
    assert.equal(arbitraryBenchmarkRejected.response.status, 400, "the admin API must reject arbitrary corpus paths");
    const ocrBenchmarkStarted = await request("/api/admin/ocr-benchmark", { method: "POST", cookie: ownerCookie, body: { mode: "parser" } });
    assert.equal(ocrBenchmarkStarted.response.status, 202, JSON.stringify(ocrBenchmarkStarted.payload));
    assert.equal(ocrBenchmarkStarted.payload.job.status, "running");
    assert.equal(ocrBenchmarkStarted.payload.job.split, "dev", "admin benchmark runs must default to development data only");
    let ocrBenchmarkFinished = null;
    for (let attempt = 0; attempt < 20 && !ocrBenchmarkFinished; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const polled = await request("/api/admin/ocr-benchmark", { cookie: ownerCookie });
      if (polled.payload.job?.status !== "running") ocrBenchmarkFinished = polled.payload.job;
    }
    assert.ok(ocrBenchmarkFinished, "the parser-mode benchmark should finish within 2 seconds");
    assert.equal(ocrBenchmarkFinished.status, "done", JSON.stringify(ocrBenchmarkFinished.error));
    assert.ok(ocrBenchmarkFinished.report.overall.itemF1 >= 0.95, `item F1 regressed: ${ocrBenchmarkFinished.report.overall.itemF1}`);
    assert.equal(ocrBenchmarkFinished.report.overall.falseMetadataItemsTotal, 0);

    // Payment reminders: available to any account (not just admins), and strictly scoped to debts
    // owed to the calling user -- a dedicated small trip with one precisely known unpaid debt, so
    // the aggregation and the reminder email content can be checked without depending on this
    // test's accumulated, harder-to-predict balances elsewhere.
    const reminderTrip = await request("/api/trips", { method: "POST", cookie: ownerCookie, body: { name: "Påminnelsetest" } });
    assert.equal(reminderTrip.response.status, 201, JSON.stringify(reminderTrip.payload));
    const reminderTripId = reminderTrip.payload.trip.id;
    const reminderInvite = await request(`/api/trips/${reminderTripId}/invitations`, { method: "POST", cookie: ownerCookie, body: {} });
    assert.equal(reminderInvite.response.status, 201, JSON.stringify(reminderInvite.payload));
    const reminderJoined = await request("/api/invitations/join", { method: "POST", cookie: memberCookie, body: { token: reminderInvite.payload.invitation.token } });
    assert.equal(reminderJoined.response.status, 200, JSON.stringify(reminderJoined.payload));
    const reminderTripLoaded = await request(`/api/trips/${reminderTripId}`, { cookie: ownerCookie });
    assert.equal(reminderTripLoaded.response.status, 200, JSON.stringify(reminderTripLoaded.payload));
    const reminderOwnerParticipant = reminderTripLoaded.payload.trip.participants.find((item) => item.name === "Victor");
    const reminderAnnaParticipant = reminderTripLoaded.payload.trip.participants.find((item) => item.name === "Anna");
    const reminderExpense = await request(`/api/trips/${reminderTripId}/expenses`, {
      method: "POST", cookie: ownerCookie,
      body: { title: "Hytta", amount: "200", payerId: reminderOwnerParticipant.id, category: "stay", splitMode: "equal", entries: [{ participantId: reminderOwnerParticipant.id, value: 1 }, { participantId: reminderAnnaParticipant.id, value: 1 }] },
    });
    assert.equal(reminderExpense.response.status, 201, JSON.stringify(reminderExpense.payload));
    const emailsBeforeDebtorReminds = capturedEmails.length;
    const debtorRemindersSent = await request("/api/remind-unpaid", { method: "POST", cookie: memberCookie, body: {} });
    assert.equal(debtorRemindersSent.response.status, 200, JSON.stringify(debtorRemindersSent.payload));
    assert.equal(debtorRemindersSent.payload.sent, 0, "Anna owes money but nobody owes Anna, so calling it as the debtor must send nothing");
    assert.equal(capturedEmails.length, emailsBeforeDebtorReminds, "no email must go out when the caller has no debtors");
    const remindersSent = await request("/api/remind-unpaid", { method: "POST", cookie: ownerCookie, body: {} });
    assert.equal(remindersSent.response.status, 200, JSON.stringify(remindersSent.payload));
    assert.ok(remindersSent.payload.sent >= 1, "Anna owes Victor money on the dedicated trip, so at least one reminder must go out");
    assert.equal(remindersSent.payload.errors.length, 0, JSON.stringify(remindersSent.payload.errors));
    const reminderEmail = capturedEmails.find((item) => item.body.message.toRecipients[0].emailAddress.address === "anna@example.test");
    assert.ok(reminderEmail, "Anna must receive a reminder for her half of the shared expense");
    assert.match(reminderEmail.body.message.subject, /Victor/, "the subject must identify who is asking for the money");
    assert.match(reminderEmail.body.message.body.content, /Påminnelsetest — till dig: 100,00 kr/);

    // A reminder can also be scoped to one group instead of the caller's whole debt picture --
    // same aggregation, narrowed by tripId, with access to that trip enforced via requireAccess.
    const scopedEmailsBefore = capturedEmails.length;
    const scopedRemindersSent = await request("/api/remind-unpaid", { method: "POST", cookie: ownerCookie, body: { tripId: reminderTripId } });
    assert.equal(scopedRemindersSent.response.status, 200, JSON.stringify(scopedRemindersSent.payload));
    assert.ok(scopedRemindersSent.payload.sent >= 1, "the trip-scoped reminder must still find Anna's debt on that trip");
    const scopedReminderEmail = capturedEmails.slice(scopedEmailsBefore).find((item) => item.body.message.toRecipients[0].emailAddress.address === "anna@example.test");
    assert.ok(scopedReminderEmail, "Anna must receive a trip-scoped reminder email");
    assert.match(scopedReminderEmail.body.message.subject, /Påminnelsetest/, "a trip-scoped subject must name the group");
    // A global admin (ownerCookie/Victor here) bypasses trip membership entirely via requireAccess,
    // so the "no access" case only bites for a non-admin -- Anna, who was never invited to this trip.
    const foreignTrip = await request("/api/trips", { method: "POST", cookie: ownerCookie, body: { name: "Bara Victors resa" } });
    assert.equal(foreignTrip.response.status, 201, JSON.stringify(foreignTrip.payload));
    const scopedToForeignTrip = await request("/api/remind-unpaid", { method: "POST", cookie: memberCookie, body: { tripId: foreignTrip.payload.trip.id } });
    assert.equal(scopedToForeignTrip.response.status, 403, "the caller must not be able to scope a reminder to a trip they don't belong to");

    // Group settings on the same trip, where Anna owes Victor exactly 100 kr: managers only, partial
    // payments can be refused, and interest is dated instead of retroactive.
    const settingsPath = `/api/trips/${reminderTripId}/settings`;
    const memberCannotChangeSettings = await request(settingsPath, { method: "PATCH", cookie: memberCookie, body: { interestEnabled: true } });
    assert.equal(memberCannotChangeSettings.response.status, 403);
    const strictSettings = await request(settingsPath, { method: "PATCH", cookie: ownerCookie, body: { allowPartialPayments: false, interestEnabled: true } });
    assert.equal(strictSettings.response.status, 200, JSON.stringify(strictSettings.payload));
    assert.equal(strictSettings.payload.trip.allowPartialPayments, false);
    assert.deepEqual(strictSettings.payload.trip.interest, { enabled: true, ratePercent: 1.45, graceDays: 30 });
    assert.equal(strictSettings.payload.trip.settlements[0].amountCents, 10000, "switching interest on must not change today's debt");
    const annaPays = (amount) => request(`/api/trips/${reminderTripId}/payments`, { method: "POST", cookie: memberCookie, body: { fromId: reminderAnnaParticipant.id, toId: reminderOwnerParticipant.id, amount } });
    assert.equal((await annaPays("50")).response.status, 409, "partial payments are switched off");
    // One year past the free period: 1.45 % of 100 kr.
    await inspect.query("UPDATE trip_interest_periods SET started_on = started_on - 500 WHERE trip_id = $1", [reminderTripId]);
    await inspect.query("UPDATE savings_rates SET valid_from = '2020-01-01'");
    await inspect.query("UPDATE expenses SET created_at = created_at - interval '395 days' WHERE trip_id = $1", [reminderTripId]);
    const grown = await request(`/api/trips/${reminderTripId}`, { cookie: ownerCookie });
    assert.equal(grown.payload.trip.settlements[0].amountCents, 10145);
    assert.equal(grown.payload.trip.settlements[0].interestCents, 145);
    const relaxedSettings = await request(settingsPath, { method: "PATCH", cookie: ownerCookie, body: { allowPartialPayments: true, interestEnabled: false } });
    assert.equal(relaxedSettings.payload.trip.interest.enabled, false);
    assert.equal(relaxedSettings.payload.trip.settlements[0].amountCents, 10145, "accrued interest stays when it is switched off");
    const partialPayment = await annaPays("51,45");
    assert.equal(partialPayment.response.status, 201, JSON.stringify(partialPayment.payload));
    assert.equal(partialPayment.payload.trip.settlements[0].amountCents, 5000);
    const owedDashboard = await request("/api/dashboard", { cookie: ownerCookie });
    assert.ok(owedDashboard.payload.remindableCents >= 5000, "money owed to Victor must be remindable whatever the net balance is");
    const debtorDashboard = await request("/api/dashboard", { cookie: memberCookie });
    assert.equal(debtorDashboard.payload.remindableCents, 0);
    const memberCannotSetRate = await request("/api/admin/savings-rate", { method: "POST", cookie: memberCookie, body: { ratePercent: "3" } });
    assert.equal(memberCannotSetRate.response.status, 403);
    const invalidRate = await request("/api/admin/savings-rate", { method: "POST", cookie: ownerCookie, body: { ratePercent: "" } });
    assert.equal(invalidRate.response.status, 400);
    const newRate = await request("/api/admin/savings-rate", { method: "POST", cookie: ownerCookie, body: { ratePercent: "1,50" } });
    assert.equal(newRate.payload.savingsRatePercent, 1.5);

    // Removing someone: managers only, never the owner, only when square, and the ledger stays intact.
    const annaPath = `/api/trips/${reminderTripId}/participants/${reminderAnnaParticipant.id}`;
    assert.equal((await request(annaPath, { method: "DELETE", cookie: memberCookie, body: {} })).response.status, 403);
    const inDebt = await request(annaPath, { method: "DELETE", cookie: ownerCookie, body: {} });
    assert.equal(inDebt.response.status, 409); assert.match(inDebt.payload.error, /skyldig/);
    assert.equal((await request(`/api/trips/${reminderTripId}/participants/${reminderOwnerParticipant.id}`, { method: "DELETE", cookie: ownerCookie, body: {} })).response.status, 409, "the owner stays");
    assert.equal((await annaPays("50")).payload.trip.settlements.length, 0);
    const oldLink = await request(`/api/trips/${reminderTripId}/invitations`, { method: "POST", cookie: ownerCookie, body: {} });
    const beforeRemoval = await request(`/api/trips/${reminderTripId}`, { cookie: ownerCookie });
    const removal = await request(annaPath, { method: "DELETE", cookie: ownerCookie, body: {} });
    assert.equal(removal.response.status, 200, JSON.stringify(removal.payload));
    assert.ok(removal.payload.trip.participants.find((item) => item.id === reminderAnnaParticipant.id).removedAt);
    assert.deepEqual([removal.payload.trip.balances, removal.payload.trip.totalCents], [beforeRemoval.payload.trip.balances, beforeRemoval.payload.trip.totalCents]);
    assert.equal((await request(`/api/trips/${reminderTripId}`, { cookie: memberCookie })).response.status, 403, "access ends");
    assert.equal((await request("/api/invitations/join", { method: "POST", cookie: memberCookie, body: { token: oldLink.payload.invitation.token } })).response.status, 404, "an old link must not let them back in");
    assert.equal((await request(annaPath, { method: "DELETE", cookie: ownerCookie, body: {} })).response.status, 404);
    const split = (ids) => ({ splitMode: "equal", entries: ids.map((participantId) => ({ participantId, value: 1 })) });
    const onNewExpense = await request(`/api/trips/${reminderTripId}/expenses`, { method: "POST", cookie: ownerCookie, body: { title: "Ny", amount: "10", payerId: reminderOwnerParticipant.id, category: "other", ...split([reminderOwnerParticipant.id, reminderAnnaParticipant.id]) } });
    assert.equal(onNewExpense.response.status, 409);
    const oldExpenseId = removal.payload.trip.expenses[0].id;
    const editOld = await request(`/api/expenses/${oldExpenseId}`, { method: "PATCH", cookie: ownerCookie, body: { title: "Hytta 2", amount: "200", payerId: reminderOwnerParticipant.id, category: "stay", ...split([reminderOwnerParticipant.id, reminderAnnaParticipant.id]) } });
    assert.equal(editOld.response.status, 200, JSON.stringify(editOld.payload));
    const addedBack = await request(`/api/trips/${reminderTripId}/participants`, { method: "POST", cookie: ownerCookie, body: { userId: registration.payload.user.id } });
    assert.equal(addedBack.payload.trip.participants.filter((item) => item.userId === registration.payload.user.id).length, 1, "the same row comes back");
    assert.equal(addedBack.payload.trip.participants.find((item) => item.id === reminderAnnaParticipant.id).removedAt, null);
    assert.equal((await request(`/api/trips/${reminderTripId}`, { cookie: memberCookie })).response.status, 200);

    // Push notifications: subscribe, confirm the row landed, toggle the account-level setting off
    // and back on, then unsubscribe and confirm the row is gone. No VAPID keys are configured for
    // this test process, so sendPushToUser stays a no-op throughout (already exercised implicitly by
    // every action above that wires it in) -- this only verifies the CRUD endpoints themselves.
    const subscribeResult = await request("/api/push/subscribe", {
      method: "POST", cookie: ownerCookie,
      body: { endpoint: "https://push.example.test/abc123", keys: { p256dh: "test-p256dh-key", auth: "test-auth-key" } },
    });
    assert.equal(subscribeResult.response.status, 201, JSON.stringify(subscribeResult.payload));
    const storedSubscription = await inspect.query("SELECT user_id, p256dh, auth FROM push_subscriptions WHERE endpoint = $1", ["https://push.example.test/abc123"]);
    assert.equal(storedSubscription.rows.length, 1, "subscribing must persist exactly one row for this endpoint");
    assert.equal(storedSubscription.rows[0].p256dh, "test-p256dh-key");
    const disableNotifications = await request("/api/notifications/settings", { method: "POST", cookie: ownerCookie, body: { enabled: false } });
    assert.equal(disableNotifications.response.status, 200, JSON.stringify(disableNotifications.payload));
    assert.equal(disableNotifications.payload.user.notificationsEnabled, false);
    const disabledInDb = await inspect.query("SELECT notifications_enabled FROM users WHERE id = $1", [storedSubscription.rows[0].user_id]);
    assert.equal(disabledInDb.rows[0].notifications_enabled, false);
    const reEnableNotifications = await request("/api/notifications/settings", { method: "POST", cookie: ownerCookie, body: { enabled: true } });
    assert.equal(reEnableNotifications.payload.user.notificationsEnabled, true, "the setting must be able to flip back on");
    const unsubscribeResult = await request("/api/push/unsubscribe", { method: "POST", cookie: ownerCookie, body: { endpoint: "https://push.example.test/abc123" } });
    assert.equal(unsubscribeResult.response.status, 200, JSON.stringify(unsubscribeResult.payload));
    const afterUnsubscribe = await inspect.query("SELECT 1 FROM push_subscriptions WHERE endpoint = $1", ["https://push.example.test/abc123"]);
    assert.equal(afterUnsubscribe.rows.length, 0, "unsubscribing must remove the row");

    // Forgot/reset password: identical generic response whether the address exists or not (no user
    // enumeration), a working end-to-end reset via the mocked email's real link, single-use tokens,
    // and every existing session for that user invalidated by a successful reset.
    const forgotUnknown = await request("/api/auth/forgot-password", { method: "POST", body: { email: "nobody@example.test" } });
    assert.equal(forgotUnknown.response.status, 200);
    const emailsBeforeForgot = capturedEmails.length;
    const forgotKnown = await request("/api/auth/forgot-password", { method: "POST", body: { email: "erik@example.test" } });
    assert.equal(forgotKnown.response.status, 200);
    assert.equal(forgotKnown.payload.message, forgotUnknown.payload.message, "the response must not reveal whether the address has an account");
    assert.equal(capturedEmails.length, emailsBeforeForgot + 1);
    const resetEmail = capturedEmails.at(-1);
    assert.equal(resetEmail.body.message.toRecipients[0].emailAddress.address, "erik@example.test");
    const resetLink = resetEmail.body.message.body.content.match(/https?:\/\/\S+/)?.[0];
    assert.ok(resetLink, "the reset email must contain a link");
    const resetToken = new URL(resetLink).hash.match(/^#reset-password=(.+)$/)?.[1];
    assert.ok(resetToken, "the link must carry a reset token");

    const invalidReset = await request("/api/auth/reset-password", { method: "POST", body: { token: "not-a-real-token", password: "another-new-password-1" } });
    assert.equal(invalidReset.response.status, 400);
    const hashBeforeReset = (await inspect.query("SELECT password_hash FROM users WHERE email = 'erik@example.test'")).rows[0].password_hash;
    const validReset = await request("/api/auth/reset-password", { method: "POST", body: { token: resetToken, password: "eriks-new-password-1" } });
    assert.equal(validReset.response.status, 200, JSON.stringify(validReset.payload));
    const hashAfterReset = (await inspect.query("SELECT password_hash FROM users WHERE email = 'erik@example.test'")).rows[0].password_hash;
    assert.notEqual(hashAfterReset, hashBeforeReset, "the stored password hash must actually change");
    const oldSessionInvalidated = await request("/api/session", { cookie: erikCookie });
    assert.equal(oldSessionInvalidated.payload.authenticated, false, "resetting the password must invalidate every existing session for that user");
    const reusedToken = await request("/api/auth/reset-password", { method: "POST", body: { token: resetToken, password: "another-attempt-1" } });
    assert.equal(reusedToken.response.status, 400, "a reset token must be single-use");

    const memberId = registration.payload.user.id;
    const promoted = await request(`/api/admin/users/${memberId}`, { method: "PATCH", cookie: ownerCookie, body: { isAdmin: true } });
    assert.equal(promoted.response.status, 200);
    assert.equal(promoted.payload.user.isAdmin, true);
    const demoted = await request(`/api/admin/users/${memberId}`, { method: "PATCH", cookie: ownerCookie, body: { isAdmin: false } });
    assert.equal(demoted.payload.user.isAdmin, false);

    // Demo mode: only an admin may enter, server-enforced regardless of what the client claims.
    const memberCannotEnterDemo = await request("/api/admin/demo/enter", { method: "POST", cookie: memberCookie, body: {} });
    assert.equal(memberCannotEnterDemo.response.status, 403);
    const realTripId = tripId;
    const enteredDemo = await request("/api/admin/demo/enter", { method: "POST", cookie: ownerCookie, body: {} });
    assert.equal(enteredDemo.response.status, 200, JSON.stringify(enteredDemo.payload));
    assert.equal(enteredDemo.payload.demoMode, true);
    const demoSession = await request("/api/session", { cookie: ownerCookie });
    assert.equal(demoSession.payload.demoMode, true);

    // Demo dashboard shows only fictional seeded trips, never the admin's real ones.
    const demoDashboard = await request("/api/dashboard", { cookie: ownerCookie });
    assert.deepEqual(demoDashboard.payload.trips.map((item) => item.name).sort(), ["Weekend i Göteborg", "Åre 2026"]);
    assert.deepEqual(demoDashboard.payload.contacts, [], "real contacts must never surface while in demo mode");
    const demoTripId = demoDashboard.payload.trips.find((item) => item.name === "Weekend i Göteborg").id;
    const demoTrip = await request(`/api/trips/${demoTripId}`, { cookie: ownerCookie });
    assert.equal(demoTrip.response.status, 200);
    assert.equal(demoTrip.payload.trip.participants.length, 5);
    assert.equal(demoTrip.payload.trip.expenses.length, 5);

    // A demo session must never reach a real trip, even one the admin genuinely owns — loadTrip
    // treats the context mismatch exactly like the trip not existing (404), not a bare 403, so it
    // doesn't even confirm the real trip's existence to a demo-context caller.
    const demoCannotReadRealTrip = await request(`/api/trips/${realTripId}`, { cookie: ownerCookie });
    assert.equal(demoCannotReadRealTrip.response.status, 404);
    // Writes that go straight through requireAccess (not loadTrip) still surface as 403.
    const demoCannotArchiveRealTrip = await request(`/api/trips/${realTripId}/archive`, { method: "POST", cookie: ownerCookie, body: { archived: true } });
    assert.equal(demoCannotArchiveRealTrip.response.status, 403);

    // Demo mode must never expose real contacts, send real invitations, or touch global admin data.
    for (const blocked of [
      () => request("/api/users/search?q=an", { cookie: ownerCookie }),
      () => request("/api/contacts", { cookie: ownerCookie }),
      () => request("/api/contacts", { method: "POST", cookie: ownerCookie, body: { userId: memberId } }),
      () => request("/api/admin", { cookie: ownerCookie }),
      () => request(`/api/admin/users/${memberId}`, { method: "PATCH", cookie: ownerCookie, body: { isAdmin: true } }),
      () => request("/api/friend-invitations", { method: "POST", cookie: ownerCookie, body: {} }),
      () => request(`/api/trips/${demoTripId}/invitations`, { method: "POST", cookie: ownerCookie, body: {} }),
      () => request("/api/admin/quick-tabs/999999", { method: "DELETE", cookie: ownerCookie }),
      () => request("/api/admin/bug-reports/999999/resolve", { method: "POST", cookie: ownerCookie, body: { resolved: true } }),
      () => request("/api/admin/email-settings", { cookie: ownerCookie }),
      () => request("/api/remind-unpaid", { method: "POST", cookie: ownerCookie, body: {} }),
    ]) {
      const result = await blocked();
      assert.equal(result.response.status, 403, JSON.stringify(result.payload));
    }

    // A trip created while demonstrating the app is isolated the same way as the seeded data.
    const demoCreatedTrip = await request("/api/trips", { method: "POST", cookie: ownerCookie, body: { name: "Admin-skapad demoresa" } });
    assert.equal(demoCreatedTrip.response.status, 201);
    assert.equal(demoCreatedTrip.payload.trip.participants.length, 1);
    const realDashboardBeforeExit = await request("/api/dashboard", { cookie: memberCookie });
    assert.equal(realDashboardBeforeExit.payload.trips.some((item) => item.name === "Admin-skapad demoresa"), false, "another user's real dashboard must never see demo trips");

    // Exiting demo mode discards every demo row and immediately restores the real context.
    const exitedDemo = await request("/api/admin/demo/exit", { method: "POST", cookie: ownerCookie, body: {} });
    assert.equal(exitedDemo.response.status, 200, JSON.stringify(exitedDemo.payload));
    assert.equal(exitedDemo.payload.demoMode, false);
    const afterExitSession = await request("/api/session", { cookie: ownerCookie });
    assert.equal(afterExitSession.payload.demoMode, false);
    const afterExitDashboard = await request("/api/dashboard", { cookie: ownerCookie });
    assert.equal(afterExitDashboard.payload.trips.some((item) => item.name === "Weekend i Göteborg"), false);
    assert.equal(afterExitDashboard.payload.trips.some((item) => item.id === realTripId), true, "the admin's real trips must be back after exiting demo mode");
    const demoTripGoneAfterExit = await request(`/api/trips/${demoTripId}`, { cookie: ownerCookie });
    assert.equal(demoTripGoneAfterExit.response.status, 404, "the demo trip's data must actually be deleted, not just hidden");

    // Admins can remove a quick tab entirely (no owner self-service delete exists, unlike trips'
    // archive/trash flow — a quick tab is meant to be short-lived, so this is a hard delete, not a
    // soft one, and every quick_tab_* row cascades on the FK).
    const disposableQuickTab = await request("/api/quick-tabs", {
      method: "POST", cookie: memberCookie,
      body: { name: "Ta bort mig", total: "42.00", items: [{ name: "Rad", quantity: 1, amount: "42.00" }] },
    });
    assert.equal(disposableQuickTab.response.status, 201, JSON.stringify(disposableQuickTab.payload));
    const disposableQuickTabId = disposableQuickTab.payload.quickTab.id;
    const memberCannotDeleteQuickTab = await request(`/api/admin/quick-tabs/${disposableQuickTabId}`, { method: "DELETE", cookie: memberCookie });
    assert.equal(memberCannotDeleteQuickTab.response.status, 403, "only a global admin may delete a quick tab, not even its own owner");
    const missingQuickTabDelete = await request("/api/admin/quick-tabs/999999", { method: "DELETE", cookie: ownerCookie });
    assert.equal(missingQuickTabDelete.response.status, 404);
    const adminDeletesQuickTab = await request(`/api/admin/quick-tabs/${disposableQuickTabId}`, { method: "DELETE", cookie: ownerCookie });
    assert.equal(adminDeletesQuickTab.response.status, 200, JSON.stringify(adminDeletesQuickTab.payload));
    const quickTabGoneAfterDelete = await request(`/api/quick-tabs/${disposableQuickTabId}`, { cookie: memberCookie });
    assert.equal(quickTabGoneAfterDelete.response.status, 403, "the quick tab and its access rows must actually be gone, not just hidden");
    const adminOverviewAfterDelete = await request("/api/admin", { cookie: ownerCookie });
    assert.equal(adminOverviewAfterDelete.payload.quickTabs.some((item) => item.id === disposableQuickTabId), false);
    assert.equal(adminOverviewAfterDelete.payload.activity[0].action, "quick_tab.deleted");

    const disabled = await request(`/api/admin/users/${memberId}`, { method: "PATCH", cookie: ownerCookie, body: { isDisabled: true } });
    assert.equal(disabled.response.status, 200);
    const disabledSession = await request("/api/dashboard", { cookie: memberCookie });
    assert.equal(disabledSession.response.status, 401);
  } catch (error) {
    await admin.end().catch(() => {});
    throw error;
  } finally {
    await inspect.end().catch(() => {});
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
    await new Promise((resolve) => graphMock.close(resolve));
  }

  const verification = new pg.Client({ connectionString: databaseUrl.toString() });
  await verification.connect();
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM audit_log WHERE action = 'expense.updated'")).rows[0].count), 2, "one ordinary edit and one of an expense with a removed member");
  const revision = (await verification.query("SELECT payload_json FROM audit_log WHERE action = 'expense.updated' ORDER BY id")).rows[0].payload_json;
  assert.equal(Number(revision.previous.amountCents), 10001);
  assert.deepEqual(revision.previous.shares.map((share) => Number(share.amountCents)), [5001, 5000]);
  // 1 from the original "Middag uppdaterad" void + 1 from voiding the comma-decimal regression
  // expense + 1 from voiding the Swedish-characters test expense.
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM audit_log WHERE action = 'expense.voided'")).rows[0].count), 3);
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM audit_log WHERE action = 'payment.voided'")).rows[0].count), 1);
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM audit_log WHERE action IN ('trip.deleted', 'trip.undeleted')")).rows[0].count), 2);
  // 1 from the original upload + 5 from the concurrent-upload race-condition test (the cap rejects the 6th).
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM audit_log WHERE action = 'receipt.created'")).rows[0].count), 6);
  // 2 from Anna's friend invitation + 2 from Erik's.
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM audit_log WHERE action IN ('friend_invitation.created', 'friend_invitation.joined')")).rows[0].count), 4);
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM expense_receipts")).rows[0].count), 0);
  assert.equal((await verification.query("SELECT voided_at IS NOT NULL voided FROM expenses WHERE title = 'Middag uppdaterad'")).rows[0].voided, true);
  assert.ok((await verification.query("SELECT expense_date FROM expenses WHERE title = 'Middag uppdaterad'")).rows[0].expense_date);
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM schema_migrations")).rows[0].count), 15);
  // 1 from "Middag på Kajen" + 1 from the Swedish-characters test quick tab ("Ångbåtsbryggan").
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM quick_tabs")).rows[0].count), 2);
  // "Erik Gäst" (claims below) + "Först Ansluten" (joined via the original first invite to prove it
  // still works after a second invitation was generated).
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM quick_tab_guests")).rows[0].count), 2);
  assert.equal(Number((await verification.query("SELECT COUNT(*) count FROM quick_tab_claims")).rows[0].count), 3);
  assert.equal(Number((await verification.query("SELECT quantity FROM quick_tab_items WHERE name = 'Lager'")).rows[0].quantity), 2);
  await verification.end();
  await admin.query(`DROP DATABASE ${databaseName} WITH (FORCE)`);
  await admin.end();
});
