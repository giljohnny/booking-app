// lib/db.js — Supabase data access, always shop-scoped via shopId parameter
'use strict';

const { createClient } = require('@supabase/supabase-js');

let _client = null;
function getClient() {
  if (!_client) {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set');
    }
    _client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  }
  return _client;
}

// ── Row mapper ────────────────────────────────────────────────────────────────
function mapBooking(r) {
  return {
    id:              r.id,
    shopId:          r.shop_id,
    userId:          r.user_id,
    userName:        r.user_name,
    userEmail:       r.user_email,
    serviceId:       r.service_id,
    serviceName:     r.service_name,
    serviceDuration: r.service_duration,
    servicePrice:    r.service_price,
    staffId:         r.staff_id,
    staffName:       r.staff_name,
    date:            r.date,
    time:            r.time,
    notes:           r.notes,
    status:          r.status,
    staffNote:       r.staff_note,
    createdAt:       r.created_at,
  };
}

function mapStaff(r) {
  return {
    id:          r.id,
    shopId:      r.shop_id,
    name:        r.name,
    role:        r.role,
    authKey:     r.auth_key,
    title:       r.title,
    bio:         r.bio,
    photo:       r.photo,
    specialties: r.specialties || [],
  };
}

// ── Users (global, no shop scope) ────────────────────────────────────────────
async function getUserById(id) {
  const { data, error } = await getClient().from('users').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function getUserByEmail(email) {
  const { data, error } = await getClient()
    .from('users').select('*').eq('email', email.toLowerCase()).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function getUserByGoogleId(googleId) {
  const { data, error } = await getClient()
    .from('users').select('*').eq('google_id', googleId).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function saveUser(user) {
  const { error } = await getClient().from('users').upsert({
    id:         user.id,
    name:       user.name,
    email:      user.email.toLowerCase(),
    password:   user.password   || null,
    google_id:  user.googleId   || null,
    avatar:     user.avatar     || null,
    provider:   user.provider   || 'local',
    created_at: user.createdAt  || new Date().toISOString(),
  }, { onConflict: 'id' });
  if (error) throw error;
}

// ── Staff ─────────────────────────────────────────────────────────────────────
async function getStaffList(shopId) {
  const { data, error } = await getClient()
    .from('staff').select('*').eq('shop_id', shopId).order('name');
  if (error) throw error;
  return (data || []).map(mapStaff);
}

async function getStaffByKey(shopId, key) {
  const { data, error } = await getClient()
    .from('staff').select('*').eq('shop_id', shopId).eq('auth_key', key).maybeSingle();
  if (error) throw error;
  return data ? mapStaff(data) : null;
}

async function getStaffById(shopId, id) {
  const { data, error } = await getClient()
    .from('staff').select('*').eq('shop_id', shopId).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapStaff(data) : null;
}

// ── Bookings ──────────────────────────────────────────────────────────────────
async function saveBooking(b) {
  const { error } = await getClient().from('bookings').insert({
    id:               b.id,
    shop_id:          b.shopId,
    user_id:          b.userId,
    user_name:        b.userName,
    user_email:       b.userEmail,
    service_id:       b.serviceId,
    service_name:     b.serviceName,
    service_duration: b.serviceDuration,
    service_price:    b.servicePrice,
    staff_id:         b.staffId,
    staff_name:       b.staffName,
    date:             b.date,
    time:             b.time,
    notes:            b.notes        || '',
    status:           b.status       || 'confirmed',
    staff_note:       b.staffNote    || '',
    created_at:       b.createdAt    || new Date().toISOString(),
  });
  if (error) throw error;
}

async function getBookingById(shopId, id) {
  const { data, error } = await getClient()
    .from('bookings').select('*')
    .eq('shop_id', shopId).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapBooking(data) : null;
}

async function getBookingsByDate(shopId, date) {
  const { data, error } = await getClient()
    .from('bookings').select('*')
    .eq('shop_id', shopId).eq('date', date)
    .order('time');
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
    .eq('shop_id', shopId).gte('date', fromDate).lte('date', toDate)
    .order('date').order('time');
  if (error) throw error;
  return (data || []).map(mapBooking);
}

async function updateBooking(shopId, b) {
  const { error } = await getClient()
    .from('bookings').update({
      status:     b.status,
      staff_note: b.staffNote || '',
    })
    .eq('shop_id', shopId).eq('id', b.id);
  if (error) throw error;
}

// ── Customers (aggregated from bookings) ─────────────────────────────────────
async function getCustomers(shopId) {
  const { data, error } = await getClient()
    .from('bookings').select('user_id, user_name, user_email, date')
    .eq('shop_id', shopId)
    .neq('status', 'cancelled')
    .order('date', { ascending: false });
  if (error) throw error;

  const map = {};
  for (const b of (data || [])) {
    if (!map[b.user_id]) {
      map[b.user_id] = { id: b.user_id, name: b.user_name, email: b.user_email, count: 0, last: b.date };
    }
    map[b.user_id].count++;
    if (b.date > map[b.user_id].last) map[b.user_id].last = b.date;
  }
  return Object.values(map).sort((a, b) => b.count - a.count);
}

// ── Settings (shop-scoped) ────────────────────────────────────────────────────
async function getSetting(shopId, key) {
  const { data, error } = await getClient()
    .from('settings').select('value')
    .eq('shop_id', shopId).eq('key', key).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  // value is JSONB in postgres so Supabase returns it already parsed
  return typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
}

async function setSetting(shopId, key, value) {
  const { error } = await getClient().from('settings').upsert(
    { shop_id: shopId, key, value },
    { onConflict: 'shop_id,key' }
  );
  if (error) throw error;
}

// ── Services ──────────────────────────────────────────────────────────────────
async function getServices(shopId) {
  // First try the dedicated services table
  const { data, error } = await getClient()
    .from('services').select('*').eq('shop_id', shopId).order('name_en');
  if (!error && data && data.length > 0) {
    return data.map(s => ({
      id:       s.id,
      name_en:  s.name_en,
      name_el:  s.name_el  || null,
      duration: s.duration,
      price:    s.price,
    }));
  }
  // Fallback to settings blob
  const blob = await getSetting(shopId, 'services');
  return blob || [];
}

async function saveServices(shopId, services) {
  // Save into both services table and settings blob for backwards compat
  // We'll upsert each service row
  for (const s of services) {
    const { error } = await getClient().from('services').upsert({
      id:       s.id || ('s_' + Date.now() + '_' + Math.random().toString(36).slice(2)),
      shop_id:  shopId,
      name_en:  s.name_en || s.name || '',
      name_el:  s.name_el || null,
      duration: s.duration,
      price:    s.price,
    }, { onConflict: 'id' });
    if (error) throw error;
  }
}

// ── Config ────────────────────────────────────────────────────────────────────
async function getConfig(shopId) {
  const defaults = {
    workingHours: { start: '09:00', end: '19:00' },
    workingDays:  [1, 2, 3, 4, 5, 6],
    slotDuration: 30,
    businessName: 'Your Business',
    address:      '',
    phone:        '',
  };

  // Try shop name from shops table
  const { data: shop } = await getClient()
    .from('shops').select('name').eq('id', shopId).maybeSingle();

  const saved = await getSetting(shopId, 'config');
  const merged = { ...defaults, ...(saved || {}) };
  if (shop && !merged.businessName) merged.businessName = shop.name;
  if (shop && merged.businessName === 'Your Business') merged.businessName = shop.name;
  return merged;
}

async function saveConfig(shopId, cfg) {
  await setSetting(shopId, 'config', cfg);
  // Also update shops.name for consistency
  if (cfg.businessName) {
    await getClient().from('shops').update({ name: cfg.businessName }).eq('id', shopId);
  }
}

// ── Staff ↔ Services assignments ──────────────────────────────────────────────
async function getStaffServices(shopId) {
  return (await getSetting(shopId, 'staff_services')) || {};
}

async function saveStaffServices(shopId, map) {
  await setSetting(shopId, 'staff_services', map);
}

module.exports = {
  getClient,
  // Users
  getUserById, getUserByEmail, getUserByGoogleId, saveUser,
  // Staff
  getStaffList, getStaffByKey, getStaffById,
  // Bookings
  saveBooking, getBookingById, getBookingsByDate, getBookingsByUser,
  getAllBookingsInRange, updateBooking,
  // Customers
  getCustomers,
  // Services
  getServices, saveServices,
  // Config
  getConfig, saveConfig,
  // Assignments
  getStaffServices, saveStaffServices,
  // Settings (raw)
  getSetting, setSetting,
  // Waitlist
  addToWaitlist, getWaitlistForSlot, getWaitlistByUser, markWaitlistNotified, removeFromWaitlist,
};

// ── Waitlist ──────────────────────────────────────────────────────────────────
async function addToWaitlist(shopId, entry) {
  // entry: { id, userId, userName, userEmail, serviceId, serviceName, staffId, staffName, date, time }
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
  if (error) throw error;
}

async function getWaitlistForSlot(shopId, staffId, date, time) {
  const { data, error } = await getClient()
    .from('waitlist').select('*')
    .eq('shop_id', shopId)
    .eq('staff_id', staffId)
    .eq('date', date)
    .eq('time', time)
    .eq('notified', false)
    .order('created_at');
  if (error) throw error;
  return (data || []).map(mapWaitlist);
}

async function getWaitlistByUser(shopId, userId) {
  const { data, error } = await getClient()
    .from('waitlist').select('*')
    .eq('shop_id', shopId)
    .eq('user_id', userId)
    .order('date').order('time');
  if (error) throw error;
  return (data || []).map(mapWaitlist);
}

async function markWaitlistNotified(id) {
  const { error } = await getClient()
    .from('waitlist').update({ notified: true }).eq('id', id);
  if (error) throw error;
}

async function removeFromWaitlist(shopId, id, userId) {
  const { error } = await getClient()
    .from('waitlist').delete()
    .eq('shop_id', shopId).eq('id', id).eq('user_id', userId);
  if (error) throw error;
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
