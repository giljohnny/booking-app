// lib/db.js — Supabase data access, always shop-scoped via shopId parameter
'use strict';

const { createClient } = require('@supabase/supabase-js');
const { v4: uuidv4 }   = require('uuid');

let _client = null;
function getClient() {
  if (!_client) {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY)
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set');
    _client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  }
  return _client;
}

// ── Row mappers ───────────────────────────────────────────────────────────────
function mapUser(r) {
  return {
    id:           r.id,
    name:         r.name,
    email:        r.email,
    phone:        r.phone        || null,
    password:     r.password     || null,
    googleId:     r.google_id    || null,
    avatar:       r.avatar       || null,
    provider:     r.provider     || 'local',
    failedLogins: r.failed_logins || 0,
    lockedUntil:  r.locked_until  || null,
    createdAt:    r.created_at,
  };
}

function mapBooking(r) {
  return {
    id:                  r.id,
    shopId:              r.shop_id,
    userId:              r.user_id,
    userName:            r.user_name,
    userEmail:           r.user_email,
    userPhone:           r.user_phone           || null,
    serviceId:           r.service_id,
    serviceName:         r.service_name,
    serviceDuration:     r.service_duration,
    servicePrice:        r.service_price,
    staffId:             r.staff_id,
    staffName:           r.staff_name,
    date:                r.date,
    time:                r.time,
    notes:               r.notes               || '',
    status:              r.status,
    staffNote:           r.staff_note          || '',
    bookedByStaffId:     r.booked_by_staff_id  || null,
    bookedByStaffName:   r.booked_by_staff_name || null,
    source:              r.source              || 'online',
    createdAt:           r.created_at,
  };
}

function mapStaff(r) {
  return {
    id:          r.id,
    shopId:      r.shop_id,
    name:        r.name,
    role:        r.role,
    title:       r.title       || null,
    bio:         r.bio         || null,
    photo:       r.photo       || null,
    specialties: r.specialties || [],
    // auth_key_hash intentionally NOT exposed outside the auth path
  };
}

function mapWaitlist(r) {
  return {
    id:          r.id,
    shopId:      r.shop_id,
    userId:      r.user_id,
    userName:    r.user_name,
    userEmail:   r.user_email,
    serviceId:   r.service_id,
    serviceName: r.service_name,
    staffId:     r.staff_id,
    staffName:   r.staff_name,
    date:        r.date,
    time:        r.time,
    notified:    r.notified,
    createdAt:   r.created_at,
  };
}

// ── Users ─────────────────────────────────────────────────────────────────────
async function getUserById(id) {
  const { data, error } = await getClient()
    .from('users').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapUser(data) : null;
}

async function getUserByEmail(email) {
  const { data, error } = await getClient()
    .from('users').select('*').eq('email', email.toLowerCase()).maybeSingle();
  if (error) throw error;
  return data ? mapUser(data) : null;
}

async function getUserByGoogleId(googleId) {
  const { data, error } = await getClient()
    .from('users').select('*').eq('google_id', googleId).maybeSingle();
  if (error) throw error;
  return data ? mapUser(data) : null;
}

async function saveUser(user) {
  const { error } = await getClient().from('users').upsert({
    id:           user.id,
    name:         user.name,
    email:        user.email.toLowerCase(),
    phone:        user.phone     || null,
    password:     user.password  || null,
    google_id:    user.googleId  || null,
    avatar:       user.avatar    || null,
    provider:     user.provider  || 'local',
    created_at:   user.createdAt || new Date().toISOString(),
  }, { onConflict: 'id' });
  if (error) throw error;
}

// ── User login throttle ───────────────────────────────────────────────────────
async function bumpUserFailedLogin(email) {
  const { data } = await getClient()
    .from('users').select('failed_logins').eq('email', email.toLowerCase()).maybeSingle();
  const fails = (data?.failed_logins || 0) + 1;
  const lockedUntil = fails >= 8
    ? new Date(Date.now() + 15 * 60 * 1000).toISOString()
    : null;
  await getClient().from('users').update({
    failed_logins: fails,
    locked_until:  lockedUntil,
  }).eq('email', email.toLowerCase());
}

