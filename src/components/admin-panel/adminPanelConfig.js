import {
  FiBarChart2,
  FiClipboard,
  FiCreditCard,
  FiDollarSign,
  FiFileText,
  FiFlag,
  FiGrid,
  FiActivity,
  FiHome,
  FiImage,
  FiLink,
  FiMail,
  FiMapPin,
  FiMessageSquare,
  FiPackage,
  FiRotateCcw,
  FiSearch,
  FiSend,
  FiSettings,
  FiShare2,
  FiTag,
  FiUsers,
  FiUserCheck,
  FiBriefcase,
} from 'react-icons/fi'
import { buildPageHref } from '../../lib/routePaths'
import { PERMISSIONS } from '../../lib/adminPermissions'

// 'Legacy' holds what is kept only to finish old business; it sits last on purpose.
export const ADMIN_SECTION_ORDER = ['Overview', 'Moderation', 'Operations', 'Agents', 'Finance', 'Platform', 'Insights', 'Legacy']

const tabHref = (tab) => buildPageHref('admin', { tab })

/**
 * Navigation items. `permission` gates visibility; `badgeKey` maps to a field
 * of getAdminQueueCounts(); `stage` marks sections that ship later (hidden
 * until their component exists).
 */
export const ADMIN_NAV_ITEMS = [
  {
    key: 'dashboard',
    label: 'Dashboard',
    section: 'Overview',
    icon: FiGrid,
    permission: PERMISSIONS.DASHBOARD_VIEW,
    description: 'Queues, health and recent activity.',
  },
  {
    key: 'analytics',
    label: 'Analytics',
    section: 'Overview',
    icon: FiBarChart2,
    permission: PERMISSIONS.DASHBOARD_VIEW,
    description: 'Listing trends, moderation backlog and payment totals.',
  },
  {
    key: 'customers',
    label: 'Customers',
    section: 'Overview',
    icon: FiActivity,
    permission: PERMISSIONS.USERS_VIEW,
    description: 'Visitor activity, listing views, unlocks and inquiries per customer.',
  },
  {
    key: 'properties',
    label: 'Properties',
    section: 'Moderation',
    icon: FiHome,
    permission: PERMISSIONS.PROPERTIES_VIEW,
    badgeKey: 'pendingProperties',
    description: 'Review, approve and reject listings.',
  },
  {
    key: 'users',
    label: 'Users',
    section: 'Moderation',
    icon: FiUsers,
    permission: PERMISSIONS.USERS_VIEW,
    description: 'Accounts, roles, blacklist and credits.',
  },
  {
    key: 'feedback',
    label: 'Feedback',
    section: 'Moderation',
    icon: FiMessageSquare,
    permission: PERMISSIONS.FEEDBACK_REVIEW,
    badgeKey: 'pendingFeedback',
    description: 'Approve testimonials shown on the homepage.',
  },
  {
    key: 'verifications',
    label: 'ID verification',
    section: 'Moderation',
    icon: FiUserCheck,
    permission: PERMISSIONS.USERS_MODERATE,
    description: 'Review owner ID documents; approval shows a Verified owner badge on their listings.',
  },
  {
    key: 'reports',
    label: 'Listing reports',
    section: 'Moderation',
    icon: FiFlag,
    permission: PERMISSIONS.PROPERTIES_MODERATE,
    description: 'Reports visitors filed against listings (wrong info, already rented, suspicious).',
  },
  {
    key: 'customer-orders',
    label: 'Customer Orders',
    section: 'Operations',
    icon: FiClipboard,
    permission: PERMISSIONS.ORDERS_MANAGE,
    badgeKey: 'customerOrdersAttention',
    description: 'Paid house-search orders: search status, payments to verify and listings found.',
  },
  {
    key: 'orders',
    label: 'Orders',
    section: 'Operations',
    icon: FiPackage,
    permission: PERMISSIONS.ORDERS_MANAGE,
    description: 'Rental requests and job-feed publishing.',
  },
  {
    key: 'inquiries',
    label: 'Inquiries',
    section: 'Operations',
    icon: FiMail,
    permission: PERMISSIONS.INQUIRIES_MANAGE,
    badgeKey: 'pendingInquiries',
    description: 'Messages sent to listing owners.',
  },
  {
    key: 'search-history',
    label: 'Search history',
    section: 'Operations',
    icon: FiSearch,
    permission: PERMISSIONS.USERS_VIEW,
    description: 'What visitors searched for.',
  },
  {
    // Human field agents (prd-field-agents.md), not the Muse AI agents of the order-home API.
    key: 'field-agents',
    label: 'Field agents',
    section: 'Agents',
    icon: FiBriefcase,
    permission: PERMISSIONS.AGENTS_VIEW,
    badgeKey: 'agentApplications',
    description: 'Review agent KYC applications; suspend, ban, strike and freeze balances.',
  },
  {
    key: 'agent-listings',
    label: 'Agent listings',
    section: 'Agents',
    icon: FiMapPin,
    permission: PERMISSIONS.AGENTS_VIEW,
    badgeKey: 'agentListings',
    description: 'Listings submitted by field agents: approve, reject or mark fake.',
  },
  {
    key: 'agent-leads',
    label: 'Agent leads',
    section: 'Agents',
    icon: FiSend,
    // Leads show customer names and phones: the same permission as Customer Orders.
    permission: PERMISSIONS.ORDERS_MANAGE,
    badgeKey: 'agentLeadsToPlace',
    description: 'Paid house-search orders offered to field agents: place, assign, release and complete.',
  },
  {
    key: 'agent-payouts',
    label: 'Agent payouts',
    section: 'Agents',
    icon: FiDollarSign,
    permission: PERMISSIONS.AGENTS_VIEW,
    badgeKey: 'agentPayouts',
    description: 'Agent withdrawals and the weekly batch: send by bKash or Nagad, then record the TrxID.',
  },
  {
    // Credit top-ups only. Payments for customer orders are verified inside Customer Orders.
    key: 'payments',
    label: 'Top-ups',
    section: 'Finance',
    icon: FiCreditCard,
    permission: PERMISSIONS.PAYMENTS_VIEW,
    badgeKey: 'awaitingPayments',
    description: 'Credit top-ups waiting for approval. Customer order payments are under Customer Orders.',
  },
  {
    key: 'payment-links',
    label: 'Payment links',
    section: 'Finance',
    icon: FiLink,
    permission: PERMISSIONS.PAYMENTS_VIEW,
    description: 'Send a customer a link to pay any amount through EPS.',
  },
  {
    key: 'refunds',
    label: 'Refunds',
    section: 'Finance',
    icon: FiRotateCcw,
    permission: PERMISSIONS.REFUNDS_REVIEW,
    badgeKey: 'requestedRefunds',
    description: 'Contact-unlock refund requests.',
  },
  {
    key: 'credits',
    label: 'Credits & pricing',
    section: 'Finance',
    icon: FiTag,
    permission: PERMISSIONS.PRICING_MANAGE,
    description: 'Packages, unlock costs and manual adjustments.',
  },
  {
    key: 'content',
    label: 'Content',
    section: 'Platform',
    icon: FiImage,
    permission: PERMISSIONS.CONTENT_MANAGE,
    description: 'Homepage cover photos, promo popup and public content.',
  },
  {
    key: 'settings',
    label: 'Settings',
    section: 'Platform',
    icon: FiSettings,
    permission: PERMISSIONS.SETTINGS_MANAGE,
    description: 'Roles, theme and platform switches.',
  },
  {
    key: 'audit',
    label: 'Audit log',
    section: 'Insights',
    icon: FiFileText,
    permission: PERMISSIONS.AUDIT_VIEW,
    description: 'Who changed what, and why.',
  },
  {
    key: 'referrals',
    label: 'Old Earn Money',
    section: 'Legacy',
    icon: FiShare2,
    permission: PERMISSIONS.PAYMENTS_VIEW,
    description: 'The earlier referral program: its settings and withdrawal requests. Field agent payouts are under Agents.',
  },
].map((item) => ({ ...item, href: tabHref(item.key) }))

/** Old `?tab=` values that still need to resolve (bookmarks, nginx-less hosts). */
export const ADMIN_TAB_ALIASES = {
  'cover-photos': { tab: 'content', view: 'cover-photos' },
  'unlock-refunds': { tab: 'refunds' },
  pricing: { tab: 'credits' },
}

const SUPPORTED_TABS = new Set(ADMIN_NAV_ITEMS.map((item) => item.key))

export const resolveAdminTab = (raw) => {
  if (raw && ADMIN_TAB_ALIASES[raw]) return { ...ADMIN_TAB_ALIASES[raw], aliased: true }
  if (raw && SUPPORTED_TABS.has(raw)) return { tab: raw, aliased: false }
  return { tab: 'dashboard', aliased: Boolean(raw) }
}

export const getAdminNavItem = (key) => ADMIN_NAV_ITEMS.find((item) => item.key === key) || null

export const getAdminPanelTitle = (activeKey) => getAdminNavItem(activeKey)?.label || 'Dashboard'

// Backwards-compatible helpers (the `page` argument is ignored: /admin is canonical).
export const getAdminPanelNavItems = () => ADMIN_NAV_ITEMS
export const getSupportedAdminTabs = () => Array.from(SUPPORTED_TABS)
