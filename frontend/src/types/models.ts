export interface User {
  id: number;
  email: string;
  name: string;
  swishPhone: string | null;
  isAdmin: boolean;
  notificationsEnabled: boolean;
}

export interface InvitationPreview {
  kind: "trip" | "friend" | "quick_tab";
  inviterName: string;
  tripName?: string;
  quickTabName?: string;
}

export interface SessionResponse {
  authenticated: boolean;
  needsSetup: boolean;
  version: string;
  user?: User;
  demoMode: boolean;
  vapidPublicKey: string | null;
}

export interface Category {
  id: number;
  slug: string;
  name: string;
  emoji: string;
  isBuiltin: boolean;
  createdBy: number | null;
  archivedAt: string | null;
}

export interface TripSummary {
  id: number;
  name: string;
  startDate: string | null;
  endDate: string | null;
  archivedAt: string | null;
  role: "owner" | "member" | "admin";
  participantCount: number;
  totalCents: number;
  myBalanceCents: number;
  settlementCount: number;
}

export interface RecentExpense {
  id: number;
  tripId: number;
  tripName: string;
  title: string;
  amountCents: number;
  expenseDate: string | null;
  category: string;
  payerName: string;
}

export interface DashboardResponse {
  trips: TripSummary[];
  recentExpenses: RecentExpense[];
  contacts: User[];
  remindableCents: number;
}

export interface Participant {
  id: number;
  name: string;
  swishPhone: string | null;
  userId: number | null;
  removedAt: string | null;
  isOwner: boolean;
}

export interface Receipt {
  id: number;
  fileName: string;
  mimeType: string;
  byteSize: number;
  createdBy: number;
  createdAt: string;
}

export interface ExpenseShare {
  participantId: number;
  amountCents: number;
}

export interface ExpenseComment {
  id: number;
  body: string;
  authorName: string;
  createdBy: number;
  createdAt: string;
}

export interface Expense {
  id: number;
  payerId: number;
  title: string;
  amountCents: number;
  expenseDate: string | null;
  category: string;
  splitMode: "equal" | "percentage" | "exact" | "shares";
  createdBy: number;
  shares: ExpenseShare[];
  receipts: Receipt[];
  comments: ExpenseComment[];
}

export interface Payment {
  id: number;
  fromId: number;
  toId: number;
  amountCents: number;
  note: string | null;
  paidAt: string;
  createdBy: number;
}

export interface Settlement {
  fromId: number;
  toId: number;
  amountCents: number;
  interestCents: number;
}

export interface Trip {
  id: number;
  name: string;
  startDate: string | null;
  endDate: string | null;
  createdAt: string;
  archivedAt: string | null;
  deletedAt: string | null;
  role: "owner" | "member" | "admin";
  participants: Participant[];
  expenses: Expense[];
  payments: Payment[];
  balances: Record<string, number>;
  settlements: Settlement[];
  allowPartialPayments: boolean;
  interest: { enabled: boolean; ratePercent: number; graceDays: number };
  totalCents: number;
}

export interface QuickTabSummary {
  id: number;
  name: string;
  merchant: string | null;
  totalCents: number;
  closedAt: string | null;
  createdAt: string;
  role: "owner" | "member";
  itemCount: number;
  myClaimCount: number;
}

export interface QuickTabMember {
  viewerKey: string;
  userId: number | null;
  guestId: number | null;
  name: string;
  role: "owner" | "member";
  swishPhone: string | null;
}

export interface QuickTabClaim {
  viewerKey: string;
  name: string;
  quantity: number;
}

export interface QuickTabItem {
  id: number;
  name: string;
  amountCents: number;
  quantity: number;
  unitAmountCents: number;
  claimedQuantity: number;
  availableQuantity: number;
  claimedCents: number;
  claims: QuickTabClaim[];
}

export interface QuickTab extends Omit<QuickTabSummary, "itemCount" | "myClaimCount"> {
  receiptDate: string | null;
  hasReceipt: boolean;
  createdBy: number;
  currentViewerKey: string;
  members: QuickTabMember[];
  items: QuickTabItem[];
  claimedCents: number;
  unclaimedCents: number;
  totalQuantity: number;
  claimedQuantity: number;
  personTotals: Array<QuickTabMember & { amountCents: number; paidAt: string | null }>;
}

export interface InvitationResult {
  path: string;
  qrDataUrl: string;
  expiresAt?: string;
}

export interface OcrSuggestionItem {
  name: string;
  quantity: number;
  amount: string | number;
}

export interface OcrSuggestion {
  title?: string;
  amount?: string;
  expenseDate?: string;
  category?: string;
  items?: OcrSuggestionItem[];
}

export interface OcrAiStatus {
  status: string;
  durationMs?: number;
  retried?: boolean;
}