async function resetUserFailedLogin(email) {
  await getClient().from('users').update({
    failed_logins: 0,
    locked_until:  null,
  }).eq('email', email.toLowerCase());
}

async function isUserLocked(email) {
  const { data } = await getClient()
    .from('users').select('locked_until').eq('email', email.toLowerCase()).maybeSingle();
  return !!(data?.locked_until && new Date(data.locked_until) > new Date());
}

// ── Staff ─────────────────────────────────────────────────────────────────────
async function getStaffList(shopId) {
  const { data, error } = await getClient()
    .from('staff').select('*').eq('shop_id', shopId).order('name');
  if (error) throw error;
  return (data || []).map(mapStaff);
}

// Used by login flow ONLY — returns auth fields
async function getAllStaffForAuth(shopId) {
  const { data, error } = await getClient()
    .from('staff')
    .select('id, shop_id, name, role, auth_key, auth_key_hash, locked_until, failed_logins')
    .eq('shop_id', shopId);
  if (error) throw error;
  return data || [];
}

async function getStaffById(shopId, id) {
  const { data, error } = await getClient()
    .from('staff').select('*').eq('shop_id', shopId).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapStaff(data) : null;
}

async function bumpStaffFailedLogin(staffId) {
  const { data } = await getClient()
    .from('staff').select('failed_logins').eq('id', staffId).maybeSingle();
  const fails = (data?.failed_logins || 0) + 1;
  const lockedUntil = fails >= 8
    ? new Date(Date.now() + 15 * 60 * 1000).toISOString()
    : null;
  await getClient().from('staff').update({
    failed_logins: fails,
    locked_until:  lockedUntil,
  }).eq('id', staffId);
}

async function resetStaffFailedLogin(staffId) {
  await getClient().from('staff').update({
    failed_logins: 0,
    locked_until:  null,
  }).eq('id', staffId);
}

async function updateStaffAuthHash(staffId, hash) {
  const { error } = await getClient()
    .from('staff').update({ auth_key_hash: hash }).eq('id', staffId);
  if (error) throw error;
}

// ── Bookings ──────────────────────────────────────────────────────────────────
async function saveBooking(b) {
  const { error } = await getClient().from('bookings').insert({
    id:                   b.id,
    shop_id:              b.shopId,
    user_id:              b.userId,
    user_name:            b.userName,
    user_email:           b.userEmail,
    user_phone:           b.userPhone           || null,
    service_id:           b.serviceId,
    service_name:         b.serviceName,
    service_duration:     b.serviceDuration,
    service_price:        b.servicePrice,
    staff_id:             b.staffId,
    staff_name:           b.staffName,
    date:                 b.date,
    time:                 b.time,
    notes:                b.notes               || '',
    status:               b.status              || 'confirmed',
    staff_note:           b.staffNote           || '',
    booked_by_staff_id:   b.bookedByStaffId     || null,
    booked_by_staff_name: b.bookedByStaffName   || null,
    source:               b.source              || 'online',
    created_at:           b.createdAt           || new Date().toISOString(),
  });
  if (error) {
    // 23505 = unique_violation — slot already taken
    if (error.code === '23505') {
      const e = new Error('Slot already booked');
      e.code = 'SLOT_TAKEN';
      throw e;
    }
    throw error;
  }
}

async function getBookingById(shopId, id) {
  const { data, error } = await getClient()
    .from('bookings').select('*').eq('shop_id', shopId).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapBooking(data) : null;
}

async function getBookingsByDate(shopId, date) {
  const { data, error } = await getClient()
    .from('bookings').select('*').eq('shop_id', shopId).eq('date', date).order('time');
  if (error) throw error;
  return (data || []).map(mapBooking);
}

async function getBookingsByUser(shopId, userId) {
  const { data, error } = await getClient()
    .from('bookings').select('*')
    .eq('shop_id', shopId).eq('user_id', userId)
    .order('date', { ascending: false })
    .order('time', { ascending: false });
  if (error) throw error;
  return (data || []).map(mapBooking);
}

