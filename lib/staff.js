// lib/staff.js — Legacy helper kept for compatibility
// Staff are now stored in the `staff` table in Supabase.
// These helpers are no longer the primary source of truth.
'use strict';

function getStaffList() {
  const staff = [];
  for (let i = 1; i <= 10; i++) {
    const key  = process.env[`STAFF_KEY_${i}`];
    const name = process.env[`STAFF_NAME_${i}`];
    if (key) staff.push({ id: `staff${i}`, key, name: name || `Staff ${i}`, role: i === 1 ? 'admin' : 'staff' });
  }
  return staff;
}

function getStaffByKey(key) {
  return getStaffList().find(s => s.key === key) || null;
}

function getStaffById(id) {
  return getStaffList().find(s => s.id === id) || null;
}

module.exports = { getStaffList, getStaffByKey, getStaffById };