export interface OcrResponse {
  suggestion: OcrSuggestion;
  source: string;
  confidence?: number;
  needsReview?: boolean;
  assist?: { status: string; durationMs: number };
  ai?: OcrAiStatus;
  receipt?: {
    merchant: string | null; date: string | null; time: string | null; receiptNumber: string | null;
    currency: string | null; subtotalOre: number | null; totalOre: number | null; pantTotalOre: number | null;
    discounts: Array<{ label: string | null; amountOre: number | null }>;
    items: Array<{ rawName: string | null; normalizedName: string | null; quantity: number | null; unit: string | null; unitPriceOre: number | null; lineTotalOre: number | null; weightGrams: number | null; discountOre: number | null; pantOre: number | null; confidence: number }>;
  };
  validation?: { confidence: number; needsReview: boolean; arithmeticDeltaOre: number | null; signals: Array<{ code: string; severity: "info" | "warning" | "error"; value?: number | string | null }> };
}

export interface StatisticsResponse {
  summary: { expenseCount: number; tripCount: number; totalCents: number; averageCents: number };
  categories: RankItem[];
  merchants: RankItem[];
  payers: RankItem[];
  trend: Array<RankItem & { month: string }>;
}

export interface RankItem {
  name: string;
  emoji?: string;
  expenseCount: number;
  totalCents: number;
}

export interface AdminResponse {
  stats: {
    userCount: number;
    activeUserCount: number;
    activeTripCount: number;
    tripCount: number;
    deletedTripCount: number;
    totalCents: number;
  };
  users: Array<User & { isDisabled: boolean; createdAt: string; tripCount: number; createdTripCount: number }>;
  trips: Array<{
    id: number;
    name: string;
    startDate: string | null;
    endDate: string | null;
    archivedAt: string | null;
    deletedAt: string | null;
    createdAt: string;
    ownerName: string | null;
    memberCount: number;
    expenseCount: number;
    totalCents: number;
  }>;
  quickTabs: Array<{
    id: number;
    name: string;
    merchant: string | null;
    totalCents: number;
    closedAt: string | null;
    createdAt: string;
    ownerName: string | null;
    memberCount: number;
  }>;
  activity: Array<{
    id: number;
    action: string;
    entityType: string;
    entityId: number;
    createdAt: string;
    actorName: string | null;
    tripName: string | null;
  }>;
  bugReports: BugReport[];
  emailSettings: EmailSettings;
  savingsRatePercent: number;
}

export interface BugReport {
  id: number;
  description: string;
  pageUrl: string | null;
  userAgent: string | null;
  appVersion: string | null;
  breadcrumbs: string[];
  hasScreenshot: boolean;
  createdAt: string;
  resolvedAt: string | null;
  reporterName: string | null;
}

export interface EmailSettings {
  tenantId: string;
  clientId: string;
  senderEmail: string;
  hasSecret: boolean;
  configured: boolean;
  updatedAt: string | null;
}

export interface OcrBenchmarkAggregate {
  receiptCount: number; merchantAccuracy: number; dateAccuracy: number; totalAccuracy: number;
  itemPrecision: number; itemRecall: number; itemF1: number; nameSimilarity: number | null;
  priceAccuracy: number | null; quantityAccuracy: number | null;
  exactReconciliation: number; reconciledAfterKnownAdjustments: number; selfConsistencyRate: number;
  falseMetadataItemsTotal: number; receiptsNeedingReview: number;
  medianMs: number | null; p90Ms: number | null; p95Ms: number | null;
}

export interface OcrFixtureScore {
  id: string; category: string; difficulty: string; split: string;
  totalCorrect: boolean; financiallyReconciled: boolean; reconciledAfterKnownAdjustments: boolean;
  unmatchedTruthNames: string[]; unmatchedPredNames: string[]; falseMetadataItems: string[];
}

export interface OcrBenchmarkReport {
  mode: "parser" | "image"; split: string; fixtureCount: number; generatedAt: string;
  overall: OcrBenchmarkAggregate | null; dev: OcrBenchmarkAggregate | null; legacy: OcrBenchmarkAggregate | null;
  sources?: Record<string, number>;
  scores?: OcrFixtureScore[];
}

export interface OcrBenchmarkJob {
  mode: "parser" | "image"; split: string; status: "running" | "done" | "error";
  startedAt: number; completedAt?: number; progress: { completed: number; total: number };
  report?: OcrBenchmarkReport; error?: string;
}

export interface ReminderResult {
  sent: number;
  total: number;
  errors: string[];
}

export type View =
  | { page: "dashboard" }
  | { page: "trip"; id: number }
  | { page: "groups" }
  | { page: "quick-tab"; id: number }
  | { page: "quick-tabs" }
  | { page: "friends" }
  | { page: "statistics" }
  | { page: "more" }
  | { page: "admin" }
  | { page: "guide" };