async function getAllBookingsInRange(shopId, fromDate, toDate) {
  const { data, error } = await getClient()
    .from('bookings').select('*')
    .eq('shop_id', shopId)
    .gte('date', fromDate)
    .lte('date', toDate)
    .order('date')
    .order('time');
  if (error) throw error;
  return (data || []).map(mapBooking);
}

async function updateBooking(shopId, b) {
  const { error } = await getClient().from('bookings').update({
    status:    b.status,
    staff_note: b.staffNote || '',
  }).eq('shop_id', shopId).eq('id', b.id);
  if (error) throw error;
}

// ── Customers ─────────────────────────────────────────────────────────────────
async function getCustomers(shopId) {
  const { data, error } = await getClient()
    .from('bookings')
    .select('user_id, user_name, user_email, user_phone, date')
    .eq('shop_id', shopId)
    .neq('status', 'cancelled')
    .order('date', { ascending: false });
  if (error) throw error;

  const map = {};
  for (const b of (data || [])) {
    if (!map[b.user_id]) {
      map[b.user_id] = {
        id:    b.user_id,
        name:  b.user_name,
        email: b.user_email,
        phone: b.user_phone || null,
        count: 0,
        last:  b.date,
      };
    }
    map[b.user_id].count++;
    if (b.date > map[b.user_id].last) map[b.user_id].last = b.date;
  }
  return Object.values(map).sort((a, b) => b.count - a.count);
}

// ── Walk-in / phone-in user helper ────────────────────────────────────────────
async function findOrCreateWalkInUser({ name, email, phone }) {
  const trimmedEmail = email ? email.toLowerCase().trim() : null;
  if (trimmedEmail) {
    const existing = await getUserByEmail(trimmedEmail);
    if (existing) return existing;
  }
  const user = {
    id:        uuidv4(),
    name:      (name || 'Walk-in Customer').trim(),
    email:     trimmedEmail || `walkin-${Date.now()}@no-email.local`,
    phone:     phone ? phone.trim() : null,
    password:  null,
    googleId:  null,
    avatar:    null,
    provider:  'walkin',
    createdAt: new Date().toISOString(),
  };
  await saveUser(user);
  return user;
}

// ── Settings ──────────────────────────────────────────────────────────────────
async function getSetting(shopId, key) {
  const { data, error } = await getClient()
    .from('settings').select('value').eq('shop_id', shopId).eq('key', key).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
}

async function setSetting(shopId, key, value) {
  const { error } = await getClient()
    .from('settings').upsert({ shop_id: shopId, key, value }, { onConflict: 'shop_id,key' });
  if (error) throw error;
}

// ── Services ──────────────────────────────────────────────────────────────────
async function getServices(shopId) {
  const { data, error } = await getClient()
    .from('services').select('*').eq('shop_id', shopId).order('name_en');
  if (error) throw error;
  return (data || []).map(s => ({
    id:       s.id,
    name_en:  s.name_en,
    name_el:  s.name_el || null,
    duration: s.duration,
    price:    Number(s.price),
  }));
}

async function saveServices(shopId, services) {
  const existing   = await getServices(shopId);
  const incomingIds = new Set();

  const rows = (services || []).map(s => {
    const id = (s.id && !String(s.id).startsWith('new_')) ? s.id : uuidv4();
    incomingIds.add(id);
    return {
      id,
      shop_id:  shopId,
      name_en:  (s.name_en || s.name || '').trim(),
      name_el:  (s.name_el || '').trim() || null,
      duration: Number(s.duration) || 30,
      price:    Number(s.price)    || 0,
    };
  });

  if (rows.length) {
    const { error } = await getClient().from('services').upsert(rows, { onConflict: 'id' });
    if (error) throw error;
  }

  const toDelete = existing.filter(e => !incomingIds.has(e.id)).map(e => e.id);
  if (toDelete.length) {
    const { error } = await getClient()
      .from('services').delete().eq('shop_id', shopId).in('id', toDelete);
    if (error) throw error;
  }
}

