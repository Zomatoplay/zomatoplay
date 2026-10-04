/**
 * Domain types for the Zomato Play frontend.
 *
 * These are shaped like the payloads a real API would return, so the mock
 * modules in `@/data` can later be replaced by fetch calls without touching
 * component code. All monetary amounts are USDT unless a field name says
 * otherwise; INR values are always derived at render time via `@/lib/currency`.
 */

/* -------------------------------------------------------------------------- */
/* User & KYC                                                                  */
/* -------------------------------------------------------------------------- */

export type KycStatus =
  | "not_started"
  | "in_progress"
  | "pending_review"
  | "verified"
  | "rejected";

export type KycStepStatus = "complete" | "current" | "upcoming";

/**
 * A customer's deposit request, as the customer sees it. Mirrors the
 * `deposit_request_status` enum; `expired` is also derived for display when an
 * `awaiting_payment` request's window has passed.
 */
export type DepositRequestStatus =
  | "awaiting_payment"
  | "verifying"
  | "credited"
  | "needs_review"
  | "expired"
  | "rejected"
  | "cancelled";

/** Why a customer's deposit request was cancelled. Stored on the row. */
export type DepositRequestCancellationReason = "amount_changed" | "left_page";

/**
 * Where an attached KYC file is uploaded — decided server-side per account.
 * `s3` private AWS bucket; `supabase` the legacy bucket (email sessions only);
 * `unavailable` no store is usable, so the flow offers no attach controls.
 */
export type KycUploadMode = "s3" | "supabase" | "unavailable";

export interface KycStep {
  id: string;
  title: string;
  description: string;
  status: KycStepStatus;
}

export interface UserProfile {
  id: string;
  /** Public-facing member id shown in Settings. */
  displayId: string;
  fullName: string;
  email: string;
  phone: string;
  /**
   * True once a number was verified by OTP (`users.phone_e164`). That number
   * is the sign-in and is not editable in the profile form.
   */
  phoneVerified: boolean;
  /**
   * A displayable photo URL: the short-lived presigned link to the private S3
   * photo when one was uploaded at onboarding, otherwise the legacy column.
   */
  avatarUrl: string | null;
  /** The private S3 key behind `avatarUrl`. Server-side signing only. */
  avatarStorageKey?: string | null;
  /** `male` / `female` / `not_sure`, chosen at onboarding. */
  gender?: string | null;
  country: string;
  memberSince: string;
  kycStatus: KycStatus;
  kycSteps: KycStep[];
  twoFactorEnabled: boolean;
  googleAuthEnabled: boolean;
  vipLevel: VipLevelId;
  referralCode: string;
}

/* -------------------------------------------------------------------------- */
/* Balances                                                                    */
/* -------------------------------------------------------------------------- */

export interface WalletBalance {
  available: number;
  totalDeposited: number;
  totalInvested: number;
  totalWithdrawn: number;
  totalProfit: number;
  /** Currently locked inside active investments. */
  lockedInInvestments: number;
}

/* -------------------------------------------------------------------------- */
/* Plans                                                                       */
/* -------------------------------------------------------------------------- */

export type RiskLevel = "conservative" | "balanced" | "growth";
export type PlanStatus = "open" | "limited" | "closed";
export type RewardFrequency = "daily" | "weekly" | "monthly" | "on_maturity";

export interface PlanHighlight {
  label: string;
  value: string;
}

export interface Plan {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  description: string;
  /** Long-form explanation rendered on the detail page. */
  howItWorks: string[];
  minInvestment: number;
  maxInvestment: number;
  durationDays: number;
  /** Estimated total return over the full term, as a percentage. Not guaranteed. */
  estimatedReturnPercent: number;
  /** Estimated return range, used to communicate uncertainty. */
  estimatedReturnRange: [number, number];
  rewardFrequency: RewardFrequency;
  risk: RiskLevel;
  status: PlanStatus;
  /** Optional capacity indicator for `limited` plans, 0–100. */
  capacityFilledPercent?: number;
  highlights: PlanHighlight[];
  conditions: string[];
  riskNotes: string[];
  /** Whether early exit is permitted, and on what terms. */
  earlyExit: string;
  popular?: boolean;
  /**
   * The plan's amount-banded rate ladder, lowest band first.
   *
   * Empty when the plan has no ladder, in which case
   * `estimatedReturnPercent` above is the rate every allocation is sold at.
   * A band's rate carries the same meaning as that field — projected **total**
   * return over the plan's whole term, never a periodic rate. See
   * `plan_rate_tiers` in the schema.
   *
   * Present on the public type because the plan screens show the ladder and
   * the invest sheet shows which band an amount falls into. That display is
   * an affordance only: `createInvestment` resolves the band again server-side
   * against the rows Postgres holds, and never trusts a rate from a browser.
   */
  rateTiers: PlanRateTierView[];
  /**
   * The terms a customer can choose (7/15/30/60/90 days) and each one's total
   * return, as an operator configured them. Empty until an operator sets
   * them, in which case the plan is sold on its own single term as before.
   * Display only — `createInvestment` reads the rate again server-side.
   */
  durationRates: PlanDurationRateView[];
}

