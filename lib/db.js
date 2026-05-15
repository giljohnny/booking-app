// lib/db.js — Supabase data access, scoped by SHOP_ID
const { createClient } = require('@supabase/supabase-js');

let _client = null;
function getClient() {
  if (!_client) {
    _client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  }
  return _client;
}
function shopId() { return process.env.SHOP_ID || 'default'; }

// ── Users (global) ────────────────────────────────────────────────────────────
async function getUserById(id) {
  const { data } = await getClient().from('users').select('*').eq('id', id).maybeSingle();
  return data || null;
}
async function getUserByEmail(email) {
  const { data } = await getClient().from('users').select('*').eq('email', email.toLowerCase()).maybeSingle();
  return data || null;
}
async function getUserByGoogleId(googleId) {
  const { data } = await getClient().from('users').select('*').eq('google_id', googleId).maybeSingle();
  return data || null;
}
async function saveUser(user) {
  const { error } = await getClient().from('users').upsert({
    id: user.id, name: user.name, email: user.email.toLowerCase(),
    password: user.password || null, google_id: user.googleId || null,
    avatar: user.avatar || null, provider: user.provider || 'local',
    created_at: user.createdAt || new Date().toISOString(),
  }, { onConflict: 'id' });
  if (error) throw error;
}

// ── Bookings ──────────────────────────────────────────────────────────────────
async function saveBooking(b) {
  const { error } = await getClient().from('bookings').insert({
    id: b.id, shop_id: shopId(),
    user_id: b.userId, user_name: b.userName, user_email: b.userEmail,
    service_id: b.serviceId, service_name: b.serviceName,
    service_duration: b.serviceDuration, service_price: b.servicePrice,
    staff_id: b.staffId, staff_name: b.staffName,
    date: b.date, time: b.time, notes: b.notes || '',
    status: b.status || 'confirmed', staff_note: b.staffNote || '',
    created_at: b.createdAt || new Date().toISOString(),
  });
  if (error) throw error;
}
async function getBookingById(id) {
  const { data } = await getClient().from('bookings').select('*')
    .eq('id', id).eq('shop_id', shopId()).maybeSingle();
  return data ? row(data) : null;
}
async function getBookingsByDate(date) {
  const { data } = await getClient().from('bookings').select('*')
    .eq('shop_id', shopId()).eq('date', date);
  return (data || []).map(row);
}
async function getBookingsByUser(userId) {
  const { data } = await getClient().from('bookings').select('*')
    .eq('shop_id', shopId()).eq('user_id', userId)
    .order('date', { ascending: false });
  return (data || []).map(row);
}
async function getBookingsByStaff(staffId, fromDate, toDate) {
  const { data } = await getClient().from('bookings').select('*')
    .eq('shop_id', shopId()).eq('staff_id', staffId)
    .gte('date', fromDate).lte('date', toDate)
    .order('date').order('time');
  return (data || []).map(row);
}
async function getAllBookingsInRange(fromDate, toDate) {
  const { data } = await getClient().from('bookings').select('*')
    .eq('shop_id', shopId()).gte('date', fromDate).lte('date', toDate)
    .order('date').order('time');
  return (data || []).map(row);
}
async function updateBooking(b) {
  const { error } = await getClient().from('bookings').update({
    status: b.status, staff_note: b.staffNote || '',
  }).eq('id', b.id).eq('shop_id', shopId());
  if (error) throw error;
}

// ── Settings (shop-scoped) ────────────────────────────────────────────────────
async function getSetting(key) {
  const { data } = await getClient().from('settings').select('value')
    .eq('shop_id', shopId()).eq('key', key).maybeSingle();
  return (data && data.value) ? JSON.parse(data.value) : null;
}
async function setSetting(key, value) {
  const { error } = await getClient().from('settings').upsert(
    { shop_id: shopId(), key, value: JSON.stringify(value) },
    { onConflict: 'shop_id,key' }
  );
  if (error) throw error;
}

// ── Services ──────────────────────────────────────────────────────────────────
const DEFAULT_SERVICES = [
  { id: 's1', name_en: 'Haircut',         name_el: 'Κούρεμα',          duration: 30,  price: 15 },
  { id: 's2', name_en: 'Haircut & Beard', name_el: 'Κούρεμα & Γένια',  duration: 45,  price: 22 },
  { id: 's3', name_en: 'Beard Trim',      name_el: 'Φασόν Γενιών',     duration: 20,  price: 10 },
];
async function getServices() {
  const d = await getSetting('services');
  if (d) return d;
  await setSetting('services', DEFAULT_SERVICES);
  return DEFAULT_SERVICES;
}
async function saveServices(s) { await setSetting('services', s); }

// ── Config ────────────────────────────────────────────────────────────────────
async function getConfig() {
  const d = await getSetting('config');
  const defaults = {
    workingHours: { start: '09:00', end: '19:00' },
    workingDays: [1, 2, 3, 4, 5, 6],
    slotDuration: 30,
    businessName: process.env.BUSINESS_NAME    || 'Your Business',
    address:      process.env.BUSINESS_ADDRESS || '',
    phone:        process.env.BUSINESS_PHONE   || '',
  };
  // saved values from DB override env defaults
  return d ? { ...defaults, ...d } : defaults;
}
async function saveConfig(c) { await setSetting('config', c); }

// ── Staff assignments ─────────────────────────────────────────────────────────
async function getStaffServices() { return (await getSetting('staff_services')) || {}; }
async function saveStaffServices(m) { await setSetting('staff_services', m); }

// ── Staff profiles (photos, bio, title) ──────────────────────────────────────
async function getStaffProfiles() { return (await getSetting('staff_profiles')) || {}; }
async function saveStaffProfile(staffId, profile) {
  const profiles = await getStaffProfiles();
  profiles[staffId] = profile;
  await setSetting('staff_profiles', profiles);
}

// ── Row mapper ────────────────────────────────────────────────────────────────
function row(r) {
  return {
    id: r.id, userId: r.user_id, userName: r.user_name, userEmail: r.user_email,
    serviceId: r.service_id, serviceName: r.service_name,
    serviceDuration: r.service_duration, servicePrice: r.service_price,
    staffId: r.staff_id, staffName: r.staff_name,
    date: r.date, time: r.time, notes: r.notes,
    status: r.status, staffNote: r.staff_note, createdAt: r.created_at,
  };
}

module.exports = {
  getClient, shopId,
  getUserById, getUserByEmail, getUserByGoogleId, saveUser,
  saveBooking, getBookingById, getBookingsByDate, getBookingsByUser,
  getBookingsByStaff, getAllBookingsInRange, updateBooking,
  getServices, saveServices, getConfig, saveConfig,
  getStaffServices, saveStaffServices,
  getStaffProfiles, saveStaffProfile,
};
