import type {
  Channel,
  CollectionMethod,
  Company,
  CompanyDocument,
  AIRouterDecision,
  ChatChannelDetail,
  DeclarationRecord,
  Employee,
  EmployeePayrollOverride,
  EmployeeProvisioningResult,
  EmployabilityCheck,
  InventoryMovement,
  Invoice,
  Message,
  Opportunity,
  PipelineSummary,
  OrganizationGroup,
  GroupMember,
  GroupRole,
  CustomRole,
  RolePermissionItem,
  CompanyUserRow,
  GroupLeadershipHistory,
  ContributionPlan,
  ContributionPayment,
  GroupTransaction,
  GroupExpense,
  GroupMeeting,
  GroupActivity,
  GroupVote,
  GroupChatRoom,
  GroupChatMessage,
  GroupDocument,
  GroupFinanceDashboard,
  GroupCalendarEvent,
  PaymentAccount,
  OpeningBalanceDto,
  OpeningBalancePayload,
  Payslip,
  PayrollRun,
  Product,
  SaleRecord,
  Task,
  TerasAlert,
  TerasAnalysisJob,
  TerasRecommendation,
  TerasScoreSnapshot,
  User
} from "../types/domain";
import i18n from "../i18n";

const API_URL = import.meta.env.VITE_API_URL ?? "http://127.0.0.1:8010/api";
const TOKEN_KEY = "kompta_access_token";

/**
 * Le token de session vit désormais EN MÉMOIRE uniquement (et non dans
 * localStorage), ce qui supprime le vecteur de vol de session par XSS.
 * La persistance de session entre rechargements est assurée par le cookie
 * HttpOnly posé par le backend (inaccessible au JS). Au démarrage, AuthContext
 * réhydrate ce token mémoire via /auth/refresh (authentifié par le cookie).
 *
 * Migration : on purge toute trace d'un ancien token persisté.
 */
try { localStorage.removeItem(TOKEN_KEY); } catch { /* SSR / privacy mode */ }
let _accessToken: string | null = null;

export type LoginResponse = {
  access_token: string;
  token_type: string;
  user: User;
  must_change_password: boolean;
};

export type CompanyCreatePayload = {
  company_name: string;
  legal_name?: string;
  industry?: string;
  organization_type?: string;
  country?: string;
};

export type CompanyMembership = {
  company_id: number;
  company_name: string;
  user_id: number;
  role: string;
};

export type CompanyRegistrationPayload = {
  company_name: string;
  legal_name: string;
  industry: string;
  organization_type: string;
  country: string;
  admin_full_name: string;
  admin_email: string;
  admin_phone: string;
  password: string;
  signatory_name?: string;
  accept_privacy?: boolean;
  accept_terms?: boolean;
  accept_disclaimer?: boolean;
};

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getToken(): string | null {
  return _accessToken;
}

export function setToken(token: string): void {
  _accessToken = token;
}

export function clearToken(): void {
  _accessToken = null;
}

// 401 auto-logout callback — set by AuthContext so api.ts can trigger logout outside React
let _onUnauthorized: (() => void) | null = null;
export function setUnauthorizedCallback(cb: () => void) { _onUnauthorized = cb; }

type ApiRequestOptions = RequestInit & {
  skipUnauthorizedLogout?: boolean;
};

function formatApiError(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== "object") return fallback;
  const detail = (payload as { detail?: unknown }).detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => {
        if (!item || typeof item !== "object") return String(item);
        const record = item as { msg?: unknown; loc?: unknown };
        const msg = typeof record.msg === "string" ? record.msg : "";
        const loc = Array.isArray(record.loc) ? record.loc.filter((part) => part !== "body").join(".") : "";
        return [loc, msg].filter(Boolean).join(" : ");
      })
      .filter(Boolean);
    return messages.length ? messages.join(" · ") : fallback;
  }
  return fallback;
}

async function readApiError(response: Response): Promise<string> {
  const fallback = response.statusText || `HTTP ${response.status}`;
  const text = await response.text();
  if (!text) return fallback;
  try {
    return formatApiError(JSON.parse(text), fallback);
  } catch {
    return text;
  }
}

async function readJsonResponse<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

async function request<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { skipUnauthorizedLogout = false, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers);
  const isFormData = typeof FormData !== "undefined" && fetchOptions.body instanceof FormData;
  // Ne pas forcer JSON si le body est un FormData (multipart géré par le navigateur).
  if (!isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = getToken();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, { ...fetchOptions, headers, credentials: "include" });
  } catch {
    throw new ApiError(
      0,
      `API indisponible sur ${API_URL}. Lance le backend sur le port 8010 avant de te connecter.`
    );
  }
  if (!response.ok) {
    const message = await readApiError(response);
    const isAuthPublicEndpoint =
      path === "/auth/login" ||
      path === "/auth/google" ||
      path === "/auth/code/request" ||
      path === "/auth/social/register" ||
      path === "/auth/code/verify" ||
      path === "/auth/request-reset" ||
      path === "/auth/reset-password";
    if (response.status === 401 && !skipUnauthorizedLogout && !isAuthPublicEndpoint) {
      _onUnauthorized?.();
    }
    throw new ApiError(response.status, message);
  }
  return readJsonResponse<T>(response);
}

async function requestBlob(path: string, options: RequestInit = {}): Promise<Blob> {
  const headers = new Headers(options.headers);
  const token = getToken();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const response = await fetch(`${API_URL}${path}`, { ...options, headers, credentials: "include" });
  if (!response.ok) {
    throw new ApiError(response.status, await readApiError(response));
  }
  return response.blob();
}