/** One selectable term and its total return over that term. */
export interface PlanDurationRateView {
  id: string;
  durationDays: number;
  ratePercent: number;
  active: boolean;
}

/** One band of a plan's rate ladder, as a screen reads it. */
export interface PlanRateTierView {
  id: string;
  /** Inclusive lower bound, in USDT. */
  minAmountUsdt: number;
  /** Exclusive upper bound. `null` on the open-ended top band. */
  maxAmountUsdt: number | null;
  /** Projected total return over the term for allocations in this band. */
  ratePercent: number;
  active: boolean;
}

/* -------------------------------------------------------------------------- */
/* Investments                                                                 */
/* -------------------------------------------------------------------------- */

export type InvestmentStatus = "active" | "completed" | "cancelled";

export interface Investment {
  id: string;
  planId: string;
  planName: string;
  amount: number;
  /** Profit accrued so far. */
  profit: number;
  /** Total profit projected at maturity. */
  projectedProfit: number;
  startDate: string;
  endDate: string;
  durationDays: number;
  elapsedDays: number;
  status: InvestmentStatus;
  rewardFrequency: RewardFrequency;
  /** ISO date of the next scheduled reward, or null when matured. */
  nextRewardDate: string | null;
  nextRewardAmount: number | null;
  risk: RiskLevel;
  /** The total return this allocation was sold at. Null on old seeded rows. */
  appliedRatePercent?: number | null;
}

/* -------------------------------------------------------------------------- */
/* Transactions                                                                */
/* -------------------------------------------------------------------------- */

export type TransactionType =
  | "deposit"
  | "withdrawal"
  | "investment"
  | "reward"
  | "referral"
  /** A manual credit by an operator — see `manual_credits`. */
  | "adjustment";

export type TransactionStatus =
  | "completed"
  | "pending"
  | "processing"
  | "failed"
  | "cancelled";

export interface Transaction {
  id: string;
  type: TransactionType;
  /** Positive credits the wallet, negative debits it. */
  amount: number;
  /** Settlement currency of the movement. */
  currency: "USDT" | "INR";
  status: TransactionStatus;
  date: string;
  description: string;
  /** Blockchain reference for deposits, payout reference for withdrawals. */
  reference?: string;
  network?: DepositNetworkId;
  /** Confirmations observed / required — deposits only. */
  confirmations?: { current: number; required: number };
  /** INR amount actually paid out — withdrawals only. */
  inrAmount?: number;
  feeUsdt?: number;
}

/* -------------------------------------------------------------------------- */
/* Deposits                                                                    */
/* -------------------------------------------------------------------------- */

export type DepositNetworkId = "trc20" | "erc20" | "bep20" | "polygon";

export interface DepositNetwork {
  id: DepositNetworkId;
  name: string;
  chain: string;
  /** Mock address — not a real wallet. */
  address: string;
  minDeposit: number;
  estimatedArrival: string;
  requiredConfirmations: number;
  networkFeeNote: string;
  recommended?: boolean;
}

export type DepositFlowStage =
  | "select_network"
  | "show_address"
  | "awaiting_transfer"
  | "detected"
  | "confirming"
  | "credited";

/* -------------------------------------------------------------------------- */
/* Withdrawals                                                                 */
/* -------------------------------------------------------------------------- */

export interface BankAccount {
  id: string;
  label: string;
  bankName: string;
  accountNumberMasked: string;
  ifsc: string;
  holderName: string;
  isDefault: boolean;
}

export interface SavedWalletAddress {
  id: string;
  label: string;
  network: DepositNetworkId;
  address: string;
  isDefault: boolean;
}

export interface WithdrawalQuote {
  amountUsdt: number;
  flatFeeUsdt: number;
  percentFeeUsdt: number;
  totalFeeUsdt: number;
  netUsdt: number;
  rate: number;
  netInr: number;
}

/* -------------------------------------------------------------------------- */
/* Earnings                                                                    */
/* -------------------------------------------------------------------------- */

