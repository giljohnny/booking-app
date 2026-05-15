// lib/db.js — All data access via Supabase
const { createClient } = require('@supabase/supabase-js');

let _client = null;

function getClient() {
  if (!_client) {
    _client = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_KEY
    );
  }
  return _client;
}

// ── Users ─────────────────────────────────────────────────────────────────────
async function getUserById(id) {
  const { data } = await getClient().from('users').select('*').eq('id', id).single();
  return data || null;
}

async function getUserByEmail(email) {
  const { data } = await getClient().from('users').select('*').eq('email', email.toLowerCase()).single();
  return data || null;
}

async function getUserByGoogleId(googleId) {
  const { data } = await getClient().from('users').select('*').eq('google_id', googleId).single();
  return data || null;
}

async function saveUser(user) {
  const row = {
    id:         user.id,
    name:       user.name,
    email:      user.email.toLowerCase(),
    password:   user.password || null,
    google_id:  user.googleId || null,
    avatar:     user.avatar || null,
    provider:   user.provider || 'local',
    created_at: user.createdAt || new Date().toISOString(),
  };
  const { error } = await getClient().from('users').upsert(row, { onConflict: 'id' });
  if (error) throw error;
}

// ── Bookings ──────────────────────────────────────────────────────────────────
async function saveBooking(b) {
  const { error } = await getClient().from('bookings').insert({
    id:               b.id,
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
    notes:            b.notes || '',
    status:           b.status || 'confirmed',
    staff_note:       b.staffNote || '',
    created_at:       b.createdAt || new Date().toISOString(),
  });
  if (error) throw error;
}

async function getBookingById(id) {
  const { data } = await getClient().from('bookings').select('*').eq('id', id).single();
  return data ? rowToBooking(data) : null;
}

async function getBookingsByDate(date) {
  const { data } = await getClient().from('bookings').select('*').eq('date', date);
  return (data || []).map(rowToBooking);
}

async function getBookingsByUser(userId) {
  const { data } = await getClient().from('bookings').select('*').eq('user_id', userId).order('date', { ascending: false });
  return (data || []).map(rowToBooking);
}

async function getBookingsByStaff(staffId, fromDate, toDate) {
  const { data } = await getClient().from('bookings').select('*')
    .eq('staff_id', staffId)
    .gte('date', fromDate)
    .lte('date', toDate)
    .order('date').order('time');
  return (data || []).map(rowToBooking);
}

async function getAllBookingsInRange(fromDate, toDate) {
  const { data } = await getClient().from('bookings').select('*')
    .gte('date', fromDate)
    .lte('date', toDate)
    .order('date').order('time');
  return (data || []).map(rowToBooking);
}

async function updateBooking(b) {
  const { error } = await getClient().from('bookings').update({
    status:     b.status,
    staff_note: b.staffNote || '',
  }).eq('id', b.id);
  if (error) throw error;
}

// ── Services ──────────────────────────────────────────────────────────────────
const DEFAULT_SERVICES = [
  { id: 's1', name_en: 'Haircut',         name_el: 'Κούρεμα',            duration: 30,  price: 15 },
  { id: 's2', name_en: 'Haircut & Beard', name_el: 'Κούρεμα & Γένια',    duration: 45,  price: 22 },
  { id: 's3', name_en: 'Beard Trim',      name_el: 'Φασόν Γενιών',       duration: 20,  price: 10 },
  { id: 's4', name_en: 'Hair Color',      name_el: 'Βαφή Μαλλιών',       duration: 90,  price: 60 },
  { id: 's5', name_en: 'Highlights',      name_el: 'Ανταύγειες',         duration: 120, price: 80 },
  { id: 's6', name_en: 'Blowout & Style', name_el: 'Χτένισμα & Στυλ',    duration: 45,  price: 25 },
];

async function getServices() {
  const { data } = await getClient().from('settings').select('value').eq('key', 'services').single();
  if (data && data.value) return JSON.parse(data.value);
  await saveServices(DEFAULT_SERVICES);
  return DEFAULT_SERVICES;
}

async function saveServices(services) {
  await getClient().from('settings').upsert({ key: 'services', value: JSON.stringify(services) }, { onConflict: 'key' });
}

// ── Config ────────────────────────────────────────────────────────────────────
const DEFAULT_CONFIG = {
  workingHours: { start: '09:00', end: '19:00' },
  workingDays:  [1,2,3,4,5,6],
  slotDuration: 30,
  businessName: 'Your Business',
  address:      '123 Main Street, City',
  phone:        '+1 234 567 890',
};

async function getConfig() {
  const { data } = await getClient().from('settings').select('value').eq('key', 'config').single();
  if (data && data.value) return { ...DEFAULT_CONFIG, ...JSON.parse(data.value) };
  await saveConfig(DEFAULT_CONFIG);
  return DEFAULT_CONFIG;
}

async function saveConfig(config) {
  await getClient().from('settings').upsert({ key: 'config', value: JSON.stringify(config) }, { onConflict: 'key' });
}

// ── Staff services assignment ─────────────────────────────────────────────────
async function getStaffServices() {
  const { data } = await getClient().from('settings').select('value').eq('key', 'staff_services').single();
  return (data && data.value) ? JSON.parse(data.value) : {};
}

async function saveStaffServices(map) {
  await getClient().from('settings').upsert({ key: 'staff_services', value: JSON.stringify(map) }, { onConflict: 'key' });
}

// ── Row mapper ────────────────────────────────────────────────────────────────
function rowToBooking(r) {
  return {
    id:              r.id,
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

module.exports = {
  getClient,
  getUserById, getUserByEmail, getUserByGoogleId, saveUser,
  saveBooking, getBookingById, getBookingsByDate, getBookingsByUser,
  getBookingsByStaff, getAllBookingsInRange, updateBooking,
  getServices, saveServices,
  getConfig, saveConfig,
  getStaffServices, saveStaffServices,
};