export const api = {
  login: (email: string, password: string, totp_code?: string) =>
    request<LoginResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, ...(totp_code ? { totp_code } : {}) })
    }),
  socialRegister: (payload: {
    provider: "google" | "apple"; credential: string; company_name: string; country: string;
    signatory_name: string; accept_privacy: boolean; accept_terms: boolean; accept_disclaimer: boolean;
  }) =>
    request<LoginResponse>("/auth/social/register", { method: "POST", body: JSON.stringify(payload) }),
  authMethods: () =>
    request<{ password: boolean; email_code: boolean; sms_code: boolean; google: boolean; apple: boolean }>("/auth/methods"),
  requestLoginCode: (identifier: string) =>
    request<{ sent: boolean; channel: "email" | "phone"; masked: string; expires_in: number }>("/auth/code/request", {
      method: "POST",
      body: JSON.stringify({ identifier })
    }),
  verifyLoginCode: (identifier: string, code: string, totp_code?: string) =>
    request<LoginResponse>("/auth/code/verify", {
      method: "POST",
      body: JSON.stringify({ identifier, code, ...(totp_code ? { totp_code } : {}) })
    }),
  authConfig: () =>
    request<{ google_enabled: boolean; google_client_id: string }>("/auth/config"),
  markOnboardingDone: () =>
    request<User>("/auth/onboarding-done", { method: "POST" }),
  googleLogin: (credential: string) =>
    request<LoginResponse>("/auth/google", {
      method: "POST",
      body: JSON.stringify({ credential })
    }),
  firstLoginChangePassword: (payload: { current_password: string; new_password: string }) =>
    request<User>("/auth/first-login-change-password", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  registerCompany: (payload: CompanyRegistrationPayload) =>
    request<LoginResponse>("/auth/register-company", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  createCompany: (payload: CompanyCreatePayload) =>
    request<LoginResponse>("/auth/companies", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  myCompanies: () => request<CompanyMembership[]>("/auth/my-companies"),
  switchCompany: (companyId: number) =>
    request<LoginResponse>(`/auth/switch-company/${companyId}`, { method: "POST" }),
  registerGroup: (payload: {
    full_name: string; email: string; phone?: string; password: string;
    group_name: string; group_type?: string; group_description?: string;
    country?: string; city?: string; currency?: string;
  }) =>
    request<LoginResponse>("/auth/register-group", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  me: () => request<User>("/auth/me"),
  realtimeTicket: () =>
    request<{ ticket: string; expires_in: number }>("/auth/realtime-ticket", { method: "POST" }),
  company: () => request<Company>("/company/profile"),
  updateCompany: (payload: Partial<Company>) =>
    request<Company>("/company/profile", {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  uploadCompanyLogo: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<Company>("/company/logo", { method: "POST", body: form });
  },
  deleteCompanyLogo: () => request<Company>("/company/logo", { method: "DELETE" }),
  companyLogoBlob: async (): Promise<Blob | null> => {
    try { return await requestBlob("/company/logo"); }
    catch { return null; }
  },
  resetWorkspace: () => request<{ status: string; message: string }>("/workspace/reset", { method: "POST" }),
  importBankStatement: (accountId: number, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<any>(`/treasury/accounts/${accountId}/statements/import`, { method: "POST", body: form });
  },
  rerunStatementMatch: (importId: number) =>
    request<any>(`/treasury/statements/${importId}/match`, { method: "POST" }),
  getBankStatementImport: (importId: number) => request<any>(`/treasury/statements/${importId}`),
  confirmStatementLine: (lineId: number, transactionId: number) =>
    request<any>(`/treasury/statements/lines/${lineId}/confirm`, {
      method: "POST",
      body: JSON.stringify({ transaction_id: transactionId }),
    }),
  createTransactionFromLine: (lineId: number) =>
    request<any>(`/treasury/statements/lines/${lineId}/create-transaction`, { method: "POST" }),
  ignoreStatementLine: (lineId: number) =>
    request<any>(`/treasury/statements/lines/${lineId}/ignore`, { method: "POST" }),
  paymentAccounts: () => request<PaymentAccount[]>("/payment-accounts"),
  createPaymentAccount: (payload: Partial<PaymentAccount>) =>
    request<PaymentAccount>("/payment-accounts", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updatePaymentAccount: (id: number, payload: Partial<PaymentAccount>) =>
    request<PaymentAccount>(`/payment-accounts/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  deletePaymentAccount: (id: number) =>
    request<void>(`/payment-accounts/${id}`, { method: "DELETE" }),
  connectStatus: () =>
    request<{ status: string; payouts_enabled: boolean; account_id: string; platform_fee_percent: number }>(
      "/payments/connect/status"
    ),
  startConnectOnboarding: (returnUrl: string, refreshUrl: string) =>
    request<{ onboarding_url: string; account_id: string }>(
      `/payments/connect/onboard?return_url=${encodeURIComponent(returnUrl)}&refresh_url=${encodeURIComponent(refreshUrl)}`,
      { method: "POST" }
    ),
  updatePlatformFee: (platform_fee_percent: number) =>
    request<{ platform_fee_percent: number }>("/payments/connect/fee", {
      method: "PATCH",
      body: JSON.stringify({ platform_fee_percent }),
    }),
  onboarding: () =>
    request<{ completion_score: number; steps: Array<{ key: string; label: string; done: boolean }> }>("/onboarding"),
  overview: (branch?: string) =>
    request<{
      company: string;
      branch: string | null;
      branches: string[];
      kpis: Record<string, number>;
      low_stock: Array<{ id: number; name: string; stock_quantity: number }>;
      compliance: { checks: Array<{ label: string; status: string }> };
    }>(branch ? `/reports/overview?branch=${encodeURIComponent(branch)}` : "/reports/overview"),
  employees: () => request<{ items: Employee[]; total: number; page: number; per_page: number; pages: number }>("/employees?per_page=500").then((r) => (Array.isArray(r) ? r : r.items ?? [])),
  myEmployeePayout: () => request<Employee>("/employees/me/payout"),
  updateMyEmployeePayout: (payload: {
    payout_method: string;
    payout_phone?: string;
    payout_bank_name?: string;
    payout_account_number?: string;
    payout_paypal_email?: string;
    confirm?: boolean;
  }) =>
    request<Employee>("/employees/me/payout", {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  createEmployee: (payload: Partial<Employee>) =>
    request<Employee>("/employees", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  quickCreateEmployee: (payload: {
    first_name: string;
    last_name: string;
    job_title: string;
    phone: string;
    email: string;
    employment_type: string;
    department: string;
    branch: string;
    salary: number;
    access_role: string;
    payout_method?: string;
    payout_phone?: string;
    payout_bank_name?: string;
    payout_account_number?: string;
    payout_paypal_email?: string;
  }) =>
    request<EmployeeProvisioningResult>("/employees/quick-create", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  resetEmployeeAccess: (employeeId: number) =>
    request<EmployeeProvisioningResult>(`/employees/${employeeId}/reset-access`, {
      method: "POST"
    }),
  updateEmployeeAccountStatus: (employeeId: number, account_status: string) =>
    request<Employee>(`/employees/${employeeId}/account-status`, {
      method: "PATCH",
      body: JSON.stringify({ account_status })
    }),
  downloadEmployeeContract: (employeeId: number) => requestBlob(`/employees/${employeeId}/contract`),
  documents: () => request<CompanyDocument[]>("/documents"),
  uploadDocument: (payload: { title: string; file: File; employee_id?: number }) => {
    const form = new FormData();
    form.append("title", payload.title);
    if (payload.employee_id) {
      form.append("employee_id", String(payload.employee_id));
    }
    form.append("file", payload.file);
    const token = getToken();
    const headers = new Headers();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return request<CompanyDocument>("/documents/upload", { method: "POST", headers, body: form });
  },
  analyzeDocument: (documentId: number) =>
    request<CompanyDocument>(`/documents/${documentId}/analyze`, {
      method: "POST"
    }),
  downloadDocument: (documentId: number) => requestBlob(`/documents/${documentId}/download`),
  submitEmployability: (employee_id: number) =>
    request<EmployabilityCheck>("/teras/employability", {
      method: "POST",
      body: JSON.stringify({ employee_id, include_documents: true })
    }),
  employabilityChecks: () => request<EmployabilityCheck[]>("/teras/employability"),
  terasScores: () => request<TerasScoreSnapshot[]>("/teras/scores"),
  terasRecommendations: () => request<TerasRecommendation[]>("/teras/recommendations"),
  analyzeTerasCompany: () =>
    request<TerasAnalysisJob>("/teras/analyze/company", {
      method: "POST"
    }),
  analyzeTerasRh: () =>
    request<TerasAnalysisJob>("/teras/analyze/rh", {
      method: "POST"
    }),
  analyzeTerasPayroll: () =>
    request<TerasAnalysisJob>("/teras/analyze/payroll", {
      method: "POST"
    }),
  analyzeTerasDeclaration: () =>
    request<TerasAnalysisJob>("/teras/analyze/declaration", {
      method: "POST"
    }),
  analyzeTerasDocuments: () =>
    request<TerasAnalysisJob>("/teras/analyze/documents", {
      method: "POST"
    }),
  analyzeTerasDocument: (documentId: number) =>
    request<TerasAnalysisJob>(`/teras/analyze/document/${documentId}`, {
      method: "POST"
    }),
  routeAi: (payload: { prompt: string; context_domain: string }) =>
    request<AIRouterDecision>("/ai/router", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  products: () => request<Product[]>("/products"),
  createProduct: (payload: Partial<Product>) =>
    request<Product>("/products", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  qrLabel: (id: number) =>
    request<{ product: Product; label: Record<string, string | number> }>(`/products/${id}/qr-label`, {
      method: "POST"
    }),
  createSale: (payload: { payment_method: string; payment_account_id?: number | null; payment_transaction_id?: number | null; client_id?: number | null; items: Array<{ product_id: number; quantity: number }>; discount_percent?: number; tva_enabled?: boolean; tax_rate?: number; idempotency_key?: string }) =>
    request<{ id: number; receipt_number: string; total_amount: number; payment_method: string; payment_account_label?: string; client_id?: number | null; client_name?: string; discount_percent?: number; discount_amount?: number; loyalty_points_earned?: number; items: Array<{ product_id: number; name: string; quantity: number; total: number }> }>(
      "/pos/sales",
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    ),
  posSales: (limit = 50) => request<SaleRecord[]>(`/pos/sales?limit=${limit}`),
  posReceiptPdf: (saleId: number) => requestBlob(`/pos/sales/${saleId}/receipt`),
  posSessionBalance: () =>
    request<{
      session_id: number;
      opening_balance_cents: number;
      cash_sales_cents: number;
      expected_cash_cents: number;
      opened_at: string;
      opened_by: string;
    } | null>("/pos/sessions/current/balance"),
  inventoryMovements: () => request<InventoryMovement[]>("/inventory/movements"),
  invoices: () => request<Invoice[]>("/invoices"),
  createInvoice: (payload: {
    customer_name: string;
    status: string;
    lines: Array<{ description: string; quantity: number; unit_price: number; tax_rate?: number }>;
    due_date?: string;
    notes?: string;
  }) =>
    request<Invoice>("/invoices", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateInvoice: (id: number, payload: Partial<Invoice>) =>
    request<Invoice>(`/invoices/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  deleteInvoice: (id: number, reason: string) =>
    request<void>(`/invoices/${id}`, { method: "DELETE", body: JSON.stringify({ reason }) }),
  payInvoice: (id: number, payload: { payment_method: string; payment_account_id?: number | null }) =>
    request<Invoice>(`/invoices/${id}/pay`, {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  relanceInvoice: (id: number) =>
    request<{ id: number; relance_count: number; last_relance_at: string }>(`/invoices/${id}/relance`, {
      method: "POST",
    }),
  tasks: () => request<Task[]>("/tasks"),
  createTask: (payload: Partial<Task>) =>
    request<Task>("/tasks", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateTask: (id: number, payload: Partial<Task>) =>
    request<Task>(`/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  reorderTasks: (items: { id: number; status: string; order_index: number }[]) =>
    request<Task[]>("/tasks/reorder", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  deleteTask: (id: number) =>
    request<{ status: string; task: Partial<Task> }>(`/tasks/${id}`, {
      method: "DELETE"
    }),
  uploadTaskProof: (id: number, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<Task>(`/tasks/${id}/proof`, { method: "POST", body: form });
  },
  updateProduct: (id: number, payload: Partial<Product>) =>
    request<Product>(`/products/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  deleteProduct: (id: number) =>
    request<void>(`/products/${id}`, { method: "DELETE" }),
  importProductsCsv: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    const token = getToken();
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return request<{ imported: number; errors: string[] }>("/products/import-csv", { method: "POST", headers, body: form });
  },
  importEmployeesCsv: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    const token = getToken();
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return request<{ imported: number; errors: string[] }>("/employees/import-csv", { method: "POST", headers, body: form });
  },
  refreshToken: () => request<{ access_token: string; token_type: string; user: User; must_change_password: boolean }>("/auth/refresh", { method: "POST" }),
  logout: () => request<{ status: string; revoked: boolean }>("/auth/logout", { method: "POST", skipUnauthorizedLogout: true }),

  /* ── Paiements réels (Stripe carte + MTN Mobile Money) ─────── */
  paymentsConfig: () =>
    request<{ stripe_enabled: boolean; stripe_publishable_key: string; momo_enabled: boolean }>("/payments/config"),
  createStripeIntent: (payload: { amount_cents: number; currency?: string; sale_id?: number; invoice_id?: number; description?: string }) =>
    request<{ transaction_id: number; client_secret: string; publishable_key: string; status: string }>(
      "/payments/stripe/intent", { method: "POST", body: JSON.stringify(payload) }),
  createMomoRequest: (payload: { amount_cents: number; currency?: string; payer_phone: string; sale_id?: number; invoice_id?: number; description?: string }) =>
    request<{ transaction_id: number; reference: string; status: string }>(
      "/payments/momo/request", { method: "POST", body: JSON.stringify(payload) }),
  paymentStatus: (txnId: number) =>
    request<{ id: number; provider: string; status: string; amount_cents: number; currency: string; failure_reason: string }>(
      `/payments/${txnId}/status`),

  /* ── Méthodes d'encaissement de l'entreprise (CEMAC) ───────── */
  listCollectionMethods: () =>
    request<{ methods: CollectionMethod[]; can_collect: boolean }>("/payments/methods"),
  upsertCollectionMethod: (payload: Partial<CollectionMethod> & { provider: string }) =>
    request<CollectionMethod>("/payments/methods", { method: "POST", body: JSON.stringify(payload) }),
  deleteCollectionMethod: (id: number) =>
    request<void>(`/payments/methods/${id}`, { method: "DELETE" }),
  startCardTest: () =>
    request<{ transaction_id: number; client_secret: string; publishable_key: string; amount_cents: number }>(
      "/payments/methods/card/test", { method: "POST" }),
  confirmCardTest: (txnId: number) =>
    request<{ verified: boolean; status: string; method?: CollectionMethod }>(
      `/payments/methods/card/test/confirm?transaction_id=${txnId}`, { method: "POST" }),
  recordDirectPayment: (payload: { method_id: number; amount_cents: number; currency?: string; sale_id?: number; invoice_id?: number; description?: string; customer_phone?: string }) =>
    request<{ id: number; provider: string; status: string; amount_cents: number; currency: string }>(
      "/payments/record", { method: "POST", body: JSON.stringify(payload) }),

  /* ── Abonnement plateforme (entreprise) ───────────────────── */
  subscriptionPlans: () => request<SubscriptionPlanDto[]>("/subscription/plans"),
  mySubscription: () => request<MySubscriptionDto>("/subscription/me"),
  validatePromo: (code: string, plan_code: string) =>
    request<{ valid: boolean; percent_off: number; discount_cents: number; final_cents: number; code?: string; description?: string }>(
      "/subscription/promo/validate", { method: "POST", body: JSON.stringify({ code, plan_code }) }),
  subscriptionCheckout: (payload: { plan_code: string; method: "card" | "momo" | "zola"; promo_code?: string; payer_phone?: string }) =>
    request<{
      method?: string; transaction_id?: number; status?: string; free?: boolean;
      client_secret?: string; publishable_key?: string; reference?: string;
      qr_payload?: string; instructions?: string; current_period_end?: string;
    }>("/subscription/checkout", { method: "POST", body: JSON.stringify(payload) }),
  confirmSubscription: (txnId: number) =>
    request<{ status: string; pending?: boolean; current_period_end?: string }>(
      `/subscription/confirm/${txnId}`, { method: "POST" }),

  /* ── Abonnement : gestion super-admin ─────────────────────── */
  adminPlans: () => request<SubscriptionPlanDto[]>("/admin/subscription/plans"),
  adminCreatePlan: (payload: Partial<SubscriptionPlanDto> & { code: string; name: string }) =>
    request<SubscriptionPlanDto>("/admin/subscription/plans", { method: "POST", body: JSON.stringify(payload) }),
  adminUpdatePlan: (id: number, payload: Partial<SubscriptionPlanDto>) =>
    request<SubscriptionPlanDto>(`/admin/subscription/plans/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminDeletePlan: (id: number) =>
    request<{ deleted: boolean; deactivated?: boolean }>(`/admin/subscription/plans/${id}`, { method: "DELETE" }),
  adminPromotions: () => request<PromotionDto[]>("/admin/subscription/promotions"),
  adminCreatePromo: (payload: Partial<PromotionDto> & { code: string }) =>
    request<PromotionDto>("/admin/subscription/promotions", { method: "POST", body: JSON.stringify(payload) }),
  adminUpdatePromo: (id: number, payload: Partial<PromotionDto>) =>
    request<PromotionDto>(`/admin/subscription/promotions/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminDeletePromo: (id: number) =>
    request<{ deleted: boolean }>(`/admin/subscription/promotions/${id}`, { method: "DELETE" }),
  adminCompanySubs: () => request<CompanySubRow[]>("/admin/subscription/companies"),
  adminSubSuspend: (companyId: number) =>
    request<{ company_id: number; company_status: string }>(`/admin/subscription/companies/${companyId}/suspend`, { method: "POST" }),
  adminSubReactivate: (companyId: number) =>
    request<{ company_id: number; company_status: string }>(`/admin/subscription/companies/${companyId}/reactivate`, { method: "POST" }),
  adminGrantCompany: (companyId: number, plan_code: string, days: number, unlimited = false, note = "") =>
    request<{ company_id: number; status: string; admin_granted: boolean; unlimited: boolean; current_period_end: string }>(
      `/admin/subscription/companies/${companyId}/grant`, { method: "POST", body: JSON.stringify({ plan_code, days, unlimited, note }) }),
  createMovement: (payload: { product_id: number; movement_type: "in" | "out"; quantity: number; reason?: string; reference?: string }) =>
    request<{ id: number; product_id: number; movement_type: string; quantity: number; reason: string; reference: string; created_at: string; new_stock: number }>(
      "/inventory/movements", { method: "POST", body: JSON.stringify(payload) }
    ),
  scanProductQr: (qr: string) => request<Product>(`/products/scan/${encodeURIComponent(qr)}`),
  uploadProductImages: (productId: number, files: File[]) => {
    const form = new FormData();
    files.forEach((file) => form.append("files", file));
    const token = getToken();
    const headers = new Headers();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return request<Product>(`/products/${productId}/images`, { method: "POST", headers, body: form });
  },
  channels: () => request<Channel[]>("/chat/channels"),
  createChannel: (payload: { name: string; topic?: string; member_user_ids?: number[] }) =>
    request<Channel>("/chat/channels", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateChannelMembers: (channelId: number, member_user_ids: number[]) =>
    request<Channel>(`/chat/channels/${channelId}/members`, {
      method: "PATCH",
      body: JSON.stringify({ member_user_ids }),
    }),
  chatCompanyUsers: () => request<Array<{ id: number; full_name: string; role: string; email: string }>>("/chat/company-users"),
  channelDetail: (channelId: number) => request<ChatChannelDetail>(`/chat/channels/${channelId}/detail`),
  messages: (channelId: number) => request<Message[]>(`/chat/channels/${channelId}/messages`),
  sendMessage: (channelId: number, body: string) =>
    request<Message>(`/chat/channels/${channelId}/messages`, {
      method: "POST",
      body: JSON.stringify({ body })
    }),
  quickTaskFromMessage: (messageId: number) =>
    request<Task>(`/chat/messages/${messageId}/quick-task`, { method: "POST" }),
  payrollRuns: () => request<PayrollRun[]>("/payroll/runs"),
  createPayrollRun: (payload: { period: string; payment_account_id?: number | null; overrides?: EmployeePayrollOverride[] }) =>
    request<PayrollRun>("/payroll/runs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updatePayrollRunStatus: (id: number, status: string) =>
    request<PayrollRun>(`/payroll/runs/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  updatePayslip: (id: number, payload: Partial<{
    gross_pay: number; deductions: number; net_pay: number;
    payout_status: string; payout_destination: string; payout_method: string;
    bonus: number; overtime_pay: number; absence_deduction: number;
  }>) =>
    request<Payslip>(`/payroll/payslips/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  exportInvoice: (id: number, format: "html" | "pdf" = "html") => requestBlob(`/invoices/${id}/export?format=${format}`),
  exportPayrollRun: (id: number, format: "html" | "pdf" = "html") => requestBlob(`/payroll/runs/${id}/export?format=${format}`),
  massPaymentPayrollRun: (id: number) => requestBlob(`/payroll/runs/${id}/mass-payment`, { method: "POST" }),
  payrollTaxLiabilities: () =>
    request<{ cnss_due: number; cnss_due_cents: number; state_tax_due: number; state_tax_due_cents: number }>("/payroll/tax-liabilities"),
  remitPayrollTaxLiability: (payload: { code: "431" | "447"; amount: number; payment_method: string }) =>
    request<{ cnss_due: number; state_tax_due: number }>("/payroll/tax-liabilities/remit", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  terasAlerts: () => request<TerasAlert[]>("/teras/alerts"),
  createTaskFromTeras: (id: number) =>
    request<Task>(`/teras/alerts/${id}/create-task`, {
      method: "POST"
    }),
  writing: (payload: { content_type: string; tone: string; audience: string; notes: string }) =>
    request<{ draft: string; confidence: number; sources: string[] }>("/assistants/writing", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  declaration: (payload: { period: string; declaration_type: string }) =>
    request<{ case: string; status: string; confidence: number; missing_documents: string[]; checklist: string[] }>(
      "/assistants/declarations",
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    ),
  declarations: () => request<DeclarationRecord[]>("/declarations"),
  prepareDeclaration: (payload: { period: string; declaration_type: string }) =>
    request<DeclarationRecord>("/declarations/prepare", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  generateDeclaration: (payload: { period: string; declaration_type: string }) =>
    request<DeclarationRecord>("/declarations/generate", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  optimizeDeclaration: (payload: { period: string; declaration_type: string }) =>
    request<DeclarationRecord>("/declarations/optimize", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  downloadDeclarationPdf: (id: number) =>
    requestBlob(`/declarations/${id}/pdf`),

  /* ── Législation ── */
  legislationDocs: (category?: string) => {
    const qs = category ? `?category=${category}` : "";
    return request<LegislationDocumentDto[]>(`/legislation/documents${qs}`);
  },
  uploadLegislationDoc: (formData: FormData) =>
    request<LegislationDocumentDto>("/legislation/documents", { method: "POST", body: formData }),
  deleteLegislationDoc: (id: number) =>
    request<void>(`/legislation/documents/${id}`, { method: "DELETE" }),
  analyzeLegislationDoc: (id: number) =>
    request<LegislationDocumentDto>(`/legislation/documents/${id}/analyze`, { method: "POST" }),
  legislationContext: () =>
    request<{ context: string; doc_count: number; categories: string[] }>("/legislation/context"),

  /* ── Clients — Remises & fidélité ── */
  clientDiscounts: (clientId: number) =>
    request<ClientDiscountDto[]>(`/clients/${clientId}/discounts`),
  createClientDiscount: (clientId: number, payload: ClientDiscountCreateDto) =>
    request<ClientDiscountDto>(`/clients/${clientId}/discounts`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateClientDiscount: (clientId: number, discountId: number, payload: Partial<ClientDiscountCreateDto>) =>
    request<ClientDiscountDto>(`/clients/${clientId}/discounts/${discountId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteClientDiscount: (clientId: number, discountId: number) =>
    request<void>(`/clients/${clientId}/discounts/${discountId}`, { method: "DELETE" }),
  updateClientLoyalty: (clientId: number, payload: { points_delta?: number; loyalty_tier?: string; global_discount_percent?: number }) =>
    request<ClientDto>(`/clients/${clientId}/loyalty`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  /* ── Portail client (admin : provisionner l'accès) ── */
  setClientPortalPassword: (clientId: number) =>
    request<{ client_id: number; email: string | null; temporary_password: string; portal_enabled: boolean }>(
      "/portal/auth/set-password",
      { method: "POST", body: JSON.stringify({ client_id: clientId }) }
    ),

  /* ── Super-Admin (cross-tenant) ── */
  adminOverview: () =>
    request<{
      companies: number;
      users: number;
      employees: number;
      invoices: number;
      tickets_open: number;
      tickets_critical: number;
      alerts_open: number;
      sales_total: number;
    }>("/admin/overview"),
  adminCompanies: () =>
    request<Array<{
      id: number; name: string; legal_name: string; industry: string; country: string;
      completion_score: number; teras_score: number; users_count: number;
      employees_count: number; created_at: string | null;
      /** "active" | "suspended" */
      company_status?: string;
    }>>("/admin/companies"),
  adminCompanyDetail: (id: number) =>
    request<{
      company: { id: number; name: string; legal_name: string; industry: string; country: string; completion_score: number; teras_score: number };
      users: Array<{ id: number; email: string; full_name: string; role: string; account_status: string }>;
      stats: { invoices: number; sales_total: number; users_count: number };
      alerts: Array<{ id: number; title: string; severity: string; status: string; module: string }>;
    }>(`/admin/companies/${id}`),
  adminUsers: (params: { company_id?: number; search?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.company_id) qs.set("company_id", String(params.company_id));
    if (params.search) qs.set("search", params.search);
    const q = qs.toString();
    return request<Array<{
      id: number; email: string; full_name: string; role: string;
      department: string; branch: string; account_status: string;
      must_change_password: boolean;
      company_id: number; company_name: string;
      last_login_at: string | null; created_at: string | null;
    }>>(`/admin/users${q ? `?${q}` : ""}`);
  },
  adminUpdateUserStatus: (userId: number, account_status: string) =>
    request<{ id: number; account_status: string }>(`/admin/users/${userId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ account_status })
    }),
  adminTickets: (params: { status?: string; priority?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set("status", params.status);
    if (params.priority) qs.set("priority", params.priority);
    const q = qs.toString();
    return request<TicketDto[]>(`/admin/tickets${q ? `?${q}` : ""}`);
  },
  adminTicket: (id: number) => request<TicketDto>(`/admin/tickets/${id}`),
  adminUpdateTicket: (id: number, payload: { status?: string; priority?: string; category?: string; assignee_user_id?: number }) =>
    request<TicketDto>(`/admin/tickets/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminReplyTicket: (id: number, body: string) =>
    request<TicketDto>(`/admin/tickets/${id}/reply`, { method: "POST", body: JSON.stringify({ body }) }),
  adminAuditLogs: (limit = 100) =>
    request<Array<{
      id: number; actor_user_id: number | null; actor_name: string;
      target_user_id: number | null; target_name: string;
      action: string; details: string; company_id: number;
      created_at: string | null;
    }>>(`/admin/audit-logs?limit=${limit}`),
  adminLimuleInsights: () => request<AdminLimuleInsights>("/admin/limule/insights"),
  adminLimuleDataset: (params: { limit?: number; company_id?: number; module?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.company_id) qs.set("company_id", String(params.company_id));
    if (params.module) qs.set("module", params.module);
    const q = qs.toString();
    return request<LimuleTrainingRecord[]>(`/admin/limule/dataset${q ? `?${q}` : ""}`);
  },
  adminLimuleDatasetExport: (limit = 500) => requestBlob(`/admin/limule/dataset/export?limit=${limit}`),
  adminLimuleChat: (prompt: string) =>
    request<AdminLimuleChatResponse>("/admin/limule/chat", {
      method: "POST",
      body: JSON.stringify({ prompt }),
    }),

  /* ── User-side tickets (for tenants to open support tickets) ── */
  myTickets: () => request<TicketDto[]>("/tickets"),
  createTicket: (payload: { subject: string; body: string; priority?: string; category?: string }) =>
    request<TicketDto>("/tickets", { method: "POST", body: JSON.stringify(payload) }),

  /* ── Meetings (Lot A) ──────────────────────────────────────── */
  meetings: () => request<MeetingDto[]>("/meetings"),
  createMeeting: (payload: {
    title: string; start_at: string; end_at: string;
    tag?: string; tag_color?: string; location?: string; join_url?: string;
    agenda?: string; attendees?: string[];
  }) => request<MeetingDto>("/meetings", { method: "POST", body: JSON.stringify(payload) }),
  updateMeeting: (id: number, payload: Partial<MeetingDto>) =>
    request<MeetingDto>(`/meetings/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteMeeting: (id: number) =>
    request<void>(`/meetings/${id}`, { method: "DELETE" }),
  generateMeetingSummary: (id: number) =>
    request<MeetingDto>(`/meetings/${id}/generate-summary`, { method: "POST" }),

  /* ── AI Generations / Limule history ──────────────────────── */
  aiHistory: (limit = 50) => request<AIGenerationDto[]>(`/ai/history?limit=${limit}`),
  aiGenerate: (payload: { kind: string; title?: string; prompt: string; context?: string }) =>
    request<AIGenerationDto>("/ai/generate", { method: "POST", body: JSON.stringify(payload) }),
  aiDownload: (id: number) => requestBlob(`/ai/history/${id}/download`),
  aiContentPdf: (payload: { title: string; content: string; prompt?: string; kind?: string }) =>
    requestBlob("/ai/content/pdf", { method: "POST", body: JSON.stringify(payload) }),
  aiDelete: (id: number) =>
    request<void>(`/ai/history/${id}`, { method: "DELETE" }),

  /** Variables dynamiques Limule — catalogue + valeurs résolues depuis la DB */
  aiVariables: () =>
    request<{ catalogue: Record<string, string>; resolved: Record<string, string> }>("/ai/variables"),
  aiStatus: () =>
    request<{ provider: string; model: string; key_configured: boolean; user: string }>("/ai/status"),
  limuleContext: (params?: { page_path?: string; module?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page_path) qs.set("page_path", params.page_path);
    if (params?.module) qs.set("module", params.module);
    const q = qs.toString();
    return request<LimuleContextDto>(`/limule/context${q ? `?${q}` : ""}`);
  },
  limuleChat: (payload: {
    prompt: string;
    page_path?: string;
    module?: string;
    conversation_history?: Array<{ role: "user" | "assistant"; content: string }>;
  }) =>
    request<LimuleChatResponse>("/limule/chat", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /**
   * Streaming SSE du chat Limule (multi-tour).
   * onChunk(partialText) : appelé à chaque token avec le texte cumulé.
   * onDone(fullText, meta) : appelé à la fin avec le texte complet et les métadonnées.
   */
  limuleChatStream: async (
    payload: {
      prompt: string;
      page_path?: string;
      conversation_history?: Array<{ role: "user" | "assistant"; content: string }>;
    },
    onChunk: (partial: string) => void,
    onDone: (final: string, meta: {
      interactionId: number | null;
      intent: string;
      module: string;
      sources: string[];
      signals: LimuleSignal[];
    }) => void,
    onError?: (err: Error) => void,
  ): Promise<void> => {
    const token = getToken();
    let text = "";
    let meta = { interactionId: null as number | null, intent: "question", module: "global", sources: [] as string[], signals: [] as LimuleSignal[] };
    try {
      const response = await fetch(`${API_URL}/limule/chat/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new ApiError(response.status, `HTTP ${response.status}`);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6).trim();
          if (data === "[DONE]") { onDone(text, meta); return; }
          try {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            if (typeof parsed.delta === "string") { text += parsed.delta; onChunk(text); }
            if (parsed.done === true) {
              meta = {
                interactionId: typeof parsed.interaction_id === "number" ? parsed.interaction_id : null,
                intent: typeof parsed.intent === "string" ? parsed.intent : "question",
                module: typeof parsed.module === "string" ? parsed.module : "global",
                sources: Array.isArray(parsed.sources) ? parsed.sources as string[] : [],
                signals: Array.isArray(parsed.signals) ? parsed.signals as LimuleSignal[] : [],
              };
            }
            if (parsed.error) throw new Error(String(parsed.error));
          } catch (pe) { if (pe instanceof ApiError) throw pe; }
        }
      }
      onDone(text, meta);
    } catch (e) {
      onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  },

  limuleChatHistory: (limit = 12) => request<LimuleChatHistoryItem[]>(`/limule/chat/history?limit=${limit}`),

  /** Historique compact des Q&A Limule (sidebar « Mes dernières questions »). */
  limuleHistory: (limit = 30) => request<LimuleHistoryItem[]>(`/limule/history?limit=${limit}`),

  /** Alertes proactives Limule pour le dashboard. */
  limuleAlerts: () => request<LimuleDashboardAlert[]>("/limule/alerts"),
  limuleBusinessInsights: () => request<BusinessInsightsDto>("/limule/business-insights"),

  /** Conversion de devise via le backend (taux exchangerate.host + fallback). */
  currencyConvert: (amount: number, from: string, to: string) =>
    request<CurrencyConvertDto>(
      `/currency/convert?amount=${encodeURIComponent(amount)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    ),

  /** Tous les taux courants depuis une base. */
  currencyRates: (base = "XAF") =>
    request<CurrencyRatesDto>(`/currency/rates?base=${encodeURIComponent(base)}`),
  limuleFeedback: (interactionId: number, payload: { rating?: number; feedback?: string }) =>
    request<{ id: number; rating: number | null; feedback: string }>(
      `/limule/interactions/${interactionId}/feedback`,
      { method: "PATCH", body: JSON.stringify(payload) }
    ),
  limuleDeleteInteraction: (interactionId: number) =>
    request<void>(`/limule/interactions/${interactionId}`, { method: "DELETE" }),
  limuleClearHistory: () =>
    request<void>("/limule/chat/history", { method: "DELETE" }),

  /**
   * Génération Limule en streaming (SSE).
   * onChunk(partial) est appelé à chaque token reçu avec le texte cumulé.
   * onDone(final, id) est appelé à la fin avec le texte complet et l'ID persisté.
   * onError(err) est appelé en cas d'erreur.
   */
  aiGenerateStream: async (
    payload: { kind: string; title?: string; prompt: string; context?: string },
    onChunk: (partial: string) => void,
    onDone: (final: string, id: number | null) => void,
    onError?: (err: Error) => void,
  ): Promise<void> => {
    const token = getToken();
    let text = "";
    try {
      const response = await fetch(`${API_URL}/ai/generate/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        throw new ApiError(response.status, `HTTP ${response.status}`);
      }
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let genId: number | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6).trim();
          if (data === "[DONE]") {
            onDone(text, genId);
            return;
          }
          try {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            if (typeof parsed.delta === "string") {
              text += parsed.delta;
              onChunk(text);
            }
            if (parsed.done === true) {
              genId = typeof parsed.id === "number" ? parsed.id : null;
            }
            if (parsed.error) {
              throw new Error(String(parsed.error));
            }
          } catch (parseErr) {
            if (parseErr instanceof ApiError) throw parseErr;
            // JSON parse errors for non-JSON lines → ignore
          }
        }
      }
      onDone(text, genId);
    } catch (e) {
      onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  },

  /* ── Daily Notes ──────────────────────────────────────────── */
  notes: () => request<DailyNoteDto[]>("/notes"),
  createNote: (payload: { note_date: string; title?: string; body: string; pinned?: boolean }) =>
    request<DailyNoteDto>("/notes", { method: "POST", body: JSON.stringify(payload) }),
  updateNote: (id: number, payload: { title?: string; body?: string; pinned?: boolean }) =>
    request<DailyNoteDto>(`/notes/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteNote: (id: number) =>
    request<void>(`/notes/${id}`, { method: "DELETE" }),
  generateDailyNote: () => request<DailyNoteDto>("/notes/generate", { method: "POST" }),

  /* ── Company Modules ──────────────────────────────────────── */
  modules: () => request<CompanyModuleDto[]>("/company/modules"),
  toggleModule: (key: string, enabled: boolean) =>
    request<CompanyModuleDto>(`/company/modules/${key}`, {
      method: "PATCH", body: JSON.stringify({ enabled }),
    }),

  /* ── User Preferences ─────────────────────────────────────── */
  preferences: () => request<UserPreferenceDto>("/me/preferences", { skipUnauthorizedLogout: true }),
  updatePreferences: (payload: Partial<UserPreferenceDto>) =>
    request<UserPreferenceDto>("/me/preferences", {
      method: "PATCH", body: JSON.stringify(payload), skipUnauthorizedLogout: true,
    }),

  /* ── Taux de change ────────────────────────────────────────── */
  exchangeRates: () => request<{ quote_currency: string; base_currency: string; rate: number; is_override: boolean }[]>("/settings/exchange-rates"),
  updateExchangeRate: (currency: string, rate: number) =>
    request<{ quote_currency: string; base_currency: string; rate: number; is_override: boolean }>(`/settings/exchange-rates/${currency}`, {
      method: "PATCH", body: JSON.stringify({ rate }),
    }),

  /* ── Accounting aggregates ────────────────────────────────── */
  cashflow: (period = "month") =>
    request<CashFlowDto[]>(`/accounting/cashflow?period=${period}`),
  expenses: () => request<ExpenseDto[]>("/accounting/expenses"),
  syscemac: () => request<SyscemacDto[]>("/accounting/syscemac-status"),
  accountingOhadaReadiness: () => request<ReadinessReportDto>("/accounting/ohada-readiness"),

  /* ── Solde d'ouverture (trésorerie de départ) ─────────────── */
  getOpeningBalances: () => request<OpeningBalanceDto[]>("/accounting/opening-balance"),
  setOpeningBalance: (payload: OpeningBalancePayload) =>
    request<OpeningBalanceDto>("/accounting/opening-balance", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /* ── Reports revenue series ───────────────────────────────── */
  revenueSeries: (period = "month") =>
    request<RevenueSeriesDto[]>(`/reports/revenue-series?period=${period}`),
  revenueSeriesByYear: (year: number) =>
    request<RevenueSeriesDto[]>(`/reports/revenue-series?year=${year}`),

  /* ── Password reset ───────────────────────────────────────── */
  requestPasswordReset: (identifier: string) =>
    request<{ message: string; reset_token?: string; expires_in_minutes?: number; note?: string }>(
      "/auth/request-reset",
      { method: "POST", body: JSON.stringify({ identifier }) }
    ),
  resetPassword: (token: string, new_password: string) =>
    request<{ message: string }>("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ token, new_password }),
    }),

  /* ── AI Health ────────────────────────────────────────────── */
  aiHealth: () =>
    request<{ status: string; provider: string; latency_ms: number | null; model?: string | null; models?: string[] }>(
      "/ai/health"
    ),

  /* ── Two-Factor Authentication ────────────────────────────── */
  twoFaSetup: () =>
    request<{ qr_url?: string; provisioning_uri?: string; secret?: string }>("/auth/2fa/setup"),
  twoFaVerify: (code: string) =>
    request<{ valid: boolean }>("/auth/2fa/verify", { method: "POST", body: JSON.stringify({ code }) }),
  twoFaEnable: () =>
    request<{ enabled: boolean }>("/auth/2fa/enable", { method: "POST" }),
  twoFaDisable: () =>
    request<{ enabled: boolean }>("/auth/2fa/disable", { method: "POST" }),

  /* ── Payslip PDF download ─────────────────────────────────── */
  downloadPayslip: (payslipId: number) =>
    requestBlob(`/payroll/payslips/${payslipId}/download`),

  /* ── TERAS PDF export ─────────────────────────────────────── */
  terasExportReport: () =>
    fetch(`${API_URL}/teras/export-report`, {
      headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      credentials: "include",
    }),

  /* ── Audit logs ───────────────────────────────────────────── */
  auditLogs: (params?: { limit?: number; offset?: number; companyId?: number; allCompanies?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.offset) qs.set("offset", String(params.offset));
    if (params?.companyId) qs.set("company_id", String(params.companyId));
    if (params?.allCompanies) qs.set("all_companies", "true");
    return request<{ items: AuditLogDto[]; total: number } | AuditLogDto[]>(`/audit-logs?${qs.toString()}`)
      .then((r) => (Array.isArray(r) ? r : (r as { items: AuditLogDto[] }).items ?? []));
  },

  /* ── Meeting agenda ───────────────────────────────────────── */
  updateMeetingAgenda: (meetingId: number, agenda: string) =>
    request<{ id: number; agenda: string; updated: boolean }>(
      `/meetings/${meetingId}/agenda`,
      { method: "PATCH", body: JSON.stringify({ agenda }) }
    ),

  /* ── POS CSV export ───────────────────────────────────────── */
  posExportCsv: (params?: { date_from?: string; date_to?: string; product_id?: number }) => {
    const qs = new URLSearchParams();
    if (params?.date_from) qs.set("date_from", params.date_from);
    if (params?.date_to) qs.set("date_to", params.date_to);
    if (params?.product_id) qs.set("product_id", String(params.product_id));
    return fetch(`${API_URL}/pos/sales/export-csv?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      credentials: "include",
    });
  },

  /* ── Inventory report (CSV / PDF / IA) ────────────────────── */
  inventoryReport: (format: "csv" | "pdf") =>
    fetch(`${API_URL}/inventory/report?format=${format}`, {
      headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      credentials: "include",
    }),
  inventoryReportAi: () =>
    request<{ content: string; generated_at: string }>("/inventory/report/ai", {
      method: "POST",
    }),

  /* ── Inventory low stock ──────────────────────────────────── */
  lowStockProducts: () =>
    request<LowStockProductDto[]>("/inventory/low-stock"),

  /* ── Limule document intelligence ────────────────────────── */
  limuleAnalyzeDocument: (documentId: number) =>
    request<{
      id: number;
      title: string;
      document_type: string;
      ai_summary: string;
      ai_tags: string;
      confidence: number;
      text_length: number;
      parse_method: string;
      extracted: Record<string, unknown>;
    }>(`/limule/documents/${documentId}/analyze`, { method: "POST" }),

  limuleDocumentChat: (
    documentId: number,
    payload: { prompt: string; conversation_history?: Array<{ role: "user" | "assistant"; content: string }> },
  ) =>
    request<{
      interaction_id: number | null;
      response: string;
      document: { id: number; title: string; type: string; confidence: number; text_length: number };
      intent: string;
      module: string;
      sources: string[];
    }>(`/limule/documents/${documentId}/chat`, { method: "POST", body: JSON.stringify(payload) }),

  /* ── Investments ─────────────────────────────────────────── */
  investments: () => request<InvestmentDto[]>("/investments"),
  createInvestment: (payload: InvestmentCreateDto) =>
    request<InvestmentDto>("/investments", { method: "POST", body: JSON.stringify(payload) }),
  updateInvestment: (id: number, payload: Partial<InvestmentCreateDto>) =>
    request<InvestmentDto>(`/investments/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteInvestment: (id: number) =>
    request<void>(`/investments/${id}`, { method: "DELETE" }),
  searchTickers: (q: string) =>
    request<TickerSearchResult[]>(`/investments/search?q=${encodeURIComponent(q)}`),
  stockQuote: (ticker: string) =>
    request<StockQuoteDto>(`/investments/quote/${ticker}`),
  stockHistory: (ticker: string, period = "1y") =>
    request<StockHistoryPoint[]>(`/investments/history/${ticker}?period=${period}`),
  stockNews: (ticker: string) =>
    request<StockNewsItem[]>(`/investments/news/${ticker}`),
  stockNewsFr: (ticker: string) =>
    request<StockNewsItem[]>(`/investments/news-fr/${ticker}`),
  analyzeInvestment: (ticker: string, invId?: number) =>
    request<InvestmentAnalysisDto>(
      `/investments/analyze/${ticker}${invId ? `?inv_id=${invId}` : ""}`,
      { method: "POST" },
    ),
  analyzePortfolio: () =>
    request<{ analysis: string; generated_at: string; portfolio_snapshot: Record<string, number> }>(
      `/investments/analyze/portfolio`,
      { method: "POST" },
    ),
  downloadAnalysisPdf: (invId: number) =>
    fetch(`${API_URL}/investments/${invId}/analysis/pdf`, {
      headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      credentials: "include",
    }),

  /* ── Budget ──────────────────────────────────────────────── */
  budgetCategories: () => request<BudgetCategoryDto[]>("/budget/categories"),
  budgetSummary: (period?: string) =>
    request<BudgetSummaryDto[]>(`/budget/summary${period ? `?period=${period}` : ""}`),
  createBudgetCategory: (payload: BudgetCategoryCreateDto) =>
    request<BudgetCategoryDto>("/budget/categories", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateBudgetCategory: (id: number, payload: Partial<BudgetCategoryCreateDto>) =>
    request<BudgetCategoryDto>(`/budget/categories/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteBudgetCategory: (id: number) =>
    request<void>(`/budget/categories/${id}`, { method: "DELETE" }),

  /* ── Clients / CRM ───────────────────────────────────────── */
  clients: (params?: { status?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.search) qs.set("search", params.search);
    const q = qs.toString();
    return request<{ items: ClientDto[]; total: number } | ClientDto[]>(`/clients${q ? `?${q}` : ""}`).then((r) => (Array.isArray(r) ? r : (r as { items: ClientDto[] }).items ?? []));
  },
  clientStats: (id: number) => request<ClientStatsDto>(`/clients/${id}/stats`),
  createClient: (payload: Pick<ClientDto, "name" | "email" | "phone" | "address" | "city" | "country" | "notes" | "status">) =>
    request<ClientDto>("/clients", { method: "POST", body: JSON.stringify(payload) }),
  updateClient: (id: number, payload: Partial<Pick<ClientDto, "name" | "email" | "phone" | "address" | "city" | "country" | "notes" | "status">>) =>
    request<ClientDto>(`/clients/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteClient: (id: number) =>
    request<void>(`/clients/${id}`, { method: "DELETE" }),

  /* ── Fournisseurs / Achats (Phase B) ─────────────────────── */
  suppliers: (params?: { status?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.search) qs.set("search", params.search);
    const q = qs.toString();
    return request<{ items: SupplierDto[]; total: number } | SupplierDto[]>(`/suppliers${q ? `?${q}` : ""}`).then((r) => (Array.isArray(r) ? r : (r as { items: SupplierDto[] }).items ?? []));
  },
  supplierStats: (id: number) => request<SupplierStatsDto>(`/suppliers/${id}/stats`),
  createSupplier: (payload: Pick<SupplierDto, "name" | "email" | "phone" | "address" | "city" | "country" | "notes" | "status" | "tax_id" | "payment_terms_days">) =>
    request<SupplierDto>("/suppliers", { method: "POST", body: JSON.stringify(payload) }),
  updateSupplier: (id: number, payload: Partial<Pick<SupplierDto, "name" | "email" | "phone" | "address" | "city" | "country" | "notes" | "status" | "tax_id" | "payment_terms_days">>) =>
    request<SupplierDto>(`/suppliers/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteSupplier: (id: number) =>
    request<void>(`/suppliers/${id}`, { method: "DELETE" }),

  /* ── Réseau fournisseurs inter-entreprises ───────────────────── */
  searchCompanies: (q: string) =>
    request<CompanySearchResultDto[]>(`/companies/search?q=${encodeURIComponent(q)}`),
  connectSupplier: (supplierId: number, targetCompanyId: number) =>
    request<SupplierConnectionDto>(`/suppliers/${supplierId}/connect`, {
      method: "POST", body: JSON.stringify({ target_company_id: targetCompanyId }),
    }),
  connectCompanyDirect: (targetCompanyId: number) =>
    request<SupplierConnectionDto>("/suppliers/connect-company", {
      method: "POST", body: JSON.stringify({ target_company_id: targetCompanyId }),
    }),
  incomingSupplierConnections: (status?: string) =>
    request<SupplierConnectionDto[]>(`/supplier-connections/incoming${status ? `?status=${status}` : ""}`),
  outgoingSupplierConnections: () =>
    request<SupplierConnectionDto[]>("/supplier-connections/outgoing"),
  acceptSupplierConnection: (id: number) =>
    request<SupplierConnectionDto>(`/supplier-connections/${id}/accept`, { method: "POST" }),
  declineSupplierConnection: (id: number) =>
    request<SupplierConnectionDto>(`/supplier-connections/${id}/decline`, { method: "POST" }),
  receivedPurchaseOrders: (status?: string) =>
    request<PurchaseOrderDto[]>(`/purchase-orders/received${status ? `?status=${status}` : ""}`),
  supplierAcceptPurchaseOrder: (id: number) =>
    request<PurchaseOrderDto>(`/purchase-orders/${id}/supplier-accept`, { method: "POST" }),
  supplierDeclinePurchaseOrder: (id: number, reason: string) =>
    request<PurchaseOrderDto>(`/purchase-orders/${id}/supplier-decline`, { method: "POST", body: JSON.stringify({ reason }) }),

  purchaseOrders: (params?: { status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    const q = qs.toString();
    return request<{ items: PurchaseOrderDto[] } | PurchaseOrderDto[]>(`/purchase-orders${q ? `?${q}` : ""}`).then((r) => (Array.isArray(r) ? r : (r as { items: PurchaseOrderDto[] }).items ?? []));
  },
  purchaseOrder: (id: number) => request<PurchaseOrderDto>(`/purchase-orders/${id}`),
  createPurchaseOrder: (payload: {
    supplier_id: number; expected_date?: string | null; notes?: string;
    lines: { product_id?: number | null; description: string; quantity: number; unit_cost: number; tax_rate?: number }[];
  }) => request<PurchaseOrderDto>("/purchase-orders", { method: "POST", body: JSON.stringify(payload) }),
  approvePurchaseOrder: (id: number) => request<PurchaseOrderDto>(`/purchase-orders/${id}/approve`, { method: "POST" }),
  rejectPurchaseOrder: (id: number, reason: string) =>
    request<PurchaseOrderDto>(`/purchase-orders/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
  orderPurchaseOrder: (id: number) => request<PurchaseOrderDto>(`/purchase-orders/${id}/order`, { method: "POST" }),
  receivePurchaseOrder: (id: number) => request<PurchaseOrderDto>(`/purchase-orders/${id}/receive`, { method: "POST" }),
  payPurchaseOrder: (id: number, paymentMethod: string) =>
    request<PurchaseOrderDto>(`/purchase-orders/${id}/pay?payment_method=${encodeURIComponent(paymentMethod)}`, { method: "POST" }),
  deletePurchaseOrder: (id: number) => request<void>(`/purchase-orders/${id}`, { method: "DELETE" }),

  /* ── CRM léger — pipeline d'opportunités ─────────────────────── */
  crmOpportunities: (params?: { stage?: string }) => {
    const qs = new URLSearchParams();
    if (params?.stage) qs.set("stage", params.stage);
    const q = qs.toString();
    return request<Opportunity[]>(`/crm/opportunities${q ? `?${q}` : ""}`);
  },
  createOpportunity: (payload: {
    title: string;
    client_id?: number | null;
    contact_name?: string;
    contact_phone?: string;
    contact_email?: string;
    stage?: string;
    estimated_amount_cents?: number;
    probability_percent?: number;
    expected_close_date?: string | null;
    notes?: string;
  }) => request<Opportunity>("/crm/opportunities", { method: "POST", body: JSON.stringify(payload) }),
  updateOpportunity: (id: number, payload: Partial<Opportunity>) =>
    request<Opportunity>(`/crm/opportunities/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteOpportunity: (id: number) =>
    request<void>(`/crm/opportunities/${id}`, { method: "DELETE" }),
  crmPipelineSummary: () => request<PipelineSummary>("/crm/pipeline/summary"),
  convertOpportunityToInvoice: (id: number) =>
    request<{ invoice_id: number; invoice_number: string; client_id: number }>(`/crm/opportunities/${id}/convert-to-invoice`, { method: "POST" }),

  /* ── Transactions ─────────────────────────────────────────── */
  transactions: (params?: { category?: string; source_type?: string; date_from?: string; date_to?: string }) => {
    const q = new URLSearchParams();
    if (params?.category)    q.set("category",    params.category);
    if (params?.source_type) q.set("source_type", params.source_type);
    if (params?.date_from)   q.set("date_from",   params.date_from);
    if (params?.date_to)     q.set("date_to",     params.date_to);
    const qs = q.toString();
    return request<{ items: BankTransactionDto[]; total: number } | BankTransactionDto[]>(`/transactions${qs ? `?${qs}` : ""}`).then((r) => (Array.isArray(r) ? r : (r as { items: BankTransactionDto[] }).items ?? []));
  },
  transactionStats: () => request<TransactionStatsDto>("/transactions/stats"),
  createTransaction: (payload: BankTransactionCreateDto) =>
    request<BankTransactionDto>("/transactions", { method: "POST", body: JSON.stringify(payload) }),
  updateTransaction: (id: number, payload: BankTransactionUpdateDto) =>
    request<BankTransactionDto>(`/transactions/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteTransaction: (id: number) =>
    request<void>(`/transactions/${id}`, { method: "DELETE" }),
  createCashDeposit: (payload: CashDepositCreateDto) =>
    request<BankTransactionDto>("/transactions/cash-deposit", { method: "POST", body: JSON.stringify(payload) }),
  importTransactions: (file: File, sourceType?: string): Promise<TransactionImportResult> => {
    const form = new FormData();
    form.append("file", file);
    if (sourceType) form.append("source_type", sourceType);
    const token = getToken();
    return fetch(`${API_URL}/transactions/import`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: "include",
      body: form,
    }).then(async (res) => {
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: res.statusText }));
        throw new ApiError(res.status, (err as { detail: string }).detail ?? res.statusText);
      }
      return res.json() as Promise<TransactionImportResult>;
    });
  },
  exportTransactionsCsv: () =>
    fetch(`${API_URL}/transactions/export`, {
      headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      credentials: "include",
    }),

  /* ── Safe Mode ────────────────────────────────────────────── */
  safeMode: {
    export: async (): Promise<void> => {
      const token = getToken() ?? "";
      const res = await fetch(`${API_URL}/safe-mode/export`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "include",
      });
      if (!res.ok) throw new Error(i18n.t("safeMode.errExport", { defaultValue: "Export failed" }));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const cd = res.headers.get("Content-Disposition") ?? "";
      const match = cd.match(/filename=(.+)/);
      a.download = match ? match[1] : "kompta_safe_mode.pdf";
      a.href = url;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    },
    analyze: (file: File): Promise<{ status: string; preview?: SafeModePreview; snapshot?: object; message?: string }> => {
      const form = new FormData();
      form.append("file", file);
      return request("/safe-mode/analyze", { method: "POST", body: form });
    },
    restore: (snapshot: object, sections: string[]): Promise<{ status: string; restored: Record<string, number> }> =>
      request("/safe-mode/restore", { method: "POST", body: JSON.stringify({ snapshot, sections }) }),
  },

  /* ── Fiscal Deadlines ────────────────────────────────────────────── */
  fiscalDeadlines: (params?: { status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    const q = qs.toString();
    return request<FiscalDeadlineDto[]>(`/fiscal/deadlines${q ? `?${q}` : ""}`);
  },
  createFiscalDeadline: (p: Omit<FiscalDeadlineDto, "id" | "created_at">) =>
    request<FiscalDeadlineDto>("/fiscal/deadlines", { method: "POST", body: JSON.stringify(p) }),
  updateFiscalDeadline: (id: number, p: Partial<FiscalDeadlineDto>) =>
    request<FiscalDeadlineDto>(`/fiscal/deadlines/${id}`, { method: "PATCH", body: JSON.stringify(p) }),
  deleteFiscalDeadline: (id: number) =>
    request<void>(`/fiscal/deadlines/${id}`, { method: "DELETE" }),
  generateFiscalDeadlines: () =>
    request<FiscalDeadlineDto[]>("/fiscal/deadlines/generate", { method: "POST" }),
  fiscalVatSummary: (period?: string) =>
    request<VatSummaryDto>(`/fiscal/vat-summary${period ? `?period=${encodeURIComponent(period)}` : ""}`),

  /* ── Relances ─────────────────────────────────────────────────────── */
  sendRelance: (invoiceId: number) =>
    request<{ message: string; relance_count: number }>(`/invoices/${invoiceId}/relance`, { method: "POST" }),

  /* ── Analytics KPIs ───────────────────────────────────────────────── */
  analyticsKpis: () => request<AnalyticsKpisDto>("/analytics/kpis"),

  /* ── Admin Broadcast ──────────────────────────────────────────────── */
  adminBroadcast: (payload: { title: string; message: string; type: string; target_company_id?: number; target_company_ids?: number[]; target_user_ids?: number[] }) =>
    request<{ status: string; user_count: number; broadcast_id?: number }>("/admin/broadcast", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /** Diffusions admin persistées visibles par l'utilisateur courant (in-app). */
  notifications: () =>
    request<Array<{ id: number; title: string; message: string; type: string; created_at: string | null }>>(
      "/notifications"
    ),

  /* ── Admin System Flags ───────────────────────────────────────────── */
  adminSystemFlags: () =>
    request<Array<{ id: number; key: string; description: string; value: string; enabled: boolean }>>(
      "/admin/system/flags"
    ),
  adminCreateSystemFlag: (payload: { key: string; description: string; value: string; enabled: boolean }) =>
    request<{ id: number; key: string; description: string; value: string; enabled: boolean }>(
      "/admin/system/flags",
      { method: "POST", body: JSON.stringify(payload) }
    ),
  adminUpdateSystemFlag: (key: string, payload: { key?: string; description?: string; value?: string; enabled?: boolean }) =>
    request<{ id: number; key: string; description: string; value: string; enabled: boolean }>(
      `/admin/system/flags/${encodeURIComponent(key)}`,
      { method: "PATCH", body: JSON.stringify(payload) }
    ),
  adminDeleteSystemFlag: (key: string) =>
    request<void>(`/admin/system/flags/${encodeURIComponent(key)}`, { method: "DELETE" }),

  /* ── Admin System Health ──────────────────────────────────────────── */
  adminSystemHealth: () =>
    request<AdminSystemHealthDto>("/admin/system/health"),
  adminSystemPreflight: () =>
    request<AdminSystemPreflightDto>("/admin/system/preflight"),

  /* ── Admin Analytics Platform ────────────────────────────────────── */
  adminAnalyticsPlatform: () =>
    request<AdminAnalyticsPlatformDto>("/admin/analytics/platform"),
  adminAnalyticsTrends: (days = 90) =>
    request<AdminAnalyticsTrendsDto>(`/admin/analytics/trends?days=${days}`),

  /* ── Admin Activity Feed ──────────────────────────────────────────── */
  adminActivityFeed: () =>
    request<AdminActivityItemDto[]>("/admin/analytics/activity-feed"),

  /* ── Admin Impersonate ────────────────────────────────────────────── */
  adminImpersonate: (userId: number) =>
    request<{ token: string; user_email: string }>(`/admin/impersonate/${userId}`, { method: "POST" }),

  /* ── Admin Reset Password ─────────────────────────────────────────── */
  adminResetPassword: (userId: number) =>
    request<{ temp_password: string; must_change_password: boolean; message: string }>(`/admin/users/${userId}/reset-password`, { method: "POST" }),

  /* ── Admin Suspend/Reactivate Company ────────────────────────────── */
  adminSuspendCompany: (companyId: number, status: string) =>
    request<unknown>(`/admin/companies/${companyId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),

  /* ── Admin Feature Flags (aliases matching the task spec) ────────── */
  adminFeatureFlags: () =>
    request<FeatureFlagDto[]>("/admin/system/flags"),
  adminCreateFlag: (payload: Omit<FeatureFlagDto, "id" | "created_at">) =>
    request<FeatureFlagDto>("/admin/system/flags", { method: "POST", body: JSON.stringify(payload) }),
  adminUpdateFlag: (id: number, payload: Partial<FeatureFlagDto>) =>
    request<FeatureFlagDto>(`/admin/system/flags/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminDeleteFlag: (id: number) =>
    request<void>(`/admin/system/flags/${id}`, { method: "DELETE" }),

  /* ── Admin Onboarding Stats ───────────────────────────────────────── */
  adminOnboardingStats: () =>
    request<{
      total: number;
      advanced: number;
      medium: number;
      low: number;
      companies: Array<{
        id: number;
        name: string;
        has_employees: boolean;
        has_invoices: boolean;
        has_pos: boolean;
        has_documents: boolean;
        score: number;
        last_activity: string | null;
      }>;
    }>("/admin/onboarding-stats"),

  /* ── Admin Email ─────────────────────────────────────────────────── */
  adminEmailStatus: () =>
    request<{ enabled: boolean; host: string; from: string; provider: string }>("/admin/email-status"),

  adminTestEmail: (to: string) =>
    request<{ sent: boolean; message: string }>("/admin/test-email", {
      method: "POST",
      body: JSON.stringify({ to }),
    }),

  limuleDocumentChatStream: async (
    documentId: number,
    payload: { prompt: string; conversation_history?: Array<{ role: "user" | "assistant"; content: string }> },
    onChunk: (partial: string) => void,
    onDone: (final: string, meta: { interactionId: number | null; intent: string; module: string; sources: string[]; signals: LimuleSignal[] }) => void,
    onError?: (err: Error) => void,
  ): Promise<void> => {
    const token = getToken();
    let text = "";
    let meta = { interactionId: null as number | null, intent: "question", module: "documents", sources: [] as string[], signals: [] as LimuleSignal[] };
    try {
      const response = await fetch(`${API_URL}/limule/documents/${documentId}/chat/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new ApiError(response.status, `HTTP ${response.status}`);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6).trim();
          if (data === "[DONE]") { onDone(text, meta); return; }
          try {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            if (typeof parsed.delta === "string") { text += parsed.delta; onChunk(text); }
            if (parsed.done === true) {
              meta = {
                interactionId: typeof parsed.interaction_id === "number" ? parsed.interaction_id : null,
                intent: typeof parsed.intent === "string" ? parsed.intent : "question",
                module: typeof parsed.module === "string" ? parsed.module : "documents",
                sources: Array.isArray(parsed.sources) ? parsed.sources as string[] : [],
                signals: Array.isArray(parsed.signals) ? parsed.signals as LimuleSignal[] : [],
              };
            }
            if (parsed.error) throw new Error(String(parsed.error));
          } catch (pe) { if (pe instanceof ApiError) throw pe; }
        }
      }
      onDone(text, meta);
    } catch (e) {
      onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  },

  // ── Module Groupes & Organisations ─────────────────────────────────────
  groups: () => request<OrganizationGroup[]>("/groups"),
  groupPortfolioSummary: () => request<GroupPortfolioDto>("/groups/portfolio/summary"),
  group: (id: number) => request<OrganizationGroup>(`/groups/${id}`),
  createGroup: (payload: { name: string; type?: string; city?: string; currency?: string; description?: string }) =>
    request<OrganizationGroup>("/groups", { method: "POST", body: JSON.stringify(payload) }),
  updateGroup: (id: number, payload: Partial<OrganizationGroup>) =>
    request<OrganizationGroup>(`/groups/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  closeGroup: (id: number, reason = "") =>
    request<OrganizationGroup>(`/groups/${id}/close`, { method: "POST", body: JSON.stringify({ reason }) }),

  groupMembers: (groupId: number) => request<GroupMember[]>(`/groups/${groupId}/members`),
  addMember: (groupId: number, payload: { full_name: string; phone?: string; email?: string; date_of_birth?: string; zone?: string; profession?: string }) =>
    request<GroupMember>(`/groups/${groupId}/members`, { method: "POST", body: JSON.stringify(payload) }),

  /** Supprime un membre du groupe (et désactive son compte KOMPTA si lié). */
  deleteGroupMember: (groupId: number, memberId: number) =>
    request<void>(`/groups/${groupId}/members/${memberId}`, { method: "DELETE" }),

  /** L'utilisateur courant quitte volontairement le groupe. */
  leaveGroup: (groupId: number) =>
    request<{ left: boolean; message: string }>(`/groups/${groupId}/leave`, { method: "POST" }),

  /** Relance un membre pour ses cotisations en retard (génère message + canaux). */
  remindMember: (groupId: number, payload: { member_id: number; plan_id?: number; tone?: string }) =>
    request<{
      member_name: string;
      amount_due: number;
      currency: string;
      message: string;
      channels: { sms?: string; whatsapp?: string; email?: string };
    }>(`/groups/${groupId}/contributions/remind`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /** Réinitialise l'accès d'un membre (mot de passe oublié / nouveau mandat). */
  resetMemberAccess: (groupId: number, memberId: number) =>
    request<{
      user_id: number;
      login_identifier: string;
      temporary_password: string;
      must_change_password: boolean;
      message: string;
    }>(`/groups/${groupId}/members/${memberId}/reset-access`, { method: "POST" }),

  /** Crée un compte utilisateur pour un membre du groupe (interface membre_groupe). */
  provisionMemberAccount: (groupId: number, memberId: number) =>
    request<{
      created: boolean;
      user_id: number;
      login_identifier: string;
      temporary_password?: string;
      account_status: string;
      must_change_password?: boolean;
      message: string;
    }>(`/groups/${groupId}/members/${memberId}/provision-account`, { method: "POST" }),

  /* ── Rôles personnalisés d'entreprise ─────────────────────────────── */
  customRoles: (scope = "company") => request<CustomRole[]>(`/roles?scope=${scope}`),
  rolePermissionCatalog: (scope = "company") => request<RolePermissionItem[]>(`/roles/permissions?scope=${scope}`),
  createCustomRole: (payload: { name: string; description: string; scope: string; permissions: string[]; color: string }) =>
    request<CustomRole>("/roles", { method: "POST", body: JSON.stringify(payload) }),
  updateCustomRole: (id: number, payload: { name: string; description: string; scope: string; permissions: string[]; color: string }) =>
    request<CustomRole>(`/roles/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteCustomRole: (id: number) => request<{ deleted: boolean }>(`/roles/${id}`, { method: "DELETE" }),
  companyUsers: () => request<CompanyUserRow[]>("/company/users"),
  assignCustomRole: (userId: number, roleId: number | null) =>
    request<{ user_id: number; custom_role_id: number | null }>(`/users/${userId}/custom-role`, {
      method: "PATCH",
      body: JSON.stringify({ custom_role_id: roleId }),
    }),

  groupRoles: (groupId: number) => request<GroupRole[]>(`/groups/${groupId}/roles`),
  assignRole: (groupId: number, payload: { member_id: number; role_name: string; reason?: string }) =>
    request<{ member_id: number; role: string }>(`/groups/${groupId}/roles/assign`, { method: "POST", body: JSON.stringify(payload) }),

  groupLeadership: (groupId: number) => request<{ current: GroupLeadershipHistory | null; history: GroupLeadershipHistory[] }>(`/groups/${groupId}/leadership`),
  changeLeadership: (groupId: number, payload: { president_member_id?: number | null; vice_president_member_id?: number | null; secretary_member_id?: number | null; treasurer_member_id?: number | null; mandate_start?: string; elected_by?: string; election_notes?: string }) =>
    request<GroupLeadershipHistory>(`/groups/${groupId}/leadership/change`, { method: "POST", body: JSON.stringify(payload) }),

  // G2 — Cotisations, caisse, dépenses
  groupContributionPlans: (groupId: number) => request<ContributionPlan[]>(`/groups/${groupId}/contributions/plans`),
  createContributionPlan: (groupId: number, payload: { title: string; amount: number; frequency?: string; currency?: string; due_day?: number; is_mandatory?: boolean }) =>
    request<ContributionPlan>(`/groups/${groupId}/contributions/plans`, { method: "POST", body: JSON.stringify(payload) }),
  groupPayments: (groupId: number, params?: { member_id?: number; status?: string }) =>
    request<{ items: ContributionPayment[]; stats: Record<string, number> }>(`/groups/${groupId}/contributions/payments${params ? "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])).toString() : ""}`),
  recordPayment: (groupId: number, payload: { member_id: number; plan_id: number; amount_paid: number; payment_method?: string; notes?: string }) =>
    request<ContributionPayment>(`/groups/${groupId}/contributions/payments`, { method: "POST", body: JSON.stringify(payload) }),
  validatePayment: (groupId: number, paymentId: number) =>
    request<ContributionPayment>(`/groups/${groupId}/contributions/payments/${paymentId}/validate`, { method: "POST" }),
  groupTransactions: (groupId: number) => request<{ balance: number; total_in: number; total_out: number; items: GroupTransaction[] }>(`/groups/${groupId}/transactions`),
  groupExpenses: (groupId: number) => request<GroupExpense[]>(`/groups/${groupId}/expenses`),
  createExpense: (groupId: number, payload: { title: string; amount: number; category?: string; payment_method?: string; paid_to?: string; notes?: string }) =>
    request<GroupExpense>(`/groups/${groupId}/expenses`, { method: "POST", body: JSON.stringify(payload) }),
  approveExpense: (groupId: number, expenseId: number) =>
    request<GroupExpense>(`/groups/${groupId}/expenses/${expenseId}/approve`, { method: "POST" }),
  groupFinanceDashboard: (groupId: number) => request<GroupFinanceDashboard>(`/groups/${groupId}/dashboard/finance`),

  // G3 — Réunions, calendrier, votes
  groupMeetings: (groupId: number) => request<GroupMeeting[]>(`/groups/${groupId}/meetings`),
  createGroupMeeting: (groupId: number, payload: { title: string; start_datetime: string; location?: string; meeting_type?: string; agenda?: string }) =>
    request<GroupMeeting>(`/groups/${groupId}/meetings`, { method: "POST", body: JSON.stringify(payload) }),
  updateGroupMinutes: (groupId: number, meetingId: number, minutes: string) =>
    request<GroupMeeting>(`/groups/${groupId}/meetings/${meetingId}/minutes`, { method: "PATCH", body: JSON.stringify({ minutes }) }),
  groupActivities: (groupId: number) => request<GroupActivity[]>(`/groups/${groupId}/activities`),
  createGroupActivity: (groupId: number, payload: { title: string; start_datetime: string; location?: string; activity_type?: string; budget?: number }) =>
    request<GroupActivity>(`/groups/${groupId}/activities`, { method: "POST", body: JSON.stringify(payload) }),
  groupCalendar: (groupId: number) => request<{ group_id: number; events: GroupCalendarEvent[] }>(`/groups/${groupId}/calendar`),
  groupBirthdays: (groupId: number) => request<GroupCalendarEvent[]>(`/groups/${groupId}/birthdays`),
  groupReminders: (groupId: number) => request<unknown[]>(`/groups/${groupId}/reminders`),
  groupVotes: (groupId: number) => request<GroupVote[]>(`/groups/${groupId}/votes`),
  createVote: (groupId: number, payload: { title: string; options: string[]; start_datetime: string; end_datetime: string }) =>
    request<GroupVote>(`/groups/${groupId}/votes`, { method: "POST", body: JSON.stringify(payload) }),
  respondToVote: (groupId: number, voteId: number, selected_option: string) =>
    request<{ vote_id: number; selected: string }>(`/groups/${groupId}/votes/${voteId}/respond`, { method: "POST", body: JSON.stringify({ selected_option }) }),
  voteResults: (groupId: number, voteId: number) => request<{ title: string; total_votes: number; results: { option: string; count: number; percent: number }[] }>(`/groups/${groupId}/votes/${voteId}/results`),

  // G4 — Chat (simplifié, aligné sur le chat entreprise), documents
  groupChatRooms: (groupId: number) => request<GroupChatRoom[]>(`/groups/${groupId}/chat/rooms`),
  createChatRoom: (groupId: number, name: string) =>
    request<GroupChatRoom>(`/groups/${groupId}/chat/rooms`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  groupChatMessages: (groupId: number, roomId: number, limit = 60) => request<GroupChatMessage[]>(`/groups/${groupId}/chat/rooms/${roomId}/messages?limit=${limit}`),
  sendGroupMessage: (groupId: number, roomId: number, content: string) =>
    request<GroupChatMessage>(`/groups/${groupId}/chat/rooms/${roomId}/messages`, { method: "POST", body: JSON.stringify({ content }) }),
  deleteGroupMessage: (groupId: number, roomId: number, msgId: number) =>
    request<{ deleted: boolean }>(`/groups/${groupId}/chat/rooms/${roomId}/messages/${msgId}`, { method: "DELETE" }),
  groupDocuments: (groupId: number) => request<GroupDocument[]>(`/groups/${groupId}/documents`),

  // G5 — IA, rapports
  groupAskAI: (groupId: number, question: string) =>
    request<{ answer: string; context_lines: number }>(`/groups/${groupId}/ai/ask`, { method: "POST", body: JSON.stringify({ question }) }),
  groupSummarizeChat: (groupId: number, messages: string[], extract_tasks = true) =>
    request<{ summary: string; message_count: number }>(`/groups/${groupId}/ai/summarize-chat`, { method: "POST", body: JSON.stringify({ messages, extract_tasks }) }),
  groupGenerateReport: (groupId: number, report_type = "monthly") =>
    request<{ content: string; report_type: string; generated_at: string }>(`/groups/${groupId}/ai/generate-report`, { method: "POST", body: JSON.stringify({ report_type }) }),
  groupPaymentAnalysis: (groupId: number) =>
    request<{ analysis: string }>(`/groups/${groupId}/ai/payment-analysis`, { method: "POST" }),
  groupGenerateReminder: (groupId: number, payload: { member_name: string; amount_due: number; plan_title: string; tone?: string }) =>
    request<{ message: string; member_name: string }>(`/groups/${groupId}/ai/generate-reminder-message`, { method: "POST", body: JSON.stringify(payload) }),
  groupReportPayments: (groupId: number) => request<{ total_due: number; total_paid: number; recovery_rate: number; rows: ContributionPayment[]; currency: string }>(`/groups/${groupId}/reports/payments`),
  groupReportExpenses: (groupId: number) => request<{ total: number; by_category: Record<string, number>; rows: GroupExpense[]; currency: string }>(`/groups/${groupId}/reports/expenses`),
};

export type MeetingDto = {
  id: number;
  title: string;
  start_at: string;
  end_at: string;
  tag: string;
  tag_color: string;
  location: string;
  join_url: string;
  agenda: string;
  attendees: string[];
  ai_summary: string;
  ai_points: string[];
  teras_flags: string[];
  status: string;
  created_by_user_id: number | null;
  created_at: string;
};

export type AIGenerationDto = {
  id: number;
  kind: string;
  title: string;
  prompt: string;
  content: string;
  model: string;
  teras_used: boolean;
  user_id: number | null;
  created_at: string;
};

export type LimuleSignal = {
  type: string;
  severity: string;
  label: string;
  module: string;
};

export type LimuleContextDto = {
  module: string;
  page_path: string;
  summary: string;
  kpis: Record<string, number>;
  signals: LimuleSignal[];
  sources: string[];
  modules: Record<string, unknown>;
};

export type LimuleChatResponse = {
  interaction_id: number;
  answer: string;
  module: string;
  intent: string;
  sources: string[];
  signals: LimuleSignal[];
  training_tags: string[];
  context_summary: string;
  confidence: number;
};

export type LimuleChatHistoryItem = {
  id: number;
  prompt: string;
  response: string;
  module: string;
  intent: string;
  page_path: string;
  sources: string[];
  signals: LimuleSignal[];
  rating: number | null;
  created_at: string | null;
};

export type LimuleHistoryItem = {
  id: number;
  question: string;
  answer: string;
  module: string;
  intent: string;
  created_at: string | null;
};

export type LimuleDashboardAlert = {
  severity: "info" | "warning" | "critical";
  type: string;
  message: string;
  action_url: string;
};

export type SubscriptionPlanDto = {
  id: number;
  code: string;
  name: string;
  description: string;
  price_cents: number;
  currency: string;
  period: "month" | "year";
  features: string[];
  included_modules: string[];
  max_users: number;
  trial_days: number;
  is_active: boolean;
  sort_order: number;
};

export type PromotionDto = {
  id: number;
  code: string;
  description: string;
  percent_off: number;
  is_active: boolean;
  starts_at: string | null;
  ends_at: string | null;
  plan_code: string;
  max_redemptions: number;
  times_redeemed: number;
};

export type Entitlements = {
  status: string;
  plan_code: string;
  trialing: boolean;
  trial_days_left: number;
  soft_warning: boolean;
  trial_ending_soon: boolean;
  period_end: string | null;
  allowed_modules: string[] | null;   // null = tous (essai)
  max_users: number;                   // 0 = illimité
  locked: boolean;
};

export type MySubscriptionDto = {
  status: "none" | "trialing" | "active" | "past_due" | "suspended" | "cancelled";
  company_status: string;
  plan: SubscriptionPlanDto | null;
  plan_code: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  applied_promo_code: string;
  entitlements: Entitlements;
};

export type CompanySubRow = {
  company_id: number;
  company_name: string;
  company_status: string;
  status: string;
  plan_code: string;
  current_period_end: string | null;
  admin_granted: boolean;
  admin_granted_note: string;
};

export type CurrencyConvertDto = {
  from: string;
  to: string;
  amount: number;
  converted: number | null;
  rate: number | null;
  source: "api" | "cache" | "fallback" | "unavailable" | "identity";
  /** true uniquement si le taux vient d'une source temps réel (api/cache). */
  certified?: boolean;
  /** message d'avertissement quand le taux n'est pas certifié. */
  notice?: string;
};

export type CurrencyRatesDto = {
  base: string;
  rates: Record<string, number>;
};

export type DailyNoteDto = {
  id: number;
  note_date: string;
  title: string;
  body: string;
  ai_generated: boolean;
  pinned: boolean;
  user_id: number | null;
  created_at: string;
  updated_at: string;
};

export type CompanyModuleDto = {
  id: number;
  module_key: string;
  enabled: boolean;
};

export type UserPreferenceDto = {
  notify_chat: boolean;
  notify_teras: boolean;
  notify_payroll: boolean;
  notify_email: boolean;
  digest_frequency: string;
  language: string;
  theme: string;
  currency: string;
};

export type CashFlowDto = { label: string; inflow: number; outflow: number };
export type ExpenseDto = { name: string; amount: number; color: string };
export type SyscemacDto = { code: string; label: string; status: string; count: number };
export type RevenueSeriesDto = { label: string; revenue: number; margin: number };

export type TicketDto = {
  id: number;
  subject: string;
  body: string;
  status: string;
  priority: string;
  category: string;
  company_id: number | null;
  company_name: string;
  requester_user_id: number | null;
  requester_name: string;
  assignee_user_id: number | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  messages: Array<{
    id: number;
    ticket_id: number;
    author_user_id: number;
    author_name: string;
    body: string;
    is_staff: boolean;
    created_at: string;
  }>;
};

export type AdminLimuleInsights = {
  total_interactions: number;
  last_7_days: number;
  rated: number;
  avg_rating: number;
  training_ready: number;
  tokens_measured: number;
  avg_tokens_per_interaction: number | null;
  total_tokens: number;
  by_module: Array<{ module: string; count: number }>;
  by_intent: Array<{ intent: string; count: number }>;
  recent: Array<{
    id: number;
    company: string;
    module: string;
    intent: string;
    prompt: string;
    tags: string[];
    created_at: string | null;
  }>;
};

export type AdminLimuleChatResponse = {
  interaction_id: number;
  answer: string;
  sources: string[];
  signals: LimuleSignal[];
  kpis: Record<string, number>;
};

export type LimuleTrainingRecord = {
  id: number;
  company: { id: number; name: string; industry: string; country: string };
  module: string;
  intent: string;
  input: string;
  output: string;
  context: Record<string, unknown>;
  sources: string[];
  signals: LimuleSignal[];
  tags: string[];
  rating: number | null;
  feedback: string;
  created_at: string | null;
  privacy_note: string;
};

export type AuditLogDto = {
  id: number;
  action: string;
  details: string;
  actor: string | null;
  employee: string | null;
  created_at: string;
};

export type LowStockProductDto = {
  id: number;
  name: string;
  sku: string;
  category: string;
  stock_quantity: number;
  reorder_level: number;
  deficit: number;
  price: number;
};

export type SafeModePreview = {
  company_name: string;
  exported_at: string;
  version: string;
  counts: Record<string, number>;
};

/* ── Investments ──────────────────────────────────────────────── */
export type InvestmentDto = {
  id: number;
  ticker: string;
  display_name: string;
  exchange: string;
  currency_stock: string;
  shares: number;
  invested_amount: number;
  purchase_price_ref: number;
  purchase_date: string | null;
  notes: string | null;
  last_analysis: string | null;
  last_analysis_at: string | null;
};

export type InvestmentCreateDto = Omit<InvestmentDto, "id" | "last_analysis" | "last_analysis_at">;

export type TickerSearchResult = {
  ticker: string;
  name: string;
  exchange: string;
  exchange_code?: string;
  type: string;
  currency?: string;
};

export type StockQuoteDto = {
  ticker: string;
  name: string;
  exchange: string;
  currency: string;
  price: number | null;
  prev_close: number | null;
  change: number;
  change_pct: number;
  market_cap: number | null;
  market_cap_fmt: string;
  pe_ratio: number | null;
  eps: number | null;
  dividend_yield: number | null;
  week52_high: number | null;
  week52_low: number | null;
  volume: number | null;
  avg_volume: number | null;
  open: number | null;
  day_high: number | null;
  day_low: number | null;
  beta: number | null;
  sector: string;
  industry: string;
  country: string;
  website: string;
  description: string;
};

export type StockHistoryPoint = {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
};

export type StockNewsItem = {
  title: string;
  summary: string;
  provider: string;
  published: string;
  url: string;
};

export type InvestmentAnalysisDto = {
  ticker: string;
  name: string;
  analysis: string;
  generated_at: string;
  context_snapshot: {
    price: number | null;
    change_pct: number;
    market_cap: string;
    pe: number | null;
    sector: string;
    perf_1y: string;
  };
};

/* ── Clients / CRM ────────────────────────────────────────────── */
export type ClientStatsDto = {
  client_id: number;
  invoice_count: number;
  total_revenue: number;
  unpaid_count: number;
  last_invoice_date: string | null;
};

/* ── Budget ───────────────────────────────────────────────────── */
export type BudgetCategoryDto = {
  id: number;
  name: string;
  icon: string;
  color: string;
  planned_amount: number;
  period: string;
  category_type: string;
  company_id: number;
  created_at: string;
  updated_at: string;
};

export type BudgetCategoryCreateDto = {
  name: string;
  icon?: string;
  color?: string;
  planned_amount?: number;
  period?: string;
  category_type?: string;
};

export type BudgetSummaryDto = {
  id: number;
  name: string;
  icon: string;
  color: string;
  planned_amount: number;
  period: string;
  category_type: string;
  spent: number;
  remaining: number;
  progress_pct: number;
};

/* ── Transactions ──────────────────────────────────────────── */
export type BankTransactionDto = {
  id: number;
  company_id: number;
  document_id: number | null;
  date: string;
  label: string;
  amount: number;
  debit: number | null;
  credit: number | null;
  balance: number | null;
  currency: string;
  category: string;
  sub_category: string | null;
  counterpart: string | null;
  reference: string | null;
  source_type: string;
  source_file: string | null;
  status: string;
  notes: string | null;
  raw_line: string | null;
  created_at: string;
  updated_at: string;
};

export type BankTransactionCreateDto = {
  date: string;
  label: string;
  amount?: number;
  debit?: number | null;
  credit?: number | null;
  balance?: number | null;
  currency?: string;
  category?: string;
  sub_category?: string | null;
  counterpart?: string | null;
  reference?: string | null;
  source_type?: string;
  source_file?: string | null;
  status?: string;
  notes?: string | null;
  raw_line?: string | null;
  document_id?: number | null;
};

export type BankTransactionUpdateDto = Partial<BankTransactionCreateDto>;

export type CashDepositCreateDto = {
  payment_account_id?: number | null;
  amount: number;
  date: string;
  label?: string;
};

export type TransactionImportResult = {
  imported: number;
  source_file: string;
  source_type: string;
  parse_method: string;
  text_length: number;
  transactions: BankTransactionDto[];
};

export type TransactionStatsDto = {
  count: number;
  total_credits: number;
  total_debits: number;
  balance: number;
  by_category: Record<string, number>;
};

/* ── Législation ──────────────────────────────────────────────── */
export type LegislationDocumentDto = {
  id: number;
  company_id: number;
  title: string;
  description: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  doc_category: string;
  country_scope: string;
  ai_summary: string;
  ai_tags: string;
  analyzed: boolean;
  uploaded_by_user_id: number | null;
  created_at: string;
  updated_at: string;
};

/* ── Clients — remises & fidélité ─────────────────────────────── */
export type ClientDto = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  notes: string | null;
  status: string;
  loyalty_points: number;
  loyalty_tier: string;
  global_discount_percent: number;
  company_id: number;
  created_at: string;
  updated_at: string;
};

export type SupplierDto = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  notes: string | null;
  status: string;
  tax_id: string | null;
  payment_terms_days: number;
  company_id: number;
  linked_company_id: number | null;
  created_at: string;
  updated_at: string;
};

export type CompanySearchResultDto = {
  id: number;
  name: string;
  industry: string;
  city: string;
};

export type SupplierConnectionDto = {
  id: number;
  requester_company_id: number;
  requester_company_name: string;
  supplier_id: number;
  target_company_id: number;
  status: string; // pending | accepted | declined
  created_at: string;
  responded_at: string | null;
};

export type SupplierStatsDto = {
  supplier_id: number;
  purchase_order_count: number;
  total_owed: number;
  unpaid_count: number;
  last_order_date: string | null;
};

export type PurchaseOrderLineDto = {
  id: number;
  product_id: number | null;
  description: string;
  quantity: number;
  unit_cost: number;
  tax_rate: number;
  total: number;
};

export type PurchaseOrderDto = {
  id: number;
  number: string;
  supplier_id: number;
  supplier_name: string;
  status: string; // draft | pending_approval-ish (approval_status separate) | ordered | received | paid | cancelled
  approval_status: string; // not_required | pending | approved | rejected
  subtotal: number;
  tax_amount: number;
  total_amount: number;
  expected_date: string | null;
  received_at: string | null;
  payment_method: string;
  paid_at: string | null;
  rejection_reason: string;
  notes: string;
  company_id: number;
  supplier_company_id: number | null;
  supplier_decision: string; // "" | pending | accepted | declined
  supplier_decision_reason: string;
  supplier_decided_at: string | null;
  buyer_company_name?: string; // renseigné uniquement par /purchase-orders/received
  created_at: string;
  lines: PurchaseOrderLineDto[];
};

export type ClientDiscountDto = {
  id: number;
  client_id: number;
  company_id: number;
  label: string;
  discount_type: string;    // percent | fixed | points_threshold
  discount_value: number;
  min_order_amount: number;
  applies_to: string;       // all | invoice | pos
  active: boolean;
  created_at: string;
  updated_at: string;
};

export type ClientDiscountCreateDto = {
  label?: string;
  discount_type: string;
  discount_value: number;
  min_order_amount?: number;
  applies_to?: string;
  active?: boolean;
};

/* ── Fiscal Deadlines ─────────────────────────────────────────────── */
export interface FiscalDeadlineDto {
  id: number;
  title: string;
  description: string;
  due_date: string;
  tax_type: string;
  status: string;
  recurrence: string;
  reminder_days: number;
  created_at: string;
}

/* ── Analytics KPIs ───────────────────────────────────────────────── */
export interface AnalyticsKpisDto {
  recovery_rate: number;
  avg_cost_per_employee: number;
}

/* ── Admin Analytics Platform ─────────────────────────────────────── */
export interface AdminAnalyticsPlatformDto {
  companies_total: number;
  companies_active_30d: number;
  users_total: number;
  new_companies_this_month: number;
  new_users_this_month: number;
  total_revenue_platform: number;
  total_sales_platform: number;
  avg_teras_score: number;
  monthly_growth: Array<{ month: string; companies: number; users: number; revenue: number }>;
  companies_by_industry: Array<{ industry: string; count: number }>;
  companies_by_country: Array<{ country: string; count: number }>;
  /** MRR réel en centimes (somme des plans actifs/en essai, normalisés au mois). */
  mrr_cents: number;
  companies_by_plan: Array<{ plan_code: string; count: number }>;
}

/* ── Admin Analytics Trends (séries temporelles réelles) ──────────── */
export interface AdminAnalyticsTrendPoint {
  date: string;
  companies_total: number;
  users_total: number;
  companies_active_30d: number;
  mrr_cents: number;
  revenue_cumulative_cents: number;
  avg_teras_score: number;
}
export interface AdminAnalyticsTrendsDto {
  points: AdminAnalyticsTrendPoint[];
}

/* ── Admin Activity Feed ──────────────────────────────────────────── */
export interface AdminActivityItemDto {
  id: number;
  company_name: string;
  action: string;
  action_type: string;
  amount: number | null;
  created_at: string;
}

/* ── Admin System Health ──────────────────────────────────────────── */
export interface AdminSystemHealthDto {
  status?: string;
  services?: Array<{ name: string; status: "healthy" | "degraded" | "down"; latency_ms: number | null; last_check: string | null }>;
  uptime_seconds?: number;
  version?: string;
  environment?: string;
  database?: string;
  database_name?: string;
  updated_at?: string;
}

export interface AdminSystemCheckDto {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail";
  detail: string;
  action?: string;
  priority?: string;
}

export interface AdminSystemPreflightDto {
  status: "pass" | "warn" | "fail";
  score: number;
  environment: string;
  generated_at: string;
  sections: Array<{
    id: string;
    title: string;
    status: "pass" | "warn" | "fail";
    items: AdminSystemCheckDto[];
  }>;
  failures: AdminSystemCheckDto[];
  warnings: AdminSystemCheckDto[];
  next_actions: string[];
}

export interface ReadinessReportDto {
  status: "pass" | "warn" | "fail";
  score: number;
  generated_at: string;
  next_actions?: string[];
  sections: Array<{
    id: string;
    title: string;
    status: "pass" | "warn" | "fail";
    items: AdminSystemCheckDto[];
  }>;
}

export interface VatSummaryDto {
  period: string;
  from_date: string;
  to_date: string;
  invoices_count: number;
  taxable_turnover: number;
  vat_collected: number;
  total_including_tax: number;
  currency: string;
  status_breakdown: Record<string, number>;
}

export interface BusinessInsightsDto {
  generated_at: string;
  company_id: number;
  data_quality: "empty" | "partial" | "good";
  sources: Record<string, number>;
  cashflow_forecast: {
    method: string;
    months: Array<{ month: string; inflow: number; outflow: number; net: number }>;
    projected_30d_net: number;
    source_months: number;
  };
  anomalies: Array<{ type: string; severity: string; title: string; detail: string; action_url?: string }>;
  recommendations: string[];
  confidence: number;
}

export interface GroupPortfolioDto {
  company_id: number;
  generated_at: string;
  groups_total: number;
  active_groups: number;
  linked_groups: number;
  members_total: number;
  groups: Array<{
    id: number;
    name: string;
    type: string;
    status: string;
    country: string;
    city: string;
    currency: string;
    linked_company_id: number | null;
    members: number;
    is_active: boolean;
  }>;
  warnings: Array<{ type: string; message: string; count: number }>;
}

/* ── Feature Flags ────────────────────────────────────────────────── */
export interface FeatureFlagDto {
  id: number;
  key: string;
  description: string;
  value: string;
  enabled: boolean;
  created_at?: string;
}

/* ── Admin Onboarding Stat ────────────────────────────────────────── */
export interface AdminOnboardingStatDto {
  id: number;
  name: string;
  has_employees: boolean;
  has_invoices: boolean;
  has_pos: boolean;
  has_documents: boolean;
  score: number;
  last_activity: string | null;
}