export interface EarningsPoint {
  /** Short axis label, e.g. `Mon` or `Mar`. */
  label: string;
  value: number;
}

export interface EarningsSummary {
  thisWeek: number;
  thisMonth: number;
  lastMonth: number;
  total: number;
  /** Change vs the previous comparable period, as a percentage. */
  weekChangePercent: number;
  monthChangePercent: number;
  weekly: EarningsPoint[];
  monthly: EarningsPoint[];
}

/* -------------------------------------------------------------------------- */
/* Referrals                                                                   */
/* -------------------------------------------------------------------------- */

export type VipLevelId = "vip1" | "vip2" | "vip3";

export interface VipLevel {
  id: VipLevelId;
  name: string;
  /** Level 1 commission on a referral's investment, as a percentage. */
  tier1CommissionPercent: number;
  /** Level 2 (sub-referral) commission, as a percentage. */
  tier2CommissionPercent: number;
  requirements: {
    activeReferrals: number;
    teamVolumeUsdt: number;
  };
  benefits: string[];
}

export type ReferralStatus = "active" | "registered" | "inactive";

export interface Referral {
  id: string;
  name: string;
  /** Partially masked for privacy, as a real product would. */
  maskedEmail: string;
  joinedDate: string;
  status: ReferralStatus;
  /** Total the referral has invested. */
  investedAmount: number;
  /** Commission this referral has generated for the user. */
  earnedFromReferral: number;
  /** The commission tier the `referrals` row was written at (1 or 2). */
  tier: 1 | 2;
  /**
   * The VIP level of this person FOR THE VIEWER: their depth in the viewer's
   * referral tree (direct = 1, their referrals = 2, …). Never derived from
   * referral counts or amounts.
   */
  depth: number;
}

export interface CommissionEntry {
  id: string;
  referralName: string;
  date: string;
  amount: number;
  /** Referral depth that earned it: VIP 1, 2 or 3. */
  tier: 1 | 2 | 3;
  sourcePlan: string;
}

export interface ReferralSummary {
  totalReferrals: number;
  activeReferrals: number;
  totalEarnings: number;
  pendingEarnings: number;
  teamVolume: number;
  currentLevel: VipLevelId;
  /** Progress toward the next level, 0–100. Null when already at the top. */
  nextLevelProgress: number | null;
}

/* -------------------------------------------------------------------------- */
/* Notifications                                                               */
/* -------------------------------------------------------------------------- */

export type NotificationCategory =
  | "deposit"
  | "withdrawal"
  | "investment"
  | "profit"
  | "referral"
  | "announcement";

export interface AppNotification {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  date: string;
  read: boolean;
}

export interface NotificationPreference {
  id: NotificationCategory;
  label: string;
  description: string;
  enabled: boolean;
}

/* -------------------------------------------------------------------------- */
/* Security                                                                    */
/* -------------------------------------------------------------------------- */

export interface SecurityActivity {
  id: string;
  event: string;
  device: string;
  location: string;
  date: string;
  status: "success" | "blocked";
}

/* -------------------------------------------------------------------------- */
/* Support                                                                     */
/* -------------------------------------------------------------------------- */

export type TicketStatus = "open" | "awaiting_reply" | "resolved";

export type TicketCategory =
  | "deposit"
  | "withdrawal"
  | "investment"
  | "verification"
  | "account"
  | "other";

export interface SupportTicket {
  id: string;
  subject: string;
  category: TicketCategory;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
  messages: number;
}

export interface TicketMessage {
  id: string;
  /** `customer` is the ticket's owner; `support` is an operator. */
  author: "customer" | "support";
  /** The operator's display name for `support`; null for the customer. */
  authorName: string | null;
  body: string;
  createdAt: string;
}

export interface TicketDetail {
  ticket: SupportTicket;
  messages: TicketMessage[];
}

export interface FaqItem {
  question: string;
  answer: string;
}

/* -------------------------------------------------------------------------- */
/* Phone verification                                                          */
/* -------------------------------------------------------------------------- */

/** What a fresh SMS verification is for. A proof started for one cannot be spent on the other. */
export type PhoneProofPurpose = "operator" | "withdrawal-password";

/**
 * Evidence that the person just typed the SMS code for a number: the Firebase
 * ID token, or — on a localhost development build only — the local test code
 * and its signed challenge. The server verifies it (`verifyPhoneProof`); the
 * browser's word for it is never enough.
 */
export type PhoneProof =
  | { kind: "firebase"; idToken: string }
  | { kind: "local-test"; phone: string; code: string; challenge: string };
