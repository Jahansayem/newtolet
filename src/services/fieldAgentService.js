// Field agent portal (/agent, served at agents.newtolet.com): the signed-in
// user's own agent record. Every call is an RPC from
// supabase/migrations/20261210090000_field_agents.sql; agents never read the
// tables directly. Results are { data, error } and never throw.
//
// KYC images go to the private id-documents bucket under the user's own folder,
// the same place owner ID verification uses.
import { supabase } from './supabaseClient'
import { uploadIDDocument } from './imageUploadService'

const call = async (name, args = {}) => {
  try {
    const { data, error } = await supabase.rpc(name, args)
    return error ? { data: null, error } : { data, error: null }
  } catch (error) {
    return { data: null, error }
  }
}

/** { agent, verified_phone }: agent is null until the user applies. */
export const getMyFieldAgent = () => call('get_my_field_agent')

/** Texts a 6-digit code. Resolves to { phone, expires_in_seconds, resend_in_seconds }. */
export const requestAgentPhoneOtp = (phone) => call('field_agent_request_phone_otp', { p_phone: phone })

/** Resolves to { phone, verified, attempts_left? }. A wrong code is not an error. */
export const verifyAgentPhoneOtp = (code) => call('field_agent_verify_phone_otp', { p_code: code })

/**
 * Uploads the KYC images, then submits the application.
 * values: { fullName, nidNumber, payoutMethod, payoutNumber, areas, referralCode }
 * files: { nidFront: File, nidBack?: File, selfie: File }
 */
export const submitAgentApplication = async ({ userId, values, files }) => {
  if (!userId) return { data: null, error: new Error('FIELD_AGENT_LOGIN_REQUIRED: Please log in first.') }

  let paths
  try {
    const [nidFront, nidBack, selfie] = await Promise.all([
      uploadIDDocument(files.nidFront, userId, 'agent-nid-front'),
      files.nidBack ? uploadIDDocument(files.nidBack, userId, 'agent-nid-back') : Promise.resolve(null),
      uploadIDDocument(files.selfie, userId, 'agent-selfie'),
    ])
    paths = { nidFront, nidBack, selfie }
  } catch (error) {
    return { data: null, error: new Error(`FIELD_AGENT_UPLOAD_FAILED: ${error?.message || 'Upload failed.'}`) }
  }

  return call('field_agent_apply', {
    p_full_name: values.fullName,
    p_nid_number: values.nidNumber,
    p_nid_front_path: paths.nidFront,
    p_nid_back_path: paths.nidBack,
    p_selfie_path: paths.selfie,
    p_payout_method: values.payoutMethod,
    p_payout_number: values.payoutNumber,
    p_areas: values.areas,
    p_referral_code: values.referralCode,
  })
}

// Phase 2 (20261211090000_field_agent_listings.sql)

/** The agent's newest 100 listings with status, photo count, unlocks and earnings. */
export const getMyAgentListings = () => call('field_agent_my_listings')

/** { balances: { pending, payable, paid }, unlock_commission_bdt, hold_hours, entries } */
export const getMyAgentWallet = () => call('field_agent_my_wallet')

// Phase 3 (20261212090000_field_agent_leads.sql)

/** { fee_bdt, response_hours, pool: [...], mine: [...] }. Pool rows carry no customer contact. */
export const getMyAgentLeads = () => call('field_agent_my_leads')

/** Resolves to the claimed lead, now with the customer's name and phone. */
export const claimAgentLead = (leadId) => call('field_agent_claim_lead', { p_lead_id: leadId })

export const markAgentLeadOptionsSent = (leadId, note) => call('field_agent_lead_options_sent', { p_lead_id: leadId, p_note: note })

/** Texts the customer a 4-digit code. Resolves to { lead, sends_left }. */
export const sendAgentLeadCode = (leadId) => call('field_agent_lead_send_code', { p_lead_id: leadId })

/** Resolves to { completed, attempts_left?, lead }. A wrong code is not an error. */
export const confirmAgentLead = (leadId, code) => call('field_agent_lead_confirm', { p_lead_id: leadId, p_code: code })

// Phase 4 (20261213090000_field_agent_payouts.sql)

/** Asks for the whole Payable balance to be paid out. Resolves to the new payout row. */
export const requestAgentPayout = () => call('field_agent_request_payout')

/** { min_payout_bdt, payouts: newest 20 } */
export const getMyAgentPayouts = () => call('field_agent_my_payouts')

/** { bonus_bdt, l1_percent, l2_percent, months, earned_bdt, referred: [{ first_name, status, joined_at, earned_bdt }] } */
export const getMyAgentReferrals = () => call('field_agent_my_referrals')

// Phase 5 (20261214090000_field_agent_trust_ads.sql)

/** { price_bdt, days, commission_bdt, listings: [{ id, property_id_number, area, ad_until, link_code, link_status }] } */
export const getMyAgentAds = () => call('field_agent_my_ads')

/** Creates, or returns the open, ad payment link of a live listing: { code, amount_bdt, days }. */
export const createAgentAdLink = (propertyId) => call('field_agent_create_ad_link', { p_property_id: propertyId })
