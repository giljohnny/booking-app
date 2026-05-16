// lib/staff.js — DEPRECATED
// Staff data now lives in the `staff` table (Supabase) with bcrypt-hashed keys.
// This file is kept only so old imports don't crash. Do NOT use these in new code.
'use strict';

function getStaffList() {
  console.warn('[staff.js] getStaffList() is deprecated. Use db.getStaffList(shopId).');
  return [];
}
function getStaffByKey() {
  console.warn('[staff.js] getStaffByKey() is deprecated. Use the DB + bcrypt.compare flow.');
  return null;
}
function getStaffById() {
  console.warn('[staff.js] getStaffById() is deprecated. Use db.getStaffById(shopId, id).');
  return null;
}

module.exports = { getStaffList, getStaffByKey, getStaffById };