// ── Config ────────────────────────────────────────────────────────────────────
async function getConfig(shopId) {
  const defaults = {
    businessName: 'Your Business',
    address:      '',
    phone:        '',
    workingHours: { start: '09:00', end: '19:00' },
    workingDays:  [1, 2, 3, 4, 5, 6],
    slotDuration: 30,
  };
  const { data: shop } = await getClient()
    .from('shops').select('name').eq('id', shopId).maybeSingle();
  const saved  = await getSetting(shopId, 'config');
  const merged = { ...defaults, ...(saved || {}) };
  if (shop && (!merged.businessName || merged.businessName === 'Your Business'))
    merged.businessName = shop.name;
  return merged;
}

async function saveConfig(shopId, cfg) {
  await setSetting(shopId, 'config', cfg);
  if (cfg.businessName) {
    await getClient().from('shops').update({ name: cfg.businessName }).eq('id', shopId);
  }
}

// ── Email config (per shop) ───────────────────────────────────────────────────
async function getEmailConfig(shopId) {
  return getSetting(shopId, 'email_config');
}
async function saveEmailConfig(shopId, cfg) {
  await setSetting(shopId, 'email_config', cfg);
}

// ── Staff ↔ Service assignments ───────────────────────────────────────────────
async function getStaffServices(shopId) {
  return (await getSetting(shopId, 'staff_services')) || {};
}
async function saveStaffServices(shopId, map) {
  await setSetting(shopId, 'staff_services', map);
}

// ── Waitlist ──────────────────────────────────────────────────────────────────
async function addToWaitlist(shopId, entry) {
  const { error } = await getClient().from('waitlist').insert({
    id:           entry.id,
    shop_id:      shopId,
    user_id:      entry.userId,
    user_name:    entry.userName,
    user_email:   entry.userEmail,
    service_id:   entry.serviceId,
    service_name: entry.serviceName,
    staff_id:     entry.staffId,
    staff_name:   entry.staffName,
    date:         entry.date,
    time:         entry.time,
    notified:     false,
    created_at:   new Date().toISOString(),
  });
  if (error) {
    if (error.code === '23505') {
      const e = new Error('Already on waitlist');
      e.code = 'ALREADY_WAITLISTED';
      throw e;
    }
    throw error;
  }
}

async function claimWaitersForSlot(shopId, staffId, date, time) {
  const { data, error } = await getClient().rpc('claim_all_waiters', {
    p_shop_id:  shopId,
    p_staff_id: staffId,
    p_date:     date,
    p_time:     time,
  });
  if (error) throw error;
  return (data || []).map(mapWaitlist);
}

async function getWaitlistByUser(shopId, userId) {
  const { data, error } = await getClient()
    .from('waitlist').select('*')
    .eq('shop_id', shopId).eq('user_id', userId)
    .order('date').order('time');
  if (error) throw error;
  return (data || []).map(mapWaitlist);
}

async function removeFromWaitlist(shopId, id, userId) {
  const { error } = await getClient()
    .from('waitlist').delete()
    .eq('shop_id', shopId).eq('id', id).eq('user_id', userId);
  if (error) throw error;
}

// ── Exports ───────────────────────────────────────────────────────────────────
module.exports = {
  getClient,

  // Users
  getUserById, getUserByEmail, getUserByGoogleId, saveUser,
  bumpUserFailedLogin, resetUserFailedLogin, isUserLocked,

  // Staff
  getStaffList, getAllStaffForAuth, getStaffById,
  bumpStaffFailedLogin, resetStaffFailedLogin, updateStaffAuthHash,

  // Bookings
  saveBooking, getBookingById, getBookingsByDate, getBookingsByUser,
  getAllBookingsInRange, updateBooking,

  // Customers
  getCustomers, findOrCreateWalkInUser,

  // Services
  getServices, saveServices,

  // Config
  getConfig, saveConfig,

  // Email
  getEmailConfig, saveEmailConfig,

  // Staff ↔ Services
  getStaffServices, saveStaffServices,

  // Settings
  getSetting, setSetting,

  // Waitlist
  addToWaitlist, claimWaitersForSlot, getWaitlistByUser, removeFromWaitlist,
};
